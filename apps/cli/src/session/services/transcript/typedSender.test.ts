import { afterEach, expect, it, vi } from 'vitest';
import { buildTrustedHostSessionInputAdmissionV1, settleSessionInputRequestV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { createTurnInputFixture } from '@/testkit/backends/latestTurnInputs';

import { readLastStoredTypedSender, readWhetherOthersWrote, readWhetherPersonStoppedSinceInput } from './typedSender';

// The Home's answer is the boundary; paging, opening and naming the sender stay real.
const http = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const axios = await importOriginal<typeof import('axios')>();
  return { ...axios, default: Object.assign(axios.default, http) };
});
afterEach(() => http.get.mockReset());

const sessionId = 'c123456789012345678901234';
const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;
const from = (accountId: 'owner' | 'guest') => ({ v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId,
  sessionRelationship: accountId === 'owner' ? 'owner' : 'sharedEditor' } as const);
const asked = (seq: number, meta: Record<string, unknown> | null, stored: Partial<SessionMessageV1> = {}) => createTurnInputFixture({ seq,
  content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work on it.' }, ...(meta ? { meta } : {}) } }, ...stored });
const provenance = (value: Record<string, unknown>) => ({ happierProvenanceV1: { v: 1, ...value } });

function storeMessages(rowsNewestFirst: readonly ReturnType<typeof asked>[], pageSize = 50) {
  http.get.mockImplementation(async (url: string) => {
    const query = new URL(url).searchParams;
    const before = Number(query.get('beforeSeq') ?? Infinity);
    const roles = (query.get('roles') ?? query.get('role'))?.split(',');
    const older = rowsNewestFirst.filter(row => row.seq < before && (!roles || roles.includes(row.messageRole ?? 'user')));
    const messages = older.slice(0, pageSize);
    const hasMore = older.length > messages.length;
    return { status: 200, data: { messages, hasMore, nextBeforeSeq: hasMore ? messages.at(-1)!.seq : null, nextAfterSeq: null } };
  });
  return { mode: 'plain', ctx: null, token, sessionId, ownAccountId: 'owner', readServerIdentityId: () => 'srv_typed_sender' } as const;
}
it('restores a person’s Stop across unattended input until the next person’s message', async () => {
  const person = (seq: number) => asked(seq, provenance({ kind: 'happierApp', actor: { kind: 'owner' } }), { inputAdmissionReceipt: from('owner') });
  const automation = asked(3, provenance({ kind: 'automation', automationId: 'auto-1', runId: 'run-1' }));
  const stop = (cause: 'user' | 'providerCancelled') => asked(2, null, {
    messageRole: 'event',
    content: { t: 'plain', v: {
      role: 'agent', content: { type: 'acp', data: { type: 'turn_cancelled', cause } },
      meta: { runtimeEventKind: 'turn-cancelled', source: 'runtime' },
    } },
  });
  expect(await readWhetherPersonStoppedSinceInput(storeMessages([automation, stop('user'), person(1)], 1))).toBe(true);
  expect(await readWhetherPersonStoppedSinceInput(storeMessages([person(4), automation, stop('user')], 1))).toBe(false);
  expect(await readWhetherPersonStoppedSinceInput(storeMessages([automation, stop('providerCancelled'), person(1)], 1))).toBe(false);
});

const readStored = async (...stored: Parameters<typeof storeMessages>) => await readLastStoredTypedSender(storeMessages(...stored));

async function readWho(...stored: Parameters<typeof readStored>): Promise<string | null> {
  const sender = await readStored(...stored);
  return sender && (sender.person?.requester?.accountId ?? 'the Session\u2019s own Account');
}

it('finds who typed last behind everything nobody typed', async () => {
  const guest = asked(2, provenance({ kind: 'happierApp', actor: { kind: 'sharedCollaborator' } }), { inputAdmissionReceipt: from('guest') });
  const owner = asked(1, provenance({ kind: 'happierApp', actor: { kind: 'owner' } }), { inputAdmissionReceipt: from('owner') });
  const untyped = [
    asked(9, provenance({ kind: 'automation', automationId: 'automation-1', runId: 'run-1' })),
    asked(8, provenance({ kind: 'happierSession', sourceSessionId: 'c223456789012345678901234', via: 'action' })),
    // A schedule, a followed Session, the answer to a question.
    asked(7, provenance({ kind: 'host', producer: 'sessionAction' })),
    // "Continue where you left off" after the owner's turn stopped at a limit.
    asked(10, null, { localId: 'connected-service-continuation:0123', inputAdmissionReceipt: from('owner') }),
    // Written by a newer version, so what it is isn't known here.
    asked(6, provenance({ kind: 'later', detail: 1 }), { inputAdmissionReceipt: from('owner') }),
  ];
  expect(await readWho([...untyped, guest, owner])).toBe('guest');
  expect(await readWho([...untyped, guest, owner], 2)).toBe('guest');
  expect(await readWho([...untyped, { ...owner, seq: 3 }, guest])).toBe('the Session\u2019s own Account');
  expect(await readWho(untyped)).toBeNull();
});

it('says for whom another Session\u2019s Agent sent the last message, when nobody typed after it', async () => {
  const cause = (accountId: string) => ({ requestRef: 'asked', requester: { serverId: 'srv_typed_sender', accountId }, persona: { serverId: 'srv_typed_sender', sessionId }, origin: null });
  /** The message a new Session starts with, as its Session host settles it. */
  const relayed = (seq: number, accountId: string) => {
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
    const { provenance, request } = buildTrustedHostSessionInputAdmissionV1('mcp', cause(accountId));
    return asked(seq, withSessionInputAuthorityV1({ happierProvenanceV1: provenance }, settleSessionInputRequestV1({ request, inputAdmissionReceipt, currentSessionPermissionCeiling: 'default' })), { inputAdmissionReceipt });
  };
  const owner = (seq: number) => asked(seq, provenance({ kind: 'happierApp', actor: { kind: 'owner' } }), { inputAdmissionReceipt: from('owner') });
  const schedule = asked(9, provenance({ kind: 'host', producer: 'sessionAction' }));
  expect(await readStored([schedule, relayed(1, 'guest')])).toEqual({ relayed: cause('guest') });
  expect(await readStored([schedule, relayed(4, 'guest'), owner(3)], 1)).toEqual({ person: null, relayed: cause('guest') });
  expect(await readStored([owner(5), relayed(4, 'guest')])).toEqual({ person: null });
  expect(await readStored([relayed(5, 'owner'), relayed(4, 'guest')])).toEqual({ relayed: cause('guest') });
  expect(await readStored([relayed(5, 'owner')])).toBeNull();
  expect(await readWhetherOthersWrote(storeMessages([owner(5), relayed(4, 'guest')]))).toBe(true);
});

it('takes the sender from Home\u2019s receipt, never from what the message says about itself', async () => {
  const owner = asked(1, null, { inputAdmissionReceipt: from('owner') });
  // An App from before provenance existed: the owner's own message.
  expect(await readWho([owner])).toBe('the Session\u2019s own Account');
  expect(await readWho([asked(2, provenance({ kind: 'automation', automationId: 'automation-1', runId: 'run-1' }), { inputAdmissionReceipt: from('guest') }), owner])).toBe('guest');
});


it.each([
  ['a guest', asked(1, null, { inputAdmissionReceipt: from('guest') })],
  ['a guest whose App named no role', asked(1, null, { messageRole: null, inputAdmissionReceipt: from('guest') })],
  ['a follow that somebody else set', asked(1, provenance({ kind: 'host', producer: 'sessionAction' }),
    { inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', followSetByAnotherPerson: true } })],
  ['a Channel\u2019s sender', asked(1, withSessionInputAuthorityV1({}, settleSessionInputRequestV1({ currentSessionPermissionCeiling: 'default',
    inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' }, request: { v: 1, producer: 'pluginSession',
      caller: { kind: 'plugin', pluginId: 'example.channels', contributionLocalId: 'inbound' },
      sourceAuthority: { mediatorPluginId: 'example.channels', sourceRef: 'channel', sourceRevisionOrEpoch: '1', remoteApprovalMaxScope: 'off' },
      permission: { requestedPermissionCeiling: 'read-only' } } })), { inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } })],
])('knows from the stored messages that %s wrote, however long ago', async (_who, theirs) => {
  const owners = [3, 2].map(seq => asked(seq, null, { inputAdmissionReceipt: from('owner') }));
  expect(await readWhetherOthersWrote(storeMessages([...owners, theirs], 1))).toBe(true);
  expect(await readWhetherOthersWrote(storeMessages(owners, 1))).toBe(false);
  const unavailableHome = { ...storeMessages([...owners, theirs], 1),
    readServerIdentityId: () => { throw new Error('Home cannot qualify the requester'); } };
  expect(await readWhetherOthersWrote(unavailableHome)).toBe(true);
});

it('keeps an update for whoever set the follow, and never as something they typed', async () => {
  const followed = asked(2, provenance({ kind: 'host', producer: 'sessionAction' }), { inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', followSetByAnotherPerson: true } });
  const sender = await readStored([followed, asked(1, null, { inputAdmissionReceipt: from('owner') })]);
  expect(sender).toMatchObject({ person: null, relayed: { requester: null, fromAnotherPerson: true } });
});
