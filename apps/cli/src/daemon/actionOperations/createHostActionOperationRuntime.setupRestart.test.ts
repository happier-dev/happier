import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions';

import { readEffectiveSystemJournalAccess } from '@/daemon/service/userManagerGroups';
import { resolveDaemonRuntimeId } from '../startDaemon';
import { createHostActionOperationRuntime } from './createHostActionOperationRuntime';
import { prepareProjectOpenReceiptPersistence } from './projectOpenReceiptPersistence';

const scope = { accountId: 'account', machineId: 'machine' };

describe('Machine Setup user-service restart', () => {
  it('settles when the restart requires attendance before a replacement can start', async () => {
    const operationId = 'setup-restart-needs-attendance';
    const directory = await mkdtemp(join(tmpdir(), 'setup-user-restart-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const runtime = createHostActionOperationRuntime({ machineId: scope.machineId,
      resolveAccountId: async () => scope.accountId, generateOperationId: () => operationId,
      projectOpenReceiptPersistence: await prepareProjectOpenReceiptPersistence({ ...scope,
        directory: join(directory, 'receipts'), keyPath: join(directory, 'key.json') }) });
    const dispatched = Promise.withResolvers<void>();
    await runtime.observeExecution({ actionId: 'machines.setup.apply', input: {}, response: 'admission',
      execute: async context => {
        context.restartUserServices?.(async () => {
          dispatched.resolve();
          return 'needs_attendance';
        });
        return { ok: true, result: { operationId } };
      } });
    await dispatched.promise;
    await expect.poll(() => runtime.store.get(scope, operationId)).toMatchObject({
      state: 'failed', error: { errorCode: 'needs_attendance' },
    });
  });

  it.each([
    { groupsRefreshed: true, succeeded: true },
    { groupsRefreshed: false, succeeded: false },
    { groupsRefreshed: true, journal: 'readable', observedJournal: 'denied', succeeded: false },
    { groupsRefreshed: true, journal: 'readable', observedJournal: 'readable', succeeded: true },
    { groupsRefreshed: true, journal: 'denied', observedJournal: 'denied', succeeded: true },
    { groupsRefreshed: true, journal: 'denied', observedJournal: 'readable', succeeded: false },
    { groupsRefreshed: true, journal: 'readable', observedJournal: 'unavailable', succeeded: false },
  ] as const)('settles after replacement observes the retained setup requirement ($journal/$observedJournal)', async ({
    groupsRefreshed, journal, observedJournal, succeeded,
  }) => {
    const directory = await mkdtemp(join(tmpdir(), 'setup-user-restart-'));
    try {
      const open = () => prepareProjectOpenReceiptPersistence({ ...scope, directory: join(directory, 'receipts'),
        keyPath: join(directory, 'key.json') });
      const snapshots: ActionOperationSnapshotV1[] = [];
      const operationId = 'setup-before-restart';
      const result = { operationId };
      const departingRuntimeId = 'departing-runtime';
      const runtime = async () => createHostActionOperationRuntime({ machineId: scope.machineId,
        runtimeId: departingRuntimeId,
        resolveAccountId: async () => scope.accountId, generateOperationId: () => operationId,
        publishSnapshot: snapshot => { snapshots.push(snapshot); }, projectOpenReceiptPersistence: await open() });
      const departing = await runtime();
      const prepared = Promise.withResolvers<void>();
      const dispatched = Promise.withResolvers<void>();
      const restart = vi.fn(async () => { dispatched.resolve(); return 'applied' as const; });
      const admission = await departing.observeExecution({ actionId: journal === 'denied' ? 'machines.setup.remove' : 'machines.setup.apply', input: {}, response: 'admission',
        execute: async context => {
          context.restartUserServices?.(restart, journal);
          prepared.resolve();
          return { ok: true, result };
        } });
      expect(admission).toEqual({ ok: true, result: { status: 'accepted', operationId, machineId: scope.machineId } });
      await prepared.promise;
      expect(departing.store.get(scope, operationId)?.state).toBe('running');
      // No observer reaches the departing daemon.
      await expect.poll(() => restart.mock.calls.length).toBe(1);
      await dispatched.promise;
      expect(departing.store.get(scope, operationId)).toMatchObject({ state: 'running', cancellation: 'unsupported' });

      const retained = (await open()).retained;
      expect(retained[0]).toMatchObject({ setupRestartRuntimeId: departingRuntimeId });
      expect(resolveDaemonRuntimeId({}, retained)).toBe(departingRuntimeId);
      expect(resolveDaemonRuntimeId({ HAPPIER_DAEMON_RUNTIME_ID: 'explicit-runtime' }, retained)).toBe('explicit-runtime');

      const replacement = await runtime();
      const terminal = replacement.handlers.getV2({ waitForTerminal: true, operationId });
      expect(await replacement.handlers.getV2({ operationId })).toMatchObject({ kind: 'found', operation: { state: 'running' } });
      expect(snapshots.some(snapshot => snapshot.state === 'succeeded')).toBe(false);
      expect(await replacement.handlers.getV2({ operationId: 'unrelated' })).toEqual({ kind: 'not_found' });

      // The replacement's installed receiver has registered on the Home socket.
      const access = observedJournal && await readEffectiveSystemJournalAccess(async command => {
        expect(command.executable).toBe('journalctl');
        expect(command.args).toContain('--system');
        if (observedJournal === 'denied') return { code: 1, stdout: '', stderr: 'No journal files were opened due to insufficient permissions.' };
        if (observedJournal === 'unavailable') return { code: 0, stdout: '', stderr: '' };
        if (command.args.includes('--field=_SYSTEMD_UNIT')) return { code: 0, stdout: 'existing.service\n', stderr: '' };
        // The latest message about the service may come from systemd itself.
        const unit = command.args.includes('_SYSTEMD_UNIT=existing.service') ? 'existing.service' : 'init.scope';
        return { code: 0, stdout: JSON.stringify({ _SYSTEMD_UNIT: unit }), stderr: '' };
      });
      replacement.store.settleRecoveredSetupRestarts(groupsRefreshed, access);
      const settled = succeeded ? { state: 'succeeded', result } : { state: 'failed',
        error: { errorCode: groupsRefreshed ? 'journal_access_unconfirmed' : 'action_outcome_unknown', effectAttempted: true } };
      expect(await terminal).toMatchObject({ kind: 'found', operation: { operationId, ...settled } });
      const settledReceipts = (await open()).retained;
      expect(settledReceipts[0]).not.toHaveProperty('setupRestartRuntimeId');
      expect(resolveDaemonRuntimeId({}, settledReceipts)).not.toBe(departingRuntimeId);
      expect(await (await runtime()).handlers.getV2({ operationId })).toMatchObject({ kind: 'found', operation: settled });
      expect(restart).toHaveBeenCalledOnce();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
