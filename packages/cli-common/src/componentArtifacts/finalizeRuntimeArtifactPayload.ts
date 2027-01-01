import { constants as fsConstants, existsSync } from 'node:fs';
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fixNodePtyPackageSpawnHelperPermissions } from '../../nodePtySpawnHelperPermissions.cjs';
import { PLUGIN_UI_DIST_DIRECTORY, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD } from '../../packageBuildOutputTargets.mjs';
import { projectDuplicateRuntimePackages } from './projectDuplicateRuntimePackages.js';
import { readDependencyPackages, selectAuthorDeclarations, selectUnreadDependencyFiles } from './selectUnreadDependencyFiles.js';
import { PROCESS_CUSTODY_TARGET_ARCHES, resolveProcessCustodyRuntimeExecutableName, resolveProcessCustodyTargetExecutableRelativePath } from './stageProcessCustodyRuntime.js';
import type { BinaryTarget } from './targets.js';
import { archiveAuthorDeclarations } from '../workspaces/authorDeclarationArchive.js';
import { PUBLIC_SDK_GENERATED_GOVERNANCE_RECORDS } from '../workspaces/index.js';
import { resolveInstalledRuntimePackage } from '../../workspaceRuntimeDependencies.mjs';
import { BUNDLED_PLUGIN_MANIFEST_RELATIVE_PATH, readBundledPluginPackageResourceRelativePaths } from '../../bundledPluginResources.mjs';

async function readDirectories(directory: string) {
  return (await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })).filter((entry) => entry.isDirectory());
}

function resolveSharpTargetOptionalPackageNames(target: BinaryTarget, omitSharpMusl: boolean): readonly string[] {
  const platform = target.os === 'windows' ? 'win32' : target.os;
  return target.os === 'linux'
    ? [
        `sharp-linux-${target.arch}`,
        `sharp-libvips-linux-${target.arch}`,
        // The standalone CLI embeds glibc Node. Optional components can run under musl Node.
        ...(omitSharpMusl ? [] : [`sharp-linuxmusl-${target.arch}`, `sharp-libvips-linuxmusl-${target.arch}`]),
      ]
    : [
        `sharp-${platform}-${target.arch}`,
        ...(target.os === 'darwin' ? [`sharp-libvips-darwin-${target.arch}`] : []),
      ];
}

function resolveSherpaTargetOptionalPackageName(target: BinaryTarget): string {
  const platform = target.os === 'windows' ? 'win' : target.os;
  return `sherpa-onnx-${platform}-${target.arch}`;
}

async function assertTargetOptionalPackages(params: Readonly<{
  consumerDirectory: string;
  nodeModulesDirectory: string;
  packageNames: readonly string[];
  scope: string;
  target: BinaryTarget;
}>): Promise<void> {
  const missing = params.packageNames.filter((name) => {
    let installed: ReturnType<typeof resolveInstalledRuntimePackage>;
    try {
      installed = resolveInstalledRuntimePackage({
        packageName: params.scope ? `${params.scope}/${name}` : name,
        resolveFromPackageJsonPath: join(params.consumerDirectory, 'package.json'),
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'MODULE_NOT_FOUND') return true;
      throw error;
    }
    const path = relative(params.nodeModulesDirectory, installed.packageDir);
    return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path);
  });
  if (missing.length > 0) {
    throw new Error(
      `[component-artifacts] missing target optional runtime package(s) for ${params.target.os}-${params.target.arch}: ${missing.map((name) => `${params.scope}/${name}`).join(', ')}; enable cross-target-optionals in the shared CI dependency install before building release artifacts`,
    );
  }
}

function shouldKeepTargetOptionalPackage(directory: string, target: BinaryTarget, sharpPackages: readonly string[]): boolean | null {
  const name = basename(directory);
  const parent = basename(dirname(directory));

  if (parent === '@esbuild') {
    const platform = target.os === 'windows' ? 'win32' : target.os;
    return name === `${platform}-${target.arch}`;
  }

  if (parent === '@img' && (
    /^sharp(?:-libvips)?-(?:darwin|linux|linuxmusl|win32)-(?:x64|arm64|arm|ia32|ppc64|riscv64|s390x)$/.test(name)
    || /^sharp-(?:(?:freebsd|webcontainers)-)?wasm32$/.test(name)
  )) {
    return sharpPackages.includes(name);
  }

  if (/^sherpa-onnx-(?:darwin|linux|win)-(?:x64|arm64)$/.test(name) && parent === 'node_modules') {
    return name === resolveSherpaTargetOptionalPackageName(target);
  }

  return null;
}

