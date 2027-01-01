import { expect, it, vi } from 'vitest';

import { readTurnSourceInput } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { cancelSessionInput } from '@/session/services/cancelSessionInput';
import { createLocalMachineActionTransportFixture } from '@/testkit/apiMachineTransport';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

type Fixture = Parameters<Parameters<typeof withAdmittedSessionRun>[0]['run']>[0];

it.each([
  { resume: false, stop: true, description: 'withdraws the queued child input when a new lead stops' },
  { resume: true, stop: true, description: 'withdraws the queued child input when a reopened lead stops' },
  { resume: false, stop: false, description: 'leaves a queued child input alone on normal lead completion' },
])('$description', async ({ resume, stop }) => {
  const childSessionId = `c${'e'.repeat(24)}`;
  const childPath = `/v2/sessions/${childSessionId}`;
  const pending = new Map<string, 'none' | 'wait'>();
  const watching = Promise.withResolvers<string>();
  let fixture: Fixture;
  await withAdmittedSessionRun({
    parentRuntime: true,
    nativeParentTurn: true,
    resume,
    registerHomeRoutes(home) {
      home.get(childPath, async () => ({ session: createSessionRecordFixture({
        id: childSessionId, active: true, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'admitted-machine' }),
        share: null,
      }) }));
      home.get(`${childPath}/delivery-mutes`, async () => ({ scopes: [] }));
      home.get(`${childPath}/messages/reply-capability`, async () => ({ v: 1, protocolVersions: [1] }));
      home.get(`${childPath}/pending`, async () => ({ pending: [] }));
      home.get(`/v1/sessions/${childSessionId}/messages`, async () => ({ messages: [], hasMore: false }));
      home.get<{ Params: { localId: string } }>(`${childPath}/messages/by-local-id/:localId`, async () => ({ message: null }));
      home.get<{ Params: { localId: string } }>(`${childPath}/messages/by-local-id/:localId/reply`, async (request, reply) => {
        if (pending.get(request.params.localId) !== 'wait') return reply.code(404).send({ error: 'Message not found' });
        watching.resolve(request.params.localId);
        return { v: 1, status: 'available', progress: { v: 1, mode: 'wait', disposition: 'observing' } };
      });
      home.post<{ Params: { localId: string } }>(`${childPath}/pending/:localId/discard`, async (request, reply) => pending.delete(request.params.localId)
        ? { ok: true }
        : reply.code(404).send({ error: 'not-found' }));
    },
    tools: {
      async executeAccountAction(operation, signal, sessionReplyStopSignal) {
        const { credentials, session, serverHttpBaseUrl } = fixture;
        const { witness } = operation;
        const executor = createActionExecutor(createCliActionDeps({
          credentials, token: credentials.token, mode: 'plain', ctx: null,
          sessionId: session.sessionId, serverHttpBaseUrl,
          getCurrentTurnWorkDepth: turnId => turnId === witness.turnId ? witness.workDepth : undefined,
          sessionMessageReplyPublisher: session,
          machineActionDirectTargetTransport: createLocalMachineActionTransportFixture('admitted-machine'),
          machineAdmissionTransport: async request => {
            const admitted = SessionPendingEnqueueByMachineRequestV1Schema.parse(request);
            pending.set(admitted.localId, admitted.reply?.mode === 'wait' ? 'wait' : 'none');
            return { status: 'accepted', localId: admitted.localId };
          },
        }));
        return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => executor.execute(operation.actionId, operation.input, {
          surface: 'mcp', authority: 'account_automation', bypassApprovals: true, defaultSessionId: session.sessionId,
          serverId: session.getServerBinding().serverId, runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
          actionRequestId: operation.requestId, signal, sessionReplyStopSignal,
          ...(witness.agentStartCaller ? { actionCaller: witness.agentStartCaller } : {}),
          ...(witness.actionRequestAttributionV1 ? { actionRequestAttributionV1: witness.actionRequestAttributionV1 } : {}),
          callerPermissionMode: witness.callerPermissionMode ?? null,
          // The fixture feeds the lead queue directly. Supply the Home admission receipt
          // at the receiving daemon boundary for that same requester and turn.
          causalPermissionAuthority: witness.causalPermissionAuthority ?? {
            kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
          },
          sessionInputSource: { sourceSessionId: session.sessionId, sourceTurnId: witness.turnId, ...readTurnSourceInput(witness), via: 'action' },
        }));
      },
    },
    async run(current) {
      fixture = current;
      await fixture.submitLeadPrompt('Send a background message, then wait for the other reply.');
      const send = (localId: string, reply: 'none' | 'wait') =>
        fixture.rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, {
          toolName: 'action_execute', toolCallId: crypto.randomUUID(),
          args: { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
            input: { sessionId: childSessionId, localId, reply, timeoutSeconds: 12, message: `Child request ${localId}` } },
        });
      const background = await send('background', 'none');
      expect(background, JSON.stringify({ outcome: background, daemon: fixture.daemonObservations, home: fixture.readHomeBoundary() }))
        .toMatchObject({ ok: true, result: { status: 'accepted' } });
      const stopped = send('foreground', 'wait');
      try {
        expect(await Promise.race([
          watching.promise, stopped.then(value => { throw new Error(JSON.stringify({ value, daemon: fixture.daemonObservations, home: fixture.readHomeBoundary() })); }),
        ])).toBe('foreground');
        if (stop) {
          await expect(fixture.rpc.invokeLocal('abort', {}, { verifiedPeerAuthority: 'present_user' }))
            .resolves.toMatchObject({ requested: true });
        } else {
          fixture.completeLeadTurn();
        }
        await stopped;
        expect(pending.has('background')).toBe(true);
        if (stop) await vi.waitFor(() => expect(pending.has('foreground')).toBe(false), { timeout: 5_000 });
        else expect(pending.has('foreground')).toBe(true);
      } finally {
        if (stop) fixture.completeLeadTurn();
        await stopped.catch(() => undefined);
      }
    },
  });
}, 60_000);

