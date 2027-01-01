import { z } from 'zod/mini';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { describe, expect, it } from 'vitest';

import {
  SESSION_DRAFT_ROUTE_LIST,
  SESSION_DRAFT_ROUTE_MUTATE,
  SESSION_DRAFT_ROUTE_READ,
  SESSION_DRAFT_SOCKET_EVENT,
  DraftFieldV1Schema,
  SessionDraftAddressV1Schema,
  SessionDraftChangeHintV1Schema,
  SessionDraftListRequestV1Schema,
  SessionDraftListResponseV1Schema,
  SessionDraftMutateRequestV1Schema,
  SessionDraftMutateResponseV1Schema,
  SessionDraftReadRequestV1Schema,
  SessionDraftReadResponseV1Schema,
  SessionDraftPrivatePayloadV1Schema,
  SessionDraftDocumentV1Schema,
  SessionDraftRecordV1Schema,
  SessionDraftStoredContentEnvelopeV1StoredSchema,
} from './sessionDrafts.js';
import { SyncedSessionAuthoringFieldIdV1Schema } from '../sessions/authoring/index.js';
import { OpenProjectDraftSelectionV1Schema, ProjectOpenDraftDocumentV2StoredSchema } from '../projects/openProjectDraftV1.js';
import {
  SESSION_DRAFT_V2_ROUTE_LIST,
  SESSION_DRAFT_V2_ROUTE_MUTATE,
  SESSION_DRAFT_V2_ROUTE_READ,
  SESSION_DRAFT_V2_SOCKET_EVENT,
  CanonicalSessionDraftAddressV2Schema,
  DiscussionDraftDocumentV2Schema,
  SessionDraftAddressV2Schema,
  SessionDraftChangeHintV2Schema,
  SessionDraftListRequestV2Schema,
  SessionDraftListResponseV2StoredContentSchema,
  SessionDraftMutateRequestV2Schema,
  SessionDraftPrivatePayloadV2Schema,
  SessionDraftStoredContentEnvelopeV2Schema,
  SessionDraftReadRequestV2Schema,
  SessionDraftRecordV2Schema,
  SessionDraftStoredContentEnvelopeV2StoredSchema,
  canonicalSessionDraftAddressV2,
  isSessionDraftAddressV1,
  isAccountOwnedDraftAddressV2,
  parseCanonicalSessionDraftAddressV2,
} from './sessionDraftsV2.js';

const mutationId = '00000000-0000-4000-8000-000000000001';
const titleMutationId = '00000000-0000-4000-8000-000000000002';

const field = <T>(value: T) => ({ mutationId, value });

function runDocument(runId: string) {
  return {
    v: 1 as const,
    composer: { text: field('hello'), mentions: field([]), attachments: field([]) },
    target: {
      kind: 'session' as const,
      routing: {
        recipient: field({ mode: 'manual', recipient: { kind: 'execution_run', runId } }),
        agentContinuation: field(null),
        executionRunDelivery: field(null),
      },
    },
    extensions: {},
  };
}

function discussionDocument(kind: 'discussion' | 'newDiscussion') {
  return {
    v: 2 as const,
    target: { kind },
    composer: { text: field('hi'), mentions: field([]), attachments: field([]) },
  };
}

