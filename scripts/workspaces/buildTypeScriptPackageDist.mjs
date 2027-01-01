#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  chmod,
  cp,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { createDistTypeScriptProjectConfig, DIST_TEST_EXCLUDES } from './distTypeScriptProjectConfig.mjs';
export { createDistTypeScriptProjectConfig } from './distTypeScriptProjectConfig.mjs';
import { exitWithCommandResult, runCaptureResult, runCommand } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { runWorkspaceBuildAdmission } from '../../apps/stack/scripts/utils/proc/workspace_build_admission.mjs';

import { assertNoMissingLocalImports } from './distLocalImports.mjs';
import { copyDirectoryContents } from './copyDirectoryContents.mjs';
import { pruneRetiredCompilerOutputs, readTypeScriptBuildInputFileNames } from './pruneRetiredCompilerOutputs.mjs';
export { readTypeScriptBuildInputFileNames } from './pruneRetiredCompilerOutputs.mjs';
import {
  WORKSPACE_PACKAGE_BUILD_INPUT_RECORD,
  collectPackageBuildOutputTargets,
  isLocalPackageBuildOutputTarget,
  resolvePackageBuildOutputTargetMatches,
  resolvePackageBuildOutputTargetPath,
} from './packageBuildOutputTargets.mjs';
import { resolvePnpmCommandInvocation } from './execPnpmCommand.mjs';
import { withWorkspaceOutputScriptArgs } from './workspaceOutputScriptArgs.mjs';
import { resolveTypeScriptCliInvocation } from './resolveTypeScriptCliInvocation.mjs';
import { summarizeTypeScriptDiagnostics } from './typeScriptDiagnostics.mjs';
import { resolveTypeScriptProjectPathFromArgs } from './prepareTypeScriptProjectBuild.mjs';
import { resolveWorkspaceBuildMode, resolveWorkspaceTypeScriptCompilerArgs, WORKSPACE_DIST_CHECK_ONLY_ENV } from './workspaceChildBuildEnv.mjs';
import { callerHoldsWorkspaceBundleLock, withWorkspaceBundleLock } from './workspaceBundleLock.mjs';
import { resolveWorkspacePackageBuildLockPath } from './workspacePackageBuildLock.mjs';
import {
  createWorkspaceLockLeaseValue,
  parseWorkspaceLockLeaseValue,
} from '../../packages/cli-common/workspaceLockLease.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STAGED_OUTPUT_SCRIPT_FLAG = '--happier-staged-output-script';
const DIST_BUILD_WORKER_FLAG = '--happier-dist-build-worker';
const DIST_BUILD_RESULT_PREFIX = '\u001ehappier-dist-build-result:';
const PERSISTENT_COMPILER_WORK_DIR_NAME = '.happier';
const PERSISTENT_COMPILER_WORK_SUBDIR = 'typescript-package-build';
const DIST_PROJECT_FILE = 'tsconfig.dist.json';

