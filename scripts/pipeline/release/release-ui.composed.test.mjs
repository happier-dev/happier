import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveRollingPublishVersion } from './lib/rolling-version-allocation.mjs';
import { executeDesktopNode } from './release-desktop-node.mjs';
import { executeMobileNode } from './release-mobile-node.mjs';
import { devIosNodeIds, planGraph, RELEASE_NODES } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';
import { createReleaseNodeExecutor } from './release-node.mjs';
import { renderHostedReleaseSummary } from './summarize-release-status.mjs';
import { resolveReleaseResume } from './resolve-release-resume.mjs';

const sourceSha = 'a'.repeat(40);
const controlSha = 'b'.repeat(40);
const operationId = 'rel_ui_fixture';
const productionAppKeys = {
  POSTHOG_API_KEY: 'phc_fixture',
  SENTRY_DSN: `https://${'a'.repeat(32)}@sentry.example.test/1`,
};
const request = {
  sourceSha, controlSha, operationId, repository: 'happier-dev/happier',
  environment: 'dev', ciRunId: '23', versions: { desktop: '1.2.3-dev.1', mobile: '1.2.3' },
  baseVersions: { desktop: '1.2.3', mobile: '1.2.3' }, deployTargets: ['ui'],
};

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'release-ui-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('two local desktop dev releases advance the published desktop version', async (t) => {
  const root = await directory(t);
  const published = join(root, 'tags');
  await writeFile(published, 'ui-desktop-dev\n');
  await writeFile(join(root, 'gh'), `#!/bin/bash
case "$2" in
  list) cat "${published}";;
  download) echo '{"version":"1.2.3-dev.42"}';;
  *) exit 1;;
esac
`, { mode: 0o755 });
  const allocate = () => resolveRollingPublishVersion({
    productId: 'ui-desktop', channel: 'publicdev', baseVersion: '1.2.3', repoRoot: root,
    env: { GH_REPO: request.repository, PATH: root + delimiter + process.env.PATH },
  });
  const first = await allocate();
  await writeFile(published, `ui-desktop-dev\nui-desktop-v${first.version}\n`);
  const second = await allocate();
  assert.equal(first.version, '1.2.3-dev.43');
  assert.equal(second.version, '1.2.3-dev.44');
});

test('the local runner publishes an OTA-only release without touching the APK', async (t) => {
  const operationDir = await directory(t);
  const ran = [];
  await runRelease({
    mode: 'local', platform: 'darwin', operationDir,
    admit: async () => ({ ...request, uiExpoAction: 'ota', desktopMode: 'none' }),
    execute: async ({ id }) => { ran.push(id); return { sourceSha }; },
    dispatch: async (nodes) => {
      for (const { id } of nodes) ran.push(id);
      return Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha }]));
    },
  });
  assert.deepEqual(ran.sort(), ['mobile:prepare-ota', 'mobile:publish-ota']);
});

test('dev Android and iOS graph builds select profiles accepted by the real EAS build entry point', async (t) => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const nativeBuild = fileURLToPath(new URL('../expo/native-build.mjs', import.meta.url));
  const admitted = { ...request, uiExpoAction: 'full', desktopMode: 'none' };
  const apk = planGraph(admitted).find(({ id }) => id === 'mobile:build-apk');
  const ios = RELEASE_NODES.find(({ id }) => id === devIosNodeIds(false)[0]);
  for (const [node, profile] of [[apk, 'publicdev-apk'], [ios, 'publicdev']]) {
    await t.test(node.id, async (t) => {
      const dir = await directory(t);
      const result = await executeMobileNode(node, {
        admitted, dir, controlRoot: root, candidate: async () => root,
        trusted: async () => ({ env: {} }), readAppKeys: () => ({}),
        async run(_root, script, args, { cwd, env }) {
          assert.equal(script, 'expo/native-build');
          const output = execFileSync(process.execPath, [nativeBuild, ...args, '--dry-run'], { cwd, env, encoding: 'utf8' });
          assert.match(output, new RegExp(`--profile ${profile}(?: |$)`, 'm'));
          // The dry run resolves the actual profile without invoking EAS or emitting build metadata.
          await writeFile(join(dir, 'build.json'), JSON.stringify({ skipped: true }));
        },
      });
      assert.equal(result.skipped, true);
    });
  }
});