async function projectNativePackage(
  directory: string, target: BinaryTarget, nodeModulesDirectory: string, sharpPackages: readonly string[],
): Promise<boolean> {
  const platform = target.os === 'windows' ? 'win32' : target.os;
  const name = basename(directory);
  const parent = basename(dirname(directory));
  if (name === 'iroh-native' && parent === '@happier-dev') {
    const nativeDir = join(directory, 'native');
    const files = await readdir(nativeDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files) {
      if (/^happier-iroh-native-lifecycle\.(?:linux|darwin|win32)-(?:x64|arm64)\.node$/.test(file)
        && file !== `happier-iroh-native-lifecycle.${platform}-${target.arch}.node`) await rm(join(nativeDir, file));
    }
  }
  if (name === 'sharp' && parent === 'node_modules') {
    await assertTargetOptionalPackages({
      consumerDirectory: directory,
      nodeModulesDirectory,
      packageNames: sharpPackages,
      scope: '@img',
      target,
    });
  }
  if (name === 'sherpa-onnx-node' && parent === 'node_modules') {
    await assertTargetOptionalPackages({
      consumerDirectory: directory,
      nodeModulesDirectory,
      packageNames: [resolveSherpaTargetOptionalPackageName(target)],
      scope: '',
      target,
    });
  }
  const keepTargetOptionalPackage = shouldKeepTargetOptionalPackage(directory, target, sharpPackages);
  if (keepTargetOptionalPackage === false) {
    await rm(directory, { recursive: true, force: true });
    return false;
  }
  if (name === 'esbuild' && parent === 'node_modules' && target.os !== 'windows') {
    await projectDuplicateEsbuildCommand(directory, `${platform}-${target.arch}`);
  }
  if (['bare-fs', 'bare-os', 'bare-url', 'bare-path'].includes(name) && parent === 'node_modules') {
    // These packages all use the same explicit prebuilds/<platform>-<arch> layout.
    // Package-level licenses and JavaScript loaders remain outside this directory.
    for (const prebuild of await readDirectories(join(directory, 'prebuilds'))) {
      if (prebuild.name !== `${platform}-${target.arch}`) {
        await rm(join(directory, 'prebuilds', prebuild.name), { recursive: true, force: true });
      }
    }
  }
  if (name === 'onnxruntime-node' && parent === 'node_modules') {
    // ONNX loads bin/napi-v*/<process.platform>/<process.arch>; retain the whole
    // selected directory, including shared libraries and provider sidecars.
    for (const napi of await readDirectories(join(directory, 'bin'))) {
      if (!/^napi-v\d+$/.test(napi.name)) continue;
      const napiDir = join(directory, 'bin', napi.name);
      for (const os of await readDirectories(napiDir)) {
        if (!['darwin', 'linux', 'win32'].includes(os.name)) continue;
        const platformDir = join(napiDir, os.name);
        if (os.name !== platform) {
          await rm(platformDir, { recursive: true, force: true });
        } else {
          for (const arch of await readDirectories(platformDir)) {
            if (arch.name !== target.arch && ['x64', 'arm64', 'arm', 'ia32'].includes(arch.name)) {
              await rm(join(platformDir, arch.name), { recursive: true, force: true });
            }
          }
        }
      }
    }
  }
  const isPty = (name === 'node-pty' && parent === 'node_modules')
    || (name === 'node-pty-prebuilt-multiarch' && parent === '@homebridge'
      && basename(dirname(dirname(directory))) === 'node_modules');
  if (isPty) {
    // node-pty 1.1.0 and Homebridge 0.13/0.15 select windowsTerminal/unixTerminal
    // in lib/index.js. Remove only the foreign branch's exact modules;
    // shared loaders, modules, and authoring metadata remain intact.
    const foreignModules = target.os === 'windows'
      ? ['unixTerminal', 'unixTerminal.test', 'prebuild-loader']
      : ['windowsConoutConnection', 'windowsPtyAgent', 'windowsPtyAgent.test',
          'windowsTerminal', 'windowsTerminal.test', 'conpty_console_list_agent',
          'shared/conout', 'worker/conoutSocketWorker'];
    for (const module of foreignModules) {
      await rm(join(directory, 'lib', `${module}.js`), { force: true });
      await rm(join(directory, 'src', `${module}.ts`), { force: true });
    }
    for (const prebuild of await readDirectories(join(directory, 'prebuilds'))) {
      // Homebridge 0.15 loads only prebuilds/<platform>-<arch>; its linux-musl-* builds are never selected.
      if (/^(darwin|linux|linux-musl|win32)-(x64|arm64|arm|ia32)$/.test(prebuild.name)
        && prebuild.name !== `${platform}-${target.arch}`) {
        await rm(join(directory, 'prebuilds', prebuild.name), { recursive: true, force: true });
      }
    }
    const thirdPartyConptyDir = join(directory, 'third_party', 'conpty');
    if (target.os !== 'windows') {
      await rm(thirdPartyConptyDir, { recursive: true, force: true });
      await rm(join(directory, 'deps', 'winpty'), { recursive: true, force: true });
      await rm(join(directory, 'src', 'win'), { recursive: true, force: true });
    } else {
      await rm(join(directory, 'src', 'unix'), { recursive: true, force: true });
      for (const version of await readDirectories(thirdPartyConptyDir)) {
        const versionDir = join(thirdPartyConptyDir, version.name);
        for (const nativeTarget of await readDirectories(versionDir)) {
          if (/^win10-(?:x64|arm64)$/.test(nativeTarget.name)
            && nativeTarget.name !== `win10-${target.arch}`) {
            await rm(join(versionDir, nativeTarget.name), { recursive: true, force: true });
          }
        }
      }
    }
    // Both PTY implementations also support source-built Release/Debug assets.
    // Leave those intact and repair all surviving helpers through the install owner.
    fixNodePtyPackageSpawnHelperPermissions(directory);
  }
  return true;
}

