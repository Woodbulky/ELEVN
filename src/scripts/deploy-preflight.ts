import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadEnvConfig } from '@next/env';
import Database from 'better-sqlite3';
import { initializeDatabase } from '@/lib/db/init';
import { resolveConfiguredDatabasePath, validateRuntimeEnvironment } from '@/lib/env';
import { CORE_ELEVN_TABLES } from '@/services/backup/config';
import { runProtectedMigrationSync } from '@/services/backup/migration-guard';
import { verifySqliteBackupFile } from '@/services/backup/backup-service';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const eqArg = process.argv.find((a) => a.startsWith(`${flag}=`));
  return eqArg ? eqArg.slice(flag.length + 1) : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function runEnvCheck(): number {
  const isDev = process.env.NODE_ENV !== 'production';
  loadEnvConfig(process.cwd(), isDev);
  const strict = hasFlag('--strict') || process.env.NODE_ENV === 'production';
  const report = validateRuntimeEnvironment({ strict, checkFilesystem: true });
  console.log(JSON.stringify(report, null, 2));
  return report.ok ? 0 : 1;
}

function runDbVerify(): number {
  const isDev = process.env.NODE_ENV !== 'production';
  loadEnvConfig(process.cwd(), isDev);
  const dbPath = resolveConfiguredDatabasePath();

  if (dbPath !== ':memory:' && !fs.existsSync(dbPath)) {
    console.error(JSON.stringify({ ok: false, error: 'Configured SQLite database file does not exist yet.' }));
    return 1;
  }

  const sqlite = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const integrity = sqlite.pragma('integrity_check', { simple: true }) as string;
    const fkViolations = sqlite.pragma('foreign_key_check') as unknown[];
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    const tableSet = new Set(tables.map((t) => t.name));
    const missingTables = CORE_ELEVN_TABLES.filter((t) => !tableSet.has(t));

    const matchCounts = sqlite
      .prepare('SELECT data_class as dataClass, COUNT(*) as count FROM matches GROUP BY data_class')
      .all() as { dataClass: string; count: number }[];

    const ok = integrity === 'ok' && fkViolations.length === 0 && missingTables.length === 0;
    console.log(
      JSON.stringify(
        {
          ok,
          integrity,
          foreignKeyErrors: fkViolations.length,
          tableCount: tables.length,
          missingTables,
          matchCounts,
        },
        null,
        2
      )
    );
    return ok ? 0 : 1;
  } finally {
    sqlite.close();
  }
}

async function runPostDeploySmoke(): Promise<number> {
  const baseUrl = (getArg('--url') || 'http://127.0.0.1:3000').replace(/\/$/, '');
  const checks: Array<{ name: string; ok: boolean; status: number; detail?: string }> = [];

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`, { cache: 'no-store' });
    const healthJson = (await healthRes.json().catch(() => null)) as
      | {
          ok?: boolean;
          status?: string;
          checks?: {
            database?: { status?: string };
            readiness?: { status?: string };
            configuration?: { status?: string };
          };
        }
      | null;
    const healthOk =
      healthRes.status === 200 &&
      healthJson?.ok === true &&
      healthJson?.checks?.database?.status === 'up' &&
      healthJson?.checks?.readiness?.status === 'ready';
    checks.push({
      name: 'GET /api/health',
      ok: healthOk,
      status: healthRes.status,
      detail: healthJson?.status,
    });
  } catch (err) {
    checks.push({
      name: 'GET /api/health',
      ok: false,
      status: 0,
      detail: err instanceof Error ? err.message : 'Request failed',
    });
  }

  for (const route of ['/login', '/manifest.webmanifest', '/sw.js']) {
    try {
      const res = await fetch(`${baseUrl}${route}`, { cache: 'no-store' });
      checks.push({ name: `GET ${route}`, ok: res.status === 200, status: res.status });
    } catch (err) {
      checks.push({
        name: `GET ${route}`,
        ok: false,
        status: 0,
        detail: err instanceof Error ? err.message : 'Request failed',
      });
    }
  }

  try {
    const backupsRes = await fetch(`${baseUrl}/api/admin/backups`, { cache: 'no-store' });
    checks.push({
      name: 'GET /api/admin/backups (unauthenticated guard)',
      ok: backupsRes.status === 401,
      status: backupsRes.status,
    });
  } catch (err) {
    checks.push({
      name: 'GET /api/admin/backups (unauthenticated guard)',
      ok: false,
      status: 0,
      detail: err instanceof Error ? err.message : 'Request failed',
    });
  }

  try {
    const cronRes = await fetch(`${baseUrl}/api/intelligence/triggers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'cron_tick' }),
    });
    checks.push({
      name: 'POST /api/intelligence/triggers (cron_tick unauth guard)',
      ok: cronRes.status === 401,
      status: cronRes.status,
    });
  } catch (err) {
    checks.push({
      name: 'POST /api/intelligence/triggers (cron_tick unauth guard)',
      ok: false,
      status: 0,
      detail: err instanceof Error ? err.message : 'Request failed',
    });
  }

  const ok = checks.every((c) => c.ok);
  console.log(JSON.stringify({ ok, baseUrl, checks }, null, 2));
  return ok ? 0 : 1;
}

