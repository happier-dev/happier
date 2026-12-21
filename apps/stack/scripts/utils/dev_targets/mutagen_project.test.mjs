// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { parseDevTargetsConfig } from './config.mjs';

import {
  buildMutagenProjectArgs,
  DEV_TARGET_SYNC_EXECUTOR_REPO,
  DEV_TARGET_MUTAGEN_IGNORE_PATHS,
  renderMutagenProject,
  resolveMutagenSessionName,
} from './mutagen_project.mjs';

const targets = [
  {
    name: 'linux',
    platform: 'posix',
    ssh: 'happier-stack-linux',
    repoDir: '/home/dev/happier',
    cliHomeDir: '/home/dev/.happier-stack/dev-targets/linux',
    remoteServerPort: null,
  },
  {
    name: 'windows',
    platform: 'windows',
    ssh: 'happier-stack-windows',
    repoDir: 'C:/Users/test_qa/happier',
    cliHomeDir: 'C:/Users/test_qa/.happier-stack/dev-targets/windows',
    remoteServerPort: null,
  },
];

test('alpha watching follows service roles while command and captured-build workers use forced barriers', () => {
  const configuredTargets = ['server', 'expo', 'daemon', 'qa', 'worker', 'unused'].map((name) => ({
    ...targets[0], name,
  }));
  const config = parseDevTargetsConfig({
    version: 3,
    targets: configuredTargets,
    runtimePlacement: {
      build: { mode: 'prefer-target', targets: ['worker'] },
      qa: { mode: 'auto', targets: ['qa'] },
      server: { mode: 'prefer-target', target: 'server' },
      expo: { mode: 'prefer-target', target: 'expo' },
      daemon: { mode: 'local-and-targets', targets: ['daemon'] },
    },
    commandExecution: { mode: 'auto', targets: ['worker', 'expo', 'qa'] },
  });
  const renderModes = (config) => {
    const rendered = renderMutagenProject({ sourceDir: '/source', targets: configuredTargets, config });
    return Object.fromEntries(configuredTargets.map(({ name }) => {
      const session = rendered.split(`  ${resolveMutagenSessionName(name, '/source')}:\n`)[1].split('\n  happier-')[0];
      return [name, session.match(/configurationAlpha:\n\s+watch:\n\s+mode: "([^"]+)"/)?.[1]];
    }));
  };
  assert.deepEqual(renderModes(config), { server: 'portable', expo: 'portable', daemon: 'portable', qa: 'portable', worker: 'no-watch', unused: 'no-watch' });
  const moved = parseDevTargetsConfig({
    ...config,
    runtimePlacement: { ...config.runtimePlacement, expo: { mode: 'prefer-target', target: 'worker' } },
  });
  assert.deepEqual(renderModes(moved), { server: 'portable', expo: 'no-watch', daemon: 'portable', qa: 'portable', worker: 'portable', unused: 'no-watch' });
  const local = parseDevTargetsConfig({
    ...config,
    runtimePlacement: {
      server: { mode: 'local' }, expo: { mode: 'local' }, daemon: { mode: 'local' }, qa: { mode: 'local' },
    },
  });
  assert.equal(Object.values(renderModes(local)).filter(mode => mode !== 'no-watch').length, 0);
  const legacy = parseDevTargetsConfig({ version: 1, targets: configuredTargets });
  assert.deepEqual(renderModes(legacy), { server: 'portable', expo: 'portable', daemon: 'portable', qa: 'portable', worker: 'portable', unused: 'portable' });
});

test('an opted-in target watches the primary checkout without adding idle watches to sibling replicas', () => {
  const config = parseDevTargetsConfig({
    version: 3,
    targets: [{ ...targets[0], watchPrimarySource: true }, targets[1]],
  });
  const primary = renderMutagenProject({ sourceDir: DEV_TARGET_SYNC_EXECUTOR_REPO, targets: config.targets, config });
  const sibling = renderMutagenProject({ sourceDir: '/another-checkout', targets: config.targets, config });
  assert.equal(primary.match(/mode: "portable"/g)?.length, 1);
  assert.match(primary, /^  happier-linux:\n    alpha: .+\n    beta: .+\n    configurationAlpha:\n      watch:\n        mode: "portable"$/m);
  assert.equal(primary.match(/configurationBeta:\n\s+watch:\n\s+mode: "no-watch"/g)?.length, 2);
  assert.doesNotMatch(sibling, /mode: "portable"/);
  assert.throws(() => parseDevTargetsConfig({
    version: 3, targets: [{ ...targets[0], watchPrimarySource: 'true' }],
  }), /watchPrimarySource/);
});

