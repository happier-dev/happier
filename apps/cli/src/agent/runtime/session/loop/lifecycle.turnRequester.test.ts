import { afterEach, expect, it, vi } from 'vitest';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol';
import type { RuntimeTurnMessageHandler } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createTurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { createSessionHolderAdoptedTurnReader } from '@/subprocess/supervision/sessionHolder';
import { createLifecycleParams } from './lifecycle.testkit';
import { runSessionLoopLifecycle, type SessionLoopLifecycleParams } from './lifecycle';

const guest: ActionRequestAttributionV1 = { requestRef: 'run-1', requester: { serverId: 'srv_turn_requester', accountId: 'guest' },
  persona: { serverId: 'srv_turn_requester', sessionId: 'session-1' }, origin: null };
const nobodyKnownIn = (turnId: string) => ({ ...guest, requestRef: turnId, requester: null });
const owner: ActionRequestAttributionV1 = { ...guest, requestRef: 'message-1', requester: { serverId: 'srv_turn_requester', accountId: 'owner' } };
type Step = Readonly<{ turnId: string; inputs?: readonly (ActionRequestAttributionV1 | null)[]; goesOnFor?: ActionRequestAttributionV1 | null }>;

afterEach(() => vi.unstubAllEnvs());

it('accepts a runtime cancellation with no turn ID or matching Stop request', async () => {
  const base = createLifecycleParams({ policyAgentId: 'codex' });
  let publish: RuntimeTurnMessageHandler | undefined;
  const runtime = { ...base.runtime,
    subscribeRuntimeEvents: (handler: RuntimeTurnMessageHandler) => { publish = handler; return () => undefined; },
  } as unknown as SessionLoopLifecycleParams['runtime'] & SessionLoopLifecycleParams['hookRuntime'];
  let reported = false;
  await runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime, deps: { ...base.deps,
    runPermissionModePromptLoopFn: vi.fn(async () => {
      if (!publish) throw new Error('Runtime events were not subscribed');
      // A runtime event arriving without the typed turn ID must not match an absent Stop.
      const legacyReport: unknown = {
        kind: 'turn-cancelled', cause: 'user', sessionId: 'session-1', emittedAtMs: 1, sequence: 1,
      };
      publish(legacyReport as AgentSessionRuntimeEvent);
      reported = true;
    }),
  } });
  expect(reported).toBe(true);
});

/** Runs the turns, fails the last one, and answers what the row that closes it says about its person. */
async function readFailedTurnRequester(steps: readonly Step[], requiresDurableTurnCompletionMarker: boolean,
  homeKnown: 'throughout' | 'only when the row is written' | 'only before the turn fails' = 'throughout'): Promise<unknown> {
  const base = createLifecycleParams({ policyAgentId: 'codex' });
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;
  Object.assign(base.session, { requiresDurableTurnCompletionMarker, getServerIdentityId: () => homeConnected ? 'srv_turn_requester' : undefined });
  let homeConnected = homeKnown !== 'only when the row is written';
  let emit: RuntimeTurnMessageHandler = () => {};
  let admission: Readonly<Record<string, unknown>> | null = null;
  let sequence = 0;
  const publish = (event: Readonly<Record<string, unknown>>) => emit(AgentSessionRuntimeEventV1Schema.parse({
    sequence: ++sequence, sessionId: 'session-1', emittedAtMs: sequence, ...event }));
  const runtime = { ...base.runtime,
    readActiveTurnAdmissionWitness: () => admission,
    subscribeRuntimeEvents: (handler: RuntimeTurnMessageHandler) => { emit = handler; return () => undefined; },
  } as unknown as SessionLoopLifecycleParams['runtime'] & SessionLoopLifecycleParams['hookRuntime'];
  await runSessionLoopLifecycle({ ...base, opts: { ...base.opts, credentials: { ...base.opts.credentials!, token } }, runtime, hookRuntime: runtime, deps: { ...base.deps,
    runPermissionModePromptLoopFn: vi.fn(async ({ runtime: turns }) => {
      for (const [index, { turnId, inputs = [], goesOnFor }] of steps.entries()) {
        admission = goesOnFor === undefined ? null
          : { turnId, inputId: 'earlier', userMessageSeq: null, userMessageSeqs: [], ...(goesOnFor ? { actionRequestAttributionV1: goesOnFor } : {}) };
        publish({ kind: 'turn-start', turnId, startedBy: inputs.length ? 'host' : 'provider' });
        for (const [inputIndex, actionRequestAttributionV1] of inputs.entries()) {
          const localId = `${turnId}-input-${inputIndex}`;
          await turns.sendTurnPrompt('', { localId, turnId, ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}) });
          publish({ kind: 'input-accepted', inputIds: [localId], delivery: { kind: 'newTurn', turnId } });
        }
        if (index === steps.length - 1) homeConnected = homeKnown !== 'only before the turn fails';
        publish(index === steps.length - 1
          ? { kind: 'turn-failed', turnId, diagnostic: { code: 'usage_limit', severity: 'error', message: 'Usage limit reached' } }
          : { kind: 'turn-complete', turnId });
      }
    }) } });
  const failed = steps.at(-1)!.turnId;
  const write = vi.mocked(base.session.enqueueAgentMessageCommitted).mock.calls
    .find(([, , options]) => options?.localId === `${failed}:turn_failed`);
  if (!write) throw new Error('The failed turn has no closing row');
  return write[2]?.meta?.actionRequestAttributionV1;
}

