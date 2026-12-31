import { readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { configuration } from '@/configuration';
import { resolveReleaseRingScopedBasename } from '@/cli/runtime/publicReleaseChannel';

import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveStartedSessionTurnReturnLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readPendingExecutionRunWorkerUpdates, readRetainedExecutionRunRecord, retainExecutionRunStartedSession, retainExecutionRunState,
  updateRetainedExecutionRunStartedSession } from '@/daemon/executionRunRegistry';

import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';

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

const owner = { person: 'the owner', accountId: undefined, permissionMode: 'yolo', kept: 'yolo', helperFor: undefined, writtenBy: undefined } as const;
const guest = { person: 'a guest', accountId: 'guest', permissionMode: 'workspace_write', kept: 'safe-yolo', helperFor: undefined, writtenBy: undefined } as const;
it.each([
  ...[owner, guest].flatMap(who => [
    { ...who, runClass: 'bounded', restart: false } as const,
    { ...who, runClass: 'bounded', restart: true } as const,
    // Its first message waits in the Session's queue, so the Session's default mode limits every turn from the first on.
    { ...who, kept: 'default', runClass: 'long_lived', restart: false } as const,
  ]),
  // Another person's later message to the helper keeps the helper's own limit.
  { ...owner, kept: 'read-only', runClass: 'bounded', restart: false, helperFor: 'guest' } as const,
  // A message from somebody Home can't name isn't the unnamed owner's.
  { ...owner, person: 'an unnamed owner', kept: 'read-only', runClass: 'bounded', restart: false, helperFor: undefined, writtenBy: 'embed visitor' } as const,
  { ...owner, person: 'an unnamed owner', kept: 'read-only', runClass: 'bounded', restart: true, helperFor: undefined, writtenBy: 'embed visitor' } as const,
  { ...owner, kept: 'read-only', runClass: 'bounded', restart: false, helperFor: undefined, writtenBy: 'limited token' } as const,
  { ...owner, kept: 'read-only', runClass: 'bounded', restart: true, helperFor: undefined, writtenBy: 'limited token' } as const,
  // The owner's own message to the helper leaves the starter's permission alone.
  { ...owner, runClass: 'bounded', restart: false, helperFor: undefined, writtenBy: 'owner' } as const,
])('a $runClass Run of $person keeps $kept when its read-only helper answers (host restart: $restart, helper continued by: $helperFor, written to by: $writtenBy)', async ({
  person, accountId, permissionMode, kept, runClass, restart, helperFor, writtenBy,
}) => {
  await withAdmittedSessionRun({ directOwner: true, parentActive: true, resume: true,
    ...(writtenBy === 'embed visitor' ? { runPendingSender: writtenBy } : {}),
    ...(writtenBy === 'limited token' ? { runPendingLimits: { models: null, permissionModes: ['read-only'] } } : {}),
    run: async fixture => {
      const agent = createNativeSessionBoundary(() => 'starter');
      const helper = createNativeSessionBoundary(() => 'helper');
      fixture.nativeOpen.mockImplementationOnce(agent.open).mockImplementationOnce(helper.open).mockImplementation(agent.open);
      const { session } = fixture;
      let bridge = fixture.bridge!;
      session['executionRunPendingTargetListeners'].clear();
      const named = (requester: string | undefined = accountId) => person === 'an unnamed owner'
        ? { requesterWorkAttributionV1: requesterFor(fixture).requesterWorkAttributionV1 }
        : { ...requesterFor(fixture), actionRequestAttributionV1: requesterFor(fixture, requester).actionRequestAttributionV1 };
      const starter = await fixture.start({ ...named(), launchOrigin: { kind: 'session', sessionId: session.sessionId },
        permissionMode, retentionPolicy: 'resumable', runClass, ioMode: runClass === 'bounded' ? 'request_response' : 'streaming' });
      const notice = async (count: number) => vi.waitFor(async () => {
        session['notifyExecutionRunPendingTarget'](starter.runId);
        await bridge.reconcilePendingExecutionRunTarget(starter.runId);
        expect(agent.inputs).toHaveLength(count);
      }, { timeout: 15_000 });
      await notice(1);
      const depth = bridge.get(starter.runId)?.depth;
      const producer = await fixture.start({ ...named(helperFor), workerUpdateParentRunId: starter.runId });
      await vi.waitFor(() => expect(helper.inputs).toHaveLength(1), { timeout: 10_000 });
      agent.complete(JSON.stringify({ summary: 'Started a helper.', deliverables: [] }));
      if (runClass === 'bounded') {
        await bridge.waitForTerminal(starter.runId);
        await agent.whenDisposed();
      }
      if (writtenBy) {
        const response = await fetch(`${fixture.serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${producer.runId}/pending`, {
          method: 'POST', headers: { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ v: 1, localId: 'to-helper', targetMachineId: fixture.requesterWorkAttributionV1.machineId,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Look once more.' },
              meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }),
        });
        expect(response.status, await response.text()).toBe(200);
        helper.complete(JSON.stringify({ summary: 'A first look', deliverables: [] }));
        await vi.waitFor(() => {
          session['notifyExecutionRunPendingTarget'](producer.runId);
          expect(helper.inputs.at(-1)?.input.text).toContain('Look once more.');
        }, { timeout: 15_000 });
      }
      helper.complete(JSON.stringify({ summary: 'The helper is done', deliverables: [] }));
      await bridge.waitForTerminal(producer.runId);
      if (restart) {
        bridge = await fixture.restartRunHost();
        await bridge.recoverRetainedRuns();
      }
      await notice(2);
      const woken = agent.inputs.at(-1);
      expect(woken?.input.text).toContain('The helper is done');
      expect(woken?.causalPermissionAuthority).toEqual({ kind: 'admittedSessionInputV1', admittedPermissionCeiling: kept });
      if (!helperFor && (!writtenBy || writtenBy === 'owner')) expect(woken?.causalPermissionAuthority).toEqual(agent.inputs[0]?.causalPermissionAuthority);
      const requester = writtenBy === 'embed visitor' ? null
        : { accountId: helperFor ?? accountId ?? fixture.requesterWorkAttributionV1.accountId };
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(starter.runId))?.state).toMatchObject({
        depth, launch: { actionRequestAttributionV1: { requester },
          workPermissionAuthority: { admittedPermissionCeiling: kept } },
      }), { timeout: 10_000 });
      agent.complete(JSON.stringify({ summary: 'Read the answer.', deliverables: [] }));
    },
  });
}, 60_000);

