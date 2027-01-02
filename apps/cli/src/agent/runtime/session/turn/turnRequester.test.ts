import { expect, it, vi } from 'vitest';
import { readAccountChangeRefusalV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SessionInputAdmissionReceiptV1Schema, settleSessionInputRequestV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { SessionWorkStateV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { nativePendingVerifiedPresentWriter, type Metadata, type UserMessage } from '@/api/types';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt } from '@/agent/runtime/permissions/queuedPrompt';
import type { StoredSender } from '@/session/services/transcript/typedSender';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { logger } from '@/ui/logger';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';

const askedBy = (accountId: string, requestRef: string): ActionRequestAttributionV1 => ({ requestRef,
  requester: { serverId: 'srv_turn_requester', accountId }, persona: { serverId: 'srv_turn_requester', sessionId: 'session-1' }, origin: null });

/** The real intake and queue of a Session of `owner`; only its connection to the Home is replaced. */
function openSession(readLastTypedSender: () => Promise<StoredSender | null> = async () => null, createdHere = false,
  didOthersWrite: () => Promise<boolean> = async () => false, getServerIdentityId: () => string | undefined = () => 'home',
  opened: Readonly<{ goal?: string; grants?: readonly object[] }> = {}) {
  let receive: ((message: UserMessage) => unknown) | undefined;
  const stored = vi.fn(readLastTypedSender);
  const metadata = {
    ...createTestMetadata(),
    ...(opened.goal ? {
      sessionWorkStateV1: {
        v: 1, backendId: 'codex', updatedAt: 1,
        items: [{ id: 'goal', kind: 'goal', origin: 'vendor', status: 'active', title: opened.goal, updatedAt: 1 }],
      } satisfies SessionWorkStateV1,
    } : {}),
  };
  const session = createMutableApiSessionClientFixture<Metadata>({ sessionId: 'session-1', metadata,
    overrides: { ...(opened.grants ? { readSessionAccessGrants: async () => ({ visibility: 'complete', owner: { accountId: 'owner' }, grants: opened.grants }) as never } : {}), onUserMessage: handler => { receive = handler; }, readLastTypedSender: stored, didOthersWrite, createdHere, ownAccountId: 'owner', getServerIdentityId } });
  const state = createPermissionModeQueueState({ session, agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default' });
  const send = (localId: string, message: Partial<UserMessage>) => receive!({ role: 'user', localId, content: { type: 'text', text: localId }, ...message } as UserMessage);
  return { stored,
    updateAgentState: session.updateAgentState,
    chooseMode: (modeId: string | null, updatedAt: number) => session.updateMetadata(metadata =>
      applyAcpSessionModeIntentSessionMetadata(metadata, { v: 1, modeId, updatedAt })),
    typed: (accountId: string, localId: string) => send(localId, { actionRequestAttributionV1: askedBy(accountId, localId), meta: {},
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: accountId === 'owner' ? 'owner' : 'sharedEditor' } }),
    send,
    batch: () => state.messageQueue.waitForMessagesAndGetAsString(),
    /** Whom the next waiting input's turn is for. */
    async next(): Promise<string> {
      const batch = await state.messageQueue.waitForMessagesAndGetAsString();
      return this.turnOf(batch!.message);
    },
    goesOnFor: state.turnRequester.limit,
    typedInTerminal: state.turnRequester.typedInTerminal,
    withoutCause: state.turnRequester.withoutCause,
    goalSet: state.turnRequester.goalSet,
    onlyOwnerWorked: async () => (await state.turnRequester.onlyOwnerWorked())?.aborted === false,
    readOwnerSignal: state.turnRequester.onlyOwnerWorked,
    resolve: state.turnRequester.resolve,
    async turnOf(prompt: PermissionModeQueuedPrompt): Promise<string> {
      return (await state.turnRequester.resolve(prompt))?.requester?.accountId ?? 'the Session\u2019s own Account';
    } };
}

it.each([
  { history: 'only the owner wrote', others: async () => false, onlyOwner: true },
  { history: 'another person wrote', others: async () => true, onlyOwner: false },
  { history: 'Home does not answer', others: async () => { throw new Error('offline'); }, onlyOwner: false },
])('says after reopening whether only the owner worked: $history', async ({ others, onlyOwner }) => {
  expect(await openSession(undefined, false, others).onlyOwnerWorked()).toBe(onlyOwner);
});

it.each([
  { who: 'only the owner may set one', grants: [], onlyOwner: true },
  { who: 'another person may set one without a message', onlyOwner: false,
    grants: [{ grant: { accessLevel: 'edit', canApprovePermissions: false, subject: { kind: 'account', accountId: 'guest' } } }] },
])('says after reopening with a Goal whether only the owner worked: $who', async ({ grants, onlyOwner }) => {
  const session = openSession(undefined, false, undefined, undefined, { goal: 'Finish the report', grants });
  expect(await session.onlyOwnerWorked()).toBe(onlyOwner);
  // A program's question reads the settled answer while it arrives; it cannot wait for a second one.
  const settled = session.readOwnerSignal();
  expect(settled instanceof AbortSignal && !settled.aborted).toBe(onlyOwner);
  session.goalSet('guest');
  expect(session.readOwnerSignal()).toBe(null);
});

it('keeps the owner’s own typing, rights and Goal apart from work somebody or something else sent', async () => {
  const own = (localId: string, message: Partial<UserMessage> = {}) => ({ localId, message: { meta: {}, actionRequestAttributionV1: askedBy('owner', localId),
    [nativePendingVerifiedPresentWriter]: 'owner', ...message } as Partial<UserMessage> });
  const starts = (use: (session: ReturnType<typeof openSession>) => void) => {
    const session = openSession(undefined, true);
    const signal = session.readOwnerSignal() as AbortSignal;
    use(session);
    return !signal.aborted;
  };
  const send = ({ localId, message }: ReturnType<typeof own>) => (session: ReturnType<typeof openSession>) => { session.send(localId, message); };
  expect(starts(send(own('typed')))).toBe(true);
  expect(starts(send(own('lower-rights', { meta: { permissionMode: 'read-only' } })))).toBe(true);
  expect(starts(session => { session.typedInTerminal('typed-turn'); })).toBe(true);
  expect(starts(session => { session.goalSet('owner'); })).toBe(true);
  expect(starts(session => { session.goalSet('guest'); })).toBe(false);
  expect(starts(session => { session.typed('guest', 'guest-typed'); })).toBe(false);
  expect(starts(session => { session.typed('owner', 'without-presence'); })).toBe(false);
  expect(starts(send(own('from-a-host', { meta: { happierProvenanceV1: fromHost } as never })))).toBe(false);
  const session = openSession(undefined, true);
  await session.turnOf({ text: '', localId: 'step', hostContextOnly: {} as never });
  expect(await session.onlyOwnerWorked()).toBe(false);
});

it('holds a Goal continuation through a typed answer and lets separately admitted work continue', async () => {
  const session = openSession();
  session.typedInTerminal('typed-turn');
  expect(session.goesOnFor(undefined, 'owner')).toEqual({ person: undefined });
  await session.chooseMode('plan', 1);
  session.typed('owner', 'ordinary-answer');
  expect.soft(session.goesOnFor(undefined, 'owner')).toBeNull();
  expect(session.goesOnFor(askedBy('guest', 'already-admitted'))).toEqual({ person: askedBy('guest', 'already-admitted') });
  await session.chooseMode(null, 2);
  expect(session.goesOnFor(undefined, 'owner')).toEqual({ person: undefined });
});

it('waits for the plan card before continuing a Goal even after the owner types', async () => {
  const session = openSession();
  session.typedInTerminal('typed-turn');
  expect(session.goesOnFor(undefined, 'owner')).toEqual({ person: undefined });

  await session.updateAgentState(current => ({
    ...current,
    waitingSessionPlanOfferV1: {
      offer: { offerId: 'offer-1', mode: 'wait', plan: { summary: 'Plan', sections: [] }, held: false, status: 'waiting' },
      responseTarget: { sourceTurnId: 'offer-turn' },
      createdAt: 1,
    },
  }));
  session.typed('owner', 'yes, go');
  expect.soft(session.goesOnFor(undefined, 'owner')).toBeNull();
  const admitted = askedBy('guest', 'already-admitted');
  expect(session.goesOnFor(admitted)).toEqual({ person: admitted });

  await session.updateAgentState(current => ({ ...current, waitingSessionPlanOfferV1: undefined }));
  expect(session.goesOnFor(undefined, 'owner')).toEqual({ person: undefined });
});

it('uses the owner’s terminal input, then the other person whose Agent sent the next Session input', () => {
  const session = openSession();
  session.typedInTerminal('typed-turn');
  expect(session.goesOnFor(undefined, 'owner')).toEqual({ person: undefined });
  session.send('relayed', { actionRequestAttributionV1: askedBy('guest', 'relayed'),
    meta: { happierProvenanceV1: fromHost } as never });
  expect(session.goesOnFor(undefined, 'owner')).toBeNull();
  expect(session.goesOnFor(undefined, 'guest')).toMatchObject({ person: { requester: { accountId: 'guest' } } });
});

it('does not use stored history as the admitted input for a goal after reopening', async () => {
  const session = openSession(async () => ({ person: askedBy('guest', 'before-restart') }));
  await session.turnOf({ text: '', localId: 'wake', hostContextOnly: {} as never });
  expect(session.goesOnFor(undefined, 'guest')).toBeNull();
  session.typed('guest', 'after-restart');
  expect(session.goesOnFor(undefined, 'guest')).toMatchObject({ person: { requester: { accountId: 'guest' } } });
});

it.each([
  { createdHere: true, othersWrote: false, home: 'home', localId: 'wake' },
  { createdHere: false, othersWrote: false, home: 'home', localId: 'wake' },
  { createdHere: false, othersWrote: false, home: undefined, localId: 'wake' },
  { createdHere: false, othersWrote: false, home: 'home', localId: null },
  { createdHere: false, othersWrote: true, home: 'home', localId: 'wake' },
])('scopes an unnamed wake to the Session’s history ($createdHere, $othersWrote, $home, $localId)', async row => {
  const session = openSession(async () => { throw new Error('Last sender is irrelevant'); },
    row.createdHere, async () => row.othersWrote, () => row.home);
  const wake = await session.resolve({
    text: '', localId: row.localId, nobodyTyped: true,
    inputProvenance: { v: 2, kind: 'workflow_invocation', runId: 'workflow', invocationRecordId: 'step' },
  });
  const refusal = readAccountChangeRefusalV1({ actionRequestAttributionV1: wake, runtimeAccountId: 'owner' });
  if (row.othersWrote) expect(refusal?.errorCode).toBe('permission_denied');
  else {
    expect(refusal).toBeNull();
    if (row.home && row.localId) expect(wake?.requester).toEqual({ serverId: row.home, accountId: 'owner' });
  }
});

const fromHost = { v: 1, kind: 'host', producer: 'sessionAction' };
const follow = () => {
  const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
    original: { sourceSessionId: 'source', sourceMessage: { localId: 'source-message', seq: 4 } }, event: { kind: 'update_posted' } });
  const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedMachine', followDeliveryV1,
    admittedTarget: { homeId: 'home', accountId: 'owner', sessionId: 'session-1', machineId: 'machine', installationId: 'installation' } });
  return { inputAdmissionReceipt, meta: withSessionInputAuthorityV1({}, settleSessionInputRequestV1({ inputAdmissionReceipt, currentSessionPermissionCeiling: 'default',
    request: { v: 1, producer: 'sessionAction', permission: {}, followDeliveryV1 } })) };
};

