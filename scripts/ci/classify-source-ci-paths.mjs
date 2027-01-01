#!/usr/bin/env node
// @ts-check

import { appendFile, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { KEYBOARD_REFERENCE_INPUTS, OUTPUT_PATH as KEYBOARD_REFERENCE_OUTPUT } from '../../apps/docs/scripts/generateKeyboardReference.mjs';
import { collectInternalWorkspaceDependencyNames } from '../../apps/stack/scripts/utils/proc/workspace_dependencies.mjs';
import { resolveBuiltInPromptsPaths } from '../generateBuiltInPrompts.mjs';
import { validateReleaseNotesStructure, RELEASE_NOTES_SOURCE_PATH } from '../pipeline/release/release-notes/project-release-notes.mjs';
import { projectSourceSuiteReuse } from '../pipeline/release/source-suite-evidence.mjs';
import { resolveOrdinaryAffectedLaneSelections } from '../pipeline/release/resolve-source-validation-plan.mjs';
import { CHANGELOG_BUNDLE_PATH } from '../pipeline/release/release-notes/changelog-sections.mjs';
import {
  CANONICAL_RELEASE_CI_WORKFLOW, DEFAULT_RELEASE_CI_LANES, HOTFIX_MINIMUM_CI_SELECTORS, readCanonicalCiEvidence, readClassifierLaneGroups,
  runGh, validateCiLaneSummary, verifyCanonicalCiEvidence,
} from '../pipeline/release/verify-existing-ci.mjs';

const SHA = /^[0-9a-f]{40}$/u;
const repoRootForInputs = fileURLToPath(new URL('../..', import.meta.url));
const generatedPaths = new Set([
  ...Object.values(KEYBOARD_REFERENCE_INPUTS), KEYBOARD_REFERENCE_OUTPUT, ...Object.values(resolveBuiltInPromptsPaths()),
].map(file => relative(repoRootForInputs, file).split(sep).join('/')));

// Narrow outputs of bump-version.mjs and npm/set-preview-versions.mjs, not a
// package.json exemption. Dependency, script, native and runtime fields stay source.
const MATERIALIZED_VERSION_FILES = new Set([
  'apps/ui/package.json', 'apps/cli/package.json', 'apps/server/package.json',
  'apps/website/package.json', 'apps/stack/package.json', 'packages/relay-server/package.json',
  'apps/ui/src-tauri/tauri.conf.json',
]);

/** @param {{path: string; before: string; after: string}} input */
export function isReleaseMetadataOnlyChange({ path, before, after }) {
  if (path === RELEASE_NOTES_SOURCE_PATH) return true;
  if (!MATERIALIZED_VERSION_FILES.has(path)) return false;
  try {
    const previous = JSON.parse(before);
    const next = JSON.parse(after);
    if (!previous || !next || Array.isArray(previous) || Array.isArray(next)
      || typeof previous.version !== 'string' || !previous.version.trim()
      || typeof next.version !== 'string' || !next.version.trim()) return false;
    const { version: previousVersion, ...previousSource } = previous;
    const { version: nextVersion, ...nextSource } = next;
    return isDeepStrictEqual(previousSource, nextSource);
  } catch {
    return false;
  }
}

function listSuccessfulCanonicalPushRuns(repository, filters) {
  const query = new URLSearchParams({ event: 'push', status: 'success', per_page: '100', ...filters });
  const result = JSON.parse(runGh(['api', `repos/${repository}/actions/workflows/${CANONICAL_RELEASE_CI_WORKFLOW}/runs?${query}`, '--paginate', '--slurp']));
  return (Array.isArray(result) ? result : [result]).flatMap(page => page.workflow_runs ?? []);
}

/** @param {string} repoRoot @param {string} baseSha @param {string} sourceSha */
function readAncestorChanges(repoRoot, baseSha, sourceSha) {
  if (!SHA.test(baseSha) || /^0+$/u.test(baseSha) || !SHA.test(sourceSha) || baseSha === sourceSha) return null;
  const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', baseSha, sourceSha], { cwd: repoRoot, encoding: 'utf8' });
  if (ancestry.status !== 0) return null;
  const diff = spawnSync('git', ['diff', '--no-renames', '--name-only', '-z', baseSha, sourceSha], { cwd: repoRoot, encoding: 'utf8', maxBuffer: Infinity });
  if (diff.error || diff.status !== 0) return null;
  return diff.stdout.split('\0').filter(Boolean);
}

/**
 * The shortcut covers approved notes and materialized version fields only.
 * Exact-head CI still owns projections and versioned production build validation.
 * Missing baseline evidence leaves the ordinary complete push lane selection in force.
 * @param {{repoRoot: string; repository: string; sourceBranch: string; baseSha: string; sourceSha: string}} input
 */
export async function resolveNotesOnlySourceCi(input) {
  const broad = { notesOnly: false, baseSha: '', baseRunId: '' };
  const paths = readAncestorChanges(input.repoRoot, input.baseSha, input.sourceSha);
  if (!paths?.length) return broad;
  try {
    for (const path of paths) {
      if (path === RELEASE_NOTES_SOURCE_PATH) continue;
      if (!isReleaseMetadataOnlyChange({
        path,
        before: readSourceText(input.repoRoot, input.baseSha, path),
        after: readSourceText(input.repoRoot, input.sourceSha, path),
      })) return broad;
    }
    if (paths.includes('apps/ui/src-tauri/tauri.conf.json')) {
      const tauri = JSON.parse(readSourceText(input.repoRoot, input.sourceSha, 'apps/ui/src-tauri/tauri.conf.json'));
      const ui = JSON.parse(readSourceText(input.repoRoot, input.sourceSha, 'apps/ui/package.json'));
      if (tauri.version !== ui.version) return broad;
    }
  } catch {
    // Missing/removed manifests cannot establish unchanged executable source.
    return broad;
  }
  const changelog = readSourceText(input.repoRoot, input.sourceSha, RELEASE_NOTES_SOURCE_PATH);
  const releaseIds = [...changelog.matchAll(/^## Release ([a-z0-9][a-z0-9._-]*) - \d{4}-\d{2}-\d{2}$/gmu)].map((match) => match[1]);
  if (releaseIds.length === 0) throw new Error('Notes-only source has no canonical release-note section');
  const ui = JSON.parse(readSourceText(input.repoRoot, input.sourceSha, 'apps/ui/package.json'));
  for (const releaseId of releaseIds) validateReleaseNotesStructure(changelog, { releaseId, sourceSha: input.sourceSha, componentVersions: { ui: ui.version } });
  try {
    for (const baseline of listSuccessfulCanonicalPushRuns(input.repository, { head_sha: input.baseSha })) {
      const baseRunId = String(baseline.id);
      try {
        await verifyCanonicalCiEvidence({ repository: input.repository, sourceSha: input.baseSha, sourceBranch: input.sourceBranch, runId: baseRunId, requiredLanes: [...DEFAULT_RELEASE_CI_LANES], allowNotesOnly: false });
        return { notesOnly: true, baseSha: input.baseSha, baseRunId };
      } catch (error) {
        process.stderr.write(`Full notes baseline unavailable in run ${baseRunId}: ${error.message}\n`);
      }
    }
  } catch (error) {
    process.stderr.write(`Notes-only CI unavailable: ${error.message}\n`);
  }
  return broad;
}

/**
 * Like metadata CI reuse, this selects the immediate parent as its baseline.
 * Only release-channel control and flat release tests qualify; the caller must
 * rerun release contracts plus the pipeline workflow-install contract before
 * projecting success. Other workflow inputs retain the complete source suite.
 * @param {{repoRoot: string; repository: string; sourceBranch: string; sourceSha: string; sourceProfile: string}} input
 */
export async function resolveControlOnlySourceContracts(input) {
  const unavailable = { source_contracts_preview: '', source_contracts_production: '', baseSha: '', baseRunId: '' };
  if (!SHA.test(input.sourceSha)) return unavailable;
  const parent = spawnSync('git', ['rev-parse', input.sourceSha + '^'], { cwd: input.repoRoot, encoding: 'utf8' });
  if (parent.status !== 0) return unavailable;
  const baseSha = parent.stdout.trim();
  const changes = readAncestorChanges(input.repoRoot, baseSha, input.sourceSha);
  if (!changes?.length || changes.some(path =>
    !/^scripts\/release\/[^/]+\.test\.mjs$/u.test(path))) return unavailable;
  try {
    for (const run of listSuccessfulCanonicalPushRuns(input.repository, { head_sha: baseSha })) {
      if (run.head_sha !== baseSha) continue;
      try {
        const expected = { repository: input.repository, sourceBranch: input.sourceBranch,
          sourceSha: run.head_sha, runId: String(run.id), requiredLanes: ['release-contracts'], requireRan: true };
        const { summary } = await readCanonicalCiEvidence(expected, run);
        validateCiLaneSummary(summary, expected);
        const proof = projectSourceSuiteReuse(summary, { ...expected, profile: input.sourceProfile });
        if (proof.source_contracts_preview !== 'success' && proof.source_contracts_production !== 'success') continue;
        process.stderr.write('Reusing parent source contracts from CI run ' + run.id + ' at ' + baseSha + '; refresh control contracts before consuming.\n');
        return { source_contracts_preview: proof.source_contracts_preview, source_contracts_production: proof.source_contracts_production, baseSha: run.head_sha, baseRunId: String(run.id) };
      } catch (error) {
        process.stderr.write('Control-only source proof unavailable: ' + (error instanceof Error ? error.message : String(error)) + '\n');
      }
    }
  } catch (error) {
    process.stderr.write('Control-only source proof unavailable: ' + (error instanceof Error ? error.message : String(error)) + '\n');
  }
  return unavailable;
}

/**
 * Fail closed for changed paths that the source-CI lane filters do not own.
 * Documentation is the only intentionally lane-less category; any other
 * unmatched path selects the broad source suite so a new executable source
 * location cannot silently receive a successful CI attestation.
 *
 * @param {{ changedPaths: string[]; classifiedPaths: string[]; documentationPaths: string[] }} input
 */
export function findUnmatchedSourcePaths({ changedPaths, classifiedPaths, documentationPaths }) {
  const known = new Set([...classifiedPaths, ...documentationPaths]);
  return [...new Set(changedPaths)].filter((path) => !known.has(path)).sort();
}

/**
 * @typedef {{ directory: string; name: string; dependencies: string[] }} WorkspaceManifest
 */

/**
 * Resolve product impact from the actual workspace dependency graph instead of
 * duplicating package-to-consumer guesses in workflow YAML.
 *
 * @param {{ changedPaths: string[]; manifests: WorkspaceManifest[] }} input
 */
export function resolveWorkspaceSourceImpacts({ changedPaths, manifests }) {
  const normalizedManifests = manifests
    .map((manifest) => ({
      ...manifest,
      directory: manifest.directory.replaceAll('\\', '/').replace(/\/$/, ''),
    }))
    .sort((left, right) => right.directory.length - left.directory.length);
  const manifestByName = new Map(normalizedManifests.map((manifest) => [manifest.name, manifest]));
  const changedWorkspaceNames = new Set();
  const unknownWorkspacePaths = [];
  let sharedPackages = false;

  for (const rawPath of changedPaths) {
    const path = rawPath.replaceAll('\\', '/').replace(/^\.\//, '');
    const owner = normalizedManifests.find((manifest) => path === manifest.directory || path.startsWith(`${manifest.directory}/`));
    if (owner) {
      changedWorkspaceNames.add(owner.name);
      if (owner.directory.startsWith('packages/') || owner.directory === 'apps/bootstrap') sharedPackages = true;
      continue;
    }
    if (path.startsWith('packages/') || path.startsWith('apps/')) unknownWorkspacePaths.push(path);
  }

  /** @param {string} rootName */
  const productDependsOnChange = (rootName) => {
    const pending = [rootName];
    const visited = new Set();
    while (pending.length > 0) {
      const name = pending.pop();
      if (!name || visited.has(name)) continue;
      visited.add(name);
      if (changedWorkspaceNames.has(name)) return true;
      const manifest = manifestByName.get(name);
      if (!manifest) continue;
      for (const dependency of manifest.dependencies) {
        if (manifestByName.has(dependency)) pending.push(dependency);
      }
    }
    return false;
  };

  return {
    ui: productDependsOnChange('@happier-dev/app'),
    server: productDependsOnChange('@happier-dev/server'),
    cli: productDependsOnChange('@happier-dev/cli'),
    stack: productDependsOnChange('@happier-dev/stack'),
    tests: productDependsOnChange('@happier-dev/tests'),
    sharedPackages,
    unknownWorkspacePaths: [...new Set(unknownWorkspacePaths)].sort(),
  };
}

/** @param {string} repoRoot @param {string} sourceSha */
export function readFirstParentAncestors(repoRoot, sourceSha) {
  if (!SHA.test(sourceSha)) return [];
  const history = spawnSync('git', ['rev-list', '--first-parent', sourceSha], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: Infinity,
  });
  return history.status === 0 ? history.stdout.trim().split('\n').slice(1) : [];
}

/** @param {string} repoRoot @param {string} sourceSha @param {string} path */
function readSourceText(repoRoot, sourceSha, path) {
  const blob = spawnSync('git', ['show', `${sourceSha}:${path}`], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: Infinity,
  });
  if (blob.status !== 0) throw new Error(`Cannot read ${path} at ${sourceSha}`);
  return blob.stdout;
}

const documentationPath = /^(?:docs|apps\/docs\/content\/docs)\/.+\.mdx?$/u;
// Reuse proof only for known source trees. Workspace, build, generated and
// policy inputs (including alongside source) keep the ordinary full lane set.
// No unit suite imports an end-to-end suite file. Some import the shared helpers beside them (packages/tests/src).
const productSourcePath = /^(?:apps\/(?:ui\/sources|cli\/src|server\/sources)|packages\/(?!tests\/)[^/]+\/src|packages\/tests\/suites)\/.+\.(?:tsx?|jsx?|mjs|cjs)$/u;
const forcedSourceInput = /(?:^|\/)(?:[^/]*\.generated\.[^/]+|[^/]*[Cc]onfig\.[^/]+|AGENTS\.md|CLAUDE\.md)$/u;

/**
 * Shared by the push planner and the verifier checking the artifact's exact Git range.
 * @param {{repoRoot: string; baseSha: string; sourceSha: string}} input
 */
export async function resolveAffectedSourceRange({ repoRoot, baseSha, sourceSha }) {
  const paths = readAncestorChanges(repoRoot, baseSha, sourceSha);
  if (!paths) return null;
  if (paths.some(path => forcedSourceInput.test(path) || generatedPaths.has(path)
    || path === RELEASE_NOTES_SOURCE_PATH || path === CHANGELOG_BUNDLE_PATH
    || !documentationPath.test(path) && !productSourcePath.test(path))) return null;

  const sources = paths.filter(path => !documentationPath.test(path));
  const impacts = resolveWorkspaceSourceImpacts({ changedPaths: sources, manifests: await loadWorkspaceManifests(repoRoot, sourceSha) });
  if (impacts.unknownWorkspacePaths.length > 0) return null;
  const { selected, runUiE2e } = resolveOrdinaryAffectedLaneSelections(impacts, sources.length > 0);
  const groups = readClassifierLaneGroups();
  const inherited = Object.entries(selected).filter(([, run]) => !run).flatMap(([key]) => groups[key]).sort();
  return { selected, inherited, runUiE2e };
}

/**
 * Pick the nearest first-parent run that executed every lane we would omit.
 * @param {{repoRoot: string; repository: string; sourceSha: string; sourceBranch: string; beforeSha: string}} input
 */
export async function resolveAffectedPushCi({ repoRoot, repository, sourceSha, sourceBranch, beforeSha }) {
  if (sourceBranch !== 'dev' || !SHA.test(sourceSha)) return null;
  try {
    // Materialization is a property of the push, even if an older tested tree
    // happens to contain identical release metadata.
    const pushed = readAncestorChanges(repoRoot, beforeSha, sourceSha);
    if (!pushed || pushed.some(path => path === RELEASE_NOTES_SOURCE_PATH || path === CHANGELOG_BUNDLE_PATH
      || MATERIALIZED_VERSION_FILES.has(path))) return null;
    const ancestors = readFirstParentAncestors(repoRoot, sourceSha);
    const runsBySha = Map.groupBy(listSuccessfulCanonicalPushRuns(repository, { branch: sourceBranch }), run => run.head_sha);
    for (const baseSha of ancestors) {
      const runs = runsBySha.get(baseSha);
      if (!runs) continue;
      const plan = await resolveAffectedSourceRange({ repoRoot, baseSha, sourceSha });
      if (!plan?.inherited.length) return null;
      for (const run of runs) {
        const runId = String(run.id);
        const expected = { repository, sourceBranch, sourceSha: baseSha, runId };
        try {
          const { summary } = await readCanonicalCiEvidence(expected, run);
          validateCiLaneSummary(summary, {
            ...expected, requiredLanes: ['ci_plan', 'trusted_ref_guard', ...plan.inherited],
            allowNotesOnly: false, requireRan: true,
          });
          return { ...plan, base: { sha: baseSha, runId } };
        } catch (error) {
          process.stderr.write(`Affected CI baseline run ${runId} unavailable: ${error.message}\n`);
        }
      }
    }
  } catch (error) {
    process.stderr.write(`Affected CI proof unavailable; selecting full ordinary CI: ${error.message}\n`);
  }
  return null;
}

/** @param {string} repoRoot @param {string} [sourceSha] */
async function loadWorkspaceManifests(repoRoot, sourceSha) {
  const readManifest = async path => JSON.parse(sourceSha ? readSourceText(repoRoot, sourceSha, path) : await readFile(resolve(repoRoot, path), 'utf8'));
  const rootPackage = await readManifest('package.json');
  const workspaceDirectories = Array.isArray(rootPackage.workspaces)
    ? rootPackage.workspaces
    : rootPackage.workspaces?.packages;
  if (!Array.isArray(workspaceDirectories) || workspaceDirectories.some((directory) => typeof directory !== 'string')) {
    throw new Error('package.json workspaces.packages must be an array of explicit workspace directories');
  }
  const workspaces = await Promise.all(workspaceDirectories.map(async (directory) => {
    const manifest = await readManifest(`${directory}/package.json`);
    if (typeof manifest.name !== 'string' || !manifest.name) throw new Error(`${directory}/package.json must define a workspace name`);
    return { directory, manifest };
  }));
  const workspacePackageNames = new Set(workspaces.map(({ manifest }) => manifest.name));
  return workspaces.map(({ directory, manifest }) => ({
    directory,
    name: manifest.name,
    dependencies: collectInternalWorkspaceDependencyNames(manifest, manifest.name, { workspacePackageNames }),
  }));
}

/** @param {string | undefined} raw @param {string} label */
function parsePathList(raw, label) {
  if (!raw) return [];
  const value = JSON.parse(raw);
  if (!Array.isArray(value) || value.some((path) => typeof path !== 'string')) {
    throw new Error(`${label} must be a JSON array of paths`);
  }
  return value;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: { 'github-output': { type: 'string', default: '' }, 'notes-only': { type: 'boolean', default: false }, 'affected-push': { type: 'boolean', default: false } },
    allowPositionals: false,
  });
  if (values['affected-push']) {
    const plan = await resolveAffectedPushCi({
      repoRoot: process.cwd(), repository: String(env.GITHUB_REPOSITORY ?? ''),
      sourceSha: String(env.CI_SOURCE_SHA ?? ''), sourceBranch: String(env.CI_SOURCE_BRANCH ?? ''),
      beforeSha: String(env.CI_BASE_SHA ?? ''),
    });
    if (!plan) return null;
    const output = [
      `affected_base_sha=${plan.base.sha}`,
      `affected_base_run_id=${plan.base.runId}`,
      `inherited_lanes=${JSON.stringify(plan.inherited)}`,
      `run_ui_e2e=${plan.runUiE2e}`,
      ...Object.entries(plan.selected).map(([key, run]) => `${key}=${run}`),
      '',
    ].join('\n');
    if (values['github-output']) await appendFile(String(values['github-output']), output, 'utf8');
    else process.stdout.write(output);
    return plan;
  }
  if (values['notes-only']) {
    const result = await resolveNotesOnlySourceCi({ repoRoot: process.cwd(), repository: String(env.GITHUB_REPOSITORY ?? ''), sourceBranch: String(env.CI_SOURCE_BRANCH ?? ''), sourceSha: String(env.CI_SOURCE_SHA ?? ''), baseSha: String(env.CI_BASE_SHA ?? '') });
    const output = `notes_only=${result.notesOnly}\nnotes_base_sha=${result.baseSha}\nnotes_base_run_id=${result.baseRunId}\n`;
    if (values['github-output']) await appendFile(String(values['github-output']), output, 'utf8');
    else process.stdout.write(output);
    return result;
  }
  const changedPaths = parsePathList(env.CHANGED_PATHS_JSON, 'CHANGED_PATHS_JSON');
  const documentationPaths = parsePathList(env.DOCUMENTATION_PATHS_JSON, 'DOCUMENTATION_PATHS_JSON');
  const classifiedPaths = Object.entries(env)
    .filter(([key]) => key.startsWith('CLASSIFIED_PATHS_'))
    .flatMap(([key, raw]) => parsePathList(raw, key));
  const repoRoot = process.cwd();
  const manifests = await loadWorkspaceManifests(repoRoot);
  const keyboardReferenceInputs = new Set(
    Object.values(KEYBOARD_REFERENCE_INPUTS).map((file) => relative(repoRoot, file).split(sep).join('/')),
  );
  const changedKeyboardReferenceInputs = changedPaths.filter((path) => keyboardReferenceInputs.has(path));
  const unmatchedPaths = findUnmatchedSourcePaths({
    changedPaths,
    classifiedPaths: [...classifiedPaths, ...changedKeyboardReferenceInputs],
    documentationPaths,
  });
  const workspaceImpacts = resolveWorkspaceSourceImpacts({ changedPaths, manifests });
  const cliServerImpacted = workspaceImpacts.cli || workspaceImpacts.server;
  const coreHarnessImpacted = cliServerImpacted || workspaceImpacts.tests;
  const e2eSelections = {
    run_cli_daemon_e2e: cliServerImpacted,
    run_e2e_core: coreHarnessImpacted,
    run_ui_e2e: coreHarnessImpacted || workspaceImpacts.ui,
  };
  const hotfixSelections = env.CI_PUSH_BRANCH?.startsWith('hotfix/')
    ? HOTFIX_MINIMUM_CI_SELECTORS : [];
  const failClosedPaths = [...new Set([
    ...unmatchedPaths,
    ...workspaceImpacts.unknownWorkspacePaths,
  ])].sort();
  const output = [
    `all=${failClosedPaths.length > 0}`,
    `ui=${workspaceImpacts.ui}`,
    `docs_keyboard_reference=${changedKeyboardReferenceInputs.length > 0}`,
    `server=${workspaceImpacts.server}`,
    `cli=${workspaceImpacts.cli}`,
    `cli_only=${changedPaths.length > 0 && changedPaths.every((path) => path.startsWith('apps/cli/'))}`,
    `stack=${workspaceImpacts.stack}`,
    `shared_packages=${workspaceImpacts.sharedPackages}`,
    ...Object.entries({
      ...e2eSelections,
      ...Object.fromEntries(hotfixSelections.map(selector => [selector, true])),
    }).map(([selector, run]) => `${selector}=${run}`),
    `unmatched_paths=${JSON.stringify(failClosedPaths)}`,
    '',
  ].join('\n');
  const githubOutput = String(values['github-output'] ?? '').trim();
  if (githubOutput) await appendFile(githubOutput, output, 'utf8');
  else process.stdout.write(output);
  return failClosedPaths;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
