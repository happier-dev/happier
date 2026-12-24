import { afterEach, expect, it, vi } from 'vitest';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol';
import type { RuntimeTurnMessageHandler } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { createSessionHolderAdoptedTurnReader } from '@/subprocess/supervision/sessionHolder';
import { createLifecycleParams } from './lifecycle.testkit';
import { runSessionLoopLifecycle, type SessionLoopLifecycleParams } from './lifecycle';

const guest: ActionRequestAttributionV1 = { requestRef: 'run-1', requester: { serverId: 'srv_turn_requester', accountId: 'guest' },
  persona: { serverId: 'srv_turn_requester', sessionId: 'session-1' }, origin: null };
const nobodyKnownIn = (turnId: string) => ({ ...guest, requestRef: turnId, requester: null });
const owner: ActionRequestAttributionV1 = { ...guest, requestRef: 'message-1', requester: { serverId: 'srv_turn_requester', accountId: 'owner' } };
type Step = Readonly<{ turnId: string; inputs?: readonly (ActionRequestAttributionV1 | null)[]; goesOnFor?: ActionRequestAttributionV1 | null }>;

afterEach(() => vi.unstubAllEnvs());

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
  } as unknown as SessionLoopLifecycleParams['runtime'];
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
