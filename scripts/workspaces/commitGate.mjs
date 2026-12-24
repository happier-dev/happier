#!/usr/bin/env node
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitLane, commitMigrationConsolidation, commitSecurityReview } from '../board/postBoardEntry.mjs';
import { commitLockfile, DEPENDENCY_INPUT } from './commitLockfile.mjs';
import { BUNDLED_MANIFEST_ASSET, INDEXED_DECLARATION_READER, changedBundledManifestFindings,
  commitPluginManifests, selectBundledManifestChecks } from './commitPluginManifests.mjs';
import { COMMIT_SOURCE_PATH, authoredExportFindings, commitChangedPaths, commitLocalImportClosure,
  canReuseCommitImportCheck, commitProducerClosure, createRevisionViewReader, generatedOutputImportFindings, gitIn,
  newCommitImportRecord, planCommitImportRecheck, recordedCommitImportInputsUnchanged } from './commitProducerClosure.mjs';
import { commitSourceSyntax } from './commitSourceSyntax.mjs';
import { commitMissingNames } from './commitMissingNames.mjs';
import { recordCheckoutHolds } from './commitCheckoutHolds.mjs';
import { checkoutHunksMatch, duplicatesNewInsertion, nonTextChange, textHunks } from './commitCheckoutHunks.mjs';
import { syncPublishedIndex } from './commitSharedIndex.mjs';
import { PUBLICATION_LOCK_WAIT_NOTICE_MS, activeRenderReplay, commitGateLockPath, reserveRenderReplay,
  waitForRenderReplay, withCommitLock, withCommitPreparation } from './commitWriterLock.mjs';
import { COMMIT_GATE_EXIT, reportCommitPublicationSegment } from './commitGateStatus.mjs';
import { COMMIT_GATE_DISK_LOW, installCommitIndexExitSignals, registerCommitIndexScratch, waitForCommitGateDisk } from './commitGateScratch.mjs';
import { COMMIT_RENDERER_STALLED } from './workerRowsProgress.mjs';

export { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
export { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';
export const supportsPublishFirstGeneratedOutputs = true;

export function validateRollingGeneratedProof({ repo, candidate, ref, verifyTooling, rollingGeneratedInputs }) {
  return publishFrozenCommit({ repo, candidate, ref, verifyTooling, rollingGeneratedInputs,
    rollingGeneratedOutputs: true, proofOnly: true });
}

const dependencyRefreshWriterBusy = error => error?.dependencyRefreshWriterBusy === true;

const pass = { verdict: 'pass', check: null, findings: [], notes: [] };
const refusal = (check, findings) => ({ verdict: 'refused', check, findings, notes: [] });
const stale = detail => ({ gate: refusal('stale_base', [detail]) });
const compilerConfig = /(?:^|\/)tsconfig[^/]*\.json$/u;
const changesProtocolSourceShape = paths => paths.some(({ path, status }) =>
  path.startsWith('packages/protocol/src/') && (status === 'A' || status === 'D'));
const migrationPath = /^(apps\/server\/prisma\/(?:(?:mysql|sqlite)\/)?migrations)\/([^/]+)\//u;
const migrationTimestamp = name => /^\d{14}(?=_|$)/u.exec(name)?.[0];

function migrationFolders(git, revision, root) {
  return new Set(git(['ls-tree', '-d', '--name-only', '-z', revision, '--', root + '/'])
    .split('\0').filter(Boolean).map(path => path.slice(root.length + 1)));
}

// The owner approved merging the unreleased migrations into one set. Such a commit replaces whole folders in every root.
async function approvedMigrationRemovals({ git, base, tree }) {
  const { SERVER_MIGRATION_DIRECTORIES, resolveBaselineTag } = await import('../release/server-migration-consolidation-admission.mjs');
  const baseline = resolveBaselineTag(git(['tag', '--list', 'server-v0.2.*']).split('\n').filter(Boolean));
  const removals = new Map();
  for (const root of SERVER_MIGRATION_DIRECTORIES) {
    const before = migrationFolders(git, base, root);
    const after = migrationFolders(git, tree, root);
    const removed = [...before].filter(name => !after.has(name));
    if (!removed.length || ![...after].some(name => !before.has(name))) {
      return { removals: new Map(), findings: [`${root}: an approved consolidation replaces folders in all three migration roots`] };
    }
    const released = migrationFolders(git, `refs/tags/${baseline}`, root);
    removals.set(root, new Set(removed.filter(name => !released.has(name))));
  }
  return { removals, findings: [] };
}

async function migrationFindings({ git, base, tree, paths, candidate }) {
  const changed = new Map();
  for (const { path } of paths) {
    const match = migrationPath.exec(path);
    if (!match) continue;
    const [, root, name] = match;
    if (!changed.has(root)) changed.set(root, new Set());
    changed.get(root).add(name);
  }
  if (!changed.size) return [];
  const { removals, findings } = candidate && commitMigrationConsolidation(git, candidate) === 'approved'
    ? await approvedMigrationRemovals({ git, base, tree }) : { removals: new Map(), findings: [] };
  for (const [root, names] of changed) {
    const existing = migrationFolders(git, base, root);
    const taken = new Set([...existing].map(migrationTimestamp).filter(Boolean));
    for (const name of names) {
      if (existing.has(name)) {
        if (removals.get(root)?.has(name)) continue;
        findings.push(`${root}/${name}: existing migration directory is immutable. Only the owner approves a consolidation; see Migration-Consolidation in docs/testing.md.`);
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
      ['Prisma runtime imports', async () => (await commitPrismaRuntimeImports({ tree, paths, readView })).findings],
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
    ]) ?? pass;
  } finally {
    if (!cacheDir) rmSync(scratch, { recursive: true, force: true });
  }
}

export async function runCommitGate({ repo, base, tree, syntaxBase = base, env = process.env, phase = 'commit',
  cacheDir = env.P03_GATE_CACHE, onCheck, replay, intervening, generatedModuleTables, namesRemaining,
  registeredOutput, rollingOwnsProtocolExports = false, checkUncommitted = true, git = gitIn(repo), candidate }) {
  const paths = commitChangedPaths({ repo, base, tree, git });
  const failedImports = replay?.failedImports;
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
    || path === INDEXED_DECLARATION_READER);
  if (!intervening && (!sameSlice(path => BUNDLED_MANIFEST_ASSET.test(path)) || manifestInputsMoved)) {
    const manifests = await changedBundledManifestFindings({ repo, tree, paths });
    if (manifests.length) return refusal('bundled plugin declaration assets', manifests);
  }
  for (const { path } of paths) {
    if (path !== 'packages/protocol/src/actions/actionApprovalPolicy.ts'
      && path !== 'packages/protocol/src/actions/approvalProfiles.ts') continue;
    // A moved or reindented Ask-first rule survives. A stale copy drops it.
    const diff = git(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--text', '-U0', base, tree, '--', path]);
    const changes = new Map();
    for (const line of diff.split('\n')) {
      if (!/^[+-].*\bcredentialRequiresApproval\b/u.test(line)) continue;
      const rule = line.slice(1).replace(/\s+/gu, '');
      changes.set(rule, (changes.get(rule) ?? 0) + (line[0] === '+' ? 1 : -1));
    }
    if ([...changes.values()].some(delta => delta < 0)) {
      return refusal('credential Ask-first', [`${path}: removed credentialRequiresApproval. Reapply your edits on the current policy.`]);
    }
  }
  const migrations = await migrationFindings({ git, base, tree, paths, candidate });
  if (migrations.length) return refusal('migrations', migrations);
  const sources = paths.filter(({ path }) => COMMIT_SOURCE_PATH.test(path));
  if (!intervening && sources.length) {
    const prior = failedImports ?? replay?.passed;
    const sourcePaths = new Set(sources.map(({ path }) => path));
    const sameSourceSlice = sameSlice(path => COMMIT_SOURCE_PATH.test(path));
    const sameSyntax = sameSourceSlice && !treeChanges.some(({ path }) => sourcePaths.has(path));
    if (sources.length && !sameSyntax && syntaxBase !== tree) {
      const started = performance.now();
      const syntax = await commitSourceSyntax({ repo, base: syntaxBase, tree });
      onCheck?.('syntax', Math.round(performance.now() - started));
      if (syntax.findings.length) return refusal('syntax', syntax.findings);
    }
    let observe = prior?.observe;
    let findings = prior?.importFindings;
    let generatedImports = prior?.generatedImports;
    // An import refusal did not reach replay.checked. Compare it against
    // its own revisions, even if an earlier parent passed the whole gate.
    const samePacket = prior && JSON.stringify(sources) === JSON.stringify(prior.sources);
    const movedSince = !samePacket || prior.base === previous?.base && prior.tree === previous?.tree ? moved
      : [...commitChangedPaths({ repo, base: prior.base, tree: base }), ...commitChangedPaths({ repo, base: prior.tree, tree })];
    if (samePacket && recordedCommitImportInputsUnchanged({ repo, prior, tree, moved: movedSince })) {
      onCheck?.('reused local import closure', 0);
    } else {
      const partial = samePacket && planCommitImportRecheck({ repo, prior, tree, moved: movedSince });
      observe = partial ? partial.observe
        : replay && newCommitImportRecord({ files: sourcePaths, memberProbes: prior?.observe.memberProbes });
      const started = performance.now();
      ({ findings, generatedImports } = commitLocalImportClosure({
        repo, base, tree, observe, generatedModuleTables, registeredOutput, checkUncommitted,
        recheck: partial?.recheck,
      }));
      onCheck?.(partial ? 'local import closure (moved files)' : 'local import closure', Math.round(performance.now() - started));
    }
    if (findings.length) {
      if (replay) replay.failedImports = { base, tree, sources, observe, importFindings: findings, generatedImports };
      return refusal('local import closure', findings);
    }
    if (sources.length && (!sameSyntax || parentChanges.some(({ path }) => sourcePaths.has(path)))) {
      const started = performance.now();
      const missingNames = await commitMissingNames({ repo, base, tree,
        paths: namesRemaining ? sources.filter(({ path }) => namesRemaining(path)) : sources });
      onCheck?.('missing names', Math.round(performance.now() - started));
      if (missingNames.length) return refusal('missing names', missingNames);
    }
    if (replay) replay.passed = { base, tree, sources, observe, importFindings: findings };
  }
  if (!intervening && paths.some(row => DEPENDENCY_INPUT.test(row.path))
    && (!sameSlice(path => DEPENDENCY_INPUT.test(path))
      || moved.some(({ path }) => DEPENDENCY_INPUT.test(path) || /(?:^|\/)\.gitattributes$/u.test(path)))) {
    const lockfile = commitLockfile({ repo, base, tree });
    if (lockfile.findings.length) return refusal('lockfile', lockfile.findings);
  }
  // Path status uses --no-renames, so a rename is a deletion and an addition.
  if (!rollingOwnsProtocolExports && !intervening && changesProtocolSourceShape(paths)) {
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

const originTrackingRef = 'refs/remotes/origin/v0.3';

function isCheckedOut(git, ref) {
  return git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim() === ref
    && git(['rev-parse', '--is-bare-repository']).trim() === 'false';
}

function blockedFastForward(ref, remote) {
  return { gate: { verdict: 'incomplete', check: 'origin publication', reason: {
    code: 'origin_fast_forward_failed',
    message: `Could not fast-forward ${ref} to ${remote}. Preserve local changes and reconcile the checkout before replaying.`,
  } } };
}

function originObjects(git, scratch) {
  const objects = join(scratch, 'origin-objects');
  mkdirSync(objects, { recursive: true });
  return { ...process.env,
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: git(['rev-parse', '--path-format=absolute', '--git-path', 'objects']).trim() };
}

// Git's normal fast-forward refuses even disjoint edits to the same file.
// Merge the incoming range in a private index before touching any path. Only the
// checkout gets merged bytes. The ref and shared index get origin. A file whose
// unlanded edit conflicts keeps its bytes and is held, so one draft never stops
// the other people who land from this checkout.
function dirtyFastForward(git, { repo, head, remote, scratch }) {
  const changes = commitChangedPaths({ git, base: head, tree: remote });
  const incoming = changes.map(({ path }) => path);
  if (!incoming.length) return;
  const status = git(['--no-optional-locks', '--literal-pathspecs', 'status', '--porcelain=v1', '-z',
    '--untracked-files=no', '--no-renames', '--', ...incoming]).split('\0').filter(Boolean);
  // Staged and deleted files belong to somebody's unfinished change.
  const held = new Set(status.filter(row => !row.startsWith(' M ')).map(row => row.slice(3)));
  const occupied = path => lstatSync(join(repo, path), { throwIfNoEntry: false });
  const env = { ...originObjects(git, scratch), GIT_INDEX_FILE: join(scratch, 'origin-index'), GIT_LITERAL_PATHSPECS: '1' };
  const run = (args, options) => git(args, { env, ...options });
  const diff = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];
  const patch = (from, to, omitted = []) => run([...diff, '--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/',
    from, to, '--', ...[...omitted].map(path => ':(top,exclude,literal)' + path)],
  { encoding: 'buffer', env: { ...env, GIT_LITERAL_PATHSPECS: '0' } });
  const hunks = (from, to, path) => run([...diff, '--unified=0', '--no-indent-heuristic', '--inter-hunk-context=0',
    from, to, '--', path], { encoding: 'latin1' });
  // An upstream addition may already be on disk. Include it on both
  // sides of the private merge so the checkout patch never writes it.
  const additions = changes.filter(row => row.status === 'A').map(row => row.path);
  const present = additions.filter(path => {
    const stat = occupied(path);
    if (!stat || held.has(path)) return false;
    if (stat.isFile() && run(['hash-object', '--no-filters', '--', path]).trim() === run(['rev-parse', remote + ':' + path]).trim()) return true;
    held.add(path);
    return false;
  });
  const dirty = status.map(row => row.slice(3)).filter(path => !held.has(path));
  if (!dirty.length && !present.length && !held.size) return;
  run(['read-tree', head]);
  if (present.length) run(['update-index', '-z', '--index-info'], { input: run(['ls-tree', '-z', remote, '--', ...present]) });
  const upstreamBase = present.length ? run(['write-tree']).trim() : head;
  if (dirty.length) run(['add', '-u', '--', ...dirty]);
  const before = run(['write-tree']).trim();
  const apply = ['-c', 'apply.ignoreWhitespace=false', 'apply', '--whitespace=nowarn'];
  const conflicting = merged => dirty.filter(path => {
    if (held.has(path)) return false;
    const landed = hunks(head, remote, path);
    const draft = hunks(head, before, path);
    if (!landed || !draft || nonTextChange.test(landed) || nonTextChange.test(draft)) return true;
    const edits = textHunks(draft);
    const update = textHunks(hunks(before, merged, path));
    if (!checkoutHunksMatch(textHunks(landed), edits, update)
      || duplicatesNewInsertion(edits, update, () => run(['cat-file', 'blob', head + ':' + path], { encoding: 'latin1' }))) return true;
    if (run(['hash-object', '--no-filters', '--', path]).trim() !== run(['rev-parse', before + ':' + path]).trim()) return true;
    const filtered = run(['cat-file', '--filters', '--path=' + path, merged + ':' + path], { encoding: 'buffer' });
    return run(['hash-object', '--stdin'], { input: filtered }).trim() !== run(['rev-parse', merged + ':' + path]).trim();
  });
  let merged;
  for (;;) {
    run(['read-tree', before]);
    let conflicts;
    try {
      const delta = patch(upstreamBase, remote, held);
      if (delta.length) run([...apply, '--cached', '--3way'], { input: delta });
      merged = run(['write-tree']).trim();
      conflicts = conflicting(merged);
      if (!conflicts.length) break;
    } catch (error) {
      if (error.status !== 1) throw error;
      conflicts = run(['diff', '--cached', '--name-only', '--diff-filter=U', '-z']).split('\0').filter(path => path && !held.has(path));
      if (!conflicts.length) throw error;
    }
    for (const path of conflicts) held.add(path);
  }
  return () => {
    run(['read-tree', before]);
    const tracked = changes.filter(row => !held.has(row.path) && (row.status !== 'A' || present.includes(row.path))).map(row => row.path);
    if (tracked.length) {
      run(['add', '--refresh', '--', ...tracked]);
      run(['diff-files', '--quiet', '--', ...tracked]);
    }
    const input = patch(before, merged);
    if (additions.some(path => !held.has(path) && !present.includes(path) && occupied(path))) return;
    if (input.length) run([...apply, '--index'], { input });
    return [...held];
  };
}

/** Move the local branch to a fetched origin tip while keeping every unlanded edit in the checkout. */
function fastForwardToOrigin(git, { repo, head, remote, ref, checkedOut, scratch }) {
  const advance = () => git(['update-ref', '-m', 'fast-forward from origin before publication', ref, remote, head]);
  try {
    if (!checkedOut) {
      advance();
      return { retryOrigin: true };
    }
    try {
      git(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', remote],
        { env: { ...process.env, LC_ALL: 'C' } });
      return { retryOrigin: true };
    } catch (error) {
      // A lock, unfinished merge or any other Git failure is not permission to write.
      if (error.status !== 1 || !/^error: (?:Your local changes to the following files|The following untracked working tree files|Updating the following directories) would /mu.test(error.stderr)) throw error;
    }
    const install = dirtyFastForward(git, { repo, head, remote, scratch });
    if (!install || git(['rev-parse', 'HEAD']).trim() !== head) return blockedFastForward(ref, remote);
    writeSync(2, `origin catch-up: if interrupted, reconcile checkout and index for ${head}..${remote}\n`);
    const held = install();
    if (!held) return blockedFastForward(ref, remote);
    // Record before the ref moves: a later landing of these files must not undo what they lack.
    recordCheckoutHolds(repo, held, { from: head, to: remote });
    advance();
    if (held.length) console.error(`origin catch-up: ${held.length} file(s) keep an unlanded edit that conflicts with a landed change: ${held.join(', ')}`);
    return { retryOrigin: true, syncOrigin: { base: head, commit: remote } };
  } catch {
    return blockedFastForward(ref, remote);
  }
}

/** Bring a checkout of v0.3 to origin without publishing anything. Returns whether HEAD moved. */
export async function catchUpFromOrigin({ repo, lane }) {
  const git = gitIn(repo);
  const ref = git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim();
  if (ref !== 'refs/heads/v0.3') throw new Error(`Catch-up needs a checkout of v0.3; found ${ref}`);
  const scratch = mkdtempSync(join(tmpdir(), 'happier-commit-catch-up-'));
  const cleanup = registerCommitIndexScratch(scratch);
  try {
    const result = await withCommitLock({ repo, lane }, () => {
      const head = git(['rev-parse', '--verify', ref]).trim();
      git(['fetch', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', 'origin', `+${ref}:${originTrackingRef}`]);
      const remote = git(['rev-parse', '--verify', originTrackingRef]).trim();
      if (remote === head) return {};
      git(['merge-base', '--is-ancestor', head, remote]);
      return fastForwardToOrigin(git, { repo, head, remote, ref, checkedOut: true, scratch });
    });
    if (result.syncOrigin) await syncPublishedIndex({ repo, ...result.syncOrigin });
    if (result.gate) throw new Error(formatCommitGateIncomplete(result.gate));
    return Boolean(result.retryOrigin);
  } finally {
    cleanup();
  }
}

function publishToOrigin(git, { repo, head, commit, ref, checkedOut, scratch }) {
  const incomplete = (code, message) => ({ gate: {
    verdict: 'incomplete', check: 'origin publication', reason: { code, message },
  } });
  try {
    git(['push', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${commit}:${ref}`]);
    return;
  } catch (error) {
    let remote;
    try {
      git(['fetch', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', 'origin', `+${ref}:${originTrackingRef}`]);
      remote = git(['rev-parse', '--verify', originTrackingRef]).trim();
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
    return fastForwardToOrigin(git, { repo, head, remote, ref, checkedOut, scratch });
  }
}

export const supportsRollingGeneratedOutputs = true;

export async function finalizeFrozenCommit(options, beforePublish, withPublicationLock = withCommitLock) {
  const { syncIndex, ...result } = await publishFrozenCommit(options, beforePublish, withPublicationLock);
  if (result.commit && syncIndex) {
    // The ref has moved. Index reconciliation has its own admission and may
    // wait on a foreign Git writer, so it must not occupy preparation too.
    const { publication, repo } = options;
    if (publication?.releasePreparation) {
      publication.releasePreparation();
      delete publication.releasePreparation;
    }
    try {
      const count = await syncPublishedIndex({ repo, base: result.head, commit: result.commit });
      if (count) console.error(`shared index: realigned ${count} entries`);
    } catch (error) {
      console.error(`WARNING HSTACK_SHARED_INDEX_SYNC_FAILED after ${result.commit}: ${error.message}`);
    }
  }
  return result;
}

async function publishFrozenCommit({
  repo, candidate, label = 'commit-partial', ref = 'HEAD', dry = false, sign = false, verifyTooling,
  rollingGeneratedOutputs = false, rollingGeneratedInputs, provenGeneratedOutputs = false, publication, queueFirst, proofOnly,
}, beforePublish, withPublicationLock = withCommitLock) {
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
      if (source.includes(finalizeFrozenCommit.toString()) && source.includes(publishFrozenCommit.toString())) return;
    }
    reportCommitPublicationSegment('stale-tooling', { candidate, head, boundary });
    return { gate: { verdict: 'incomplete', check: 'publication tooling',
      reason: { code: 'stale_publication_tooling', message: 'Replay on current tooling', head } } };
  };
  const currentTooling = boundary => checkTooling(git(['rev-parse', '--verify', targetRef]).trim(), boundary);
  const lane = commitLane(git, candidate);
  if (targetRef === 'refs/heads/v0.3') {
    if (!lane) return { gate: refusal('commit lane', ['Add one Lane: <board name> trailer to the commit message.']) };
    if (dry && !commitSecurityReview(git, candidate)) {
      return { gate: refusal('commit security review', ['Add one Security-Review: <status> trailer to the commit message.']) };
    }
  }
  const originalTree = git(['rev-parse', `${candidate}^{tree}`]).trim();
  const changed = commitChangedPaths({ repo, base, tree: originalTree });
  const changedPaths = changed.map(({ path }) => path);
  const { isRollingGeneratedOutput, checkRollingGeneratedFreshness, mayCheckGeneratedFreshness, renderRuntimeGeneratedOutputs,
    runtimeGeneratedInputsChanged, recordedGeneratedInputsChanged, rollingGeneratedInputsChanged, protocolProjectionChanged,
    PROTOCOL_EXPORTS_MANIFEST, isRegisteredGeneratedOutput, isServerSchemaOutput, isWebsiteSliceOutput, publicationRenderScope,
    renderRegisteredProductOutputs, renderBundledProductOutputs,
    canReuseObservedBundledOutputs } = await import('./commitTreeEntryLoads.mjs');
  const usesRollingWriter = targetRef === 'refs/heads/v0.3';
  const sourcePublisher = usesRollingWriter && !rollingGeneratedOutputs;
  const protocolManifest = PROTOCOL_EXPORTS_MANIFEST;
  const protocolRoot = posix.dirname(protocolManifest);
  const registeredOutput = sourcePublisher ? {
    owns: path => !isWebsiteSliceOutput(path) && isRegisteredGeneratedOutput(path),
    packageOutput({ root, subpath, read }) {
      if (root !== protocolRoot) return;
      try {
        const aliases = JSON.parse(read(`${protocolRoot}/export-aliases.json`) ?? '{}');
        if (aliases && Object.hasOwn(aliases, subpath)) return protocolManifest;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    },
  } : undefined;
  const protocolFile = revision => {
    const mode = git(['ls-tree', revision, '--', protocolManifest]).split(' ', 1)[0];
    if (!mode) return;
    if (mode !== '100644' && mode !== '100755') throw new SyntaxError('not a regular file');
    const manifest = JSON.parse(git(['show', `${revision}:${protocolManifest}`]));
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new SyntaxError('not a JSON object');
    const { exports, ...source } = manifest;
    return { mode, manifest, exports, source };
  };
  let beforeManifest;
  let afterManifest;
  if (usesRollingWriter && changedPaths.includes(protocolManifest)) {
    try {
      beforeManifest = protocolFile(base);
      afterManifest = protocolFile(originalTree);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return { gate: refusal('Protocol package manifest', [protocolManifest + ': expected a regular file containing a JSON object']) };
    }
  }
  const exportsChanged = JSON.stringify(beforeManifest?.exports) !== JSON.stringify(afterManifest?.exports);
  const onlyProtocolExports = beforeManifest && afterManifest && beforeManifest.mode === afterManifest.mode
    && exportsChanged && Object.hasOwn(afterManifest.manifest, 'exports')
    && JSON.stringify(beforeManifest.source) === JSON.stringify(afterManifest.source);
  // The Website capture owns slice membership. The rolling writer updates existing bodies.
  const copiedOutput = ({ path, status }) => isRegisteredGeneratedOutput(path)
    && (!isWebsiteSliceOutput(path) || status === 'M');
  const rollingOutput = change => isRollingGeneratedOutput(change.path)
    || (rollingGeneratedInputs?.length > 0 && (change.path === protocolManifest ? onlyProtocolExports : copiedOutput(change)));
  if (rollingGeneratedOutputs && (mergeParents.length || (!proofOnly && !changed.length) || !changed.every(rollingOutput))) {
    return { gate: refusal('rolling generated outputs', ['The rolling writer may publish only registered outputs from its renderer.',
      ...changed.filter(change => !rollingOutput(change)).map(({ path }) => `${path}: requires the source publication gate`),
    ]) };
  }
  if (proofOnly) {
    const changedTooling = currentTooling('generated-proof');
    if (changedTooling) return changedTooling;
    const gate = await runCommitGate({ repo, base, tree: originalTree, candidate, git, rollingOwnsProtocolExports: usesRollingWriter,
      checkUncommitted: false });
    if (gate.verdict !== 'pass') return { gate };
    // The proof judges the rendered outputs and their importers. Other broken imports belong to the ordinary
    // checks. It names its captured commit, so tooling that lands meanwhile applies to the next capture.
    const findings = generatedOutputImportFindings({ repo, tree: originalTree, generated: isRegisteredGeneratedOutput,
      manifests: [PROTOCOL_EXPORTS_MANIFEST] });
    return { gate: findings.length ? refusal('local import closure', findings) : gate };
  }
  const excludedOutput = change => copiedOutput(change) && !isServerSchemaOutput(change.path);
  const excludedOutputs = sourcePublisher ? changed.filter(excludedOutput).map(({ path }) => path) : [];
  const sourcePaths = sourcePublisher ? changed.filter(change => !excludedOutput(change)).map(({ path }) => path) : changedPaths;
  let authoredManifest;
  if (sourcePublisher && afterManifest && exportsChanged) {
    const source = { ...afterManifest.manifest };
    if (beforeManifest && Object.hasOwn(beforeManifest.manifest, 'exports')) source.exports = beforeManifest.exports;
    else delete source.exports;
    authoredManifest = {
      mode: afterManifest.mode,
      blob: git(['hash-object', '-w', '--stdin'], { input: JSON.stringify(source, null, 2) + '\n' }).trim(),
    };
  }
  const readHead = () => git(['rev-parse', '--verify', targetRef]).trim();
  let selectedOutputs = [];
  let scope = 'none';
  let render = false;
  const authoredGeneratedOutputs = excludedOutputs.length || Boolean(authoredManifest);
  let scopedOnly;
  let scratch;
  let syncIndex = false;
  let published = false;
  const preparation = publication ?? {};
  const preparationDir = usesRollingWriter && !dry ? commitGateLockPath(repo) + '.prepare' : undefined;
  const releasePreparation = () => {
    preparation.releasePreparation?.();
    delete preparation.releasePreparation;
  };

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
  let previous;
  // The committed-tooling loader keeps this object for one candidate across
  // reloads. Offer the prior bundle to the new planner, never its verdict.
  let previousBundle;
  let releaseReplay;
  let renderProtection;
  const overlapsRenderProtection = (protection, paths) => {
    const { selected, generatorChanged } = selectBundledManifestChecks(paths, { includeOutputChanges: true });
    return generatorChanged || [...selected].some(name => !protection.selected || protection.selected.includes(name))
      || recordedGeneratedInputsChanged(protection.paths, paths);
  };
  const finishReplay = reason => {
    if (!releaseReplay) return;
    if (releaseReplay.protection) reportCommitPublicationSegment('render-protection-ended', { candidate, reason });
    releaseReplay();
    releaseReplay = undefined;
    renderProtection = undefined;
  };
  let authoredTree;
  const replayCandidate = (head, env) => {
    authoredTree ??= authoredManifest ? replaceOutputs(originalTree, [[protocolManifest, authoredManifest]], env) : originalTree;
    let tree = authoredTree;
    if (head !== base) {
      if (mergeParents.length) return { gate: refusal('merge_base_moved', [`Expected ${base}; found ${head}.`]) };
      try {
        git(['merge-base', '--is-ancestor', base, head]);
      } catch (error) {
        if (error.status !== 1) throw error;
        return stale(`Packet base ${base} is no longer an ancestor of ${head}.`);
      }
    }
    if (head !== base || excludedOutputs.length) {
      const delta = git(['diff', '--binary', '--full-index', '--no-renames',
        '--no-ext-diff', '--no-textconv', '-U3', base, authoredTree, '--',
        ...excludedOutputs.map(path => `:(exclude,literal)${path}`)], { encoding: 'buffer' });
      git(['read-tree', head], { env });
      try {
        if (delta.length) git(['-c', 'apply.ignoreWhitespace=false', 'apply', '--3way', '--cached', '--whitespace=nowarn', '-'],
          { input: delta, env });
      } catch (error) {
        if (error.status !== 1) throw error;
        const conflicts = git(['diff', '--cached', '--name-only', '--diff-filter=U', '-z'], { env })
          .split('\0').filter(Boolean);
        return stale(conflicts.length ? `Patch conflicts with HEAD in: ${conflicts.join(', ')}.` : 'Patch could not be applied to HEAD.');
      }
      tree = git(['write-tree'], { env }).trim();
    }
    return { head, tree };
  };
  // A published proof already covers these copies for their capture, and the next render picks up newer inputs.
  // Only an edit to the same outputs, or to what a generator can read, still blocks them.
  const provenOutputsMoved = moved => moved.some(path => packetPaths.has(path) || /(?:^|\/)\.gitattributes$/u.test(path));
  let preflight;
  const packetMoved = (from, to) => from !== to && commitChangedPaths({ repo, base: from, tree: to, git })
    .some(({ path }) => packetPaths.has(path));
  let syntaxHead;
  const generated = isRegisteredGeneratedOutput;
  const checkAuthoredSource = async (head, tree) => {
    const started = performance.now();
    const syntax = await commitSourceSyntax({ repo, base: head, tree });
    reportCommitPublicationSegment('replay-check', {
      candidate, head, tree, check: 'authored-syntax', elapsedMs: Math.round(performance.now() - started),
    });
    if (syntax.findings.length) return { gate: refusal('syntax', syntax.findings) };
    if (scope !== 'full') {
      syntaxHead = head;
      return;
    }
    const nameStart = performance.now();
    const paths = commitChangedPaths({ repo, base: head, tree, git })
      .filter(({ path }) => COMMIT_SOURCE_PATH.test(path) && !generated(path));
    const missing = await commitMissingNames({ repo, base: head, tree, paths });
    reportCommitPublicationSegment('replay-check', {
      candidate, head, tree, check: 'authored-names', elapsedMs: Math.round(performance.now() - nameStart),
    });
    if (missing.length) return { gate: refusal('missing names', missing) };
    const exportStart = performance.now();
    const findings = authoredExportFindings({ repo, base: head, tree, generated });
    reportCommitPublicationSegment('replay-check', {
      candidate, head, tree, check: 'authored-exports', elapsedMs: Math.round(performance.now() - exportStart),
    });
    if (findings.length) return { gate: refusal('local import closure', findings) };
    syntaxHead = head;
  };
  const prepare = async (head, intervening, preparedRuntime, preparedBundle, previousRuntime) => {
    if (rollingGeneratedOutputs && head !== base && !intervening) {
      const moved = commitChangedPaths({ repo, base, tree: head }).map(({ path }) => path);
      if (provenGeneratedOutputs ? provenOutputsMoved(moved) : !rollingGeneratedInputs
        || await rollingGeneratedInputsChanged({ repo, base, tree: head, paths: moved,
          inputs: rollingGeneratedInputs, publishFirst: true })) return stale('HEAD changed inputs since the generated files were rendered.');
    }
    const staleTooling = checkTooling(head, 'prepare');
    if (staleTooling) return staleTooling;
    let commit = candidate;
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    const applied = preflight?.head === head ? preflight : replayCandidate(head, env);
    if (applied.gate) return applied;
    let { tree } = applied;
    // Reject invalid merged source before the first expensive render. Only the
    // renderer's delta still needs parsing on this pass. Replays use the normal gate.
    let syntaxBase = head;
    if (render && !replay.checked && !preparedRuntime && !intervening) {
      if (!syntaxHead || packetMoved(syntaxHead, head)) {
        const failure = await checkAuthoredSource(head, tree);
        if (failure) return failure;
      }
      syntaxBase = tree;
    }
    let runtime = preparedRuntime;
    if (render) {
      if (!runtime) {
        const bundle = previousBundle ?? publication?.previousBundle;
        // Scoped admission can take a full render seat, including through --queue-first.
        const replaying = !releaseReplay?.protection && !dry && render && !scopedOnly && !intervening
          && (previousRuntime || publication?.previousBundle);
        if (replaying && !bundle && !preparation.protectedReplayAttempted) {
          releaseReplay ??= reserveRenderReplay(repo);
        }
        const protectRender = (inputs, selected) => {
          const paths = [...new Set([...inputs, ...sourcePaths])];
          const protection = { ref: targetRef, candidate, paths, selected: selected ? [...selected] : null };
          return withPublicationLock({ repo, lane }, ({ exclusive } = {}) => {
            const currentHead = readHead();
            if (currentHead !== head) {
              reportCommitPublicationSegment('prepare-retry', {
                candidate, head, currentHead, reason: 'parent-moved-before-render-grant',
              });
              return true;
            }
            finishReplay('broadened');
            releaseReplay = reserveRenderReplay(repo, exclusive ? { bundled: true, protection } : { bundled: true });
            if (releaseReplay?.protection) {
              renderProtection = protection;
              preparation.protectedReplayAttempted = true;
              reportCommitPublicationSegment('render-protection-started', { candidate, head, inputs: paths.length });
            } else reportCommitPublicationSegment('render-protection-unavailable', { candidate, head });
            return false;
          });
        };
        const beforeBundledRender = replaying && bundle && !preparation.protectedReplayAttempted
          ? ({ inputs, selected }) => {
            if (inputs) return protectRender([...inputs, ...bundle.inputs.filter(path => bundle.verified(path))], selected);
            releaseReplay ??= reserveRenderReplay(repo);
            return false;
          }
          : undefined;
        const started = performance.now();
        let refusedInputs;
        try {
          const pathsToRender = [...new Set([...sourcePaths, ...selectedOutputs])];
          const options = { repo, base: head, tree, paths: pathsToRender, outputs: selectedOutputs, env: process.env,
            recordRefusedInputs: inputs => { refusedInputs = inputs; } };
          const bundled = preparedBundle ?? await renderBundledProductOutputs({
            ...options, scopedOnly, previous: bundle, beforeBundledRender,
            toolingReloaded: !previousBundle,
          });
          if (bundled?.requiresFullPreparation || bundled?.retryOrigin) return bundled;
          if (bundled?.findings?.length) return { gate: refusal('bundled manifest generation', bundled.findings) };
          // A later writer can fail. The bundle planner compares its own
          // source tree on retry, independently of the remaining writers.
          previousBundle = bundled;
          if (publication) publication.previousBundle = bundled;
          const bundleEntries = (bundled?.files ?? []).map(([path, content]) => [path,
            content === null ? null : decodeOutput({ mode: '100644', content })]);
          const bundledTree = replaceOutputs(tree, bundleEntries, env);
          const bundledMs = Math.round(performance.now() - started);
          const paths = new Set([...pathsToRender, ...bundleEntries.map(([path]) => path)]);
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
              inlinePaths: [...paths],
            })) inline = previousInline;
          }
          if (!inline) {
            const rendered = await renderRuntimeGeneratedOutputs({
              ...options, tree: bundledTree, translations, scopedOnly, paths: [...paths],
            });
            if (rendered.requiresFullPreparation) return rendered;
            actionRoutingMs = rendered.actionRoutingMs;
            const entries = rendered.files.map(([path, content]) => [path, {
              mode: '100644', blob: git(['hash-object', '-w', '--stdin'], { input: content }).trim(),
            }]);
            inline = { tree: bundledTree, paths, translations, entries, inputs: rendered.inputs, verified: rendered.verified };
          }
          const inlineTree = replaceOutputs(bundledTree, inline.entries, env);
          const inlineMs = Math.round(performance.now() - started) - bundledMs;
          const bundledInputs = bundled ? [...bundled.inputs, ...bundleEntries.map(([path]) => path)] : [];
          // Without a bundle, these writers are the whole render and nothing has protected it yet.
          if (replaying && !bundled && !preparation.protectedReplayAttempted && previousRuntime?.inputs.length
            && await protectRender(previousRuntime.inputs, [])) return { retryOrigin: true };
          const projections = await renderRegisteredProductOutputs({
            ...options, tree: inlineTree, rollingOwnsOutputs: false, scopedOnly,
            recordRefusedInputs: inputs => { refusedInputs = [...bundledInputs, ...inputs, ...inline.inputs]; },
          }, previousRuntime?.projections);
          if (projections.requiresFullPreparation) return projections;
          const projectedEntries = projections.entries.map(([path, output]) => [
            path, output === null ? null : decodeOutput(output),
          ]);
          const entries = [...bundleEntries, ...inline.entries, ...projectedEntries];
          const repaired = replaceOutputs(inlineTree, projectedEntries, env);
          const changed = new Set(commitChangedPaths({ repo, base: tree, tree: repaired }).map(({ path }) => path));
          // Only the renderer's own changes can authorize an exact checkout
          // update. Packet-supplied paths retain ordinary deletion protection.
          for (const path of packetPaths) changed.delete(path);
          // A render can return entries whose bytes and modes already match the
          // candidate. A source-only packet has no generated entries to carry.
          const sourceOnly = !authoredGeneratedOutputs && repaired === tree;
          runtime = { entries: sourceOnly ? [] : entries, bundled, bundledInputs, inline, projections,
            renderedPaths: changed, inputs: [...bundledInputs, ...projections.inputs, ...inline.inputs] };
          tree = repaired;
          if (entries.length || runtime.inputs.length) {
            const elapsedMs = Math.round(performance.now() - started);
            reportCommitPublicationSegment('runtime-generated', {
              candidate, head, elapsedMs, bundledMs, inlineMs, registeredMs: elapsedMs - bundledMs - inlineMs,
              protocolReused: projections === previousRuntime?.projections, actionRoutingMs, entryCount: entries.length,
            });
            // Generation can outlive the gate that started it. Yield before
            // spending another full import walk on a superseded verdict.
            const currentHead = readHead();
            const staleTooling = checkTooling(currentHead, 'runtime-generated');
            if (staleTooling) return staleTooling;
            if (!dry && sourceOnly && !releaseReplay && currentHead !== head && bundledInputs.length) {
              const moved = commitChangedPaths({ repo, base: head, tree: currentHead, git });
              if (recordedGeneratedInputsChanged(bundledInputs, moved.map(({ path }) => path))
                && !canReuseObservedBundledOutputs(bundled, head, moved)) {
                // The normal planner must settle the new writer inputs before
                // structural checks on that parent. Keep the completed render for it.
                previous = { head, runtime };
                reportCommitPublicationSegment('prepare-retry', {
                  candidate, head, currentHead, reason: 'parent-moved-after-render',
                });
                return { retryOrigin: true };
              }
            }
          }
        } catch (error) {
          if (error?.code === COMMIT_RENDERER_STALLED) throw error;
          const staleTooling = currentTooling('runtime-generated');
          if (staleTooling) return staleTooling;
          if (dependencyRefreshWriterBusy(error) || (!dry && error?.code === COMMIT_GATE_DISK_LOW)) throw error;
          return { refusedInputs, gate: refusal('runtime generated outputs', [
            error.message,
          ]) };
        }
      } else tree = replaceOutputs(tree, runtime.entries, env);
    }
    // A later refusal cannot undo the renderer's successful work. Keep it
    // for the existing input comparison if the parent moves during checks.
    if (!intervening && runtime) previous = { head, runtime };
    const replayGate = await runCommitGate({ repo, base: head, tree, candidate, syntaxBase, env: process.env, replay, intervening, git,
      namesRemaining: scope === 'full' && syntaxBase !== head ? generated : undefined,
      generatedModuleTables: runtime?.projections.generatedModuleTables,
      registeredOutput: !render ? registeredOutput : undefined,
      rollingOwnsProtocolExports: usesRollingWriter,
      onCheck: (check, elapsedMs) => reportCommitPublicationSegment('replay-check', {
        candidate, head, tree, check, elapsedMs,
      }) });
    if (replayGate.verdict !== 'pass') {
      const changedTooling = currentTooling('replay-check');
      if (changedTooling) return changedTooling;
      if (!intervening && sourcePublisher && !render && replay.failedImports?.generatedImports?.size) {
        return { strictOutputs: [...replay.failedImports.generatedImports], head, tree };
      }
      return { gate: replayGate, runtime };
    }
    if (!usesRollingWriter) {
      const paths = replay.checked.paths.map(({ path }) => path);
      if (intervening) {
        // Defer both tree planning and generator checks past the writer lock.
        if (mayCheckGeneratedFreshness(paths)) return;
      } else {
        const failure = await checkRollingGeneratedFreshness({
          repo, base: head, tree, paths, env: process.env, skipProtocolExports: Boolean(replay.protocolInputs),
        });
        if (failure) return { gate: refusal(failure.check, failure.findings) };
      }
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
    return { commit, head, tree, runtime };
  };
  const workerFree = !sign && !mergeParents.length
    && (rollingGeneratedOutputs ? Boolean(rollingGeneratedInputs)
      : usesRollingWriter || changedPaths.every(path => !BUNDLED_MANIFEST_ASSET.test(path)));
  const packetPaths = new Set(sourcePaths);
  const rebaseWithoutWorker = async (head, currentHead, { runtime, refusedInputs, gate }) => {
    const intervening = commitChangedPaths({ repo, base: head, tree: currentHead, git });
    if (intervening.some(({ path }) => packetPaths.has(path) || DEPENDENCY_INPUT.test(path) || compilerConfig.test(path))) return;
    // Preparation already checked supplied manifests against their renderer and
    // this decoder. Recheck a changed decoder outside the ref lock.
    if (intervening.some(({ path }) => path === INDEXED_DECLARATION_READER
      || replay.passed?.observe.compilerInputs?.has(path))) return;
    // The frozen lockfile check materializes dependency inputs with git archive.
    if (sourcePaths.some(path => DEPENDENCY_INPUT.test(path))
      && intervening.some(({ path }) => /(?:^|\/)\.gitattributes$/u.test(path))) return;
    const movedPaths = intervening.map(({ path }) => path);
    if (rollingGeneratedOutputs && (provenGeneratedOutputs ? provenOutputsMoved(movedPaths) : await rollingGeneratedInputsChanged({
      repo, base: head, tree: currentHead, paths: movedPaths, inputs: rollingGeneratedInputs, publishFirst: true, conservative: true, git,
    }))) return;
    if (await protocolProjectionChanged({ repo }, runtime?.projections, movedPaths)) return;
    if (replay.protocolInputs && recordedGeneratedInputsChanged(replay.protocolInputs, movedPaths)) return;
    // Only compare repeated refusals when their captured sources stayed unchanged.
    if (refusedInputs && recordedGeneratedInputsChanged(refusedInputs, movedPaths)) return;
    if (runtime?.inputs.length) {
      if (renderProtection && overlapsRenderProtection(renderProtection, movedPaths)) return;
      // Reuse a complete writer observation for existing source edits. A
      // captured add, removal or data change still requires ordinary replay.
      const useObservedBundle = (!authoredGeneratedOutputs && !runtime.entries.length
        && canReuseObservedBundledOutputs(runtime.bundled, head, intervening))
        || (renderProtection && intervening.every(({ status, path }) =>
          (status === 'M' && COMMIT_SOURCE_PATH.test(path)) || !recordedGeneratedInputsChanged(runtime.bundledInputs, [path])));
      const inputs = useObservedBundle ? [...runtime.inline.inputs, ...runtime.projections.inputs,
        ...runtime.bundledInputs.filter(path => runtime.bundled.verified(path))] : runtime.inputs;
      if (runtimeGeneratedInputsChanged({
        repo, base: head, tree: currentHead, paths: movedPaths, outputs: selectedOutputs, inputs, git, conservative: true,
      })) return;
    }
    const imports = gate?.check === 'local import closure' ? replay.failedImports : replay.passed;
    // Ordinary source checks apply to the captured parent. The rolling checker
    // owns incompatibilities introduced by a disjoint concurrent publication.
    if (imports && (gate || !sourcePublisher || render)) {
      if (gate && [...imports.observe.workingSources.values()].some(digest => digest !== null)) return;
      reportCommitPublicationSegment('lock-step-start', { candidate, head: currentHead, step: 'import inputs' });
      if (!canReuseCommitImportCheck({ git, base: currentHead, prior: imports, intervening })) return;
    }
    // A refusal can only be returned, never applied or published.
    if (gate) return checkTooling(currentHead, 'repeated-refusal') ?? { gate };
    reportCommitPublicationSegment('lock-step-start', { candidate, head: currentHead, step: 'apply checked packet' });
    return await prepare(currentHead, intervening, runtime);
  };
  const publish = prepared => {
    if (prepared.gate) return { gate: prepared.gate };
    if (prepared.requiresFullPreparation) return prepared;
    const { commit, head, tree } = prepared;
    if (!dry) {
      reportCommitPublicationSegment('lock-step-start', { candidate, head, step: 'publish' });
      const changedTooling = currentTooling('publish');
      if (changedTooling) return changedTooling;
      const protectedReplay = preparationDir && activeRenderReplay(preparationDir, targetRef);
      if (protectedReplay && protectedReplay.marker !== releaseReplay?.protection) {
        const written = commitChangedPaths({ repo, base: head, tree, git }).map(({ path }) => path);
        if (overlapsRenderProtection(protectedReplay, written)) {
          reportCommitPublicationSegment('render-protection-wait', { candidate, protectedCandidate: protectedReplay.candidate });
          return { waitForReplay: protectedReplay.marker };
        }
      }
      beforePublish?.({ commit, head, tree });
      syncIndex = isCheckedOut(git, targetRef);
      if (pushToOrigin) {
        const remote = publishToOrigin(git, { repo, head, commit, ref: targetRef, checkedOut: syncIndex, scratch });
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
      ...(prepared.runtime?.renderedPaths.size ? { renderedPaths: prepared.runtime.renderedPaths } : {}) };
  };

  let removeScratch;
  const run = async (borrowed = false) => {
    const toolingAtStart = currentTooling('start');
    if (toolingAtStart) return toolingAtStart;
    if (!scratch) {
      scratch = mkdtempSync(join(tmpdir(), 'happier-commit-replay-'));
      removeScratch = registerCommitIndexScratch(scratch);
    }
    scopedOnly = borrowed;
    let result;
    const finalize = (head, run) => {
      // A dry result describes the checked parent. Only a writer needs to catch up with the ref.
      if (dry) return run(head);
      const requested = performance.now();
      return withPublicationLock({ repo, lane }, () => {
        reportCommitPublicationSegment('lock-acquired', { candidate, waitMs: Math.round(performance.now() - requested) });
        reportCommitPublicationSegment('lock-step-start', { candidate, head, step: 'read current ref' });
        return run(readHead());
      });
    };
    const waitForRenderDependencies = async () => {
      const { withDependencyConsumption } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
      // Keep preparation admission while the existing writer finishes, without
      // holding the publication ref lock or starting another dependency refresh.
      await withDependencyConsumption({ installDir: repo, refresh: false }, () => {});
    };
    const prepareHead = async head => {
      let runtime;
      let bundled;
      if (previous?.runtime) {
        const moved = commitChangedPaths({ repo, base: previous.head, tree: head }).map(({ path }) => path);
        if (!runtimeGeneratedInputsChanged({
          repo, base: previous.head, tree: head, paths: moved, outputs: selectedOutputs, inputs: previous.runtime.inputs,
        }) && !await protocolProjectionChanged({ repo }, previous.runtime.projections, moved)) {
          runtime = previous.runtime;
          reportCommitPublicationSegment('runtime-generated-reused', { candidate, head, checkedHead: previous.head });
        } else if (previous.runtime.bundledInputs.length
          && !recordedGeneratedInputsChanged(previous.runtime.bundledInputs, moved)) {
          bundled = previous.runtime.bundled;
          reportCommitPublicationSegment('bundled-runtime-reused', { candidate, head, checkedHead: previous.head });
        }
      }
      const prepared = await prepare(head, undefined, runtime, bundled, previous?.runtime)
        .then(value => ({ value }), error => ({ error }));
      return prepared;
    };
    let priorRefusal;
    // Cutting a replay short costs a large packet its whole preparation again. Once is enough.
    let replayWasCutShort = false;
    do {
      // A retry keeps the packet's preparation admission. A moved HEAD can
      // reuse checked output under the lock, or trigger a new render here.
      const head = readHead();
      const prepared = await prepareHead(head);
      // Replaying on a moved parent would immediately reclaim the stalled seat.
      if (prepared.error?.code === COMMIT_RENDERER_STALLED) {
        const { code, message } = prepared.error;
        return { gate: { verdict: 'incomplete', check: 'runtime generated outputs', reason: { code, message } } };
      }
      if (prepared.error?.code === COMMIT_GATE_DISK_LOW && !dry) {
        const protectedAttempt = Boolean(releaseReplay?.protection);
        finishReplay('disk');
        reportCommitPublicationSegment('preparation-queued', { candidate, head, reason: prepared.error.message });
        const wait = () => waitForCommitGateDisk(process.env, prepared.error.path);
        if (protectedAttempt) return { retryAfterProtection: true, wait };
        await wait();
        result = { retryOrigin: true };
        continue;
      }
      if (dependencyRefreshWriterBusy(prepared.error)) {
        const protectedAttempt = Boolean(releaseReplay?.protection);
        finishReplay('dependencies');
        if (protectedAttempt) return { retryAfterProtection: true, wait: waitForRenderDependencies };
        await waitForRenderDependencies();
        result = { retryOrigin: true };
        continue;
      }
      if (prepared.value?.requiresFullPreparation || prepared.value?.strictOutputs) return prepared.value;
      if (prepared.value?.retryOrigin) {
        result = prepared.value;
        continue;
      }
      let indexInterrupted = false;
      result = await finalize(head, async currentHead => {
        if (currentHead !== head) {
          const gate = prepared.value?.gate;
          const comparable = (gate?.check === 'runtime generated outputs' && (prepared.value.refusedInputs?.length || prepared.value.runtime?.inputs.length))
            || (gate?.check === 'local import closure' && replay.failedImports);
          const lastRefusal = priorRefusal;
          priorRefusal = undefined;
          if (workerFree && (prepared.value?.commit || comparable)) {
            const started = performance.now();
            let rebased;
            replayDeadline = replayWasCutShort ? undefined : started + PUBLICATION_LOCK_WAIT_NOTICE_MS;
            reportCommitPublicationSegment('lock-step-start', { candidate, head: currentHead, step: 'validate parent delta' });
            try {
              rebased = await rebaseWithoutWorker(head, currentHead, prepared.value);
            } catch (error) {
              if (error.code !== 'ETIMEDOUT') throw error;
              indexInterrupted = true;
              replayWasCutShort = true;
              reportCommitPublicationSegment('lock-yield', {
                candidate, head, currentHead, reason: 'preparation-budget-exceeded',
              });
            } finally {
              replayDeadline = undefined;
            }
            // Retain a diagnostic only across an unrelated move. A relevant
            // input change or a different finding starts the comparison over.
            if (rebased && comparable && rebased.gate === gate) priorRefusal = JSON.stringify([gate.check, gate.findings]);
            if (rebased && (!priorRefusal || priorRefusal === lastRefusal) && rebased.gate?.check !== 'stale_base') {
              const published = publish(rebased);
              if (!published.waitForReplay) reportCommitPublicationSegment('lock-replayed', {
                candidate, head, currentHead, heldMs: Math.round(performance.now() - started),
              });
              return published;
            }
          }
          reportCommitPublicationSegment('prepare-retry', {
            candidate, head, currentHead,
            reason: 'parent-moved-after-prepare',
            refusedCheck: prepared.value?.gate?.check,
            importFinding: gate?.check === 'local import closure' ? gate.findings[0] : undefined,
          });
          return { retryOrigin: true };
        }
        if ('error' in prepared) throw prepared.error;
        return publish(prepared.value);
      });
      const retryAfterProtection = result.retryOrigin && Boolean(releaseReplay?.protection);
      if (retryAfterProtection) finishReplay('parent-moved');
      const syncOrigin = result.syncOrigin && (async () => {
        const { base, commit } = result.syncOrigin;
        try {
          await syncPublishedIndex({ repo, base, commit });
        } catch (error) {
          console.error(`WARNING HSTACK_SHARED_INDEX_SYNC_FAILED after origin catch-up ${base}..${commit}: ${error.message}`);
          return blockedFastForward(targetRef, commit);
        }
      });
      if (indexInterrupted) rmSync(join(scratch, 'index.lock'), { force: true });
      if (retryAfterProtection) return { retryAfterProtection, wait: syncOrigin };
      const syncFailure = await syncOrigin?.();
      if (syncFailure) return syncFailure;
    } while (result.retryOrigin);
    return result.commit && syncIndex ? { ...result, syncIndex } : result;
  };

  const checkAuthoredBeforeQueue = async () => {
    if (!render) return;
    // Full renders need the current producers even for disjoint edits. Only a Git tree survives
    // the wait. A different parent requires a fresh replay.
    const head = readHead();
    if (authoredGeneratedOutputs || (scope === 'full' ? head !== base : packetMoved(base, head))) {
      const dir = mkdtempSync(join(tmpdir(), 'happier-commit-preflight-'));
      const cleanup = registerCommitIndexScratch(dir);
      try {
        preflight = replayCandidate(head, { ...process.env, GIT_INDEX_FILE: join(dir, 'index') });
        if (preflight.gate) return head === readHead() ? checkTooling(head, 'preflight') ?? preflight : undefined;
      } finally {
        cleanup();
      }
    }
    const failure = await checkAuthoredSource(preflight?.head ?? base, preflight?.tree ?? originalTree);
    if (failure && head === readHead()) return checkTooling(head, 'preflight') ?? failure;
  };
  try {
    if (!usesRollingWriter) return await run();
    const packet = !dry && !rollingGeneratedOutputs && {
      lane, subject: git(['show', '-s', '--format=%s', candidate]).trim(), paths: sourcePaths, revision: `${base}:${originalTree}`,
    };
    const admission = {
      repo, render, scoped: false, queueFirst, packet,
      async beforeQueue() {
        const refusal = await checkAuthoredBeforeQueue();
        // Authored checks can span a tooling rollout. Reload before allocating a
        // full ticket so the current selector can still use scoped admission.
        if (!refusal && scope === 'full') return currentTooling('preparation-queue');
        return refusal;
      },
      onWait: () => reportCommitPublicationSegment('preparation-queued', { candidate, render, scoped: admission.scoped }),
      onRetryRank: (segment, ordinal) => reportCommitPublicationSegment(segment, { candidate, ordinal }),
    };
    for (;;) {
      const result = await withCommitPreparation(admission, run, preparation);
      if (result.strictOutputs) {
        releasePreparation();
        selectedOutputs = result.strictOutputs;
        const paths = [...new Set([...sourcePaths, ...selectedOutputs])];
        scope = await publicationRenderScope({ repo, base: result.head, tree: result.tree, paths });
        if (scope === 'none') scope = 'full';
        render = admission.render = true;
        admission.scoped = scope === 'scoped';
        admission.pluginEdit = admission.scoped && selectBundledManifestChecks(paths).selected.size > 0;
        continue;
      }
      if (!result.waitForReplay && !result.retryAfterProtection) {
        finishReplay(result.commit ? 'published' : result.gate?.reason?.code ?? result.gate?.verdict);
        return result;
      }
      // A prepared overlapping packet waits on the existing reservation without
      // taking a ref lock or leaving either preparation pool unusable.
      finishReplay('older-protection');
      releasePreparation();
      admission.queueFirst = false;
      if (result.waitForReplay) await waitForRenderReplay(preparationDir, result.waitForReplay);
      const waitFailure = await result.wait?.();
      if (waitFailure) return waitFailure;
    }
  } catch (error) {
    if (!scratch || published) throw error;
    const staleTooling = currentTooling('failed-before-publication');
    if (staleTooling) return staleTooling;
    throw error;
  } finally {
    finishReplay('exited');
    if (!publication) releasePreparation();
    removeScratch?.();
  }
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
