import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Remove stale `.next` artifacts (for example from a prior `next build`) so Next.js dev webpack chunks stay consistent.
// `.next/cache` is kept: it holds webpack's persistent compile cache (separate folders for development and
// production), so pages that compiled once do not have to compile from scratch again after every restart.
const nextDir = path.join(process.cwd(), '.next');
try {
  for (const entry of fs.readdirSync(nextDir)) {
    if (entry === 'cache') continue;
    fs.rmSync(path.join(nextDir, entry), { recursive: true, force: true });
  }
} catch {
  // `.next` does not exist yet, or files are locked externally: best-effort cleanup
}

const extraArgs = process.argv.slice(2);
const hasHost = extraArgs.includes('-H') || extraArgs.includes('--hostname');
const args = [
  './node_modules/next/dist/bin/next',
  'dev',
  ...(hasHost ? [] : ['-H', '127.0.0.1']),
  ...extraArgs,
];
const child = spawn(process.execPath, args, { stdio: 'inherit' });
child.on('exit', code => process.exit(code ?? 0));
