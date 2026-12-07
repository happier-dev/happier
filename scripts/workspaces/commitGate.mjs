#!/usr/bin/env node
// The exact-tree safety checks and ref lock shared by every commit writer.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearsWorkingDependencyInputDrift, RELOAD_DEPENDENCY_INPUTS } from '../../apps/stack/scripts/runtime/launch/reloadDependencyInputs.mjs';
import { BOARD_PATH, commitLane, commitMessageLane } from '../board/postBoardEntry.mjs';
import { commitSourceSyntax } from './commitSourceSyntax.mjs';
import { commitPluginManifests } from './commitPluginManifests.mjs';
import { commitLockfile, DEPENDENCY_INPUT } from './commitLockfile.mjs';
import { COMMIT_SOURCE_PATH, commitChangedPaths, commitImportsOverlap, commitLocalImportClosure, commitProducerClosure, createRevisionViewReader, gitIn, observeCommitImportClosure, restoresHeadImports as verifyHeadImportRepair, reuseCommitImportClosure } from './commitProducerClosure.mjs';
import { commitPrismaRuntimeImports } from './commitPrismaRuntimeImports.mjs';
import { commitExtensionBoundaries } from './commitExtensionBoundaries.mjs';
import { commitImportCycles, RESOLUTION_INPUT } from './commitImportCycles.mjs';
import { checkCommitBundledPluginManifestFreshness, checkCommitGeneratedOutputFreshness, defaultCommitTreeLedger, isCommitRegenerableOutput, regenerateCommitOutputs } from './commitTreeEntryLoads.mjs';
import { withCommitLock } from './commitWriterLock.mjs';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
import { getForegroundCommandResult, spawnForegroundCommand } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { readLinuxAdmissionMemory } from '../../apps/stack/scripts/utils/proc/admission_memory.mjs';
import { COMMAND_MEMORY_MEASUREMENTS, HEAVYWEIGHT_COMMAND_RESOURCES } from '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { allocateRegisteredScratch } from '../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { removeHappierTempDirAsync } from '../../packages/cli-common/tempDirOwnership.mjs';
import { assertCommitGateDisk, commitGateScratchRoot } from './commitGateScratch.mjs';
export { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';


export { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';

class CommitGateUnavailable extends Error {
  constructor(check, cause) {
    super(`commit gate unavailable: ${check} could not judge: ${String(cause?.message ?? cause).slice(0, 600)}`);
    this.check = check;
    this.unavailable = true;
    this.exitCode = COMMIT_GATE_EXIT.unavailable;
  }
}

async function measureCheck(notes, check, run) {
  const started = performance.now();
  try {
    return await run();
  } catch (error) {
    throw new CommitGateUnavailable(check, error);
  } finally {
    notes.push(`${check}: ${Math.round(performance.now() - started)} ms`);
  }
}

export async function runCommitGate({ repo, base, tree, env = process.env, phase = 'commit', cacheDir = env.P03_GATE_CACHE }) {
  assertCommitGateDisk(env, repo, cacheDir);
  return await runFastCommitGate({ repo, base, tree, phase, cacheDir, env });
}

async function runFastCommitGate({ repo, base, tree, phase = 'commit', cacheDir = process.env.P03_GATE_CACHE, env = process.env,
  observe, freshInputs }) {
  const scratch = cacheDir ? undefined : allocateRegisteredScratch('commit-scratch', commitGateScratchRoot(), 'happier-commit-gate-');
  try {
    return await judgeFastCommit({ repo, base, tree, cacheDir: resolve(cacheDir ?? scratch), phase, env, observe, freshInputs });
  } finally {
    if (scratch) await removeHappierTempDirAsync(scratch);
  }
}

async function judgeFastCommit({ repo, base, tree, cacheDir, phase, env, observe, freshInputs }) {
  const notes = [];
  let inputs = freshInputs ?? [];
  let publicationGate;
  const judge = (check, run) => measureCheck(notes, check, run);
  const refused = (check, findings) => ({ verdict: 'refused', check, findings, notes });
  const readView = createRevisionViewReader(repo, { trackedOnly: phase === 'commit', observe });
  const baselinePath = 'scripts/testing/lib/rawUiStyleBaseline.json';
  const baselineGrowth = await judge('UI style literal baseline', () => {
    if (!commitChangedPaths({ repo, base, tree }).some(entry => entry.path === baselinePath)) return [];
    const beforeText = readView(base).read(baselinePath);
    const afterText = readView(tree).read(baselinePath);
    // The first adoption establishes the inventory; subsequent packets may only remove debt.
    if (!beforeText || !afterText || beforeText === afterText) return [];
    const before = JSON.parse(beforeText);
    const after = JSON.parse(afterText);
    return Object.entries(after).flatMap(([file, properties]) => Object.entries(properties).flatMap(([property, count]) =>
      !Number.isSafeInteger(count) || count < 0 || count > (before[file]?.[property] ?? 0)
        ? [`${file}: ${property} baseline increase rejected (${count})`] : []));
  });
  if (baselineGrowth.length) return refused('UI style literal baseline', baselineGrowth);
  if (phase === 'post-commit') {
    const closure = await judge('producer closure', () => commitProducerClosure({ repo, base, tree, readView }));
    if (closure.findings.length) return refused('producer closure', closure.findings);
    const boundary = await judge('plugin import boundary', () => commitExtensionBoundaries({ repo, base, tree }));
    if (boundary.findings.length) return refused('plugin import boundary', boundary.findings);
    const manifests = await judge('plugin manifests', () => commitPluginManifests({ repo, base, tree, cacheDir }));
    if (manifests.findings.length) return refused('plugin manifests', manifests.findings);
    return { verdict: 'pass', check: null, findings: [], notes };
  }
  const syntax = await judge('syntax', () => commitSourceSyntax({ repo, base, tree }));
  if (syntax.findings.length) return refused('syntax', syntax.findings);
  const imports = await judge('local import closure', () => commitLocalImportClosure({ repo, base, tree, readView, observe }));
  if (imports.findings.length) return refused('local import closure', imports.findings);
  const cycles = await judge('import cycles', () => commitImportCycles({ repo, base, tree, cacheDir: join(cacheDir, 'import-cycles'), readView }));
  if (cycles.findings.length) return refused('eager import cycle through a changed module (a TDZ at load)', cycles.findings);

  const lockfile = await judge('lockfile', () => commitLockfile({ repo, base, tree }));
  notes.push(`lockfile: ${lockfile.note}`);
  if (lockfile.findings.length) return refused('lockfile', lockfile.findings);

  if (phase === 'commit') {
    const paths = commitChangedPaths({ repo, base, tree });
    const prisma = await judge('Prisma runtime imports', () => commitPrismaRuntimeImports({ tree, paths, readView }));
    if (prisma.findings.length) return refused('Prisma runtime imports', prisma.findings);
    if (freshInputs === undefined) {
      const fresh = await judgeGeneratedFreshness({ repo, tree, paths, env, notes });
      if (fresh.gate) return fresh.gate;
      inputs = fresh.inputs;
    }
    if (observe) {
      // The former disjoint-publication path also checked this broader closure.
      // Establish that verdict in the same initial read view before reusing it.
      const closure = await judge('producer closure', () => commitProducerClosure({ repo, base, tree, readView, paths, observe }));
      if (closure.findings.length) publicationGate = refused('producer closure', closure.findings);
      await judge('import reuse inputs', () => observeCommitImportClosure({ paths, view: readView(tree) }));
    }
  }

  return { verdict: 'pass', check: null, findings: [], notes, inputs, publicationGate };
}

async function judgeGeneratedFreshness({ repo, tree, paths, env, notes }) {
  const inputs = new Set();
  const freshness = { repo, tree, paths: paths.map(({ path }) => path), env,
    recordInputs: captured => captured.forEach(path => inputs.add(path)) };
  const judge = (check, run) => measureCheck(notes, check, run);
  const refused = (check, findings) => ({ gate: { verdict: 'refused', check, findings, notes } });
  const manifests = await judge('bundled plugin manifest freshness',
    () => checkCommitBundledPluginManifestFreshness(freshness));
  if (manifests.length) return refused('bundled plugin manifest freshness', manifests);
  const generated = await judge('generated output freshness', () => checkCommitGeneratedOutputFreshness(freshness));
  if (generated.length) return refused('generated output freshness', [
    ...generated, 'Run the owning generator and include the updated files in the candidate.',
  ]);
  return { inputs: [...inputs] };
}

export function formatCommitGateIncomplete(result) {
  return `commit gate incomplete (${result.check}): ${JSON.stringify(result.reason)}`;
}

/** One message for a refusal, the same from every writer. */
export function formatCommitGateRefusal(result) {
  return [`Commit refused by the commit gate (${result.check}): ${result.findings.length} finding(s):`,
    ...result.findings.map(finding => `  ${finding}`)].join('\n');
}

function unnamedPostBaseRemovals(git, base, head, tree, message, regenerated) {
  const pathsChanged = (from, to) => git(['diff', '--name-only', '--no-renames', '-z', from, to]).split('\0').filter(Boolean);
  const changedSinceBase = new Set(pathsChanged(base, head));
  const namedLines = new Set(message.split(/\r?\n/u).map(line => line.trim()).filter(Boolean));
  const removals = [];
  const diff = (from, to, path) => git(['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv',
    '--no-renames', '--no-color', '--unified=0', from, to, '--', path]);
  for (const path of pathsChanged(head, tree)) {
    if (!changedSinceBase.has(path) || regenerated?.some(([output]) => output === path)) continue;
    const added = [];
    for (const line of diff(base, head, path).split('\n')) {
      const range = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(line);
      if (range && range[2] !== '0') added.push([Number(range[1]), Number(range[1]) + Number(range[2] ?? 1)]);
    }
    if (!added.length) continue;
    let oldLine = 0;
    let rangeIndex = 0;
    for (const line of diff(head, tree, path).split('\n')) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/u.exec(line);
      if (hunk) {
        oldLine = Number(hunk[1]);
      } else if (oldLine && line.startsWith('-')) {
        while (added[rangeIndex]?.[1] <= oldLine) rangeIndex++;
        const text = line.slice(1).trim();
        if (added[rangeIndex]?.[0] <= oldLine && !namedLines.has(text) && !namedLines.has(`${path}:${oldLine}`)) removals.push({ path, line: oldLine, text });
        oldLine++;
      }
    }
  }
  return removals;
}

/** Compose the frozen delta against a proposed parent in a private index. */
async function composeReplayedPacket({ git, packet, head, scratchRoot = commitGateScratchRoot(), excluded = [], generated, render }) {
  const parentTree = git(['rev-parse', `${head}^{tree}`]).trim();
  const scratch = allocateRegisteredScratch('commit-scratch', scratchRoot, 'replay-index-');
  const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index'), GIT_LITERAL_PATHSPECS: '1' };
  const gitIndex = (args, options) => git(args, { ...options, env: options?.env ?? env });
  const writeTree = () => gitIndex(['write-tree']).trim();
  try {
    git(['merge-base', '--is-ancestor', packet.base, head]);
    const patch = git(['diff', '--binary', '--full-index', '--no-renames', packet.base, packet.tree,
      ...(excluded.length ? ['--', '.', ...excluded.map(path => `:(exclude,literal)${path}`)] : [])], { encoding: 'buffer' });
    gitIndex(['read-tree', head]);
    try {
      if (patch.length) gitIndex(['apply', '--cached'], { input: patch });
    } catch {
      gitIndex(['read-tree', head]);
      try {
        gitIndex(['apply', '--cached', '--3way'], { input: patch });
      } catch (cause) {
        const stages = gitIndex(['ls-files', '--unmerged', '-z']).split('\0').filter(Boolean);
        const conflicts = [...new Set(stages.map(record => record.slice(record.indexOf('\t') + 1)))];
        if (conflicts.length) throw new Error(`patch conflicts in: ${conflicts.join(', ')}`);
        throw cause;
      }
    }
    if (render) {
      try { generated = await render(writeTree()); }
      catch (error) { throw new CommitGateUnavailable('generated output replay', error); }
    }
    if (generated) {
      const updates = generated.map(([path, value]) => value
        ? `${value.mode} ${value.blob}\t${path}\0`
        : `0 ${'0'.repeat(parentTree.length)}\t${path}\0`).join('');
      if (updates) gitIndex(['update-index', '-z', '--index-info'], { input: updates });
    }
    gitIndex(['diff', '--cached', '--check', head, '--', '.', ':(exclude)patches/*.patch'], {
      env: { ...env, GIT_LITERAL_PATHSPECS: '0' },
    });
    const tree = writeTree();
    if (tree === parentTree) throw new Error('Packet is already present at HEAD');
    return { base: head, tree, generated };
  } catch (cause) {
    if (cause instanceof CommitGateUnavailable) throw cause;
    throw new CommitGateUnavailable('frozen packet no longer applies to HEAD; refresh the patch', cause.stderr?.toString().trim() || cause);
  } finally {
    await removeHappierTempDirAsync(scratch);
  }
}

function composePacketAgainstHead({ git, head, packet, replayScratchRoot }) {
  return head === packet.base ? packet : composeReplayedPacket({ git, packet, head, scratchRoot: replayScratchRoot });
}

async function checkPreparedPacket({ repo, git, head, packet, exact, message, priority, readView, observe, freshInputs, reuse, refreshFreshness }) {
  if (priority?.dependencyInputs && !await clearsWorkingDependencyInputDrift({ repoDir: repo, head, tree: exact.tree })) {
    return { priorityExpired: true };
  }
  if (priority?.breaking && head !== priority.head && !priorityStillApplies({ repo, git, head, priority, tree: exact.tree })) {
    return { priorityExpired: true };
  }
  if (head !== packet.base && message !== undefined) {
    const started = performance.now();
    const removals = unnamedPostBaseRemovals(git, packet.base, head, exact.tree, message, exact.generated);
    console.error(`commit gate: post-base line removal: ${Math.round(performance.now() - started)} ms`);
    if (removals.length) return { gate: {
      verdict: 'refused', check: 'post-base line removal', notes: [],
      findings: removals.map(({ path, line, text }) => `${path}:${line}: name this removed line in the commit message: ${text}`),
    } };
  }
  const basis = { repo, base: head, tree: exact.tree };
  if (reuse) {
    if (reuse.publicationGate) return { gate: reuse.publicationGate };
    const notes = [];
    const { findings } = await measureCheck(notes, 'plugin import boundary', () => commitExtensionBoundaries(basis));
    console.error(`commit gate: publication ${notes[0]}`);
    if (findings.length) return { gate: { verdict: 'refused', check: 'plugin import boundary', findings, notes } };
    if (!refreshFreshness) return { inputs: reuse.inputs };
    const freshnessNotes = [];
    const result = await judgeGeneratedFreshness({ repo, tree: exact.tree, paths: commitChangedPaths(basis), env: process.env,
      notes: freshnessNotes });
    for (const note of freshnessNotes) console.error(`commit gate: ${note}`);
    return result;
  }
  if (readView) {
    const guards = [
      ['local import closure', () => commitLocalImportClosure({ ...basis, readView })],
      ['producer closure', () => commitProducerClosure({ ...basis, readView })],
      ['plugin import boundary', () => commitExtensionBoundaries(basis)],
    ];
    const notes = [];
    for (const [check, guard] of guards) {
      const { findings } = await measureCheck(notes, check, guard);
      console.error(`commit gate: publication ${notes.at(-1)}`);
      if (findings.length) return { gate: { verdict: 'refused', check, findings, notes } };
    }
    return {};
  }
  const gate = await runFastCommitGate({ ...basis, observe, freshInputs });
  for (const note of gate.notes) console.error(`commit gate: ${note}`);
  return gate.verdict === 'pass' ? { inputs: gate.inputs, publicationGate: gate.publicationGate } : { gate };
}

function frozenCandidate(git, candidate) {
  const [base, tree] = git(['rev-parse', `${candidate}^`, `${candidate}^{tree}`]).trim().split('\n');
  return { base, tree };
}

function isHeadRestoration(repo, breaking, head, tree) {
  try { gitIn(repo)(['merge-base', '--is-ancestor', breaking, head]); }
  catch (error) { if (error.status === 1) return false; throw error; }
  return verifyHeadImportRepair({ repo, breaking, head, tree });
}

function priorityStillApplies({ repo, git, head, priority, tree }) {
  if (!priority.compile) return isHeadRestoration(repo, priority.breaking, head, tree);
  // The compiler proof names both exact snapshots. A metadata-only advance
  // preserves them. Ordinary publication can replay any other advance.
  return tree === priority.compile.repairedTree && (
    head === priority.head || git(['rev-parse', `${head}^{tree}`]).trim() === priority.compile.headTree);
}

async function identifyHeadRestoration({ repo, git, ref, packet, message, replayScratchRoot }) {
  const claimsImportRepair = message && /^Restores-HEAD:/imu.test(message);
  const dependencyInputs = git(['diff', '--name-only', '--no-renames', '-z', packet.base, packet.tree,
    '--', ...RELOAD_DEPENDENCY_INPUTS]).length > 0;
  if (!dependencyInputs && !claimsImportRepair) return;
  const head = git(['rev-parse', '--verify', ref]).trim();
  if (dependencyInputs) {
    try {
      const exact = await composePacketAgainstHead({ git, head, packet, replayScratchRoot });
      if (await clearsWorkingDependencyInputDrift({ repoDir: repo, head, tree: exact.tree })) {
        return { dependencyInputs: true };
      }
    } catch (error) {
      console.error(`commit gate: fleet preflight repair uses ordinary publication (${error.message})`);
    }
  }
  if (!claimsImportRepair) return;
  const trailers = git(['interpret-trailers', '--parse'], { input: message });
  const claims = trailers.split('\n').filter(line => /^Restores-HEAD:/iu.test(line));
  const requested = claims.length === 1 && /^Restores-HEAD:\s+([a-f0-9]{7,64})$/iu.exec(claims[0])?.[1];
  if (!requested) return;
  try {
    const breaking = git(['rev-parse', '--verify', `${requested}^{commit}`]).trim();
    try { git(['merge-base', '--is-ancestor', breaking, head]); }
    catch (error) { if (error.status === 1) return; throw error; }
    const exact = await composePacketAgainstHead({ git, head, packet, replayScratchRoot });
    if (verifyHeadImportRepair({ repo, breaking, head, tree: exact.tree })) return { breaking, head };
    const { verifyCommitTypeRestoration } = await import('./checkCommitTypeCoherence.mjs');
    const verified = await verifyCommitTypeRestoration({ repo, head, tree: exact.tree });
    const current = git(['rev-parse', '--verify', ref]).trim();
    const priority = { breaking, head, compile: { headTree: git(['rev-parse', `${head}^{tree}`]).trim(), repairedTree: exact.tree } };
    if (verified && priorityStillApplies({ repo, git, head: current, priority, tree: exact.tree })) {
      console.error(`commit gate: Restores-HEAD verified compile repair: ${verified.map(row => `${row.file}:${row.line} TS${row.code}`).join(', ')}`);
      return priority;
    }
    console.error('commit gate: Restores-HEAD claim did not match a current import or compile fault');
  } catch (error) {
    console.error(`commit gate: Restores-HEAD claim uses ordinary publication (${error.message})`);
  }
}

const PREPARED_PACKET = 'HAPPIER_COMMIT_GATE_PREPARED ';

const touchesGeneratedInputs = (path, inputs) => inputs.some(input => path === input || path.startsWith(`${input}/`));

function reusableFreshnessInputs({ repo, head, tree, previous }) {
  if (!previous?.inputs || commitChangedPaths({ repo, base: previous.tree, tree })
    .some(({ path }) => DEPENDENCY_INPUT.test(path) || touchesGeneratedInputs(path, previous.inputs))) return;
  // Generator selection depends on the paths in the packet as well as the
  // captured inputs. A replay can change the packet's effective path set.
  const selected = commitChangedPaths({ repo, base: previous.head, tree: previous.tree });
  const next = commitChangedPaths({ repo, base: head, tree });
  if (selected.length === next.length && selected.every(({ path }, index) => next[index].path === path)) return previous.inputs;
}

async function refreshPreparedPacket({ repo, git, head, packet, message, priority, replayScratchRoot, previous: prepared, timing,
  fastOnly = false, allowFreshness = false, generatedOutputs = [] }) {
  // Only a passing preparation from this gate version can be reused.
  if (priority?.compile && !priorityStillApplies({ repo, git, head, priority, tree: prepared.tree })) return { head, priorityExpired: true };
  if (!prepared.inputs) return;
  try { git(['merge-base', '--is-ancestor', prepared.head, head]); }
  catch (error) { if (error.status === 1) return; throw error; }
  const intervening = commitChangedPaths({ repo, base: prepared.head, tree: head });
  const paths = commitChangedPaths({ repo, base: prepared.head, tree: prepared.tree });
  const selected = new Set(paths.map(({ path }) => path));
  if (fastOnly && packet.base !== prepared.head) {
    // A frozen path that was already present can reappear when replayed after
    // a later removal. Its import verdict was not part of this preparation.
    for (const { path } of commitChangedPaths({ repo, base: packet.base, tree: packet.tree })) selected.add(path);
  }
  const sourcePacket = paths.some(({ path }) => COMMIT_SOURCE_PATH.test(path) || RESOLUTION_INPUT.test(path));
  const resolutionPacket = paths.some(({ path }) => RESOLUTION_INPUT.test(path));
  const dependencyPacket = paths.some(({ path }) => DEPENDENCY_INPUT.test(path));
  const refreshFreshness = intervening.some(({ path }) => touchesGeneratedInputs(path, prepared.inputs));
  if (refreshFreshness && (!allowFreshness || generatedOutputs.length)) return;
  if (intervening.some(({ path }) => selected.has(path)
    || (sourcePacket || dependencyPacket || prepared.inputs.length) && DEPENDENCY_INPUT.test(path)
    || sourcePacket && RESOLUTION_INPUT.test(path)
    || resolutionPacket && COMMIT_SOURCE_PATH.test(path))) return;
  if (fastOnly && (!prepared.importClosure || !reuseCommitImportClosure({ repo, head, intervening, previous: prepared.importClosure }))) return;

  const applyAt = performance.now();
  const exact = prepared.generated
    ? await composeReplayedPacket({ git, head, packet, scratchRoot: replayScratchRoot, excluded: generatedOutputs,
      generated: prepared.generated })
    : await composePacketAgainstHead({ git, head, packet, replayScratchRoot });
  timing.applyMs += performance.now() - applyAt;
  const checkAt = performance.now();
  try {
    if (fastOnly) {
      const result = await checkPreparedPacket({ repo, git, head, packet, exact, message, priority, reuse: prepared, refreshFreshness });
      if (result.gate || result.priorityExpired) return { head, ...result };
      console.error(refreshFreshness ? 'commit gate: reused import checks after refreshing generated outputs'
        : 'commit gate: reused preparation after disjoint ref advance');
      return { head, tree: exact.tree, inputs: result.inputs, importClosure: prepared.importClosure, generated: prepared.generated, message: prepared.message, reused: true };
    }
    const readView = createRevisionViewReader(repo, { trackedOnly: true });
    if (commitImportsOverlap({ paths, intervening, preparedTree: prepared.tree, replayedTree: exact.tree, readView })) return;
    const result = await checkPreparedPacket({ repo, git, head, packet, exact, message, priority, readView });
    if (result.gate || result.priorityExpired) return { head, ...result };
    console.error('commit gate: reused preparation after disjoint ref advance');
    return { head, tree: exact.tree, reused: true };
  } finally { timing.recheckMs += performance.now() - checkAt; }
}

async function preparePacket({ repo, ref, packet, message, priority, replayScratchRoot, submitted, previous, offQueue, generatedOutputs = [] }) {
  const started = Date.now();
  const git = gitIn(repo);
  const head = git(['rev-parse', '--verify', ref]).trim();
  const timing = { admissionWaitMs: Math.max(0, started - submitted), applyMs: 0, recheckMs: 0 };
  try {
    assertCommitGateDisk(process.env, repo, replayScratchRoot, process.env.P03_GATE_CACHE);
    if (previous) {
      const refreshed = await refreshPreparedPacket({ repo, git, head, packet, message, priority, replayScratchRoot, previous, timing,
        fastOnly: offQueue, allowFreshness: offQueue, generatedOutputs });
      if (refreshed) return { ...refreshed, timing };
    }
    const applyAt = performance.now();
    const generationInputs = new Set();
    const exact = generatedOutputs.length
      ? await composeReplayedPacket({ git, head, packet, scratchRoot: replayScratchRoot, excluded: generatedOutputs,
        render: tree => regenerateCommitOutputs({ repo, tree, outputs: generatedOutputs, env: process.env,
          recordInputs: captured => captured.forEach(path => generationInputs.add(path)) }) })
      : await composePacketAgainstHead({ git, head, packet, replayScratchRoot });
    timing.applyMs += performance.now() - applyAt;
    const checkAt = performance.now();
    try {
      const observe = offQueue ? { files: new Set(), missingDirectories: new Set(), workingSources: new Map(), reverseTerms: new Set() } : undefined;
      const freshInputs = offQueue && !exact.generated ? reusableFreshnessInputs({ repo, head, tree: exact.tree, previous }) : undefined;
      const result = await checkPreparedPacket({ repo, git, head, packet, exact, message, priority, observe, freshInputs });
      const importClosure = observe && Object.fromEntries(Object.entries(observe).map(([name, value]) =>
        [name, typeof value === 'boolean' ? value : [...value]]));
      const regeneratedMessage = exact.generated && generatedReplayMessage(git, message, packet.tree, exact.tree, generatedOutputs);
      if (result.inputs && exact.generated) result.inputs = [...new Set([...generationInputs, ...result.inputs])];
      return { head, tree: exact.tree, timing, importClosure, generated: exact.generated, message: regeneratedMessage, ...result };
    } finally { timing.recheckMs += performance.now() - checkAt; }
  } catch (error) {
    return { head, timing, unavailable: error.message };
  }
}

async function prepareAdmittedPacket(request) {
  const { repo } = request;
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  if (process.platform === 'win32' || !existsSync(launcher)) {
    if (request.offQueue) throw new CommitGateUnavailable('preparation admission', 'Off-queue preparation requires the controller admission launcher.');
    return await preparePacket(request);
  }
  return await new Promise((resolve, reject) => {
    const child = spawnForegroundCommand(launcher, [
      '--heavyweight-admission', '--class=gate-entry-loads',
      `--machine=${process.env.HAPPIER_DEV_TARGET_EXECUTION === '1' ? 'worker' : 'local'}`,
      '--identity-arg=node', '--identity-arg=scripts/workspaces/commitGate.mjs', '--exec-admitted',
      '--', process.execPath, fileURLToPath(import.meta.url), '--prepare-packet',
    ], { cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_WRITER_PRIORITY: request.writerPriority ? '1' : '' },
      stdio: ['pipe', 'pipe', 'inherit'], ownedProcessGroup: true });
    let stdout = '';
    let failure;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.on('error', error => { failure = error; });
    child.stdin.on('error', error => { failure ??= error; });
    child.on('close', (nativeCode, nativeSignal) => {
      const { status, signal } = getForegroundCommandResult(child, nativeCode, nativeSignal);
      try {
        if (status !== 0 || failure) throw failure ?? new Error(`admitted process exited (${signal ?? status})`);
        const result = stdout.split('\n').find(line => line.startsWith(PREPARED_PACKET));
        if (!result) throw new Error('admitted process returned no exact-tree result');
        resolve(JSON.parse(result.slice(PREPARED_PACKET.length)));
      } catch (error) {
        reject(new CommitGateUnavailable('preparation admission', error));
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

function reportHold(repo, { refUpdateMs, publicationApplyMs, publicationChecksMs, ...preparation }, holdMs, published, queue) {
  const rounded = Object.fromEntries(Object.entries(preparation).map(([key, value]) => [key, Math.round(value)]));
  const record = { timestamp: new Date().toISOString(), pid: process.pid, grouped: 0, published, preparation: rounded, queue,
    hold: { elapsedMs: Math.round(holdMs), applyMs: Math.round(publicationApplyMs), recheckMs: Math.round(publicationChecksMs),
      regenerationMs: 0, refUpdateMs: Math.round(refUpdateMs) } };
  console.error(`commit gate: lock held ${record.hold.elapsedMs} ms ${JSON.stringify(record)}`);
  try {
    const dir = dirname(defaultCommitTreeLedger(repo));
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'holds.jsonl'), `${JSON.stringify(record)}\n`);
  } catch (error) {
    console.error(`commit gate: could not record hold timing (${error.message})`);
  }
}

function recordQueueHead(repo, record) {
  try {
    const dir = dirname(defaultCommitTreeLedger(repo));
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'queue-head.jsonl'), `${JSON.stringify(record)}\n`);
  } catch (error) {
    console.error(`commit gate: could not record queue head (${error.message})`);
  }
  if (record.event !== 'alert' || !existsSync(join(repo, BOARD_PATH))) return;
  const writer = record.lane ?? `${record.attemptedBy} pid ${record.pid}`;
  const utc = execFileSync('date', ['-u', '+%Y-%m-%d %H:%M'], { encoding: 'utf8' }).trim();
  const scratch = mkdtempSync(join(tmpdir(), 'happier-queue-alert-'));
  const entry = join(scratch, 'entry.md');
  try {
    writeFileSync(entry,
      `### ${utc} UTC — COMMIT-GATE → P03 ORCH, Systemic — CLAIM — Writer at queue head for five minutes\n\n`
      + `${writer} (ticket ${record.ticket}, pid ${record.pid}) has held queue head for ${record.ref} since ${record.headAt}.\n`);
    const poster = spawn(process.execPath, ['scripts/board/postBoardEntry.mjs', entry],
      { cwd: repo, stdio: ['ignore', 'ignore', 'inherit'] });
    poster.once('error', error => console.error(`commit gate: board alert unavailable (${error.message})`));
    poster.once('close', (status, signal) => {
      rmSync(scratch, { recursive: true, force: true });
      if (status !== 0) console.error(`commit gate: board alert exited (${signal ?? status})`);
    });
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw error;
  }
}

function generatedReplayMessage(git, message, frozenTree, replayedTree, outputs) {
  const differs = git(['--literal-pathspecs', 'diff', '--name-only', '--no-renames', '-z', frozenTree, replayedTree, '--', ...outputs])
    .split('\0').filter(Boolean);
  if (!differs.length || !message) return message;
  const text = message.trimEnd();
  const trailerStart = text.lastIndexOf('\n\n');
  const ending = text.slice(trailerStart + 2);
  const hasTrailers = trailerStart >= 0 && /^(?:[A-Za-z][A-Za-z-]*: [^\n]+(?:\n[ \t][^\n]*)*)(?:\n[A-Za-z][A-Za-z-]*: [^\n]+(?:\n[ \t][^\n]*)*)*$/u.test(ending);
  const body = hasTrailers ? text.slice(0, trailerStart) : text;
  return `${body}\n\nGenerated outputs regenerated:\n${differs.map(path => `- ${path}`).join('\n')}${hasTrailers ? `\n\n${ending}` : ''}\n`;
}

/** Prepare concurrently, then serialize replay decisions and publication. */
export async function finalizeGatedCommit({ repo, ref = 'HEAD', label, packet, createCommit, replayScratchRoot, message,
  candidate, dry = false }) {
  const git = gitIn(repo);
  const lane = commitMessageLane(git, message ?? '');
  if (git(['rev-parse', '--symbolic-full-name', ref]).trim() === 'refs/heads/v0.3') {
    if (!lane || (candidate && commitLane(git, candidate) !== lane)) {
      return { gate: { verdict: 'refused', check: 'commit lane', notes: [],
        findings: ['Add one Lane: <board name> trailer to the commit message and freeze the candidate with that message.'] } };
    }
  }
  const arrival = Number(process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT) || Date.now();
  assertCommitGateDisk(process.env, repo, replayScratchRoot, process.env.P03_GATE_CACHE);
  const gateClass = 'gate-entry-loads';
  const gateMemory = COMMAND_MEMORY_MEASUREMENTS[gateClass];
  const preparationKiB = Math.ceil(gateMemory.maxKiB / gateMemory.roundingKiB) * gateMemory.roundingKiB;
  // Keep one preparation's measured capacity available for a promoted repair,
  // while the oldest ordinary writer can still reach the broker under pressure.
  const maxSpeculativePreparations = process.platform === 'linux' && process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1'
    && existsSync(join(repo, 'apps/stack/bin/hstack-exec'))
    ? Math.max(1, Math.min(Math.floor(availableParallelism() / HEAVYWEIGHT_COMMAND_RESOURCES[gateClass].cpuCores),
      Math.floor(readLinuxAdmissionMemory().availableMemoryKiB / preparationKiB) - 1))
    : undefined;
  const generatedOutputs = commitChangedPaths({ repo, ...packet }).map(({ path }) => path).filter(isCommitRegenerableOutput);
  const priority = !generatedOutputs.length && candidate && !dry && await identifyHeadRestoration({ repo, git, ref, packet, message, replayScratchRoot });
  const land = async priority => {
    const timing = { admissionWaitMs: 0, applyMs: 0, recheckMs: 0, refUpdateMs: 0, attempts: 0, reused: 0,
      publicationApplyMs: 0, publicationChecksMs: 0 };
    let published = 0;
    const request = { repo, ref, packet, message, priority, replayScratchRoot, generatedOutputs };
    const recordResult = prepared => {
      if (prepared?.reused) timing.reused++;
      if (prepared?.tree && !prepared.unavailable && !prepared.gate && !prepared.priorityExpired) {
        prepared.commit = createCommit({ base: prepared.head, tree: prepared.tree, message: prepared.message });
      }
      return prepared;
    };
    const plan = async ({ writerPriority, previous, offQueue } = {}) => {
      const prepared = await prepareAdmittedPacket({ ...request, writerPriority, previous, offQueue, submitted: Date.now() });
      timing.attempts++;
      for (const [phase, elapsed] of Object.entries(prepared.timing)) timing[phase] += elapsed;
      return recordResult(prepared);
    };
    const refresh = async (previous, head, { lockHeld = true, fastOnly = false } = {}) => {
      if (!lockHeld) return await plan({ previous, offQueue: true });
      const phase = { applyMs: 0, recheckMs: 0 };
      try {
        return recordResult(await refreshPreparedPacket({ ...request, git, head, previous, timing: phase, fastOnly }));
      } finally {
        timing.publicationApplyMs += phase.applyMs;
        timing.publicationChecksMs += phase.recheckMs;
      }
    };
    const publish = async (moveRef, prepared) => {
      if (prepared.unavailable) {
        throw Object.assign(new Error(prepared.unavailable), { unavailable: true, exitCode: COMMIT_GATE_EXIT.unavailable });
      }
      if (prepared.priorityExpired || prepared.gate) return prepared;
      const { head, tree, commit } = prepared;
      if (!dry) {
        if (priority?.dependencyInputs && !await clearsWorkingDependencyInputDrift({ repoDir: repo, head, tree })) {
          return { priorityExpired: true };
        }
        const started = performance.now();
        try { moveRef({ commit, head, reason: `${label}: pid ${process.pid} (1 packet)` }); }
        catch (error) { throw new CommitGateUnavailable('ref update', error); }
        finally { timing.refUpdateMs += performance.now() - started; }
        published = 1;
      }
      return { commit, head, tree };
    };
    return await withCommitLock({ repo, ref, label, arrival, plan, refresh, maxSpeculativePreparations,
      prepareBeforeQueue: generatedOutputs.length > 0 || process.env.P03_CP_PREPARE_OFF_QUEUE === 'true',
      stopAfterOffQueueRetry: generatedOutputs.length > 0,
      lane, onQueueHead: event => recordQueueHead(repo, event),
      restoresHead: priority?.breaking ?? priority?.dependencyInputs,
      onPublishedHold: (elapsed, queue) => {
        timing.ticketElapsedMs = Date.now() - arrival;
        reportHold(repo, timing, elapsed, published, queue);
      } }, publish);
  };
  const result = await land(priority);
  if (!result.priorityExpired) return result;
  console.error('commit gate: HEAD repair priority expired; resuming ordinary publication');
  return await land();
}

async function finalizeFrozenPacket({ repo, candidate, message, patch, ref, dry }) {
  const git = gitIn(repo);
  const packet = frozenCandidate(git, candidate);
  return await finalizeGatedCommit({
    repo, ref, label: 'commit-partial', packet, candidate, dry,
    replayScratchRoot: dirname(resolve(patch)), message: readFileSync(message, 'utf8'),
    createCommit: exact => exact.base === packet.base && exact.tree === packet.tree ? candidate
      : git(['commit-tree', exact.tree, '-p', exact.base, '-F', '-'], { input: exact.message ?? readFileSync(message) }).trim(),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const format = result => {
    if (result.verdict === 'refused') {
      console.error(formatCommitGateRefusal(result));
      return COMMIT_GATE_EXIT.refused;
    }
    if (result.verdict === 'incomplete') {
      console.error(formatCommitGateIncomplete(result));
      return COMMIT_GATE_EXIT.incomplete;
    }
    return 0;
  };
  try {
    const repo = gitIn(process.cwd())(['rev-parse', '--show-toplevel']).trim();
    if (args.includes('--prepare-packet')) {
      const request = JSON.parse(readFileSync(0, 'utf8'));
      const prepared = await preparePacket({ ...request, repo });
      console.log(PREPARED_PACKET + JSON.stringify(prepared));
    } else if (option('candidate')) {
      const patch = option('packet');
      const message = option('message');
      const ref = option('ref');
      if (!patch || !message || !ref) throw new Error('a frozen candidate needs a packet, message, and ref');
      const dry = args.includes('--dry');
      const result = await finalizeFrozenPacket({ repo, candidate: option('candidate'), message, patch, ref, dry });
      if (result.gate) process.exitCode = format(result.gate);
      else console.log(`${dry ? 'DRY candidate' : 'COMMITTED'} ${result.commit} parent ${result.head}`);
    } else {
      const base = option('base');
      const tree = option('tree');
      if (!base || !tree) throw new Error('usage: commitGate.mjs --base=<rev> --tree=<tree-ish>');
      const postCommit = args.includes('--post-commit');
      const result = await runCommitGate({ repo, base, tree, phase: postCommit ? 'post-commit' : 'commit' });
      if (postCommit && result.verdict === 'refused') {
        const path = result.findings[0]?.match(/(?:^|\s)((?:apps|packages|scripts)\/[^\s:]+)/u)?.[1] ?? '';
        console.log(`HAPPIER_POST_COMMIT_FAILURE\t${result.check}\t${path}`);
      }
      for (const note of result.notes) console.log(`commit gate: ${note}`);
      process.exitCode = format(result);
    }
  } catch (error) {
    console.error(error.unavailable ? error.message : `commit gate unavailable: ${String(error?.message ?? error).slice(0, 600)}`);
    process.exitCode = COMMIT_GATE_EXIT.unavailable;
  }
}
