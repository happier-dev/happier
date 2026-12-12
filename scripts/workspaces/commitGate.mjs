#!/usr/bin/env node
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitLane } from '../board/postBoardEntry.mjs';
import { ACTION_TYPE_MAP_ENTRY, ACTION_TYPE_MAP_REPAIR, actionDtoPathsTouched, sdkApiPathsTouched, SDK_API_CENSUS, SDK_ROOT } from './actionDtoCommitInputs.mjs';
import { commitLockfile, DEPENDENCY_INPUT } from './commitLockfile.mjs';
import { BUNDLED_MANIFEST_ASSET, changedBundledManifestFindings, commitPluginManifests,
  selectBundledManifestChecks } from './commitPluginManifests.mjs';
import { COMMIT_SOURCE_PATH, commitChangedPaths, commitLocalImportClosure,
  commitProducerClosure, createRevisionViewReader, gitIn } from './commitProducerClosure.mjs';
import { commitSourceSyntax } from './commitSourceSyntax.mjs';
import { syncPublishedIndex } from './commitSharedIndex.mjs';
import { withCommitLock } from './commitWriterLock.mjs';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
import { COMMIT_GATE_DISK_LOW, installCommitIndexExitSignals, registerCommitIndexScratch } from './commitGateScratch.mjs';

export { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
export { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';

const pass = { verdict: 'pass', check: null, findings: [], notes: [] };
const refusal = (check, findings) => ({ verdict: 'refused', check, findings, notes: [] });
const stale = detail => ({ gate: refusal('stale_base', [detail]) });
const typeScriptPath = /\.(?:[cm]?ts|tsx)$/u;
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
    const freshnessFailure = await checkRollingGeneratedFreshness({ ...freshness, onCheck });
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

export async function runCommitGate({ repo, base, tree, env = process.env, phase = 'commit',
  cacheDir = env.P03_GATE_CACHE, onCheck }) {
  const git = gitIn(repo);
  const paths = commitChangedPaths({ repo, base, tree });
  if (phase === 'post-commit') return await postCommitChecks({ repo, base, tree, paths, env, cacheDir, onCheck });
  const manifests = await changedBundledManifestFindings({ repo, tree, paths });
  if (manifests.length) return refusal('bundled plugin declaration assets', manifests);
  const migrations = migrationFindings(git, base, paths);
  if (migrations.length) return refusal('migrations', migrations);
  if (paths.some(row => COMMIT_SOURCE_PATH.test(row.path))) {
    const syntax = await commitSourceSyntax({ repo, base, tree });
    if (syntax.findings.length) return refusal('syntax', syntax.findings);
    const imports = commitLocalImportClosure({ repo, base, tree });
    if (imports.findings.length) return refusal('local import closure', imports.findings);
  }
  if (paths.some(row => DEPENDENCY_INPUT.test(row.path))) {
    const lockfile = commitLockfile({ repo, base, tree });
    if (lockfile.findings.length) return refusal('lockfile', lockfile.findings);
  }
  // Path status uses --no-renames, so a rename is a deletion and an addition.
  const protocolSourceShapeChanged = paths.some(({ path, status }) =>
    path.startsWith('packages/protocol/src/') && (status === 'A' || status === 'D'));
  if (protocolSourceShapeChanged) {
    const { checkCommitGeneratedOutputFreshness } = await import('./commitTreeEntryLoads.mjs');
    const findings = await checkCommitGeneratedOutputFreshness({
      repo, tree, protocolOnly: true, paths: ['packages/protocol'],
      env: { ...env, HAPPIER_WORKSPACE_BUILD_MODE: 'strict' },
    });
    if (findings.length) return refusal('Protocol exports', [
      ...findings,
      'Regenerate with pnpm --filter @happier-dev/protocol generate:exports and include the generated files in the packet.',
    ]);
  }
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

export async function finalizeFrozenCommit({
  repo, candidate, label = 'commit-partial', ref = 'HEAD', dry = false, sign = false, verifyTooling,
}, beforePublish, withPublicationLock = withCommitLock) {
  const git = gitIn(repo);
  const [, base, ...mergeParents] = git(['rev-list', '--parents', '-1', candidate]).trim().split(' ');
  if (!base) throw new Error('a candidate must have a parent');
  const targetRef = git(['rev-parse', '--symbolic-full-name', ref]).trim();
  const pushToOrigin = !dry && targetRef === 'refs/heads/v0.3'
    && git(['remote']).split('\n').includes('origin');
  const gatePath = 'scripts/workspaces/commitGate.mjs';
  const checkTooling = head => {
    if (targetRef !== 'refs/heads/v0.3') return;
    if (verifyTooling) {
      if (verifyTooling(head)) return;
    } else {
      // An already-running pre-cutover writer can still verify its loaded function.
      if (!git(['ls-tree', '--name-only', head, '--', gatePath]).trim()) return;
      if (git(['show', `${head}:${gatePath}`]).includes(finalizeFrozenCommit.toString())) return;
    }
    return { gate: { verdict: 'incomplete', check: 'publication tooling',
      reason: { code: 'stale_publication_tooling', message: 'Replay on current tooling', head } } };
  };
  const currentTooling = () => checkTooling(git(['rev-parse', '--verify', targetRef]).trim());
  const toolingAtStart = currentTooling();
  if (toolingAtStart) return toolingAtStart;
  const lane = commitLane(git, candidate);
  if (targetRef === 'refs/heads/v0.3' && !lane) {
    return { gate: refusal('commit lane', ['Add one Lane: <board name> trailer to the commit message.']) };
  }
  const originalTree = git(['rev-parse', `${candidate}^{tree}`]).trim();
  const gate = await runCommitGate({ repo, base, tree: originalTree });
  if (gate.verdict !== 'pass') return currentTooling() ?? { gate };
  const changedPaths = commitChangedPaths({ repo, base, tree: originalTree }).map(({ path }) => path);
  const actionTypeMap = actionDtoPathsTouched(changedPaths);
  const hasActionWriter = tree => Boolean(git(['ls-tree', '--name-only', tree, '--', ACTION_TYPE_MAP_ENTRY]).trim());
  const checkActionTypeMap = async ({ tree, head }) => {
    const { checkPublicationActionTypeMap, publicationActionTypeMapInputs } = await import('./commitTreeEntryLoads.mjs');
    let findings;
    let useWorker = targetRef === 'refs/heads/v0.3' && Boolean(process.env.HAPPIER_COMMIT_TYPECHECK_WORKERS?.trim());
    if (!useWorker) {
      try {
        findings = await checkPublicationActionTypeMap({ repo, tree, env: process.env });
      } catch (error) {
        if (targetRef !== 'refs/heads/v0.3' || error.code !== COMMIT_GATE_DISK_LOW) throw error;
        useWorker = true;
      }
    }
    if (useWorker) {
      const { workerBundledManifestPublication } = await import('./commitPackageTypecheck.mjs');
      const toolingTree = git(['rev-parse', `${head}^{tree}`]).trim();
      const worker = await workerBundledManifestPublication({
        repo, tree, paths: [], env: process.env, toolingTree, actionTypeMap: true,
      });
      if (!Array.isArray(worker?.actionTypeMap) || !worker.actionTypeMap.every(path => typeof path === 'string')) {
        throw new Error(`Worker did not check the Action type map for tree ${tree}`);
      }
      findings = worker.actionTypeMap;
    }
    return { tree, inputs: publicationActionTypeMapInputs(repo, tree), findings };
  };
  let actionVerdict;
  const sdkApi = !mergeParents.length && sdkApiPathsTouched(changedPaths);
  const sdkApiEntry = `${SDK_ROOT}/scripts/apiSurfaceCli.mjs`;
  const hasSdkApiWriter = tree => Boolean(git(['ls-tree', '--name-only', tree, '--', sdkApiEntry]).trim())
    && git(['show', `${tree}:${sdkApiEntry}`]).includes('--write-source-api');
  const renderSdkApi = async ({ tree, head }) => {
    const { regenerateCommitOutputs } = await import('./commitTreeEntryLoads.mjs');
    let useWorker = targetRef === 'refs/heads/v0.3' && Boolean(process.env.HAPPIER_COMMIT_TYPECHECK_WORKERS?.trim());
    let inputs;
    let output;
    if (!useWorker) {
      try {
        [[, output]] = await regenerateCommitOutputs({
          repo, tree, outputs: [SDK_API_CENSUS], env: process.env, recordInputs: paths => { inputs = paths; },
        });
      } catch (error) {
        if (targetRef !== 'refs/heads/v0.3' || error.code !== COMMIT_GATE_DISK_LOW) throw error;
        useWorker = true;
      }
    }
    if (useWorker) {
      const { workerBundledManifestPublication } = await import('./commitPackageTypecheck.mjs');
      const toolingTree = git(['rev-parse', `${head}^{tree}`]).trim();
      const packet = await workerBundledManifestPublication({
        repo, tree, paths: [], env: process.env, toolingTree, sdkApi: true,
      });
      if (!packet?.sdkApi) throw new Error(`Worker did not render the SDK census for tree ${tree}`);
      const { mode, content, inputs: captured } = packet.sdkApi;
      inputs = captured;
      output = { mode, blob: git(['hash-object', '-w', '--stdin'], { input: Buffer.from(content, 'base64') }).trim() };
    }
    if (!output) throw new Error(`SDK source projection did not produce ${SDK_API_CENSUS}`);
    return { tree, output, inputs: [...inputs, `:(exclude)${SDK_API_CENSUS}`] };
  };
  let sdkApiPacket;
  const { selected, sharedRoots, generatorChanged } = selectBundledManifestChecks(changedPaths, { includeOutputChanges: false });
  const renderManifests = !mergeParents.length && (selected.size > 0 || sharedRoots.size > 0 || generatorChanged);
  const renderManifestPacket = async ({ tree, head }) => {
    const request = { repo, tree, paths: changedPaths, env: process.env };
    let packet;
    if (targetRef === 'refs/heads/v0.3') {
      // The exact worker uses committed tooling. A moving checkout can
      // load this caller before the worker implementation is published.
      const tooling = git(['show', `${head}:scripts/workspaces/commitPackageTypecheck.mjs`]);
      if (tooling.includes('export async function workerBundledManifestPublication(')) {
        const { planBundledManifestPublication } = await import('./commitTreeEntryLoads.mjs');
        if (await planBundledManifestPublication(request)) {
          const toolingTree = git(['rev-parse', `${head}^{tree}`]).trim();
          packet = await (await import('./commitPackageTypecheck.mjs')).workerBundledManifestPublication({ ...request, toolingTree });
        }
      }
    } else {
      packet = await (await import('./commitTreeEntryLoads.mjs')).renderBundledManifestPublication(request);
    }
    return { tree, packet };
  };
  let manifests;
  let manifestOutputs = [];
  if (renderManifests && changedPaths.some(path => BUNDLED_MANIFEST_ASSET.test(path))) {
    // Exclude only the generator-owned assets when replaying over newer outputs.
    const { planBundledManifestPublication } = await import('./commitTreeEntryLoads.mjs');
    const plan = await planBundledManifestPublication({ repo, tree: originalTree, paths: changedPaths });
    manifestOutputs = plan?.outputs ?? [];
  }
  let scratch;
  let syncIndex = false;
  const replayDelta = regenerateSdkApi => git(['diff', '--binary', '--full-index', '--no-renames',
    '--no-ext-diff', '--no-textconv', '-U3', base, candidate, '--',
    ...(regenerateSdkApi ? [`:(exclude)${SDK_API_CENSUS}`] : []),
    ...manifestOutputs.map(path => `:(exclude)${path}`)], { encoding: 'buffer' });

  const publish = async ({ prepareOnly = false } = {}) => {
    const head = git(['rev-parse', '--verify', targetRef]).trim();
    const staleTooling = checkTooling(head);
    if (staleTooling) return staleTooling;
    let commit = candidate;
    let tree = originalTree;
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    // Frozen packets authored before the writer landed can still replay over it.
    const regenerateSdkApi = sdkApi && (hasSdkApiWriter(originalTree) || (head !== base && hasSdkApiWriter(head)));
    if (head !== base) {
      if (mergeParents.length) return { gate: refusal('merge_base_moved', [`Expected ${base}; found ${head}.`]) };
      try {
        git(['merge-base', '--is-ancestor', base, head]);
      } catch (error) {
        if (error.status !== 1) throw error;
        return stale(`Packet base ${base} is no longer an ancestor of ${head}.`);
      }
      const delta = replayDelta(regenerateSdkApi);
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
    if (actionTypeMap && (hasActionWriter(tree) || hasActionWriter(head))) {
      if (!actionVerdict || (tree !== actionVerdict.tree
        && git(['diff', '--name-only', actionVerdict.tree, tree, '--', ...actionVerdict.inputs]).trim())) {
        return { checkActionTypeMap: { head, tree } };
      }
      if (actionVerdict.findings.length) return { gate: refusal('Action type map generation', [
        ...actionVerdict.findings,
        `Run ${ACTION_TYPE_MAP_REPAIR} in a private worktree containing the candidate source and include the generated files in the packet.`,
      ]) };
    }
    if (renderManifests) {
      const packet = manifests?.packet;
      if (!manifests || (manifests.tree !== tree && (!packet?.files
        || git(['diff', '--name-only', manifests.tree, tree, '--', ...packet.inputs,
          ...packet.files.map(([path]) => `:(exclude)${path}`)]).trim()))) {
        return { renderManifest: { head, tree } };
      }
      if (packet?.findings?.length) return { gate: refusal('bundled manifest generation', packet.findings) };
    }
    if (regenerateSdkApi && (!sdkApiPacket || (tree !== sdkApiPacket.tree
      && git(['diff', '--name-only', sdkApiPacket.tree, tree, '--', ...sdkApiPacket.inputs]).trim()))) {
      return { renderSdkApi: { head, tree } };
    }
    if (prepareOnly) return;
    if (head !== base) {
      const replayGate = await runCommitGate({ repo, base: head, tree });
      if (replayGate.verdict !== 'pass') return currentTooling() ?? { gate: replayGate };
    }
    if (regenerateSdkApi) {
      const { output: { mode, blob } } = sdkApiPacket;
      const retained = git(['ls-tree', tree, '--', SDK_API_CENSUS]).split(/\s+/u);
      if (retained[0] !== mode || retained[2] !== blob) {
        if (head === base) git(['read-tree', tree], { env });
        git(['update-index', '--add', '--cacheinfo', mode, blob, SDK_API_CENSUS], { env });
        tree = git(['write-tree'], { env }).trim();
      }
    }
    const manifestFiles = manifests?.packet?.files ?? [];
    const existing = new Map(manifestFiles.length ? git(['ls-tree', '-z', tree, '--', ...manifestFiles.map(([path]) => path)])
      .split('\0').filter(Boolean).map(row => {
        const [entry, path] = row.split('\t');
        return [path, entry.split(' ')[2]];
      }) : []);
    const updates = [];
    const updatedPaths = [];
    for (const [path, content] of manifestFiles) {
      if (!BUNDLED_MANIFEST_ASSET.test(path)) {
        throw new Error(`Unexpected bundled manifest output: ${path}`);
      }
      const blob = git(['hash-object', '-w', '--stdin'], { input: Buffer.from(content, 'base64') }).trim();
      if (blob !== existing.get(path)) {
        updates.push(`100644 ${blob}\t${path}\n`);
        updatedPaths.push({ path, status: 'M' });
      }
    }
    if (updates.length) {
      git(['read-tree', tree], { env });
      git(['update-index', '--index-info'], { env, input: updates.join('') });
      tree = git(['write-tree'], { env }).trim();
      const findings = await changedBundledManifestFindings({ repo, tree, paths: updatedPaths });
      if (findings.length) return { gate: refusal('bundled manifest generation', findings) };
    }
    if (head !== base || tree !== originalTree) {
      if (tree === git(['rev-parse', `${head}^{tree}`]).trim()) return stale('Patch is already present in HEAD.');
      const [name, email, date] = git(['show', '-s', '--format=%an%x00%ae%x00%aI', candidate]).trimEnd().split('\0');
      const message = git(['cat-file', 'commit', candidate], { encoding: 'buffer' });
      commit = git(['commit-tree', ...(sign ? ['-S'] : []), tree, '-p', head, '-F', '-'], {
        input: message.subarray(message.indexOf('\n\n') + 2),
        env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date },
      }).trim();
    }
    if (!dry) {
      const changedTooling = currentTooling();
      if (changedTooling) return changedTooling;
      beforePublish?.({ commit, head, tree });
      syncIndex = git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim() === targetRef
        && git(['rev-parse', '--is-bare-repository']).trim() === 'false';
      if (pushToOrigin) {
        const remote = publishToOrigin(git, { head, commit, ref: targetRef, checkedOut: syncIndex });
        if (remote) return remote;
      }
      if (syncIndex) {
        // A killed process cannot report recovery after the ref has already moved.
        writeSync(2, `shared index: if interrupted after publication, run from the checkout: node scripts/git/commitFromPrivateIndex.mjs --sync-commit ${commit}\n`);
      }
      try {
        git(['update-ref', '-m', label, targetRef, commit, head]);
      } catch (error) {
        if (git(['rev-parse', '--verify', targetRef]).trim() !== head) {
          if (pushToOrigin) return { gate: { verdict: 'incomplete', check: 'origin publication',
            reason: { code: 'local_ref_moved_after_push', message: `Origin accepted ${commit}, but the local ref moved. Reconcile from origin.` } } };
          return stale('HEAD advanced during compare-and-swap. Resubmit the patch.');
        }
        throw error;
      }
    }
    return { commit, head, tree };
  };

  let result;
  scratch = mkdtempSync(join(tmpdir(), 'happier-commit-replay-'));
  const removeScratch = registerCommitIndexScratch(scratch);
  try {
    const attempt = () => dry ? publish() : withPublicationLock({ repo, lane }, publish);
    // Prepare generator work before joining the publication lock.
    result = renderManifests || sdkApi || actionTypeMap ? await publish({ prepareOnly: true }) : undefined;
    for (;;) {
      if (result?.checkActionTypeMap) actionVerdict = await checkActionTypeMap(result.checkActionTypeMap);
      else if (result?.renderManifest) manifests = await renderManifestPacket(result.renderManifest);
      else if (result?.renderSdkApi) sdkApiPacket = await renderSdkApi(result.renderSdkApi);
      else break;
      result = await publish({ prepareOnly: true });
    }
    if (result?.gate?.check === 'publication tooling') return result;
    result = await attempt();
    while (result.checkActionTypeMap || result.renderManifest || result.renderSdkApi || result.retryOrigin) {
      if (result.checkActionTypeMap) actionVerdict = await checkActionTypeMap(result.checkActionTypeMap);
      else if (result.renderManifest) manifests = await renderManifestPacket(result.renderManifest);
      else if (result.renderSdkApi) sdkApiPacket = await renderSdkApi(result.renderSdkApi);
      result = await attempt();
    }
  } catch (error) {
    const staleTooling = currentTooling();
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

async function main(args, verifyTooling) {
  const repo = gitIn(process.cwd())(['rev-parse', '--show-toplevel']).trim();
  const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const report = result => {
    if (result.verdict === 'pass') return 0;
    if (result.verdict === 'incomplete') {
      console.error(formatCommitGateIncomplete(result));
      return COMMIT_GATE_EXIT.incomplete;
    }
    console.error(formatCommitGateRefusal(result));
    return COMMIT_GATE_EXIT.refused;
  };
  if (args.includes('--writer-attempt') && process.connected) {
    // Writers already waiting at deployment use the previous parent's IPC
    // protocol once. New writers call finalizeFrozenCommit directly.
    const [{ request, intent }] = await once(process, 'message');
    try {
      await send({ attached: true });
      const result = await finalizeFrozenCommit({ ...request, repo }, value =>
        writeFileSync(intent, JSON.stringify(value), { mode: 0o600 }));
      await send({ result });
    } catch (error) {
      await send({ error: { message: error.message, exitCode: error.exitCode } });
    } finally {
      if (process.connected) process.disconnect();
    }
    return 0;
  }
  if (option('candidate')) {
    if (process.connected) {
      await send('commit-gate-writer-attached');
      process.disconnect();
    }
    const dry = args.includes('--dry');
    const result = await finalizeFrozenCommit({ repo, candidate: option('candidate'), ref: option('ref'), dry, verifyTooling });
    if (result.gate) return report(result.gate);
    console.log(`${dry ? 'DRY candidate' : 'COMMITTED'} ${result.commit} parent ${result.head}`);
    return 0;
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

export async function runCommitGateCli(args, verifyTooling) {
  try {
    if (args.some(argument => argument.startsWith('--candidate=') || argument === '--writer-attempt')) {
      installCommitIndexExitSignals();
    }
    process.exitCode = await main(args, verifyTooling);
  } catch (error) {
    console.error(`commit gate unavailable: ${error.message}`);
    process.exitCode = COMMIT_GATE_EXIT.unavailable;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCommitGateCli(process.argv.slice(2));
}
