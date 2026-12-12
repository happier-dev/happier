import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const gatePath = 'scripts/workspaces/commitGate.mjs';
const bootstrapPath = 'scripts/workspaces/commitGateBootstrap.mjs';
const formats = new Map([
  ['.mjs', 'module'], ['.js', 'module'], ['.cjs', 'commonjs'], ['.json', 'json'],
  ['.ts', 'module-typescript'], ['.mts', 'module-typescript'], ['.cts', 'commonjs-typescript'],
]);

/** Load publication code from one committed revision while keeping the checkout's
 * paths for import.meta.url and its installed external dependencies. */
export async function withCommittedCommitGate({
  repo, ref = 'HEAD', toolingRepo = fileURLToPath(new URL('../..', import.meta.url)), revision,
}, run) {
  const gitAt = cwd => (...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const git = gitAt(repo);
  toolingRepo = resolve(toolingRepo);
  const sameRepo = resolve(repo) === toolingRepo;
  const targetRef = git('rev-parse', '--symbolic-full-name', ref).toString().trim();
  const toolingGit = gitAt(toolingRepo);
  const gate = pathToFileURL(resolve(toolingRepo, gatePath));
  if (!sameRepo && !revision) return await run(await import(gate.href));
  const tip = revision ?? toolingGit('rev-parse', '--verify', sameRepo ? targetRef : 'HEAD').toString().trim();

  // Standalone packet fixtures can use the tool checkout to judge repositories
  // which carry no publication tooling of their own.
  if (!toolingGit('ls-tree', '--name-only', tip, '--', gatePath).length) {
    return await run(await import(gate.href));
  }
  const query = 'commit-gate';
  const scope = randomUUID();
  gate.searchParams.set(query, scope);
  const loaded = new Set([bootstrapPath]);
  const pathInTooling = url => {
    const path = relative(toolingRepo, fileURLToPath(url));
    const parts = path.split(sep);
    return path && parts[0] !== '..' && !isAbsolute(path) && !parts.includes('node_modules')
      ? parts.join('/') : undefined;
  };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === gate.href) return { url: specifier, shortCircuit: true };
      if (!context.parentURL?.startsWith('file:')
        || new URL(context.parentURL).searchParams.get(query) !== scope
        || !/^(?:file:|\.\.?\/)/u.test(specifier)) return next(specifier, context);
      const url = new URL(specifier, context.parentURL);
      if (!pathInTooling(url) || !formats.has(extname(url.pathname))) return next(specifier, context);
      url.searchParams.set(query, scope);
      return { url: url.href, shortCircuit: true };
    },
    load(specifier, context, next) {
      if (!specifier.startsWith('file:')) return next(specifier, context);
      const url = new URL(specifier);
      if (url.searchParams.get(query) !== scope) return next(specifier, context);
      const path = pathInTooling(url);
      const source = toolingGit('show', `${tip}:${path}`);
      loaded.add(path);
      return { format: formats.get(extname(path)), source, shortCircuit: true };
    },
  });
  const verifyTooling = sameRepo ? head => head === tip
    || !git('diff', '--name-only', tip, head, '--', ...loaded).length : undefined;
  try {
    return await run(await import(gate.href), verifyTooling);
  } finally {
    hooks.deregister();
  }
}

if (process.argv[1] === '--committed-gate') {
  const [, , toolingRepo, revision, ...args] = process.argv;
  const ref = args.find(arg => arg.startsWith('--ref='))?.slice(6);
  try {
    await withCommittedCommitGate({ repo: process.cwd(), ref, toolingRepo, revision },
      (gate, verifyTooling) => gate.runCommitGateCli(args, verifyTooling));
  } catch (error) {
    console.error(`commit gate unavailable: ${error.message}`);
    process.exitCode = 75;
  }
}
