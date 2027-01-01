import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

import { resolveTauriChannelConfigFile } from '../pipeline/tauri/channel-config.mjs';
import { resolveMobileReleaseMetadata } from '../pipeline/expo/mobile-release-environments.mjs';
import { resolvePublishedInstallerAssetForTag } from '../pipeline/release/installers/catalog.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('alpha desktop selects its own executable, deep link and updater feed', () => {
  const file = resolveTauriChannelConfigFile('alpha');
  assert.equal(file, 'tauri.alpha.conf.json');
  const config = JSON.parse(read(`../../apps/ui/src-tauri/${file}`));
  assert.equal(config.productName, 'Happier (alpha)');
  assert.equal(config.mainBinaryName, 'happier-desktop-alpha');
  assert.equal(config.identifier, 'dev.happier.app.alpha');
  assert.deepEqual(config.plugins['deep-link'].desktop.schemes, ['happier-alpha']);
  assert.match(config.plugins.updater.endpoints[0], /\/ui-desktop-alpha\/latest-v2\.json$/);
  const output = execFileSync(process.execPath, [
    'scripts/pipeline/tauri/prepare-publish-assets.mjs',
    '--environment', 'alpha', '--ui-version', '0.3.4',
    '--repo', 'happier-dev/happier', '--dry-run',
  ], { encoding: 'utf8', env: { ...process.env, GITHUB_RUN_NUMBER: '123' } });
  assert.match(output, /version=0\.3\.4-alpha\.123 release_tag=ui-desktop-alpha/);
});

test('alpha mobile release selects dedicated native profiles and rolls the APK', () => {
  const eas = JSON.parse(read('../../apps/ui/eas.json'));
  assert.equal(eas.build.alpha.distribution, 'store');
  assert.equal(eas.build.alpha.channel, 'alpha');
  assert.equal(eas.build['alpha-apk'].extends, 'alpha');
  assert.equal(eas.build['alpha-apk'].android.buildType, 'apk');
  assert.equal(eas.submit.alpha.ios.bundleIdentifier, 'dev.happier.app.alpha');
  assert.equal(eas.submit.alpha.ios.ascAppId, '6841081113');
  assert.equal(resolveMobileReleaseMetadata({ environment: 'alpha', appVersion: '0.3.4' }).tag, 'ui-mobile-alpha');
});

test('alpha iOS submit admits the alpha profile for TestFlight', () => {
  const output = execFileSync(process.execPath, [
    'scripts/pipeline/expo/submit.mjs', '--environment', 'alpha', '--platform', 'ios',
    '--path', 'out/happier-alpha-ios.ipa', '--interactive', 'false', '--dry-run',
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      APPLE_API_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
    },
  });
  assert.match(output, /submit .*--platform ios .*--profile alpha(?: |$)/m);
});

test('alpha OTA refuses a 0.2 runtime override', () => {
  const ota = spawnSync(process.execPath, [
    'scripts/pipeline/expo/ota-update.mjs', '--environment', 'alpha', '--platform', 'ios',
    '--phase', 'prepare', '--runtime-version', '0.2.14-native', '--dry-run',
  ], { encoding: 'utf8' });
  assert.notEqual(ota.status, 0);
  assert.match(ota.stderr, /Alpha OTA must use the alpha runtime version/);
});

test('Bash accepts --channel alpha and resolves dedicated rolling tags', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'happier-alpha-installer-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'curl'), '#!/usr/bin/env bash\nprintf \'%s\' \'{"assets":[]}\'\n', { mode: 0o755 });
  for (const product of ['cli', 'server', 'stack']) {
    const result = spawnSync('bash', ['scripts/release/installers/install.sh', '--channel', 'alpha'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, PATH: home + delimiter + process.env.PATH,
        HAPPIER_PRODUCT: product, HAPPIER_NONINTERACTIVE: '1', HAPPIER_NO_PATH_UPDATE: '1',
        HAPPIER_GITHUB_TOKEN: '', GITHUB_TOKEN: '', HAPPIER_RELEASE_ASSETS_DIR: '' },
    });
    assert.match(result.stdout, new RegExp(`Fetching ${product}-alpha release metadata`), result.stderr);
  }
});