async function projectNativePackages(
  directory: string, target: BinaryTarget, nodeModulesDirectory: string, sharpPackages: readonly string[],
): Promise<void> {
  if (!await projectNativePackage(directory, target, nodeModulesDirectory, sharpPackages)) return;
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });

  await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await projectNativePackages(path, target, nodeModulesDirectory, sharpPackages);
    }
  }));
}

/** The CLI runs a plugin's built files. Its source serves only a checkout, except files its manifest names as resources. */
async function projectBundledPluginPackage(packageRoot: string): Promise<string | undefined> {
  const resources = new Set(readBundledPluginPackageResourceRelativePaths(packageRoot).map((path) => resolve(packageRoot, path)));
  for (const entry of await readdir(packageRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[cm]?tsx?$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    if (!resources.has(path)) await rm(path);
  }
  const manifestPath = join(packageRoot, BUNDLED_PLUGIN_MANIFEST_RELATIVE_PATH);
  if (!existsSync(manifestPath)) return; // A library shared by plugins has none.
  const manifest: { contributes?: { resources?: readonly { execution?: { target?: string } }[] } } = JSON.parse(await readFile(manifestPath, 'utf8'));
  await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
  if (manifest.contributes?.resources?.some(({ execution }) => execution?.target === 'account')) {
    return join(packageRoot, 'dist', PLUGIN_UI_DIST_DIRECTORY, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD);
  }
}

/** Unread files go; the declarations for plugin authors become one file. */
async function projectDependencyFiles(payloadDir: string): Promise<void> {
  const nodeModules = join(payloadDir, 'node_modules');
  if (!existsSync(nodeModules)) return;
  const files = (await readdir(nodeModules, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(payloadDir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
  const read = (path: string) => readFile(join(payloadDir, path), 'utf8');
  const packages = await readDependencyPackages(files, read);
  const unread = await selectUnreadDependencyFiles(packages, read);
  for (const path of unread) await rm(join(payloadDir, path));
  const unreadSet = new Set(unread);
  const declarations = selectAuthorDeclarations(packages).map(({ root, files: own, ...entry }) => ({
    ...entry, root, files: own.filter((file) => !unreadSet.has(`${root}/${file}`)),
  }));
  await archiveAuthorDeclarations(nodeModules, declarations.map(({ root, ...entry }) => ({ ...entry, dir: join(payloadDir, root) })));
  const folders = new Set<string>();
  for (const path of [...unread, ...declarations.flatMap(({ root, files: own }) => own.map((file) => `${root}/${file}`))]) {
    for (let folder = dirname(path); basename(folder) !== 'node_modules'; folder = dirname(folder)) folders.add(folder);
  }
  for (const folder of [...folders].sort((left, right) => right.length - left.length)) {
    await rmdir(join(payloadDir, folder)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
    });
  }
}

/** The one choice of what an installed CLI carries, for our installer and for the npm package. */
export async function projectRuntimePackageContents(payloadDir: string): Promise<void> {
  await projectDuplicateRuntimePackages(payloadDir);
  const internalPackages = join(payloadDir, 'node_modules', '@happier-dev');
  const accountResourceRecords = new Set<string>();
  for (const { name } of await readDirectories(internalPackages)) {
    if (!name.startsWith('plugins-')) continue;
    const record = await projectBundledPluginPackage(join(internalPackages, name));
    if (record) accountResourceRecords.add(record);
  }

  for (const entry of await readdir(payloadDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const segments = relative(payloadDir, file).split(sep);
    if (entry.name === WORKSPACE_PACKAGE_BUILD_INPUT_RECORD) {
      const owner = segments.lastIndexOf('node_modules');
      if (owner >= 0 && segments[owner + 1] !== '@happier-dev') continue;
      if (accountResourceRecords.has(file)) {
        // The Account Resource reader verifies the digest against the original manifest.
        const { version, manifest, manifestDigest } = JSON.parse(await readFile(file, 'utf8'));
        await writeFile(file, JSON.stringify({ version, manifest, manifestDigest }), 'utf8');
      } else {
        await rm(file);
      }
      continue;
    }

    const cliBuild = segments[0] === 'package-dist';
    const dependencies = segments[0] === 'node_modules';
    // Installed runtimes use the emitted code.
    if (entry.name.endsWith('.map')
      || ((cliBuild || dependencies) && entry.name.endsWith('.tsbuildinfo'))
      || (cliBuild && /(?:\.d\.[cm]?ts|\.cjs)$/.test(entry.name))) {
      await rm(file);
    }
  }
  await projectDependencyFiles(payloadDir);
}

async function removePackageManagerBinDirectories(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });

  await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.name === '.bin') {
      await rm(path, { recursive: true, force: true });
      return;
    }
    if (entry.isDirectory()) {
      await removePackageManagerBinDirectories(path);
    }
  }));
}

