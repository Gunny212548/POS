// PostToolUse hook for Write|Edit: format the file with Prettier, then typecheck
// the workspace package it belongs to. Exits 2 with tsc output on stderr so Claude
// sees type errors and must fix them; formatting never blocks.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

let raw = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) raw += chunk;

let file;
try {
  const input = JSON.parse(raw);
  file = input.tool_input?.file_path ?? input.tool_response?.filePath;
} catch {
  process.exit(0);
}
if (typeof file !== 'string' || !existsSync(file)) process.exit(0);

const root = path.resolve(import.meta.dirname, '../..');
const bin = (...p) => path.join(root, 'node_modules', ...p);

spawnSync(
  process.execPath,
  [bin('prettier', 'bin', 'prettier.cjs'), '--write', '--ignore-unknown', '--log-level', 'silent', file],
  {
    cwd: root,
    stdio: 'ignore',
  },
);

if (!/\.tsx?$/.test(file)) process.exit(0);
const match = file.replace(/\\/g, '/').match(/\/packages\/([^/]+)\//);
if (!match) process.exit(0);
const pkgDir = path.join(root, 'packages', match[1]);
if (!existsSync(path.join(pkgDir, 'tsconfig.json'))) process.exit(0);

const result = spawnSync(process.execPath, [bin('typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'], {
  cwd: pkgDir,
  encoding: 'utf8',
});
if (result.status !== 0) {
  process.stderr.write(`typecheck failed in packages/${match[1]}:\n${result.stdout}${result.stderr}`);
  process.exit(2);
}
