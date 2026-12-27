import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import test from 'node:test';

const repoRoot = new URL('../../', import.meta.url);

async function read(relativePath) {
  return readFile(new URL(relativePath, repoRoot), 'utf8');
}

test('the Iroh package owns one pinned Rust command and existing CI consumes it', async () => {
  const packageJson = JSON.parse(await read('packages/iroh-native/package.json'));
  const workflow = await read('.github/workflows/tests.yml');
  const wasmBindgenAction = await read('.github/actions/install-ci-wasm-bindgen/action.yml');
  const rustLock = await read('packages/iroh-native/rust/Cargo.lock');
  assert.match(packageJson.scripts['test:rust:local'], /cargo test --locked[\s\S]*--workspace --all-targets/u);
  assert.match(
    packageJson.scripts['test:rust:local'],
    /cargo test --locked[\s\S]*-p happier-iroh-core --all-targets --features test-relay-fixture/u,
  );
  assert.match(packageJson.scripts['test:rust:local'], /verify-browser-iroh-wasm\.mjs/u);
  assert.match(workflow, /uses: \.\/\.github\/actions\/install-ci-wasm-bindgen[\s\S]*Run the canonical pinned Rust suite[\s\S]*pnpm --filter @happier-dev\/iroh-native run test:rust/u);
  assert.match(wasmBindgenAction, /cargo install wasm-bindgen-cli --version "\$WASM_BINDGEN_VERSION" --locked/u);
  const lockedVersion = rustLock.match(/name = "wasm-bindgen"\nversion = "([^"]+)"/u)?.[1];
  assert.ok(lockedVersion);
  assert.equal(wasmBindgenAction.match(/WASM_BINDGEN_VERSION: '([^']+)'/u)?.[1], lockedVersion);
});

test('native packaging smoke builds the Iroh workspace dependency closure before verification', async () => {
  for (const [file, stepName] of [
    ['release.yml', 'Build and load the target Iroh lifecycle addon'],
    ['release-build-server.yml', 'Build and load the target Iroh lifecycle addon'],
    ['tests.yml', 'Prepare the native Iroh runtime through its package owner'],
  ]) {
    const workflow = await read(`.github/workflows/${file}`);
    const step = workflow.split(`      - name: ${stepName}\n`)[1]?.split('\n      - name: ')[0];
    assert.ok(step, `${file} has the native Iroh preparation step`);
    assert.match(
      step,
      /^\s*pnpm --filter @happier-dev\/iroh-native\.\.\. run build\s*\n\s*pnpm --filter @happier-dev\/iroh-native run build:native\s*\n\s*pnpm --filter @happier-dev\/iroh-native run verify:native$/mu,
      `${file} builds the declared workspace dependencies before loading the native entry`,
    );
  }
});

test('CLI native release matrix builds and loads the Iroh addon from the packaged payload', async () => {
  const [workflow, builder, packageJsonSource] = await Promise.all([
    read('.github/workflows/release.yml'),
    read('scripts/pipeline/release/build-cli-binaries.mjs'),
    read('packages/iroh-native/package.json'),
  ]);
  const packageJson = JSON.parse(packageJsonSource);

  assert.match(workflow, /rustup toolchain install 1\.94\.1 --profile minimal/u);
  assert.match(workflow, /rustup default 1\.94\.1/u);
  assert.match(
    workflow,
    /pnpm --filter @happier-dev\/iroh-native run build:native[\s\S]*?pnpm --filter @happier-dev\/iroh-native run verify:native/u,
  );
  assert.match(workflow, /verify:native:bun/u);
  assert.match(workflow, /verify:native:lifecycle/u);
  assert.match(
    workflow,
    /if: matrix\.platform_key == 'windows-x64'[\s\S]*?verify:native:windows/u,
  );
  assert.match(packageJson.scripts['verify:native:lifecycle'], /nodeNativeLifecycle\.test\.ts/u);
  assert.match(packageJson.scripts['verify:native:windows'], /windows_key_[\s\S]*stopping_acceptor_joins_an_active/u);
  assert.match(workflow, /bun build --compile --target "\$BUN_TARGET"/u);
  assert.match(workflow, /platform_key: windows-x64[\s\S]*?iroh_addon_target: win32-x64/u);
  assert.match(workflow, /happier-iroh-native-lifecycle\.\$\{IROH_ADDON_TARGET\}\.node/u);
  assert.match(workflow, /--package-root "\$PACKAGED_IROH_ROOT"/u);
  assert.match(builder, /includeIrohNativeReleaseEvidence:\s*true/u);
  assert.match(
    workflow,
    /generate-native-release-evidence\.mjs[\s\S]*?--output-dir "\$\{PACKAGED_IROH_ROOT\}\/release-evidence"[\s\S]*?--check/u,
  );
  assert.match(workflow, /PACKAGED_IROH_SMOKE[\s\S]*?"\$PACKAGED_IROH_SMOKE"/u);
});

test('the addon smoke accepts an explicit package root for packaged hosts', async () => {
  const smoke = await read('packages/iroh-native/scripts/verify-node-addon-load.mjs');
  assert.match(smoke, /--package-root/u);
  assert.match(smoke, /loadIrohNodeNative/u);
  assert.match(smoke, /addonBytes/u);
  assert.match(smoke, /addonLoadMilliseconds/u);
  assert.match(smoke, /endpointStartupMilliseconds/u);
  assert.doesNotMatch(smoke, /MAX_(?:ADDON_BYTES|STARTUP_MILLISECONDS)/u);
});