it.each([
  ['the owner\u2019s schedule', () => ({ actionRequestAttributionV1: askedBy('owner', 'schedule'), meta: { happierProvenanceV1: fromHost } })],
  ['an Automation, which names nobody', () => ({ meta: { happierProvenanceV1: { v: 1, kind: 'automation', automationId: 'automation-1', runId: 'run-1' } } })],
  ['another Session\u2019s Agent', () => ({ meta: { happierProvenanceV1: { v: 1, kind: 'happierSession', sourceSessionId: 'c223456789012345678901234', via: 'action' } } })],
  ['a followed Session', follow],
] as const)('gives the turn that %s starts to the person it names, and otherwise to whoever typed last', async (road, untyped) => {
  const session = openSession();
  session.typed('guest', 'guest-message');
  session.send('untyped', untyped() as unknown as Partial<UserMessage>);
  expect(await session.next()).toBe('guest');
  expect(await session.next()).toBe(road === 'the owner\u2019s schedule' ? 'owner' : 'guest');
  session.typed('owner', 'owner-message');
  session.send('untyped-again', untyped() as unknown as Partial<UserMessage>);
  expect(await session.next()).toMatch(/owner|own Account/u);
  expect(await session.next()).toMatch(/owner|own Account/u);
});

it('keeps the sender of a typed message that waited, and never widens another person\u2019s work', async () => {
  const session = openSession();
  session.typed('owner', 'owner-message');
  session.typed('guest', 'guest-message');
  expect(await session.next()).toBe('owner');
  expect(await session.next()).toBe('guest');
  session.typed('owner', 'owner-again');
  // A finished Run or Workflow step stays with the person who started it.
  expect(await session.turnOf({ text: '', localId: 'guest-run', hostContextOnly: {} as never, actionRequestAttributionV1: askedBy('guest', 'guest-run') })).toBe('guest');
  expect(await session.turnOf({ text: '', localId: 'follow-wake', hostContextOnly: {} as never })).toBe('the Session\u2019s own Account');
  expect(session.stored).not.toHaveBeenCalled();
});