it.each([true, false])('records whom a failed turn worked for (closing row owned by the runtime: %s)', async durable => {
  const guestRun: Step = { turnId: 'guest-run', inputs: [guest] };
  // The Session's own Account: its finished Run, its goal, or a turn started in the Agent's own terminal.
  expect(await readFailedTurnRequester([{ turnId: 'own-run', inputs: [null] }], durable)).toBeUndefined();
  expect(await readFailedTurnRequester([{ turnId: 'own-goal' }], durable)).toBeUndefined();
  // The owner's own message names the owner; it makes no later turn uncertain.
  expect(await readFailedTurnRequester([{ turnId: 'own-message', inputs: [owner] }, { turnId: 'own-goal' }], durable)).toBeUndefined();
  // A guest's finished Run, and the turn the Agent goes on with for that guest.
  expect(await readFailedTurnRequester([guestRun], durable)).toEqual(guest);
  expect(await readFailedTurnRequester([guestRun, { turnId: 'goes-on', goesOnFor: guest }], durable)).toEqual(guest);
  // After a guest's job the Session's own work stays its own; what nobody admitted belongs to nobody known.
  expect(await readFailedTurnRequester([guestRun, { turnId: 'own-run', inputs: [null], goesOnFor: null }], durable)).toBeUndefined();
  expect(await readFailedTurnRequester([guestRun, { turnId: 'own-goal', goesOnFor: null }], durable)).toBeUndefined();
  expect(await readFailedTurnRequester([guestRun, { turnId: 'agent-started' }], durable)).toEqual(nobodyKnownIn('agent-started'));
  // Two people in one turn have no single requester.
  expect(await readFailedTurnRequester([{ turnId: 'joined', inputs: [guest, null] }], durable)).toEqual(nobodyKnownIn('joined'));
  // Another person without an Account stays one, also beside the owner and in what the Agent goes on with.
  const visitor: ActionRequestAttributionV1 = { ...guest, requester: null, fromAnotherPerson: true };
  const somebodyElseIn = (turnId: string) => ({ ...nobodyKnownIn(turnId), fromAnotherPerson: true });
  for (const inputs of [[owner, visitor], [visitor, owner]]) {
    expect(await readFailedTurnRequester([{ turnId: 'joined', inputs }], durable)).toEqual(somebodyElseIn('joined'));
  }
  expect(await readFailedTurnRequester([{ turnId: 'visit', inputs: [visitor] }, { turnId: 'agent-started' }], durable)).toEqual(somebodyElseIn('agent-started'));
});

it.each(['throughout', 'only when the row is written', 'only before the turn fails'] as const)('does not claim a turn taken over from a crashed process for the Session\u2019s own Account (Home known %s)', async homeKnown => {
  const takeOver = (turnId: string) => {
    vi.stubEnv('HAPPIER_SESSION_HOLDER_ADOPTED_TURN_V1', turnId);
    createSessionHolderAdoptedTurnReader()();
  };
  takeOver('taken-over');
  expect(await readFailedTurnRequester([{ turnId: 'taken-over' }], true, homeKnown)).toEqual(nobodyKnownIn('taken-over'));
  // What the Agent goes on with afterwards may still be the same person's; the next message is somebody's again.
  takeOver('taken-over');
  expect(await readFailedTurnRequester([{ turnId: 'taken-over' }, { turnId: 'goes-on' }], true, homeKnown)).toEqual(nobodyKnownIn('goes-on'));
  takeOver('taken-over');
  expect(await readFailedTurnRequester([{ turnId: 'taken-over' }, { turnId: 'own-message', inputs: [owner] }], true, homeKnown)).toEqual(owner);
});

