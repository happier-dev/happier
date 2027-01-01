import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { packageNameOfSpecifier } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { readWorkspaceTypecheckProjectImports } from './deriveTypecheckProjects.mjs';
import { resolveTypeScriptCliInvocation, typecheckCompilerOptions } from './resolveTypeScriptCliInvocation.mjs';
import { runCommand, runCaptureResult, exitWithCommandResult } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { packageDeclarationsDirectory, readWorkspaceTypecheckSources, resolveTypecheckCacheDirectory, sourceTypecheckCompilerOptions } from './workspaceSourceTypecheck.mjs';
import { withWorkspaceBundleLock } from './workspaceBundleLock.mjs';
import { CompilerDiagnosticOutsideRepositoryError, compilerDiagnosticFromLine } from '../testing/lib/compilerBaseline.mjs';

/** Tests and what only they use can import an app; no other package reads their declarations. */
const TEST_FILES = ['test', 'spec', 'test-support', 'testSupport', 'testkit'].map(kind => `**/*.${kind}.*`).concat('**/testkit/**', '**/__tests__/**');

/** The compiler project that makes the declarations of one package, with the settings of that package. */
async function writeDeclarationProject(sources, packages, name) {
  const { root, manifest } = packages.get(name);
  const authored = resolve(root, 'tsconfig.json');
  const directory = packageDeclarationsDirectory(root);
  const { config } = ts.readConfigFile(authored, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config ?? {}, { ...ts.sys, readDirectory: () => [] }, root, undefined, authored);
  const compilerOptions = { ...sourceTypecheckCompilerOptions(options, authored, sources, { declarations: true }),
    composite: true, noEmit: false, declaration: true, emitDeclarationOnly: true, declarationMap: false,
    sourceMap: false, inlineSourceMap: false, inlineSources: false,
    rootDir: sources.repoRoot, outDir: directory, tsBuildInfoFile: resolve(directory, '.tsbuildinfo') };
  const absolute = paths => paths.map(path => resolve(root, path));
  const contents = JSON.stringify({ extends: authored, compilerOptions,
    files: [...new Set(Object.entries(sources.paths).filter(([specifier]) => packageNameOfSpecifier(specifier) === name)
      .flatMap(([, [source]]) => source.startsWith(resolve(root, 'src')) && /^[^*]*\.tsx?$/u.test(source) ? [source] : []))].sort(),
    include: absolute(config?.include ?? ['src/**/*']), exclude: absolute([...config?.exclude ?? ['node_modules', 'dist'], ...TEST_FILES]),
    references: workspaceDependencies(manifest, packages).map(dependency => ({
      path: resolve(packageDeclarationsDirectory(packages.get(dependency).root), 'tsconfig.json') })) })
    // The same text in every checkout, so that what another one made from the same sources counts as made.
    .replaceAll(`"${sources.repoRoot}`, `"${relative(directory, sources.repoRoot)}`);
  const project = resolve(directory, 'tsconfig.json');
  // The compiler takes a project for changed when this file was written again.
  if (await readFile(project, 'utf8').catch(() => '') !== contents) {
    await mkdir(directory, { recursive: true });
    await writeFile(`${project}.${process.pid}`, contents);
    await rename(`${project}.${process.pid}`, project);
  }
  return project;
}

/** The compiler leaves what it made of a source that is gone, and an import of it would still find it. */
async function removeDeclarationsWithoutSource(repoRoot, directory) {
  for (const path of await readdir(directory, { recursive: true })) {
    const [, stem, kind] = /^(.*)\.d\.([cm]?)ts$/u.exec(path) ?? [];
    if (stem && !['ts', 'tsx'].some(extension => existsSync(join(repoRoot, `${stem}.${kind}${extension}`)))) await rm(join(directory, path));
  }
}

/** A run on a worker starts in an empty folder. There the launcher names an archive by the sources of all packages; whoever
 * made more declarations than it holds puts them there. On 1 January 2027 making them took 160 to 316 seconds of each check. */
async function withKeptDeclarations(repoRoot, packages, make) {
  const archive = await readFile(join(repoRoot, '.git/declarations'), 'utf8').catch(() => '');
  if (!archive) return await make();
  const made = () => [...packages].map(([, { root }]) => relative(repoRoot, packageDeclarationsDirectory(root)))
    .filter(directory => existsSync(join(repoRoot, directory, '.tsbuildinfo')));
  const tar = async args => (await runCommand('tar', args, { cwd: repoRoot, stdio: 'ignore' })).status === 0;
  if (!made().length && existsSync(archive) && !await tar(['-xzf', archive])) {
    for (const [, { root }] of packages) await rm(packageDeclarationsDirectory(root), { recursive: true, force: true });
  }
  const before = made().length;
  const result = await make();
  if (result.ok && made().length > before) {
    const own = `${archive}.${process.pid}`;
    await (await tar(['-czf', own, ...made()]) ? rename(own, archive) : rm(own, { force: true }));
  }
  return result;
}

const workspaceDependencies = (manifest, packages) => Object.keys({ ...manifest.dependencies, ...manifest.devDependencies,
  ...manifest.peerDependencies, ...manifest.optionalDependencies }).filter(name => packages.has(name));

/** Makes the declarations a type check reads from the sources of these packages and of those they use, in one compiler
 * run that checks nothing: a package's own type check names its errors. What did not change is not made again. */