it('keeps a native turn running when the requested input is merged with another input', async () => {
  await withAdmittedSessionRun({
    parentRuntime: true,
    nativeParentTurn: true,
    async run(fixture) {
      const localId = 'merged-child-input';
      await fixture.startMergedLeadTurn(localId);
      try {
        await expect(fixture.rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1,
          { sessionId: fixture.session.sessionId, localId, onlyIfUnshared: true }, { verifiedPeerAuthority: 'present_user' }))
          .resolves.toMatchObject({ ok: false, status: 'notCurrent' });
        await expect(fixture.rpc.invokeLocal('abort', {}, { verifiedPeerAuthority: 'present_user' }))
          .resolves.toMatchObject({ requested: true });
      } finally {
        fixture.completeLeadTurn();
      }
    },
  });
}, 60_000);

it('keeps a steered turn on reply-wait Stop and cancels that same turn for a Workflow', async () => {
  await withAdmittedSessionRun({
    parentRuntime: true,
    nativeParentTurn: true,
    steer: true,
    registerHomeRoutes(home) {
      home.post('/v2/sessions/admitted-session/pending/:id/discard', async (_request, reply) =>
        reply.code(404).send({ error: 'not-found' }));
    },
    async run(fixture) {
      await fixture.submitLeadPrompt('Run the Workflow Session step.');
      try {
        const [stepInput] = fixture.readLeadInputs();
        const localId = stepInput?.inputIds[0];
        if (!localId) throw new Error('Missing admitted step input');
        await fixture.steerLeadTurn('Include this independent hint.');
        const [, steeredInput] = fixture.readLeadInputs();
        expect(steeredInput).toMatchObject({ delivery: { kind: 'steer', turnId: stepInput.delivery.turnId } });
        expect(steeredInput?.inputIds).not.toContain(localId);

        const target = { credentials: fixture.credentials, sessionId: fixture.session.sessionId, localId };
        const replyWaitStop = { ...target, onlyIfUnshared: true as const };
        await expect(cancelSessionInput(replyWaitStop)).resolves.toMatchObject({
          kind: 'turn_cancel_refused', status: 'notCurrent',
        });
        expect(fixture.session.getActiveTurnAdmissionWitness()).toMatchObject({ turnId: stepInput.delivery.turnId });

        await expect(cancelSessionInput(target)).resolves.toMatchObject({ kind: 'turn_cancel_requested' });
        await vi.waitFor(() => expect(fixture.session.getActiveTurnAdmissionWitness()).toBeNull());
      } finally {
        fixture.completeLeadTurn();
      }
    },
  });
}, 60_000);