describe('session draft V2 addresses', () => {
  it('isolates keyed new Discussion drafts without aliasing the retained singleton', () => {
    const draftId = '00000000-0000-4000-8000-00000000000a';
    const address = { kind: 'newDiscussion' as const, draftId };
    const parsed = SessionDraftAddressV2Schema.safeParse(address);
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error('Expected a keyed new Discussion address');
    expect(parsed.data).toEqual(address);
    const canonical = `new-discussion/${draftId}`;
    expect(canonicalSessionDraftAddressV2(parsed.data)).toBe(canonical);
    expect(parseCanonicalSessionDraftAddressV2(canonical)).toEqual(address);
    expect(isAccountOwnedDraftAddressV2(parsed.data)).toBe(true);
    expect(SessionDraftPrivatePayloadV2Schema.parse({ v: 2, address, document: discussionDocument('newDiscussion') }).address)
      .toEqual(address);
    expect(SessionDraftAddressV1Schema.safeParse(address).success).toBe(false);
    expect(SessionDraftAddressV2Schema.safeParse({ ...address, draftId: 'not-a-uuid' }).success).toBe(false);
    for (const invalid of ['new-discussion/', 'new-discussion/not-a-uuid', `${canonical}/extra`,
      `new-discussion/%30${draftId.slice(1)}`]) {
      expect(parseCanonicalSessionDraftAddressV2(invalid)).toBeNull();
    }
    expect(canonicalSessionDraftAddressV2({ kind: 'newDiscussion' })).toBe('new-discussion');
    expect(parseCanonicalSessionDraftAddressV2('new-discussion')).toEqual({ kind: 'newDiscussion' });
  });

  it('addresses Discussion drafts under the captured Account without a Session', () => {
    const existing = SessionDraftAddressV2Schema.safeParse({ kind: 'discussion', discussionId: 'discussion-a' });
    const creating = SessionDraftAddressV2Schema.safeParse({ kind: 'newDiscussion' });
    expect(existing.success).toBe(true);
    expect(creating.success).toBe(true);
    if (!existing.success || !creating.success) return;
    expect(canonicalSessionDraftAddressV2(existing.data)).toBe('discussion/discussion-a');
    expect(canonicalSessionDraftAddressV2(creating.data)).toBe('new-discussion');
    expect(parseCanonicalSessionDraftAddressV2('discussion/discussion-a')).toEqual(existing.data);
    expect(parseCanonicalSessionDraftAddressV2('new-discussion')).toEqual(creating.data);
    // Answers to two comments in one Discussion are two drafts.
    const answer = { kind: 'discussion' as const, discussionId: 'discussion-a', messageId: 'comment/1' };
    expect(canonicalSessionDraftAddressV2(answer)).toBe('discussion/discussion-a/message/comment%2F1');
    expect(parseCanonicalSessionDraftAddressV2('discussion/discussion-a/message/comment%2F1')).toEqual(answer);
    expect(parseCanonicalSessionDraftAddressV2('discussion/discussion-a/reply/comment')).toBeNull();
    expect(isAccountOwnedDraftAddressV2(existing.data)).toBe(true);
    expect(isAccountOwnedDraftAddressV2(creating.data)).toBe(true);
    expect(SessionDraftPrivatePayloadV1Schema.safeParse({ v: 2, address: existing.data, document: discussionDocument('discussion') }).success).toBe(false);
  });

  it('projects retired fields inside retained known authoring values before catalog validation', () => {
    const canonicalTarget = { kind: 'machine', target: { serverId: 'home-a', machineId: 'machine-a' } };
    const payload = { v: 2, address: { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' },
      document: { v: 2, composer: { text: field('hello'), mentions: field([]), attachments: field([]) },
        target: { kind: 'newSession', authoring: { executionTarget: field({ ...canonicalTarget, retired: true,
          target: { ...canonicalTarget.target, retired: true } }) } },
        extensions: {} } };
    const expected = { ...payload, document: { ...payload.document,
      target: { ...payload.document.target, authoring: { executionTarget: field(canonicalTarget) } } } };
    expect(SessionDraftPrivatePayloadV2Schema.safeParse(expected).success).toBe(true);
    const read = createStoredReadSchema(SessionDraftPrivatePayloadV2Schema);
    expect(read.parse(payload)).toEqual(expected);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse(payload).success).toBe(false);
    expect(read.safeParse({ ...payload, document: { ...payload.document,
      target: { ...payload.document.target, authoring: { executionTarget: field({ ...canonicalTarget,
        target: { ...canonicalTarget.target, machineId: 7 } }) } } } }).success).toBe(false);
  });
  it('retains agent-free project selections and uncertain issued inputs in an Account draft', () => {
    const address = { kind: 'projectOpen' as const, draftId: '00000000-0000-4000-8000-00000000000a' };
    const input = {
      serverId: 'home-a', machineId: 'machine-a', source: { kind: 'folder', path: '/workspace' },
      materialization: { kind: 'attach' },
    };
    const document = {
      v: 2, target: { kind: 'projectOpen' },
      selection: field({ ...input, machineId: '', source: { kind: 'folder', path: '' } }),
      uncertainInputs: field([input]), result: field({ kind: 'outcomeUnknown' }),
      retiredAttempt: field(null),
    };
    const payload = { v: 2, address, document };
    expect(SessionDraftPrivatePayloadV2Schema.safeParse(payload).success).toBe(true);
    expect(canonicalSessionDraftAddressV2(SessionDraftAddressV2Schema.parse(address)))
      .toBe('project-open/00000000-0000-4000-8000-00000000000a');
    expect(parseCanonicalSessionDraftAddressV2('project-open/00000000-0000-4000-8000-00000000000a'))
      .toEqual(address);
    expect(SessionDraftPrivatePayloadV1Schema.safeParse(payload).success).toBe(false);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      ...payload, document: { ...document, uncertainInputs: field([document.selection.value]) },
    }).success).toBe(false);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      ...payload, document: { ...document, composer: { text: field('start an Agent') } },
    }).success).toBe(false);
    expect(ProjectOpenDraftDocumentV2StoredSchema.parse({
      ...document, futureField: true, target: { ...document.target, futureTarget: true },
    })).toEqual(document);
    expect(ProjectOpenDraftDocumentV2StoredSchema.safeParse({ ...document, uncertainInputs: field('invalid') }).success)
      .toBe(false);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      ...payload, address: { kind: 'newSession', draftId: address.draftId },
    }).success).toBe(false);
  });

  it('allows unfinished Open fields without relaxing clone traversal or credential-free admission', () => {
    expect(OpenProjectDraftSelectionV1Schema.safeParse({ serverId: 'home-a', ref: 'main' }).success).toBe(true);
    expect(OpenProjectDraftSelectionV1Schema.safeParse({
      serverId: 'home-a', machineId: 'machine-a', materialization: { kind: 'attach' },
    }).success).toBe(true);
    const selection = {
      serverId: 'home-a', machineId: '', source: { kind: 'folder', path: '' },
      materialization: { kind: 'clone', destinationParentPath: '', destinationDirectoryName: '' },
    };
    expect(OpenProjectDraftSelectionV1Schema.safeParse(selection).success).toBe(true);
    expect(OpenProjectDraftSelectionV1Schema.safeParse({
      ...selection, materialization: { ...selection.materialization, destinationDirectoryName: '../elsewhere' },
    }).success).toBe(false);
    expect(OpenProjectDraftSelectionV1Schema.safeParse({
      ...selection, source: { kind: 'folder', path: '\0' },
    }).success).toBe(false);
    expect(OpenProjectDraftSelectionV1Schema.safeParse({
      ...selection, materialization: { kind: 'worktree', checkout: { kind: 'git_worktree', displayName: '', baseRef: null } },
    }).success).toBe(true);
    expect(OpenProjectDraftSelectionV1Schema.safeParse({
      ...selection, materialization: { kind: 'sync', targetPath: '', workspaceAction: { kind: 'none' } },
    }).success).toBe(false);
  });

  it('accepts every V1 address plus the three Lane 05 kinds', () => {
    const addresses = [
      { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' },
      { kind: 'session', sessionId: 'session-1' },
      { kind: 'run', sessionId: 'session-1', runId: 'run-1' },
      { kind: 'discussion', discussionId: 'disc-1' },
      { kind: 'newDiscussion', },
    ];
    for (const address of addresses) {
      expect(SessionDraftAddressV2Schema.safeParse(address).success).toBe(true);
    }
  });

  it('keeps V1 canonical strings byte-identical and adds encoded segments', () => {
    expect(canonicalSessionDraftAddressV2({ kind: 'session', sessionId: 'session-1' }))
      .toBe('session/session-1');
    expect(canonicalSessionDraftAddressV2({
      kind: 'newSession',
      draftId: '00000000-0000-4000-8000-00000000000a',
    })).toBe('new-session/00000000-0000-4000-8000-00000000000a');
    expect(canonicalSessionDraftAddressV2({ kind: 'run', sessionId: 's/1', runId: 'r 1' }))
      .toBe('session/s%2F1/run/r%201');
    expect(canonicalSessionDraftAddressV2({ kind: 'discussion', discussionId: 'd1' }))
      .toBe('discussion/d1');
    expect(canonicalSessionDraftAddressV2({ kind: 'newDiscussion', }))
      .toBe('new-discussion');
  });

  it('round-trips every canonical address and rejects non-canonical strings', () => {
    const addresses = [
      { kind: 'session', sessionId: 'a/b' },
      { kind: 'run', sessionId: 'a/b', runId: 'c d' },
      { kind: 'discussion', discussionId: 'd1' },
      { kind: 'newDiscussion', },
    ] as const;
    for (const address of addresses) {
      const canonical = canonicalSessionDraftAddressV2(address);
      expect(CanonicalSessionDraftAddressV2Schema.safeParse(canonical).success).toBe(true);
      expect(canonicalSessionDraftAddressV2(parseCanonicalSessionDraftAddressV2(canonical)!))
        .toBe(canonical);
    }
    expect(parseCanonicalSessionDraftAddressV2('session/s1/run/')).toBeNull();
    expect(parseCanonicalSessionDraftAddressV2('session/s1/unknown/x')).toBeNull();
    expect(CanonicalSessionDraftAddressV2Schema.safeParse('session/s%2f1').success).toBe(false);
  });

  it('never confuses a session id containing a segment separator with a run address', () => {
    const spoof = canonicalSessionDraftAddressV2({ kind: 'session', sessionId: 's1/run/r1' });
    expect(spoof).toBe('session/s1%2Frun%2Fr1');
    expect(parseCanonicalSessionDraftAddressV2(spoof)).toEqual({
      kind: 'session',
      sessionId: 's1/run/r1',
    });
  });

  it('keeps the new-discussion discriminator disjoint from any admitted discussion id', () => {
    const spoof = canonicalSessionDraftAddressV2({
      kind: 'discussion', discussionId: 'new-discussion',
    });
    expect(spoof).toBe('discussion/new-discussion');
    expect(parseCanonicalSessionDraftAddressV2('new-discussion'))
      .toEqual({ kind: 'newDiscussion', });
  });

  it('classifies V1 addresses for epoch-scoped readers', () => {
    expect(isSessionDraftAddressV1({ kind: 'session', sessionId: 's1' })).toBe(true);
    expect(isSessionDraftAddressV1({ kind: 'run', sessionId: 's1', runId: 'r1' })).toBe(false);
    expect(isSessionDraftAddressV1({ kind: 'newDiscussion', })).toBe(false);
  });
});