test('retrying TestFlight uses the original iOS build identity and does not rebuild or submit', async (t) => {
  const operationDir = await directory(t);
  const ipa = join(operationDir, 'fixture.ipa');
  execFileSync('python3', ['-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as archive:
    archive.writestr('Payload/Happier.app/Info.plist', '''<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.happier.app</string>
<key>CFBundleShortVersionString</key><string>1.2.3</string>
<key>CFBundleVersion</key><string>79</string>
</dict></plist>''')
`, ipa]);
  const admitted = { ...request, uiExpoAction: 'native_submit', desktopMode: 'none' };
  const root = join(operationDir, 'control');
  const log = join(operationDir, 'calls.jsonl');
  await mkdir(join(root, 'scripts/pipeline/expo'), { recursive: true });
  const commands = {
    'native-build': `
      const artifact = args[args.indexOf('--artifact-out') + 1];
      copyFileSync(${JSON.stringify(ipa)}, artifact);
      writeFileSync(args[args.indexOf('--out') + 1], JSON.stringify({ platform: 'ios', mode: 'local', artifactPath: artifact }));
    `,
    submit: `assert.deepEqual(readFileSync(args[args.indexOf('--path') + 1]), readFileSync(${JSON.stringify(ipa)}));`,
    'testflight-distribute': `if (calls.filter(({ name }) => name === 'testflight-distribute').length === 1) process.exit(1);`,
  };
  for (const [name, effect] of Object.entries(commands)) {
    await writeFile(join(root, 'scripts/pipeline/expo', `${name}.mjs`), `
      import assert from 'node:assert/strict';
      import { appendFileSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
      const log = ${JSON.stringify(log)};
      const args = process.argv.slice(2);
      appendFileSync(log, JSON.stringify({ name: ${JSON.stringify(name)}, args }) + '\\n');
      const calls = readFileSync(log, 'utf8').trim().split('\\n').map(JSON.parse);
      ${effect}
    `);
  }
  const executor = createReleaseNodeExecutor({
    controlRoot: root, candidateRoot: async () => root, trustedRoot: async () => root,
    env: {}, secrets: async () => ({ env: { APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS: 'Public' }, secretValues: [] }),
    artifactDir: (id) => join(operationDir, id.replace(':', '-')),
  });
  const options = {
    mode: 'hosted', operationDir, admit: async () => admitted, admittedNodeIds: devIosNodeIds(true),
    dispatch: async (nodes, context) => {
      const results = new Map();
      for (const node of nodes) {
        const { id } = node;
        const result = ['mobile:build-ios', 'mobile:submit-ios', 'mobile:testflight'].includes(id)
          ? await executor.execute(node, { ...context, out: (dependency) => results.get(dependency) ?? context.out(dependency) })
          : { sourceSha };
        results.set(id, result);
      }
      return Object.fromEntries(results);
    },
  };
  await runRelease(options);
  const status = JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8'));
  const resume = resolveReleaseResume({ operationOrigin: true, status, expected: {
    operationId, repository: admitted.repository, channel: admitted.environment, sourceSha, controlSha, ciRunId: '23',
  } });
  await runRelease({ ...options, resume, requestedNodeIds: ['mobile:testflight'] });
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls.map(({ name }) => name), ['native-build', 'submit', 'testflight-distribute', 'testflight-distribute']);
  for (const { args } of calls.slice(-2)) {
    assert.equal(args[args.indexOf('--eas-build-id') + 1], '');
    assert.equal(args[args.indexOf('--build-number') + 1], '79');
    assert.equal(args[args.indexOf('--app-version') + 1], '1.2.3');
  }
});


test('desktop publication invokes the immutable GitHub release owner with the allocated tag', async (t) => {
  const root = await directory(t);
  const admitted = { ...request, uiExpoAction: 'none' };
  const graph = planGraph(admitted);
  const node = graph.find(({ id }) => id === 'desktop:publish');
  const artifactDir = (id) => join(root, id.replace(':', '-'));
  for (const id of node.deps) await mkdir(artifactDir(id));
  const result = await executeDesktopNode(node, {
    admitted, artifactDir, dir: root, controlRoot: root, trusted: async () => ({ env: {} }),
    async run(_root, script, args) {
      if (script === 'tauri/prepare-publish-assets') {
        const assets = join(args[args.indexOf('--publish-dir') + 1], 'ui-desktop-v');
        await mkdir(assets, { recursive: true });
        await writeFile(join(assets, 'latest.json'), '{}');
        return;
      }
      if (script !== 'github/publish-release') return;
      const owner = fileURLToPath(new URL('../github/publish-release.mjs', import.meta.url));
      const dryRun = spawnSync(process.execPath, [owner, ...args, '--dry-run'], { cwd: root, encoding: 'utf8' });
      assert.equal(dryRun.status, 0, dryRun.stderr);
      assert.match(dryRun.stdout, /refs\/tags\/ui-desktop-v1\.2\.3-dev\.1/);
    },
  });
  assert.equal(result.tag, 'ui-desktop-v1.2.3-dev.1');
});

test('local Mac dev runs the iOS build and submit before dispatching TestFlight', async (t) => {
  const operationDir = await directory(t);
  const started = [];
  const build = { sourceSha, artifact: 'happier.ipa', storeBuild: { easBuildId: '', buildNumber: '79', appVersion: '1.2.3' } };
  const status = await runRelease({
    mode: 'local', platform: 'darwin', operationDir,
    env: { JAVA_HOME: '/jdk17', ANDROID_SDK_ROOT: '/android-sdk' },
    admit: () => ({ ...request, uiExpoAction: 'native_submit', desktopMode: 'none' }),
    execute: async ({ id }, { out }) => {
      started.push(id);
      if (id === 'mobile:submit-ios') assert.equal(out('mobile:build-ios'), build);
      return id === 'mobile:build-ios' ? build : { sourceSha };
    },
    dispatch: async (nodes, { detach, onRun, out }) => {
      assert.deepEqual(nodes.map(({ id }) => id), ['mobile:testflight']);
      assert.equal(detach, true);
      assert.equal(out('mobile:build-ios'), build);
      assert.ok(out('mobile:submit-ios'));
      onRun({ id: 8, url: 'https://github.com/happier-dev/happier/actions/runs/8' });
      return null;
    },
  });
  assert.ok(started.includes('mobile:build-apk'));
  assert.ok(started.indexOf('mobile:build-ios') < started.indexOf('mobile:submit-ios'));
  assert.equal(status.surfaces.find(({ id }) => id === 'mobile:testflight').identity.hostedRun.id, 8);
  assert.equal(status.terminal, 'complete');
});

test('dev release can finish with iOS still running and desktop unavailable', async (t) => {
  const operationDir = await directory(t);
  const started = [];
  const status = await runRelease({
    mode: 'hosted', operationDir,
    execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return {}; },
    admit: async () => ({ ...request, uiExpoAction: 'full', desktopMode: 'build_and_publish' }),
    dispatch: async (nodes, { detach, onRun }) => {
      const ids = nodes.map(({ id }) => id);
      started.push(...ids);
      if (ids.some((id) => id.startsWith('desktop:'))) throw new Error('desktop runner unavailable');
      if (ids.includes('mobile:dev-ios')) {
        assert.equal(detach, true);
        onRun({ id: 8, url: 'https://github.com/happier-dev/happier/actions/runs/8' });
        return null;
      }
      assert.ok(!ids.includes('mobile:build-ios'), 'the dev coordinator must not await the iOS build');
      return Object.fromEntries(ids.map((id) => [id, { sourceSha }]));
    },
  });
  assert.equal(status.surfaces.find(({ id }) => id === 'mobile:publish-apk').result, 'success');
  assert.equal(status.surfaces.find(({ id }) => id === 'mobile:dev-ios').identity.hostedRun.id, 8);
  assert.equal(status.surfaces.find(({ id }) => id === 'desktop:build-linux-x86_64').result, 'failed');
  assert.equal(status.terminal, 'complete');
  const summary = renderHostedReleaseSummary(status);
  assert.match(summary, /mobile:dev-ios \(pending\)/u);
  const resume = resolveReleaseResume({ operationOrigin: true, status, expected: {
    operationId, repository: request.repository, channel: 'dev', sourceSha, controlSha, ciRunId: '23',
  } });
  const reattached = [];
  const resumed = await runRelease({
    mode: 'hosted', operationDir, admit: () => ({ ...request, uiExpoAction: 'full', desktopMode: 'build_and_publish' }),
    resume, inspectCandidate: () => null,
    inspectHostedRun: async () => ({ status: 'in_progress', conclusion: null }),
    dispatch: async (nodes) => Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha }])),
    reattach: async (run) => { reattached.push(run.id); throw new Error('unexpected reattach'); },
  });
  assert.deepEqual(reattached, []);
  assert.equal(resumed.surfaces.find(({ id }) => id === 'mobile:dev-ios').result, 'pending');
  assert.equal(resumed.terminal, 'complete');
});

test('hosted TestFlight uses the admitted local IPA identity without downloading an artifact', async (t) => {
  const root = await directory(t);
  const storeBuild = { easBuildId: '', buildNumber: '79', appVersion: '1.2.3' };
  const admitted = { ...request, localIosBuild: storeBuild };
  const node = RELEASE_NODES.find(({ id }) => id === 'mobile:testflight');
  const result = await executeMobileNode(node, {
    admitted, dir: root, controlRoot: root, candidate: async () => root,
    trusted: async () => ({ env: { APP_STORE_CONNECT_PUBLICDEV_EXTERNAL_GROUPS: 'Public' } }),
    out: () => undefined, artifactDir: () => assert.fail('Unexpected artifact download'),
    async run(_control, script, args) {
      assert.equal(script, 'expo/testflight-distribute');
      const arg = (name) => args[args.indexOf(name) + 1];
      assert.equal(arg('--build-number'), storeBuild.buildNumber);
      assert.equal(arg('--app-version'), storeBuild.appVersion);
      assert.equal(arg('--external-groups'), 'Public');
    },
  });
  assert.deepEqual(result.storeBuild, storeBuild);
});

test('production only advances after App Store accepts the detached publication request', async (t) => {
  const operationDir = await directory(t);
  const admit = async () => ({ ...request, environment: 'production', uiExpoAction: 'native_submit', desktopMode: 'none' });
  const called = [];
  const appStore = 'mobile:publish-app-store';
  const main = 'terminal:main';
  const options = { mode: 'hosted', operationDir, admit,
    execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return { sourceSha }; } };
  const dispatch = (refuse) => async (nodes, { detach, onRun }) => {
    const ids = nodes.map(({ id }) => id);
    called.push(...ids);
    if (ids.includes(appStore)) {
      if (refuse) throw new Error('App Store dispatch refused');
      assert.equal(detach, true);
      onRun({ id: 21, url: 'https://github.com/happier-dev/happier/actions/runs/21' });
      return null;
    }
    return Object.fromEntries(ids.map((id) => [id, { sourceSha }]));
  };
  await assert.rejects(runRelease({ ...options, dispatch: dispatch(true) }), /App Store dispatch refused/);
  assert.ok(!called.includes(main));
  called.length = 0;
  const status = await runRelease({ ...options, dispatch: dispatch(false) });
  assert.ok(called.indexOf(appStore) < called.indexOf(main));
  const publication = status.surfaces.find(({ id }) => id === appStore);
  assert.equal(publication.result, 'pending');
  assert.equal(publication.identity.hostedRun.id, 21);
});

test('local production APK builds with Expo credentials and publishes with the admitted GitHub notes', async (t) => {
  const operationDir = await directory(t);
  const control = join(operationDir, 'control');
  const log = join(operationDir, 'apk.json');
  const admitted = { ...request, entry: 'local', environment: 'production', uiExpoAction: 'native', desktopMode: 'none',
    releaseMessage: 'GitHub notes for the exact APK', expoReleaseMessage: 'Short OTA notes',
  };
  const scriptDir = join(control, 'scripts/pipeline/expo');
  await mkdir(scriptDir, { recursive: true });
  await writeFile(join(scriptDir, 'native-build.mjs'), `
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    assert.equal(args[args.indexOf('--platform') + 1], 'android');
    assert.equal(args[args.indexOf('--profile') + 1], 'production-apk');
    assert.equal(process.env.EXPO_TOKEN, 'fixture-expo');
    assert.equal(process.env.SENTRY_AUTH_TOKEN, 'fixture-sentry');
    assert.equal(process.env.GH_REPO, 'happier-dev/happier');
    assert.equal(process.env.RELEASE_BOT_PRIVATE_KEY, undefined);
    assert.equal(process.env.MINISIGN_SECRET_KEY, undefined);
    assert.equal(process.env.GH_TOKEN, undefined);
    writeFileSync(args[args.indexOf('--out') + 1], JSON.stringify({ platform: 'android', mode: 'local' }));
    writeFileSync(args[args.indexOf('--artifact-out') + 1], 'the built APK');
  `);
  await writeFile(join(scriptDir, 'publish-apk-release.mjs'), `
    import assert from 'node:assert/strict';
    import { readFileSync, writeFileSync } from 'node:fs';
    assert.equal(process.env.GH_TOKEN, 'fixture-release-token');
    const args = process.argv.slice(2);
    const artifact = args[args.indexOf('--apk-path') + 1];
    writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, apk: readFileSync(artifact, 'utf8') }));
  `);
  const artifactDir = (id) => join(operationDir, id.replace(':', '-'));
  const { execute } = createReleaseNodeExecutor({
    controlRoot: control, candidateRoot: async () => control, trustedRoot: async () => control,
    env: {}, secrets: async () => ({
      env: { ...productionAppKeys, EXPO_TOKEN: 'fixture-expo', SENTRY_AUTH_TOKEN: 'fixture-sentry',
        RELEASE_BOT_PRIVATE_KEY: 'fixture-app-key', MINISIGN_SECRET_KEY: 'fixture-signing-key',
        GH_REPO: admitted.repository, GH_TOKEN: 'fixture-release-token' },
      secretValues: [],
    }), artifactDir,
  });
  const graph = planGraph(admitted);
  const build = await execute(graph.find(({ id }) => id === 'mobile:build-apk'), { admitted });
  await execute(graph.find(({ id }) => id === 'mobile:publish-apk'), { admitted, out: () => build });
  const { args, apk } = JSON.parse(await readFile(log, 'utf8'));
  assert.ok(args.includes(`--release-message=${admitted.releaseMessage}`));
  assert.equal(args[args.indexOf('--target-sha') + 1], sourceSha);
  assert.equal(apk, 'the built APK');
});

test('production Android APK and AAB builds acquire the shared SDK one at a time', async (t) => {
  const root = await directory(t);
  const sharedSdk = join(root, 'sdk-installing');
  const nativeBuild = join(root, 'scripts/pipeline/expo/native-build.mjs');
  await mkdir(join(nativeBuild, '..'), { recursive: true });
  await writeFile(nativeBuild, `
    import { mkdirSync, rmdirSync, writeFileSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    const args = process.argv.slice(2);
    const sdk = ${JSON.stringify(sharedSdk)};
    // Model sdkmanager's shared staging path while installing a missing package.
    mkdirSync(sdk);
    await setTimeout(300);
    rmdirSync(sdk);
    writeFileSync(args[args.indexOf('--out') + 1], '{}');
    writeFileSync(args[args.indexOf('--artifact-out') + 1], args[args.indexOf('--profile') + 1]);
  `);
  const admitted = { ...request, environment: 'production' };
  const artifactDir = (id) => join(root, id.replace(':', '-'));
  const { execute } = createReleaseNodeExecutor({
    controlRoot: root, candidateRoot: async () => root, trustedRoot: async () => root,
    env: {}, secrets: async () => ({ env: productionAppKeys, secretValues: [] }), artifactDir,
  });
  const ids = ['mobile:build-apk', 'mobile:build-android'];
  const outputs = await Promise.allSettled(ids.map((id) =>
    execute(RELEASE_NODES.find((node) => node.id === id), { admitted })));
  assert.deepEqual(outputs.map((result) => result.status), ['fulfilled', 'fulfilled']);
  const profiles = await Promise.all(outputs.map(({ value }, index) =>
    readFile(join(artifactDir(ids[index]), value.artifact), 'utf8')));
  assert.deepEqual(profiles, ['production-apk', 'production']);
});

test('production refuses an invalid Google Play credential before spending a native build', async (t) => {
  const operationDir = await directory(t);
  const admitted = { ...request, environment: 'production', uiExpoAction: 'native_submit', releaseNotesId: 'v1-2-3' };
  const node = planGraph(admitted).find(({ id }) => id === 'mobile:build-android');
  await mkdir(join(operationDir, 'scripts/pipeline/expo'), { recursive: true });
  const marker = join(operationDir, 'started');
  await writeFile(join(operationDir, 'scripts/pipeline/expo/native-build.mjs'), `
    import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(marker)}, '');
  `);
  const { execute } = createReleaseNodeExecutor({
    controlRoot: operationDir, candidateRoot: async () => operationDir, trustedRoot: async () => operationDir,
    env: {}, secrets: async () => ({ env: { ...productionAppKeys, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{}' }, secretValues: [] }),
    artifactDir: (id) => join(operationDir, id.replace(':', '-')),
  });
  await assert.rejects(execute(node, { admitted }), /GOOGLE_PLAY_SERVICE_ACCOUNT_JSON/u);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
});

test('OTA-only production release uploads only the candidate release-note bundle with a repository-scoped token', async (t) => {
  const operationDir = await directory(t);
  const root = join(operationDir, 'candidate');
  const control = join(operationDir, 'control');
  const notesPath = 'scripts/pipeline/release/release-notes';
  for (const dir of [join(root, notesPath), join(control, notesPath), join(root, 'apps/ui/sources/changelog/releaseNotes')]) {
    await mkdir(dir, { recursive: true });
  }
  for (const [dir, name] of [[root, 'build'], [control, 'publish']]) {
    const file = `${name}-release-notes-assets.mjs`;
    await copyFile(new URL(`./release-notes/${file}`, import.meta.url), join(dir, notesPath, file));
  }
  await writeFile(join(root, 'apps/ui/sources/changelog/releaseNotes/manifest.generated.json'), '{"releases":[{"id":"fixture"}]}');
  await writeFile(join(operationDir, 'corepack'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const log = join(operationDir, 'github.log');
  await writeFile(join(operationDir, 'gh'), `#!/bin/bash
    test "$GH_TOKEN" = notes-token || exit 1
    printf '%s\n' "$@" >> "${log}"
  `, { mode: 0o755 });
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'GET') {
      assert.equal(url, 'https://api.github.com/repos/happier-dev/happier-assets/installation');
      return Response.json({ id: 71 });
    }
    assert.equal(url, 'https://api.github.com/app/installations/71/access_tokens');
    assert.deepEqual(JSON.parse(options.body), {
      repositories: ['happier-assets'], permissions: { contents: 'write' },
    });
    return Response.json({ token: 'notes-token', expires_at: '2099-01-01T00:00:00Z' });
  });
  const admitted = { ...request, environment: 'production', uiExpoAction: 'ota', desktopMode: 'none' };
  const { execute } = createReleaseNodeExecutor({
    controlRoot: control, candidateRoot: async () => root, trustedRoot: async () => control,
    env: { PATH: operationDir + delimiter + process.env.PATH },
    secrets: async () => ({ env: { RELEASE_BOT_APP_ID: '88', RELEASE_BOT_PRIVATE_KEY: privateKey }, secretValues: [] }),
    artifactDir: (id) => join(operationDir, id.replace(':', '-')),
  });
  const dispatched = [];
  await runRelease({
    mode: 'hosted', operationDir, admit: () => admitted,
    dispatch: async (nodes, context) => {
      const results = [];
      for (const node of nodes) {
        dispatched.push(node.id);
        const result = node.id.startsWith('release-notes:') ? await execute(node, context) : { sourceSha };
        results.push([node.id, result]);
      }
      return Object.fromEntries(results);
    },
  });
  assert.ok(dispatched.indexOf('release-notes:publish') < dispatched.indexOf('mobile:publish-ota'));
  assert.ok(!dispatched.some((id) => id.startsWith('ui-web:')));
  const github = await readFile(log, 'utf8');
  assert.match(github, /release-notes__manifest.json/u);
  assert.match(github, /release-notes__assets-index.json/u);
  assert.doesNotMatch(github, /node-result.json/u);
});
