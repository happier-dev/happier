#!/usr/bin/env node
// Builds the `happier-iroh-node` NAPI crate for the current host and installs
// the cdylib as the deterministic lifecycle addon artifact
// `native/happier-iroh-native-lifecycle.<platform>-<arch>.node`, then builds the
// per-Session holder executable beside it as
// `native/happier-session-holder.<platform>-<arch>[.exe]` (static on Linux and
// Windows, so it also runs in images without glibc/MSVC runtimes).
//
// The crate is a plain napi-rs cdylib, so no napi CLI is required: renaming
// the dylib is all Node and Bun need to load it. Linux defaults to the gnu
// Rust targets; pass `--musl` on musl hosts (the artifact name stays
// platform-arch because one host has exactly one libc).
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareRustToolchain, readPinnedRustChannel, resolveRustCargoBinDir } from "./ensure-rust-toolchain.mjs";
import { readFileSync } from "node:fs";

const defaultPackageDir = dirname(dirname(fileURLToPath(import.meta.url)));
function publishNativeArtifact(source, artifact, executable = false) {
  const directory = dirname(artifact);
  mkdirSync(directory, { recursive: true });
  const pending = join(directory, `.tmp.native-${randomUUID()}`);
  try {
    copyFileSync(source, pending);
    if (executable) chmodSync(pending, 0o755);
    renameSync(pending, artifact);
  } finally {
    rmSync(pending, { force: true });
  }
}

const readIfPresent = path => {
  try { return readFileSync(path); }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
};
// Beside the artifact: the inputs it was built from, and its bytes. The dot keeps it out of the published files.
const recordPath = artifact => join(dirname(artifact), `.built.${basename(artifact)}.json`);

function isBuiltFrom(artifact, inputIdentity) {
  const record = readIfPresent(recordPath(artifact));
  if (!record) return false;
  let built;
  try { built = JSON.parse(record.toString("utf8")); } catch { return false; }
  const bytes = built?.inputIdentity === inputIdentity && readIfPresent(artifact);
  return Boolean(bytes) && createHash("sha256").update(bytes).digest("hex") === built.sha256;
}

/**
 * Compiles an artifact unless the package, or the checkout this one was captured from, holds one built from the same
 * inputs. Compiling the addon takes over a minute and a gigabyte, and a test did that again for each Home it started.
 */
async function buildArtifact({ packageDir, artifactDir, name, env, readInputIdentity, executable = false, compile }) {
  const inputIdentity = readInputIdentity();
  const artifact = join(artifactDir, name);
  const own = join(packageDir, "native");
  const source = env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR;
  for (const native of source ? [own, join(source, "packages", "iroh-native", "native")] : [own]) {
    const built = join(native, name);
    if (!isBuiltFrom(built, inputIdentity)) continue;
    if (resolve(built) !== resolve(artifact)) publishNativeArtifact(built, artifact, executable);
    return artifact;
  }
  publishNativeArtifact(await compile(), artifact, executable);
  // Sources that changed meanwhile leave no record: nobody knows which of them went in.
  if (resolve(artifactDir) === resolve(own) && readInputIdentity() === inputIdentity) {
    writeFileSync(recordPath(artifact), JSON.stringify({ inputIdentity, sha256: createHash("sha256").update(readFileSync(artifact)).digest("hex") }));
  }
  return artifact;
}

const crateLibName = "happier_iroh_node";

const DYLIB_NAMES = {
  darwin: `lib${crateLibName}.dylib`,
  linux: `lib${crateLibName}.so`,
  win32: `${crateLibName}.dll`,
};

const RUST_TARGETS = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
};

/**
 * Holders for Session execution targets (Linux containers/sandboxes reached
 * through a Machine provider; P03 placement "target"). Every build ships both,
 * whatever its host, because any Machine can drive a Linux container of either
 * architecture. Static musl runs unchanged on glibc and musl images.
 */
export const SESSION_TARGET_HOLDER_RUST_TARGETS = Object.freeze({
  x64: "x86_64-unknown-linux-musl",
  arm64: "aarch64-unknown-linux-musl",
});

export function resolveSessionTargetHolderArtifactName(arch) {
  return `targets/happier-session-holder.linux-${arch}-musl`;
}

/** Cross-linking with the toolchain's own lld needs no per-host C cross toolchain. */
const SESSION_TARGET_HOLDER_RUST_FLAGS = "-C linker=rust-lld -C link-self-contained=yes";