function rand() {
  return Math.random().toString(16).slice(2);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function collectBinTargets(packageJson) {
  const bin = packageJson?.bin;
  const targets = [];
  if (typeof bin === 'string' && bin.trim()) {
    targets.push(bin.trim());
  } else if (bin && typeof bin === 'object') {
    for (const value of Object.values(bin)) {
      if (typeof value === 'string' && value.trim()) {
        targets.push(value.trim());
      }
    }
  }
  return [...new Set(targets)];
}

// tsc writes emitted files as 0644, stripping the executable bit from `bin`
// entry points (the shebang is preserved, the +x is not). npm restores it when
// installing a published/packed package, but a `file:` dependency links
// straight at this dist tree, so an un-chmod'd bin fails with "Permission
// denied" for local-development consumers (e.g. scaffolded plugins running
// `happier-plugin-build-ui`). Mark declared bin targets executable so both the
// packed and the file: install paths agree.
async function markBinTargetsExecutable({ packageDir, outputDir, packageJson }) {
  for (const target of collectBinTargets(packageJson)) {
    const path = resolvePackageBuildOutputTargetPath({ packageDir, outputDir, target });
    try {
      const info = await stat(path);
      await chmod(path, info.mode | 0o111);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
}

function collectMissingStagedExportTargets({ packageDir, outputDir, packageJson }) {
  return collectPackageBuildOutputTargets(packageJson)
    .filter(isLocalPackageBuildOutputTarget)
    .filter((target) => resolvePackageBuildOutputTargetMatches({
      packageDir,
      outputDir,
      target,
    }).length === 0)
    .map((target) => ({ target }));
}

function verifyStagedExportTargets({ packageDir, outputDir, packageJson }) {
  const missing = collectMissingStagedExportTargets({ packageDir, outputDir, packageJson });

  if (missing.length === 0) return;

  throw new Error(
    `Staged TypeScript package build is missing declared package export files:\n` +
      missing.map(({ target }) => `- ${target}`).join('\n'),
  );
}

async function verifyStagedRuntimeImportClosure({ packageDir, outputDir, packageJson }) {
  const entryTargets = collectPackageBuildOutputTargets(packageJson)
    .filter(isLocalPackageBuildOutputTarget)
    .filter((target) => !target.includes('*'))
    .filter((target) => /\.(?:mjs|cjs|js)$/.test(target));

  await assertNoMissingLocalImports({
    distDir: outputDir,
    entryPaths: entryTargets.map(target => resolvePackageBuildOutputTargetPath({ packageDir, outputDir, target })),
    label: `${packageJson?.name ?? packageDir} staged dist build`,
  });
}

function parseBuildArgs(args) {
  const compilerArgs = [];
  const stagedOutputScripts = [];
  const values = Array.isArray(args) ? args : [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value !== STAGED_OUTPUT_SCRIPT_FLAG) {
      compilerArgs.push(value);
      continue;
    }

    const scriptName = String(values[index + 1] ?? '').trim();
    if (!scriptName) {
      throw new Error(`${STAGED_OUTPUT_SCRIPT_FLAG} requires a package script name`);
    }
    stagedOutputScripts.push(scriptName);
    index += 1;
  }
  return { compilerArgs, stagedOutputScripts: [...new Set(stagedOutputScripts)] };
}

function validateStagedOutputScripts({ packageJson, stagedOutputScripts }) {
  const scripts = packageJson?.scripts;
  for (const scriptName of stagedOutputScripts) {
    if (scriptName === 'build') {
      throw new Error(`${STAGED_OUTPUT_SCRIPT_FLAG} cannot invoke the package build script recursively`);
    }
    if (typeof scripts?.[scriptName] !== 'string' || !scripts[scriptName].trim()) {
      throw new Error(
        `${STAGED_OUTPUT_SCRIPT_FLAG} references missing package script "${scriptName}"`,
      );
    }
  }
}

async function runStagedOutputScripts({
  packageDir,
  stagedOutputScripts,
  env,
  stdio,
  runCommandImpl,
  resolvePnpmCommandInvocationImpl,
}) {
  for (const scriptName of stagedOutputScripts) {
    await withWorkspaceOutputScriptArgs({ packageDir, scriptName, env }, async (args, childEnv) => {
      const invocation = resolvePnpmCommandInvocationImpl(args, {
        npmExecPath: env.npm_execpath,
      });
      const result = await runCommandImpl(invocation.command, invocation.args, {
        ownedProcessGroup: true,
        cwd: packageDir,
        env: childEnv,
        stdio,
        ...(invocation.windowsVerbatimArguments
          ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments }
          : {}),
      });
      if (result?.error) throw result.error;
      if (result?.signal || (result?.status ?? 0) !== 0) {
        const error = new Error(
          `Staged package output script "${scriptName}" failed with code ${result?.status ?? 'unknown'}`,
        );
        error.exitCode = result?.status;
        error.signal = result?.signal;
        throw error;
      }
    });
  }
}

async function runChecked(command, args, options, runCommandImpl) {
  const result = await runCommandImpl(command, args, { ...options, ownedProcessGroup: true });
  assertTypeScriptBuildCommandSucceeded(result);
}

/** Without type checks only the text of a declaration can fail, and the compiler has written all JavaScript by then.
 * Returns what it said of such declarations. A syntax error or a compiler that did not finish still fails the build. */
export async function runUncheckedCompiler(command, args, { stdio, ...options }) {
  const { exitCode, signal, out, err } = await runCaptureResult(command, args, { ...options, ownedProcessGroup: true });
  if (stdio === 'inherit') { process.stdout.write(out); process.stderr.write(err); }
  const diagnostics = !signal && exitCode ? summarizeTypeScriptDiagnostics(`${out}\n${err}`) : null;
  if (!diagnostics) assertTypeScriptBuildCommandSucceeded({ status: exitCode ?? 1, signal });
  return diagnostics;
}

/** The compiler leaves out a declaration it could not write. The one published before serves until the source is repaired. */
export async function fillMissingDeclarations({ outputDir, publishedDir, packageName, diagnostics }) {
  if (!diagnostics) return;
  for (const path of await readdir(outputDir, { recursive: true })) {
    if (!path.endsWith('.js')) continue;
    const declaration = path.replace(/\.js$/u, '.d.ts');
    if (existsSync(join(outputDir, declaration))) continue;
    const published = join(publishedDir, declaration);
    await writeFile(join(outputDir, declaration), existsSync(published) ? await readFile(published) : 'export {};\n');
  }
  process.stderr.write(`[workspace-build] ${packageName}: undeclared; the JavaScript is new, ${diagnostics.errorCount} declarations could not be written: ${diagnostics.files.join(', ')}\n`);
}

export function assertTypeScriptBuildCommandSucceeded(result, label = 'TypeScript package build') {
  if (result?.error) throw result.error;
  if (result?.signal || (result?.status ?? 0) !== 0) {
    const outcome = result?.signal ? `signal ${result.signal}` : `code ${result?.status ?? 'unknown'}`;
    const error = new Error(`${label} failed with ${outcome}`);
    error.exitCode = result?.status;
    error.signal = result?.signal;
    throw error;
  }
}

async function replaceDistWithStagedBuild({ distDir, stagedDistDir, backupDir }) {
  let hadExisting = false;
  await rm(backupDir, { recursive: true, force: true });
  try {
    await rename(distDir, backupDir);
    hadExisting = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  try {
    await rename(stagedDistDir, distDir);
  } catch (error) {
    if (hadExisting) {
      await rename(backupDir, distDir).catch((restoreError) => {
        if (error && typeof error === 'object') {
          error.restoreError = restoreError;
        }
      });
    }
    throw error;
  }

  if (hadExisting) {
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
  }
}

function withOutputCompilerArgs(args, outputDir, tsBuildInfoFile) {
  return [
    ...args,
    '--outDir',
    outputDir,
    '--tsBuildInfoFile',
    tsBuildInfoFile,
  ];
}

export async function withDistProjectCompilerArgs(args, compilerWorkTree) {
  const { workDir } = compilerWorkTree;
  const distConfig = createDistTypeScriptProjectConfig(compilerWorkTree);
  const distProjectPath = join(workDir, DIST_PROJECT_FILE);
  const contents = `${JSON.stringify(distConfig, null, 2)}\n`;
  if (!existsSync(distProjectPath) || readFileSync(distProjectPath, 'utf8') !== contents) {
    await writeFile(distProjectPath, contents);
  }
  const compilerArgs = [];
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === '-p' || value === '--project') {
      index += 1;
    } else if (!value.startsWith('--project=')) {
      compilerArgs.push(value);
    }
  }
  // Declaration inference still constructs checkers under --noCheck. Keep
  // every dist emitter (including source author closures) within one checker
  // unless the caller sizes it explicitly; Protocol replicas dominate RSS.
  return [...compilerArgs,
    ...(compilerArgs.includes('--singleThreaded') ? [] : ['--singleThreaded']),
    '--project', distProjectPath];
}

