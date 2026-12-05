import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withTempDir } from '@/testkit/fs/tempDir';
import { writeKimiFixture } from '../cli/runtimeDiscovery.testkit';
import { createKimiBackend } from './backend';
import type { AgentMessage } from '@/agent/core';
import type { PermissionMode } from '@/api/types';
import { AcpBackend } from '@/agent/acp/AcpBackend';
import { getExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendRegistry';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import { FakePermissionSession } from '@/testkit/backends/permissionHandler';

describe.skipIf(process.platform === 'win32')('Kimi ACP backend', () => {
  it('applies native Build permissions only through the permission picker and restores them after Plan', async () => {
    await withTempDir('happier-kimi-plan-', async (dir) => {
      const command = writeKimiFixture(dir, 'current', '2.9.0');
      let permissionMode: PermissionMode = 'default';
      const backend = createKimiBackend({
        cwd: dir, env: { HAPPIER_KIMI_PATH: command, KIMI_CODE_HOME: join(dir, 'kimi-home') },
        getPermissionMode: () => permissionMode,
      });
      if (!(backend instanceof AcpBackend)) throw new Error('Expected shared ACP backend');
      try {
        const { sessionId } = await backend.startSession();
        expect(backend.getSessionModeState()?.currentModeId).toBe('default');
        await expect(backend.setSessionMode(sessionId, 'yolo')).rejects.toThrow();
        await expect(backend.setSessionConfigOption(sessionId, 'mode', 'auto')).rejects.toThrow();
        const applyPermissionMode = (backend as AcpBackend & {
          applyPermissionModeInPlace: (id: string) => Promise<boolean>;
        }).applyPermissionModeInPlace?.bind(backend);
        permissionMode = 'safe-yolo';
        expect(await applyPermissionMode?.(sessionId)).toBe(true);
        expect(backend.getSessionModeState()?.currentModeId).toBe('yolo');
        await backend.setSessionMode(sessionId, 'plan');
        await backend.setSessionMode(sessionId, 'plan');
        expect(backend.getSessionModeState()?.currentModeId).toBe('plan');
        permissionMode = 'yolo';
        expect(await applyPermissionMode?.(sessionId)).toBe(true);
        expect(backend.getSessionModeState()?.currentModeId).toBe('plan');
        await backend.clearSessionModeOverride?.(sessionId);
        expect(backend.getSessionModeState()?.currentModeId).toBe('auto');
        permissionMode = 'default';
        expect(await applyPermissionMode?.(sessionId)).toBe(true);
        expect(backend.getSessionModeState()?.currentModeId).toBe('default');
        const writes = readFileSync(join(dir, 'requests.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        expect(writes.filter((request) => request.method === 'session/set_mode').map((request) => request.params.modeId))
          .toEqual(['default', 'yolo', 'plan', 'auto', 'default']);
        expect(writes.filter((request) => request.method === 'session/set_config_option')).toEqual([]);
      } finally { await backend.dispose(); }
    });
  });

  it('sends the exact plan review choice and observes the return to Build', async () => {
    await withTempDir('happier-kimi-plan-review-', async (dir) => {
      const command = writeKimiFixture(dir, 'current', '2.9.0');
      const decisions: unknown[] = [];
      const backend = createKimiBackend({
        cwd: dir, env: { HAPPIER_KIMI_PATH: command, KIMI_CODE_HOME: join(dir, 'kimi-home') },
        permissionHandler: {
          handleToolCall: async (_id, name, input) => {
            decisions.push({ name, input });
            return { decision: 'denied', optionId: 'plan_reject_and_exit' };
          },
        },
      });
      if (!(backend instanceof AcpBackend)) throw new Error('Expected shared ACP backend');
      try {
        const { sessionId } = await backend.startSession();
        await backend.setSessionMode(sessionId, 'plan');
        await backend.sendPrompt(sessionId, 'fixture review');
        await backend.waitForResponseComplete();
        const requests = readFileSync(join(dir, 'requests.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        expect(requests).toContainEqual({ method: 'plan-review-result', outcome: { outcome: 'selected', optionId: 'plan_reject_and_exit' } });
        expect(decisions).toEqual([{ name: 'ExitPlanMode', input: {
          plan: '# Plan\nReview fixture',
          choices: [
            { id: 'plan_opt_0', label: 'Option A', approved: true },
            { id: 'plan_opt_1', label: 'Option B', approved: true },
            { id: 'plan_revise', label: 'Revise', approved: false },
            { id: 'plan_reject_and_exit', label: 'Reject and Exit', approved: false },
          ],
        } }]);
        expect(backend.getSessionModeState()?.currentModeId).toBe('default');
      } finally { await backend.dispose(); }
    });
  });

  it('relays an approval that Kimi still requests in native Auto', async () => {
    await withTempDir('happier-kimi-native-ask-', async (dir) => {
      const command = writeKimiFixture(dir, 'current', '2.9.0');
      const session = new FakePermissionSession();
      const permissionHandler = new ProviderEnforcedPermissionHandler(session.asApiSessionClient(), {
        logPrefix: '[Kimi approval fixture]',
      });
      permissionHandler.setPermissionMode('yolo');
      const backend = createKimiBackend({
        cwd: dir, env: { HAPPIER_KIMI_PATH: command, KIMI_CODE_HOME: join(dir, 'kimi-home') },
        permissionMode: 'yolo', permissionHandler,
      });
      if (!(backend instanceof AcpBackend)) throw new Error('Expected shared ACP backend');
      try {
        const { sessionId } = await backend.startSession();
        await backend.sendPrompt(sessionId, 'fixture approval');
        const readRequest = () => Object.entries(session.snapshot().requests ?? {})[0];
        await expect.poll(readRequest).toEqual([
          '1:approval', expect.objectContaining({ tool: expect.any(String) }),
        ]);
        const [id, request] = readRequest()!;
        await session.rpcHandlerManager.dispatchPermission({ id, occurrenceId: request.occurrenceId, approved: true });
        await backend.waitForResponseComplete();
        const responses = readFileSync(join(dir, 'requests.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        expect(responses).toContainEqual({ method: 'plan-review-result', outcome: { outcome: 'selected', optionId: 'approve_once' } });
      } finally {
        await backend.dispose();
        permissionHandler.reset();
      }
    });
  });

  it('applies the selected native approvals before the first prompt, resume and fork on older Kimi', async () => {
    await withTempDir('happier-kimi-backend-', async (dir) => {
      const physicalDir = realpathSync(dir);
      const command = writeKimiFixture(dir, 'current', '2.8.1');
      const options = {
        cwd: dir, env: { HAPPIER_KIMI_PATH: command, KIMI_CODE_HOME: join(dir, 'kimi-home') }, permissionMode: 'yolo' as const,
        mcpServers: { happier: { command: '/bin/echo', args: ['noop'] } },
      };
      const fresh = createKimiBackend(options);
      const events: AgentMessage[] = [];
      fresh.onMessage((event) => events.push(event));
      try {
        expect(await fresh.startSession('fixture initial prompt')).toMatchObject({ sessionId: 'kimi-fixture-session' });
        if (!(fresh instanceof AcpBackend)) throw new Error('Expected shared ACP backend');
        await fresh.waitForResponseComplete();
        expect(events.filter((event) => event.type === 'event' && event.name === 'session_modes_state'))
          .toEqual([expect.objectContaining({ payload: {
            currentModeId: 'auto', availableModes: [
              { id: 'default', name: 'Default' }, { id: 'auto', name: 'Auto' }, { id: 'yolo', name: 'YOLO' },
            ],
          } })]);
        expect(events.filter((event) => event.type === 'event' && event.name === 'config_options_state'))
          .toEqual([expect.objectContaining({ payload: { configOptions: [expect.objectContaining({ id: 'model' })] } })]);
        await expect(fresh.setSessionMode('kimi-fixture-session', 'plan')).rejects.toThrow(/disabled/);
        await expect(fresh.setSessionMode('kimi-fixture-session', 'yolo')).rejects.toThrow(/disabled/);
        await expect(fresh.setSessionConfigOption('kimi-fixture-session', 'mode', 'auto')).rejects.toThrow(/disabled/);
      } finally { await fresh.dispose(); }
      const resumed = createKimiBackend(options);
      try {
        expect(await resumed.loadSession?.('kimi-fixture-session')).toMatchObject({ sessionId: 'kimi-fixture-session' });
      } finally { await resumed.dispose(); }
      const requests = readFileSync(join(dir, 'requests.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      expect(requests.filter((request) => ['session/new', 'session/load'].includes(request.method))).toEqual([
        expect.objectContaining({ method: 'session/new', cwd: physicalDir, args: ['acp'], params: expect.objectContaining({ mcpServers: [expect.objectContaining({ name: 'happier', command: '/bin/echo' })] }) }),
        expect.objectContaining({ method: 'session/load', cwd: physicalDir, args: ['acp'], params: expect.objectContaining({ sessionId: 'kimi-fixture-session', mcpServers: [expect.objectContaining({ name: 'happier' })] }) }),
      ]);
      expect(requests.filter((request) => ['session/set_mode', 'session/prompt'].includes(request.method)).map((request) => request.params))
        .toEqual([
          { sessionId: 'kimi-fixture-session', modeId: 'auto' },
          expect.objectContaining({ sessionId: 'kimi-fixture-session', prompt: [{ type: 'text', text: 'fixture initial prompt' }] }),
          { sessionId: 'kimi-fixture-session', modeId: 'auto' },
        ]);
      const forked = createKimiBackend(options);
      try {
        if (!(forked instanceof AcpBackend)) throw new Error('Expected shared ACP backend');
        expect(await forked.forkSession({ sessionId: 'kimi-fixture-session' }))
          .toMatchObject({ sessionId: 'kimi-fixture-fork' });
      } finally { await forked.dispose(); }
      const executionRunBackendFactory = getExecutionRunBackendFactory('kimi');
      if (!executionRunBackendFactory) throw new Error('Expected Kimi execution-run backend factory');
      const executionRun = executionRunBackendFactory({
        backendId: 'kimi', cwd: dir, modelId: 'kimi-for-coding', permissionMode: 'default',
        permissionHandler: { handleToolCall: async () => ({ decision: 'denied' }) },
        isolation: { env: { HAPPIER_KIMI_PATH: command, KIMI_CODE_HOME: join(dir, 'kimi-home') } },
      });
      try {
        expect(await executionRun.startSession()).toMatchObject({ sessionId: 'kimi-fixture-session' });
      } finally { await executionRun.dispose(); }
      const executionRunRequests = readFileSync(join(dir, 'requests.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      expect(executionRunRequests).toContainEqual(expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ sessionId: 'kimi-fixture-session', configId: 'model', value: 'kimi-for-coding' }),
      }));
      expect(executionRunRequests.some((request) => request.method === 'session/set_model')).toBe(false);
      expect(executionRunRequests.filter((request) => request.method === 'session/set_mode').map((request) => request.params))
        .toEqual([
          { sessionId: 'kimi-fixture-session', modeId: 'auto' },
          { sessionId: 'kimi-fixture-session', modeId: 'auto' },
          { sessionId: 'kimi-fixture-fork', modeId: 'auto' },
          { sessionId: 'kimi-fixture-session', modeId: 'default' },
        ]);
    });
  });
});