export function resolveSessionHolderArtifactName(platform, arch) {
  return `happier-session-holder.${platform}-${arch}${platform === "win32" ? ".exe" : ""}`;
}

export function listSessionHolderArtifactNames() {
  return [
    ...Object.keys(RUST_TARGETS).map(target => resolveSessionHolderArtifactName(...target.split("-"))),
    ...Object.keys(SESSION_TARGET_HOLDER_RUST_TARGETS).map(resolveSessionTargetHolderArtifactName),
  ];
}

/**
 * `crt-static` makes the gnu/msvc holder self-contained (musl is static by
 * default; macOS links libSystem, which every macOS has). It is passed only to
 * the holder's own cargo invocation; the addon is a cdylib and must stay dynamic.
 */
export function resolveSessionHolderRustFlags(target) {
  return /-linux-gnu$|-windows-msvc$/.test(target) ? "-C target-feature=+crt-static" : "";
}

export function resolveArtifactName(platform, arch, { testRelayFixture = false } = {}) {
  const suffix = testRelayFixture ? "-test" : "";
  return `happier-iroh-native-lifecycle${suffix}.${platform}-${arch}.node`;
}

export function resolveRustTarget(platform, arch, { musl = false } = {}) {
  const base = RUST_TARGETS[`${platform}-${arch}`];
  if (!base) {
    throw new Error(
      `@happier-dev/iroh-native has no Rust target for ${platform}-${arch}; supported: ${Object.keys(RUST_TARGETS).join(", ")}`,
    );
  }
  if (musl) {
    if (platform !== "linux") {
      throw new Error(`--musl applies only to Linux targets, not ${platform}-${arch}`);
    }
    return base.replace(/-gnu$/, "-musl");
  }
  return base;
}

async function runCargo(command, args, options) {
  // Callers import this builder and own their stdout; Cargo output is diagnostic.
  const build = spawnSync(command, args, { ...options, stdio: ["inherit", 2, "inherit"] });
  if (build.error) throw build.error;
  if (build.status !== 0) {
    throw Object.assign(new Error(`Cargo failed with status ${build.status ?? "unknown"}`), {
      exitCode: build.status ?? 1,
    });
  }
}

// Source runtime construction and the standalone command share this builder.
// Cargo scratch may be reused; every consumer receives its own physical addon.
export async function buildNodeAddon({
  packageDir = defaultPackageDir,
  env = process.env,
  cargoTargetDir = resolve(env.CARGO_TARGET_DIR || join(packageDir, "rust", "target")),
  testRelayFixture = false,
  /** For callers that have built the Session holders already. */
  addonOnly = false,
  artifactDir = join(packageDir, testRelayFixture ? "native-test" : "native"),
  platform = process.platform,
  arch = process.arch,
  profile = "release",
  musl = false,
  offline = false,
  runCommand = runCargo,
  prepareTargetToolchain = prepareSessionTargetToolchain,
} = {}) {
  const target = resolveRustTarget(platform, arch, { musl });
  let buildEnv = env;
  if (process.platform === "linux" && process.arch === "x64" && platform === "linux" && arch === "arm64" && !musl) {
    if (!offline) {
      const channel = readPinnedRustChannel(readFileSync(join(packageDir, "rust-toolchain.toml"), "utf8"));
      prepareRustToolchain({ platform: "host", channel, targets: [target], env });
    }
    buildEnv = {
      ...env,
      CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER:
        env.CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER || "aarch64-linux-gnu-gcc",
    };
  }
  // Relay-fixture bytes are development-only and must never share the package's
  // publishable `native/` directory with the ordinary lifecycle addon.
  const artifact = await buildArtifact({ packageDir, artifactDir, env, name: resolveArtifactName(platform, arch, { testRelayFixture }),
    readInputIdentity: () => readInputIdentity({ packageDir, configuration: { target, profile, testRelayFixture, rustFlags: env.RUSTFLAGS ?? "" },
      files: ["rust-toolchain.toml", "scripts/build-node-addon.mjs"], folder: "rust" }), compile: async () => {
    const crateDir = join(packageDir, "rust", "happier-iroh-node");
    const cargoArgs = ["build", "--locked", "--manifest-path", join(crateDir, "Cargo.toml"), "--target", target];
    if (profile === "release") {
      cargoArgs.push("--release");
    }
    if (testRelayFixture) {
      cargoArgs.push("--features", "test-relay-fixture");
    }
    if (offline) {
      cargoArgs.push("--offline");
    }

    const pathName = Object.keys(env).find(name => name.toUpperCase() === 'PATH') || 'PATH';
    await runCommand("cargo", cargoArgs, {
      cwd: packageDir,
      env: { ...buildEnv, CARGO_TARGET_DIR: cargoTargetDir,
        [pathName]: [env[pathName], resolveRustCargoBinDir(env)].filter(Boolean).join(delimiter) },
    });

    return join(cargoTargetDir, target, profile, DYLIB_NAMES[platform]);
  } });
  if (!testRelayFixture && !addonOnly) {
    await buildSessionHolder({ packageDir, env: buildEnv, cargoTargetDir, artifactDir, platform, arch, profile, musl, offline, runCommand });
    await buildSessionTargetHolders({ packageDir, env, cargoTargetDir, artifactDir, profile, offline, runCommand, prepareTargetToolchain });
  }
  return artifact;
}