type PayloadTopology = Readonly<{
  hardlinkedFiles: readonly string[];
  symlinks: readonly string[];
}>;

const PAYLOAD_TOPOLOGY_INSPECTION_CONCURRENCY = 128;

function isWithinDirectory(directory: string, candidate: string): boolean {
  const relativeCandidate = relative(directory, candidate);
  return relativeCandidate === ''
    || (
      relativeCandidate !== '..'
      && !relativeCandidate.startsWith(`..${sep}`)
      && !isAbsolute(relativeCandidate)
    );
}

function displayPayloadPath(payloadDir: string, path: string): string {
  return relative(payloadDir, path) || '.';
}

async function inspectPayloadTopology(
  payloadDir: string,
  payloadRealPath: string,
  options: Readonly<{ allowPackageManagerBinRemovalLeaves?: boolean }> = {},
): Promise<PayloadTopology> {
  const symlinks: string[] = [];
  const hardlinkedFiles: string[] = [];
  const nodeModulesDir = join(payloadDir, 'node_modules');

  async function inspectPath(path: string): Promise<readonly string[]> {
    const entryStats = await lstat(path);
    if (
      options.allowPackageManagerBinRemovalLeaves === true
      && basename(path) === '.bin'
      && isWithinDirectory(nodeModulesDir, path)
    ) {
      return [];
    }
    if (entryStats.isDirectory()) {
      return (await readdir(path))
        .sort()
        .map((entry) => join(path, entry));
    }
    if (entryStats.isFile()) {
      if (entryStats.nlink > 1) hardlinkedFiles.push(path);
      return [];
    }
    if (entryStats.isSymbolicLink()) {
      let resolvedTarget: string;
      try {
        resolvedTarget = await realpath(path);
      } catch (error) {
        throw new Error(
          `[component-artifacts] runtime payload symlink cannot be resolved: ${displayPayloadPath(payloadDir, path)}`,
          { cause: error },
        );
      }
      if (!isWithinDirectory(payloadRealPath, resolvedTarget)) {
        throw new Error(
          `[component-artifacts] runtime payload symlink escapes the artifact: ${displayPayloadPath(payloadDir, path)} -> ${resolvedTarget}`,
        );
      }

      const targetStats = await stat(path);
      if (!targetStats.isDirectory() && !targetStats.isFile()) {
        throw new Error(
          `[component-artifacts] runtime payload symlink targets an unsupported file type: ${displayPayloadPath(payloadDir, path)}`,
        );
      }
      if (targetStats.isDirectory() && isWithinDirectory(resolvedTarget, path)) {
        throw new Error(
          `[component-artifacts] runtime payload symlink forms a directory cycle: ${displayPayloadPath(payloadDir, path)}`,
        );
      }
      symlinks.push(path);
      return [];
    }
    throw new Error(
      `[component-artifacts] runtime payload contains an unsupported file type: ${displayPayloadPath(payloadDir, path)}`,
    );
  }

  let pendingPaths = (await readdir(payloadDir))
    .sort()
    .map((entry) => join(payloadDir, entry));
  while (pendingPaths.length > 0) {
    const nextPaths: string[] = [];
    for (
      let offset = 0;
      offset < pendingPaths.length;
      offset += PAYLOAD_TOPOLOGY_INSPECTION_CONCURRENCY
    ) {
      const paths = pendingPaths.slice(offset, offset + PAYLOAD_TOPOLOGY_INSPECTION_CONCURRENCY);
      const results = await Promise.allSettled(paths.map(inspectPath));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        nextPaths.push(...result.value);
      }
    }
    pendingPaths = nextPaths;
  }
  return {
    hardlinkedFiles: hardlinkedFiles.sort(),
    symlinks: symlinks.sort(),
  };
}