function resolvePersistentCompilerWorkTree({ packageDir, compilerArgs, outputMode }) {
  const projectPath = resolveTypeScriptProjectPathFromArgs(compilerArgs, { cwd: packageDir })
    || join(packageDir, 'tsconfig.json');
  const cacheKey = createHash('sha256')
    .update(JSON.stringify({
      project: relative(packageDir, projectPath).replaceAll('\\', '/'),
      compilerArgs: compilerArgs.map((arg) => String(arg)),
      outputMode,
      exclude: DIST_TEST_EXCLUDES,
    }))
    .digest('hex')
    .slice(0, 20);
  const workDir = join(
    packageDir,
    PERSISTENT_COMPILER_WORK_DIR_NAME,
    PERSISTENT_COMPILER_WORK_SUBDIR,
    cacheKey,
  );
  return {
    workDir,
    outputDir: join(workDir, 'dist'),
    tsBuildInfoFile: join(workDir, '.tsbuildinfo'),
    projectPath,
    // Every capture has fresh config timestamps. Keep one completed project
    // per work tree and identify the authored config by its captured bytes.
    completedProject: outputMode === 'captured'
      ? join(workDir, `tsconfig.${createHash('sha256').update(readFileSync(projectPath)).digest('hex').slice(0, 20)}.json`)
      : null,
  };
}

function workspaceLockLeaseTargetsPath(lockPath, leaseValue) {
  const lease = parseWorkspaceLockLeaseValue(leaseValue);
  if (!lease) return false;
  const normalizedLockPath = parseWorkspaceLockLeaseValue(createWorkspaceLockLeaseValue({
    lockPath,
    ownerToken: 'path-comparison',
  }))?.path;
  return lease.path === normalizedLockPath;
}

function authenticatedPackageLockLease(lockPath, env) {
  const leases = JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES || '[]');
  if (!Array.isArray(leases)) throw new Error('Package dist worker requires inherited workspace leases');
  return [env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD, ...leases].find(value =>
    workspaceLockLeaseTargetsPath(lockPath, value) && callerHoldsWorkspaceBundleLock(lockPath, value));
}