it.each([
  'the Agent started itself for the owner\u2019s work',
  'the owner typed in the terminal',
  'the Agent started without saying why',
  'the Agent resumed a continuation from before the host opened',
  'taken over from a crashed process',
] as const)('names the owner on the row that closes a turn %s', async begins => {
  // Without a known cause it is the owner's only where nobody else ever wrote.
  const unknownContinuation = begins === 'the Agent resumed a continuation from before the host opened';
  const alone = unknownContinuation || begins === 'the Agent started without saying why' || begins === 'taken over from a crashed process';
  const base = createLifecycleParams({ policyAgentId: 'codex' });
  Object.assign(base.session, { requiresDurableTurnCompletionMarker: true, getServerIdentityId: () => 'srv_turn_requester' });
  let listener: (event: AgentSessionRuntimeEvent) => void = () => {};
  let sequence = 0;
  const emit = (event: Readonly<Record<string, unknown>>) => listener(AgentSessionRuntimeEventV1Schema.parse({
    sequence: ++sequence, sessionId: 'session-1', emittedAtMs: sequence, ...event }));
  const agent: AgentSessionRuntime = {
    runtimeCapabilities: { providerContinuations: { supported: true } },
    async send({ inputIds, delivery }) {
      emit({ kind: 'input-accepted', inputIds, delivery });
      emit({ kind: 'turn-start', turnId: delivery.turnId, startedBy: 'host' });
      return { status: 'admitted' };
    },
    watch(next) { listener = next; return { dispose() {} }; },
    dispose() {},
  };
  const native = createNativeAgentSessionOperations(agent, 'session-1', undefined, undefined, undefined, undefined, undefined, {
    context: { signal: new AbortController().signal } as AgentSessionRuntimeContext, cwd: '/tmp', connectedAccounts: [],
    capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
    cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
  });
  const turnRequester = createTurnRequester({ sessionId: 'session-1', ownAccountId: 'owner', createdHere: true, readLastTypedSender: async () => null,
    didOthersWrite: async () => false, getServerIdentityId: () => 'srv_turn_requester' });
  native.setSelfStartedTurnLimit!(turnRequester.limit, turnRequester.typedInTerminal, turnRequester.withoutCause);
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;
  const runtime = { ...base.runtime, sendTurnPrompt: native.sendTurnPrompt, subscribeRuntimeEvents: native.subscribeRuntimeEvents,
    readActiveTurnAdmissionWitness: native.readActiveTurnAdmissionWitness } as unknown as SessionLoopLifecycleParams['runtime'] & SessionLoopLifecycleParams['hookRuntime'];
  await runSessionLoopLifecycle({ ...base, opts: { ...base.opts, credentials: { ...base.opts.credentials!, token } }, runtime, hookRuntime: runtime, deps: { ...base.deps,
    runPermissionModePromptLoopFn: vi.fn(async ({ runtime: turns }) => {
      for (const [turnId, person] of [['owner-turn', owner], ['guest-turn', guest]] as const) {
        if (alone && person === guest) continue;
        const accountId = person.requester!.accountId;
        turnRequester.observe({ role: 'user', localId: turnId, content: { type: 'text', text: turnId }, meta: {}, actionRequestAttributionV1: person,
          inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: person === owner ? 'owner' : 'sharedEditor' } });
        await turns.sendTurnPrompt(turnId, { localId: turnId, turnId, actionRequestAttributionV1: person });
        if (person === owner) {
          emit({ kind: 'tool-call', turnId, toolCallId: 'background', toolName: 'Bash', input: {} });
          emit({ kind: 'provider-continuation-registered', continuationId: 'task', parentTurnId: turnId, parentToolCallId: 'background' });
        }
        emit({ kind: 'turn-complete', turnId });
      }
      if (alone) {
        if (begins === 'taken over from a crashed process') {
          vi.stubEnv('HAPPIER_SESSION_HOLDER_ADOPTED_TURN_V1', 'own-turn');
          createSessionHolderAdoptedTurnReader()();
        }
        emit({ kind: 'turn-start', turnId: 'own-turn', startedBy: 'provider',
          ...(unknownContinuation ? { causedByTurnId: 'previous-runtime-turn', continuationId: 'previous-runtime-task' } : {}) });
        await vi.waitFor(() => expect(native.readActiveTurnAdmissionWitness?.()?.actionRequestAttributionV1).toMatchObject({ requester: { accountId: 'owner' } }));
        emit({ kind: 'message-delta', turnId: 'own-turn', channel: 'assistant', text: 'It goes on.' });
      } else if (begins !== 'the owner typed in the terminal') emit({ kind: 'turn-start', turnId: 'own-turn', startedBy: 'provider', causedByTurnId: 'owner-turn', continuationId: 'task' });
      else {
        emit({ kind: 'turn-start', turnId: 'own-turn', startedBy: 'provider' });
        emit({ kind: 'turn-progress', turnId: 'own-turn', typedInTerminal: true });
      }
      emit({ kind: 'turn-failed', turnId: 'own-turn', diagnostic: { code: 'usage_limit', severity: 'error', message: 'Usage limit reached' } });
    }) } });
  const row = vi.mocked(base.session.enqueueAgentMessageCommitted).mock.calls.find(([, , options]) => options?.localId === 'own-turn:turn_failed');
  expect(row?.[2]?.meta?.actionRequestAttributionV1).toMatchObject({ requester: { accountId: 'owner' } });
  await native.resetOrDisposeRuntime('session_closed');
});
