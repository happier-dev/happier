import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { exportSessionHandoffAgentBundle } from './export';

describe('handoff provider-bundle catalog hooks', () => {
  it('exports a persisted Claude session from its recorded native project after its working directory changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-claude-native-project-'));
    onTestFinished(() => rm(root, { force: true, recursive: true }));
    const configDir = join(root, 'claude');
    const projectId = 'original-project';
    const projectDir = join(configDir, 'projects', projectId);
    const providerSessionId = 'moved-claude-session';
    const transcript = join(projectDir, `${providerSessionId}.jsonl`);
    await mkdir(projectDir, { recursive: true });
    await writeFile(transcript, `${JSON.stringify({ type: 'user', sessionId: providerSessionId })}\n`);

    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    onTestFinished(() => runtime.dispose());
    await runtime.registry.activateContributionsOnDemand([
      { pluginId: 'happier.agent.claude', family: 'agents', localId: 'claude' },
    ]);

    const metadata = writeProviderSessionIdSessionState({
      path: join(root, 'different-workspace'),
      machineId: 'machine-1',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { configDir, providerSessionId } },
    }, {
      metadataKey: null,
      value: providerSessionId,
      nativeExternalTranscriptSource: { kind: 'claudeConfig', configDir, projectId },
    });

    await expect(exportSessionHandoffAgentBundle({ metadata, activeServerDir: root })).resolves.toMatchObject({
      agentBundle: {
        agentId: 'claude',
        remoteSessionId: providerSessionId,
        transcriptFile: { filePath: await realpath(transcript) },
      },
    });
  });

  it('extracts opaque bundle records through the admitted native handoff surface', async () => {
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.opencode'] } });
    onTestFinished(() => runtime.dispose());
    await runtime.registry.activateContributionsOnDemand([
      { pluginId: 'happier.agent.opencode', family: 'agents', localId: 'opencode' },
    ]);
    const surface = await getSessionHostBridge().resolveCurrentExecutionSurfacesForCatalogAgent('opencode');
    const extract = surface?.executionSurfaces.handoff?.extractMediaScannableRecords;
    expect(extract).toBeTypeOf('function');
    if (!extract) throw new Error('Missing admitted native OpenCode bundle extractor');
    const nativeExport = { id: 'native-session', messages: [{ id: 'message-1' }] };
    expect(await extract({ bundle: { agentId: 'opencode', remoteSessionId: 'ses_native',
      exportJsonBase64: Buffer.from(JSON.stringify(nativeExport)).toString('base64') } }))
      .toEqual([nativeExport, { id: 'message-1' }]);
    const withoutNativeHandoff = await getSessionHostBridge().resolveCurrentExecutionSurfacesForCatalogAgent('ohMyPi');
    expect(withoutNativeHandoff?.executionSurfaces.handoff ?? null).toBeNull();
  });
});