function lockedCaptureSource(packageDir, packageJson, env) {
  const capture = env.HAPPIER_STACK_REPO_DIR;
  const source = env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR;
  if (!capture || !source || resolve(capture) === resolve(source) || !isDescendantPath(capture, packageDir)) return null;
  const sourcePackage = resolve(source, relative(capture, packageDir));
  const lock = resolveWorkspacePackageBuildLockPath(sourcePackage, packageJson);
  return authenticatedPackageLockLease(lock, env) ? sourcePackage : null;
}

async function runAdmittedPackageDistBuild({ packageDir, args, env, stdio, lockPath, errorLabel }) {
  // The finite self-worker returns the public API's result over payload stdout.
  // Forward compiler output while keeping that final private frame invisible.
  const decoder = new StringDecoder('utf8');
  let pending = '', resultFrame = null;
  const consume = text => {
    pending += text;
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, end + 1);
      pending = pending.slice(end + 1);
      const marker = line.indexOf(DIST_BUILD_RESULT_PREFIX);
      if (marker !== -1) resultFrame = line.slice(marker + DIST_BUILD_RESULT_PREFIX.length).trim();
      if (stdio === 'inherit') process.stdout.write(marker === -1 ? line : line.slice(0, marker));
    }
  };
  const result = await runWorkspaceBuildAdmission({
    command: process.execPath,
    args: [fileURLToPath(import.meta.url), DIST_BUILD_WORKER_FLAG, JSON.stringify({ args, stdio })],
    locks: [{ path: lockPath, errorLabel }], cwd: packageDir, env,
    stdio: [stdio === 'ignore' ? 'ignore' : 'inherit', 'pipe', 'pipe'],
    onStdout: chunk => consume(decoder.write(chunk)),
    onStderr: chunk => { if (stdio === 'inherit') process.stderr.write(chunk); },
  });
  consume(decoder.end());
  if (stdio === 'inherit' && pending) process.stdout.write(pending);
  if (result.error) throw result.error;
  if (result.signal || result.status !== 0) {
    const error = new Error(`TypeScript package build failed with code ${result.status ?? 'unknown'}${result.stderr ? `\n${result.stderr}` : ''}`);
    error.exitCode = result.status;
    error.signal = result.signal;
    throw error;
  }
  if (resultFrame === null) throw new Error('Package dist worker completed without its build result');
  const buildResult = JSON.parse(resultFrame);
  if (!buildResult || typeof buildResult.outputDir !== 'string' || typeof buildResult.promoted !== 'boolean') {
    throw new Error('Package dist worker returned an invalid build result');
  }
  return buildResult;
}

async function createIsolatedCompilerWorkTree(compilerWorkTree) {
  // A staged build that does not hold this package's lock owns an ephemeral
  // compiler cache. Keep it outside the package tree: Metro watches workspace
  // package roots in stack runs and can otherwise retain a watcher while this
  // build's mandatory cleanup removes the isolated directory.
  const workDir = await mkdtemp(join(tmpdir(), 'happier-typescript-package-build-'));
  return {
    ...compilerWorkTree,
    workDir,
    outputDir: join(workDir, 'dist'),
    tsBuildInfoFile: join(workDir, '.tsbuildinfo'),
  };
}

function isDescendantPath(parentPath, candidatePath) {
  const relation = relative(parentPath, candidatePath);
  return relation === '' || (
    relation !== '..'
    && !relation.startsWith(`..${sep}`)
    && !isAbsolute(relation)
  );
}

function compilerCacheNeedsReset({
  packageDir,
  packageJson,
  projectPath,
  compilerOutputDir,
  tsBuildInfoFile,
  completedProject,
}) {
  if (!existsSync(tsBuildInfoFile)) {
    return existsSync(compilerOutputDir);
  }
  if (!existsSync(compilerOutputDir)) return true;
  // Concrete declared targets must be present for a build-info cache to be
  // reusable. Wildcards can be owned by a later staged producer (for example,
  // plugin UI artifacts), so their final completeness remains the verifier's
  // responsibility after all producers have run.
  if (collectMissingStagedExportTargets({
    packageDir,
    outputDir: compilerOutputDir,
    packageJson,
  }).some(({ target }) => !target.includes('*'))) {
    return true;
  }

  try {
    if (completedProject) {
      // A killed emitter can leave new JS beside its previous build info.
      // The generated project remains in progress until pruning finishes.
      if (!existsSync(completedProject) || existsSync(join(dirname(completedProject), DIST_PROJECT_FILE))) return true;
    } else {
      const project = statSync(projectPath, { bigint: true });
      const cache = statSync(tsBuildInfoFile, { bigint: true });
      const projectChangedAt = project.ctimeNs > project.mtimeNs ? project.ctimeNs : project.mtimeNs;
      const cacheChangedAt = cache.ctimeNs > cache.mtimeNs ? cache.ctimeNs : cache.mtimeNs;
      if (projectChangedAt > cacheChangedAt) return true;
    }
    readTypeScriptBuildInputFileNames(tsBuildInfoFile);
  } catch {
    return true;
  }
  return false;
}

