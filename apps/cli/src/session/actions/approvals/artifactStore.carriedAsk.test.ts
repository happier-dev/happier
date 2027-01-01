import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { computeOpenedTargetActionAskBodyDigestV1 } from '@happier-dev/protocol/approvals/openedTargetActionAskV1';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { createCliApprovalsArtifactStore } from './artifactStore';

const artifactId = 'ask-1';
const wrappedKey = 'wrapped-for-requester';
const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;

function openAsk(): TargetActionApprovalRequestV1 {
  return TargetActionApprovalRequestV1Schema.parse({
    v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli',
    qualifiedActionId: 'happier.machine.services/actions/health/heartbeat/manage',
    input: { operation: 'rotate', idempotencyKey: 'rotate-1' }, secretInputPaths: [],
    sourceCustody: { kind: 'development', registeredRootId: '/plugins/machine-services' },
    policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
    replayPlacement: { serverId: 'server-1', machineId: 'owners-machine' },
    executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
      serverId: 'server-1', serverIdentityId: 'srv_home', accountId: 'requester', machineId: 'owners-machine',
      target: { kind: 'machine', machineId: 'owners-machine' }, actionId: 'action.invoke', requestId: 'rotate-req' },
    summary: 'Rotate heartbeat',
  });
}

/** The Home HTTP boundary serves the requester's encrypted Ask row as stored; this Machine has no Account key. */
function serveEncryptedAsk(dataKey: Uint8Array, request = openAsk(), authorNote: Readonly<Record<string, unknown>> = {}) {
  const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, dataKey), 'base64');
  const row: Record<string, unknown> = { id: artifactId, ownerAccountId: 'requester', access: 'owner', publicAudience: 'none',
    encryptionMode: 'e2ee', dataEncryptionKey: wrappedKey, kindHint: null, seq: 1, createdAt: 1, updatedAt: 1,
    headerVersion: 1, bodyVersion: 1, header: seal(buildTargetActionApprovalArtifactHeaderV1(request)),
    body: seal({ body: JSON.stringify(request) }), ...authorNote };
  const rows = new Map([[artifactId, row]]);
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const id = new URL(url).pathname.split('/')[3];
    const stored = id ? rows.get(id) : undefined;
    return { status: stored ? 200 : 404, data: stored ?? {} };
  });
  const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, value) => {
    const mutation = readCarrierMutation(value);
    const previous = rows.get(new URL(url).pathname.split('/')[3]!)!;
    if (mutation.expectedHeaderVersion !== previous.headerVersion || mutation.expectedBodyVersion !== previous.bodyVersion) {
      return { status: 409, data: { error: 'version_mismatch', headerVersion: previous.headerVersion, bodyVersion: previous.bodyVersion } };
    }
    // Home keeps the note of the body it was written for: a new body starts without one unless the writer sends it.
    const next = { ...previous, header: mutation.header, body: mutation.body, provenance: mutation.provenance ?? null,
      headerVersion: Number(previous.headerVersion) + 1, bodyVersion: Number(previous.bodyVersion) + 1 };
    rows.set(artifactId, next);
    return { status: 200, data: { success: true, headerVersion: next.headerVersion, bodyVersion: next.bodyVersion } };
  });
  const readStored = () => {
    const stored = rows.get(artifactId)!;
    const opened = decryptWithDataKey(decodeBase64(String(stored.body), 'base64'), dataKey) as { body: string };
    return TargetActionApprovalRequestV1Schema.parse(JSON.parse(opened.body));
  };
  return { row, rows, writes, readStored, seal };
}

type StoreParams = Parameters<typeof createCliApprovalsArtifactStore>[0];