it.each([true, false])('keeps the guest\u2019s limits in a Session their Agent started, until the owner types there (this process created it: %s)', async createdHere => {
  const stored: { current: StoredSender | null } = { current: { relayed: askedBy('guest', 'first-input') } };
  const session = openSession(async () => stored.current, createdHere);
  const relayed = (accountId: string, localId: string) => session.send(localId, { actionRequestAttributionV1: askedBy(accountId, localId), meta: { happierProvenanceV1: fromHost } as never });
  /** Something the Session follows ended. It names nobody. */
  const wake: PermissionModeQueuedPrompt = { text: '', localId: 'follow-wake', hostContextOnly: {} as never };
  if (createdHere) {
    relayed('guest', 'first-input');
    expect(await session.next()).toBe('guest');
  }
  expect(await session.turnOf(wake)).toBe('guest');
  // The owner's own request through another Session keeps its rights. The guest's work there still goes on for the guest.
  relayed('owner', 'owner-asked');
  expect(await session.next()).toMatch(/owner|own Account/u);
  expect(await session.turnOf(wake)).toBe('guest');
  // The owner typed here, and later the guest's Agent sent something again.
  session.typed('owner', 'owner-message');
  expect(await session.next()).toBe('owner');
  expect(await session.turnOf(wake)).toMatch(/own Account/u);
  relayed('guest', 'guest-again');
  expect(await session.next()).toBe('guest');
  expect(await session.turnOf(wake)).toBe('guest');
  // Work the owner's own turn started goes on for the owner; its witness names nobody either.
  expect(session.goesOnFor(undefined)).toEqual({ person: undefined });
  session.typed('owner', 'owner-again');
  expect(await session.next()).toBe('owner');
  expect(await session.turnOf(wake)).toMatch(/own Account/u);
});