async function materializeSymlink(path: string): Promise<void> {
  const temporaryDirectory = await mkdtemp(join(dirname(path), '.happier-materialize-link-'));
  const stagedPath = join(temporaryDirectory, 'entry');
  const originalPath = join(temporaryDirectory, 'original');
  let originalMoved = false;
  try {
    await cp(path, stagedPath, {
      dereference: true,
      errorOnExist: true,
      force: false,
      preserveTimestamps: true,
      recursive: true,
    });
    await rename(path, originalPath);
    originalMoved = true;
    try {
      await rename(stagedPath, path);
      originalMoved = false;
    } catch (error) {
      await rename(originalPath, path);
      originalMoved = false;
      throw error;
    }
  } finally {
    if (!originalMoved) {
      await rm(temporaryDirectory, { force: true, recursive: true });
    }
  }
}

async function breakHardlink(path: string): Promise<void> {
  const entryStats = await stat(path);
  const temporaryDirectory = await mkdtemp(join(dirname(path), '.happier-break-hardlink-'));
  const stagedPath = join(temporaryDirectory, 'entry');
  const originalPath = join(temporaryDirectory, 'original');
  let originalMoved = false;
  try {
    await copyFile(path, stagedPath, fsConstants.COPYFILE_EXCL);
    await chmod(stagedPath, entryStats.mode & 0o7777);
    await utimes(stagedPath, entryStats.atime, entryStats.mtime);
    await rename(path, originalPath);
    originalMoved = true;
    try {
      await rename(stagedPath, path);
      originalMoved = false;
    } catch (error) {
      await rename(originalPath, path);
      originalMoved = false;
      throw error;
    }
  } finally {
    if (!originalMoved) {
      await rm(temporaryDirectory, { force: true, recursive: true });
    }
  }
}

