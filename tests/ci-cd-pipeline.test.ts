import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

describe('Prompt 34 — CI/CD Pipeline, Categorized Tests & Failure Scenarios', () => {
  const rootDir = process.cwd();
  const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const eslintBin = path.join(rootDir, 'node_modules', 'eslint', 'bin', 'eslint.js');
  const tsxBin = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');

  it('categorizes every test file in tests/ cleanly across test:unit, test:integration, and test:e2e', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    const extractTests = (scriptName: string) =>
      (pkg.scripts[scriptName] || '')
        .split(/\s+/)
        .filter((tok) => tok.startsWith('tests/') && tok.endsWith('.test.ts'))
        .map((tok) => path.basename(tok));

    const unitTests = extractTests('test:unit');
    const integrationTests = extractTests('test:integration');
    const e2eTests = extractTests('test:e2e');
    const allScriptTests = extractTests('test');

    assert.ok(unitTests.length >= 10);
    assert.ok(integrationTests.length >= 14);
    assert.ok(e2eTests.length >= 1);

    // Every categorized test has zero overlap and covers every *.test.ts on disk
    const categorizedSet = new Set([...unitTests, ...integrationTests, ...e2eTests]);
    assert.equal(
      categorizedSet.size,
      unitTests.length + integrationTests.length + e2eTests.length,
      'Duplicate test assignment found across unit/integration/e2e'
    );

    const diskTests = fs
      .readdirSync(path.join(rootDir, 'tests'))
      .filter((name) => name.endsWith('.test.ts'));
    for (const file of diskTests) {
      assert.ok(categorizedSet.has(file), `Test file missing from categorized scripts: ${file}`);
      assert.ok(allScriptTests.includes(file), `Test file missing from npm test script: ${file}`);
    }
  });

  it('configures GitHub Actions triggers, caches, summaries, migrations, and manual deploy gate', () => {
    const yml = fs.readFileSync(path.join(rootDir, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.ok(yml.includes('pull_request:'));
    assert.ok(yml.includes('push:'));
    assert.ok(yml.includes("tags: ['v*.*.*']"));
    assert.ok(yml.includes('workflow_dispatch:'));
    assert.ok(yml.includes('cache: "npm"'));
    assert.ok(yml.includes('.next/cache'));
    assert.ok(yml.includes('GITHUB_STEP_SUMMARY'));
    assert.ok(yml.includes('npm run db:migrate:test'));
    assert.ok(yml.includes('npm run ci:secrets'));
    assert.ok(yml.includes('npm run deploy:verify'));
    assert.ok(yml.includes('permissions:\n  contents: read'));
  });

  it('catches TypeScript, ESLint, failing test, and secret-leak failures cleanly on isolated scratch fixtures', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elevn-p34-fail-'));
    try {
      // 1. Controlled TypeScript failure scenario
      const badTsPath = path.join(tmpDir, 'bad-ts.ts');
      const tmpTsConfig = path.join(tmpDir, 'tsconfig.json');
      fs.writeFileSync(badTsPath, 'export const badCount: number = "not_a_number";\n', 'utf8');
      fs.writeFileSync(
        tmpTsConfig,
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true, target: 'ES2017', module: 'esnext' },
          include: ['bad-ts.ts'],
        }),
        'utf8'
      );
      const tsRes = spawnSync(process.execPath, [tscBin, '--noEmit', '--project', tmpTsConfig], {
        encoding: 'utf8',
      });
      assert.notEqual(tsRes.status, 0, 'Expected TypeScript check to fail on broken scratch file');
      assert.ok((tsRes.stdout + tsRes.stderr).includes('TS2322'));

      // 2. Controlled ESLint failure scenario
      const badLintPath = path.join(tmpDir, 'bad-lint.ts');
      fs.writeFileSync(badLintPath, 'export const badAny: any = 42;\n', 'utf8');
      const lintRes = spawnSync(
        process.execPath,
        [eslintBin, '--config', path.join(rootDir, 'eslint.config.mjs'), badLintPath],
        { cwd: tmpDir, encoding: 'utf8' }
      );
      assert.notEqual(lintRes.status, 0, 'Expected ESLint to fail on explicit any violation');
      assert.ok((lintRes.stdout + lintRes.stderr).includes('@typescript-eslint/no-explicit-any'));

      // 3. Controlled failing test scenario
      const badTestPath = path.join(tmpDir, 'bad.test.ts');
      fs.writeFileSync(
        badTestPath,
        `import { it } from 'node:test';\nimport assert from 'node:assert/strict';\nit('intentional failure', () => { assert.equal(1, 2); });\n`,
        'utf8'
      );
      const childTestEnv: NodeJS.ProcessEnv = { ...process.env };
      delete childTestEnv.NODE_TEST_CONTEXT;
      delete childTestEnv.NODE_CHANNEL_FD;
      const testRes = spawnSync(process.execPath, ['--import', 'tsx', '--test', badTestPath], {
        cwd: rootDir,
        env: childTestEnv,
        encoding: 'utf8',
      });
      assert.notEqual(
        testRes.status,
        0,
        `Expected node test runner to exit non-zero on failing assertion; got stdout=${testRes.stdout}`
      );

      // 4. Controlled secret leak detection scenario + clean repo verification
      const leakDir = path.join(tmpDir, 'leak-scan');
      fs.mkdirSync(leakDir, { recursive: true });
      fs.writeFileSync(
        path.join(leakDir, 'leaked.ts'),
        `export const key = "${'gsk_'}1234567890abcdef1234567890abcdef";\n`,
        'utf8'
      );
      const badSecretScan = spawnSync(
        process.execPath,
        [tsxBin, path.join(rootDir, 'src/scripts/deploy-preflight.ts'), 'secret-scan', `--dir=${leakDir}`],
        { cwd: rootDir, encoding: 'utf8' }
      );
      assert.notEqual(badSecretScan.status, 0, 'Expected secret-scan to fail on mock gsk_ literal');

      const cleanSecretScan = spawnSync(
        process.execPath,
        [tsxBin, path.join(rootDir, 'src/scripts/deploy-preflight.ts'), 'secret-scan'],
        { cwd: rootDir, encoding: 'utf8' }
      );
      assert.equal(cleanSecretScan.status, 0, `Clean repo secret scan failed: ${cleanSecretScan.stdout}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes disposable SQLite migration check safely without altering production data', () => {
    const migRes = spawnSync(
      process.execPath,
      [tsxBin, path.join(rootDir, 'src/scripts/deploy-preflight.ts'), 'db-migrate-test'],
      { cwd: rootDir, encoding: 'utf8' }
    );
    assert.equal(migRes.status, 0, `db-migrate-test failed: ${migRes.stderr}\n${migRes.stdout}`);
    const parsed = JSON.parse(migRes.stdout) as {
      ok: boolean;
      preMigrationBackupVerified: boolean;
      integrity: string;
      foreignKeyErrors: number;
      seededRecordPreserved: boolean;
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.preMigrationBackupVerified, true);
    assert.equal(parsed.integrity, 'ok');
    assert.equal(parsed.foreignKeyErrors, 0);
    assert.equal(parsed.seededRecordPreserved, true);
  });
});
