#!/usr/bin/env node
import { mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitLane } from '../board/postBoardEntry.mjs';
import { commitLockfile, DEPENDENCY_INPUT } from './commitLockfile.mjs';
import { BUNDLED_MANIFEST_ASSET, changedBundledManifestFindings, commitPluginManifests,
  selectBundledManifestChecks } from './commitPluginManifests.mjs';
import { COMMIT_SOURCE_PATH, commitChangedPaths, commitLocalImportClosure,
  canReuseCommitImportCheck, commitProducerClosure, createRevisionViewReader, gitIn,
  recordedCommitImportInputsUnchanged } from './commitProducerClosure.mjs';
import { commitSourceSyntax } from './commitSourceSyntax.mjs';
import { commitMissingNames } from './commitMissingNames.mjs';
import { syncPublishedIndex } from './commitSharedIndex.mjs';
import { acquireCommitPreparation, PUBLICATION_LOCK_WAIT_NOTICE_MS, withCommitLock, withCommitPreparation } from './commitWriterLock.mjs';
import { COMMIT_GATE_EXIT, reportCommitPublicationSegment } from './commitGateStatus.mjs';
import { installCommitIndexExitSignals, registerCommitIndexScratch } from './commitGateScratch.mjs';

export { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
export { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';

const dependencyRefreshWriterBusy = error => error?.dependencyRefreshWriterBusy === true;

const pass = { verdict: 'pass', check: null, findings: [], notes: [] };
const refusal = (check, findings) => ({ verdict: 'refused', check, findings, notes: [] });
const stale = detail => ({ gate: refusal('stale_base', [detail]) });
const typeScriptPath = /\.(?:[cm]?ts|tsx)$/u;
const compilerConfig = /(?:^|\/)tsconfig[^/]*\.json$/u;
const changesProtocolSourceShape = paths => paths.some(({ path, status }) =>
  path.startsWith('packages/protocol/src/') && (status === 'A' || status === 'D'));
const migrationPath = /^(apps\/server\/prisma\/(?:(?:mysql|sqlite)\/)?migrations)\/([^/]+)\//u;
const migrationTimestamp = name => /^\d{14}(?=_|$)/u.exec(name)?.[0];

function migrationFindings(git, base, paths) {
  const changed = new Map();
  for (const { path } of paths) {
    const match = migrationPath.exec(path);
    if (!match) continue;
    const [, root, name] = match;
    if (!changed.has(root)) changed.set(root, new Set());
    changed.get(root).add(name);
  }
  const findings = [];
  for (const [root, names] of changed) {
    const existing = new Set(git(['ls-tree', '-d', '--name-only', '-z', base, '--', root + '/'])
      .split('\0').filter(Boolean).map(path => path.slice(root.length + 1)));
    const taken = new Set([...existing].map(migrationTimestamp).filter(Boolean));
    for (const name of names) {
      if (existing.has(name)) {
        findings.push(`${root}/${name}: existing migration directory is immutable`);
        continue;
      }
      const timestamp = migrationTimestamp(name);
      if (!timestamp) continue;
      if (taken.has(timestamp)) findings.push(`${root}/${name}: duplicate migration timestamp ${timestamp}`);
      taken.add(timestamp);
    }
  }
  return findings;
}

async function postCommitChecks({ repo, base, tree, paths, env, cacheDir, onCheck }) {
  const git = gitIn(repo);
  const readView = createRevisionViewReader(repo);
  const { commitPrismaRuntimeImports } = await import('./commitPrismaRuntimeImports.mjs');
  const { commitImportCycles } = await import('./commitImportCycles.mjs');
  const { commitExtensionBoundaries } = await import('./commitExtensionBoundaries.mjs');
  const { checkRollingGeneratedFreshness,
    touchesBundledPluginCompilerInputs } = await import('./commitTreeEntryLoads.mjs');
  const freshness = { repo, base, tree, env, paths: paths.map(row => row.path) };
  const scratch = cacheDir ?? mkdtempSync(join(tmpdir(), 'happier-post-commit-'));
  try {
    const rollingOwnsOutputs = git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim() === 'refs/heads/v0.3';
    const freshnessFailure = await checkRollingGeneratedFreshness({ ...freshness, onCheck, rollingOwnsOutputs });
    if (freshnessFailure) return refusal(freshnessFailure.check, freshnessFailure.findings);
    const runChecks = async checks => {
      for (const [check, run] of checks) {
        const findings = await run();
        if (findings.length) return refusal(check, findings);
        onCheck?.(check);
      }
    };
    const structural = await runChecks([
      ['UI style literal baseline', () => {
        const path = 'scripts/testing/lib/rawUiStyleBaseline.json';
        if (!paths.some(row => row.path === path && row.status === 'M')) return [];
        const read = rev => JSON.parse(git(['show', `${rev}:${path}`]));
        const before = read(base);
        return Object.entries(read(tree)).flatMap(([file, properties]) =>
          Object.entries(properties).flatMap(([property, count]) =>
            !Number.isSafeInteger(count) || count < 0 || count > (before[file]?.[property] ?? 0)
              ? [`${file}: ${property} baseline increase rejected (${count})`] : []));
      }],
      ['producer closure', () => commitProducerClosure({ repo, base, tree, readView, paths }).findings],
      ['Prisma runtime imports', () => commitPrismaRuntimeImports({ tree, paths, readView })],
      ['eager import cycle', () => commitImportCycles({ repo, base, tree, readView, cacheDir: join(scratch, 'import-cycles') }).findings],
      ['plugin import boundary', () => commitExtensionBoundaries({ repo, base, tree }).findings],
      ['plugin manifests', async () => (await commitPluginManifests({ repo, base, tree, cacheDir: scratch })).findings],
    ]);
    if (structural) return structural;
    return await runChecks([
      ['bundled plugin TypeScript', async () => {
        if (!touchesBundledPluginCompilerInputs(paths)) return [];
        const { commitTypeCoherenceFindings } = await import('./checkCommitTypeCoherence.mjs');
        return await commitTypeCoherenceFindings({ repo, base, tree, env, bundledPluginSources: true });
      }],
      ['type coherence', async () => {
        if (!paths.some(row => typeScriptPath.test(row.path))) return [];
        const { commitTypeCoherenceFindings } = await import('./checkCommitTypeCoherence.mjs');
        return await commitTypeCoherenceFindings({ repo, base, tree, env });
      }],
    ]) ?? pass;
  } finally {
    if (!cacheDir) rmSync(scratch, { recursive: true, force: true });
  }
}

export async function runCommitGate({ repo, base, tree, syntaxBase = base, env = process.env, phase = 'commit',
  cacheDir = env.P03_GATE_CACHE, onCheck, replay, intervening, importFindings, git = gitIn(repo) }) {
  const paths = commitChangedPaths({ repo, base, tree, git });
  if (replay) delete replay.failedImports;
  if (phase === 'post-commit') return await postCommitChecks({ repo, base, tree, paths, env, cacheDir, onCheck });
  const previous = !intervening && replay?.checked;
  const parentChanges = previous ? commitChangedPaths({ repo, base: previous.base, tree: base }) : [];
  const treeChanges = previous ? commitChangedPaths({ repo, base: previous.tree, tree }) : [];
  const moved = [...parentChanges, ...treeChanges];
  const sameSlice = test => Boolean(previous)
    && JSON.stringify(paths.filter(({ path }) => test(path)))
      === JSON.stringify(previous.paths.filter(({ path }) => test(path)));
  const manifestInputsMoved = treeChanges.some(({ path }) => BUNDLED_MANIFEST_ASSET.test(path)
    || path === 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
  if (!intervening && (!sameSlice(path => BUNDLED_MANIFEST_ASSET.test(path)) || manifestInputsMoved)) {
    const manifests = await changedBundledManifestFindings({ repo, tree, paths });
    if (manifests.length) return refusal('bundled plugin declaration assets', manifests);
  }
  const migrations = migrationFindings(git, base, paths);
  if (migrations.length) return refusal('migrations', migrations);
  if (paths.some(row => COMMIT_SOURCE_PATH.test(row.path))) {
    const sources = paths.filter(({ path }) => COMMIT_SOURCE_PATH.test(path));
    const prior = replay?.passed;
    if (intervening) {
      importFindings?.push(...prior.importFindings);
    } else {
      const sourcePaths = new Set(sources.map(({ path }) => path));
      const sameSourceSlice = sameSlice(path => COMMIT_SOURCE_PATH.test(path));
      const sameSyntax = sameSourceSlice && !treeChanges.some(({ path }) => sourcePaths.has(path));
      if (!sameSyntax && syntaxBase !== tree) {
        const started = performance.now();
        const syntax = await commitSourceSyntax({ repo, base: syntaxBase, tree });
        onCheck?.('syntax', Math.round(performance.now() - started));
        if (syntax.findings.length) return refusal('syntax', syntax.findings);
      }
      let observe = prior?.observe;
      let findings = prior?.importFindings;
      if (sameSourceSlice && prior
        && recordedCommitImportInputsUnchanged({ repo, observe, prior, base, tree, moved })) {
        onCheck?.('reused local import closure', 0);
      } else {
        observe = replay && { files: sourcePaths, missingDirectories: new Set(),
          reverseTerms: new Set(), workingSources: new Map() };
        const started = performance.now();
        ({ findings } = commitLocalImportClosure({ repo, base, tree, observe }));
        onCheck?.('local import closure', Math.round(performance.now() - started));
      }
      if (findings.length && !importFindings) {
        if (replay) replay.failedImports = observe;
        return refusal('local import closure', findings);
      }
      importFindings?.push(...findings);
      if (!sameSyntax || parentChanges.some(({ path }) => sourcePaths.has(path))) {
        const started = performance.now();
        const missingNames = await commitMissingNames({ repo, base, tree, paths: sources });
        onCheck?.('missing names', Math.round(performance.now() - started));
        if (missingNames.length) return refusal('missing names', missingNames);
      }
      if (replay) replay.passed = { base, tree, sources, observe, importFindings: findings };
    }
  }
  if (!intervening && paths.some(row => DEPENDENCY_INPUT.test(row.path))
    && (!sameSlice(path => DEPENDENCY_INPUT.test(path))
      || moved.some(({ path }) => DEPENDENCY_INPUT.test(path) || /(?:^|\/)\.gitattributes$/u.test(path)))) {
    const lockfile = commitLockfile({ repo, base, tree });
    if (lockfile.findings.length) return refusal('lockfile', lockfile.findings);
  }
  // Path status uses --no-renames, so a rename is a deletion and an addition.
  if (!intervening && changesProtocolSourceShape(paths)) {
    const { checkCommitGeneratedOutputFreshness, recordedGeneratedInputsChanged } = await import('./commitTreeEntryLoads.mjs');
    if (!sameSlice(path => path.startsWith('packages/protocol/src/')) || !replay?.protocolInputs
      || recordedGeneratedInputsChanged(replay.protocolInputs, treeChanges.map(({ path }) => path))) {
      const inputs = new Set();
      const findings = await checkCommitGeneratedOutputFreshness({
        repo, tree, protocolOnly: true, paths: ['packages/protocol'],
        env: { ...env, HAPPIER_WORKSPACE_BUILD_MODE: 'strict' },
        recordInputs: captured => captured.forEach(path => inputs.add(path)),
      });
      if (findings.length) return refusal('Protocol exports', [
        ...findings,
        'Regenerate with pnpm --filter @happier-dev/protocol generate:exports and include the generated files in the packet.',
      ]);
      if (replay) replay.protocolInputs = [...inputs];
    }
  } else if (replay && !intervening) {
    delete replay.protocolInputs;
  }
  if (replay && !intervening) replay.checked = { base, tree, paths };
  return pass;
}

export function formatCommitGateIncomplete(result) {
  return `commit gate incomplete (${result.check}): ${JSON.stringify(result.reason)}`;
}

export function formatCommitGateRefusal(result) {
  return `commit gate refused (${result.check}):\n${result.findings.map(row => `- ${row}`).join('\n')}`;
}

function publishToOrigin(git, { head, commit, ref, checkedOut }) {
  const incomplete = (code, message) => ({ gate: {
    verdict: 'incomplete', check: 'origin publication', reason: { code, message },
  } });
  try {
    git(['push', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${commit}:${ref}`]);
    return;
  } catch (error) {
    const tracking = 'refs/remotes/origin/v0.3';
    let remote;
    try {
      git(['fetch', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', 'origin', `+${ref}:${tracking}`]);
      remote = git(['rev-parse', '--verify', tracking]).trim();
    } catch (fetchError) {
      return incomplete('origin_unavailable', `Origin push and recovery fetch failed (Git exits ${error.status ?? 'unavailable'} and ${fetchError.status ?? 'unavailable'}). Replay the packet when origin is reachable.`);
    }
    // The receive side can finish before a transport failure reaches the writer.
    if (remote === commit) return;
    if (remote === head) {
      return incomplete('origin_push_failed', `Origin rejected the push (Git exit ${error.status ?? 'unavailable'}). Check the configured push access and replay the packet.`);
    }
    try {
      git(['merge-base', '--is-ancestor', head, remote]);
    } catch {
      return incomplete('origin_requires_reconciliation', `Local ${ref} at ${head} cannot fast-forward to origin at ${remote}. Reconcile both histories before replaying.`);
    }
    try {
      if (checkedOut) {
        // Git protects local index and worktree changes during a fast-forward.
        git(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', remote]);
      } else {
        git(['update-ref', '-m', 'fast-forward from origin before publication', ref, remote, head]);
      }
    } catch {
      return incomplete('origin_fast_forward_failed', `Could not fast-forward ${ref} to ${remote}. Preserve local changes and reconcile the checkout before replaying.`);
    }
    return { retryOrigin: true };
  }
}

export const supportsRollingGeneratedOutputs = true;

export async function finalizeFrozenCommit(options, beforePublish, withPublicationLock = withCommitLock) {
  const { repo, candidate, publication, ref = 'HEAD', rollingGeneratedOutputs } = options;
  const target = gitIn(repo)(['rev-parse', '--symbolic-full-name', ref]).trim();
  if (target !== 'refs/heads/v0.3') return await finalizeAdmittedCommit(options, beforePublish, withPublicationLock, false);
  const git = gitIn(repo);
  const base = git(['rev-parse', candidate + '^']).trim();
  const tree = git(['rev-parse', candidate + '^{tree}']).trim();
  const paths = commitChangedPaths({ repo, base, tree }).map(({ path }) => path);
  const { publicationRenderScope } = await import('./commitTreeEntryLoads.mjs');
  const scope = rollingGeneratedOutputs ? 'none' : await publicationRenderScope({ repo, base, tree, paths });
  const render = scope !== 'none';
  const run = (scopedOnly = false) => finalizeAdmittedCommit(options, beforePublish, withPublicationLock, scopedOnly, render);
  const scoped = scope === 'scoped';
  const admission = { repo, render, scoped, onWait: () => {
    reportCommitPublicationSegment('preparation-queued', { candidate, render, scoped });
  } };
  // Keep the seat across reloads when its class still matches.
  if (publication?.releasePreparation && (scoped || (publication.preparationRender ?? true) !== render)) {
    publication.releasePreparation();
    delete publication.releasePreparation;
  }
  if (!publication || scoped) return await withCommitPreparation(admission, run);
  publication.preparationRender = render;
  publication.releasePreparation ??= await acquireCommitPreparation(admission);
  return await run();
}

async function finalizeAdmittedCommit({
  repo, candidate, label = 'commit-partial', ref = 'HEAD', dry = false, sign = false, verifyTooling,
  rollingGeneratedOutputs = false, rollingGeneratedInputs, publication = {},
}, beforePublish, withPublicationLock = withCommitLock, scopedOnly, render) {
  const runGit = gitIn(repo);
  let replayDeadline;
  const git = (args, options) => {
    if (replayDeadline === undefined) return runGit(args, options);
    const remaining = Math.ceil(replayDeadline - performance.now());
    if (remaining <= 0) throw Object.assign(new Error('Publication replay exceeded its budget'), { code: 'ETIMEDOUT' });
    return runGit(args, { ...options, timeout: remaining, killSignal: 'SIGKILL' });
  };
  const [, base, ...mergeParents] = git(['rev-list', '--parents', '-1', candidate]).trim().split(' ');
  if (!base) throw new Error('a candidate must have a parent');
  const targetRef = git(['rev-parse', '--symbolic-full-name', ref]).trim();
  const pushToOrigin = !dry && targetRef === 'refs/heads/v0.3'
    && git(['remote']).split('\n').includes('origin');
  const gatePath = 'scripts/workspaces/commitGate.mjs';
  const checkTooling = (head, boundary) => {
    if (targetRef !== 'refs/heads/v0.3') return;
    if (verifyTooling) {
      if (verifyTooling(head)) return;
    } else {
      // An already-running pre-cutover writer can still verify its loaded function.
      if (!git(['ls-tree', '--name-only', head, '--', gatePath]).trim()) return;
      const source = git(['show', `${head}:${gatePath}`]);
      if (source.includes(finalizeFrozenCommit.toString()) && source.includes(finalizeAdmittedCommit.toString())) return;
    }
    reportCommitPublicationSegment('stale-tooling', { candidate, head, boundary });
    return { gate: { verdict: 'incomplete', check: 'publication tooling',
      reason: { code: 'stale_publication_tooling', message: 'Replay on current tooling', head } } };
  };
  const currentTooling = boundary => checkTooling(git(['rev-parse', '--verify', targetRef]).trim(), boundary);
  const toolingAtStart = currentTooling('start');
  if (toolingAtStart) return toolingAtStart;
  const lane = commitLane(git, candidate);
  if (targetRef === 'refs/heads/v0.3' && !lane) {
    return { gate: refusal('commit lane', ['Add one Lane: <board name> trailer to the commit message.']) };
  }
  const originalTree = git(['rev-parse', `${candidate}^{tree}`]).trim();
  const changedRows = commitChangedPaths({ repo, base, tree: originalTree });
  const changedPaths = changedRows.map(({ path }) => path);
  const { isRollingGeneratedOutput, isWebsiteActionCatalogOutput, needsRegisteredGeneration, registeredReplayOutputs,
    renderRegisteredGeneratedOutputs, renderBundledManifestPublication, renderRuntimeGeneratedOutputs,
    runtimeGeneratedInputsChanged, recordedGeneratedInputsChanged, rollingGeneratedInputsChanged,
    defersSharedBundledPluginRender, isRollingDeferredPluginOutput,
    isProductGeneratedOutput, renderRegisteredProductOutputs, renderBundledProductOutputs } = await import('./commitTreeEntryLoads.mjs');
  const rollingOutput = path => isRollingGeneratedOutput(path)
    || (rollingGeneratedInputs?.length > 0 && isRollingDeferredPluginOutput(path));
  if (rollingGeneratedOutputs && (mergeParents.length || !changedPaths.length
    || !changedPaths.every(rollingOutput))) {
    return { gate: refusal('rolling generated outputs', ['The rolling writer may publish only registered outputs from its renderer.',
      ...changedPaths.filter(path => !rollingOutput(path)).map(path => `${path}: requires the source publication gate`),
    ]) };
  }
  const usesRollingWriter = targetRef === 'refs/heads/v0.3';
  const excludedOutputs = rollingGeneratedOutputs ? [] : changedPaths.filter(usesRollingWriter
    ? isRollingGeneratedOutput : isWebsiteActionCatalogOutput);
  const suppliedProducts = usesRollingWriter && !rollingGeneratedOutputs
    ? changedPaths.filter(isProductGeneratedOutput) : [];
  const generated = !usesRollingWriter && needsRegisteredGeneration({ repo, tree: originalTree, paths: changedPaths });
  const { selected, sharedRoots, generatorChanged } = selectBundledManifestChecks(changedPaths, { includeOutputChanges: false });
  const renderManifests = !usesRollingWriter && !mergeParents.length
    && (selected.size > 0 || sharedRoots.size > 0 || generatorChanged);
  const mayGenerate = generated || renderManifests;
  const readHead = () => git(['rev-parse', '--verify', targetRef]).trim();
  let manifestOutputs = [];
  if (renderManifests && changedPaths.some(path => BUNDLED_MANIFEST_ASSET.test(path))) {
    const { planBundledManifestPublication } = await import('./commitTreeEntryLoads.mjs');
    const plan = await planBundledManifestPublication({ repo, tree: originalTree, paths: changedPaths });
    manifestOutputs = plan?.outputs.filter(path => changedPaths.includes(path)) ?? [];
  }
  let scratch;
  let syncIndex = false;
  let published = false;

  const replaceOutputs = (tree, entries, env) => {
    if (!entries.length) return tree;
    const existing = new Map(git(['ls-tree', '-z', tree, '--', ...entries.map(([path]) => path)])
      .split('\0').filter(Boolean).map(row => {
        const [entry, path] = row.split('\t');
        return [path, entry];
      }));
    const updates = entries.flatMap(([path, output]) => {
      if (!output) return existing.has(path) ? [`0 ${'0'.repeat(tree.length)}\t${path}\n`] : [];
      const { mode, blob } = output;
      return existing.get(path) === `${mode} blob ${blob}` ? [] : [`${mode} ${blob}\t${path}\n`];
    });
    if (!updates.length) return tree;
    git(['read-tree', tree], { env });
    git(['update-index', '--index-info'], { env, input: updates.join('') });
    return git(['write-tree'], { env }).trim();
  };
  const decodeOutput = ({ mode, content }) => {
    if ((mode !== '100644' && mode !== '100755') || typeof content !== 'string') {
      throw new Error('Invalid generated publication output');
    }
    return { mode, blob: git(['hash-object', '-w', '--stdin'], { input: Buffer.from(content, 'base64') }).trim() };
  };
  const replay = {};
  const prepare = async (head, retainedOutputs = [], intervening, preparedRuntime, preparedBundle, previousRuntime) => {
    const prepareStarted = performance.now();
    if (rollingGeneratedOutputs && head !== base && !intervening) {
      const moved = commitChangedPaths({ repo, base, tree: head }).map(({ path }) => path);
      if (!rollingGeneratedInputs || await rollingGeneratedInputsChanged({ repo, tree: head, paths: moved,
        inputs: rollingGeneratedInputs })) return stale('HEAD changed inputs since the generated files were rendered.');
    }
    const staleTooling = checkTooling(head, 'prepare');
    if (staleTooling) return staleTooling;
    let commit = candidate;
    let tree = originalTree;
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    const exclude = [
      ...excludedOutputs.filter(path => !retainedOutputs.includes(path)),
      ...(generated ? registeredReplayOutputs({ repo, tree: originalTree, paths: changedPaths }) : []),
      ...manifestOutputs,
    ];
    if (head !== base) {
      if (mergeParents.length) return { gate: refusal('merge_base_moved', [`Expected ${base}; found ${head}.`]) };
      try {
        git(['merge-base', '--is-ancestor', base, head]);
      } catch (error) {
        if (error.status !== 1) throw error;
        return stale(`Packet base ${base} is no longer an ancestor of ${head}.`);
      }
    }
    if (head !== base || exclude.length) {
      const delta = git(['diff', '--binary', '--full-index', '--no-renames',
        '--no-ext-diff', '--no-textconv', '-U3', base, candidate, '--',
        ...exclude.map(path => `:(exclude,literal)${path}`)], { encoding: 'buffer' });
      git(['read-tree', head], { env });
      try {
        if (delta.length) git(['-c', 'apply.ignoreWhitespace=false', 'apply', '--3way', '--cached', '--whitespace=nowarn', '-'],
          { input: delta, env });
      } catch (error) {
        if (error.status !== 1) throw error;
        const conflicts = git(['diff', '--name-only', '--diff-filter=U', '-z'], { env })
          .split('\0').filter(Boolean);
        return stale(conflicts.length ? `Patch conflicts with HEAD in: ${conflicts.join(', ')}.` : 'Patch could not be applied to HEAD.');
      }
      tree = git(['write-tree'], { env }).trim();
    }
    if (mayGenerate) reportCommitPublicationSegment('patch-replayed', { candidate, head, tree,
      elapsedMs: Math.round(performance.now() - prepareStarted) });
    if (generated) {
      const outputs = await renderRegisteredGeneratedOutputs({ repo, tree, paths: changedPaths, env: process.env });
      tree = replaceOutputs(tree, outputs.map(([path, output]) => {
        if (typeof path !== 'string' || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')
          || /[\t\r\n\0]/u.test(path)) throw new Error(`Invalid generated path: ${path}`);
        return [path, output === null ? null : decodeOutput(output)];
      }), env);
    }
    if (renderManifests) {
      const packet = await renderBundledManifestPublication({ repo, tree, paths: changedPaths, env: process.env });
      if (packet?.findings?.length) return { gate: refusal('bundled manifest generation', packet.findings) };
      const files = packet?.files ?? [];
      tree = replaceOutputs(tree, files.map(([path, content]) => {
        if (!BUNDLED_MANIFEST_ASSET.test(path)) throw new Error(`Unexpected bundled manifest output: ${path}`);
        return [path, decodeOutput({ mode: '100644', content })];
      }), env);
    }
    // Reject invalid merged source before the first expensive render. Only the
    // renderer's delta still needs parsing on this pass. Replays use the normal gate.
    let syntaxBase = head;
    if (render && !replay.checked && !preparedRuntime && !intervening) {
      const started = performance.now();
      const syntax = await commitSourceSyntax({ repo, base: head, tree });
      reportCommitPublicationSegment('replay-check', {
        candidate, head, tree, check: 'authored-syntax', elapsedMs: Math.round(performance.now() - started),
      });
      if (syntax.findings.length) return { gate: refusal('syntax', syntax.findings) };
      syntaxBase = tree;
    }
    let runtime = preparedRuntime;
    if (usesRollingWriter && !rollingGeneratedOutputs) {
      if (!runtime) {
        const started = performance.now();
        try {
          const options = { repo, base: head, tree, paths: changedPaths, env: process.env };
          const bundled = preparedBundle ?? (defersSharedBundledPluginRender(changedPaths)
            ? undefined : await renderBundledProductOutputs({ ...options, scopedOnly }));
          if (bundled?.requiresFullPreparation) return bundled;
          if (bundled?.findings?.length) return { gate: refusal('bundled manifest generation', bundled.findings) };
          const bundleEntries = (bundled?.files ?? []).map(([path, content]) => [path,
            content === null ? null : decodeOutput({ mode: '100644', content })]);
          const bundledTree = replaceOutputs(tree, bundleEntries, env);
          const paths = new Set([...changedPaths, ...bundleEntries.map(([path]) => path)]);
          const translations = !bundled?.translations;
          let inline;
          let actionRoutingMs;
          const previousInline = previousRuntime?.inline;
          if (previousInline?.inputs.length && previousInline.translations === translations) {
            // Compare the tree the inline writers actually read. A manifest can enter or
            // leave the render selection even when HEAD now supplies identical bytes.
            const moved = commitChangedPaths({ repo, base: previousInline.tree, tree: bundledTree, git }).map(({ path }) => path);
            moved.push(...paths.symmetricDifference(previousInline.paths));
            if (!runtimeGeneratedInputsChanged({
              repo, base: previousInline.tree, tree: bundledTree, paths: moved, inputs: previousInline.inputs, git,
            })) inline = previousInline;
          }
          if (!inline) {
            const rendered = await renderRuntimeGeneratedOutputs({
              ...options, tree: bundledTree, translations, scopedOnly: scopedOnly && !bundled, paths: [...paths],
            });
            if (rendered.requiresFullPreparation) return rendered;
            actionRoutingMs = rendered.actionRoutingMs;
            const entries = rendered.files.map(([path, content]) => [path, {
              mode: '100644', blob: git(['hash-object', '-w', '--stdin'], { input: content }).trim(),
            }]);
            inline = { tree: bundledTree, paths, translations, entries, inputs: rendered.inputs, verified: rendered.verified };
          }
          const inlineTree = replaceOutputs(bundledTree, inline.entries, env);
          const projections = await renderRegisteredProductOutputs({ ...options, tree: inlineTree }, previousRuntime?.dto);
          const projectedEntries = projections.entries.map(([path, output]) => [
            path, output === null ? null : decodeOutput(output),
          ]);
          const entries = [...bundleEntries, ...inline.entries, ...projectedEntries];
          const unverifiable = suppliedProducts.filter(path => !inline.verified(path)
            && !projections.verified(path) && !bundled?.verified(path));
          if (unverifiable.length) return { gate: refusal('runtime generated outputs',
            unverifiable.map(path => `${path}: no owning renderer verified this change`)) };
          const repaired = replaceOutputs(inlineTree, projectedEntries, env);
          const changed = new Set(commitChangedPaths({ repo, base: tree, tree: repaired }).map(({ path }) => path));
          const staleProducts = suppliedProducts.filter(path => changed.has(path));
          if (staleProducts.length) return { gate: refusal('runtime generated outputs',
            staleProducts.map(path => `${path}: prepared copy differs from the owning renderer`)) };
          const bundledInputs = bundled ? [...bundled.inputs, ...bundleEntries.map(([path]) => path)] : [];
          // Only the renderer's own changes can authorize an exact checkout
          // update. Packet-supplied paths retain ordinary deletion protection.
          for (const path of packetPaths) changed.delete(path);
          runtime = { entries, bundled, bundledInputs, inline, dto: projections.dto, renderedPaths: changed,
            inputs: [...bundledInputs, ...projections.inputs, ...inline.inputs] };
          tree = repaired;
          if (entries.length) reportCommitPublicationSegment('runtime-generated', {
            candidate, head, elapsedMs: Math.round(performance.now() - started), actionRoutingMs,
          });
        } catch (error) {
          const staleTooling = currentTooling('runtime-generated');
          if (staleTooling) return staleTooling;
          if (dependencyRefreshWriterBusy(error)) throw error;
          return { gate: refusal('runtime generated outputs', [
            error.message, ...suppliedProducts.map(path => `${path}: not verified`),
          ]) };
        }
      } else tree = replaceOutputs(tree, runtime.entries, env);
    }
    const checksStarted = performance.now();
    const importFindings = rollingGeneratedOutputs ? [] : undefined;
    const replayGate = await runCommitGate({ repo, base: head, tree, syntaxBase, env: process.env, replay, intervening, importFindings, git,
      onCheck: (check, elapsedMs) => reportCommitPublicationSegment('replay-check', {
        candidate, head, tree, check, elapsedMs,
      }) });
    if (mayGenerate) reportCommitPublicationSegment('replay-checked', { candidate, head, tree,
      verdict: replayGate.verdict, elapsedMs: Math.round(performance.now() - checksStarted) });
    if (replayGate.verdict !== 'pass') {
      const changedTooling = currentTooling('replay-check');
      if (changedTooling) return changedTooling;
      const failedImports = replay.failedImports;
      if (!intervening && failedImports && !retainedOutputs.length) {
        // A source rename can require the lane's exact generated module until the
        // rolling writer derives its authoritative bytes on the published source.
        const required = excludedOutputs.filter(path => COMMIT_SOURCE_PATH.test(path)
          && (failedImports.files.has(path)
            || [...failedImports.missingDirectories].some(dir => path.startsWith(dir + '/'))));
        if (required.length) return await prepare(head, required, undefined, runtime);
      }
      return { gate: replayGate };
    }
    if (head !== base || tree !== originalTree) {
      if (tree === git(['rev-parse', `${head}^{tree}`]).trim()) return stale('Patch is already present in HEAD.');
      const [name, email, date] = git(['show', '-s', '--format=%an%x00%ae%x00%aI', candidate]).trimEnd().split('\0');
      const message = git(['cat-file', 'commit', candidate], { encoding: 'buffer' });
      commit = git(['commit-tree', ...(sign ? ['-S'] : []), tree, '-p', head, ...mergeParents.flatMap(parent => ['-p', parent]), '-F', '-'], {
        input: message.subarray(message.indexOf('\n\n') + 2),
        env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date },
      }).trim();
    }
    return { commit, head, tree, retainedOutputs, runtime, importFindings };
  };
  const workerFree = !sign && !mayGenerate && !mergeParents.length
    && (rollingGeneratedOutputs ? Boolean(rollingGeneratedInputs)
      : changedPaths.every(path => !BUNDLED_MANIFEST_ASSET.test(path) || excludedOutputs.includes(path)));
  const packetPaths = new Set(changedPaths);
  const rebaseWithoutWorker = async (head, currentHead, { retainedOutputs, runtime }) => {
    const intervening = commitChangedPaths({ repo, base: head, tree: currentHead, git });
    if (intervening.some(({ path }) => packetPaths.has(path) || DEPENDENCY_INPUT.test(path) || compilerConfig.test(path))) return;
    if (intervening.some(({ path }) => replay.passed?.observe.compilerInputs?.has(path))) return;
    // The frozen lockfile check materializes dependency inputs with git archive.
    if (changedPaths.some(path => DEPENDENCY_INPUT.test(path))
      && intervening.some(({ path }) => /(?:^|\/)\.gitattributes$/u.test(path))) return;
    const movedPaths = intervening.map(({ path }) => path);
    if (rollingGeneratedOutputs && await rollingGeneratedInputsChanged({
      repo, tree: currentHead, paths: movedPaths, inputs: rollingGeneratedInputs, git,
    })) return;
    if (replay.protocolInputs && recordedGeneratedInputsChanged(replay.protocolInputs, movedPaths)) return;
    if (runtime?.inputs.length && runtimeGeneratedInputsChanged({
      repo, base: head, tree: currentHead, paths: movedPaths, inputs: runtime.inputs, git, conservative: true,
    })) return;
    if (replay.passed) {
      reportCommitPublicationSegment('lock-step-start', { candidate, head: currentHead, step: 'import inputs' });
      if (!canReuseCommitImportCheck({ git, base: currentHead, prior: replay.passed, intervening })) return;
    }
    reportCommitPublicationSegment('lock-step-start', { candidate, head: currentHead, step: 'apply checked packet' });
    return await prepare(currentHead, retainedOutputs, intervening, runtime);
  };
  const publish = prepared => {
    if (prepared.gate || prepared.requiresFullPreparation) return prepared;
    const { commit, head, tree, importFindings } = prepared;
    if (!dry) {
      reportCommitPublicationSegment('lock-step-start', { candidate, head, step: 'publish' });
      const changedTooling = currentTooling('publish');
      if (changedTooling) return changedTooling;
      beforePublish?.({ commit, head, tree });
      syncIndex = git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim() === targetRef
        && git(['rev-parse', '--is-bare-repository']).trim() === 'false';
      if (pushToOrigin) {
        const remote = publishToOrigin(git, { head, commit, ref: targetRef, checkedOut: syncIndex });
        if (remote) return remote;
        published = true;
      }
      if (syncIndex) {
        // A killed process cannot report recovery after the ref has already moved.
        writeSync(2, `shared index: if interrupted after publication, run from the checkout: node scripts/git/commitFromPrivateIndex.mjs --sync-commit ${commit}\n`);
      }
      try {
        git(['update-ref', '-m', label, targetRef, commit, head]);
        published = true;
      } catch (error) {
        if (git(['rev-parse', '--verify', targetRef]).trim() !== head) {
          if (pushToOrigin) return { gate: { verdict: 'incomplete', check: 'origin publication',
            reason: { code: 'local_ref_moved_after_push', message: `Origin accepted ${commit}, but the local ref moved. Reconcile from origin.` } } };
          return stale('HEAD advanced during compare-and-swap. Resubmit the patch.');
        }
        throw error;
      }
    }
    return { commit, head, tree,
      ...(prepared.runtime?.renderedPaths.size ? { renderedPaths: prepared.runtime.renderedPaths } : {}),
      ...(importFindings?.length ? { importFindings: [...new Set(importFindings)] } : {}) };
  };

  let result;
  scratch = mkdtempSync(join(tmpdir(), 'happier-commit-replay-'));
  const removeScratch = registerCommitIndexScratch(scratch);
  try {
    const finalize = run => {
      if (dry) return run();
      const requested = performance.now();
      return withPublicationLock({ repo, lane }, () => {
        reportCommitPublicationSegment('lock-acquired', { candidate, waitMs: Math.round(performance.now() - requested) });
        return run();
      });
    };
    const waitForRenderDependencies = async () => {
      const { withDependencyConsumption } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
      // Keep preparation admission while the existing writer finishes, without
      // holding the publication ref lock or starting another dependency refresh.
      await withDependencyConsumption({ installDir: repo, refresh: false }, () => {});
    };
    let previous;
    publication.lostWriterTurns ??= 0;
    const prepareHead = async head => {
      const started = performance.now();
      let runtime;
      let bundled;
      if (previous?.runtime) {
        const moved = commitChangedPaths({ repo, base: previous.head, tree: head }).map(({ path }) => path);
        if (!runtimeGeneratedInputsChanged({
          repo, base: previous.head, tree: head, paths: moved, inputs: previous.runtime.inputs,
        })) {
          runtime = previous.runtime;
          reportCommitPublicationSegment('runtime-generated-reused', { candidate, head, checkedHead: previous.head });
        } else if (previous.runtime.bundledInputs.length
          && !recordedGeneratedInputsChanged(previous.runtime.bundledInputs, moved)) {
          bundled = previous.runtime.bundled;
          reportCommitPublicationSegment('bundled-runtime-reused', { candidate, head, checkedHead: previous.head });
        }
      }
      const prepared = await prepare(head, [], undefined, runtime, bundled, previous?.runtime)
        .then(value => ({ value }), error => ({ error }));
      // A refused preparation can also lose its turn before the gate can
      // return the refusal. Time it without treating its checks as reusable.
      publication.preparationMs = Math.max(publication.preparationMs ?? 0, performance.now() - started);
      if (prepared.value?.commit) previous = prepared.value;
      return prepared;
    };
    do {
      if (!dry && publication.lostWriterTurns >= 2 && publication.preparationMs > 0) {
        const budgetMs = Math.ceil(2 * publication.preparationMs);
        let pending;
        result = await finalize(async () => {
          const head = readHead();
          const started = performance.now();
          reportCommitPublicationSegment('lock-step-start', { candidate, head, step: 'protected preparation' });
          let timer;
          try {
            // Keep the historical two-preparation budget for a protected turn.
            // Only completed validation of the current head can publish.
            pending = prepareHead(head);
            const prepared = await Promise.race([
              pending, new Promise(resolve => { timer = setTimeout(resolve, budgetMs); }),
            ]);
            if (!prepared || performance.now() - started >= budgetMs) {
              reportCommitPublicationSegment('lock-yield', { candidate, head, reason: 'protected-preparation-budget-exceeded' });
              return { retryOrigin: true };
            }
            if (readHead() !== head || dependencyRefreshWriterBusy(prepared.error)) return { retryOrigin: true };
            if ('error' in prepared) throw prepared.error;
            return publish(prepared.value);
          } finally {
            clearTimeout(timer);
            reportCommitPublicationSegment('progress-turn', {
              candidate, head, budgetMs, elapsedMs: Math.round(performance.now() - started),
            });
          }
        });
        // Once the lock is free, drain any in-flight use of the private index
        // before starting another replay. A dependency wait preserves the protected turn.
        if (dependencyRefreshWriterBusy((await pending)?.error)) {
          await waitForRenderDependencies();
          continue;
        }
        // Bootstrap replays stale tooling with this same publication. It still owes the packet a protected turn.
        if (result.gate?.reason?.code !== 'stale_publication_tooling') publication.lostWriterTurns = 0;
        continue;
      }
      const head = readHead();
      const prepared = await prepareHead(head);
      if (dependencyRefreshWriterBusy(prepared.error)) {
        await waitForRenderDependencies();
        result = { retryOrigin: true };
        continue;
      }
      if (prepared.value?.requiresFullPreparation) return prepared.value;
      let indexInterrupted = false;
      result = await finalize(async () => {
        reportCommitPublicationSegment('lock-step-start', { candidate, head, step: 'read current ref' });
        const currentHead = readHead();
        if (currentHead !== head) {
          if (workerFree && prepared.value?.commit) {
            const started = performance.now();
            let rebased;
            replayDeadline = started + PUBLICATION_LOCK_WAIT_NOTICE_MS;
            reportCommitPublicationSegment('lock-step-start', { candidate, head: currentHead, step: 'validate parent delta' });
            try {
              rebased = await rebaseWithoutWorker(head, currentHead, prepared.value);
            } catch (error) {
              if (error.code !== 'ETIMEDOUT') throw error;
              indexInterrupted = true;
              reportCommitPublicationSegment('lock-yield', {
                candidate, head, currentHead, reason: 'preparation-budget-exceeded',
              });
            } finally {
              replayDeadline = undefined;
            }
            if (rebased && rebased.gate?.check !== 'stale_base') {
              const published = publish(rebased);
              reportCommitPublicationSegment('lock-replayed', {
                candidate, head, currentHead, heldMs: Math.round(performance.now() - started),
              });
              return published;
            }
          }
          publication.lostWriterTurns++;
          reportCommitPublicationSegment('prepare-retry', {
            candidate, head, currentHead, lostWriterTurns: publication.lostWriterTurns,
            reason: 'parent-moved-after-prepare',
          });
          return { retryOrigin: true };
        }
        if ('error' in prepared) throw prepared.error;
        return publish(prepared.value);
      });
      if (indexInterrupted) rmSync(join(scratch, 'index.lock'), { force: true });
    } while (result.retryOrigin);
  } catch (error) {
    if (published) throw error;
    const staleTooling = currentTooling('failed-before-publication');
    if (staleTooling) return staleTooling;
    throw error;
  } finally {
    removeScratch();
  }
  if (result.commit && syncIndex) {
    try {
      const count = await syncPublishedIndex({ repo, base: result.head, commit: result.commit });
      if (count) console.error(`shared index: realigned ${count} entries`);
    } catch (error) {
      console.error(`WARNING HSTACK_SHARED_INDEX_SYNC_FAILED after ${result.commit}: ${error.message}`);
    }
  }
  return result;
}

const send = message => new Promise((resolve, reject) => process.send(message, error => error ? reject(error) : resolve()));

function report(result) {
  if (result.verdict === 'pass') return 0;
  if (result.verdict === 'incomplete') {
    console.error(formatCommitGateIncomplete(result));
    return COMMIT_GATE_EXIT.incomplete;
  }
  console.error(formatCommitGateRefusal(result));
  return COMMIT_GATE_EXIT.refused;
}

export function reportCommitGateCandidate(result, dry) {
  if (result.gate) return report(result.gate);
  console.log(`${dry ? 'DRY candidate' : 'COMMITTED'} ${result.commit} parent ${result.head}`);
  return 0;
}

async function main(args, verifyTooling, publication) {
  const repo = gitIn(process.cwd())(['rev-parse', '--show-toplevel']).trim();
  const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  if (option('candidate')) {
    if (process.connected) {
      await send('commit-gate-writer-attached');
      process.disconnect();
    }
    const dry = args.includes('--dry');
    return await finalizeFrozenCommit({ repo, candidate: option('candidate'), ref: option('ref'), dry, verifyTooling, publication });
  }
  const base = option('base');
  const tree = option('tree');
  if (!base || !tree) throw new Error('usage: commitGate.mjs --base=<rev> --tree=<tree-ish>');
  const postCommit = args.includes('--post-commit');
  const result = await runCommitGate({ repo, base, tree, phase: postCommit ? 'post-commit' : 'commit',
    onCheck: check => console.log(`HAPPIER_POST_COMMIT_CHECK\t${check}`),
  });
  if (postCommit && result.verdict === 'refused') {
    for (const finding of result.findings) {
      const path = finding.match(/(?:^|\s)((?:apps|packages|scripts)\/[^\s:]+)/u)?.[1] ?? '';
      console.log(`HAPPIER_POST_COMMIT_FAILURE\t${result.check}\t${path}\t${finding.replace(/\s+/gu, ' ')}`);
    }
  }
  return report(result);
}

export async function runCommitGateCli(args, verifyTooling, { deferCandidateReport = false, installSignals = true, publication } = {}) {
  try {
    if (installSignals && args.some(argument => argument.startsWith('--candidate='))) {
      installCommitIndexExitSignals();
    }
    const result = await main(args, verifyTooling, publication);
    if (typeof result === 'number') process.exitCode = result;
    else if (deferCandidateReport) return result;
    else process.exitCode = reportCommitGateCandidate(result, args.includes('--dry'));
  } catch (error) {
    console.error(`commit gate unavailable: ${error.message}`);
    process.exitCode = COMMIT_GATE_EXIT.unavailable;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCommitGateCli(process.argv.slice(2));
}
