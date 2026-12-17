import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDeferred } from '@/testkit/async/deferred';
import { logger } from '@/ui/logger';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { RunnerDaemonPluginServiceOperationV1Schema, decodeRunnerDaemonPluginServiceWireValueV1, encodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { createMemberTranscriptFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import { prepareRunnerDaemonPluginServices, readRunnerDaemonMemberTranscriptFilesystem } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { createAcpProviderJournalReader } from '@/plugins/runtime/context/transcripts/acpProviderJournal';
import { createRunnerDaemonPluginServicesHost } from './runnerDaemonPluginServicesHost';

it.each([
  { name: 'reads a Run journal index through the captured member channel and retires it with the invocation', lateOpen: false },
  { name: 'reports failed journal cleanup while preserving the disposed invocation refusal', lateOpen: true },
])('$name', async ({ lateOpen }) => {
  await withTempDir('run-member-journal-', async directory => {
    const home = join(directory, 'requester');
    const nativeHome = join(home, 'run', 'native-home');
    const path = join(nativeHome, 'sessions', 'index.jsonl');
    await mkdir(join(nativeHome, 'sessions'), { recursive: true });
    await writeFile(path, '{"session_id":"native-run","path":"journal.jsonl"}\n');
    const services = createUnavailablePluginServices();
    let closed = 0;
    const opening = createDeferred();
    const completeOpen = createDeferred();
    const host = createRunnerDaemonPluginServicesHost({ createInvocation: async () => ({
      services, resourceDescriptors: {},
      subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
      authorizeOperation: () => true, executeCurrentGlobalAction: async () => null,
      currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external,
      // The native process/UID is the boundary in this composition. Its actual
      // confined transcript reader, IPC and invocation lifecycle remain real.
      readMemberTranscriptFilesystem: async () => ({ home, nativeHome, async open(configuration, signal) {
        const target = configuration.memberTranscript;
        if (!target) throw new Error('Missing captured transcript target');
        expect(configuration.workingDirectory).toBe(nativeHome);
        expect(configuration.accessPolicy).toEqual({ kind: 'restrictedRoots', roots: [nativeHome] });
        expect(target.home).toBe(nativeHome);
        const effect = createMemberTranscriptFilesystemEffect(target, signal);
        if (lateOpen) {
          opening.resolve();
          await completeOpen.promise;
        }
        return { request: effect.execute, async dispose() {
          closed++;
          if (lateOpen) throw new Error('member channel cleanup failed');
        } };
      } }),
      dispose() {},
    }) });
    const retainedAgent = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'fixture.plugin', pluginVersion: '1.0.0',
      agentId: 'fixture.agent', localAgentId: 'agent', sourceCustody: { kind: 'managed', immutableGenerationId: 'generation', installSource: 'localPath' },
      locator: { module: './agent.js', export: 'createRuntime', runtimeApiVersion: 1 }, normalizedModulePath: '/fixture/agent.js', loadMode: 'immutable-js' });
    const runner = { pid: 123, processStartTimeMs: 1, processCommandHash: '4'.repeat(64), snapshotIdentity: 'snapshot' };
    let requestId = 0;
    const dispatch = async (operation: Record<string, unknown>, sessionId = 'requester-session') => {
      const result = await host.dispatch({ sessionId, runner, retainedAgent,
        operation: RunnerDaemonPluginServiceOperationV1Schema.parse({ ...operation, invocationId: 'run', requestId: `journal-${++requestId}` }) });
      return decodeRunnerDaemonPluginServiceWireValueV1(result.value);
    };
    try {
      const controller = new AbortController();
      const runnerServices = await prepareRunnerDaemonPluginServices({ invocationId: 'run', local: services, signal: controller.signal,
        dispatch: async operation => await dispatch(operation) });
      expect(await dispatch({ kind: 'host_member_transcript.describe_v1' })).toEqual({ home, nativeHome });
      if (lateOpen) {
        const warning = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => undefined);
        try {
          const openRequestId = `journal-${requestId + 1}`;
          const pending = dispatch({ kind: 'host_member_transcript.open_v1', path }).catch(error => error);
          await opening.promise;
          await dispatch({ kind: 'plugin_services.close_v1' });
          completeOpen.resolve();
          expect(await pending).toMatchObject({ code: 'plugin_services_invocation_unavailable' });
          expect(closed).toBe(1);
          expect(warning).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            code: 'requester_material_cleanup_failed', requestId: openRequestId,
          }));
        } finally {
          completeOpen.resolve();
          warning.mockRestore();
        }
        return;
      }
      const opened = await dispatch({ kind: 'host_member_transcript.open_v1', path }) as { channelId: string };
      await dispatch({ kind: 'host_member_transcript.request_v1', channelId: opened.channelId,
        request: encodeRunnerDaemonPluginServiceWireValueV1({ kind: 'transcript.baseline' }) });
      const resolveMember = readRunnerDaemonMemberTranscriptFilesystem(runnerServices);
      expect(readRunnerDaemonMemberTranscriptFilesystem({ ...runnerServices })).toBeUndefined();
      const memberFilesystem = await resolveMember?.();
      if (!memberFilesystem) throw new Error('Missing admitted member journal bridge');
      const lines: string[] = [];
      await createAcpProviderJournalReader({ pluginId: 'fixture.plugin', runtimeId: 'runtime',
        scope: { kind: 'execution_run', executionRunId: 'run' }, memberFilesystem })({ providerSessionId: 'native-run', signal: controller.signal },
        { path, onLine(line) { lines.push(line); } });
      expect(lines).toEqual(['{"session_id":"native-run","path":"journal.jsonl"}']);
      await expect(dispatch({ kind: 'host_member_transcript.request_v1', channelId: opened.channelId,
        request: encodeRunnerDaemonPluginServiceWireValueV1({ kind: 'transcript.baseline' }) }, 'other-person-session')).rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
      await expect(dispatch({ kind: 'host_member_transcript.open_v1', path, home: directory })).rejects.toThrow();
      const outside = await dispatch({ kind: 'host_member_transcript.open_v1', path: join(directory, 'foreign.jsonl') }) as { channelId: string };
      await expect(dispatch({ kind: 'host_member_transcript.request_v1', channelId: outside.channelId,
        request: encodeRunnerDaemonPluginServiceWireValueV1({ kind: 'transcript.baseline' }) })).rejects.toMatchObject({ code: 'access_denied' });
      await dispatch({ kind: 'plugin_services.close_v1' });
      expect(closed).toBe(3);
    } finally { await host.dispose(); }
  });
});
