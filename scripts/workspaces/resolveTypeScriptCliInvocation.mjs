import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { NATIVE_TYPESCRIPT_PACKAGE_JSON, resolveTypeScriptApiExecutable } from './resolveTypeScriptApiExecutable.mjs';
import { isNativeTypeScriptCompile, resolveNativeTypeScriptThreadBudget } from './typeScriptThreads.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function typecheckCompilerOptions(args, workspaceDir) {
  // Build graphs and watch/editor tooling retain Microsoft authority. Use the
  // retained API only to read options (including extends), never to check code.
  if (args.some(arg => ['-b', '--build', '-w', '--watch', '--help', '-h', '--version', '-v', '--showconfig'].includes(arg.toLowerCase()))) return;
  const commandLine = ts.parseCommandLine(args);
  const project = commandLine.options.project;
  let options = commandLine.options;
  const configPath = project
    ? resolve(workspaceDir, project.endsWith('.json') ? project : `${project}/tsconfig.json`)
    : commandLine.fileNames.length ? undefined : ts.findConfigFile(workspaceDir, ts.sys.fileExists);
  if (configPath) {
    const parsed = ts.getParsedCommandLineOfConfigFile(configPath, options, {
      ...ts.sys, readDirectory: () => [], onUnRecoverableConfigFileDiagnostic() {},
    });
    if (!parsed) return;
    options = parsed.options;
  }
  return options.noEmit === true || options.emitDeclarationOnly === true ? options : undefined;
}

// Native 7.1.0-beta incremental snapshots use xxh3.HashString128(text).Bytes()
// encoded as hexadecimal. The real-compiler input-version test covers this
// adapter, including Unicode and BOM handling, when the compiler pin changes.
// File text is UTF-8 decoded with its leading BOM removed. Keep this compiler
// adapter here; source bundle records still use their existing SHA-256 digests.
export async function matchesNativeTypeScriptInputVersion(contents, version) {
  const { xxhash128 } = await import('hash-wasm');
  return await xxhash128(contents.toString('utf8').replace(/^\uFEFF/, '')) === version;
}

export function shouldRouteTypeScriptCliThroughHstack(params) {
  if (params.args.length === 1 && ['--version', '-v', '--help', '-h'].includes(params.args[0])) return false;
  if (params.env.HAPPIER_DEV_TARGET_EXECUTION === '1') return false;
  if (params.env.HAPPIER_HSTACK_EXECUTION === '1') return false;
  if (params.env.HAPPIER_TYPECHECK_DISPATCHED === '1' || params.env.HSTACK_RUNNING) return false;
  return true;
}

export function assertTypeScriptCompilationAllowed(args, env) {
  if (env.HAPPIER_COMMIT_ENTRY_LOAD === '1' && isNativeTypeScriptCompile(args)) {
    throw Object.assign(new Error('Commit entry loads cannot run TypeScript compilation. Use the rolling worker typecheck.'), {
      code: 'COMMIT_ENTRY_LOAD_COMPILATION_REFUSED',
    });
  }
}

// Placement can outlive the controller's installation. Resolve the executable
// only in the process preparing the actual compiler invocation.
export function selectTypeScriptCompiler(params) {
  const env = params.env ?? process.env;
  assertTypeScriptCompilationAllowed(params.args, env);
  const compilerOverride = env.HAPPIER_TYPESCRIPT_COMPILER || 'auto';
  if (!['auto', 'microsoft', 'tsrs'].includes(compilerOverride)) {
    throw new Error('HAPPIER_TYPESCRIPT_COMPILER must be auto, microsoft or tsrs');
  }
  // Callers that have not supplied their compiler arguments cannot prove a
  // typecheck invocation (notably build and authoring-validation owners).
  const platform = params.platform ?? process.platform;
  const arch = params.arch ?? process.arch;
  const supported = (platform === 'linux' && ['x64', 'arm64'].includes(arch))
    || (platform === 'darwin' && arch === 'arm64');
  const options = Array.isArray(params.args) && compilerOverride !== 'microsoft' && params.invocationKind !== 'build'
    && (supported || compilerOverride === 'tsrs')
    ? typecheckCompilerOptions(params.args, params.workspaceDir ?? process.cwd()) : undefined;
  const compiler = options ? 'tsrs' : 'microsoft';
  return { compiler, options };
}

export function resolveTypeScriptCliInvocation(params) {
  const { compiler, options } = selectTypeScriptCompiler(params);
  const processExecPath = params.processExecPath ?? process.execPath;
  const requireResolve = params.requireResolve ?? createRequire(import.meta.url).resolve;
  const readFileSyncImpl = params.readFileSyncImpl ?? readFileSync;
  const env = params.env ?? process.env;
  const platform = params.platform ?? process.platform;
  const packageName = options ? 'tsrs/package.json' : NATIVE_TYPESCRIPT_PACKAGE_JSON;
  const binaryName = options ? 'tsrs' : 'tsc';
  const packageJsonPath = requireResolve(packageName);
  const packageJson = JSON.parse(readFileSyncImpl(packageJsonPath, 'utf8'));
  const tscBin = packageJson?.bin?.[binaryName];
  if (typeof tscBin !== 'string' || !tscBin.trim()) {
    throw new Error(`${packageName} does not declare a ${binaryName} binary`);
  }

  const compilerPath = resolve(dirname(packageJsonPath), tscBin);
  // The synchronous native API spawns an executable, not the Node CLI wrapper.
  // Reuse the selected package's platform resolver; API tooling always selects Microsoft.
  const apiExecutable = params.args?.includes('--api')
    ? { apiExecutable: resolveTypeScriptApiExecutable(packageJsonPath) }
    : {};
  // Rust snapshots and internal declarations never share Microsoft's caches.
  const cacheSuffix = options ? '.tsrs' : '';
  const buildInfoPath = options && ts.getTsBuildInfoEmitOutputFilePath(options);
  const cacheArgs = buildInfoPath ? { argsSuffix: ['--tsBuildInfoFile', `${resolve(params.workspaceDir ?? process.cwd(), buildInfoPath)}.tsrs`] } : {};
  // Preparation is a phase of this compilation, inside its authenticated
  // admission. Microsoft emission and the consumer never reserve twice.
  const prepare = params.prepareWorkspaceDeclarations && Array.isArray(params.args)
    && params.invocationKind !== 'build' && typecheckCompilerOptions(params.args, params.workspaceDir ?? process.cwd());
  const compilerArgs = prepare
    ? [resolve(REPO_ROOT, 'scripts/workspaces/prepareReferencedTypecheckDeclarations.mjs'), '--prepare-for-typecheck',
      dirname(typecheckCompilerOptions(params.admissionArgs ?? params.args, params.workspaceDir ?? process.cwd())?.configFilePath
        ?? resolve(params.workspaceDir ?? process.cwd(), 'tsconfig.json')), '--', processExecPath, compilerPath]
    : [compilerPath];
  const compile = isNativeTypeScriptCompile(params.args);
  const threadLimits = compile
    ? resolveNativeTypeScriptThreadBudget({ compiler, args: params.args, env }) : {};
  return {
    command: processExecPath,
    argsPrefix: compilerArgs,
    compilerPath,
    ...apiExecutable,
    cacheSuffix,
    ...cacheArgs,
    ...threadLimits,
  };
}