export async function prepareWorkspaceTypecheckDeclarations(directory, names, { env = process.env, signal } = {}) {
  const sources = await readWorkspaceTypecheckSources(directory);
  // The apps are no source of declarations here: the compiler projects of a check divide them.
  const packages = resolve(sources.repoRoot, 'packages');
  const made = new Map([...sources.packages].filter(([name, { root }]) => root.startsWith(packages) &&
    Object.entries(sources.declarationPaths).some(([specifier, [target]]) => packageNameOfSpecifier(specifier) === name
      && target.startsWith(packageDeclarationsDirectory(root)))));
  const selected = new Set();
  const visit = name => {
    if (selected.has(name) || !made.has(name)) return;
    selected.add(name);
    for (const dependency of workspaceDependencies(made.get(name).manifest, made)) visit(dependency);
  };
  for (const name of names) visit(name);
  if (!selected.size) return { ok: true };
  const cache = resolveTypecheckCacheDirectory(sources.repoRoot, '', 'packages');
  // The one source that Git leaves out. Without it the compiler would take what is in it for anything, and not say so.
  const policies = resolve(sources.repoRoot, 'packages/protocol/scripts/generate-embedded-feature-policies.mjs');
  return await withWorkspaceBundleLock(async () => await withKeptDeclarations(sources.repoRoot, made, async () => {
    if (existsSync(policies)) await runCommand(process.execPath, [policies], { cwd: sources.repoRoot, env, signal, stdio: 'ignore' });
    const projects = await Promise.all([...selected].map(name => writeDeclarationProject(sources, made, name)));
    await Promise.all([...selected].map(name => removeDeclarationsWithoutSource(sources.repoRoot, packageDeclarationsDirectory(made.get(name).root))));
    const invocation = resolveTypeScriptCliInvocation({ args: ['--project', projects[0]], repoRoot: sources.repoRoot,
      workspaceDir: sources.repoRoot, env });
    const result = await runCaptureResult(invocation.command, [...invocation.argsPrefix, '--build', ...projects,
      '--noCheck', '--builders', '2', '--pretty', 'false'], { cwd: sources.repoRoot, env: { ...env, ...invocation.compilerThreadEnv }, signal });
    if (result.exitCode === 0) return { ok: true };
    const output = `${result.out}\n${result.err}`;
    if (result.signal) throw Object.assign(new Error('Making the declarations was stopped'), { signal: result.signal });
    const diagnostic = firstDeclarationDiagnostic(output, sources.repoRoot);
    process.stderr.write(output);
    return { ok: false, failure: { step: 'declaration-emission', status: result.exitCode ?? 1, ...(diagnostic ? { diagnostics: [diagnostic] } : {}) } };
  }), { lockPath: resolve(cache, 'packages.lock'), signal, timeoutMs: null });
}

function firstDeclarationDiagnostic(output, repoDir) {
  for (const line of output.split(/\r?\n/u)) {
    try {
      const diagnostic = compilerDiagnosticFromLine(line, repoDir, repoDir);
      if (diagnostic) {
        const { message, ...location } = diagnostic;
        return { ...location, text: message };
      }
    } catch (error) {
      if (!(error instanceof CompilerDiagnosticOutsideRepositoryError)) throw error;
    }
  }
}

if (process.argv[2] === '--prepare-for-typecheck' && process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [componentDir, delimiter, command, ...args] = process.argv.slice(3);
  if (delimiter !== '--' || !command) throw new Error('Invalid admitted typecheck invocation');
  const cancellation = new AbortController();
  let cancelledSignal;
  const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => {
    cancelledSignal ??= signal;
    cancellation.abort();
  }]));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  try {
    const started = performance.now();
    process.stderr.write(`[typecheck-preparation] starting ${JSON.stringify({ component: componentDir,
      at: new Date().toISOString() })}\n`);
    const options = typecheckCompilerOptions(args.slice(1), process.cwd());
    const sources = await readWorkspaceTypecheckSources(resolve(componentDir));
    const workspaceImports = readWorkspaceTypecheckProjectImports(options?.configFilePath, sources, options);
    const result = await prepareWorkspaceTypecheckDeclarations(resolve(componentDir), workspaceImports, { signal: cancellation.signal });
    cancellation.signal.throwIfAborted();
    process.stderr.write(`[typecheck-preparation] ${JSON.stringify({ component: componentDir,
      ...(result.ok ? {} : { failure: result.failure }),
      elapsedMs: Math.round(performance.now() - started), at: new Date().toISOString() })}\n`);
    process.stderr.write(`[typescript] starting ${JSON.stringify({ at: new Date().toISOString() })}\n`);
    const checked = await runCommand(command, args, { cwd: process.cwd(), env: process.env,
      signal: cancellation.signal, stdio: 'inherit', ownedProcessGroup: true });
    exitWithCommandResult(!result.ok && checked.status === 0 ? { ...checked, status: result.failure.status } : checked);
  } catch (error) {
    if (!cancelledSignal) process.stderr.write(`[typecheck-preparation] failed ${error.stack ?? error}\n`);
    exitWithCommandResult({ error: !cancelledSignal && error.exitCode === undefined ? error : undefined,
      status: error.exitCode, signal: cancelledSignal ?? error.signal });
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}

export { prepareReferencedTypecheckDeclarations, orderTypecheckProjects } from './prepareTypecheckSourceReferences.mjs';