test('renderMutagenProject creates one-way source replicas while retaining target-local build state', () => {
  const rendered = renderMutagenProject({
    sourceDir: '/Users/dev/happier',
    targets,
  });

  assert.match(rendered, /mode: "one-way-replica"/);
  assert.doesNotMatch(rendered, /flushOnCreate/);
  assert.ok(rendered.includes('alpha: "/Users/dev/happier"'));
  assert.ok(rendered.includes('beta: "happier-stack-linux:/home/dev/happier"'));
  assert.ok(rendered.includes('beta: "happier-stack-windows:C:/Users/test_qa/happier"'));
  assert.equal(
    rendered.match(/configurationBeta:\n\s+watch:\n\s+mode: "no-watch"/g)?.length,
    targets.length,
    'one-way replicas must not watch target-local build and cache writes',
  );
  assert.match(rendered, /vcs: true/);
  const ignores = rendered.split('\n').filter(line => line.startsWith('        - ')).map(line => JSON.parse(line.slice(10)));
  assert.deepEqual(ignores, DEV_TARGET_MUTAGEN_IGNORE_PATHS);
  assert.ok(
    rendered.includes('- ".happier-plugin-ui-staging"'),
    'the canonical plugin UI staging parent must remain target-local during remote builds',
  );
  assert.ok(
    !rendered.includes('- ".happier-plugin-ui-build-*"'),
    'the retired plugin UI operation-root pattern must not remain a replica exclusion',
  );
  for (const ignored of [
    'node_modules',
    'dist',
    'dist.staging.*',
    'dist.__finalize_backup__.*',
    'dist.__sync_tmp__.*',
    'dist.__sync_backup__.*',
    'package-dist.__sync_tmp__.*',
    'package-dist.__sync_backup__.*',
    '.*.__sync_tmp__.*',
    '.*.__sync_backup__.*',
    '.tmp.*',
    '.backup.*',
    '.happier-plugin-ui-staging',
    '.happier-first-party-runner-matrix-*',
    'packages/plugin-sdk/.example-builds',
    '.claude-lane-reports',
    '.worktrees',
    '.tmp',
    '.playwright-cli',
    'packages/brand/brand',
    'packages/plugins/*/.happier-plugin',
    'packages/plugin-sdk/fixtures/qa-plugin-authoring/created/qa-*/.happier-plugin',
    '.project',
    '.happier',
    'coverage',
    '/output',
    '.reviews',
    '.agent-contexts',
    '.dev',
    '.clawpatch',
    '.playwright-mcp',
    '.antigravitycli',
    'evidence',
    'graphify-out',
    '/workspace',
    '.expo',
    '.turbo',
    '.slopo',
    'target',
    '!packages/protocol/src/browser/target',
    '!packages/protocol/src/browser/target/**',
    'Pods',
    '.next',
    '.runner-snapshots',
    'package-dist',
    '.restore.*',
    '.dist.hstack-*',
    '.dist.build.*',
    '.dist.backup.*',
    '.tsbuildinfo.build.*',
    '*.tsbuildinfo',
    '.cxx',
    // Expo owns complete generated native projects at every checkout depth.
    '**/apps/ui/ios',
    '**/apps/ui/android',
    'apps/ui/src-tauri/binaries',
    'apps/ui/src-tauri/systemTasks',
    'apps/ui/src-tauri/ssh',
    'apps/ui/src-tauri/integrations',
    'packages/iroh-native/native',
    'packages/iroh-native/native-test',
    'packages/*/ios/vendor',
    'packages/*/android/build',
    'apps/cli/logs',
    'apps/cli/tmp',
    'apps/cli/tools/unpacked',
    'apps/cli/*:*',
    'subagents/dev-plugin-projection-runtime-closure',
    '*.trace',
    '!apps/cli/src/plugins/testkit/fixtures/packed-external-voice-provider/dist',
    '!apps/cli/src/plugins/testkit/fixtures/packed-external-voice-provider/dist/**',
    '!/.project',
    '/.project/*',
    '!/.project/plans',
    '!/.project/tasks',
    '!/.project/scripts',
    '!/.project/*.md',
    '/.project/plans/runtime-unification-v2/_validation/source-reality-review/qa/lane-A/repo-importers-map.json',
    '/.project/plans/plugin-sdk-author-surface-convergence/CLAUDE-AUDIT-JOURNAL.md',
    '/.project/plans/**/*.har',
    '/.project/plans/**/*.ndjson',
    '/.project/plans/**/*.jsonl',
    '/.project/plans/**/*.png',
    '/.project/plans/**/*.webm',
    '/.project/plans/**/*.pyc',
    '/.project/plans/**/*.log',
    '/.project/plans/**/*.trace',
    '/.project/plans/**/*.heapsnapshot',
    '/.project/plans/**/*.cpuprofile',
    '/.project/plans/**/browser-diagnostics.json',
    '/.project/plans/**/.DS_Store',
    '/.project/plans/**/BOARD.md',
  ]) {
    assert.ok(rendered.includes(`- "${ignored}"`));
  }

  for (const replicaOwnedProjection of [
    'apps/ui/sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.js',
    'apps/ui/sources/components/atmosphere/backdropWorkletCore.generated.js',
    'apps/ui/sources/components/plugins/hostedWeb/guestBootstrap.generated.ts',
    'apps/ui/sources/components/stream/renderers/webview/bundle.generated.ts',
    'apps/ui/sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.js',
  ]) {
    assert.ok(rendered.includes(`- "${replicaOwnedProjection}"`), replicaOwnedProjection);
  }
  for (const trackedViewerSource of [
    'apps/ui/sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.d.ts',
    'apps/ui/sources/components/artifacts/artifactReadOnlyViewerIds.generated.ts',
  ]) {
    assert.ok(!rendered.includes(`- "${trackedViewerSource}"`), trackedViewerSource);
  }
  for (const retiredProjection of [
    'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginArtifacts.ts',
    'apps/ui/sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.web.ts',
    'apps/ui/sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.ios.ts',
    'apps/ui/sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.android.ts',
  ]) {
    assert.ok(!rendered.includes(`- "${retiredProjection}"`));
  }
  assert.ok(
    !rendered.includes('- "apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts"'),
    'serialized manifest facts must reach command-only targets through the source replica',
  );
  assert.ok(
    rendered.indexOf('- "/.project/*"')
      < rendered.indexOf('- "!/.project/plans"'),
    'the project root must be traversable before searchable children are selected',
  );
  assert.ok(
    rendered.indexOf('- "!/.project/plans"')
      < rendered.indexOf('- "/.project/plans/**/*.har"'),
    'binary and sensitive plan exclusions must be applied after the searchable plan exception',
  );
  assert.doesNotMatch(
    rendered,
    /^\s+- "!\.project"$/m,
    'the root exception must not re-include nested package .project directories',
  );
  assert.doesNotMatch(rendered, /beforeCreate|afterCreate|beforeTerminate|afterTerminate/);
});

