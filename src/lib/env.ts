import fs from 'fs';
import path from 'path';
import { userHomeDir } from './home-dir';
import { getConfiguredPublicOrigin } from './security/public-origin';

export type ElevnRuntimeEnv = 'development' | 'test' | 'production';

export interface EnvValidationReport {
  ok: boolean;
  strict: boolean;
  env: ElevnRuntimeEnv;
  errors: string[];
  warnings: string[];
  summary: {
    databaseConfiguredExplicitly: boolean;
    authSecretSource: 'env' | 'file' | 'none';
    cronSecretConfigured: boolean;
    groqConfigured: boolean;
    backupDirConfiguredExplicitly: boolean;
    httpsCookiesForced: boolean;
    demoModeEnabled: boolean;
    logLevel: string;
    logFormat: string;
  };
}

const VALID_LOG_LEVELS = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']);
const VALID_LOG_FORMATS = new Set(['pretty', 'json']);
const VALID_BOOLEAN_STRINGS = new Set(['true', 'false']);

export function resolveRuntimeEnvName(): ElevnRuntimeEnv {
  const raw = process.env.NODE_ENV?.trim().toLowerCase();
  if (raw === 'production') return 'production';
  if (raw === 'test') return 'test';
  return 'development';
}

export function isDemoModeAllowed(): boolean {
  const raw = process.env.ELEVN_ALLOW_DEMO_MODE?.trim().toLowerCase();
  return raw !== 'false';
}

export function isHttpsCookieForced(): boolean {
  return process.env.ELEVN_FORCE_HTTPS_COOKIES?.trim().toLowerCase() === 'true';
}

/**
 * Checks whether a candidate filesystem path resides inside publicly served or code directories
 * (`src/`, `public/`, `.next/`, `node_modules/`) and therefore must not hold DB, backup, or secret files.
 */
export function isForbiddenAppTreePath(targetPath: string, projectRoot = process.cwd()): boolean {
  if (!targetPath || targetPath === ':memory:') return false;
  const resolvedRoot = path.resolve(projectRoot);
  const resolvedTarget = path.normalize(path.resolve(targetPath)).toLowerCase();
  const forbiddenDirs = ['src', 'public', '.next', 'node_modules'].map((dir) =>
    path.normalize(path.join(resolvedRoot, dir)).toLowerCase()
  );

  return forbiddenDirs.some(
    (forbidden) => resolvedTarget === forbidden || resolvedTarget.startsWith(forbidden + path.sep)
  );
}

/**
 * Resolves the active SQLite database file path across development, test, and production environments.
 * Respects `ELEVN_DB_PATH` cleanly across all modes while rejecting unsafe paths inside public/code trees.
 */
export function resolveConfiguredDatabasePath(explicitDbPath?: string): string {
  const candidate = explicitDbPath?.trim() || process.env.ELEVN_DB_PATH?.trim();
  if (!candidate) {
    return path.join(process.cwd(), 'elevn.db');
  }
  if (candidate === ':memory:') {
    return candidate;
  }
  const resolved = path.resolve(candidate);
  if (isForbiddenAppTreePath(resolved)) {
    throw new Error(
      `Unsafe database path '${candidate}': SQLite files must live outside src/, public/, .next/, and node_modules/.`
    );
  }
  return resolved;
}

export function resolveAuthSecretStatus(): {
  value: string | null;
  source: 'env' | 'file' | 'none';
  validLength: boolean;
  configuredInEnv: boolean;
} {
  const envSecret = process.env.ELEVN_AUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (envSecret) {
    return {
      value: envSecret.length >= 32 ? envSecret : null,
      source: 'env',
      validLength: envSecret.length >= 32,
      configuredInEnv: true,
    };
  }

  const secretPath = path.join(process.cwd(), '.elevn-auth-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const fileSecret = fs.readFileSync(secretPath, 'utf8').trim();
      if (fileSecret.length >= 32) {
        return {
          value: fileSecret,
          source: 'file',
          validLength: true,
          configuredInEnv: false,
        };
      }
    }
  } catch {
    // Ignore file permission checks when reporting status cleanly
  }

  return {
    value: null,
    source: 'none',
    validLength: false,
    configuredInEnv: false,
  };
}

function checkDirectoryWritable(dirPath: string): string | null {
  try {
    if (!fs.existsSync(dirPath)) {
      return `Directory does not exist: ${dirPath}`;
    }
    const stat = fs.statSync(dirPath);
    if (!stat.isDirectory()) {
      return `Path is not a directory: ${dirPath}`;
    }
    fs.accessSync(dirPath, fs.constants.R_OK | fs.constants.W_OK);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : `Directory not writable: ${dirPath}`;
  }
}

function validatePositiveIntEnv(name: string, errors: string[]): void {
  const raw = process.env[name]?.trim();
  if (!raw) return;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
    errors.push(`${name} must be an integer between 1 and 3650.`);
  }
}

