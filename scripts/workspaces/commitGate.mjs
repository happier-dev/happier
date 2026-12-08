#!/usr/bin/env node
// The exact-tree safety checks and ref lock shared by every commit writer.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { clearsWorkingDependencyInputDrift, RELOAD_DEPENDENCY_INPUTS } from '../../apps/stack/scripts/runtime/launch/reloadDependencyInputs.mjs';
import { BOARD_PATH, commitLane, commitMessageLane } from '../board/postBoardEntry.mjs';
import { commitSourceSyntax } from './commitSourceSyntax.mjs';
import { commitPluginManifests } from './commitPluginManifests.mjs';
import { commitLockfile, DEPENDENCY_INPUT } from './commitLockfile.mjs';
import { COMMIT_SOURCE_PATH, commitChangedPaths, commitImportsOverlap, commitLocalImportClosure, commitProducerClosure, createRevisionViewReader, gitIn, observeCommitImportClosure, restoresHeadImports as verifyHeadImportRepair, reuseCommitImportClosure, reuseCommitWorkingSources } from './commitProducerClosure.mjs';
import { commitPrismaRuntimeImports } from './commitPrismaRuntimeImports.mjs';
import { commitExtensionBoundaries } from './commitExtensionBoundaries.mjs';
import { commitImportCycles, RESOLUTION_INPUT } from './commitImportCycles.mjs';
import { affectsBundledPluginCompile, checkCommitBundledPluginManifestFreshness, checkCommitGeneratedOutputFreshness, commitTreeEntryLoads, defaultCommitTreeLedger, isCommitRegenerableOutput, isLightCommitPreparation, prepareCommitGeneratedOutputFreshness, readBundledManifestDrift, regenerateCommitOutputs, routesExactCommitWorkToNl3, sameBundledManifestDrift, touchesBundledPluginCompilerInputs } from './commitTreeEntryLoads.mjs';
import { COMMIT_GATE_REEXEC, withCommitLock } from './commitWriterLock.mjs';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
import { WORKER_PREPARATION_STALLED } from './workerRowsProgress.mjs';
import { getForegroundCommandResult, spawnForegroundCommand } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { readLinuxAdmissionMemory } from '../../apps/stack/scripts/utils/proc/admission_memory.mjs';
import { COMMAND_MEMORY_MEASUREMENTS, HEAVYWEIGHT_COMMAND_RESOURCES } from '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { allocateRegisteredScratch } from '../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { removeHappierTempDirAsync } from '../../packages/cli-common/tempDirOwnership.mjs';
import { assertCommitGateDisk, COMMIT_GATE_DISK_LOW, commitGateScratchRoot } from './commitGateScratch.mjs';
import { createWriterHeartbeat, resumeFrozenWriter, scanFrozenWriters, superviseFrozenWriter,
  writeFrozenPublication } from './commitWriterRecovery.mjs';
export { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';


export { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';

const BUNDLED_PLUGIN_COMPILE = 'bundled plugin source compile';
const TREE_ENTRY_LOADS = 'tree entry loads';

class CommitGateUnavailable extends Error {
  constructor(check, cause) {
    super(`commit gate unavailable: ${check} could not judge: ${String(cause?.message ?? cause).slice(0, 600)}`);
    this.check = check;
    this.unavailable = true;
    this.exitCode = COMMIT_GATE_EXIT.unavailable;
    if (check === TREE_ENTRY_LOADS) this.preparationUnavailable = TREE_ENTRY_LOADS;
    if (cause?.code === COMMIT_GATE_DISK_LOW) this.code = cause.code;
    if (check === BUNDLED_PLUGIN_COMPILE && cause?.exitCode === COMMIT_GATE_EXIT.unavailable) {
      this.compilerUnavailable = true;
    }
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
  observe, freshness, reportDisjointInputs, compileRepair }) {
  const scratch = cacheDir ? undefined : allocateRegisteredScratch('commit-scratch', commitGateScratchRoot(), 'happier-commit-gate-');
  try {
    return await judgeFastCommit({ repo, base, tree, cacheDir: resolve(cacheDir ?? scratch), phase, env, observe, freshness, reportDisjointInputs, compileRepair });
  } finally {
    if (scratch) await removeHappierTempDirAsync(scratch);
  }
}

async function judgeFastCommit({ repo, base, tree, cacheDir, phase, env, observe, freshness, reportDisjointInputs, compileRepair }) {
  const notes = [];
  let checkedFreshness = freshness ?? { inputs: [] };
  let publicationGate;
  let importClosure;
  const judge = (check, run) => measureCheck(notes, check, run);
  const refused = (check, findings) => ({ verdict: 'refused', check, findings, notes });
  const importReads = observe ?? (reportDisjointInputs ? importObservation() : undefined);
  const readView = createRevisionViewReader(repo, { trackedOnly: phase === 'commit', observe: importReads });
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
  const imports = await judge('local import closure', () => commitLocalImportClosure({ repo, base, tree, readView, observe: importReads }));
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
    let reportFreshnessInputs;
    if (reportDisjointInputs && !paths.some(({ path }) => DEPENDENCY_INPUT.test(path) || RESOLUTION_INPUT.test(path))) {
      // Capture the import proof before the potentially long generated-output checks.
      if (paths.some(({ path, status }) => status !== 'D' && COMMIT_SOURCE_PATH.test(path))) {
        await judge('publication overlap inputs', () => observeCommitImportClosure({ paths, view: readView(tree) }));
      }
      if (!importReads.unstable) {
        reportFreshnessInputs = generatedInputs =>
          reportDisjointInputs({ head: base, tree, paths, imports: serializeImportObservation(importReads), generatedInputs });
      }
    }
    if (!compileRepair && touchesBundledPluginCompilerInputs(paths)) {
      const check = BUNDLED_PLUGIN_COMPILE;
      const findings = await judge(check, async () => {
        const { bundledPluginCompileFindings } = await import('./checkCommitTypeCoherence.mjs');
        return await bundledPluginCompileFindings({ repo, base, tree });
      });
      if (findings.length) return refused(check, findings);
    }
    if (freshness === undefined) {
      checkedFreshness = await judgeGeneratedFreshness({ repo, base, tree, paths, env, notes, reportFreshnessInputs, compileRepair });
      if (checkedFreshness.gate) return checkedFreshness.gate;
    } else {
      reportFreshnessInputs?.(checkedFreshness.inputs);
    }
    if (compileRepair) {
      // The compile proof is exact-tree evidence, not an exemption from
      // source, manifest, closure or runtime checks.
      const closure = await judge('producer closure', () => commitProducerClosure({ repo, base, tree, readView, paths, observe }));
      if (closure.findings.length) return refused('producer closure', closure.findings);
      const boundary = await judge('plugin import boundary', () => commitExtensionBoundaries({ repo, base, tree }));
      if (boundary.findings.length) return refused('plugin import boundary', boundary.findings);
      const loads = await judge(TREE_ENTRY_LOADS, () => commitTreeEntryLoads({ repo, base, tree, env, phase: 'commit' }));
      if (loads.findings.length) return refused(TREE_ENTRY_LOADS, loads.findings);
    }
    if (observe && !compileRepair) {
      // The former disjoint-publication path also checked this broader closure.
      // Establish that verdict in the same initial read view before reusing it.
      const closure = await judge('producer closure', () => commitProducerClosure({ repo, base, tree, readView, paths, observe }));
      if (closure.findings.length) publicationGate = refused('producer closure', closure.findings);
      await judge('import reuse inputs', () => observeCommitImportClosure({ paths, view: readView(tree) }));
    }
    if (observe || reportFreshnessInputs) importClosure = serializeImportObservation(importReads);
  }

  return { verdict: 'pass', check: null, findings: [], notes, ...checkedFreshness, publicationGate, importClosure,
    producerClosureChecked: Boolean(observe) };
}

async function judgeGeneratedFreshness({ repo, base, tree, paths, env, notes, reportFreshnessInputs, compileRepair }) {
  const inputs = new Set();
  const freshness = { repo, tree, paths: paths.map(({ path }) => path), env,
    recordInputs: captured => captured.forEach(path => inputs.add(path)) };
  const judge = (check, run) => measureCheck(notes, check, run);
  const refused = (check, findings) => ({ gate: { verdict: 'refused', check, findings, notes } });
  const inheritedManifestDrift = [];
  const protocolParity = compileRepair ? async ({ digest, paths: outputs }) => {
    if (outputs.some(path => freshness.paths.includes(path))) return false;
    let inherited = false;
    await checkCommitGeneratedOutputFreshness({ ...freshness, tree: base, protocolOnly: true,
      protocolParity: previous => { inherited = previous.digest === digest; return inherited; } });
    if (inherited) notes.push('pre-existing Protocol exports drift: ' + outputs.join(', '));
    return inherited;
  } : undefined;
  const generatedFreshness = { ...freshness, protocolParity };
  const generatedCheck = reportFreshnessInputs && await prepareCommitGeneratedOutputFreshness(generatedFreshness);
  const manifests = await judge('bundled plugin manifest freshness',
    () => checkCommitBundledPluginManifestFreshness({ ...freshness, base, measure: judge,
      reportCandidateInputs: reportFreshnessInputs && (() => reportFreshnessInputs([...inputs])),
      reportParentCacheHit: () => notes.push('bundled manifest exact-parent verdict: cache hit'),
      reportPreexisting: drift => {
        inheritedManifestDrift.push(drift);
        notes.push(`pre-existing bundled plugin manifest drift: ${drift.path}`);
      },
    }));
  if (manifests.length) return refused('bundled plugin manifest freshness', manifests);
  const generated = await judge('generated output freshness', generatedCheck ?? (() => checkCommitGeneratedOutputFreshness(generatedFreshness)));
  if (generated.length) return refused('generated output freshness', [
    ...generated, 'Run the owning generator and include the updated files in the candidate.',
  ]);
  return { inputs: [...inputs], inheritedManifestDrift };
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
async function composeReplayedPacket({ git, packet, head, scratchRoot = commitGateScratchRoot(), excluded = [], generated, render, exactTreeBasis = false }) {
  const parentTree = git(['rev-parse', `${head}^{tree}`]).trim();
  const scratch = allocateRegisteredScratch('commit-scratch', scratchRoot, 'replay-index-');
  const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index'), GIT_LITERAL_PATHSPECS: '1' };
  const gitIndex = (args, options) => git(args, { ...options, env: options?.env ?? env });
  const writeTree = () => gitIndex(['write-tree']).trim();
  try {
    if (!exactTreeBasis) git(['merge-base', '--is-ancestor', packet.base, head]);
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

function composePacketAgainstHead({ git, head, packet, replayScratchRoot, exactTreeBasis }) {
  return head === packet.base ? packet : composeReplayedPacket({ git, packet, head, scratchRoot: replayScratchRoot, exactTreeBasis });
}

async function checkPreparedPacket({ repo, git, head, packet, exact, message, priority, readView, observe, freshness, reuse, refreshFreshness,
  reportDisjointInputs, reuseLocalImports }) {
  if (priority?.dependencyInputs && !await clearsWorkingDependencyInputDrift({ repoDir: repo, head, tree: exact.tree })) {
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
    if (!refreshFreshness) return { inputs: reuse.inputs, inheritedManifestDrift: reuse.inheritedManifestDrift };
    const freshnessNotes = [];
    const result = await judgeGeneratedFreshness({ ...basis, paths: commitChangedPaths(basis), env: process.env,
      notes: freshnessNotes });
    for (const note of freshnessNotes) console.error(`commit gate: ${note}`);
    return result;
  }
  if (readView) {
    const guards = [
      ...(!reuseLocalImports ? [['local import closure', () => commitLocalImportClosure({ ...basis, readView, observe })]] : []),
      ['producer closure', () => commitProducerClosure({ ...basis, readView, observe })],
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
  const proof = priority?.proof;
  const compileRepair = Boolean(proof?.compile && proofMatches(git, { head, tree: exact.tree }, proof));
  if (compileRepair && proof.diagnostics?.length) {
    return { gate: { verdict: 'refused', check: 'generator repair compile diagnostics', findings: proof.diagnostics, notes: [] } };
  }
  const gate = await runFastCommitGate({ ...basis, observe, freshness, reportDisjointInputs, compileRepair });
  for (const note of gate.notes) console.error(`commit gate: ${note}`);
  return gate.verdict === 'pass'
    ? { inputs: gate.inputs, publicationGate: gate.publicationGate, inheritedManifestDrift: gate.inheritedManifestDrift,
      importClosure: gate.importClosure, producerClosureChecked: gate.producerClosureChecked, compileRepair }
    : { gate };
}

function frozenCandidate(git, candidate) {
  const [tree, parentLine] = git(['show', '-s', '--no-notes', '--no-show-signature', '--format=%T%n%P', candidate]).trim().split('\n');
  if (!parentLine) throw new Error('a frozen candidate needs a first parent');
  const parents = parentLine.split(' ');
  return { base: parents[0], tree, parents };
}

function movedMergePreparation(packet, head, timing = {}) {
  if (packet?.parents?.length > 1 && head !== packet.base) {
    return { head, timing, gate: { verdict: 'refused', check: 'merge_base_moved', notes: [],
      findings: [`The frozen merge has first parent ${packet.base}; HEAD is ${head}.`] } };
  }
}

function proofMatches(git, { head, tree }, proof) {
  return proof && proof.tree === tree && (proof.head === head
    || proof.headTree === git(['rev-parse', `${head}^{tree}`]).trim());
}

const GENERATOR_FRESHNESS_CLAIM = 'generator-freshness';

async function verifyGeneratorRestoration({ repo, head, tree, message }) {
  const paths = commitChangedPaths({ repo, base: head, tree }).map(({ path }) => path);
  const read = async revision => {
    const verdicts = new Map();
    await checkCommitGeneratedOutputFreshness({ repo, tree: revision, paths, env: process.env,
      recordGeneratorVerdict: ({ check, paths }) => verdicts.set(check, paths) });
    return verdicts;
  };
  const current = await read(head);
  const named = [...current].filter(([check, paths]) => paths.length && message.includes(check));
  if (!named.length) return;
  const candidate = await read(tree);
  if ([...candidate].some(([check, paths]) => paths.some(path => !current.get(check)?.includes(path)))) return;
  const cleared = named.filter(([check]) => candidate.get(check)?.length === 0);
  if (!cleared.length) return;
  const { generatorRepairCompileFindings } = await import('./checkCommitTypeCoherence.mjs');
  const diagnostics = await generatorRepairCompileFindings({ repo, head, tree });
  return { name: cleared.map(([check]) => check).join(', '), paths: cleared.flatMap(([, paths]) => paths), diagnostics };
}

async function verifyFreshnessRestoration({ repo, breaking, parent = gitIn(repo)(['rev-list', '--parents', '-1', breaking]).trim().split(' ')[1], head, tree }) {
  if (!parent) return;
  const paths = commitChangedPaths({ repo, base: head, tree }).map(({ path }) => path);
  const previous = { repo, paths, env: process.env };
  const judges = [
    { name: 'bundled plugin manifest freshness', run: readBundledManifestDrift,
      same: sameBundledManifestDrift, label: finding => finding.path },
    { name: 'generated output freshness', run: checkCommitGeneratedOutputFreshness,
      same: (left, right) => left === right, label: finding => finding },
  ];
  let hasNewFinding = false;
  const removed = [];
  for (const { name, run, same, label } of judges) {
    const current = await run({ ...previous, tree: head });
    const repaired = await run({ ...previous, tree });
    if (repaired.some(finding => !current.some(other => same(finding, other)))) hasNewFinding = true;
    const cleared = current.filter(finding => label(finding) && !repaired.some(other => same(finding, other)));
    if (cleared.length) removed.push({ name, run, same, label, cleared });
  }
  if (hasNewFinding) return;
  for (const { name, run, same, label, cleared } of removed) {
    const introduced = await run({ ...previous, tree: breaking });
    const earlier = await run({ ...previous, tree: parent });
    const attributed = cleared.filter(finding => introduced.some(other => same(finding, other))
      && !earlier.some(other => same(finding, other)));
    if (attributed.length) return { name, paths: attributed.map(label) };
  }
}

// Workers can refuse before admission, including on disk pressure. Poll slowly
// outside the publication lock when neither worker supplies an exact verdict.
const CAPACITY_RETRY_MS = 15_000;

function localDiskShortage({ repo, replayScratchRoot }) {
  try {
    assertCommitGateDisk(process.env, repo, replayScratchRoot, process.env.P03_GATE_CACHE);
  } catch (error) {
    if (error.code !== COMMIT_GATE_DISK_LOW) throw error;
    return error.message;
  }
}

async function waitForLocalDisk(request, shortage, beforeAdmission) {
  // A broker can observe pressure on an additional write filesystem. Allow
  // time for it to recover before retrying admission even if our paths are ready.
  console.error(`commit gate: waiting for disk capacity (${shortage}); keeping writer ticket`);
  for (;;) {
    await delay(CAPACITY_RETRY_MS);
    beforeAdmission?.();
    const current = localDiskShortage(request);
    if (!current) return;
    if (current !== shortage) {
      console.error(`commit gate: waiting for disk capacity (${current}); keeping writer ticket`);
      shortage = current;
    }
  }
}

async function proveExactHeadRestoration({ repo, git, ref, breaking, head, tree, replayScratchRoot, generatedOutputs, writerPriority, message }) {
  const proof = { head, tree, headTree: git(['rev-parse', `${head}^{tree}`]).trim(), matched: false };
  const generator = breaking === GENERATOR_FRESHNESS_CLAIM;
  if (!generator) {
    try { git(['merge-base', '--is-ancestor', breaking, head]); }
    catch (error) {
      if (error.status === 1) return proof;
      throw error;
    }
    if (!generatedOutputs.length && verifyHeadImportRepair({ repo, breaking, head, tree })) {
      return { ...proof, matched: true };
    }
  }
  const freshness = await prepareAdmittedPacket({ repo, ref, replayScratchRoot, writerPriority,
    freshnessRepair: { breaking, head, tree, ...(generator && { message }) } });
  if (freshness.diskLow || freshness.preparationUnavailable) return freshness;
  if (freshness.freshnessProof) {
    const { name, paths, diagnostics } = freshness.freshnessProof;
    if (diagnostics?.length) {
      console.error(`commit gate: Restores-HEAD ${name} is fresh but adds compile diagnostics`);
    } else {
      console.error(`commit gate: Restores-HEAD verified ${name} repair: ${paths.join(', ')}`);
    }
    return { ...proof, matched: true, ...(generator && { compile: true, diagnostics }) };
  }
  if (!generator && !generatedOutputs.length) {
    const compiled = await prepareAdmittedPacket({ repo, ref, replayScratchRoot, writerPriority,
      compileRestoration: { head, tree } });
    if (compiled.diskLow || compiled.unavailable) return compiled;
    if (compiled.resolved?.length) {
      console.error(`commit gate: Restores-HEAD verified compile repair: ${compiled.resolved.map(row => `${row.file}:${row.line} TS${row.code}`).join(', ')}`);
      return { ...proof, matched: true, compile: true };
    }
  }
  return freshness.unavailable ? { unavailable: freshness.unavailable } : proof;
}

async function identifyHeadRestoration({ repo, git, ref, packet, message, replayScratchRoot, proveRestoration, holdCapacityTicket }) {
  const claimsRestoration = message && /^Restores-HEAD:/imu.test(message);
  const dependencyInputs = git(['diff', '--name-only', '--no-renames', '-z', packet.base, packet.tree,
    '--', ...RELOAD_DEPENDENCY_INPUTS]).length > 0;
  if (!dependencyInputs && !claimsRestoration) return;
  const shortage = localDiskShortage({ repo, replayScratchRoot });
  if (shortage) await holdCapacityTicket(shortage);
  if (dependencyInputs) {
    const head = git(['rev-parse', '--verify', ref]).trim();
    if (movedMergePreparation(packet, head)) return;
    try {
      const exact = await composePacketAgainstHead({ git, head, packet, replayScratchRoot });
      if (await clearsWorkingDependencyInputDrift({ repoDir: repo, head, tree: exact.tree })) {
        return { dependencyInputs: true };
      }
    } catch (error) {
      console.error(`commit gate: fleet preflight repair uses ordinary publication (${error.message})`);
    }
  }
  if (!claimsRestoration) return;
  const trailers = git(['interpret-trailers', '--parse'], { input: message });
  const claims = trailers.split('\n').filter(line => /^Restores-HEAD:/iu.test(line));
  const requested = claims.length === 1 && /^Restores-HEAD:\s+([a-f0-9]{7,64}|generator-freshness)$/iu.exec(claims[0])?.[1].toLowerCase();
  if (!requested) return;
  let breaking;
  try {
    breaking = requested === GENERATOR_FRESHNESS_CLAIM ? requested : git(['rev-parse', '--verify', `${requested}^{commit}`]).trim();
  } catch (error) {
    console.error(`commit gate: Restores-HEAD claim uses ordinary publication (${error.message})`);
    return;
  }
  for (;;) {
    const head = git(['rev-parse', '--verify', ref]).trim();
    if (movedMergePreparation(packet, head)) return;
    let exact;
    try {
      exact = await composePacketAgainstHead({ git, head, packet, replayScratchRoot });
    } catch (error) {
      if (head !== git(['rev-parse', '--verify', ref]).trim()) continue;
      console.error(`commit gate: Restores-HEAD claim uses ordinary publication (${error.message})`);
      return;
    }
    const proof = await proveRestoration(breaking, { head, tree: exact.tree });
    if (proof.diskLow) {
      await holdCapacityTicket(proof.diskLow);
      continue;
    }
    if (proof.unavailable) {
      console.error(`commit gate: Restores-HEAD proof waiting (${proof.unavailable}); keeping earned arrival`);
      await delay(CAPACITY_RETRY_MS);
      continue;
    }
    const current = git(['rev-parse', '--verify', ref]).trim();
    if (!proofMatches(git, { head: current, tree: exact.tree }, proof)) {
      console.error('commit gate: HEAD advanced during the restoration proof; checking the current tree');
      // Keep the priority earned on the proven parent while checking its successor.
      if (proof.matched) return { breaking, proof };
      continue;
    }
    if (proof.matched) return { breaking, proof };
    console.error('commit gate: Restores-HEAD claim did not match a current import, compile, or freshness fault');
    return;
  }
}

const PREPARED_PACKET = 'HAPPIER_COMMIT_GATE_PREPARED ';
const DISJOINT_INPUTS = 'HAPPIER_COMMIT_GATE_DISJOINT_INPUTS ';

function receiveReplayedTree(git, { head, tree, delta }, replayScratchRoot = commitGateScratchRoot()) {
  if (!tree) return;
  if (!/^[a-f0-9]{40,64}$/u.test(tree)) throw new Error('invalid replayed tree ID');
  try {
    if (git(['cat-file', '-t', tree]).trim() !== 'tree') throw new Error('worker result is not a tree');
    return;
  } catch (error) {
    if (delta === undefined) throw error;
  }
  const scratch = allocateRegisteredScratch('commit-scratch', replayScratchRoot, 'worker-replay-index-');
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    git(['read-tree', head], { env });
    git(['apply', '--cached'], { env, input: Buffer.from(delta, 'base64') });
    if (git(['write-tree'], { env }).trim() !== tree) throw new Error('worker replay does not match the judged tree');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

// Worker transport receives trees, while the controller retains ancestry and ref authority.
async function preparePacketOnWorker({ repo, ref, packet, message, priority, previous, offQueue, generatedOutputs, freshnessRepair, compileRestoration,
  replayScratchRoot, submitted, writerPriority }, reportDisjointInputs) {
  const { workerCommitPreparation } = await import('./commitPackageTypecheck.mjs');
  const git = gitIn(repo);
  const trees = new Set();
  const treeOf = rev => {
    const tree = git(['rev-parse', '--verify', rev + '^{tree}']).trim();
    trees.add(tree);
    return tree;
  };
  const head = (freshnessRepair ?? compileRestoration)?.head ?? git(['rev-parse', '--verify', ref]).trim();
  const movedMerge = movedMergePreparation(packet, head);
  if (movedMerge) return movedMerge;
  const headTree = treeOf(head);
  const isAncestor = rev => {
    try { git(['merge-base', '--is-ancestor', rev, head]); return true; }
    catch (error) { if (error.status === 1) return false; throw error; }
  };
  let request;
  if (freshnessRepair) {
    const { breaking, tree, message } = freshnessRepair;
    if (breaking === GENERATOR_FRESHNESS_CLAIM) {
      request = { freshnessRepair: { breaking, head: headTree, tree: treeOf(tree), message }, compileBearing: true };
    } else {
      const parent = git(['rev-list', '--parents', '-1', breaking]).trim().split(' ')[1];
      if (!parent) return {};
      request = { freshnessRepair: { breaking: treeOf(breaking), parent: treeOf(parent), head: headTree, tree: treeOf(tree) } };
    }
  } else if (compileRestoration) {
    request = { compileRestoration: { head: headTree, tree: treeOf(compileRestoration.tree) }, compileBearing: true };
  } else {
    if (!isAncestor(packet.base)) return { head, timing: {}, unavailable: 'frozen packet base is no longer an ancestor of HEAD' };
    const exactPrevious = previous?.inputs && isAncestor(previous.head)
      ? { ...previous, head: treeOf(previous.head), tree: treeOf(previous.tree) } : undefined;
    const proof = priority?.proof;
    const compileRepair = proof?.compile && proof.headTree === headTree;
    request = { head: headTree, packet: { base: treeOf(packet.base), tree: treeOf(packet.tree) },
      message, previous: exactPrevious, offQueue, generatedOutputs, submitted, writerPriority,
      priority: compileRepair ? { proof } : undefined,
      // Keep compiler reservation if the composed tree may differ from
      // the proof. Only that exact composition can skip the compiler.
      compileBearing: !(compileRepair && packet.tree === proof.tree && packet.base === head)
        && touchesBundledPluginCompilerInputs(commitChangedPaths({ repo, ...packet })),
      captureDisjointInputs: Boolean(reportDisjointInputs) };
  }
  let outcome;
  let failure;
  const onStdoutLine = line => {
    const prefix = [PREPARED_PACKET, DISJOINT_INPUTS].find(value => line.startsWith(value));
    if (!prefix) return;
    try {
      const row = JSON.parse(line.slice(prefix.length));
      if (!freshnessRepair && !compileRestoration && !row.diskLow && row.head !== headTree) throw new Error('worker result names the wrong preparation base');
      if (row.tree && !row.unavailable && !row.gate) receiveReplayedTree(git, row, replayScratchRoot);
      delete row.delta;
      if (row.head) row.head = head;
      if (prefix === PREPARED_PACKET) outcome = row;
      else reportDisjointInputs?.(row);
    } catch (error) { failure ??= error; }
  };
  let movedWhileRouted;
  const current = () => {
    const next = git(['rev-parse', '--verify', ref]).trim();
    if (next === head) return head;
    movedWhileRouted = movedMergePreparation(packet, next);
    if (movedWhileRouted) return next;
    // Keep an exact verdict usable across a disjoint move. A relevant move
    // cancels the existing SSH turn, and the writer rechecks on the new base.
    const intervening = commitChangedPaths({ repo, base: head, tree: next });
    const dependenciesMove = intervening.some(({ path }) => DEPENDENCY_INPUT.test(path) || RESOLUTION_INPUT.test(path));
    const compilerMoves = touchesBundledPluginCompilerInputs(packetPaths)
      && affectsBundledPluginCompile({ repo, tree: packet.tree, paths: intervening });
    return dependenciesMove || compilerMoves ? next : head;
  };
  const packetPaths = packet && commitChangedPaths({ repo, ...packet });
  const result = await workerCommitPreparation({ repo, trees, request, onStdoutLine, toolingTree: headTree,
    staleAgainst: freshnessRepair || compileRestoration ? undefined : { head, ref, current } });
  if (result.stale) return movedWhileRouted ?? { head, timing: {}, unavailable: 'prepared HEAD moved during nl3 admission' };
  if (result.failure?.code === WORKER_PREPARATION_STALLED) {
    return { head, timing: {}, unavailable: result.failure.message, preparationUnavailable: true };
  }
  if (['HSTACK_DISK_UNAVAILABLE', COMMIT_GATE_DISK_LOW].includes(result.refusal?.code)) {
    return { diskLow: result.refusal.detail };
  }
  if (result.status !== 0 || !outcome || failure) {
    const reason = failure?.message ?? result.failure?.code ?? result.status ?? result.signal ?? 'no exact result';
    throw new CommitGateUnavailable('nl3 preparation admission', reason);
  }
  if (priority?.dependencyInputs && outcome.tree && !outcome.gate && !outcome.unavailable
    && !await clearsWorkingDependencyInputDrift({ repoDir: repo, head, tree: outcome.tree })) {
    return { head, timing: outcome.timing, priorityExpired: true };
  }
  return outcome;
}

async function prepareWorkerPacket(repo) {
  const request = JSON.parse(readFileSync(process.env.HAPPIER_GIT_WORKER_REQUEST, 'utf8'));
  const { withDependencyConsumption } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  const git = gitIn(repo);
  const known = new Set([request.head, request.packet?.tree, request.previous?.tree]);
  const emit = (prefix, row) => {
    let delta;
    if (row.tree && !row.unavailable && !row.gate && !known.has(row.tree)) {
      delta = git(['diff', '--binary', '--full-index', '--no-renames', row.head, row.tree],
        { encoding: 'buffer' }).toString('base64');
      known.add(row.tree);
    }
    console.log(prefix + JSON.stringify({ ...row, ...(delta === undefined ? {} : { delta }) }));
  };
  const result = await withDependencyConsumption({ installDir: repo, wait: false, stableCheckout: true }, env =>
    preparePacket({ ...request, repo, env, exactTreeBasis: true,
      reportDisjointInputs: request.captureDisjointInputs ? row => emit(DISJOINT_INPUTS, row) : undefined }));
  emit(PREPARED_PACKET, result);
}

const importObservation = previous => ({
  files: new Set(previous?.files),
  missingDirectories: new Set(previous?.missingDirectories),
  workingSources: new Map(previous?.workingSources),
  reverseTerms: new Set(previous?.reverseTerms),
});
const serializeImportObservation = observe => Object.fromEntries(Object.entries(observe).map(([name, value]) =>
  [name, typeof value === 'boolean' ? value : [...value]]));

function preparationsAreDisjoint(repo, left, right) {
  if (left.head !== right.head || !Array.isArray(left.generatedInputs) || !Array.isArray(right.generatedInputs)) return false;
  if (left.paths.some(({ path }) => touchesGeneratedInputs(path, right.generatedInputs))
    || right.paths.some(({ path }) => touchesGeneratedInputs(path, left.generatedInputs))) return false;
  if (left.paths.some(({ path }) => right.paths.some(({ path: other }) =>
    path === other || path.startsWith(other + '/') || other.startsWith(path + '/')))) return false;
  return reuseCommitImportClosure({ repo, head: right.tree, intervening: right.paths, previous: left.imports })
    && reuseCommitImportClosure({ repo, head: left.tree, intervening: left.paths, previous: right.imports });
}

const touchesGeneratedInputs = (path, inputs) => inputs.some(input => path === input || path.startsWith(`${input}/`));

function reusableFreshness({ repo, head, tree, previous }) {
  if (!previous?.inputs || commitChangedPaths({ repo, base: previous.tree, tree })
    .some(({ path }) => DEPENDENCY_INPUT.test(path) || touchesGeneratedInputs(path, previous.inputs))) return;
  // Generator selection depends on the paths in the packet as well as the
  // captured inputs. A replay can change the packet's effective path set.
  const selected = commitChangedPaths({ repo, base: previous.head, tree: previous.tree });
  const next = commitChangedPaths({ repo, base: head, tree });
  if (selected.length === next.length && selected.every(({ path }, index) => next[index].path === path)) {
    return { inputs: previous.inputs, inheritedManifestDrift: previous.inheritedManifestDrift };
  }
}

async function refreshPreparedPacket({ repo, git, head, packet, message, priority, replayScratchRoot, previous: prepared, timing,
  fastOnly = false, allowFreshness = false, generatedOutputs = [], exactTreeBasis = false }) {
  // Only a passing preparation from this gate version can be reused.
  if (!prepared.inputs || prepared.compileRepair) return;
  if (!exactTreeBasis) {
    try { git(['merge-base', '--is-ancestor', prepared.head, head]); }
    catch (error) { if (error.status === 1) return; throw error; }
  }
  const intervening = commitChangedPaths({ repo, base: prepared.head, tree: head });
  const paths = commitChangedPaths({ repo, base: prepared.head, tree: prepared.tree });
  const selected = new Set(paths.map(({ path }) => path));
  if (prepared.importClosure && packet.base !== prepared.head) {
    // A frozen path that was already present can reappear when replayed after
    // a later removal. Its import verdict was not part of this preparation.
    for (const { path } of commitChangedPaths({ repo, base: packet.base, tree: packet.tree })) selected.add(path);
  }
  if (touchesBundledPluginCompilerInputs(paths)
    && affectsBundledPluginCompile({ repo, tree: prepared.tree, paths: intervening })) return;
  const sourcePacket = paths.some(({ path }) => COMMIT_SOURCE_PATH.test(path) || RESOLUTION_INPUT.test(path));
  const resolutionPacket = paths.some(({ path }) => RESOLUTION_INPUT.test(path));
  const dependencyPacket = paths.some(({ path }) => DEPENDENCY_INPUT.test(path));
  const refreshFreshness = intervening.some(({ path }) => touchesGeneratedInputs(path, prepared.inputs));
  if (refreshFreshness && (!allowFreshness || generatedOutputs.length)) return;
  if (intervening.some(({ path }) => selected.has(path)
    || (sourcePacket || dependencyPacket || prepared.inputs.length) && DEPENDENCY_INPUT.test(path)
    || sourcePacket && RESOLUTION_INPUT.test(path)
    || resolutionPacket && COMMIT_SOURCE_PATH.test(path))) return;
  const reuseLocalImports = prepared.importClosure
    && reuseCommitImportClosure({ repo, head, intervening, previous: prepared.importClosure });
  // Ordinary preparation records the local proof. Its first moved-parent
  // check still needs the broader producer verdict, outside the ref lock.
  const reuseProducerClosure = reuseLocalImports && (!sourcePacket || prepared.producerClosureChecked);
  if (fastOnly && !reuseProducerClosure) return;

  const applyAt = performance.now();
  const exact = prepared.generated
    ? await composeReplayedPacket({ git, head, packet, scratchRoot: replayScratchRoot, excluded: generatedOutputs,
      generated: prepared.generated, exactTreeBasis })
    : await composePacketAgainstHead({ git, head, packet, replayScratchRoot, exactTreeBasis });
  timing.applyMs += performance.now() - applyAt;
  const checkAt = performance.now();
  try {
    if (reuseProducerClosure) {
      const result = await checkPreparedPacket({ repo, git, head, packet, exact, message, priority, reuse: prepared, refreshFreshness });
      if (result.gate || result.priorityExpired) return { head, ...result };
      console.error(refreshFreshness ? 'commit gate: reused import checks after refreshing generated outputs'
        : 'commit gate: reused preparation after disjoint ref advance');
      return { head, tree: exact.tree, inputs: result.inputs, importClosure: prepared.importClosure, producerClosureChecked: prepared.producerClosureChecked, generated: prepared.generated, message: prepared.message, inheritedManifestDrift: result.inheritedManifestDrift, reused: true };
    }
    const observe = importObservation(reuseLocalImports ? prepared.importClosure : undefined);
    const readView = createRevisionViewReader(repo, { trackedOnly: true, observe });
    if (!reuseLocalImports && commitImportsOverlap({ paths, intervening, preparedTree: prepared.tree, replayedTree: exact.tree, readView })) return;
    const result = await checkPreparedPacket({ repo, git, head, packet, exact, message, priority, readView, observe, reuseLocalImports });
    if (!reuseLocalImports) observeCommitImportClosure({ paths, view: readView(exact.tree) });
    const importClosure = serializeImportObservation(observe);
    if (result.gate || result.priorityExpired) return { head, importClosure, ...result };
    console.error('commit gate: reused preparation after disjoint ref advance');
    return { head, tree: exact.tree, inputs: prepared.inputs, importClosure, producerClosureChecked: true, generated: prepared.generated,
      message: prepared.message, inheritedManifestDrift: prepared.inheritedManifestDrift, reused: true };
  } finally { timing.recheckMs += performance.now() - checkAt; }
}

async function preparePacket({ repo, ref, head: requestedHead, packet, message, priority, replayScratchRoot, submitted, previous, offQueue,
  generatedOutputs = [], freshnessRepair, compileRestoration, reportDisjointInputs, exactTreeBasis = false, env = process.env }) {
  const diskLow = localDiskShortage({ repo, replayScratchRoot });
  if (diskLow) return { diskLow };
  if (freshnessRepair) {
    try {
      const verify = freshnessRepair.breaking === GENERATOR_FRESHNESS_CLAIM ? verifyGeneratorRestoration : verifyFreshnessRestoration;
      return { freshnessProof: await verify({ repo, ...freshnessRepair }) };
    }
    catch (error) {
      return error.code === COMMIT_GATE_DISK_LOW ? { diskLow: error.message } : { unavailable: error.message };
    }
  }
  if (compileRestoration) {
    try {
      const { verifyCommitTypeRestoration } = await import('./checkCommitTypeCoherence.mjs');
      return { resolved: await verifyCommitTypeRestoration({ repo, ...compileRestoration }) };
    } catch (error) {
      return error.code === COMMIT_GATE_DISK_LOW ? { diskLow: error.message } : { unavailable: error.message };
    }
  }
  const started = Date.now();
  const git = gitIn(repo);
  const head = requestedHead ?? git(['rev-parse', '--verify', ref]).trim();
  const timing = { admissionWaitMs: Math.max(0, started - submitted), applyMs: 0, recheckMs: 0 };
  const movedMerge = movedMergePreparation(packet, head, timing);
  if (movedMerge) return movedMerge;
  try {
    if (previous) {
      const refreshed = await refreshPreparedPacket({ repo, git, head, packet, message, priority, replayScratchRoot, previous, timing,
        fastOnly: offQueue, allowFreshness: offQueue, generatedOutputs, exactTreeBasis });
      if (refreshed) return { ...refreshed, timing };
    }
    const applyAt = performance.now();
    const generationInputs = new Set();
    const exact = generatedOutputs.length
      ? await composeReplayedPacket({ git, head, packet, scratchRoot: replayScratchRoot, excluded: generatedOutputs, exactTreeBasis,
        render: tree => regenerateCommitOutputs({ repo, tree, outputs: generatedOutputs, env,
          recordInputs: captured => captured.forEach(path => generationInputs.add(path)) }) })
      : await composePacketAgainstHead({ git, head, packet, replayScratchRoot, exactTreeBasis });
    timing.applyMs += performance.now() - applyAt;
    const checkAt = performance.now();
    try {
      const observe = offQueue ? importObservation() : undefined;
      const freshness = offQueue && !exact.generated ? reusableFreshness({ repo, head, tree: exact.tree, previous }) : undefined;
      const reportInputs = reportDisjointInputs && (inputs => reportDisjointInputs({
        ...inputs, generatedInputs: [...new Set([...generationInputs, ...inputs.generatedInputs])],
      }));
      const result = await checkPreparedPacket({ repo, git, head, packet, exact, message, priority, observe, freshness,
        reportDisjointInputs: reportInputs });
      const regeneratedMessage = exact.generated && generatedReplayMessage(git, message, packet.tree, exact.tree, generatedOutputs);
      if (result.inputs && exact.generated) result.inputs = [...new Set([...generationInputs, ...result.inputs])];
      return { head, tree: exact.tree, timing, generated: exact.generated, message: regeneratedMessage, ...result };
    } finally { timing.recheckMs += performance.now() - checkAt; }
  } catch (error) {
    return error.code === COMMIT_GATE_DISK_LOW ? { diskLow: error.message } : { head, timing, unavailable: error.message, compilerUnavailable: error.compilerUnavailable,
      preparationUnavailable: error.preparationUnavailable };
  }
}

async function prepareAdmittedPacket(request, reportDisjointInputs) {
  const diskLow = localDiskShortage(request);
  if (diskLow) return { diskLow };
  const { repo } = request;
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  if (routesExactCommitWorkToNl3(repo, process.env, request.ref)) {
    return await preparePacketOnWorker(request, reportDisjointInputs);
  }
  if (process.platform === 'win32' || !existsSync(launcher)) {
    if (request.offQueue) throw new CommitGateUnavailable('preparation admission', 'Off-queue preparation requires the controller admission launcher.');
    return await preparePacket({ ...request, reportDisjointInputs });
  }
  return await new Promise((resolve, reject) => {
    const child = spawnForegroundCommand(launcher, [
      '--heavyweight-admission', '--class=gate-entry-loads',
      `--machine=${process.env.HAPPIER_DEV_TARGET_EXECUTION === '1' ? 'worker' : 'local'}`,
      '--identity-arg=node', '--identity-arg=scripts/workspaces/commitGate.mjs', '--exec-admitted',
      '--', process.execPath, fileURLToPath(import.meta.url), '--prepare-packet',
    ], { cwd: repo, env: { ...process.env,
      HAPPIER_COMMIT_GATE_COMPILE: (request.freshnessRepair?.breaking === GENERATOR_FRESHNESS_CLAIM || request.compileRestoration || request.packet
        && touchesBundledPluginCompilerInputs(commitChangedPaths({ repo, ...request.packet }))) ? '1' : '',
      HAPPIER_COMMIT_GATE_WRITER_PRIORITY: request.writerPriority ? '1' : '' },
      stdio: ['pipe', 'pipe', 'pipe'], ownedProcessGroup: true });
    let outcome;
    const output = createInterface({ input: child.stdout });
    output.on('line', line => {
      if (line.startsWith(PREPARED_PACKET)) outcome = line;
      if (reportDisjointInputs && line.startsWith(DISJOINT_INPUTS)) {
        try { reportDisjointInputs(JSON.parse(line.slice(DISJOINT_INPUTS.length))); }
        catch (error) { console.error(`commit gate: preparation overlap evidence unavailable (${error.message})`); }
      }
    });
    let admissionDiskShortage;
    const diagnostics = createInterface({ input: child.stderr });
    diagnostics.on('line', line => {
      const match = /^\[preferred-execution\] heavyweight admission refused \(HSTACK_DISK_UNAVAILABLE(?:: (.*))?\)$/u.exec(line);
      if (match) admissionDiskShortage = match[1] ?? 'broker reported HSTACK_DISK_UNAVAILABLE';
    });
    child.stderr.pipe(process.stderr, { end: false });
    let failure;
    child.on('error', error => { failure = error; });
    child.stdin.on('error', error => { failure ??= error; });
    child.on('close', (nativeCode, nativeSignal) => {
      const { status, signal } = getForegroundCommandResult(child, nativeCode, nativeSignal);
      try {
        if (status === COMMIT_GATE_EXIT.unavailable && admissionDiskShortage) return resolve({ diskLow: admissionDiskShortage });
        if (status !== 0 || failure) throw failure ?? new Error(`admitted process exited (${signal ?? status})`);
        if (!outcome) throw new Error('admitted process returned no exact-tree result');
        resolve(JSON.parse(outcome.slice(PREPARED_PACKET.length)));
      } catch (error) {
        reject(new CommitGateUnavailable('preparation admission', error));
      }
    });
    child.stdin.end(JSON.stringify({ ...request, captureDisjointInputs: Boolean(reportDisjointInputs) }));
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
  const expired = record.event === 'heartbeat-expired';
  const exited = record.event === 'writer-exited';
  const recovery = expired || exited;
  const reason = expired ? `heartbeat expired for ${record.ticket} (${record.stage}, expiry ${record.limit} ms)`
    : `writer exited unexpectedly for ${record.ticket} (${record.stage}, ${record.signal})`;
  if (recovery) console.error(`commit gate: ${reason}; requeueing ${record.candidate} at arrival ${record.arrival}`);
  if ((!recovery && record.event !== 'alert') || !existsSync(join(repo, BOARD_PATH))) return;
  const writer = record.lane ?? `${record.attemptedBy} pid ${record.pid}`;
  const subject = expired ? 'Recovering writer with an expired heartbeat'
    : exited ? 'Recovering writer after an unexpected exit' : 'Writer at queue head for five minutes';
  const detail = recovery
    ? `${writer} (ticket ${record.ticket}, pid ${record.pid}) ${expired
      ? `last reported ${record.stage} at ${record.pulseAt}. Its heartbeat exceeded the ${record.limit} ms expiry (cadence ${record.intervalMs} ms, measured stage maximum ${record.measuredMaximumMs} ms).`
      : `exited on ${record.signal} in ${record.stage}.`} The gate reserved arrival ${record.arrival} to retry frozen candidate ${record.candidate}.`
    : `${writer} (ticket ${record.ticket}, pid ${record.pid}) has held queue head for ${record.ref} since ${record.headAt}.`;
  const utc = execFileSync('date', ['-u', '+%Y-%m-%d %H:%M'], { encoding: 'utf8' }).trim();
  const scratch = mkdtempSync(join(tmpdir(), 'happier-queue-alert-'));
  const entry = join(scratch, 'entry.md');
  try {
    writeFileSync(entry,
      `### ${utc} UTC — COMMIT-GATE → P03 ORCH, Systemic — CLAIM — ${subject}\n\n${detail}\n`);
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
  candidate, dry = false, writerReload, assessRestoration = true }) {
  const git = gitIn(repo);
  const lane = commitMessageLane(git, message ?? '');
  if (git(['rev-parse', '--symbolic-full-name', ref]).trim() === 'refs/heads/v0.3') {
    if (!lane || (candidate && commitLane(git, candidate) !== lane)) {
      return { gate: { verdict: 'refused', check: 'commit lane', notes: [],
        findings: ['Add one Lane: <board name> trailer to the commit message and freeze the candidate with that message.'] } };
    }
  }
  const arrival = writerReload?.arrival ?? (Number(process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT) || Date.now());
  if (dry) assertCommitGateDisk(process.env, repo, replayScratchRoot, process.env.P03_GATE_CACHE);
  const waitForDisk = shortage => waitForLocalDisk({ repo, replayScratchRoot }, shortage, writerReload?.beforeAdmission);
  const onQueueHead = event => recordQueueHead(repo, event);
  const holdCapacityTicket = capacityOnly => withCommitLock({ repo, ref, label, arrival, lane, onQueueHead,
    waitForDisk, capacityOnly, ...writerReload });
  const gateClass = 'gate-entry-loads';
  const gateMemory = COMMAND_MEMORY_MEASUREMENTS[gateClass];
  const preparationKiB = Math.ceil(gateMemory.maxKiB / gateMemory.roundingKiB) * gateMemory.roundingKiB;
  // Keep one preparation's measured capacity available for a promoted repair,
  // while the oldest ordinary writer can still reach the broker under pressure.
  const hasPreparationWindow = process.platform === 'linux' && process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1'
    && existsSync(join(repo, 'apps/stack/bin/hstack-exec'));
  const packetPaths = commitChangedPaths({ repo, ...packet });
  // A merge must publish its frozen tree. The usual freshness checks still run.
  const generatedOutputs = packet.parents?.length > 1 ? [] : packetPaths.map(({ path }) => path).filter(isCommitRegenerableOutput);
  const maxSpeculativePreparations = hasPreparationWindow
    ? Math.max(1, Math.floor(availableParallelism() / HEAVYWEIGHT_COMMAND_RESOURCES[gateClass].cpuCores))
    : undefined;
  const preparationMemory = hasPreparationWindow ? {
    capacity: readLinuxAdmissionMemory().availableMemoryKiB - preparationKiB,
    // W28-A measured ordinary packets below 0.5 GiB. Keep compound
    // dependency/configuration packets in the full entry-load envelope.
    weight: !packetPaths.some(({ path }) => DEPENDENCY_INPUT.test(path) || RESOLUTION_INPUT.test(path))
      && isLightCommitPreparation(packetPaths) ? 1024 * 1024 : preparationKiB,
    legacyWeight: preparationKiB,
  } : undefined;
  const proveRestoration = async (breaking, { head, tree }, { locked = false, writerPriority = false } = {}) => {
    const started = performance.now();
    try {
      return await proveExactHeadRestoration({ repo, git, ref, breaking, head, tree, replayScratchRoot, generatedOutputs, writerPriority, message });
    } finally {
      const durationMs = Math.round(performance.now() - started);
      try {
        const dir = dirname(defaultCommitTreeLedger(repo));
        mkdirSync(dir, { recursive: true });
        const record = { timestamp: new Date().toISOString(), ref: git(['rev-parse', '--symbolic-full-name', ref]).trim(),
          pid: process.pid, arrival, head, locked, durationMs };
        appendFileSync(join(dir, 'restoration-proofs.jsonl'), `${JSON.stringify(record)}\n`);
      } catch (error) {
        console.error(`commit gate: could not record Restores-HEAD proof timing (${error.message})`);
      }
    }
  };
  const identifyPriority = () => assessRestoration && candidate && !dry
    && identifyHeadRestoration({ repo, git, ref, packet, message, replayScratchRoot, proveRestoration, holdCapacityTicket });
  const land = async priority => {
    const timing = { admissionWaitMs: 0, applyMs: 0, recheckMs: 0, refUpdateMs: 0, attempts: 0, reused: 0,
      publicationApplyMs: 0, publicationChecksMs: 0 };
    let published = 0;
    let proof = priority?.proof;
    let reprovedOutside = false;
    const request = { repo, ref, packet, message, priority, replayScratchRoot, generatedOutputs };
    const recordResult = prepared => {
      if (prepared?.reused) timing.reused++;
      if (prepared?.tree && !prepared.unavailable && !prepared.gate && !prepared.priorityExpired && !prepared.priorityRetry) {
        prepared.commit = createCommit({ base: prepared.head, tree: prepared.tree, message: prepared.message });
      }
      return prepared;
    };
    const reproveOutside = async (prepared, writerPriority) => {
      if (!priority?.breaking || reprovedOutside || !prepared?.tree || prepared.gate || prepared.unavailable
        || proofMatches(git, prepared, proof)) return prepared;
      reprovedOutside = true;
      const updated = await proveRestoration(priority.breaking, prepared, { writerPriority });
      if (updated.diskLow || updated.unavailable) return { ...prepared, priorityRetry: updated };
      proof = updated;
      return prepared;
    };
    const checkDisjoint = !priority && !dry ? (left, right) => preparationsAreDisjoint(repo, left, right) : undefined;
    const plan = async ({ writerPriority, previous, offQueue, reportDisjointInputs } = {}) => {
      writerReload?.beforeAdmission();
      let disjointInputs;
      const capture = checkDisjoint && (inputs => {
        disjointInputs = inputs;
        reportDisjointInputs?.(inputs);
      });
      if (proof?.compile) {
        const head = git(['rev-parse', '--verify', ref]).trim();
        if (!proofMatches(git, { head, tree: proof.tree }, proof)) {
          const exact = await composePacketAgainstHead({ git, head, packet, replayScratchRoot });
          const updated = await proveRestoration(priority.breaking, { head, tree: exact.tree }, { writerPriority });
          if (updated.diskLow || updated.unavailable) return { head, priorityRetry: updated };
          if (!updated.matched) return { head, priorityExpired: true };
          proof = updated;
        }
      }
      const currentPriority = priority && { ...priority, proof };
      const prepared = await prepareAdmittedPacket({ ...request, priority: currentPriority, writerPriority, previous, offQueue,
        submitted: Date.now() }, capture);
      if (disjointInputs && disjointInputs.head === prepared.head && disjointInputs.tree === prepared.tree) {
        prepared.disjointInputs = disjointInputs;
      }
      if (prepared.diskLow) return prepared;
      timing.attempts++;
      for (const [phase, elapsed] of Object.entries(prepared.timing)) timing[phase] += elapsed;
      return recordResult(await reproveOutside(prepared, writerPriority));
    };
    const refresh = async (previous, head, { lockHeld = true, beforeLock = false, fastOnly = false,
      confirmWorkingSources = false } = {}) => {
      const movedMerge = movedMergePreparation(packet, head);
      if (movedMerge) return movedMerge;
      if (!lockHeld) return await plan({ previous, offQueue: true });
      if (confirmWorkingSources) {
        const started = performance.now();
        try {
          if (reuseCommitWorkingSources(repo, previous.importClosure.workingSources)) return previous;
          return;
        } finally { timing.publicationChecksMs += performance.now() - started; }
      }
      const phase = { applyMs: 0, recheckMs: 0 };
      try {
        const prepared = await refreshPreparedPacket({ ...request, git, head, previous, timing: phase, fastOnly });
        return recordResult(beforeLock ? await reproveOutside(prepared, Boolean(priority?.breaking)) : prepared);
      } catch (error) {
        if (!beforeLock) throw error;
        return { head, unavailable: error.message, compilerUnavailable: error.compilerUnavailable,
          preparationUnavailable: error.preparationUnavailable };
      } finally {
        timing[beforeLock ? 'applyMs' : 'publicationApplyMs'] += phase.applyMs;
        timing[beforeLock ? 'recheckMs' : 'publicationChecksMs'] += phase.recheckMs;
      }
    };
    const publish = async (moveRef, prepared) => {
      if (prepared.unavailable) {
        throw Object.assign(new Error(prepared.unavailable), { unavailable: true, exitCode: COMMIT_GATE_EXIT.unavailable });
      }
      if (prepared.priorityExpired || prepared.priorityRetry || prepared.gate) return prepared;
      const { head, tree, commit } = prepared;
      if (!dry) {
        if (priority?.breaking) {
          if (!proofMatches(git, prepared, proof)) {
            console.error('commit gate: re-proving Restores-HEAD against the locked publication parent');
            proof = await proveRestoration(priority.breaking, prepared, { locked: true, writerPriority: true });
            if (proof.diskLow || proof.unavailable) return { priorityRetry: proof };
          }
          if (!proof.matched || (prepared.compileRepair && !proof.compile)) return { priorityExpired: true };
        }
        if (priority?.dependencyInputs && !await clearsWorkingDependencyInputDrift({ repoDir: repo, head, tree })) {
          return { priorityExpired: true };
        }
        const started = performance.now();
        try { moveRef({ commit, head, reason: `${label}: pid ${process.pid} (1 packet)` }); }
        catch (error) { throw new CommitGateUnavailable('ref update', error); }
        finally { timing.refUpdateMs += performance.now() - started; }
        published = 1;
      }
      return { commit, head, tree, ...(prepared.inheritedManifestDrift?.length ?
        { inheritedManifestDrift: prepared.inheritedManifestDrift } : {}) };
    };
    return await withCommitLock({ repo, ref, label, arrival, plan, refresh, checkDisjoint, maxSpeculativePreparations,
      preparationMemory, prepareBeforeQueue: generatedOutputs.length > 0 || (!priority && process.env.P03_CP_PREPARE_OFF_QUEUE === 'true'),
      stopAfterOffQueueRetry: generatedOutputs.length > 0,
      lane, onQueueHead, waitForDisk, ...writerReload, initialDiskShortage: localDiskShortage(request),
      waitForPreparation: !dry && (async ({ unavailable, preparationUnavailable }) => {
        const check = preparationUnavailable === TREE_ENTRY_LOADS ? TREE_ENTRY_LOADS
          : preparationUnavailable ? 'routed preparation' : 'compiler comparison';
        console.error(`commit gate: waiting for ${check} (${unavailable}); keeping writer arrival ${arrival}`);
        await delay(CAPACITY_RETRY_MS);
      }),
      restoresHead: priority?.breaking ?? priority?.dependencyInputs,
      keepRestorationPriority: Boolean(priority?.breaking),
      onPublishedHold: (elapsed, queue) => {
        timing.ticketElapsedMs = Date.now() - arrival;
        reportHold(repo, timing, elapsed, published, queue);
      } }, publish);
  };
  const priority = await identifyPriority();
  let result;
  for (;;) {
    result = await land(priority);
    if (!result.priorityRetry) break;
    if (result.priorityRetry.diskLow) {
      await holdCapacityTicket(result.priorityRetry.diskLow);
    } else {
      console.error(`commit gate: Restores-HEAD proof waiting (${result.priorityRetry.unavailable}); keeping earned arrival`);
      await delay(CAPACITY_RETRY_MS);
    }
  }
  if (result.priorityExpired) {
    console.error('commit gate: HEAD repair priority expired on the current publication parent; resuming ordinary publication');
    result = await land();
  }
  if (result.gate?.check === 'merge_base_moved') {
    result.gate.findings.push(`Rebuild the merge on this HEAD and resubmit at arrival ${arrival}.`);
  }
  if (!dry && result.commit && result.inheritedManifestDrift?.length) {
    const ledger = defaultCommitTreeLedger(repo);
    try {
      mkdirSync(dirname(ledger), { recursive: true });
      const { commit, head: base, inheritedManifestDrift: drifts } = result;
      appendFileSync(ledger, `${JSON.stringify({ kind: 'inherited-manifest-drift', commit, base, drifts })}\n`);
    } catch (error) {
      console.error(`commit gate: could not record inherited manifest drift for ${result.commit}: ${error.message}`);
    }
  }
  return result;
}

// These files own frozen-writer admission, replay, and publication. The CLI
// reads a fresh copy at startup and compares it before using the queued proof.
const frozenWriterOwners = [
  'commitGate.mjs', 'commitWriterLock.mjs', 'commitWriterRecovery.mjs', 'commitSharedIndex.mjs', 'commitGateScratch.mjs',
  'commitGateDiskFloor.mjs', 'commitGateStatus.mjs', 'commitSourceSyntax.mjs', 'commitPluginManifests.mjs',
  'commitLockfile.mjs', 'commitProducerClosure.mjs', 'commitPrismaRuntimeImports.mjs',
  'commitExtensionBoundaries.mjs', 'commitImportCycles.mjs', 'commitTreeEntryLoads.mjs',
  'checkCommitTypeCoherence.mjs', 'commitPackageTypecheck.mjs', 'commitTypeCoherenceDiagnostics.mjs', 'workerRowsProgress.mjs',
  'distTypeScriptProjectConfig.mjs', 'runCommitTypeCoherenceApi.mjs',
  '../../apps/stack/scripts/utils/proc/admission_client.mjs',
  '../../apps/stack/scripts/utils/proc/admission_memory.mjs',
  '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs',
  '../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs',
  '../../apps/stack/scripts/runtime/launch/reloadDependencyInputs.mjs',
];

function watchFrozenWriter({ repo, candidate, ref, arrival, supervised }) {
  const sources = frozenWriterOwners.map(name => {
    const url = new URL(name, import.meta.url);
    return { name, url, loaded: readFileSync(url) };
  });
  const attached = 'commit-gate-writer-attached';
  let announced = false;
  const onAttached = () => {
    if (supervised) {
      process.send({ attached: true });
      return;
    }
    if (announced || !process.connected) return;
    announced = true;
    process.send(attached, () => { if (process.connected) process.disconnect(); });
  };
  return {
    arrival,
    onAttached,
    onAbandonedWriter: process.platform === 'linux' ? () => scanFrozenWriters(repo, gateEntry) : undefined,
    beforeAdmission() {
      const changed = sources.filter(({ url, loaded }) => !loaded.equals(readFileSync(url))).map(({ name }) => name);
      if (changed.length) throw Object.assign(new Error('frozen writer loaded older gate code'), {
        code: COMMIT_GATE_REEXEC, changed,
      });
    },
    async reexecute(error, releaseTicket = () => {}) {
      if (supervised) {
        process.send({ reload: error.changed });
        await once(process, 'disconnect');
        throw error;
      }
      console.error(`commit gate: re-executing frozen writer ${candidate} at arrival ${arrival} (${error.changed.join(', ')})`);
      const replacement = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
        cwd: repo,
        env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival) },
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      });
      replacement.once('message', event => {
        if (event !== attached) return;
        releaseTicket();
        onAttached();
        recordQueueHead(repo, { event: 'gate-reexec', timestamp: new Date().toISOString(), candidate, ref, arrival,
          pid: process.pid, replacementPid: replacement.pid, changed: error.changed });
      });
      const forwardSignal = signal => replacement.kill(signal);
      process.on('SIGTERM', forwardSignal);
      process.on('SIGINT', forwardSignal);
      try {
        const [status, signal] = await once(replacement, 'close');
        if (signal) throw new Error(`replacement commit gate exited on ${signal}`);
        return { reexecutedStatus: status };
      } finally {
        process.off('SIGTERM', forwardSignal);
        process.off('SIGINT', forwardSignal);
      }
    },
  };
}

async function finalizeFrozenAttempt({ repo, candidate, ref, arrival, label, replayScratchRoot, message, dry,
  sign, assessRestoration },
  { maxima, intent, cadenceExpiry } = {}) {
  const git = gitIn(repo);
  const packet = frozenCandidate(git, candidate);
  const writerReload = !dry && watchFrozenWriter({ repo, candidate, ref, arrival, supervised: Boolean(intent) });
  if (intent) {
    writerReload.heartbeat = createWriterHeartbeat({ candidate, arrival, maxima, cadenceExpiry, notify: event => process.send(event) });
    writerReload.beforePublish = ({ commit, head }) => {
      writeFrozenPublication(intent, { commit, head, tree: git(['rev-parse', commit + '^{tree}']).trim() });
    };
  }
  try {
    return await finalizeGatedCommit({
      repo, ref, label, packet, candidate, dry, writerReload, replayScratchRoot, message, assessRestoration,
      createCommit: exact => {
        if (exact.base === packet.base && exact.tree === packet.tree) return candidate;
        if (packet.parents.length > 1) throw new Error('the prepared merge differs from the frozen candidate');
        return git(['commit-tree', ...(sign ? ['-S'] : []), exact.tree, '-p', exact.base, '-F', '-'], { input: exact.message ?? message }).trim();
      },
    });
  } catch (error) {
    // Off-queue preparation can notice the update before it owns a ticket.
    if (!writerReload || error.code !== COMMIT_GATE_REEXEC) throw error;
    return await writerReload.reexecute(error);
  }
}

const gateEntry = fileURLToPath(import.meta.url);

function frozenWriterOptions(repo) {
  return {
    entry: gateEntry,
    ledgerDirectory: dirname(defaultCommitTreeLedger(repo)),
    report: record => recordQueueHead(repo, { ...record, timestamp: new Date().toISOString() }),
  };
}

export async function finalizeFrozenCommit({
  repo, candidate, message, replayScratchRoot, label = 'commit-partial', ref = 'HEAD', dry = false,
  sign = false, assessRestoration = true,
}) {
  const git = gitIn(repo);
  const arrival = Number(process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT) || Date.now();
  const request = { repo, ref, arrival, candidate, label, message, dry, replayScratchRoot,
    sign, assessRestoration, lane: commitMessageLane(git, message) };
  if (dry || process.platform !== 'linux') return await finalizeFrozenAttempt(request);
  try {
    await scanFrozenWriters(repo, gateEntry);
    return await superviseFrozenWriter(request, {
      ...frozenWriterOptions(repo),
      attached: () => {
        // A writer loaded before this change may have started us as a reload.
        if (process.connected) process.send('commit-gate-writer-attached', () => { if (process.connected) process.disconnect(); });
      },
    });
  } catch (error) {
    if (error.code !== 'ENOENT' || error.path !== 'flock') throw error;
    return await finalizeFrozenAttempt(request);
  }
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
    if (args.includes('--writer-attempt')) {
      if (!process.connected) throw new Error('writer attempt requires gate custody');
      const parentLost = () => process.kill(-process.pid, 'SIGKILL');
      process.once('disconnect', parentLost);
      const [{ request, maxima, intent, cadenceExpiry }] = await once(process, 'message');
      try {
        const result = await finalizeFrozenAttempt(request, { maxima, intent, cadenceExpiry });
        await new Promise((resolve, reject) => process.send({ result }, error => error ? reject(error) : resolve()));
      } catch (error) {
        await new Promise((resolve, reject) => process.send({
          error: { message: error.message, exitCode: error.exitCode },
        }, failure => failure ? reject(failure) : resolve()));
      } finally {
        process.off('disconnect', parentLost);
        if (process.connected) process.disconnect();
      }
    } else if (option('recover-writer')) {
      const result = await resumeFrozenWriter(repo, option('recover-writer'), {
        ...frozenWriterOptions(repo),
        onRecoveredPublication(commit, scratch, ref) {
          const git = gitIn(repo);
          if (git(['rev-parse', '--symbolic-full-name', ref]).trim() === git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim()) {
            const reconcile = fileURLToPath(new URL('../git/commitFromPrivateIndex.mjs', import.meta.url));
            execFileSync(process.execPath, [reconcile, '--reconcile-commit', commit, scratch], { cwd: repo, stdio: 'inherit' });
          }
        },
      });
      if (result.gate) process.exitCode = format(result.gate);
    } else if (args.includes('--worker-prepare-packet') && process.env.HAPPIER_DEV_TARGET_EXECUTION === '1') {
      await prepareWorkerPacket(repo);
    } else if (args.includes('--prepare-packet')) {
      const request = JSON.parse(readFileSync(0, 'utf8'));
      const reportDisjointInputs = request.captureDisjointInputs
        ? inputs => console.log(DISJOINT_INPUTS + JSON.stringify(inputs)) : undefined;
      const prepared = await preparePacket({ ...request, repo, reportDisjointInputs });
      console.log(PREPARED_PACKET + JSON.stringify(prepared));
    } else if (option('candidate')) {
      const patch = option('packet');
      const message = option('message');
      const ref = option('ref');
      if (!patch || !message || !ref) throw new Error('a frozen candidate needs a packet, message, and ref');
      const dry = args.includes('--dry');
      const result = await finalizeFrozenCommit({ repo, candidate: option('candidate'), message: readFileSync(message, 'utf8'),
        replayScratchRoot: dirname(resolve(patch)), ref, dry });
      if (result.reexecutedStatus !== undefined) process.exitCode = result.reexecutedStatus;
      else if (result.gate) process.exitCode = format(result.gate);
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