it('counts text typed in the terminal as typed by the Session\u2019s own Account', async () => {
  const session = openSession();
  session.typed('guest', 'guest-message');
  expect(await session.next()).toBe('guest');
  const wake: PermissionModeQueuedPrompt = { text: '', localId: 'follow-wake', hostContextOnly: {} as never };
  expect(await session.turnOf(wake)).toBe('guest');
  expect(session.typedInTerminal('typed-turn')).toEqual({ person: { requestRef: 'typed-turn', requester: { serverId: 'home', accountId: 'owner' },
    persona: { serverId: 'home', sessionId: 'session-1' }, origin: null } });
  expect(await session.turnOf(wake)).toMatch(/own Account/u);
});

it('gives a turn without a known cause to the Session\u2019s own Account only where nobody else ever wrote', async () => {
  let stored: () => Promise<boolean> = async () => {
    throw Object.assign(new Error('private response detail'), { code: 'ECONNREFUSED' });
  };
  using warn = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
  const read = vi.fn(() => stored());
  const session = openSession(undefined, false, read);
  expect(await session.withoutCause('unanswered')).toBeNull();
  expect(warn.mock.calls).toContainEqual(['[turnRequester] Session history read failed', {
    sessionId: 'session-1',
    read: 'didOthersWrite',
    errorCode: 'network',
    statusCode: undefined,
  }]);
  stored = async () => false;
  expect(await session.withoutCause('own')).toMatchObject({ person: { requestRef: 'own', requester: { accountId: 'owner' } } });
  expect(await session.withoutCause('own-again')).not.toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
  session.typed('owner', 'owner-message');
  expect(await session.withoutCause('own-after-a-message')).not.toBeNull();
  session.typed('guest', 'guest-message');
  session.typed('owner', 'owner-after-the-guest');
  expect(await session.withoutCause('anybodys')).toBeNull();
  expect(await openSession(undefined, false, async () => true).withoutCause('anybodys')).toBeNull();
});