function prepareSessionTargetToolchain({ packageDir, env }) {
  const channel = readPinnedRustChannel(readFileSync(join(packageDir, "rust-toolchain.toml"), "utf8"));
  prepareRustToolchain({ platform: "session-targets", channel, env });
}

export async function buildSessionTargetHolders({
  packageDir = defaultPackageDir,
  /** The target architectures to build (default: every one). */
  arches = Object.keys(SESSION_TARGET_HOLDER_RUST_TARGETS),
  env = process.env,
  cargoTargetDir = resolve(env.CARGO_TARGET_DIR || join(packageDir, "rust", "target")),
  artifactDir = join(packageDir, "native"),
  profile = "release",
  offline = false,
  runCommand = runCargo,
  prepareTargetToolchain = prepareSessionTargetToolchain,
} = {}) {
  const pathName = Object.keys(env).find(name => name.toUpperCase() === 'PATH') || 'PATH';
  const artifacts = [];
  let prepared = offline;
  for (const arch of arches) {
    const target = SESSION_TARGET_HOLDER_RUST_TARGETS[arch];
    if (!target) throw new Error(`No Session target holder for ${arch}`);
    const cargoArgs = ["build", "--locked", "--manifest-path", join(packageDir, "rust", "happier-session-holder", "Cargo.toml"),
      "--bin", "happier-session-holder", "--target", target];
    if (profile === "release") cargoArgs.push("--release");
    if (offline) cargoArgs.push("--offline");
    artifacts.push(await buildArtifact({ packageDir, artifactDir, env, name: resolveSessionTargetHolderArtifactName(arch), executable: true,
      readInputIdentity: () => readSessionTargetHolderInputIdentity({ packageDir, arch, profile }), compile: async () => {
        // Preparation may download the two musl standard libraries; an offline build uses what is installed.
        if (!prepared) await prepareTargetToolchain({ packageDir, env });
        prepared = true;
        await runCommand("cargo", cargoArgs, {
          cwd: packageDir,
          env: { ...env, CARGO_TARGET_DIR: cargoTargetDir, RUSTFLAGS: SESSION_TARGET_HOLDER_RUST_FLAGS,
            [pathName]: [env[pathName], resolveRustCargoBinDir(env)].filter(Boolean).join(delimiter) },
        });
        return join(cargoTargetDir, target, profile, "happier-session-holder");
      } }));
  }
  return artifacts;
}

/**
 * Everything the host Session holder build reads: the holder crate's sources and
 * manifest, the workspace manifest and lock, the Rust pin, the target triple,
 * profile and flags. Source preparation keys holder readiness on this identity.
 */
export function readSessionHolderInputIdentity({
  packageDir = defaultPackageDir,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  profile = "release",
  musl = false,
} = {}) {
  const target = resolveRustTarget(platform, arch, { musl });
  return readHolderInputIdentity({ packageDir, target, profile,
    rustFlags: [env.RUSTFLAGS, resolveSessionHolderRustFlags(target)].filter(Boolean).join(" ") });
}

/** The same identity for a Session target holder (`buildSessionTargetHolders`: its musl target and flags). */
export function readSessionTargetHolderInputIdentity({ packageDir = defaultPackageDir, arch, profile = "release" }) {
  const target = SESSION_TARGET_HOLDER_RUST_TARGETS[arch];
  if (!target) throw new Error(`No Session target holder for ${arch}`);
  return readHolderInputIdentity({ packageDir, target, profile, rustFlags: SESSION_TARGET_HOLDER_RUST_FLAGS });
}

