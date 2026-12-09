import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';
import { initializeDatabase } from './init';
import { runProtectedMigrationSync } from '@/services/backup/migration-guard';
import { resolveConfiguredDatabasePath } from '@/lib/env';
import { DatabaseAppError, isAppError } from '@/lib/errors/categories';
import { logger, redactSensitiveText, startDurationTimer } from '@/lib/errors/logger';
import { classifySqliteError } from '@/lib/errors/normalize';

let _db: ReturnType<typeof drizzle> | null = null;
let _sqlite: Database.Database | null = null;
let _currentDbPath: string | null = null;

function getDbPath(): string {
  return resolveConfiguredDatabasePath();
}

export function closeDbConnection(): void {
  if (_sqlite) {
    try {
      _sqlite.close();
    } catch (err) {
      logger.warn('db.close', err instanceof Error ? err.message : 'Failed to close SQLite handle cleanly', {
        category: 'DATABASE_ERROR',
      });
    }
  }
  _sqlite = null;
  _db = null;
  _currentDbPath = null;
}

export function getDb() {
  const targetPath = getDbPath();
  if (_db && _currentDbPath !== targetPath) {
    closeDbConnection();
  }
  if (!_db) {
    const elapsed = startDurationTimer();
    let sqlite: Database.Database | null = null;
    try {
      sqlite = new Database(targetPath);
      sqlite.pragma('busy_timeout = 5000');
      sqlite.pragma('journal_mode = WAL');
      sqlite.pragma('foreign_keys = ON');
      sqlite.pragma('temp_store = MEMORY');
      sqlite.pragma('cache_size = -16000');
      runProtectedMigrationSync({
        sqlite,
        dbPath: targetPath,
        applyMigrations: initializeDatabase,
      });
      _sqlite = sqlite;
      _db = drizzle(sqlite, { schema });
      _currentDbPath = targetPath;
      logger.info('db.init', 'SQLite connection initialized cleanly', {
        durationMs: elapsed(),
        context: { journalMode: 'wal', tempStore: 'MEMORY' },
      });
    } catch (err) {
      if (sqlite) {
        try {
          sqlite.close();
        } catch {
          // Ignore secondary close error on failed DB initialization
        }
      }
      _sqlite = null;
      _db = null;
      _currentDbPath = null;

      const rawCode = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : '';
      const rawMsg = err instanceof Error ? err.message : 'Database init failed';
      const isFatalDb = /SQLITE_CORRUPT|SQLITE_NOTADB|SQLITE_CANTOPEN/i.test(`${rawCode} ${rawMsg}`);
      const logMethod = isFatalDb ? logger.fatal : logger.error;
      logMethod('db.init.failed', redactSensitiveText(rawMsg), {
        category: 'DATABASE_ERROR',
        durationMs: elapsed(),
        error: err,
        context: { code: rawCode || undefined },
      });

      if (isAppError(err)) {
        throw err;
      }
      const mapped = classifySqliteError(err);
      if (mapped) {
        throw mapped;
      }
      throw new DatabaseAppError('Database storage is temporarily unavailable.', {
        httpStatus: 503,
        code: 'DB_INIT_FAILED',
        cause: err,
      });
    }
  }
  return _db;
}

export function getSqlite() {
  if (!_sqlite) {
    getDb(); // Initialize
  }
  if (!_sqlite) {
    throw new DatabaseAppError('Database connection is unavailable.', { httpStatus: 503 });
  }
  return _sqlite;
}

/**
 * Resolves the exact better-sqlite3 Database handle belonging to a Drizzle DB instance
 * so transactions never accidentally execute on a different SQLite handle than the query DB.
 */
export function resolveSqliteClient(
  db?: unknown,
  explicitSqlite?: Database.Database
): Database.Database {
  if (explicitSqlite) return explicitSqlite;
  const attached = (db as { $client?: Database.Database } | undefined)?.$client;
  if (attached && typeof attached.transaction === 'function') {
    return attached;
  }
  return getSqlite();
}

/**
 * Executes a write callback inside an atomic SQLite IMMEDIATE transaction (reducing
 * DEFERRED read-to-write upgrade SQLITE_BUSY races under WAL concurrency), or directly if
 * already inside a transaction on the same connection.
 */
export function runWriteTransaction<T>(sqlite: Database.Database, fn: () => T): T {
  if (sqlite.inTransaction) {
    return fn();
  }
  const elapsed = startDurationTimer();
  try {
    const tx = sqlite.transaction(fn);
    const result = typeof tx.immediate === 'function' ? tx.immediate() : tx();
    logger.perf('db.transaction', elapsed(), { mode: 'IMMEDIATE' });
    return result;
  } catch (err) {
    const mapped = classifySqliteError(err);
    logger.error('db.transaction.failed', err instanceof Error ? redactSensitiveText(err.message) : 'SQLite write transaction failed', {
      category: mapped?.category ?? (isAppError(err) ? err.category : 'DATABASE_ERROR'),
      durationMs: elapsed(),
      error: err,
      context: { code: mapped?.code },
    });
    throw err;
  }
}

export { schema, classifySqliteError };
