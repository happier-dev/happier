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
  const gateUrl = pathToFileURL(resolve(toolingRepo, gatePath));
  const publication = { arrivedAt: Date.now() };
  const retriedPrerequisites = new Set();
  const runAttempt = (loaded, verifyTooling) => run(loaded, verifyTooling, publication);
  try {
    const readTargetTip = () => git('rev-parse', '--verify', targetRef).toString().trim();
    let tip = revision ?? readTargetTip();

    // Standalone packet fixtures can use the tool checkout to judge repositories
    // which carry no publication tooling of their own.
    const committedTooling = (sameRepo || revision)
      && toolingGit('ls-tree', '--name-only', tip, '--', gatePath).length > 0;
    for (;;) {
      const result = committedTooling
        ? await runCommittedTooling({ toolingRepo, toolingGit, gateUrl, tip }, runAttempt)
        : await runAttempt(await import(gateUrl.href));
      const reason = result?.gate?.reason;
      if (reason?.code !== 'stale_publication_tooling' && reason?.code !== 'publication_worker_prerequisite') return result;
      const current = readTargetTip();
      if (committedTooling && current !== tip
        && toolingGit('diff', '--name-only', tip, current, '--', bootstrapPath).length) return result;
      if (reason.code === 'stale_publication_tooling') {
        if (!committedTooling || current === tip) return result;
      } else {
        const { renderer } = publication;
        if (!renderer || !reason.toolingTree || retriedPrerequisites.has(reason.toolingTree)) return result;
        retriedPrerequisites.add(reason.toolingTree);
        // The worker has ended its retained render. Settle that custody after
        // the writer has unwound, then let normal admission prepare its successor.
        delete publication.renderer;
        await renderer.close();
      }
      tip = current;
    }
  } finally {
    try {
      await publication.renderer?.close();
    } catch (error) {
      console.error(`WARNING HSTACK_PUBLICATION_WORKER_RELEASE: ${error.message}`);
    } finally {
      publication.releasePreparation?.();
    }
  }
}

async function runCommittedTooling({ toolingRepo, toolingGit, gateUrl, tip }, run) {
  const query = 'commit-gate';
  const scope = randomUUID();
  const gate = new URL(gateUrl);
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
  const verifyTooling = head => head === tip
    || !toolingGit('diff', '--name-only', tip, head, '--', ...loaded).length;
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
    let reportCandidate;
    const result = await withCommittedCommitGate({ repo: process.cwd(), ref, toolingRepo, revision }, (gate, verifyTooling, publication) => {
      const installSignals = !reportCandidate;
      reportCandidate = gate.reportCommitGateCandidate;
      return gate.runCommitGateCli(args, verifyTooling, { deferCandidateReport: true, installSignals, publication });
    });
    if (result && reportCandidate) process.exitCode = reportCandidate(result, args.includes('--dry'));
  } catch (error) {
    console.error(`commit gate unavailable: ${error.message}`);
    process.exitCode = 75;
  }
}