function readHolderInputIdentity({ packageDir, target, profile, rustFlags }) {
  return readInputIdentity({ packageDir, configuration: { target, profile, rustFlags }, folder: "rust/happier-session-holder/src",
    files: ["rust-toolchain.toml", "rust/Cargo.toml", "rust/Cargo.lock", "rust/happier-session-holder/Cargo.toml"] });
}

function readInputIdentity({ packageDir, configuration, files, folder }) {
  const hash = createHash("sha256").update(JSON.stringify(configuration));
  const add = relativePath => hash.update(relativePath).update("\0").update(readIfPresent(join(packageDir, relativePath)) ?? "<absent>").update("\0");
  for (const file of files) add(file);
  const visit = relativeDir => {
    let entries;
    try { entries = readdirSync(join(packageDir, relativeDir), { withFileTypes: true }); }
    catch (error) { if (error?.code === "ENOENT") return; throw error; }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const relativePath = `${relativeDir}/${entry.name}`;
      if (relativePath === "rust/target") continue; // What Cargo made.
      if (entry.isDirectory()) visit(relativePath);
      else add(relativePath);
    }
  };
  visit(folder);
  return hash.digest("hex");
}

export async function buildSessionHolder({
  packageDir = defaultPackageDir,
  env = process.env,
  cargoTargetDir = resolve(env.CARGO_TARGET_DIR || join(packageDir, "rust", "target")),
  artifactDir = join(packageDir, "native"),
  platform = process.platform,
  arch = process.arch,
  profile = "release",
  musl = false,
  offline = false,
  runCommand = runCargo,
} = {}) {
  const target = resolveRustTarget(platform, arch, { musl });
  const cargoArgs = ["build", "--locked", "--manifest-path", join(packageDir, "rust", "happier-session-holder", "Cargo.toml"),
    "--bin", "happier-session-holder", "--target", target];
  if (profile === "release") cargoArgs.push("--release");
  if (offline) cargoArgs.push("--offline");
  const pathName = Object.keys(env).find(name => name.toUpperCase() === 'PATH') || 'PATH';
  const rustFlags = resolveSessionHolderRustFlags(target);
  return await buildArtifact({ packageDir, artifactDir, env, name: resolveSessionHolderArtifactName(platform, arch), executable: platform !== "win32",
    readInputIdentity: () => readSessionHolderInputIdentity({ packageDir, env, platform, arch, profile, musl }), compile: async () => {
      await runCommand("cargo", cargoArgs, {
        cwd: packageDir,
        env: { ...env, CARGO_TARGET_DIR: cargoTargetDir,
          ...(rustFlags ? { RUSTFLAGS: [env.RUSTFLAGS, rustFlags].filter(Boolean).join(" ") } : {}),
          [pathName]: [env[pathName], resolveRustCargoBinDir(env)].filter(Boolean).join(delimiter) },
      });
      return join(cargoTargetDir, target, profile, `happier-session-holder${platform === "win32" ? ".exe" : ""}`);
    } });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  try {
    const profile = argv.includes("--debug") ? "debug" : "release";
    const musl = argv.includes("--musl");
    const offline = argv.includes("--offline");
    const holderOnly = argv.includes("--holder-only");
    // The holder alone can also be built for another architecture whose Rust target is installed.
    const arch = holderOnly && argv.includes("--arch") ? argv[argv.indexOf("--arch") + 1] : process.arch;
    const artifact = holderOnly
      ? await buildSessionHolder({ arch, profile, musl, offline })
      : await buildNodeAddon({ profile, musl, offline,
        testRelayFixture: argv.includes("--test-relay-fixture"), addonOnly: argv.includes("--addon-only") });
    process.stdout.write(`${artifact} (rust target ${resolveRustTarget(process.platform, arch, { musl })}, ${profile})\n`);
    if (holderOnly && argv.includes("--with-target-holders")) {
      for (const target of await buildSessionTargetHolders({ profile, offline })) process.stdout.write(`${target}\n`);
    }
  } catch (error) {
    process.stderr.write(`Unable to build Iroh native artifacts: ${error.message}\n`);
    process.exitCode = error.exitCode ?? 1;
  }
}
