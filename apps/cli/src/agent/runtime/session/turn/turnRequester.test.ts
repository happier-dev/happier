import { expect, it, vi } from 'vitest';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SessionInputAdmissionReceiptV1Schema, settleSessionInputRequestV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { UserMessage } from '@/api/types';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import type { StoredSender } from '@/session/services/transcript/typedSender';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt } from '@/agent/runtime/permissions/queuedPrompt';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

const askedBy = (accountId: string, requestRef: string): ActionRequestAttributionV1 => ({ requestRef,
  requester: { serverId: 'srv_turn_requester', accountId }, persona: { serverId: 'srv_turn_requester', sessionId: 'session-1' }, origin: null });

/** The real intake and queue of a Session of `owner`; only its connection to the Home is replaced. */
function openSession(readLastTypedSender: () => Promise<StoredSender | null> = async () => null, createdHere = false) {
  let receive: ((message: UserMessage) => unknown) | undefined;
  const stored = vi.fn(readLastTypedSender);
  const session = createMutableApiSessionClientFixture({ sessionId: 'session-1', metadata: createTestMetadata({}),
    overrides: { onUserMessage: handler => { receive = handler; }, readLastTypedSender: stored, createdHere, ownAccountId: 'owner', getServerIdentityId: () => 'home' } });
  const state = createPermissionModeQueueState({ session, agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default' });
  const send = (localId: string, message: Partial<UserMessage>) => receive!({ role: 'user', localId, content: { type: 'text', text: localId }, ...message } as UserMessage);
  return { stored,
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
    resolve: state.turnRequester.resolve,
    async turnOf(prompt: PermissionModeQueuedPrompt): Promise<string> {
      return (await state.turnRequester.resolve(prompt))?.requester?.accountId ?? 'the Session\u2019s own Account';
    } };
}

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
] as const)('gives the turn that %s starts no more rights than who typed last', async (_road, untyped) => {
  const session = openSession();
  session.typed('guest', 'guest-message');
  session.send('untyped', untyped() as unknown as Partial<UserMessage>);
  expect(await session.next()).toBe('guest');
  expect(await session.next()).toBe('guest');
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
  // A guest's own finished Run or Workflow step.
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

it('asks the stored messages once after a restart, and holds the input while the Home can\u2019t answer', async () => {
  let reachable = false;
  const session = openSession(async () => { if (!reachable) throw new Error('offline'); return { person: askedBy('guest', 'before-the-restart') }; });
  const wake: PermissionModeQueuedPrompt = { text: '', localId: 'owner-run', hostContextOnly: {} as never, actionRequestAttributionV1: askedBy('owner', 'owner-run') };
  await expect(session.turnOf(wake)).rejects.toMatchObject({ status: 'preparation_pending' });
  reachable = true;
  expect(await session.turnOf(wake)).toBe('guest');
  expect(await session.turnOf(wake)).toBe('guest');
  expect(session.stored).toHaveBeenCalledTimes(2);
});

it('never asks or waits in a Session this process created, until somebody else types there', async () => {
  const session = openSession(async () => { throw new Error('offline'); }, true);
  const wake: PermissionModeQueuedPrompt = { text: '', localId: 'owner-run', hostContextOnly: {} as never, actionRequestAttributionV1: askedBy('owner', 'owner-run') };
  expect(await session.turnOf(wake)).toBe('owner');
  expect(await session.turnOf({ text: '', localId: 'follow-wake', hostContextOnly: {} as never })).toBe('the Session\u2019s own Account');
  expect(session.stored).not.toHaveBeenCalled();
  session.typed('guest', 'guest-joined');
  expect(await session.turnOf(wake)).toBe('guest');
});

it.each(['guest', 'owner'])('takes the limits of the turn that a restarted Session goes on with, for %s', async (person) => {
  const session = openSession(async () => { throw new Error('offline'); });
  session.send('connected-service-continuation:4567', { meta: {}, ...(person === 'guest' ? { actionRequestAttributionV1: askedBy('guest', 'stopped') } : {}) });
  expect(await session.turnOf({ text: '', localId: 'owner-run', hostContextOnly: {} as never, actionRequestAttributionV1: askedBy('owner', 'owner-run') })).toBe(person);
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
  expect(await turn(ownerRun)).toBe(true);
  session.typed('owner', 'owner-again');
  expect(await session.next()).toBe('owner');
  expect(await turn(ownerRun)).toBe(false);
  // Their Agent's own message, such as the first of a Session it started, names them the same way.
  session.send('visitor-agent', { actionRequestAttributionV1: visitor('visitor-agent'), meta: { happierProvenanceV1: fromHost } as never });
  expect(await turn((await session.batch())!.message)).toBe(true);
  expect(await turn({ text: '', localId: 'follow-wake', hostContextOnly: {} as never })).toBe(true);
});

it('says of a turn that a person typed it only when a person typed one of its messages', async () => {
  const session = openSession();
  /** The next turn: who asked, and whether somebody typed it. */
  const next = async () => {
    const { message } = (await session.batch())!;
    return [await session.turnOf(message), message.personTyped === true] as const;
  };
  const receipt = (extra: object = {}) => ({ v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner', ...extra });
  const road = (localId: string, producer: string, extra?: object) => session.send(localId, { actionRequestAttributionV1: askedBy('owner', localId),
    meta: { happierProvenanceV1: { v: 1, kind: 'host', producer } }, inputAdmissionReceipt: receipt(extra) } as never);
  for (const producer of ['happierApp', 'voiceInput', 'cli']) {
    road(`${producer}-person`, producer, { verifiedPresentUser: true });
    expect(await next(), producer).toEqual(['owner', true]);
    // The same words about itself from a script, an Agent or an API token: Home saw nobody there.
    road(`${producer}-automatic`, producer);
    expect(await next(), producer).toEqual(['owner', false]);
    // An Embed's visitor uses the owner's Account, but Home saw no person signed in.
    session.send(`${producer}-visitor`, { actionRequestAttributionV1: { ...askedBy('owner', `${producer}-visitor`), requester: null, fromAnotherPerson: true },
      meta: { happierProvenanceV1: { v: 1, kind: 'host', producer } }, inputAdmissionReceipt: receipt({ sentByEmbedVisitor: true }) } as never);
    expect((await session.batch())!.message.personTyped, producer).toBeUndefined();
  }
  session.typed('owner', 'without-provenance');
  expect(await next()).toEqual(['owner', false]);
  for (const [localId, untyped] of [['schedule', { actionRequestAttributionV1: askedBy('owner', 'schedule'), meta: { happierProvenanceV1: fromHost } }],
    ['follow', follow()], ['connected-service-continuation:0123', { actionRequestAttributionV1: askedBy('owner', 'stopped'), meta: {} }]] as const) {
    session.send(localId, untyped as never);
    expect((await next())[1], localId).toBe(false);
  }
});

it.each([['owner', 'guest'], ['guest', 'owner']])('never joins what the %s and the %s typed into one turn', async (first, second) => {
  const session = openSession();
  session.typed(first, 'first');
  session.typed(second, 'second');
  expect(await session.next()).toBe(first);
  expect(await session.next()).toBe(second);
  expect(() => combinePermissionModeQueuedPrompts([first, second].map(person => ({ text: person, localId: person, personTyped: true as const,
    actionRequestAttributionV1: askedBy(person, person) })))).toThrow('distinct admitted request causes');
});
