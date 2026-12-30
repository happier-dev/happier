import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createTempFixture } from '../../../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { buildNodeAddon, resolveArtifactName, resolveRustTarget, resolveSessionHolderArtifactName, resolveSessionTargetHolderArtifactName, SESSION_TARGET_HOLDER_RUST_TARGETS } from './build-node-addon.mjs';

test('native addon uses an explicitly shared Cargo target for compilation and artifact discovery', { skip: process.platform === 'win32' }, async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-iroh-shared-target-' });
  const bin = join(root, 'bin'), target = join(root, 'cargo-target');
  await mkdir(bin);
  // Cargo is the external process boundary; its fixture emits a real file at
  // the requested target so the real build script must discover that output.
  await writeFile(join(bin, 'cargo'), `#!/bin/sh\n[ "$CARGO_TARGET_DIR" = "$EXPECTED_CARGO_TARGET" ] || exit 23\ncase "$*" in *happier-session-holder*) out=happier-session-holder ;; *) out=libhappier_iroh_node.${process.platform === 'darwin' ? 'dylib' : 'so'} ;; esac\nwhile [ "$1" != --target ]; do shift; done\nshift\nmkdir -p "$CARGO_TARGET_DIR/$1/release"\nprintf fixture > "$CARGO_TARGET_DIR/$1/release/$out"\necho fixture-cargo-stdout\n`, { mode: 0o755 });
  // Run copies of the real builder and its toolchain helper in scratch so no
  // package-native output is replaced by a fixture.
  const scriptDir = join(root, 'package', 'scripts');
  await mkdir(scriptDir, { recursive: true });
  for (const name of ['build-node-addon.mjs', 'ensure-rust-toolchain.mjs']) {
    await writeFile(join(scriptDir, name), await readFile(new URL(name, import.meta.url)));
  }
  const result = spawnSync(process.execPath, [join(scriptDir, 'build-node-addon.mjs'), '--offline'], {
    encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, CARGO_TARGET_DIR: target, EXPECTED_CARGO_TARGET: target },
  });
  assert.equal(result.status, 0, result.stderr);
  // The source-runtime producer imports buildNodeAddon and parses its own stdout
  // as JSON, so Cargo output is diagnostic and must stay on stderr.
  assert.ok(!result.stdout.includes('fixture-cargo-stdout'), 'Cargo output must not reach stdout');
  await access(join(root, 'package', 'native', `happier-iroh-native-lifecycle.${process.platform}-${process.arch}.node`));
  await access(join(root, 'package', 'native', `happier-session-holder.${process.platform}-${process.arch}`));
  for (const arch of ['x64', 'arm64']) await access(join(root, 'package', 'native', resolveSessionTargetHolderArtifactName(arch)));
});