function runDisposableMigrationTest(): number {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'elevn-ci-mig-'));
  const tmpDbPath = path.join(tmpRoot, 'mig-test.db');
  const tmpBackupDir = path.join(tmpRoot, 'backups');

  try {
    // 1. Fresh DB migration + schema initialization
    const freshDb = new Database(tmpDbPath);
    try {
      freshDb.pragma('journal_mode = WAL');
      freshDb.pragma('foreign_keys = ON');
      const freshMig = runProtectedMigrationSync({
        sqlite: freshDb,
        dbPath: tmpDbPath,
        applyMigrations: initializeDatabase,
        backupDir: tmpBackupDir,
      });

      // Seed real record prior to simulated upgrade re-migration
      const nowIso = new Date().toISOString();
      freshDb
        .prepare(
          `INSERT INTO athletes (id, name, data_class, source, record_status, created_at, updated_at)
           VALUES ('ci-mig-ath-1', 'CI Migration Athlete', 'REAL', 'manual', 'active', ?, ?)`
        )
        .run(nowIso, nowIso);

      // 2. Populated DB upgrade migration verifies pre-migration VACUUM backup + FK/integrity checks
      const upgradeMig = runProtectedMigrationSync({
        sqlite: freshDb,
        dbPath: tmpDbPath,
        applyMigrations: initializeDatabase,
        backupDir: tmpBackupDir,
        forcePreMigrationBackup: true,
      });

      const integrity = freshDb.pragma('integrity_check', { simple: true }) as string;
      const fkViolations = freshDb.pragma('foreign_key_check') as unknown[];
      const tables = freshDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[];
      const tableSet = new Set(tables.map((t) => t.name));
      const missingTables = CORE_ELEVN_TABLES.filter((t) => !tableSet.has(t));
      const survived = freshDb
        .prepare("SELECT id FROM athletes WHERE id = 'ci-mig-ath-1'")
        .get() as { id: string } | undefined;

      // Verify pre-migration backup snapshot itself
      const backupFiles = fs.existsSync(tmpBackupDir)
        ? fs.readdirSync(tmpBackupDir).filter((f) => f.endsWith('.db'))
        : [];
      const backupVerified =
        backupFiles.length >= 1
          ? verifySqliteBackupFile(path.join(tmpBackupDir, backupFiles[0])).ok
          : false;

      const ok =
        freshMig.migrated &&
        upgradeMig.migrated &&
        Boolean(upgradeMig.preMigrationBackupId) &&
        backupVerified &&
        integrity === 'ok' &&
        fkViolations.length === 0 &&
        missingTables.length === 0 &&
        survived?.id === 'ci-mig-ath-1';

      console.log(
        JSON.stringify(
          {
            ok,
            freshStatus: freshMig.status,
            upgradeStatus: upgradeMig.status,
            preMigrationBackupVerified: backupVerified,
            integrity,
            foreignKeyErrors: fkViolations.length,
            tableCount: tables.length,
            missingTables,
            seededRecordPreserved: survived?.id === 'ci-mig-ath-1',
          },
          null,
          2
        )
      );
      return ok ? 0 : 1;
    } finally {
      freshDb.close();
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function collectFilesRecursive(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(full, out);
    } else if (/\.(ts|tsx|js|mjs|yml|yaml|md|json|example)$/i.test(entry.name)) {
      out.push(full);
    }
  }
}