async function projectCliRuntimeAssets(payloadDir: string, target: BinaryTarget): Promise<void> {
  if (target.os !== 'darwin') {
    await rm(join(payloadDir, 'assets', 'ios'), { recursive: true, force: true });
  }

  const unpackedToolsDir = join(payloadDir, 'tools', 'unpacked');
  const guestArch = target.os === 'linux' ? PROCESS_CUSTODY_TARGET_ARCHES.find(arch => arch === target.arch) : undefined;
  if (guestArch) {
    const host = join(unpackedToolsDir, resolveProcessCustodyRuntimeExecutableName(target));
    const guest = join(payloadDir, resolveProcessCustodyTargetExecutableRelativePath(guestArch));
    const entries = await Promise.all([stat(host), stat(guest)]).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (entries) {
      const [hostStats, guestStats] = entries;
      if (hostStats.isFile() && guestStats.isFile() && hostStats.mode === guestStats.mode && hostStats.size === guestStats.size) {
        const [hostBytes, guestBytes] = await Promise.all([readFile(host), readFile(guest)]);
        if (hostBytes.equals(guestBytes)) await rm(guest);
      }
    }
  }
  await rm(join(unpackedToolsDir, 'ripgrep.node'), { force: true });
  if (target.os === 'windows') {
    await rm(join(unpackedToolsDir, 'zellij.exe'), { force: true });
    await rm(join(unpackedToolsDir, 'zellij-LICENSE'), { force: true });
  }
}

// The generated governance records come from the one shared list; the SDK's
// release-governance `scripts/` subtree is an artifact-only removal.
const PUBLIC_SDK_GOVERNANCE_PROJECTIONS = [
  {
    packageName: '@happier-dev/plugin-sdk',
    packagePath: ['@happier-dev', 'plugin-sdk'],
    removedPaths: [...PUBLIC_SDK_GENERATED_GOVERNANCE_RECORDS['@happier-dev/plugin-sdk'], 'scripts'],
  },
  {
    packageName: '@happier-dev/plugin-ui',
    packagePath: ['@happier-dev', 'plugin-ui'],
    removedPaths: [...PUBLIC_SDK_GENERATED_GOVERNANCE_RECORDS['@happier-dev/plugin-ui']],
  },
  {
    packageName: '@happier-dev/sdk',
    packagePath: ['@happier-dev', 'sdk'],
    removedPaths: [...PUBLIC_SDK_GENERATED_GOVERNANCE_RECORDS['@happier-dev/sdk']],
  },
] as const;

function isExactPackageFileEntry(value: string): boolean {
  return value.length > 0
    && !value.includes('\\')
    && !value.startsWith('/')
    && !value.split('/').some((segment) => !segment || segment === '.' || segment === '..')
    && !/[*?{}[\]]/u.test(value);
}