for (const [platform, arch, rustTarget, dylib] of [
  ['linux', 'x64', 'x86_64-unknown-linux-gnu', 'libhappier_iroh_node.so'],
  ['linux', 'arm64', 'aarch64-unknown-linux-gnu', 'libhappier_iroh_node.so'],
  ['darwin', 'x64', 'x86_64-apple-darwin', 'libhappier_iroh_node.dylib'],
  ['darwin', 'arm64', 'aarch64-apple-darwin', 'libhappier_iroh_node.dylib'],
  ['win32', 'x64', 'x86_64-pc-windows-msvc', 'happier_iroh_node.dll'],
]) test(`isolated addon staging uses the canonical ${platform}-${arch} target`, async t => {
  const { root } = await createTempFixture(t, { prefix: 'happier-addon-stage-' });
  const packageDir = join(root, 'captured-package');
  const artifactDir = join(root, 'runtime/native');
  const cargoTargetDir = join(root, 'cargo');
  const bytes = Buffer.from([0, 255, 4, 128]);
  const holderBytes = Buffer.from([7, 7, 7]);
  const holderRustFlags = [];
  const targetHolderBuilds = [];
  const artifact = await buildNodeAddon({ packageDir, artifactDir, cargoTargetDir, platform, arch,
    offline: true,
    runCommand: async (command, args, options) => {
      assert.equal(command, 'cargo');
      assert.equal(options.cwd, packageDir);
      const requested = args[args.indexOf('--target') + 1];
      if (requested.endsWith('-linux-musl')) {
        // Container-target holders: static musl for both Linux architectures, linked by the toolchain's own lld on every host.
        targetHolderBuilds.push([requested, options.env.RUSTFLAGS]);
        const output = join(cargoTargetDir, requested, 'release', 'happier-session-holder');
        await mkdir(dirname(output), { recursive: true });
        await writeFile(output, Buffer.from(requested));
        return;
      }
      assert.equal(requested, rustTarget);
      assert.equal(options.env.CARGO_TARGET_DIR, cargoTargetDir);
      const holder = args.includes('happier-session-holder');
      if (holder) holderRustFlags.push(options.env.RUSTFLAGS ?? '');
      else assert.equal(options.env.RUSTFLAGS, undefined);
      const output = join(cargoTargetDir, rustTarget, 'release',
        holder ? `happier-session-holder${platform === 'win32' ? '.exe' : ''}` : dylib);
      await mkdir(dirname(output), { recursive: true });
      await writeFile(output, holder ? holderBytes : bytes);
    } });
  assert.equal(artifact, join(artifactDir, resolveArtifactName(platform, arch)));
  assert.deepEqual(await readFile(artifact), bytes);
  // The holder ships beside the addon; it is static wherever the libc is not
  // guaranteed (gnu, msvc), and macOS keeps its system libSystem link.
  assert.deepEqual(await readFile(join(artifactDir, resolveSessionHolderArtifactName(platform, arch))), holderBytes);
  assert.deepEqual(holderRustFlags, [platform === 'darwin' ? '' : '-C target-feature=+crt-static']);
  assert.deepEqual(targetHolderBuilds, Object.values(SESSION_TARGET_HOLDER_RUST_TARGETS).map(target => [target, '-C linker=rust-lld -C link-self-contained=yes']));
  for (const [targetArch, target] of Object.entries({ x64: 'x86_64-unknown-linux-musl', arm64: 'aarch64-unknown-linux-musl' })) {
    assert.deepEqual(await readFile(join(artifactDir, resolveSessionTargetHolderArtifactName(targetArch))), Buffer.from(target));
  }
});

test('what was built from the same sources is taken, also for a capture of the checkout, and anything else is compiled', async t => {
  const { root } = await createTempFixture(t, { prefix: 'happier-addon-reuse-' });
  const checkout = join(root, 'checkout/packages/iroh-native'), capture = join(root, 'capture/packages/iroh-native');
  const write = async (path, text) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };
  for (const packageDir of [checkout, capture]) await write(join(packageDir, 'rust/happier-session-holder/src/main.rs'), 'one');
  let compiled = 0;
  const build = async (packageDir, options = {}) => {
    const before = compiled;
    const cargoTargetDir = join(root, 'cargo');
    const artifact = await buildNodeAddon({ packageDir, cargoTargetDir, offline: true, platform: 'linux', arch: 'x64', ...options,
      runCommand: async (_command, args) => {
        compiled += 1;
        await write(join(cargoTargetDir, args[args.indexOf('--target') + 1], 'release',
          args.includes('--bin') ? 'happier-session-holder' : 'libhappier_iroh_node.so'), `built ${compiled}`);
      } });
    return [compiled - before, await readFile(artifact, 'utf8')];
  };
  assert.deepEqual(await build(checkout), [4, 'built 1']);
  await write(join(checkout, 'rust/target/release/made-by-cargo'), '');
  assert.deepEqual(await build(checkout), [0, 'built 1']);
  const runtime = { artifactDir: join(root, 'runtime'), env: { ...process.env, HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: join(root, 'checkout') } };
  assert.deepEqual(await build(capture, runtime), [0, 'built 1']);
  await access(join(root, 'runtime', resolveSessionTargetHolderArtifactName('arm64')));
  // Not the bytes that were built, or not from these sources.
  await write(join(checkout, 'native', resolveArtifactName('linux', 'x64')), 'other bytes');
  assert.deepEqual(await build(capture, runtime), [1, 'built 5']);
  await write(join(capture, 'rust/happier-session-holder/src/main.rs'), 'two');
  assert.deepEqual(await build(capture, runtime), [4, 'built 6']);
});

