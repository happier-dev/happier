import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { pathExists } from '../fs/fs.mjs';
import { coerceHappyMonorepoRootFromPath } from '../paths/paths.mjs';
import { withJsonOwnerFileLock } from '../proc/jsonOwnerFileLock.mjs';
import { run, runCapture } from '../proc/proc.mjs';
import { LIBSODIUM_VERSION, readVerifiedLibsodiumSource } from './libsodiumRelease.mjs';

const XCODE_VERSION = '27.1';
const NDK_VERSION = '27.1.12297006';
const IOS_MINIMUM = '15.1.0';
const ANDROID_PLATFORM = 'android-24';
const APPLE_OUTPUT = 'libsodium-apple';
const ANDROID_OUTPUTS = [
  ['android-armv8-a.sh', 'libsodium-android-armv8-a+crypto'],
  ['android-armv7-a.sh', 'libsodium-android-armv7-a'],
  ['android-x86.sh', 'libsodium-android-i686'],
  ['android-x86_64.sh', 'libsodium-android-westmere'],
];

async function findReactNativeLibsodiumPackageDir({ projectDir, runnerDir }) {
  const monorepoRoot = coerceHappyMonorepoRootFromPath(projectDir) ?? coerceHappyMonorepoRootFromPath(runnerDir);
  const roots = new Set([projectDir, runnerDir, monorepoRoot].filter(Boolean).map(root => resolve(root)));
  for (const root of roots) {
    const packageDir = join(root, 'node_modules', '@more-tech', 'react-native-libsodium');
    if (await pathExists(join(packageDir, 'package.json'))) return packageDir;
  }
  return null;
}

async function hasPinnedLib(directory, headers, library) {
  if (!await pathExists(join(directory, library))) return false;
  const include = join(directory, headers, 'sodium');
  const versionFile = join(include, 'version.h');
  if (!await pathExists(join(include, 'crypto_kem_xwing.h')) || !await pathExists(versionFile)) return false;
  const version = await readFile(versionFile, 'utf8');
  return version.includes(`#define SODIUM_VERSION_STRING "${LIBSODIUM_VERSION}"`);
}

async function hasNativeBuild(directory, platform) {
  if (platform === 'ios') {
    const apple = join(directory, APPLE_OUTPUT);
    const framework = join(apple, 'Clibsodium.xcframework');
    return await hasPinnedLib(join(framework, 'ios-arm64_arm64e'), 'Headers', 'libsodium.a')
      && await hasPinnedLib(join(framework, 'ios-arm64_arm64e_x86_64-simulator'), 'Headers', 'libsodium.a')
      && await hasPinnedLib(join(apple, 'macos'), 'include', 'lib/libsodium.a');
  }
  for (const [, output] of ANDROID_OUTPUTS) {
    if (!await hasPinnedLib(join(directory, output), 'include', 'lib/libsodium.so')) return false;
  }
  return true;
}

export async function ensurePinnedAndroidNdk(sdkHome, options) {
  const ndkHome = join(sdkHome, 'ndk', NDK_VERSION);
  const ndkProperties = join(ndkHome, 'source.properties');
  if (!await pathExists(ndkProperties)) {
    const installedSdkManager = join(sdkHome, 'cmdline-tools', 'latest', 'bin', 'sdkmanager');
    const sdkManager = await pathExists(installedSdkManager) ? installedSdkManager : 'sdkmanager';
    await run(sdkManager, [`--sdk_root=${sdkHome}`, '--install', `ndk;${NDK_VERSION}`], {
      ...options, captureFailureDiagnostic: true,
    });
  }
  if (!await pathExists(ndkProperties)
    || !(await readFile(ndkProperties, 'utf8')).split(/\r?\n/).includes(`Pkg.Revision = ${NDK_VERSION}`)) {
    throw new Error(`[native] libsodium Android build requires Android NDK ${NDK_VERSION} at ${ndkHome}`);
  }
  return ndkHome;
}