async function publishProjectedPackageManifest(
  packageRoot: string,
  packageJsonPath: string,
  manifest: Readonly<Record<string, unknown>>,
): Promise<void> {
  const temporaryDirectory = await mkdtemp(join(packageRoot, '.happier-package-manifest-'));
  const stagedManifestPath = join(temporaryDirectory, 'package.json');
  try {
    await writeFile(stagedManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await rename(stagedManifestPath, packageJsonPath);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function projectDuplicateEsbuildCommand(packageRoot: string, targetPackage: string): Promise<void> {
  // On POSIX esbuild's postinstall can hardlink its command to the optional
  // package's executable. The payload materializes that link as a second copy.
  const command = 'bin/esbuild';
  const targetCommand = `node_modules/@esbuild/${targetPackage}/${command}`;
  const commandPath = join(packageRoot, command);
  const targetPath = join(packageRoot, targetCommand);
  const entries = await Promise.all([stat(commandPath), stat(targetPath)]).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!entries) return;
  const [original, target] = entries;
  if (!original.isFile() || !target.isFile() || original.mode !== target.mode || original.size !== target.size) return;

  const packageJsonPath = join(packageRoot, 'package.json');
  const manifestText = await readFile(packageJsonPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (manifestText === null) return;
  const manifest = JSON.parse(manifestText) as Record<string, unknown>;
  const bins = manifest?.bin;
  if (manifest?.name !== 'esbuild' || !bins || typeof bins !== 'object' || !('esbuild' in bins) || bins.esbuild !== command) return;

  const [originalBytes, targetBytes] = await Promise.all([readFile(commandPath), readFile(targetPath)]);
  if (!originalBytes.equals(targetBytes)) return;
  await publishProjectedPackageManifest(packageRoot, packageJsonPath, {
    ...manifest,
    bin: { ...bins, esbuild: targetCommand },
  });
  await rm(commandPath);
}

async function projectPublicSdkGovernanceFiles(payloadDir: string): Promise<void> {
  for (const projection of PUBLIC_SDK_GOVERNANCE_PROJECTIONS) {
    const packageRoot = join(payloadDir, 'node_modules', ...projection.packagePath);
    const packageJsonPath = join(packageRoot, 'package.json');
    const manifestText = await readFile(packageJsonPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    // Synthetic payload fixtures and runtimes that do not carry this package
    // have nothing for this package-specific projection to own.
    if (manifestText === null) continue;
    const parsed: unknown = JSON.parse(manifestText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`[component-artifacts] ${projection.packageName} package manifest must be an object`);
    }
    const manifest = parsed as Record<string, unknown>;
    if (manifest.name !== projection.packageName) {
      throw new Error(`[component-artifacts] package at ${projection.packagePath.join('/')} must be ${projection.packageName}`);
    }
    const declaredFiles = manifest.files;
    if (declaredFiles !== undefined) {
      if (!Array.isArray(declaredFiles) || declaredFiles.some((entry) => typeof entry !== 'string')) {
        throw new Error(`[component-artifacts] ${projection.packageName} package files must be exact relative paths`);
      }
      const projectedFiles = declaredFiles.filter((entry): entry is string => {
        if (typeof entry !== 'string' || !isExactPackageFileEntry(entry)) {
          throw new Error(`[component-artifacts] ${projection.packageName} package file must be an exact relative path: '${String(entry)}'`);
        }
        return !projection.removedPaths.some((removedPath) => (
          entry === removedPath || entry.startsWith(`${removedPath}/`)
        ));
      });
      for (const relativePath of projectedFiles) {
        const retainedPath = resolve(packageRoot, relativePath);
        if (!isWithinDirectory(packageRoot, retainedPath)) {
          throw new Error(`[component-artifacts] ${projection.packageName} package file escapes its root: '${relativePath}'`);
        }
        try {
          await lstat(retainedPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new Error(`[component-artifacts] ${projection.packageName} retained package file is missing: '${relativePath}'`);
          }
          throw error;
        }
      }
      await publishProjectedPackageManifest(packageRoot, packageJsonPath, {
        ...manifest,
        files: projectedFiles,
      });
    }
    for (const removedPath of projection.removedPaths) {
      await rm(join(packageRoot, removedPath), { recursive: true, force: true });
    }
  }
}

export async function finalizeRuntimeArtifactPayload(
  payloadDir: string,
  target?: BinaryTarget,
  options: Readonly<{ omitSharpMusl?: boolean }> = {},
): Promise<void> {
  const payloadStats = await lstat(payloadDir);
  if (!payloadStats.isDirectory() || payloadStats.isSymbolicLink()) {
    throw new Error('[component-artifacts] runtime payload root must be a physical directory');
  }

  const payloadRealPath = await realpath(payloadDir);
  await inspectPayloadTopology(payloadDir, payloadRealPath, {
    allowPackageManagerBinRemovalLeaves: true,
  });
  await removePackageManagerBinDirectories(join(payloadDir, 'node_modules'));
  const topology = await inspectPayloadTopology(payloadDir, payloadRealPath);
  const symlinksDeepestFirst = [...topology.symlinks]
    .sort((left, right) => right.split(sep).length - left.split(sep).length);
  for (const path of symlinksDeepestFirst) {
    await materializeSymlink(path);
  }
  for (const path of topology.hardlinkedFiles) {
    await breakHardlink(path);
  }

  // A materialized directory link can introduce package-manager shims that were not
  // traversable during the initial cleanup.
  await removePackageManagerBinDirectories(join(payloadDir, 'node_modules'));

  const finalizedTopology = await inspectPayloadTopology(payloadDir, payloadRealPath);
  if (finalizedTopology.symlinks.length > 0 || finalizedTopology.hardlinkedFiles.length > 0) {
    throw new Error('[component-artifacts] runtime payload finalization left linked entries behind');
  }
  if (target) {
    await projectRuntimePackageContents(payloadDir);
    const nodeModulesDirectory = join(payloadDir, 'node_modules');
    const sharpPackages = resolveSharpTargetOptionalPackageNames(target, options.omitSharpMusl === true);
    await projectNativePackages(nodeModulesDirectory, target, nodeModulesDirectory, sharpPackages);
    await projectCliRuntimeAssets(payloadDir, target);
    await projectPublicSdkGovernanceFiles(payloadDir);
  }
}