it('keeps the read-only limit of a token that goes on with a finished helper', async () => {
  await withAdmittedSessionRun({ directOwner: true, parentActive: true, resume: true,
    run: async fixture => {
      const agent = createNativeSessionBoundary(() => 'starter');
      const helper = createNativeSessionBoundary(() => 'helper');
      fixture.nativeOpen.mockImplementationOnce(agent.open).mockImplementationOnce(helper.open)
        .mockImplementationOnce(agent.open).mockImplementationOnce(helper.open).mockImplementation(agent.open);
      const { session } = fixture;
      const bridge = fixture.bridge!;
      const { sessionId } = session;
      const runtimeAccountId = fixture.requesterWorkAttributionV1.accountId;
      session['executionRunPendingTargetListeners'].clear();
      const done = JSON.stringify({ summary: 'Done.', deliverables: [] });
      const starter = await fixture.start({ ...requesterFor(fixture), launchOrigin: { kind: 'session', sessionId },
        permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' });
      const wokenWith = async (count: number, ceiling: string) => {
        await vi.waitFor(async () => {
          session['notifyExecutionRunPendingTarget'](starter.runId);
          await bridge.reconcilePendingExecutionRunTarget(starter.runId);
          expect(agent.inputs).toHaveLength(count);
        }, { timeout: 15_000 });
        expect(agent.inputs.at(-1)?.causalPermissionAuthority).toEqual({ kind: 'admittedSessionInputV1', admittedPermissionCeiling: ceiling });
      };
      await wokenWith(1, 'yolo');
      const producer = await fixture.start({ ...requesterFor(fixture), workerUpdateParentRunId: starter.runId,
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' });
      await vi.waitFor(() => expect(helper.inputs).toHaveLength(1), { timeout: 10_000 });
      agent.complete(done);
      await bridge.waitForTerminal(starter.runId);
      helper.complete(done);
      await bridge.waitForTerminal(producer.runId);
      await wokenWith(2, 'yolo');
      agent.complete(done);
      await bridge.waitForTerminal(starter.runId);

      const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true,
        context: { cwd: fixture.directory, sessionId, ...fixture.requesterWorkAttributionV1, runtimeAccountId,
          readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1 },
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }) });
      const sent = await actions.execute('execution.run.send', { sessionId, runId: producer.runId, message: 'Look once more.',
        resume: true, localInputId: 'token-input' }, { surface: 'rpc', authority: 'present_user', runtimeAccountId,
        callerInputConstraints: { models: null, permissionModes: ['read-only'] },
        rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId } });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(helper.inputs).toHaveLength(2), { timeout: 10_000 });
      expect(JSON.stringify(bridge.getPublic(producer.runId))).not.toContain('workLimitedBySender');
      helper.complete(done);
      await bridge.waitForTerminal(producer.runId);
      await wokenWith(3, 'read-only');
      agent.complete(done);
    },
  });
}, 60_000);