async function buildFromSignedSource({ cwd, env, platform, quiet }) {
  const buildEnv = { ...env };
  for (const variable of ['LIBSODIUM_MINIMAL_BUILD', 'LIBSODIUM_SKIP_SIMULATORS', 'CC', 'CXX', 'CFLAGS', 'CPPFLAGS', 'LDFLAGS', 'LIBS']) {
    delete buildEnv[variable];
  }
  const options = { cwd, env: buildEnv, stdio: quiet ? 'ignore' : 'inherit', captureFailureDiagnostic: true };
  if (platform === 'ios') {
    const xcode = await runCapture('xcodebuild', ['-version'], { cwd, env });
    if (xcode.split('\n')[0] !== `Xcode ${XCODE_VERSION}`) {
      throw new Error(`[native] libsodium iOS build requires Xcode ${XCODE_VERSION}; select it with DEVELOPER_DIR`);
    }
    buildEnv.MACOS_VERSION_MIN = '10.10';
    buildEnv.IOS_VERSION_MIN = IOS_MINIMUM;
    buildEnv.IOS_SIMULATOR_VERSION_MIN = buildEnv.IOS_VERSION_MIN;
    const driver = fileURLToPath(new URL('./libsodiumAppleXcframework.sh', import.meta.url));
    await run('bash', [driver], options);
    await rm(join(cwd, APPLE_OUTPUT, 'tmp'), { recursive: true });
    return [APPLE_OUTPUT];
  }
  const sdkHome = env.ANDROID_HOME || env.ANDROID_SDK_ROOT
    || join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
  const ndkHome = await ensurePinnedAndroidNdk(sdkHome, options);
  const host = process.platform === 'darwin' ? 'darwin-x86_64' : 'linux-x86_64';
  const llvm = join(ndkHome, 'toolchains', 'llvm', 'prebuilt', host, 'bin');
  buildEnv.ANDROID_NDK_HOME = ndkHome;
  buildEnv.NDK_PLATFORM = ANDROID_PLATFORM;
  buildEnv.NDK_PLATFORM_COMPAT = ANDROID_PLATFORM;
  buildEnv.LIBSODIUM_FULL_BUILD = '1';
  // Autoconf otherwise falls back to the host ar and ranlib on macOS, leaving
  // unresolved internal symbols in a shared library that the NDK can still link.
  buildEnv.AR = join(llvm, 'llvm-ar');
  buildEnv.RANLIB = join(llvm, 'llvm-ranlib');
  buildEnv.NM = join(llvm, 'llvm-nm');
  buildEnv.PATH = `${llvm}${delimiter}${buildEnv.PATH ?? ''}`;
  buildEnv.LIBS = '-Wl,--no-undefined';
  for (const [script] of ANDROID_OUTPUTS) {
    await run('bash', [`dist-build/${script}`], options);
  }
  return ANDROID_OUTPUTS.map(([, output]) => output);
}

export async function ensureReactNativeLibsodiumNativeBuild({
  projectDir,
  runnerDir,
  platform = 'ios',
  env = process.env,
  quiet = false,
  cacheDir,
  fetchImpl,
} = {}) {
  if (platform !== 'ios' && platform !== 'android') throw new Error(`Unknown libsodium mobile platform: ${platform}`);
  const packageDir = await findReactNativeLibsodiumPackageDir({ projectDir, runnerDir });
  if (!packageDir) return { repaired: false, packageDir: null };
  const bytes = await readVerifiedLibsodiumSource({ cacheDir, fetchImpl });
  const libsodiumDir = join(packageDir, 'libsodium');
  const buildDir = join(libsodiumDir, 'build');
  const toolchain = platform === 'ios' ? `xcode-${XCODE_VERSION}-${IOS_MINIMUM}` : `ndk-${NDK_VERSION}-${ANDROID_PLATFORM}-llvm-full`;
  const verified = join(buildDir, `.happier-verified-${LIBSODIUM_VERSION}-${toolchain}`);
  return await withJsonOwnerFileLock(async () => {
    if (await pathExists(verified) && await hasNativeBuild(buildDir, platform)) return { repaired: false, packageDir };
    await rm(verified, { force: true });
    const staging = await mkdtemp(join(libsodiumDir, '.source-build-'));
    try {
      const archive = join(staging, 'libsodium.tar.gz');
      await writeFile(archive, bytes);
      await run('tar', ['-xzf', archive, '-C', staging], { cwd: staging, env });
      const cwd = join(staging, `libsodium-${LIBSODIUM_VERSION}`);
      if (!quiet) console.log(`[native] Building minisign- and SHA-256-verified libsodium ${LIBSODIUM_VERSION} for ${platform}`);
      // The official release publishes source for iOS and Android.
      const outputs = await buildFromSignedSource({ cwd, env, platform, quiet });
      if (!await hasNativeBuild(cwd, platform)) {
        throw new Error(`[native] Verified libsodium ${LIBSODIUM_VERSION} did not produce all ${platform} build targets`);
      }
      await mkdir(buildDir, { recursive: true });
      for (const output of outputs) {
        const destination = join(buildDir, output);
        await rm(destination, { recursive: true, force: true });
        await rename(join(cwd, output), destination);
      }
      await writeFile(verified, '');
      return { repaired: true, packageDir };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }, { lockPath: join(libsodiumDir, `.happier-${platform}.lock`), timeoutMs: Infinity });
}