function decideOn(openedAsk?: StoreParams['openedAsk'], encryption: StoreParams['credentials']['encryption'] = null) {
  const store = createCliApprovalsArtifactStore({ credentials: { token, encryption }, serverId: 'server-1',
    serverHttpBaseUrl: 'http://home.test', getAccountEncryptionMode: async () => 'e2ee',
    resolveServerFeaturesSnapshot: async () => undefined, ...(openedAsk ? { openedAsk } : {}) });
  const effects: unknown[] = [];
  const decide = createTargetActionApprovalDecision({
    read: id => store.targetActionApprovalsGet({ artifactId: id }),
    update: args => store.targetActionApprovalsUpdate(args),
    executeApproved: async ({ request, persist, nextTimestamp }) => {
      const executing = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'executing' });
      const claimFailure = await persist(executing);
      if (claimFailure) return claimFailure;
      effects.push(executing.input);
      const executedAtMs = nextTimestamp(executing);
      const failure = await persist(TargetActionApprovalRequestV1Schema.parse({ ...executing, status: 'executed',
        updatedAtMs: executedAtMs, execution: { executedAtMs, ok: true, result: {} } }));
      return failure ?? { ok: true, result: {} };
    },
  });
  return { effects, decide: () => decide({ artifactId, decision: 'approve',
    context: { surface: 'ui', authority: 'present_user', runtimeAccountId: 'requester' } }) };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('a requester\'s encrypted Ask decided on another person\'s Machine', () => {
  it('runs exactly once with the Ask key its App carried, at the revision and body it showed', async () => {
    const dataKey = new Uint8Array(randomBytes(32));
    const home = serveEncryptedAsk(dataKey);
    const { decide, effects } = decideOn({ dataKey, dataEncryptionKey: wrappedKey,
      expected: { artifactId, headerVersion: 1, bodyVersion: 1, bodySha256: computeOpenedTargetActionAskBodyDigestV1(String(home.row.body)) } });

    const decided = await decide();

    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    expect(effects).toEqual([{ operation: 'rotate', idempotencyKey: 'rotate-1' }]);
    // The requester's own key still opens every write this Machine made.
    expect(home.readStored()).toMatchObject({ status: 'executed' });
  });

  it('runs once when the App also saved a private author note this Machine cannot open, and sends none of its own', async () => {
    const dataKey = new Uint8Array(randomBytes(32));
    const authorNote = {
      provenance: encodeArtifactRevisionDetailsFrameV1('e2ee', { managers: { t: 'encrypted',
        c: encodeBase64(encryptWithDataKey({ v: 1, artifactId, bodyVersion: 1, part: 'managers',
          facts: { savedBySessionId: 'requester-author-session' } }, randomBytes(32)), 'base64') } }),
      provenanceDataEncryptionKey: 'note-key-wrapped-for-requester',
    };
    const home = serveEncryptedAsk(dataKey, openAsk(), authorNote);
    const { decide, effects } = decideOn({ dataKey, dataEncryptionKey: wrappedKey,
      expected: { artifactId, headerVersion: 1, bodyVersion: 1, bodySha256: computeOpenedTargetActionAskBodyDigestV1(String(home.row.body)) } });

    const decided = await decide();

    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    expect(effects).toEqual([{ operation: 'rotate', idempotencyKey: 'rotate-1' }]);
    expect(home.readStored()).toMatchObject({ status: 'executed' });
    expect(home.writes).toHaveBeenCalled();
    for (const [, value] of home.writes.mock.calls) {
      const mutation = readCarrierMutation(value);
      expect(mutation.provenance).toBeUndefined();
      expect(mutation.provenanceDataEncryptionKey).toBeUndefined();
    }
    expect(home.rows.get(artifactId)).toMatchObject({ provenanceDataEncryptionKey: authorNote.provenanceDataEncryptionKey });
  });

  it('runs once what was approved when the version details are damaged: the shown revision and body decide', async () => {
    const dataKey = new Uint8Array(randomBytes(32));
    const home = serveEncryptedAsk(dataKey, openAsk(), { provenance: 'damaged-note', provenanceDataEncryptionKey: 'damaged-note-key' });
    const { decide, effects } = decideOn({ dataKey, dataEncryptionKey: wrappedKey,
      expected: { artifactId, headerVersion: 1, bodyVersion: 1, bodySha256: computeOpenedTargetActionAskBodyDigestV1(String(home.row.body)) } },
    { type: 'legacy', secret: new Uint8Array(randomBytes(32)) });

    const decided = await decide();

    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true });
    expect(effects).toEqual([{ operation: 'rotate', idempotencyKey: 'rotate-1' }]);
    expect(home.readStored()).toMatchObject({ status: 'executed' });

    await decide();
    expect(effects).toHaveLength(1);
    expect(home.readStored()).toMatchObject({ status: 'executed' });
  });

  it.each([
    ['an older body under the shown revision', 'older-body'],
    ['a key for another Artifact', 'other-artifact'],
    ['no carried key', 'none'],
  ] as const)('refuses %s and runs nothing', async (_label, variant) => {
    const dataKey = new Uint8Array(randomBytes(32));
    const home = serveEncryptedAsk(dataKey);
    const shownBody = String(home.row.body);
    if (variant === 'older-body') {
      // Home serves a different body of the same Ask under the number the App showed.
      home.rows.set(artifactId, { ...home.row, body: home.seal({ body: JSON.stringify({ ...openAsk(), summary: 'Older' }) }) });
    }
    const { decide, effects } = decideOn(variant === 'none' ? undefined : { dataKey,
      dataEncryptionKey: variant === 'other-artifact' ? 'wrapped-for-another-artifact' : wrappedKey,
      expected: { artifactId, headerVersion: 1, bodyVersion: 1, bodySha256: computeOpenedTargetActionAskBodyDigestV1(shownBody) } });

    const decided = await decide();

    expect(decided).toMatchObject({ ok: false });
    expect(effects).toEqual([]);
    expect(home.writes).not.toHaveBeenCalled();
  });
});