it.each([
  { startedFor: 'the same person', refused: false },
  { startedFor: 'somebody else', refused: true },
])('keeps a read-only Run below its Full access Session when a Session started for $startedFor returns', async ({ refused }) => {
  const rejected: string[] = [];
  let onClaim: (() => Promise<void>) | undefined;
  await withAdmittedSessionRun({ directOwner: true, parentActive: true, resume: true,
    parentMetadata: { permissionMode: 'yolo', permissionModeUpdatedAt: 1 }, onPendingRejected: code => rejected.push(code),
    beforeRunPendingClaimAck: async () => await onClaim?.(),
    run: async fixture => {
      const agent = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(agent.open);
      const { session } = fixture;
      const { sessionId } = session;
      const bridge = fixture.bridge!;
      const starter = await fixture.start({ ...requesterFor(fixture), launchOrigin: { kind: 'session', sessionId },
        permissionMode: 'read_only', retentionPolicy: 'resumable' });
      await vi.waitFor(() => expect(agent.inputs).toHaveLength(1), { timeout: 10_000 });
      agent.complete();
      await bridge.waitForTerminal(starter.runId);
      await agent.whenDisposed();
      const childId = 'started-session';
      const sourceTurn = { id: 'child-turn', status: 'completed' } as const;
      const { actionRequestAttributionV1 } = requesterFor(fixture, refused ? 'somebody-else' : undefined);
      await retainExecutionRunStartedSession(starter.runId, { sessionId: childId, actionRequestAttributionV1,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } });
      await updateRetainedExecutionRunStartedSession(starter.runId, childId, { sourceTurn });
      const directory = join(configuration.happyHomeDir, 'tmp',
        resolveReleaseRingScopedBasename('daemon-execution-runs', configuration.publicReleaseRing));
      const kept = (await readdir(directory)).filter(name => name.startsWith('state-') && name.endsWith('.sealed'));
      expect(kept).toHaveLength(1);
      const record = join(directory, kept[0]!);
      // The computer can't read its record right after Home hands over the result, but at the next try it can.
      let reads = 0;
      onClaim = async () => {
        reads += 1;
        if (reads === 1) {
          await rename(record, `${record}.away`);
          await writeFile(record, 'unreadable for a moment');
        } else if (reads === 2) await rename(`${record}.away`, record);
      };
      const source = { sourceSessionId: childId, sourceTurn };
      const localId = deriveStartedSessionTurnReturnLocalIdV1(source);
      const admission = buildTrustedHostSessionInputAdmissionV1(null, actionRequestAttributionV1, 'yolo');
      expect(await session.enqueueSessionUserMessageWithDisposition({
        text: 'The Session is done', localId, recipient: { kind: 'execution_run', runId: starter.runId },
        requestedAction: { v: 2, kind: 'recover_execution_run' },
        inputAdmission: { ...admission, request: { ...admission.request, returnedAnswer: {
          startedWork: { kind: 'session', sessionId, localId, ...source }, outcome: 'answer', delivery: 'wake' } } },
      })).toMatchObject({ status: 'accepted' });
      await vi.waitFor(async () => {
        session['notifyExecutionRunPendingTarget'](starter.runId);
        await bridge.reconcilePendingExecutionRunTarget(starter.runId);
        expect([rejected, agent.inputs.length]).toEqual(refused ? [['session_input_permission_ceiling_rejected'], 1] : [[], 2]);
      }, { timeout: 15_000 });
      expect(reads).toBeGreaterThan(1);
      if (!refused) {
        expect(agent.inputs.at(-1)?.causalPermissionAuthority).toMatchObject({ admittedPermissionCeiling: 'read-only' });
        agent.complete();
      }
    },
  });
}, 60_000);