/**
 * Validates runtime environment configuration without ever exposing raw secrets or API keys.
 * When `strict: true`, missing production prerequisites (e.g. `ELEVN_AUTH_SECRET` or writable persistent storage)
 * are treated as errors rather than warnings.
 */
export function validateRuntimeEnvironment(options?: {
  strict?: boolean;
  checkFilesystem?: boolean;
}): EnvValidationReport {
  const env = resolveRuntimeEnvName();
  const strict = options?.strict ?? (process.env.ELEVN_STRICT_ENV?.trim().toLowerCase() === 'true');
  const checkFs = options?.checkFilesystem ?? false;
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Database path & dev/prod isolation checks
  const rawDbEnv = process.env.ELEVN_DB_PATH?.trim();
  let resolvedDbPath = path.join(process.cwd(), 'elevn.db');
  if (rawDbEnv) {
    if (rawDbEnv === ':memory:') {
      if (env === 'production' && strict) {
        errors.push('ELEVN_DB_PATH cannot be ":memory:" in strict production mode.');
      }
      resolvedDbPath = rawDbEnv;
    } else {
      try {
        resolvedDbPath = resolveConfiguredDatabasePath(rawDbEnv);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Invalid ELEVN_DB_PATH configuration.');
      }
    }
  } else if (env === 'production') {
    const msg =
      'ELEVN_DB_PATH is not set; defaulting to elevn.db inside current working directory. Set an explicit persistent volume path in production.';
    if (strict) {
      warnings.push(msg);
    } else {
      warnings.push(msg);
    }
  }

  const devDbEnv = process.env.ELEVN_DEV_DB_PATH?.trim();
  if (env === 'production' && devDbEnv && rawDbEnv && path.resolve(devDbEnv) === resolvedDbPath) {
    errors.push('Production ELEVN_DB_PATH must not point to the same file as ELEVN_DEV_DB_PATH.');
  }

  if (checkFs && resolvedDbPath !== ':memory:') {
    const parentErr = checkDirectoryWritable(path.dirname(resolvedDbPath));
    if (parentErr) {
      errors.push(`Database storage directory is unavailable (${parentErr}).`);
    }
  }

  // 2. Authentication signing secret
  const authSecret = resolveAuthSecretStatus();
  if (authSecret.configuredInEnv && !authSecret.validLength) {
    errors.push('ELEVN_AUTH_SECRET / AUTH_SECRET must be at least 32 characters.');
  } else if (!authSecret.configuredInEnv) {
    if (env === 'production' && strict) {
      errors.push(
        'ELEVN_AUTH_SECRET (>= 32 chars) must be set explicitly in production environment variables for Edge middleware and restart-safe signing.'
      );
    } else if (env === 'production') {
      warnings.push(
        authSecret.source === 'file'
          ? 'ELEVN_AUTH_SECRET not set in env; Edge middleware falls back to Node session checks while reading .elevn-auth-secret.'
          : 'ELEVN_AUTH_SECRET is not set; using ephemeral/file fallback secret (sessions may reset across restarts).'
      );
    }
  }

  // 3. Cron endpoint secret
  const cronSecret = process.env.ELEVN_CRON_SECRET?.trim();
  if (cronSecret && cronSecret.length < 24) {
    errors.push('ELEVN_CRON_SECRET must be at least 24 characters when configured.');
  }

  // 4. Backup directory & rate limit store path hygiene
  const rawBackupDir = process.env.ELEVN_BACKUP_DIR?.trim();
  if (rawBackupDir) {
    if (isForbiddenAppTreePath(rawBackupDir)) {
      errors.push('ELEVN_BACKUP_DIR must reside outside src/, public/, .next/, and node_modules/.');
    } else if (checkFs) {
      const resolvedBackup = path.resolve(rawBackupDir);
      if (fs.existsSync(resolvedBackup)) {
        const err = checkDirectoryWritable(resolvedBackup);
        if (err) errors.push(`ELEVN_BACKUP_DIR is not writable (${err}).`);
      } else {
        const parentErr = checkDirectoryWritable(path.dirname(resolvedBackup));
        if (parentErr) errors.push(`Parent directory for ELEVN_BACKUP_DIR is not writable (${parentErr}).`);
      }
    }
  } else if (env === 'production') {
    const defaultBackupBase =
      process.platform === 'win32'
        ? path.join(process.env.LOCALAPPDATA?.trim() || path.join(userHomeDir(), 'AppData', 'Local'), 'elevn', 'backups')
        : path.join(userHomeDir(), '.elevn', 'backups');
    warnings.push(`ELEVN_BACKUP_DIR not set; backups default to ${defaultBackupBase}.`);
  }

  const rawRateLimitStore = process.env.ELEVN_RATE_LIMIT_STORE?.trim();
  if (rawRateLimitStore && isForbiddenAppTreePath(rawRateLimitStore)) {
    errors.push('ELEVN_RATE_LIMIT_STORE must reside outside src/, public/, .next/, and node_modules/.');
  }

  // 5. Numeric, boolean, and logging options
  validatePositiveIntEnv('ELEVN_BACKUP_RETENTION_DAILY', errors);
  validatePositiveIntEnv('ELEVN_BACKUP_RETENTION_WEEKLY', errors);
  validatePositiveIntEnv('ELEVN_BACKUP_RETENTION_MONTHLY', errors);

  const minFreeBytesRaw = process.env.ELEVN_BACKUP_MIN_FREE_BYTES?.trim();
  if (minFreeBytesRaw) {
    const parsedBytes = Number(minFreeBytesRaw);
    if (!Number.isFinite(parsedBytes) || parsedBytes < 0) {
      errors.push('ELEVN_BACKUP_MIN_FREE_BYTES must be a non-negative number.');
    }
  }

  const logLevel = process.env.ELEVN_LOG_LEVEL?.trim().toUpperCase() || (env === 'production' ? 'INFO' : 'WARN');
  if (process.env.ELEVN_LOG_LEVEL?.trim() && !VALID_LOG_LEVELS.has(logLevel)) {
    errors.push(`Invalid ELEVN_LOG_LEVEL '${process.env.ELEVN_LOG_LEVEL}'. Expected DEBUG|INFO|WARN|ERROR|FATAL.`);
  }

  const logFormat =
    process.env.ELEVN_LOG_FORMAT?.trim().toLowerCase() || (env === 'development' ? 'pretty' : 'json');
  if (process.env.ELEVN_LOG_FORMAT?.trim() && !VALID_LOG_FORMATS.has(logFormat)) {
    errors.push(`Invalid ELEVN_LOG_FORMAT '${process.env.ELEVN_LOG_FORMAT}'. Expected pretty|json.`);
  }

  const forceHttpsRaw = process.env.ELEVN_FORCE_HTTPS_COOKIES?.trim().toLowerCase();
  if (forceHttpsRaw && !VALID_BOOLEAN_STRINGS.has(forceHttpsRaw)) {
    errors.push("ELEVN_FORCE_HTTPS_COOKIES must be 'true' or 'false'.");
  }
  if (env === 'production' && forceHttpsRaw !== 'true') {
    warnings.push(
      'ELEVN_FORCE_HTTPS_COOKIES is not "true". Relying on x-forwarded-proto=https from TLS reverse proxy for Secure cookies.'
    );
  }

  const allowDemoRaw = process.env.ELEVN_ALLOW_DEMO_MODE?.trim().toLowerCase();
  if (allowDemoRaw && !VALID_BOOLEAN_STRINGS.has(allowDemoRaw)) {
    errors.push("ELEVN_ALLOW_DEMO_MODE must be 'true' or 'false'.");
  }

  const publicUrlRaw = process.env.ELEVN_PUBLIC_URL?.trim();
  if (publicUrlRaw && !getConfiguredPublicOrigin()) {
    errors.push('ELEVN_PUBLIC_URL must be an absolute http(s) URL, e.g. https://elevn.vercel.app');
  }

  const adminEmail = process.env.ELEVN_ADMIN_EMAIL?.trim();
  const adminPassword = process.env.ELEVN_ADMIN_PASSWORD ?? '';
  if (adminEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
    errors.push('ELEVN_ADMIN_EMAIL must be a valid email address.');
  }
  if (adminPassword && (adminPassword.length < 8 || !/[A-Za-z]/.test(adminPassword) || !/[0-9]/.test(adminPassword))) {
    errors.push('ELEVN_ADMIN_PASSWORD must be at least 8 characters with at least one letter and one number.');
  }
  if (adminEmail && !adminPassword) {
    warnings.push(
      'ELEVN_ADMIN_EMAIL is set without ELEVN_ADMIN_PASSWORD: an existing account is promoted, but none is created, so anyone could register that address first.'
    );
  }

  // 6. Groq API optional availability
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const groqConfigured = Boolean(groqKey && groqKey !== 'your_groq_api_key_here');
  if (!groqConfigured) {
    warnings.push(
      'GROQ_API_KEY is not configured; conversational phrasing uses deterministic analytical fallback.'
    );
  }

  return {
    ok: errors.length === 0,
    strict,
    env,
    errors,
    warnings,
    summary: {
      databaseConfiguredExplicitly: Boolean(rawDbEnv),
      authSecretSource: authSecret.source,
      cronSecretConfigured: Boolean(cronSecret && cronSecret.length >= 24),
      groqConfigured,
      backupDirConfiguredExplicitly: Boolean(rawBackupDir),
      httpsCookiesForced: isHttpsCookieForced(),
      demoModeEnabled: isDemoModeAllowed(),
      logLevel,
      logFormat,
    },
  };
}
