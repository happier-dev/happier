import { expect, it, vi } from 'vitest';

import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readPendingExecutionRunWorkerUpdates, readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';

import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

type Fixture = Parameters<Parameters<typeof withAdmittedSessionRun>[0]['run']>[0];

function requesterFor(fixture: Fixture, accountId = fixture.requesterWorkAttributionV1.accountId) {
  return {
    requesterWorkAttributionV1: { ...fixture.requesterWorkAttributionV1, accountId },
    actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
      requestRef: 'request-for-delegation',
      persona: { serverId: fixture.requesterWorkAttributionV1.serverId, sessionId: fixture.session.sessionId },
      messageRole: 'user',
      origin: null,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'owner' },
    }),
  };
}

it.each([1, 3])('returns %i results to the Session after the original starter ends', async count => {
  await withAdmittedSessionRun({ directOwner: true, parentActive: true, resume: true, computerOwnerAccountId: 'other-computer-owner',
    run: async fixture => {
      const first = createNativeSessionBoundary();
      const helpers = Array.from({ length: count }, () => createNativeSessionBoundary());
      fixture.nativeOpen.mockImplementationOnce(first.open);
      for (const helper of helpers) fixture.nativeOpen.mockImplementationOnce(helper.open);
      const sessionId = fixture.session.sessionId;
      const oldest = fixture.bridge!;
      const starter = await fixture.start({ ...requesterFor(fixture), launchOrigin: { kind: 'session', sessionId } });
      await first.waitForInputs(1);
      expect(oldest.getPublic(starter.runId)?.retentionPolicy).toBe('ephemeral');
      const started = [];
      for (const helper of helpers) {
        started.push(await fixture.start({ ...requesterFor(fixture), workerUpdateParentRunId: starter.runId }));
        await helper.waitForInputs(1);
      }
      first.complete();
      await oldest.waitForTerminal(starter.runId);
      helpers.forEach(helper => helper.complete());
      await Promise.all(started.map(run => oldest.waitForTerminal(run.runId)));

      const bridge = await fixture.restartRunHost();
      const signal = new AbortController().signal;
      const seen: string[] = [];
      for (let index = 0; index <= count; index++) {
        const wake = await bridge.takeWorkerUpdate(sessionId, signal);
        if (!wake) break;
        if (wake.update.workerId !== starter.runId) {
          expect(wake.update).toMatchObject({ meantFor: { kind: 'execution_run', runId: starter.runId } });
          expect(wake.actionRequestAttributionV1?.requester?.accountId).toBe(fixture.requesterWorkAttributionV1.accountId);
        }
        wake.acknowledgeAccepted();
        seen.push(wake.update.workerId);
      }
      expect(seen.sort()).toEqual([starter, ...started].map(run => run.runId).sort());
      await bridge.prepareWorkerUpdates(sessionId, { signal });
      expect(await (await fixture.restartRunHost()).takeWorkerUpdate(sessionId, signal)).toBeNull();
    },
  });
}, 60_000);