async function preparePersistentCompilerWorkTree(compilerWorkTree, { packageDir, packageJson }) {
  if (compilerCacheNeedsReset({
    packageDir,
    packageJson,
    projectPath: compilerWorkTree.projectPath,
    compilerOutputDir: compilerWorkTree.outputDir,
    tsBuildInfoFile: compilerWorkTree.tsBuildInfoFile,
    completedProject: compilerWorkTree.completedProject,
  })) {
    await rm(compilerWorkTree.workDir, { recursive: true, force: true });
  }
  await mkdir(compilerWorkTree.outputDir, { recursive: true });
}

async function rewritePromotedTypeScriptSourceMap({
  compilerMapPath,
  promotedMapPath,
  finalMapPath,
  packageDir,
  packageRealPath,
}) {
  let sourceMap;
  try {
    sourceMap = JSON.parse(await readFile(promotedMapPath, 'utf8'));
  } catch (error) {
    throw new Error(
      `TypeScript emitted an invalid source map at ${relative(packageDir, compilerMapPath)}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!sourceMap || typeof sourceMap !== 'object' || Array.isArray(sourceMap)) {
    throw new Error(
      `TypeScript emitted a non-object source map at ${relative(packageDir, compilerMapPath)}`,
    );
  }
  if (!Array.isArray(sourceMap.sources)) return;

  const sourceRoot = typeof sourceMap.sourceRoot === 'string' ? sourceMap.sourceRoot : '';
  const sources = [];
  const sourcesContent = [];
  for (const source of sourceMap.sources) {
    if (typeof source !== 'string') {
      throw new Error(
        `TypeScript emitted a non-string source-map source at ${relative(packageDir, compilerMapPath)}`,
      );
    }
    // TypeScript emits a file URL when no relative path exists, as for a
    // Windows temp outDir on a different drive than the package.
    const sourcePath = /^file:/i.test(source)
      ? fileURLToPath(source)
      : resolve(dirname(compilerMapPath), sourceRoot, source);
    let sourceRealPath;
    try {
      sourceRealPath = await realpath(sourcePath);
    } catch (error) {
      throw new Error(
        `TypeScript source map references an unreadable source at ${relative(packageDir, compilerMapPath)}: ${source}`,
        { cause: error },
      );
    }
    if (!isDescendantPath(packageRealPath, sourceRealPath)) {
      throw new Error(
        `TypeScript emitted a source map that escapes its package at ${relative(packageDir, compilerMapPath)}: ${source}`,
      );
    }

    let sourceContents;
    try {
      sourceContents = await readFile(sourceRealPath, 'utf8');
    } catch (error) {
      throw new Error(
        `TypeScript source map references an unreadable source at ${relative(packageDir, compilerMapPath)}: ${source}`,
        { cause: error },
      );
    }
    const packageRelativeSourcePath = relative(packageRealPath, sourceRealPath);
    const logicalSourcePath = join(packageDir, packageRelativeSourcePath);
    sources.push(relative(dirname(finalMapPath), logicalSourcePath).replaceAll('\\', '/'));
    sourcesContent.push(sourceContents);
  }

  sourceMap.sources = sources;
  sourceMap.sourcesContent = sourcesContent;
  delete sourceMap.sourceRoot;
  await writeFile(promotedMapPath, JSON.stringify(sourceMap), 'utf8');
}

async function rewritePromotedTypeScriptSourceMaps({
  compilerOutputDir,
  promotedOutputDir,
  finalOutputDir,
  packageDir,
  packageRealPath = null,
  relativeDir = '',
}) {
  const resolvedPackageRealPath = packageRealPath ?? await realpath(packageDir);
  const compilerDir = join(compilerOutputDir, relativeDir);
  for (const entry of await readdir(compilerDir, { withFileTypes: true })) {
    const relativePath = join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      await rewritePromotedTypeScriptSourceMaps({
        compilerOutputDir,
        promotedOutputDir,
        finalOutputDir,
        packageDir,
        packageRealPath: resolvedPackageRealPath,
        relativeDir: relativePath,
      });
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.map')) continue;

    await rewritePromotedTypeScriptSourceMap({
      compilerMapPath: join(compilerOutputDir, relativePath),
      promotedMapPath: join(promotedOutputDir, relativePath),
      finalMapPath: join(finalOutputDir, relativePath),
      packageDir,
      packageRealPath: resolvedPackageRealPath,
    });
  }
}

async function directoryTreesMatch(leftDir, rightDir, atDistRoot = true) {
  let leftEntries;
  let rightEntries;
  try {
    [leftEntries, rightEntries] = await Promise.all([
      readdir(leftDir, { withFileTypes: true }),
      readdir(rightDir, { withFileTypes: true }),
    ]);
  } catch {
    return false;
  }

  if (atDistRoot) {
    // The package admission owner, not the compiler, writes this receipt.
    // Identical emitted bytes must retain it; its owner still checks source
    // and dependency currentness. Any changed emitted tree replaces dist and
    // drops the old receipt as before. Nested files remain ordinary output.
    const isCompilerOutput = (entry) => entry.name !== WORKSPACE_PACKAGE_BUILD_INPUT_RECORD || !entry.isFile();
    leftEntries = leftEntries.filter(isCompilerOutput);
    rightEntries = rightEntries.filter(isCompilerOutput);
  }

  leftEntries.sort((left, right) => left.name.localeCompare(right.name));
  rightEntries.sort((left, right) => left.name.localeCompare(right.name));
  if (leftEntries.length !== rightEntries.length) return false;

  for (let index = 0; index < leftEntries.length; index += 1) {
    const leftEntry = leftEntries[index];
    const rightEntry = rightEntries[index];
    if (leftEntry.name !== rightEntry.name) return false;

    const leftPath = join(leftDir, leftEntry.name);
    const rightPath = join(rightDir, rightEntry.name);
    const [leftInfo, rightInfo] = await Promise.all([lstat(leftPath), lstat(rightPath)]);
    if ((leftInfo.mode & 0o777) !== (rightInfo.mode & 0o777)) return false;

    if (leftInfo.isDirectory() && rightInfo.isDirectory()) {
      if (!await directoryTreesMatch(leftPath, rightPath, false)) return false;
      continue;
    }
    if (leftInfo.isFile() && rightInfo.isFile()) {
      if (leftInfo.size !== rightInfo.size) return false;
      const [leftContents, rightContents] = await Promise.all([readFile(leftPath), readFile(rightPath)]);
      if (!leftContents.equals(rightContents)) return false;
      continue;
    }
    if (leftInfo.isSymbolicLink() && rightInfo.isSymbolicLink()) {
      const [leftTarget, rightTarget] = await Promise.all([readlink(leftPath), readlink(rightPath)]);
      if (leftTarget !== rightTarget) return false;
      continue;
    }
    return false;
  }

  return true;
}

export async function buildTypeScriptPackageDist({
  packageDir = process.cwd(),
  args = process.argv.slice(2),
  outputDir = process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR,
  env = process.env,
  stdio = 'inherit',
  runCommandImpl = runCommand,
  resolveTypeScriptCliInvocationImpl = resolveTypeScriptCliInvocation,
  resolvePnpmCommandInvocationImpl = resolvePnpmCommandInvocation,
  withWorkspaceBundleLockImpl = withWorkspaceBundleLock,
} = {}) {
  const resolvedPackageDir = resolve(packageDir);
  const packageJson = readJson(join(resolvedPackageDir, 'package.json'));
  const parsedArgs = parseBuildArgs(args);
  validateStagedOutputScripts({
    packageJson,
    stagedOutputScripts: parsedArgs.stagedOutputScripts,
  });
  const explicitOutputDir = typeof outputDir === 'string' && outputDir.trim();
  const distDir = join(resolvedPackageDir, 'dist');
  const buildId = `${Date.now()}.${process.pid}.${rand()}`;
  const stagedDistDir = resolve(explicitOutputDir || join(resolvedPackageDir, `.dist.build.${buildId}`));
  const backupDir = join(resolvedPackageDir, `.dist.backup.${buildId}`);
  let commandEnv = { ...process.env, ...env };
  const buildMode = resolveWorkspaceBuildMode({ env: commandEnv });
  // Only the package admission owner requests this after proving the existing
  // emitted tree's current input, dependency and complete output digests.
  const checkOnly = commandEnv[WORKSPACE_DIST_CHECK_ONLY_ENV] === '1';
  if (checkOnly && (buildMode !== 'strict' || !explicitOutputDir)) {
    throw new Error('Checking existing package output requires strict staged package admission');
  }
  // Source runtimes consume emitted JS and declarations. Their dependency
  // refresh must not repeat the full checker owned by strict/package builds.
  // Include these options in the existing cache identity so checked and
  // emit-only compilations never share incremental state.
  const effectiveCompilerArgs = resolveWorkspaceTypeScriptCompilerArgs({
    compilerArgs: parsedArgs.compilerArgs, env: commandEnv, checkOnly,
  });
  const lockPath = resolveWorkspacePackageBuildLockPath(resolvedPackageDir, packageJson);
  const privateWorker = process.argv[2] === DIST_BUILD_WORKER_FLAG
    && pathToFileURL(resolve(process.argv[1] ?? '')).href === import.meta.url;
  if (privateWorker) {
    const heldLockValue = authenticatedPackageLockLease(lockPath, commandEnv);
    if (!heldLockValue) throw new Error('Package dist worker requires its authenticated inherited package lease');
    commandEnv = { ...commandEnv, HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue };
  } else if (!explicitOutputDir && runCommandImpl === runCommand
    && resolveTypeScriptCliInvocationImpl === resolveTypeScriptCliInvocation
    && withWorkspaceBundleLockImpl === withWorkspaceBundleLock) {
    return await runAdmittedPackageDistBuild({
      packageDir: resolvedPackageDir, args, env: commandEnv, stdio, lockPath,
      errorLabel: `${packageJson?.name ?? resolvedPackageDir} workspace dist build lock`,
    });
  }
  const sourcePackage = explicitOutputDir && !checkOnly
    ? lockedCaptureSource(resolvedPackageDir, packageJson, commandEnv) : null;
  const persistentCompilerWorkTree = resolvePersistentCompilerWorkTree({
    packageDir: resolvedPackageDir,
    compilerArgs: effectiveCompilerArgs,
    outputMode: sourcePackage ? 'captured' : explicitOutputDir ? 'staged' : 'promoted',
  });
  const stagedBuildTargetsPackageLock = explicitOutputDir && workspaceLockLeaseTargetsPath(
    lockPath,
    commandEnv.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
  );
  // Canonical outer publishers authenticate reentry into this package lock and
  // may safely reuse its incremental compiler tree. A standalone staged build
  // has no owner serializing that mutable tree, so keep its compiler state
  // private to the build instead of racing another staged publisher.
  const isolateCompilerState = explicitOutputDir && !stagedBuildTargetsPackageLock && !sourcePackage;
  const compilerWorkTree = isolateCompilerState
    ? await createIsolatedCompilerWorkTree(persistentCompilerWorkTree)
    : persistentCompilerWorkTree;

  const runBuild = async (buildEnv) => {
    if (!checkOnly) await rm(stagedDistDir, { recursive: true, force: true });
    await mkdir(stagedDistDir, { recursive: true });
    await rm(backupDir, { recursive: true, force: true });
    try {
      if (checkOnly) await mkdir(compilerWorkTree.workDir, { recursive: true });
      else await preparePersistentCompilerWorkTree(compilerWorkTree, {
        packageDir: resolvedPackageDir, packageJson,
      });
      const stagedBuildEnv = {
        ...buildEnv,
        HAPPIER_WORKSPACE_DIST_OUTPUT_DIR: stagedDistDir,
      };
      const compilerArgs = withOutputCompilerArgs(
        await withDistProjectCompilerArgs(effectiveCompilerArgs, compilerWorkTree),
        compilerWorkTree.outputDir,
        compilerWorkTree.tsBuildInfoFile,
      );
      const invocation = resolveTypeScriptCliInvocationImpl({
        repoRoot,
        invocationKind: 'build',
        args: compilerArgs,
        workspaceDir: resolvedPackageDir,
        processExecPath: process.execPath,
        env: stagedBuildEnv,
      });
      let undeclared = null;
      try {
        const compile = buildMode !== 'strict' && runCommandImpl === runCommand ? runUncheckedCompiler : runChecked;
        undeclared = await compile(
          invocation.command,
          [...(invocation.argsPrefix ?? []), ...compilerArgs, ...(invocation.compilerThreadArgs ?? [])],
          {
            cwd: resolvedPackageDir,
            env: { ...stagedBuildEnv, ...invocation.compilerThreadEnv },
            stdio,
            ...(invocation.windowsVerbatimArguments
              ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments }
              : {}),
          },
          runCommandImpl,
        );
      } catch (error) {
        // A failed compiler can leave a syntactically valid but incomplete
        // incremental tree. It is ignored state, so discard it without ever
        // touching the published last-green dist.
        await rm(compilerWorkTree.workDir, { recursive: true, force: true });
        throw error;
      }

      if (checkOnly) return { outputDir: stagedDistDir, promoted: false, checked: true };

      await pruneRetiredCompilerOutputs({ packageDir: resolvedPackageDir, compilerWorkTree, compilerArgs });
      if (compilerWorkTree.completedProject) {
        await rename(join(compilerWorkTree.workDir, DIST_PROJECT_FILE), compilerWorkTree.completedProject);
      }
      await copyDirectoryContents(compilerWorkTree.outputDir, stagedDistDir);
      // HAPPIER_WORKSPACE_DIST_OUTPUT_DIR is an outer publisher's temporary
      // destination. Its tree is renamed into `dist`, so source-map paths must
      // describe that final package location rather than this transient stage.
      // Published packages intentionally ship dist without authored sources;
      // retain the exact source text so packed consumers can still debug maps.
      await rewritePromotedTypeScriptSourceMaps({
        compilerOutputDir: compilerWorkTree.outputDir,
        promotedOutputDir: stagedDistDir,
        finalOutputDir: distDir,
        packageDir: resolvedPackageDir,
      });
      await fillMissingDeclarations({
        outputDir: stagedDistDir, publishedDir: join(sourcePackage ?? resolvedPackageDir, 'dist'),
        packageName: packageJson.name, diagnostics: undeclared,
      });

      await runStagedOutputScripts({
        packageDir: resolvedPackageDir,
        stagedOutputScripts: parsedArgs.stagedOutputScripts,
        env: stagedBuildEnv,
        stdio,
        runCommandImpl,
        resolvePnpmCommandInvocationImpl,
      });

      verifyStagedExportTargets({ packageDir: resolvedPackageDir, outputDir: stagedDistDir, packageJson });
      await verifyStagedRuntimeImportClosure({ packageDir: resolvedPackageDir, outputDir: stagedDistDir, packageJson });
      await markBinTargetsExecutable({ packageDir: resolvedPackageDir, outputDir: stagedDistDir, packageJson });

      if (explicitOutputDir) {
        return { outputDir: stagedDistDir, promoted: false };
      }

      if (await directoryTreesMatch(stagedDistDir, distDir)) {
        return { outputDir: distDir, promoted: false };
      }

      await replaceDistWithStagedBuild({ distDir, stagedDistDir, backupDir });
      return { outputDir: distDir, promoted: true };
    } finally {
      if (!explicitOutputDir) {
        await rm(stagedDistDir, { recursive: true, force: true }).catch(() => {});
      }
      // In a checkout that goes after one use nothing builds on it: it is as large as the output itself.
      if (isolateCompilerState || commandEnv.HAPPIER_WORKSPACE_CHECKOUT_ONCE === '1') {
        await rm(compilerWorkTree.workDir, { recursive: true, force: true }).catch(() => {});
      }
      await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
  };

  if (explicitOutputDir) {
    if (sourcePackage) {
      // Keep compiler paths relative to the private input view. Only the exact
      // source package's authenticated publisher can mount its mutable state.
      const cache = join(sourcePackage, PERSISTENT_COMPILER_WORK_DIR_NAME, PERSISTENT_COMPILER_WORK_SUBDIR);
      const mount = dirname(compilerWorkTree.workDir);
      await mkdir(cache, { recursive: true });
      await mkdir(dirname(mount), { recursive: true });
      await symlink(cache, mount, process.platform === 'win32' ? 'junction' : 'dir');
      // The capture removes this link with its other dependency mounts.
      return await runBuild(commandEnv);
    }
    if (!stagedBuildTargetsPackageLock) return await runBuild(commandEnv);
    return await withWorkspaceBundleLockImpl(
      ({ heldLockValue }) => runBuild({
        ...commandEnv,
        HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue,
      }),
      {
        lockPath,
        heldLockValue: commandEnv.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
        errorLabel: `${packageJson?.name ?? resolvedPackageDir} workspace dist build lock`,
      },
    );
  }

  return await withWorkspaceBundleLockImpl(
    ({ heldLockValue }) => runBuild({
      ...commandEnv,
      HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue,
    }),
    {
      lockPath,
      heldLockValue: commandEnv.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
      errorLabel: `${packageJson?.name ?? resolvedPackageDir} workspace dist build lock`,
    },
  );
}

export async function main() {
  if (process.argv[2] === DIST_BUILD_WORKER_FLAG) {
    const request = JSON.parse(process.argv[3] ?? '');
    if (!Array.isArray(request?.args) || request.args.some(arg => typeof arg !== 'string')) {
      throw new Error('Package dist worker requires compiler arguments');
    }
    const result = await buildTypeScriptPackageDist({ args: request.args, outputDir: '', stdio: request.stdio });
    process.stdout.write(`${DIST_BUILD_RESULT_PREFIX}${JSON.stringify(result)}\n`);
    return;
  }
  await buildTypeScriptPackageDist();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error?.stack || error);
    exitWithCommandResult({ status: error?.exitCode ?? 1, signal: error?.signal });
  });
}