test('Bash keeps the alpha out of a folder of the person\'s choice that 0.2 uses', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'happier-alpha-chosen-folder-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'curl'), '#!/usr/bin/env bash\nprintf \'%s\' \'{"assets":[]}\'\n', { mode: 0o755 });
  const alphaRoot = join(home, '.happier-alpha', 'cli-alpha');
  mkdirSync(join(alphaRoot, 'current'), { recursive: true });
  const chosen = join(home, 'chosen');
  mkdirSync(chosen);
  const log = join(home, 'service.log');
  const run = (...args) => spawnSync('bash', ['scripts/release/installers/install.sh', '--channel', 'alpha', ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, PATH: home + delimiter + process.env.PATH, HAPPIER_HOME_DIR: chosen, HAPPIER_INSTALL_DIR: '',
      HAPPIER_PRODUCT: 'cli', HAPPIER_NONINTERACTIVE: '1', HAPPIER_NO_PATH_UPDATE: '1', HAPPIER_WITH_DAEMON: '1',
      HAPPIER_GITHUB_TOKEN: '', GITHUB_TOKEN: '', HAPPIER_RELEASE_ASSETS_DIR: '', HAPPIER_TEST_LOG: log },
  });
  const homeOfTheService = () => {
    mkdirSync(join(alphaRoot, 'current'), { recursive: true });
    writeFileSync(join(alphaRoot, 'current', 'happier'), [
      '#!/usr/bin/env bash',
      'if [[ "$*" == "service uninstall --help --json" ]]; then echo \'{"options":["--install-root"]}\'; exit 0; fi',
      'printf "%s" "${HAPPIER_HOME_DIR:-unset}" > "$HAPPIER_TEST_LOG"',
    ].join('\n'), { mode: 0o755 });
    const result = run('--uninstall');
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(log, 'utf8');
  };
  const told = /Another Happier uses .*chosen\. The alpha keeps its own data in .*\.happier-alpha\./;

  // Nobody else's yet: the person's choice counts.
  assert.equal(homeOfTheService(), chosen);
  assert.doesNotMatch(run().stderr, told);

  writeFileSync(join(chosen, 'settings.json'), '{\n  "machineIdByServerId": { "cloud": "machine-1" }\n}');
  assert.equal(homeOfTheService(), 'unset');
  assert.match(run().stderr, told);
});

test('Bash uninstalls halpha and its service without touching the stable payload', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'happier-alpha-uninstall-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const installDir = join(home, '.happier');
  const alphaRoot = join(installDir, 'cli-alpha');
  const stableRoot = join(installDir, 'cli');
  const binDir = join(home, 'bin');
  const log = join(home, 'uninstall.log');
  mkdirSync(binDir);
  mkdirSync(join(alphaRoot, 'current'), { recursive: true });
  mkdirSync(stableRoot);
  const shim = join(binDir, 'halpha');
  writeFileSync(shim, 'alpha shim');
  writeFileSync(join(alphaRoot, 'current', 'happier'), [
    '#!/usr/bin/env bash',
    'if [[ "$*" == "service uninstall --help --json" ]]; then echo \'{"options":["--install-root"]}\'; exit 0; fi',
    'printf "%s\\n" "$*" "${HAPPIER_DAEMON_SERVICE_CHANNEL:-unset}" "${HAPPIER_HOME_DIR:-unset}" > "$HAPPIER_TEST_LOG"',
  ].join('\n'), { mode: 0o755 });
  const result = spawnSync('bash', ['scripts/release/installers/install.sh', '--uninstall', '--channel', 'alpha'], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, HAPPIER_PRODUCT: 'cli', HAPPIER_NONINTERACTIVE: '1',
      HAPPIER_INSTALL_DIR: installDir, HAPPIER_BIN_DIR: binDir, HAPPIER_HOME_DIR: '',
      HAPPIER_WITH_DAEMON: '1', HAPPIER_TEST_LOG: log },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
    `service uninstall --all --install-root ${alphaRoot} --yes`, 'alpha', 'unset',
  ]);
  assert.equal(existsSync(alphaRoot), false);
  assert.equal(existsSync(shim), false);
  assert.equal(existsSync(stableRoot), true);
});

test('alpha installer artifacts default to alpha and match their canonical sources', () => {
  for (const [platform, extension] of [['linux', '.sh'], ['win32', '.ps1']]) {
    assert.deepEqual(resolvePublishedInstallerAssetForTag({ platform, tag: 'cli-alpha' }),
      { tag: 'cli-alpha', installer: `install-alpha${extension}` });
  }
  const bash = read('../../apps/website/public/install-alpha.sh');
  assert.equal(read('../../apps/website/public/install-alpha'), bash);
  assert.match(bash, /CHANNEL="\$\{HAPPIER_CHANNEL:-alpha\}"/);
  assert.match(read('../../apps/website/public/install-alpha.ps1'), /\$Channel = .*else \{ "alpha" \}/);
  execFileSync(process.execPath, ['scripts/pipeline/release/sync-installers.mjs', '--check']);
});