test('a Cargo failure never publishes an addon', async t => {
  const { root } = await createTempFixture(t, { prefix: 'happier-addon-refusal-' });
  const failure = new Error('Cargo refused the source');
  await assert.rejects(buildNodeAddon({ packageDir: root, artifactDir: join(root, 'native'),
    runCommand: async () => { throw failure; } }), error => error === failure);
  await assert.rejects(readFile(join(root, 'native', resolveArtifactName(process.platform, process.arch))), { code: 'ENOENT' });
});

test('Linux x64 prepares and links the ARM64 addon and host holder', { skip: process.platform !== 'linux' || process.arch !== 'x64' }, async t => {
  const { root } = await createTempFixture(t, { prefix: 'happier-addon-cross-' });
  const target = resolveRustTarget('linux', 'arm64');
  const installed = join(root, 'installed-target');
  await writeFile(join(root, 'rust-toolchain.toml'), '[toolchain]\nchannel = "fixture"\n');
  await writeFile(join(root, 'rustup'), `#!/bin/sh
case "$1 $2" in
  "target list") if [ -f "$INSTALLED_TARGET" ]; then cat "$INSTALLED_TARGET"; fi ;;
  "target add") [ "$4" = fixture ] || exit 23; printf '%s\\n' "$5" > "$INSTALLED_TARGET" ;;
esac
`, { mode: 0o755 });
  const artifactDir = join(root, 'native');
  const cargoTargetDir = join(root, 'cargo');
  await buildNodeAddon({
    packageDir: root, artifactDir, cargoTargetDir, platform: 'linux', arch: 'arm64',
    env: { PATH: root + ':' + process.env.PATH, CARGO_HOME: root, INSTALLED_TARGET: installed },
    prepareTargetToolchain: () => undefined,
    runCommand: async (_command, args, { env }) => {
      const requested = args[args.indexOf('--target') + 1];
      if (requested === target) {
        assert.equal(await readFile(installed, 'utf8').catch(() => ''), target + '\n');
        assert.equal(env.CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER, 'aarch64-linux-gnu-gcc');
      }
      const output = join(cargoTargetDir, requested, 'release',
        args.includes('--bin') ? 'happier-session-holder' : 'libhappier_iroh_node.so');
      await mkdir(dirname(output), { recursive: true });
      await writeFile(output, requested);
    },
  });
  for (const name of [resolveArtifactName('linux', 'arm64'), resolveSessionHolderArtifactName('linux', 'arm64')]) {
    assert.equal(await readFile(join(artifactDir, name), 'utf8'), target);
  }
});

test('musl retains canonical Node artifact naming and only changes the Cargo target', () => {
  assert.equal(resolveRustTarget('linux', 'arm64', { musl: true }), 'aarch64-unknown-linux-musl');
  assert.equal(resolveArtifactName('linux', 'arm64'), 'happier-iroh-native-lifecycle.linux-arm64.node');
  assert.throws(() => resolveRustTarget('darwin', 'arm64', { musl: true }));
});

test('addon builds can use the provisioned user Cargo bin without changing existing Path precedence', async t => {
  const { root } = await createTempFixture(t, { prefix: 'happier-addon-cargo-env-' });
  const stopped = new Error('stop at Cargo boundary');
  await assert.rejects(buildNodeAddon({ packageDir: root,
    env: { Path: '/existing-tools', CARGO_HOME: join(root, 'cargo-home') },
    runCommand: async (_command, _args, options) => {
      const { delimiter } = await import('node:path');
      assert.equal(options.env.Path, `/existing-tools${delimiter}${join(root, 'cargo-home/bin')}`);
      assert.equal(Object.hasOwn(options.env, 'PATH'), false);
      throw stopped;
    } }), error => error === stopped);
});