function runSecretHygieneScan(): number {
  const targetRoot = path.resolve(getArg('--dir') || process.cwd());
  const scanRoots = getArg('--dir')
    ? [targetRoot]
    : [
        path.join(targetRoot, 'src'),
        path.join(targetRoot, 'tests'),
        path.join(targetRoot, 'docs'),
        path.join(targetRoot, '.github'),
        path.join(targetRoot, '.env.example'),
      ];

  const findings: Array<{ file: string; line: number; rule: string }> = [];

  if (!getArg('--dir')) {
    const gitignorePath = path.join(targetRoot, '.gitignore');
    const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
    for (const requiredIgnore of ['.env', '.env.local', '*.db', 'backups/', '.elevn-auth-secret*', '.elevn-rate-limit.json*']) {
      if (!gitignore.includes(requiredIgnore)) {
        findings.push({ file: '.gitignore', line: 1, rule: `Missing ignore rule: ${requiredIgnore}` });
      }
    }
  }

  const secretPatterns: Array<{ name: string; re: RegExp; skipPlaceholder?: RegExp }> = [
    { name: 'Live Groq API Key Literal', re: /\bgsk_[A-Za-z0-9]{24,}\b/ },
    { name: 'Private Key Block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
    {
      name: 'Committed Hex Auth Secret',
      re: /\bELEVN_AUTH_SECRET=[a-f0-9]{32,}\b/i,
      skipPlaceholder: /replace_with|placeholder|dummy|example/i,
    },
  ];

  const files: string[] = [];
  for (const r of scanRoots) {
    if (!fs.existsSync(r)) continue;
    if (fs.statSync(r).isDirectory()) {
      collectFilesRecursive(r, files);
    } else {
      files.push(r);
    }
  }

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    lines.forEach((lineText, idx) => {
      for (const pat of secretPatterns) {
        if (pat.re.test(lineText) && !(pat.skipPlaceholder && pat.skipPlaceholder.test(lineText))) {
          findings.push({
            file: path.relative(targetRoot, file) || path.basename(file),
            line: idx + 1,
            rule: pat.name,
          });
        }
      }
    });
  }

  const ok = findings.length === 0;
  console.log(JSON.stringify({ ok, scannedFiles: files.length, findings }, null, 2));
  return ok ? 0 : 1;
}

async function main() {
  const command = (process.argv[2] || '').toLowerCase();
  if (command === 'env-check') {
    process.exit(runEnvCheck());
  }
  if (command === 'db-verify') {
    process.exit(runDbVerify());
  }
  if (command === 'post-deploy') {
    process.exit(await runPostDeploySmoke());
  }
  if (command === 'db-migrate-test') {
    process.exit(runDisposableMigrationTest());
  }
  if (command === 'secret-scan') {
    process.exit(runSecretHygieneScan());
  }

  console.error(
    'Usage: tsx src/scripts/deploy-preflight.ts <env-check [--strict] | db-verify | db-migrate-test | secret-scan [--dir=...] | post-deploy [--url=http://127.0.0.1:3000]>'
  );
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Preflight failed');
  process.exit(1);
});
