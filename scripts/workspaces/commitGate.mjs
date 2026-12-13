#!/usr/bin/env node
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitLane } from '../board/postBoardEntry.mjs';
import { ACTION_TYPE_MAP_ENTRY, actionDtoPathsTouched, isActionDtoOutput, sdkApiPathsTouched, SDK_API_CENSUS, SDK_ROOT } from './actionDtoCommitInputs.mjs';
import { commitLockfile, DEPENDENCY_INPUT } from './commitLockfile.mjs';
import { BUNDLED_MANIFEST_ASSET, changedBundledManifestFindings, commitPluginManifests,
  selectBundledManifestChecks } from './commitPluginManifests.mjs';
import { COMMIT_SOURCE_PATH, commitChangedPaths, commitLocalImportClosure,
  commitProducerClosure, createRevisionViewReader, gitIn } from './commitProducerClosure.mjs';
import { commitSourceSyntax } from './commitSourceSyntax.mjs';
import { syncPublishedIndex } from './commitSharedIndex.mjs';
import { withCommitLock } from './commitWriterLock.mjs';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
import { installCommitIndexExitSignals, registerCommitIndexScratch } from './commitGateScratch.mjs';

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
}, beforePublish, withPublicationLock = withCommitLock, withWorker) {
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
  const changedPaths = commitChangedPaths({ repo, base, tree: originalTree }).map(({ path }) => path);
  const actionTypeMap = actionDtoPathsTouched(changedPaths);
  const hasActionWriter = tree => Boolean(git(['ls-tree', '--name-only', tree, '--', ACTION_TYPE_MAP_ENTRY]).trim());
  let workerRender;
  let workerBasisChanged;
  const renderActionTypeMap = async tree => {
    if (targetRef === 'refs/heads/v0.3') {
      const packet = await workerRender({ tree, actionTypeMap: true });
      if (!Array.isArray(packet?.actionTypeMap)) throw new Error(`Worker did not render the Action type map for tree ${tree}`);
      return packet.actionTypeMap;
    }
    const { renderPublicationActionTypeMap } = await import('./commitTreeEntryLoads.mjs');
    return await renderPublicationActionTypeMap({ repo, tree, env: process.env });
  };
  const sdkApi = !mergeParents.length && sdkApiPathsTouched(changedPaths);
  const sdkApiEntry = `${SDK_ROOT}/scripts/apiSurfaceCli.mjs`;
  const hasSdkApiWriter = tree => Boolean(git(['ls-tree', '--name-only', tree, '--', sdkApiEntry]).trim())
    && git(['show', `${tree}:${sdkApiEntry}`]).includes('--write-source-api');
  const renderSdkApi = async tree => {
    if (targetRef === 'refs/heads/v0.3') {
      const packet = await workerRender({ tree, sdkApi: true });
      if (!packet?.sdkApi) throw new Error(`Worker did not render the SDK census for tree ${tree}`);
      return decodeOutput(packet.sdkApi);
    }
    const { regenerateCommitOutputs } = await import('./commitTreeEntryLoads.mjs');
    const [[, output]] = await regenerateCommitOutputs({ repo, tree, outputs: [SDK_API_CENSUS], env: process.env });
    if (!output) throw new Error(`SDK source projection did not produce ${SDK_API_CENSUS}`);
    return output;
  };
  const { selected, sharedRoots, generatorChanged } = selectBundledManifestChecks(changedPaths, { includeOutputChanges: false });
  const renderManifests = !mergeParents.length && (selected.size > 0 || sharedRoots.size > 0 || generatorChanged);
  const renderManifestPacket = async tree => {
    const request = { repo, tree, paths: changedPaths, env: process.env };
    const { planBundledManifestPublication, renderBundledManifestPublication } = await import('./commitTreeEntryLoads.mjs');
    if (targetRef !== 'refs/heads/v0.3') return await renderBundledManifestPublication(request);
    if (await planBundledManifestPublication(request)) return await workerRender({ tree, paths: changedPaths });
  };
  const mayGenerate = actionTypeMap || sdkApi || renderManifests;
  if (!mayGenerate) {
    const gate = await runCommitGate({ repo, base, tree: originalTree });
    if (gate.verdict !== 'pass') return currentTooling() ?? { gate };
  }
  let manifestOutputs = [];
  if (renderManifests && changedPaths.some(path => BUNDLED_MANIFEST_ASSET.test(path))) {
    const { planBundledManifestPublication } = await import('./commitTreeEntryLoads.mjs');
    const plan = await planBundledManifestPublication({ repo, tree: originalTree, paths: changedPaths });
    manifestOutputs = plan?.outputs.filter(path => changedPaths.includes(path)) ?? [];
  }
  let scratch;
  let syncIndex = false;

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
    if (mode !== '100644' || typeof content !== 'string') throw new Error('Invalid generated publication output');
    return { mode, blob: git(['hash-object', '-w', '--stdin'], { input: Buffer.from(content, 'base64') }).trim() };
  };
  const publish = async () => {
    const head = git(['rev-parse', '--verify', targetRef]).trim();
    const staleTooling = checkTooling(head);
    if (staleTooling) return staleTooling;
    if (workerBasisChanged?.(head)) return { workerNeedsRefresh: true };
    let commit = candidate;
    let tree = originalTree;
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    // Strip only projections owned by a producer that will run in this turn.
    const regenerateSdkApi = sdkApi && (hasSdkApiWriter(originalTree)
      || (!changedPaths.includes(sdkApiEntry) && hasSdkApiWriter(head)));
    const regenerateActionTypeMap = actionTypeMap && (hasActionWriter(originalTree)
      || (!changedPaths.includes(ACTION_TYPE_MAP_ENTRY) && hasActionWriter(head)));
    const exclude = [
      ...(regenerateSdkApi && changedPaths.includes(SDK_API_CENSUS) ? [SDK_API_CENSUS] : []),
      ...(regenerateActionTypeMap ? changedPaths.filter(isActionDtoOutput) : []),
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
    if (regenerateActionTypeMap && hasActionWriter(tree)) {
      const outputs = await renderActionTypeMap(tree);
      tree = replaceOutputs(tree, outputs.map(([path, output]) => {
        if (!isActionDtoOutput(path)) throw new Error(`Unexpected Action type map output: ${path}`);
        return [path, output === null ? null : decodeOutput(output)];
      }), env);
    }
    if (regenerateSdkApi && hasSdkApiWriter(tree)) {
      const output = await renderSdkApi(tree);
      tree = replaceOutputs(tree, [[SDK_API_CENSUS, output]], env);
    }
    if (renderManifests) {
      const packet = await renderManifestPacket(tree);
      if (packet?.findings?.length) return { gate: refusal('bundled manifest generation', packet.findings) };
      tree = replaceOutputs(tree, (packet?.files ?? []).map(([path, content]) => {
        if (!BUNDLED_MANIFEST_ASSET.test(path)) throw new Error(`Unexpected bundled manifest output: ${path}`);
        return [path, decodeOutput({ mode: '100644', content })];
      }), env);
    }
    if (mayGenerate || head !== base) {
      const replayGate = await runCommitGate({ repo, base: head, tree });
      if (replayGate.verdict !== 'pass') return currentTooling() ?? { gate: replayGate };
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
    const publishUntilSettled = async () => {
      let result;
      // An older publisher can still win on origin. Reconcile and regenerate
      // from its exact tip before allowing the next local publication turn.
      do {
        result = await publish();
      } while (result.retryOrigin);
      return result;
    };
    const finalize = () => dry ? publish() : withPublicationLock({ repo, lane }, publishUntilSettled);
    if (mayGenerate && targetRef === 'refs/heads/v0.3') {
      const worker = await import('./commitPackageTypecheck.mjs');
      withWorker ??= worker.withCommitPublicationWorker;
      do {
        const head = git(['rev-parse', '--verify', targetRef]).trim();
        const staleTooling = checkTooling(head);
        if (staleTooling) { result = staleTooling; break; }
        const toolingTree = git(['rev-parse', `${head}^{tree}`]).trim();
        result = await withWorker({ repo, toolingTree, env: process.env }, async render => {
          workerRender = render;
          workerBasisChanged = current => current !== head && worker.publicationWorkerDependencyInputsChanged(repo, toolingTree, current);
          return await finalize();
        });
      } while (result.workerNeedsRefresh);
    } else result = await finalize();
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
