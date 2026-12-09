import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

interface PipelineStep {
  name: string;
  cmd: string;
  args: string[];
  env?: Record<string, string>;
}

const isQuick = process.argv.includes('--quick');
const rootDir = process.cwd();
const tmpCiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elevn-local-ci-'));

function runStep(step: PipelineStep): { ok: boolean; durationMs: number; exitCode: number } {
  const start = performance.now();
  console.log(`\n=== [CI] ${step.name} ===`);
  const result = spawnSync(step.cmd, step.args, {
    cwd: rootDir,
    stdio: 'inherit',
    env: step.env ? { ...process.env, ...step.env } : process.env,
  });
  const durationMs = Number((performance.now() - start).toFixed(0));
  const exitCode = result.status ?? 1;
  const ok = exitCode === 0 && !result.error;
  if (result.error) {
    console.error(`[CI ERROR] ${step.name}: ${result.error.message}`);
  }
  console.log(`--- [CI] ${step.name}: ${ok ? 'PASS' : `FAIL (exit ${exitCode})`} (${durationMs}ms) ---`);
  return { ok, durationMs, exitCode };
}

function main(): number {
  const tsxBin = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const eslintBin = path.join(rootDir, 'node_modules', 'eslint', 'bin', 'eslint.js');
  const nextBin = path.join(rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');

  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };

  const extractTestArgs = (scriptName: string): string[] => {
    const raw = pkg.scripts[scriptName] || '';
    return raw
      .split(/\s+/)
      .filter((tok) => tok.startsWith('tests/'));
  };

  const steps: PipelineStep[] = [
    {
      name: '1. TypeScript Typecheck',
      cmd: process.execPath,
      args: [tscBin, '--noEmit'],
    },
    {
      name: '2. Full Repository ESLint (src + tests)',
      cmd: process.execPath,
      args: [eslintBin, 'src', 'tests'],
    },
    {
      name: '3. Secret & Gitignore Hygiene Scan',
      cmd: process.execPath,
      args: [tsxBin, 'src/scripts/deploy-preflight.ts', 'secret-scan'],
    },
    {
      name: '4. Production Env Validation (Strict Disposable Config)',
      cmd: process.execPath,
      args: [tsxBin, 'src/scripts/deploy-preflight.ts', 'env-check', '--strict'],
      env: {
        NODE_ENV: 'production',
        ELEVN_AUTH_SECRET: 'ci_validation_placeholder_secret_minimum_32_characters_long',
        ELEVN_DB_PATH: path.join(tmpCiDir, 'ci-env-check.db'),
        ELEVN_BACKUP_DIR: path.join(tmpCiDir, 'backups'),
        ELEVN_FORCE_HTTPS_COOKIES: 'true',
      },
    },
    {
      name: '5. Disposable SQLite Migration & Integrity Check',
      cmd: process.execPath,
      args: [tsxBin, 'src/scripts/deploy-preflight.ts', 'db-migrate-test'],
    },
    {
      name: '6. Unit Tests',
      cmd: process.execPath,
      args: ['--import', 'tsx', '--test', ...extractTestArgs('test:unit')],
    },
  ];

  if (!isQuick) {
    steps.push(
      {
        name: '7. Integration Tests',
        cmd: process.execPath,
        args: ['--import', 'tsx', '--test', ...extractTestArgs('test:integration')],
      },
      {
        name: '8. End-to-End Tests',
        cmd: process.execPath,
        args: ['--import', 'tsx', '--test', ...extractTestArgs('test:e2e')],
      },
      {
        name: '9. Live Database Read-Only Verification',
        cmd: process.execPath,
        args: [tsxBin, 'src/scripts/deploy-preflight.ts', 'db-verify'],
      },
      {
        name: '10. Production Next.js Build',
        cmd: process.execPath,
        args: [nextBin, 'build'],
      }
    );
  }

  const pipelineStart = performance.now();
  const report: Array<{ step: string; ok: boolean; durationMs: number; exitCode: number }> = [];

  try {
    for (const step of steps) {
      const outcome = runStep(step);
      report.push({ step: step.name, ...outcome });
      if (!outcome.ok) {
        const totalMs = Number((performance.now() - pipelineStart).toFixed(0));
        console.error(
          '\n[CI SUMMARY FAILED]',
          JSON.stringify({ ok: false, totalMs, failedStep: step.name, results: report }, null, 2)
        );
        return outcome.exitCode || 1;
      }
    }

    const totalMs = Number((performance.now() - pipelineStart).toFixed(0));
    console.log(
      '\n[CI SUMMARY PASSED]',
      JSON.stringify({ ok: true, mode: isQuick ? 'quick' : 'full', totalMs, results: report }, null, 2)
    );
    return 0;
  } finally {
    fs.rmSync(tmpCiDir, { recursive: true, force: true });
  }
}

process.exit(main());