describe('strict V1 isolation', () => {
  it.each([
    { epoch: 'V1', recordSchema: SessionDraftRecordV1Schema, storedEnvelopeSchema: SessionDraftStoredContentEnvelopeV1StoredSchema,
      content: { t: 'encrypted', c: 'ciphertext' } },
    { epoch: 'V2', recordSchema: SessionDraftRecordV2Schema, storedEnvelopeSchema: SessionDraftStoredContentEnvelopeV2StoredSchema,
      content: { t: 'encrypted', v: 2, c: 'ciphertext' } },
  ])('keeps $epoch wire records strict while projecting stored envelope fields', ({ recordSchema, storedEnvelopeSchema, content }) => {
    const record = { address: { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' },
      revision: 1, content, createdAt: 1, updatedAt: 2 };
    const retainedContent = { ...content, retired: true };
    expect(recordSchema.parse(record)).toEqual(record);
    expect(storedEnvelopeSchema.parse(retainedContent)).toEqual(content);
    expect(recordSchema.safeParse({ ...record, content: retainedContent }).success).toBe(false);
    expect(storedEnvelopeSchema.safeParse({ ...retainedContent, c: 7 }).success).toBe(false);
  });

  it('projects census metadata while keeping encrypted draft envelopes closed', () => {
    const item = { address: { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' },
      revision: 1, content: { t: 'encrypted', v: 2, c: 'ciphertext' }, createdAt: 1, updatedAt: 2 };
    const schema = SessionDraftListResponseV2StoredContentSchema;
    expect(schema.parse({ items: [{ ...item, displayHint: true }], pageHint: true })).toEqual({ items: [item] });
    expect(schema.safeParse({ items: [{ ...item, content: { ...item.content, futureEnvelopeField: true } }] }).success)
      .toBe(false);
  });

  it('keeps every post-0.2 authoring field out of the released V1 document', () => {
    const currentOnlyFields = {
      executionTarget: { kind: 'machine', target: { serverId: 'home-a', machineId: 'machine-a' } },
      temporaryComputerActivationRef: null,
      access: null,
      primaryTeamId: 'team-a',
      organizationPlacement: { folderId: null, tagIds: [] },
      agentTarget: null,
      modelSelection: null,
      runtimeDescriptorV1: null,
    } as const;
    for (const [fieldId, value] of Object.entries(currentOnlyFields)) {
      expect(SessionDraftDocumentV1Schema.safeParse({
        v: 1,
        composer: { text: field(''), mentions: field([]), attachments: field([]) },
        target: { kind: 'newSession', authoring: { [fieldId]: field(value) } },
        extensions: {},
      }).success, fieldId).toBe(false);
    }
  });

  it('projects current V1-compatible writer output through every strict released response parser', () => {
    const address = { kind: 'newSession' as const, draftId: '00000000-0000-4000-8000-00000000000a' };
    const document = {
      v: 1 as const,
      composer: { text: field('hello'), mentions: field([]), attachments: field([]) },
      target: {
        kind: 'newSession' as const,
        authoring: {
          machineId: field('machine-a'),
          serverId: field('home-a'),
          directory: field('/workspace'),
        },
      },
      extensions: {},
    };
    const content = { t: 'plain' as const, v: { v: 1 as const, address, document } };
    const record = { address, revision: 1, content, createdAt: 1, updatedAt: 2 };

    expect(SessionDraftPrivatePayloadV1Schema.parse(content.v)).toEqual(content.v);
    expect(SessionDraftReadResponseV1Schema.parse({ status: 'present', record })).toEqual({ status: 'present', record });
    expect(SessionDraftListResponseV1Schema.parse({ items: [record] })).toEqual({ items: [record] });
    expect(SessionDraftMutateResponseV1Schema.parse({ status: 'updated', record })).toEqual({ status: 'updated', record });
    expect(SessionDraftMutateResponseV1Schema.parse({ status: 'conflict', current: record })).toEqual({ status: 'conflict', current: record });
  });

  it('cannot express a V2 address in any V1 request or hint', () => {
    const runAddress = { kind: 'run', sessionId: 's1', runId: 'r1' };
    expect(SessionDraftAddressV1Schema.safeParse(runAddress).success).toBe(false);
    expect(SessionDraftReadRequestV1Schema.safeParse({ address: runAddress }).success).toBe(false);
    expect(SessionDraftMutateRequestV1Schema.safeParse({
      address: runAddress,
      expectedRevision: 'absent',
      content: null,
    }).success).toBe(false);
    expect(SessionDraftListRequestV1Schema.safeParse({
      after: 'session/s1/run/r1',
    }).success).toBe(false);
    expect(SessionDraftListResponseV1Schema.safeParse({
      items: [],
      nextAfter: 'session/s1/run/r1',
    }).success).toBe(false);
  });

  it('does not admit a renamed requested-action sibling into the released V1 document', () => {
    const document = runDocument('r1');
    expect(SessionDraftDocumentV1Schema.safeParse({
      ...document,
      target: {
        kind: 'session',
        routing: {
          recipient: document.target.routing.recipient,
          agentContinuation: document.target.routing.agentContinuation,
          executionRunRequestedAction: field({ v: 1, kind: 'enqueue' }),
        },
      },
    }).success).toBe(false);
  });

  it('a released V1 hint/socket reader ignores a V2 hint instead of mis-parsing it', () => {
    const hint = SessionDraftChangeHintV2Schema.parse({
      v: 2,
      sessionDraftV2: true,
      address: { kind: 'run', sessionId: 's1', runId: 'r1' },
      revision: 3,
      status: 'present',
    });
    expect(SessionDraftChangeHintV1Schema.safeParse(hint).success).toBe(false);
    expect(SESSION_DRAFT_V2_SOCKET_EVENT).not.toBe(SESSION_DRAFT_SOCKET_EVENT);
    expect([
      SESSION_DRAFT_V2_ROUTE_READ,
      SESSION_DRAFT_V2_ROUTE_LIST,
      SESSION_DRAFT_V2_ROUTE_MUTATE,
    ]).toEqual([
      '/v2/account/session-drafts/read',
      '/v2/account/session-drafts/list',
      '/v2/account/session-drafts/mutate',
    ]);
    expect([SESSION_DRAFT_ROUTE_READ, SESSION_DRAFT_ROUTE_LIST, SESSION_DRAFT_ROUTE_MUTATE])
      .toEqual([
        '/v1/account/session-drafts/read',
        '/v1/account/session-drafts/list',
        '/v1/account/session-drafts/mutate',
      ]);
  });

  it('carries V1 addresses through V2 requests with the untouched V1 envelope', () => {
    const payload = {
      v: 1,
      address: { kind: 'session', sessionId: 's1' },
      document: runDocument('r1'),
    };
    expect(SessionDraftPrivatePayloadV1Schema.safeParse(payload).success).toBe(true);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse(payload).success).toBe(true);
    expect(SessionDraftReadRequestV2Schema.safeParse({
      address: { kind: 'session', sessionId: 's1' },
    }).success).toBe(true);
    expect(SessionDraftListRequestV2Schema.safeParse({
      after: 'session/s1/run/r1',
      addressKinds: ['run', 'discussion'],
    }).success).toBe(true);
  });
});

describe('V2 private payload correspondence', () => {
  it('keeps plural Automation authoring available through the current V2 document', () => {
    const pluralAutomation = {
      enabled: true,
      name: 'Review',
      description: 'Run from either occurrence',
      triggers: [{
        clientId: 'schedule-1',
        kind: 'schedule',
        persisted: null,
        enabled: true,
        definition: {
          kind: 'schedule',
          schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null },
        },
      }],
    };
    const payload = {
      v: 2,
      address: { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' },
      document: {
        v: 2,
        target: { kind: 'newSession', authoring: { automation: field(pluralAutomation) } },
        composer: { text: field(''), mentions: field([]), attachments: field([]) },
        extensions: {},
      },
    };

    expect(SessionDraftPrivatePayloadV2Schema.parse(payload)).toEqual(payload);
    expect(SessionDraftPrivatePayloadV1Schema.safeParse({
      ...payload,
      v: 1,
      document: { ...payload.document, v: 1 },
    }).success).toBe(false);
  });

  it('preserves the exact Machine and informational Pool origin in a V2 draft', () => {
    const payload = {
      v: 2,
      address: { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' },
      document: {
        v: 2,
        target: {
          kind: 'newSession',
          authoring: {
            executionTarget: field({
              kind: 'machine',
              target: { serverId: 'home-a', machineId: 'machine-a' },
              selectionOrigin: {
                kind: 'machine_pool',
                poolId: '11111111-1111-4111-8111-111111111111',
              },
            }),
          },
        },
        composer: { text: field('keep this prompt'), mentions: field([]), attachments: field([]) },
        extensions: {},
      },
    };
    expect(SessionDraftPrivatePayloadV2Schema.parse(payload)).toEqual(payload);
    expect(SessionDraftDocumentV1Schema.safeParse({ ...payload.document, v: 1 }).success).toBe(false);
  });

  it('preserves a Temporary computer selection and its non-authoritative activation reference at the existing newSession address', () => {
    const address = { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' };
    const document = {
      v: 2,
      target: {
        kind: 'newSession',
        authoring: {
          executionTarget: field({
            kind: 'temporary_computer',
            serverId: 'home-a',
            artifactTarget: 'linux-x64',
            workspace: { kind: 'choose_on_endpoint' },
          }),
          temporaryComputerActivationRef: field({
            v: 1,
            activationId: '00000000-0000-4000-8000-00000000000b',
            createdOnDeviceLabel: 'My laptop',
          }),
        },
      },
      composer: { text: field('keep this prompt'), mentions: field([]), attachments: field([]) },
      extensions: {},
    };
    const payload = { v: 2, address, document };
    expect(SessionDraftPrivatePayloadV2Schema.safeParse(payload).success).toBe(true);
    expect(SessionDraftPrivatePayloadV1Schema.safeParse(payload).success).toBe(false);
    expect(SessionDraftDocumentV1Schema.safeParse({ ...document, v: 1 }).success).toBe(false);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      ...payload,
      document: {
        ...document,
        target: {
          ...document.target,
          authoring: {
            ...document.target.authoring,
            temporaryComputerActivationRef: field({
              ...document.target.authoring.temporaryComputerActivationRef.value,
              privateKeyHandle: 'must-remain-local',
            }),
          },
        },
      },
    }).success).toBe(false);
  });

  it('keeps exact-Machine execution targeting in the V2 draft epoch because released V1 rejects that field id', () => {
    const releasedV1 = {
      v: 1,
      target: { kind: 'newSession', authoring: {} },
      composer: { text: field('legacy prompt'), mentions: field([]), attachments: field([]) },
      extensions: {},
    };
    expect(SessionDraftDocumentV1Schema.safeParse(releasedV1).success).toBe(true);
    const current = {
      v: 2,
      target: {
        kind: 'newSession',
        authoring: {
          executionTarget: field({
            kind: 'machine',
            target: { serverId: 'home-a', machineId: 'machine-a' },
          }),
        },
      },
      composer: releasedV1.composer,
      extensions: {},
    } as const;
    expect(SessionDraftDocumentV1Schema.safeParse({
      ...releasedV1,
      target: { kind: 'newSession', authoring: { executionTarget: field({ serverId: 'home-a', machineId: 'machine-a' }) } },
    }).success).toBe(false);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' },
      document: current,
    }).success).toBe(true);
  });

  it('binds a run address to the label-free manual recipient of the same run', () => {
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'run', sessionId: 's1', runId: 'r1' },
      document: runDocument('r1'),
    }).success).toBe(true);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'run', sessionId: 's1', runId: 'r1' },
      document: runDocument('r2'),
    }).success).toBe(false);
  });

  it('accepts a labelled authored recipient because routing identity is normalized', () => {
    const document = runDocument('r1');
    const labelled = {
      ...document,
      target: {
        ...document.target,
        routing: {
          ...document.target.routing,
          recipient: field({
            mode: 'manual',
            recipient: { kind: 'execution_run', runId: 'r1', label: 'Run A' },
          }),
        },
      },
    };
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'run', sessionId: 's1', runId: 'r1' },
      document: labelled,
    }).success).toBe(true);
  });

  it('rejects a run address bound to a discussion document or a missing recipient', () => {
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'run', sessionId: 's1', runId: 'r1' },
      document: discussionDocument('discussion'),
    }).success).toBe(false);
    const document = runDocument('r1');
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'run', sessionId: 's1', runId: 'r1' },
      document: {
        ...document,
        target: {
          ...document.target,
          routing: { ...document.target.routing, recipient: field(null) },
        },
      },
    }).success).toBe(false);
  });

  it('binds discussion addresses to the human document target of the same kind', () => {
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'discussion', discussionId: 'd1' },
      document: discussionDocument('discussion'),
    }).success).toBe(true);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'newDiscussion', },
      document: discussionDocument('discussion'),
    }).success).toBe(false);
    expect(SessionDraftPrivatePayloadV2Schema.safeParse({
      v: 2,
      address: { kind: 'discussion', discussionId: 'd1' },
      document: runDocument('r1'),
    }).success).toBe(false);
  });
});

