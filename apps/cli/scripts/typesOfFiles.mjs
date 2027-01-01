// The types of the named product files of the command line and of all they import: minutes instead of the whole check.
// Files that use a changed type are only read when they are named too.
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const files = process.argv.slice(2).filter(file => /^apps\/cli\/src\/.*\.tsx?$/.test(file) && !/\.(test|spec)\.|testkit|\.d\.ts$/.test(file) && existsSync(root + file));
if (!files.length) { console.error('Name product files under apps/cli/src, from the repository root.'); process.exit(64); }
const config = `apps/cli/tsconfig.files.${process.pid}.json`;
writeFileSync(root + config, JSON.stringify({
  extends: './tsconfig.json',
  compilerOptions: { incremental: false, composite: false, tsBuildInfoFile: null, declaration: false, noEmit: true, customConditions: ['happier-source'], paths: { '@/*': ['./src/*'] } },
  references: [], include: ['src/**/*.d.ts'], files: files.map(file => file.replace('apps/cli/', './')),
}));
console.log(`${files.length} files and what they import`);
// One checker takes 5 GB and fits any place for a run; four take 11.
const run = spawnSync(process.execPath, ['scripts/workspaces/runTypeScriptCli.mjs', '-p', config, '--checkers', '1'],
  { cwd: root, stdio: 'inherit', env: { GOMEMLIMIT: '16GiB', ...process.env } });
rmSync(root + config, { force: true });
console.log(run.status === 0 ? 'types clean' : `EXIT ${run.status ?? run.signal}`);
process.exit(run.status ?? 1);