it.each(['surviving', 'other requester', 'stopped'] as const)('settles a grandchild report with a %s starter', async scenario => {
  await withAdmittedSessionRun({ directOwner: true, parentActive: true, resume: true,
    run: async fixture => {
      const oldest = createNativeSessionBoundary(() => 'grandparent');
      const middle = createNativeSessionBoundary(() => 'middle');
      const helper = createNativeSessionBoundary(() => 'grandchild');
      fixture.nativeOpen.mockImplementationOnce(oldest.open).mockImplementationOnce(middle.open).mockImplementationOnce(helper.open);
      const { session } = fixture;
      let bridge = fixture.bridge;
      if (!bridge) throw new Error('Fixture Run host is missing');
      session['executionRunPendingTargetListeners'].clear();
      const sessionId = session.sessionId;
      const requester = requesterFor(fixture);
      const outside = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only',
        sourceAuthority: { kind: 'mediatedExternal', mediatorPluginId: fixture.agentIdentity.pluginId,
          sourceRef: 'outside-grandchild-question', sourceRevisionOrEpoch: '1', admittedPermissionCeiling: 'read-only',
          remoteApprovalMaxScope: 'request' } } as const;

      const grandparent = await fixture.start({
        ...requester,
        launchOrigin: { kind: 'session', sessionId },
        retentionPolicy: 'resumable',
      });
      await vi.waitFor(() => expect(oldest.inputs).toHaveLength(1), { timeout: 10_000 });
      if (scenario === 'other requester') {
        oldest.complete();
        await bridge.waitForTerminal(grandparent.runId);
        await oldest.whenDisposed();
        // Drain the old host's checkpoints before installing the foreign requester's record.
        bridge = await fixture.restartRunHost();
        const retained = await readRetainedExecutionRunRecord(grandparent.runId);
        if (!retained) throw new Error('Missing retained grandparent');
        // This Home fixture has one sign-in. Restore a Run previously owned by a different requester.
        await retainExecutionRunState({ ...retained.state, admittedAccountId: 'computer-custodian' });
      }
      const activeBridge = bridge;
      const starter = await fixture.start({ ...requester, workerUpdateParentRunId: grandparent.runId });
      fixture.nativeOpen.mockImplementation(oldest.open);
      await vi.waitFor(() => expect(middle.inputs).toHaveLength(1), { timeout: 10_000 });
      const producer = await fixture.start({ ...requester, workerUpdateParentRunId: starter.runId,
        causalPermissionAuthority: outside });
      await vi.waitFor(() => expect(helper.inputs).toHaveLength(1), { timeout: 10_000 });
      if (scenario !== 'other requester') {
        oldest.complete();
        await bridge.waitForTerminal(grandparent.runId);
        await oldest.whenDisposed();
        expect(bridge.getPublic(grandparent.runId)?.status).toBe('succeeded');
      }
      if (scenario === 'stopped') await bridge.stop(starter.runId);
      else middle.fail({ code: 'execution_run_failed', severity: 'error' });
      await bridge.waitForTerminal(starter.runId);

      const wakeGrandparent = async (count: number) => {
        await vi.waitFor(async () => {
          session['notifyExecutionRunPendingTarget'](grandparent.runId);
          await activeBridge.reconcilePendingExecutionRunTarget(grandparent.runId);
          expect(oldest.inputs).toHaveLength(count);
        }, { timeout: 10_000 });
      };
      if (scenario === 'surviving') {
        await wakeGrandparent(2);
        oldest.complete();
        await bridge.waitForTerminal(grandparent.runId);
        await oldest.whenDisposed();
      }
      helper.complete(JSON.stringify({ summary: 'Answer from the outside source', deliverables: [] }));
      await bridge.waitForTerminal(producer.runId);

      if (scenario === 'surviving') {
        await wakeGrandparent(3);
        const report = oldest.inputs.at(-1);
        expect(report?.input.text).toContain('Answer from the outside source');
        expect(report?.causalPermissionAuthority).toEqual(outside);
        oldest.complete();
        await bridge.waitForTerminal(grandparent.runId);
      } else {
        const restored = await fixture.restartRunHost();
        const signal = new AbortController().signal;
        const observed: Array<NonNullable<Awaited<ReturnType<typeof restored.takeWorkerUpdate>>>> = [];
        for (let wake = await restored.takeWorkerUpdate(sessionId, signal); wake; wake = await restored.takeWorkerUpdate(sessionId, signal)) {
          observed.push(wake);
          wake.acknowledgeAccepted();
        }
        const report = observed.find(item => item.update.workerId === producer.runId);
        if (scenario === 'stopped') {
          expect(report).toBeUndefined();
          expect((await readPendingExecutionRunWorkerUpdates()).some(item => item.update.workerId === producer.runId)).toBe(false);
          expect((await readRetainedExecutionRunRecord(producer.runId))?.state.latestToolResult)
            .toMatchObject({ summary: 'Answer from the outside source' });
        } else {
          expect((await readRetainedExecutionRunRecord(grandparent.runId))?.state.admittedAccountId).toBe('computer-custodian');
          expect(await session.listExecutionRunPendingDeliveryStatuses(grandparent.runId)).toEqual([]);
          expect(oldest.inputs).toHaveLength(1);
          expect(report?.update.meantFor).toMatchObject({ kind: 'execution_run', runId: starter.runId });
          expect(report?.causalPermissionAuthority).toEqual(outside);
        }
        expect(oldest.inputs.every(input => !JSON.stringify(input).includes('Answer from the outside source'))).toBe(true);
      }
    },
  });
}, 60_000);