test('server release builds and loads one native Iroh leaf on each supported target', async () => {
  const [workflow, builder, packageJsonSource] = await Promise.all([
    read('.github/workflows/release-build-server.yml'),
    read('scripts/pipeline/release/build-server-binaries.mjs'),
    read('packages/iroh-native/package.json'),
  ]);
  const packageJson = JSON.parse(packageJsonSource);

  for (const [platformKey, runner, serverTarget, bunTarget, addonTarget] of [
    ['linux-x64', 'ubuntu-24.04', 'linux-x64', 'bun-linux-x64-baseline', 'linux-x64'],
    ['linux-arm64', 'ubuntu-24.04-arm', 'linux-arm64', 'bun-linux-arm64', 'linux-arm64'],
    ['darwin-x64', 'macos-15-intel', 'darwin-x64', 'bun-darwin-x64', 'darwin-x64'],
    ['darwin-arm64', 'macos-15', 'darwin-arm64', 'bun-darwin-arm64', 'darwin-arm64'],
    ['windows-x64', 'windows-2025', 'windows-x64', 'bun-windows-x64', 'win32-x64'],
  ]) {
    assert.match(
      workflow,
      new RegExp(
        `platform_key: ${platformKey}[\\s\\S]*?runner: ${runner}[\\s\\S]*?server_target: ${serverTarget}`
        + `[\\s\\S]*?bun_target: ${bunTarget}[\\s\\S]*?iroh_addon_target: ${addonTarget}`,
        'u',
      ),
    );
  }
  assert.match(workflow, /rustup toolchain install 1\.94\.1 --profile minimal/u);
  assert.match(workflow, /rustup default 1\.94\.1/u);
  assert.match(
    workflow,
    /pnpm --filter @happier-dev\/iroh-native run build:native[\s\S]*?pnpm --filter @happier-dev\/iroh-native run verify:native/u,
  );
  assert.match(workflow, /verify:native:lifecycle/u);
  assert.match(
    workflow,
    /if: matrix\.platform_key == 'windows-x64'[\s\S]*?verify:native:windows/u,
  );
  assert.match(packageJson.scripts['verify:native:lifecycle'], /nodeNativeLifecycle\.test\.ts/u);
  assert.match(packageJson.scripts['verify:native:windows'], /windows_key_[\s\S]*stopping_acceptor_joins_an_active/u);
  assert.match(workflow, /--targets "\$SERVER_TARGET"/u);
  assert.match(workflow, /PACKAGED_IROH_ROOT="\$\{PACKAGED_PAYLOAD_PATH\}\/node_modules\/@happier-dev\/iroh-native"/u);
  assert.match(workflow, /happier-iroh-native-lifecycle\.\$\{IROH_ADDON_TARGET\}\.node/u);
  assert.match(workflow, /bun build --compile --target "\$BUN_TARGET"/u);
  assert.match(workflow, /"\$PACKAGED_IROH_SMOKE"/u);
  assert.match(builder, /includeIrohNativeReleaseEvidence:\s*true/u);
  assert.match(
    workflow,
    /generate-native-release-evidence\.mjs[\s\S]*?--output-dir "\$\{PACKAGED_IROH_ROOT\}\/release-evidence"[\s\S]*?--check/u,
  );
  assert.doesNotMatch(workflow, /--targets[^\n]*musl/u);
});

test('both release jobs check the unpacked archive with scripts that exist in the checkout', async () => {
  // The archives carry the addon and its notices, never the package's own scripts.
  for (const [file, stepName] of [
    ['release.yml', 'Run retained conformance harness against the packaged wrapper'],
    ['release-build-server.yml', 'Verify extracted server archive loads its packaged Iroh addon'],
  ]) {
    const workflow = await read(`.github/workflows/${file}`);
    const step = workflow.split(`      - name: ${stepName}\n`)[1]?.split('\n      - name: ')[0];
    assert.ok(step, `${file} has the unpacked archive check`);
    const calls = [...step.matchAll(/^ +(node|bun) "([^"]*)\/packages\/iroh-native\/scripts\/([^"]+)"/gmu)];
    assert.deepEqual(calls.map(([, runtime, root, script]) => [runtime, root, script]), [
      ['node', '${GITHUB_WORKSPACE}', 'generate-native-release-evidence.mjs'],
      ['node', '${GITHUB_WORKSPACE}', 'verify-node-addon-load.mjs'],
      ['bun', '${GITHUB_WORKSPACE}', 'verify-node-addon-load.mjs'],
    ], file);
    assert.equal(step.match(/verify-node-addon-load\.mjs" --package-root "\$PACKAGED_IROH_ROOT"/gu)?.length, 2, file);
    for (const [, , , script] of calls) await access(new URL(`packages/iroh-native/scripts/${script}`, repoRoot));
  }
});

test('Linux releases load the packaged addon on the oldest supported C library', async () => {
  // The build host is newer, so its own load check stays green for an addon older systems refuse.
  for (const file of ['release.yml', 'release-build-server.yml']) {
    const workflow = await read(`.github/workflows/${file}`);
    assert.match(
      workflow,
      /\n +"\$PACKAGED_IROH_SMOKE"\n +if \[ "\$RUNNER_OS" = Linux \]; then\n(?: +#.*\n)* +docker run --rm -v "\$PACKAGED_PAYLOAD_PATH:\$PACKAGED_PAYLOAD_PATH:ro" ubuntu:22\.04@sha256:[0-9a-f]{64} "\$PACKAGED_IROH_SMOKE"\n +fi\n/u,
      file,
    );
  }
});