test('renderMutagenProject re-includes tracked source coverage without unignoring generated coverage', () => {
  const rendered = renderMutagenProject({
    sourceDir: '/Users/dev/happier',
    targets,
  });

  assert.deepEqual(
    rendered
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.includes('coverage')),
    [
      '- "coverage"',
      '- "!packages/triage-qa/src/coverage"',
      '- "!packages/triage-qa/src/coverage/**"',
    ],
    'the generic generated-coverage ignore must precede the tracked source exception',
  );
});

test('renderMutagenProject preserves default exclusions inside re-included project source trees', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-project-ignores-' });
  const rendered = renderMutagenProject({ sourceDir: fixture.root, targets });
  const ignores = rendered.split('\n').filter(line => line.startsWith('        - ')).map(line => JSON.parse(line.slice(10)));
  // Mutagen's documented Git-style precedence, basename and anchored patterns
  // share these semantics. Use Git's real matcher instead of a test-only parser:
  // https://mutagen.io/documentation/synchronization/ignores/
  execFileSync('git', ['init', '--quiet', fixture.root]);
  await writeFile(fixture.path('.gitignore'), `${ignores.join('\n')}\n`);
  await writeFile(fixture.path('empty-excludes'), '');

  const excluded = [
    'packages/plugins/codex/.happier-plugin',
    'packages/plugins/codex/.happier-plugin/plugin.json',
    'packages/plugins/sentry/.happier-plugin/plugin.json',
    'packages/plugins/codex/.happier-plugin/daemon.cjs',
    'packages/plugins/codex/.happier-plugin/.happier-chunks/chunk.js',
    'packages/plugins/codex/.happier-plugin/agent/runtime/factory.js',
    'packages/plugins/sentry/.happier-plugin/ui/index.js',
    'packages/plugin-sdk/fixtures/qa-plugin-authoring/created/qa-example/.happier-plugin/plugin.json',
  ];
  const included = ['.project/README.md', 'packages/triage-qa/src/coverage/source.ts',
    'packages/plugins/codex/src/manifest.ts',
    'apps/cli/assets/bundled-plugin-manifests/codex.json',
    'packages/plugin-sdk/fixtures/authored/.happier-plugin/plugin.json',
    'packages/protocol/src/browser/target/source.ts',
    'apps/cli/src/plugins/testkit/fixtures/packed-external-voice-provider/dist/index.js'];
  const excludeGeneratedNativeProjects = (ui) => {
    for (const platform of ['android', 'ios']) {
      excluded.push(`${ui}/${platform}`, `${ui}/${platform}/project.properties`,
        `${ui}/${platform}/build/generated/output`);
    }
    excluded.push(`${ui}/modules/local-module/android/build`,
      `${ui}/modules/local-module/android/build/intermediates/cxx/output.so`);
    included.push(`${ui}/modules/local-module/android/build.gradle`,
      `${ui}/modules/local-module/android/src/main/Module.kt`,
      `${ui}/modules/local-module/ios/Module.swift`);
  };
  // Expo generates complete native projects on each target, including in nested
  // checkouts. Module implementation sources beside them must still synchronize.
  excludeGeneratedNativeProjects('apps/ui');
  excludeGeneratedNativeProjects('nested-checkout/apps/ui');
  for (const tree of ['plans', 'tasks', 'scripts']) {
    const root = `.project/${tree}/qa/plugin`;
    included.push(`${root}/src/index.ts`, `${root}/README.md`);
    for (const directory of ['node_modules', 'dist', 'dist.staging.123', 'coverage', '.turbo', '.next', 'target', '.project']) {
      excluded.push(`${root}/${directory}`, `${root}/${directory}/nested/output.js`);
    }
    for (const file of ['env.local', '.env.local', 'tsconfig.tsbuildinfo', 'output.log', 'output.trace', '.DS_Store']) {
      excluded.push(`${root}/${file}`);
    }
    // Scratch copies can link entire dependency directories to an absolute
    // install path. Ignore the link itself before portable symlink scanning.
    const scratch = `${root}/scratch/repo/apps/ui`;
    await mkdir(fixture.path(scratch), { recursive: true });
    await symlink(fixture.root, fixture.path(scratch, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    excluded.push(`${scratch}/node_modules`);
    excludeGeneratedNativeProjects(scratch);
    included.push(`${scratch}/package.json`);
  }
  excluded.push('.project/plans/BOARD.md', '.project/plans/audit/BOARD.md',
    '.project/plans/audit/lanes/verify/BOARD.md');
  included.push('.project/tasks/BOARD.md', 'packages/fixture/BOARD.md');
  excluded.push('.project/reviews/report.md', '.project/plans/qa/browser-diagnostics.json',
    '.project/plans/qa/capture.har', 'packages/fixture/.project/plans/source.ts');
  // Controller-only reference checkouts may be linked by absolute or escaping
  // relative paths. Ignore their roots before portable symlink scanning.
  for (const [root, destination] of [
    ['.project/plans/audit', fixture.root],
    ['.project/plans/audit/nested', '../../../../../outside-reference-checkout'],
  ]) {
    await mkdir(fixture.path(root), { recursive: true });
    await symlink(destination, fixture.path(root, 'refs'), process.platform === 'win32' ? 'junction' : 'dir');
    excluded.push(`${root}/refs`);
  }
  await writeFile(fixture.path('.project/plans/audit/source.ts'), 'export {};\n');
  if (process.platform !== 'win32') {
    await symlink('source.ts', fixture.path('.project/plans/audit/source-link.ts'), 'file');
  }
  included.push('.project/plans/audit/source-link.ts', '.project/tasks/refs/source.ts',
    'packages/fixture/refs/source.ts');
  excluded.push('.project/plans/2026-08-23-ru2-surfaces-finalization/impl-2026-09-30/lanes/qa-login/resume-currentness.json');
  included.push('.project/plans/2026-08-23-ru2-surfaces-finalization/impl-2026-09-30/lanes/QA-LOGIN-JOURNEY.md');
  for (const directory of ['logs', 'timelines', 'captures', 'tmp']) {
    for (const root of ['.project/plans', '.project/plans/audit/lanes/verify']) {
      excluded.push(`${root}/${directory}`, `${root}/${directory}/N5-timeline.txt`);
    }
  }
  for (const root of ['.project/plans/qa-shots', '.project/plans/audit/qa-shots']) {
    for (const directory of ['acc1', 'ACC1', 'plat1b', 'PLAT1b']) {
      excluded.push(`${root}/${directory}`, `${root}/${directory}/capture.json`);
    }
  }
  included.push('.project/plans/audit/README.md', '.project/tasks/qa-shots/source.ts',
    'packages/fixture/qa-shots/source.ts',
    '.project/plans/2026-10-17-coordination/qa/baselines/ui.json',
    '.project/plans/audit/briefs/sync-wedge.md',
    '.project/plans/audit/lanes/verify/config.json',
    '.project/plans/runtime-unification-v2/execution/packet-ledger.tsv',
    '.project/plans/plugin-sdk-author-surface-convergence/symbol-map/MIGRATION-MAP.generated.json',
    '.project/scripts/eu2-source-checks/ui.json',
    '.project/scripts/dep-simplify-1024/custody-overlay/source.mjs');
  // Instruction-eval source copies and variant runs are whole repository copies
  // (2026-11-14: 148k of 306k synchronized files). Their protocol stays.
  for (const root of ['.project/plans/eval', '.project/plans/audit/proposed-v4/eval']) {
    for (const copy of ['source', 'runs']) {
      excluded.push(`${root}/${copy}`, `${root}/${copy}/maple/apps/ui/sources/app.tsx`);
    }
    included.push(`${root}/PROTOCOL.md`, `${root}/judge-input/maple.md`);
  }
  // PR worktrees nested at the checkout root are their own checkouts.
  for (const worktree of ['pr923-source', 'proxmox-pr8-source', 'pr718-merge-validation']) {
    excluded.push(worktree, `${worktree}/apps/ui/sources/app.tsx`);
  }
  included.push('packages/fixture/pr923-source/index.ts', 'apps/cli/src/pr-source.ts');
  const ignored = execFileSync('git', ['-C', fixture.root, '-c', `core.excludesFile=${fixture.path('empty-excludes')}`,
    'check-ignore', '--no-index', '--stdin', '-z'], {
    input: `${[...excluded, ...included].join('\0')}\0`, encoding: 'utf8',
  }).split('\0').filter(Boolean);
  assert.deepEqual(ignored, excluded, 'build output stays target-local while authored project sources remain synchronized');
});

test('renderMutagenProject re-includes tracked fixture target directories without unignoring build output', () => {
  const rendered = renderMutagenProject({
    sourceDir: '/Users/dev/happier',
    targets,
  });

  assert.deepEqual(
    rendered
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /target(?:\/\*\*)?"$/.test(line)),
    [
      '- "target"',
      '- "!packages/protocol/src/browser/target"',
      '- "!packages/protocol/src/browser/target/**"',
      '- "!packages/plugin-sdk/fixtures/external-targeted-packages/target"',
      '- "!packages/plugin-sdk/fixtures/external-targeted-packages/target/**"',
      '- "!packages/tests/fixtures/plugin-platform/packed-targeted-contribution-projection/target"',
      '- "!packages/tests/fixtures/plugin-platform/packed-targeted-contribution-projection/target/**"',
    ],
    'the Rust build-output ignore must not swallow tracked fixture directories named `target`',
  );
});

test('buildMutagenProjectArgs isolates global configuration and addresses the generated project explicitly', () => {
  assert.deepEqual(buildMutagenProjectArgs('start', '/tmp/stack/mutagen.yml'), [
    'project',
    'start',
    '--paused',
    '--no-global-configuration',
    '--project-file',
    '/tmp/stack/mutagen.yml',
  ]);
  assert.deepEqual(buildMutagenProjectArgs('list', '/tmp/stack/mutagen.yml'), [
    'project',
    'list',
    '--project-file',
    '/tmp/stack/mutagen.yml',
  ]);
});

test('resolveMutagenSessionName matches the generated project session key', () => {
  assert.equal(resolveMutagenSessionName('linux'), 'happier-linux');
  const distinctNames = ['qa.linux', 'qa-linux', 'qa_linux'].map(name => resolveMutagenSessionName(name));
  assert.equal(new Set(distinctNames).size, distinctNames.length);
  assert.ok(distinctNames.every((name) => /^[A-Za-z][A-Za-z0-9-]*$/.test(name)));
  const escapedName = resolveMutagenSessionName('qa.linux', '/source');
  assert.match(
    renderMutagenProject({ sourceDir: '/source', targets: [{ ...targets[0], name: 'qa.linux' }] }),
    new RegExp(`${escapedName}:`),
  );
});
test('scoped standby keeps Git and dirty source at identical paths without a home copy', () => {
  const root = '/home/dev/workspace/0.2';
  const rendered = renderMutagenProject({ sourceDir: root, targets: [], standby: {
    scopeDir: root, localSource: true, homeDir: '/home/dev',
    standby: { ssh: 'nl2', homeDir: '/home/dev', scopeDir: root },
  } });
  assert.match(rendered, /alpha: "\/home\/dev\/workspace\/0\.2"/);
  assert.match(rendered, /beta: "nl2:\/home\/dev\/workspace\/0\.2"/);
  assert.match(rendered, /vcs: false/);
  assert.match(rendered, /one-way-safe/);
  assert.ok(rendered.includes('**/.project/tmp'));
  assert.ok(rendered.includes('**/.project/cache'));
  assert.ok(rendered.includes('**/.runner-snapshots'));
  assert.ok(rendered.includes('**/apps/cli/tools/unpacked'));
  assert.equal([...rendered.matchAll(/^    alpha:/gm)].length, 1);
  assert.ok(!rendered.includes('alpha: "/home/dev"'));
  assert.throws(() => renderMutagenProject({ sourceDir: root, targets: [], standby: {
    scopeDir: root, localSource: true, homeDir: '/home/dev',
    standby: { ssh: 'nl2', homeDir: '/home/dev', scopeDir: '/home/dev/other' },
  } }), /scope.*identical/i);
});

test('standby SSH copies retain target access control in home and scoped forms', () => {
  const homeDir = '/home/dev';
  const full = renderMutagenProject({ sourceDir: '/source', targets: [], standby: {
    ssh: 'primary', homeDir, standby: { ssh: 'nl2', homeDir },
  } });
  const scoped = renderMutagenProject({ sourceDir: `${homeDir}/.ssh`, targets: [], standby: {
    localSource: true, scopeDir: `${homeDir}/.ssh`, homeDir,
    standby: { ssh: 'nl2', homeDir, scopeDir: `${homeDir}/.ssh` },
  } });
  for (const name of ['authorized_keys', 'authorized_keys2']) {
    assert.ok(full.includes(`- ".ssh/${name}"`));
    assert.ok(scoped.includes(`- "${name}"`));
  }
  for (const name of ['config', 'known_hosts', 'id_ed25519']) {
    assert.ok(!full.includes(`- ".ssh/${name}"`));
    assert.ok(!scoped.includes(`- "${name}"`));
  }
});

test('renderMutagenProject ignores symlinks under sync defaults so stray absolute symlinks never poison alpha scans', () => {
  const rendered = renderMutagenProject({
    sourceDir: '/Users/dev/happier',
    targets,
  });
  const defaultsStart = rendered.indexOf('sync:\n  defaults:\n');
  const ignoreStart = rendered.indexOf('    ignore:\n', defaultsStart);
  assert.ok(defaultsStart >= 0 && ignoreStart > defaultsStart, rendered);
  const defaultsHeader = rendered.slice(defaultsStart, ignoreStart);
  assert.match(defaultsHeader, /    symlink:\n      mode: "ignore"\n/);
});
