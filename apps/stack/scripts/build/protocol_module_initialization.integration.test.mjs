import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build, transform } from 'esbuild';
import { createWorkspaceSourceResolver, readCliSourceEntries, readWorkspacePackages, SOURCE_CONDITION, SOURCE_RUNTIME_COMMONJS_BANNER, SOURCE_RUNTIME_COMMONJS_DEFINE } from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';

test('bundled public Protocol initializes Action admission and WorkBoard preview contracts', async () => {
  const repoDir = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  const workspacePackages = await readWorkspacePackages(repoDir);
  const result = await build({
    absWorkingDir: repoDir,
    stdin: {
      resolveDir: repoDir,
      contents: `
        import * as protocol from './packages/protocol/src/index.ts';
        import { PluginInvocableActionIdSchema, PLUGIN_INVOCABLE_ACTION_IDS } from './packages/protocol/src/actions/pluginActionSurface.ts';
        import { WorkBoardPreviewLayoutV1Schema, buildWorkBoardPreviewLayoutV1 } from './packages/protocol/src/boards/workBoardArtifactV1.ts';
        import { createWorkBoardV1 } from './packages/protocol/src/boards/workBoardV1.ts';
        import assert from 'node:assert/strict';
        assert.equal(protocol.HAPPY_PROTOCOL_PACKAGE, '@happier-dev/protocol');
        assert.equal(PluginInvocableActionIdSchema.parse('session.permission.respond'), 'session.permission.respond');
        assert.equal(PLUGIN_INVOCABLE_ACTION_IDS.includes('session.permission.respond'), true);
        assert.equal(PluginInvocableActionIdSchema.safeParse('session.handoff.commit').success, false);
        const preview = buildWorkBoardPreviewLayoutV1(createWorkBoardV1({ id: 'qa-board', name: 'QA' }));
        assert.deepEqual(WorkBoardPreviewLayoutV1Schema.parse(preview), preview);
        assert.equal(WorkBoardPreviewLayoutV1Schema.safeParse({ ...preview, mode: 'invalid' }).success, false);
      `,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    plugins: [createWorkspaceSourceResolver({
      workspacePackages,
      requireFromProject: createRequire(new URL('../../../../packages/protocol/package.json', import.meta.url)),
    })],
  });
  const loaded = spawnSync(process.execPath, ['--input-type=commonjs'], {
    cwd: repoDir,
    input: result.outputFiles[0].text,
    encoding: 'utf8',
  });
  assert.equal(loaded.status, 0, loaded.stderr);
});

test('split CLI output initializes Protocol schemas and loads required catalogs on demand', async () => {
  const repoDir = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  const cliDir = join(repoDir, 'apps/cli');
  const outdir = await mkdtemp(join(cliDir, '.split-protocol-'));
  try {
    const cli = await readCliSourceEntries({ repoDir, transform, cliPrefix: '', publicPrefix: 'package-dist',
      chunkDir: 'package-dist/chunks', manifest: JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8')) });
    await writeFile(join(outdir, 'package.json'), '{"type":"module"}');
    await build({
      absWorkingDir: repoDir, outdir, logLevel: 'silent',
      entryPoints: {
        ...Object.fromEntries(Object.entries(cli.entries).filter(([name]) => name.startsWith('package-dist/lazy/'))),
        'package-dist/capabilities': join(cliDir, 'src/agent/runtime/capabilitySelectionApply.ts'),
        'package-dist/registry': join(cliDir, 'src/plugins/projection/registry/normalize/package.ts'),
        'package-dist/voice': join(repoDir, 'packages/protocol/src/voice/actions.ts'),
        'package-dist/schemas': join(repoDir, 'packages/protocol/src/sessions/metadata/sessionMetadataSchemasV1.ts'),
        'package-dist/services': join(cliDir, 'src/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol.ts'),
      },
      bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node20',
      chunkNames: 'package-dist/chunks/[name]-[hash]', conditions: [SOURCE_CONDITION],
      banner: { js: SOURCE_RUNTIME_COMMONJS_BANNER }, define: SOURCE_RUNTIME_COMMONJS_DEFINE,
      plugins: [...(cli.lazySourceEntryResolver ? [cli.lazySourceEntryResolver] : []), createWorkspaceSourceResolver({
        workspacePackages: await readWorkspacePackages(repoDir), requireFromProject: createRequire(join(cliDir, 'package.json')),
      })],
    });
    // The emitted bundle resolves itself. The test runner's tsx hooks load
    // the same ESM export separately through require() and import().
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const loaded = spawnSync(process.execPath, ['--input-type=module'], { cwd: outdir, encoding: 'utf8', env, input: `
      import assert from 'node:assert/strict';
      import { createRequire } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const load = name => import(pathToFileURL(process.cwd() + '/package-dist/' + name + '.js').href);
      await load('capabilities');
      await load('registry');
      const services = await load('services');
      assert.equal(typeof services.AgentRuntimeDaemonServiceResponseV1Schema.safeParse, 'function');
      const { SessionOwnerMetadataV1Schema } = await load('schemas');
      assert.equal(SessionOwnerMetadataV1Schema.safeParse({ v: 1 }).success, true);
      const voice = await load('voice');
      assert.equal(voice.VoiceAssistantActionSchema.safeParse({ t: 'unknown', args: {} }).success, false);
      const lazy = await load('lazy/actionSpecs');
      assert.equal(createRequire(process.cwd() + '/package-dist/chunks/x.js')('../lazy/actionSpecs.js').getActionSpec, lazy.getActionSpec);
      assert.equal(typeof (await load('lazy/workflowPluginSourceV1')).normalizePluginWorkflowContributionV1, 'function');
    ` });
    assert.equal(loaded.status, 0, loaded.stderr);
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
});