it.each(['guest', 'visitor', 'Channel\u2019s sender'])('leaves a turn without a known cause to nobody once a %s wrote in a Session this process created', async who => {
  const read = vi.fn(async () => false);
  const session = openSession(undefined, true, read);
  expect(await session.withoutCause('before')).not.toBeNull();
  if (who === 'guest') session.typed('guest', 'their-message');
  // A Channel names no person, only the limit its owner chose for whoever writes there.
  else if (who !== 'visitor') session.send('their-message', { inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    meta: withSessionInputAuthorityV1({}, settleSessionInputRequestV1({ currentSessionPermissionCeiling: 'default',
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' }, request: { v: 1, producer: 'pluginSession',
        caller: { kind: 'plugin', pluginId: 'example.channels', contributionLocalId: 'inbound' },
        sourceAuthority: { mediatorPluginId: 'example.channels', sourceRef: 'channel', sourceRevisionOrEpoch: '1', remoteApprovalMaxScope: 'off' },
        permission: { requestedPermissionCeiling: 'read-only' } } })) as never });
  // Home's receipt names the Account an Embed's visitor sends through.
  else session.send('their-message', { actionRequestAttributionV1: { ...askedBy('owner', 'their-message'), requester: null, fromAnotherPerson: true }, meta: {},
    inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner', sentByEmbedVisitor: true } });
  expect(await session.withoutCause('at-once')).toBeNull();
  session.typed('owner', 'owner-afterwards');
  expect(await session.withoutCause('later')).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it('leaves a turn without a known cause to nobody after another person sends a file review note', async () => {
  const session = openSession(undefined, true);
  expect(await session.withoutCause('before')).not.toBeNull();
  session.send('review-note', {
    actionRequestAttributionV1: askedBy('guest', 'review-note'),
    inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', nextTurnNote: 'file_review_note.v1' },
    meta: { happier: { kind: 'file_review_note.v1', payload: { action: 'discard', paths: ['src/app.ts'] } } },
  });
  expect(await session.withoutCause('after')).toBeNull();
});

it('leaves a turn without a known cause to nobody once a goal was set, which anybody with access may do without a message', async () => {
  const session = openSession(undefined, true);
  expect(await session.withoutCause('before')).not.toBeNull();
  session.goalSet();
  expect(await session.withoutCause('after')).toBeNull();
});

it('asks the stored messages once after a restart, and holds the input while the Home can\u2019t answer', async () => {
  let reachable = false;
  const session = openSession(async () => { if (!reachable) throw new Error('offline'); return { person: askedBy('guest', 'before-the-restart') }; });
  const ownerRun: PermissionModeQueuedPrompt = { text: '', localId: 'owner-run', hostContextOnly: {} as never, actionRequestAttributionV1: askedBy('owner', 'owner-run') };
  const wake: PermissionModeQueuedPrompt = { text: '', localId: 'follow-wake', hostContextOnly: {} as never };
  expect(await session.turnOf(ownerRun)).toBe('owner');
  expect(session.stored).not.toHaveBeenCalled();
  await expect(session.turnOf(wake)).rejects.toMatchObject({ status: 'preparation_pending' });
  reachable = true;
  expect(await session.turnOf(wake)).toBe('guest');
  expect(await session.turnOf(wake)).toBe('guest');
  expect(session.stored).toHaveBeenCalledTimes(2);
});

it('never asks or waits in a Session this process created, until somebody else types there', async () => {
  const session = openSession(async () => { throw new Error('offline'); }, true);
  const wake: PermissionModeQueuedPrompt = { text: '', localId: 'follow-wake', hostContextOnly: {} as never };
  expect(await session.turnOf(wake)).toBe('the Session\u2019s own Account');
  expect(session.stored).not.toHaveBeenCalled();
  session.typed('guest', 'guest-joined');
  expect(await session.turnOf(wake)).toBe('guest');
});

it('gives what names nobody to the guest a restarted Session goes on for', async () => {
  const session = openSession(async () => { throw new Error('offline'); });
  session.send('connected-service-continuation:4567', { meta: {}, actionRequestAttributionV1: askedBy('guest', 'stopped') });
  expect(await session.turnOf({ text: '', localId: 'follow-wake', hostContextOnly: {} as never })).toBe('guest');
  expect(session.stored).not.toHaveBeenCalled();
});

it('keeps the guest\u2019s limits when a restarted Session goes on with the owner\u2019s work first', async () => {
  const session = openSession(async () => ({ relayed: askedBy('guest', 'first-input') }));
  session.send('connected-service-continuation:89ab', { meta: {} });
  expect(await session.next()).toBe('the Session\u2019s own Account');
  expect(await session.turnOf({ text: '', localId: 'follow-wake', hostContextOnly: {} as never })).toBe('guest');
});

it('leaves the continuation of a stopped turn with the person it goes on for', async () => {
  const session = openSession();
  session.typed('guest', 'guest-message');
  session.send('connected-service-continuation:0123', { meta: {} });
  session.send('schedule', { meta: { happierProvenanceV1: fromHost } as never });
  expect(await session.next()).toBe('guest');
  expect(await session.next()).toBe('the Session\u2019s own Account');
  // The owner typed nothing: what comes after still has the guest's limits.
  expect(await session.next()).toBe('guest');
});

it('gives another person without an Account a guest\u2019s place, whatever their message says about itself', async () => {
  const session = openSession();
  // Home's receipt names the Account an Embed's visitor sends through, so only its own fact tells them apart.
  const visitor = (localId: string): ActionRequestAttributionV1 => ({ ...askedBy('owner', localId), requester: null, fromAnotherPerson: true });
  const visits = (localId: string, message: Partial<UserMessage> = {}) => session.send(localId, { actionRequestAttributionV1: visitor(localId), meta: {},
    inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner', sentByEmbedVisitor: true }, ...message });
  const turn = async (prompt: PermissionModeQueuedPrompt) => (await session.resolve(prompt))?.fromAnotherPerson === true;
  const ownerRun: PermissionModeQueuedPrompt = { text: '', localId: 'owner-run', hostContextOnly: {} as never, actionRequestAttributionV1: askedBy('owner', 'owner-run') };
  session.typed('owner', 'owner-message');
  await session.next();
  visits('visitor-message', { meta: { happierProvenanceV1: fromHost } as never });
  expect(await turn((await session.batch())!.message)).toBe(true);
  const wake: PermissionModeQueuedPrompt = { text: '', localId: 'follow-wake', hostContextOnly: {} as never };
  expect(await turn(wake)).toBe(true);
  expect(await turn(ownerRun)).toBe(false);
  // What the visitor started stays theirs after the owner typed.
  const visitorRun: PermissionModeQueuedPrompt = { ...wake, localId: 'visitor-run', actionRequestAttributionV1: visitor('visitor-run') };
  session.typed('owner', 'owner-again');
  expect(await session.next()).toBe('owner');
  expect(await turn(wake)).toBe(false);
  expect(await turn(visitorRun)).toBe(true);
  // Their Agent's own message, such as the first of a Session it started, names them the same way.
  session.send('visitor-agent', { actionRequestAttributionV1: visitor('visitor-agent'), meta: { happierProvenanceV1: fromHost } as never });
  expect(await turn((await session.batch())!.message)).toBe(true);
  expect(await turn(wake)).toBe(true);
});

it.each([['owner', 'guest'], ['guest', 'owner']])('never joins what the %s and the %s typed into one turn', async (first, second) => {
  const session = openSession();
  session.typed(first, 'first');
  session.typed(second, 'second');
  expect(await session.next()).toBe(first);
  expect(await session.next()).toBe(second);
  expect(() => combinePermissionModeQueuedPrompts([first, second].map(person => ({ text: person, localId: person,
    actionRequestAttributionV1: askedBy(person, person) })))).toThrow('distinct admitted request causes');
});