describe('human discussion draft document', () => {
  it('retains a portable composer attachment in the private Discussion draft', () => {
    const attachment = { v: 1, instanceId: 'attachment-1', attachment: { pluginId: 'happier.triage', localId: 'entry' },
      key: 'issue-42', value: { entryId: '42' }, presentation: { label: 'Issue 42', typeLabel: 'Issue' } };
    const document = discussionDocument('discussion');
    expect(SessionDraftPrivatePayloadV2Schema.parse({ v: 2, address: { kind: 'discussion', discussionId: 'd1' },
      document: { ...document, composer: { ...document.composer, attachments: field([attachment]) } } }))
      .toMatchObject({ document: { composer: { attachments: { value: [attachment] } } } });
  });

  it('retains deliberate reply intent in the private payload and rejects malformed routing', () => {
    const replyTarget = { kind: 'message', messageId: 'reply-message' };
    const document = { ...discussionDocument('discussion'), replyTarget: field(replyTarget) };
    expect(SessionDraftPrivatePayloadV2Schema.parse({ v: 2, address: { kind: 'discussion', discussionId: 'd1' }, document }))
      .toMatchObject({ document: { replyTarget: { value: replyTarget } } });
    expect(DiscussionDraftDocumentV2Schema.safeParse({ ...document, replyTarget: field(null) }).success).toBe(true);
    expect(DiscussionDraftDocumentV2Schema.safeParse({ ...document, replyTarget: field({ ...replyTarget, unexpected: true }) }).success).toBe(false);
    expect(DiscussionDraftDocumentV2Schema.safeParse(discussionDocument('discussion')).success).toBe(true);
  });
  it('retains people, Sessions and waiting model slots through the canonical private payload and closes nested routing refs', () => {
    const waiting = { kind: 'model', participantSlotId: 'same-id' };
    const recipients = [{ kind: 'account', accountId: 'same-id' }, { kind: 'session', sessionId: 'same-id' }, waiting];
    const document = { ...discussionDocument('discussion'), recipients: field(recipients) };
    expect(SessionDraftPrivatePayloadV2Schema.parse({ v: 2, address: { kind: 'discussion', discussionId: 'd1' }, document }))
      .toMatchObject({ document: { recipients: { value: recipients } } });
    for (const value of [
      [recipients[0], recipients[0]],
      [waiting, waiting],
      [{ ...recipients[1], label: 'not identity' }],
      [{ ...waiting, sessionId: 'not bound' }],
      [{ kind: 'model' }],
    ]) {
      expect(DiscussionDraftDocumentV2Schema.safeParse({ ...document, recipients: field(value) }).success, JSON.stringify(value)).toBe(false);
    }
    expect(DiscussionDraftDocumentV2Schema.safeParse(discussionDocument('discussion')).success).toBe(true);
  });
  it('keeps a revision-qualified passage inside the same private draft payload', () => {
    const passage = { ref: { kind: 'doc', artifactId: 'notes', serverId: 'home-a' },
      revision: { headerVersion: 2, bodyVersion: 4 }, range: { start: 12, end: 18 }, quote: 'second' };
    const document = { ...discussionDocument('newDiscussion'), passage: field(passage) };
    expect(SessionDraftPrivatePayloadV2Schema.parse({ v: 2, address: { kind: 'newDiscussion' }, document }))
      .toMatchObject({ document: { passage: { value: passage } } });
    expect(DiscussionDraftDocumentV2Schema.safeParse({ ...document, passage: field({ ...passage, ref: { ...passage.ref, serverId: undefined } }) }).success)
      .toBe(false);
  });

  it('carries only human composer fields and a new-discussion title', () => {
    expect(DiscussionDraftDocumentV2Schema.safeParse({
      ...discussionDocument('newDiscussion'),
      title: { mutationId: titleMutationId, value: 'Release plan' },
    }).success).toBe(true);
    expect(DiscussionDraftDocumentV2Schema.safeParse({
      ...discussionDocument('discussion'),
      title: { mutationId: titleMutationId, value: 'Release plan' },
    }).success).toBe(false);
  });

  it('rejects Agent routing, delivery and attachment bytes in a human document', () => {
    expect(DiscussionDraftDocumentV2Schema.safeParse({
      ...discussionDocument('discussion'),
      target: { kind: 'discussion', routing: {} },
    }).success).toBe(false);
    expect(DiscussionDraftDocumentV2Schema.safeParse({
      ...discussionDocument('discussion'),
      composer: {
        ...discussionDocument('discussion').composer,
        attachments: field([{ kind: 'file' }]),
      },
    }).success).toBe(false);
  });
});

describe('private payload admission cost', () => {
  it.each(['stored', 'canonical'] as const)('traverses a current newSession document once (%s reader)', (reader) => {
    const document = { v: 2, composer: { text: field('hello'), mentions: field([]), attachments: field([]) },
      target: { kind: 'newSession', authoring: {} }, extensions: {} };
    let composerReads = 0;
    const counted = new Proxy(document, { get(target, key, receiver) {
      if (key === 'composer') composerReads += 1;
      return Reflect.get(target, key, receiver);
    } });
    const payload = { v: 2, address: { kind: 'newSession', draftId: '00000000-0000-4000-8000-00000000000a' }, document: counted };
    const schema = reader === 'stored' ? createStoredReadSchema(SessionDraftPrivatePayloadV2Schema) : SessionDraftPrivatePayloadV2Schema;
    expect(schema.safeParse(payload).success).toBe(true);
    // V1 payload and V1/Discussion/Open documents are versioned or target-tagged; a failed
    // sibling attempt must not walk the whole document before the matching option does.
    expect(composerReads).toBe(1);
  });
});
