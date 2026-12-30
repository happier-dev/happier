import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import {
  ProviderConnectionIdSchema,
  ProviderConnectionSecurityFingerprintV1Schema,
  ProviderCredentialTransportV1Schema,
  TeamCredentialDirectMaterialPreparationResponseV1Schema,
  TeamCredentialDirectMaterialUpsertRequestV1Schema,
  type TeamCredentialDirectMaterialUpsertRequestV1,
} from '@happier-dev/protocol';
import { materializeTeamCredentialDirectMaterialV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { computeTeamCredentialSourceMemberKeyV1 } from '@happier-dev/protocol/teams';

import type { TeamCredentialSourceSnapshot } from '@/providers/broker/teamCredentialSourceSnapshot';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createConnectedAccountTeamCredentialSourceSnapshot } from '@/providers/broker/teamCredentialSourceSnapshot';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { QualifiedConnectedAccountMaterialError } from '../qualifiedConnectedAccountMaterialError';
import { plainShareAdmission, recordedShareAdmission, shareEntry } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { reconcileTeamCredentialDirectMaterial } from './reconcileTeamCredentialDirectMaterial';
import { TeamCredentialDirectMaterialHttpContractError, upsertTeamCredentialDirectMaterial } from './teamCredentialDirectMaterialHttp';
import { createTeamCredentialDirectMaterialRecipientFixture } from './teamCredentialDirectMaterialRecipient.testkit';

// Axios is the network boundary; producer, orchestration and wire admission stay real.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, put: vi.fn() } };
});

const sourceMember = Object.freeze({
  kind: 'provider_credential_slot' as const,
  connectionId: ProviderConnectionIdSchema.parse('pc_source'),
  credentialSlotId: 'apiKey',
});
const sourceSnapshot: TeamCredentialSourceSnapshot = Object.freeze({
  currentness: Object.freeze({
    sourceMember,
    sourceVersion: 'source-v2',
    readCurrentness: async () => 'current' as const,
    isCurrent: vi.fn(async () => true),
  }),
  material: Object.freeze({
    kind: 'provider_api_key' as const,
    value: 'source-secret',
    runtimeBinding: Object.freeze({
      provider: Object.freeze({ identity: Object.freeze({ pluginId: 'provider.test', localId: 'test' }), definitionRevision: 1 }),
      endpoints: [Object.freeze({
        endpointTemplateId: 'responses', normalizedUrl: 'https://api.example.test/v1',
        protocol: 'openai-responses' as const, publicHeaders: Object.freeze({}),
        credentialTransport: ProviderCredentialTransportV1Schema.parse({
          id: 'api-key', protocols: ['openai-responses'], uses: ['runtime'],
          destination: Object.freeze({ kind: 'httpHeader' as const, name: 'Authorization', format: 'bearer' as const }),
        }),
      })],
    }),
  }),
});
const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);

function storedBatch({ items }: TeamCredentialDirectMaterialUpsertRequestV1) {
  return { results: items.map(({ recipientAccountId, sourceMemberKey, sourceVersion }) => ({
    status: 'stored' as const, recipientAccountId, sourceMemberKey, sourceVersion,
  })) };
}

describe('reconcileTeamCredentialDirectMaterial', () => {
  it.each(['post-open', 'flush', 'rotated'] as const)('keeps only current deliveries while a later credential read is unavailable (%s)', async phase => {
    const admitted = await createAdmittedPluginRuntimeFixture();
    try {
      const account = { service: { pluginId: 'happier.voice.openai', localId: 'openai' }, accountId: 'source-account' };
      const member = { kind: 'connected_account' as const, service: account.service, connectedAccountId: account.accountId };
      const source = { v: 1 as const, kind: 'connected_account' as const,
        target: { kind: 'account' as const, account }, credentialIncarnation: 'incarnation' };
      let credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
      let fault: 'unavailable' | 'changed' | undefined;
      let readsUntilFault: number | undefined;
      const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
        reloadController: admitted.controller, credentials: { token: 'synthetic', encryption: null },
        getAccountEncryptionMode: async () => 'plain',
        readCredential: async () => {
          if (readsUntilFault === 0) {
            if (fault === 'unavailable') {
              throw Object.assign(new axios.AxiosError('Service unavailable'), { response: { status: 503 } });
            }
            credentialRevision = `csr_${'x'.repeat(22)}`;
          } else if (readsUntilFault !== undefined) {
            readsUntilFault--;
          }
          return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
            ref: account, revisionSemantics: 'revisioned', credentialRevision, authenticationModeId: 'api-key',
            configurationRevision: null, metadata: { scopes: [] },
            content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
              payload: { v: 1, values: { token: 'synthetic' } }, randomBytes: length => new Uint8Array(length) }),
          });
        },
        configuration: { read: async () => null, secrets: { admit: async () => undefined, has: async () => false, read: async () => null } },
      });
      const stored = new Map<string, string>();
      let publishedSourceVersion: string | null = null;
      let recipients = ['member'];
      const reconcile = () => reconcileTeamCredentialDirectMaterial({
        teamId: 'team', resourceId: 'resource', sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(member),
        shareAdmission: plainShareAdmission(),
        fetchPreparation: async () => TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
          homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 4,
          source, sourceMember: member, sourceCredentialIncarnation: source.credentialIncarnation,
          publishedSourceVersion, nextCursor: null,
          recipients: recipients.map(recipientAccountId => ({
            recipientAccountId, recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null,
            expectedStoredSourceVersion: stored.get(recipientAccountId) ?? null, storedTupleCurrent: stored.has(recipientAccountId),
          })),
        }),
        resolveSourceSnapshot: async () => {
          readsUntilFault = undefined;
          const material = await owner.readMaterialSnapshot({ account });
          if (fault) readsUntilFault = phase === 'flush' ? 1 : 0;
          return createConnectedAccountTeamCredentialSourceSnapshot({
            source, material, authenticationKind: 'manual', isPersistedSourceCurrent: () => true,
          });
        },
        upsert: async body => {
          for (const item of body.items) {
            publishedSourceVersion = item.sourceVersion;
            stored.set(item.recipientAccountId, item.sourceVersion);
          }
          return storedBatch(body);
        },
        withdrawPublication: async () => {
          publishedSourceVersion = null;
          stored.clear();
          return { ok: true };
        },
      });
      await expect(reconcile()).resolves.toEqual({ ok: true, prepared: 1 });
      const existing = [...stored];
      expect(existing).toEqual([['member', expect.any(String)]]);
      recipients = ['member', 'new-member'];

      fault = 'unavailable';
      if (phase === 'rotated') credentialRevision = `csr_${'y'.repeat(22)}`;
      const unavailable = await reconcile();
      expect([...stored]).toEqual(phase === 'rotated' ? [] : existing);
      expect(unavailable).toEqual({ ok: false, reason: 'source_unavailable', prepared: 0 });
      if (phase === 'rotated') return;

      fault = 'changed';
      await expect(reconcile()).resolves.toEqual({ ok: false, reason: 'source_changed', prepared: 0 });
      expect(stored.size).toBe(0);
    } finally {
      await admitted.dispose();
    }
  });

  it.each(['current', 'rekeyed'] as const)('delivers one decryptable batch only while both recipients remain current (%s)', async state => {
    const homeServerIdentityId = 'srv_team_direct';
    const recipients = await Promise.all([7, 9].map((fixtureByte, index) =>
      createTeamCredentialDirectMaterialRecipientFixture({ homeServerIdentityId, recipientAccountId: `recipient-${index}`, fixtureByte }),
    ));
    let publishedSourceVersion: string | null = null;
    const delivered = new Map<string, unknown>();
    const put = vi.mocked(axios.put).mockReset();
    put.mockImplementation(async (_url, body) => ({
      status: 200, data: { results: TeamCredentialDirectMaterialUpsertRequestV1Schema.parse(body).items.map(item => {
        delivered.set(item.recipientAccountId, item.stored);
        publishedSourceVersion = item.sourceVersion;
        return { status: 'stored', recipientAccountId: item.recipientAccountId, sourceMemberKey: item.sourceMemberKey,
          sourceVersion: item.sourceVersion };
      }) },
    }));
    const page = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
      homeServerIdentityId, teamId: 'team', resourceId: 'resource', resourceRevision: 4,
      source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId,
        connectionSecurityFingerprint: 'connection-security:v1:test', credentialSlotId: 'apiKey' },
      sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion,
      recipients: recipients.map(({ census }) => ({ ...census,
        expectedStoredSourceVersion: null, storedTupleCurrent: false })), nextCursor: null,
    });
    let reads = 0;
    const result = await reconcileTeamCredentialDirectMaterial({
      shareAdmission: plainShareAdmission(),
      teamId: page.teamId, resourceId: page.resourceId, sourceMemberKey,
      fetchPreparation: async () => {
        reads++;
        return { ...page, publishedSourceVersion,
          recipients: state === 'rekeyed' && reads === 2 ? page.recipients.map((row, index) => index === 0
            ? { ...row, recipientContentPublicKeyFingerprint: 'new-key' } : row) : page.recipients };
      },
      resolveSourceSnapshot: async () => sourceSnapshot,
      upsert: body =>
        upsertTeamCredentialDirectMaterial({
          token: 'fixture-token', serverUrl: 'https://home.test', teamId: page.teamId, resourceId: page.resourceId,
          body,
        }),
      withdrawPublication: async () => ({ ok: true }),
    });
    if (state === 'rekeyed') {
      expect(result).toEqual({ ok: false, reason: 'source_changed', prepared: 0 });
      expect(put).not.toHaveBeenCalled();
      return;
    }
    expect(result).toEqual({ ok: true, prepared: 2 });
    for (const { census: { recipientAccountId }, other } of recipients) {
      const stored = delivered.get(recipientAccountId);
      expect(stored).toMatchObject({ t: 'encrypted-other' });
      expect(materializeTeamCredentialDirectMaterialV1({ stored, recipientMode: 'e2ee',
        other, expected: {
          homeServerIdentityId: page.homeServerIdentityId, teamId: page.teamId, resourceId: page.resourceId,
          resourceRevision: page.resourceRevision, recipientAccountId,
          sourceVersion: sourceSnapshot.currentness.sourceVersion, sourceMemberKey,
        } })).toMatchObject({ material: sourceSnapshot.material });
    }
    expect(put).toHaveBeenCalledTimes(1);
  });

  it.each(['valid', 'invalid_request', 'invalid_response'] as const)(
    'preserves the producer → HTTP contract through reconciliation (%s)', async mode => {
      const page = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
        homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 4,
        source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId,
          connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
        sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion: null,
        recipients: [{ recipientAccountId: 'a', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null,
          recipientContentPublicKey: null, expectedStoredSourceVersion: null, storedTupleCurrent: false }],
        nextCursor: null,
      });
      const put = vi.mocked(axios.put).mockReset();
      put.mockImplementation(async (_url, body) => ({ status: 200, data: mode === 'invalid_response' ? {} : {
        results: TeamCredentialDirectMaterialUpsertRequestV1Schema.parse(body).items.map(item => ({
          status: 'stored', recipientAccountId: item.recipientAccountId,
          sourceMemberKey: item.sourceMemberKey, sourceVersion: item.sourceVersion,
        })),
      } }));
      let preparationReads = 0;
      const result = reconcileTeamCredentialDirectMaterial({
        shareAdmission: plainShareAdmission(),
        teamId: page.teamId, resourceId: page.resourceId, sourceMemberKey,
        fetchPreparation: async () => { preparationReads++; return page; },
        resolveSourceSnapshot: async () => sourceSnapshot,
        upsert: async body => {
          return await upsertTeamCredentialDirectMaterial({
            token: 'fixture-token', serverUrl: 'https://home.test', teamId: page.teamId, resourceId: page.resourceId,
            body: mode === 'invalid_request'
              ? { items: body.items.map(item => ({ ...item, recipientAccountId: '' })) } : body,
          });
        },
        withdrawPublication: async () => ({ ok: true }),
      });
      if (mode === 'valid') {
        await expect(result).resolves.toEqual({ ok: true, prepared: 1 });
        expect(put.mock.calls[0]?.[0]).toBe('https://home.test/v2/teams/team/credential-resources/resource/direct-material');
        expect(TeamCredentialDirectMaterialUpsertRequestV1Schema.parse(put.mock.calls[0]?.[1]).items[0].stored).toMatchObject({
          t: 'plain', v: { resourceId: 'resource', recipientAccountId: 'a' },
        });
      } else {
        await expect(result).rejects.toBeInstanceOf(TeamCredentialDirectMaterialHttpContractError);
      }
      // A bad request never reaches the network; a contract failure settles without a re-poll.
      expect(put).toHaveBeenCalledTimes(mode === 'invalid_request' ? 0 : 1);
      expect(preparationReads).toBe(2);
    },
  );

  it.each(['missing', 'unavailable', 'expiry_unavailable', 'changed', 'replacement_rejected'] as const)('withdraws the captured publication when source configuration is %s', async (failure) => {
    let published: string | null = 'source-v1';
    const page = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
      homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 4,
      source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId, connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
      sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion: published,
      recipients: [{ recipientAccountId: 'a', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null, expectedStoredSourceVersion: published, storedTupleCurrent: true }],
      nextCursor: null,
    });
    const result = await reconcileTeamCredentialDirectMaterial({
      shareAdmission: plainShareAdmission(),
      teamId: 'team', resourceId: 'resource', sourceMemberKey,
      fetchPreparation: async () => page,
      resolveSourceSnapshot: async () => {
        if (failure === 'expiry_unavailable') throw new QualifiedConnectedAccountMaterialError(
          'access_only_expiry_unavailable', 'Reconnect this imported login to share it natively.');
        if (failure === 'unavailable') throw new Error('Saved Secret access removed');
        if (failure === 'missing') return null;
        const status = failure === 'changed' ? 'changed' : 'current';
        return {
          ...sourceSnapshot,
          currentness: {
            ...sourceSnapshot.currentness,
            readCurrentness: async () => status,
            isCurrent: async () => status === 'current',
          },
        };
      },
      upsert: async ({ items }) => ({ results: items.map(item => ({
        status: 'unavailable', recipientAccountId: item.recipientAccountId,
        sourceMemberKey: item.sourceMemberKey, reason: 'recipient_binding_changed',
      })) }),
      withdrawPublication: async (expected: Readonly<{ expectedResourceRevision: number; expectedPublishedSourceVersion: string }>) => {
        if (expected.expectedResourceRevision !== 4 || expected.expectedPublishedSourceVersion !== published) return { ok: false as const };
        published = null;
        return { ok: true as const };
      },
    });
    expect(result.ok).toBe(false);
    if (failure === 'expiry_unavailable') expect(result).toEqual({ ok: false, reason: 'access_only_expiry_unavailable', prepared: 0 });
    expect(published).toBeNull();
  });

  it.each([
    'connected_account_runtime_not_current',
    'account_encryption_mode_unavailable',
    'credential_snapshot_revision_mismatch',
    'credential_content_unavailable',
    'configuration_content_unavailable',
    'transient_http_503',
    'transient_network_error',
  ] as const)('preserves the captured publication on machine-local or transient source resolution error (%s)', async (failure) => {
    let published: string | null = 'source-v1';
    const page = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
      homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 4,
      source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId, connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
      sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion: published,
      recipients: [{ recipientAccountId: 'a', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null, expectedStoredSourceVersion: published, storedTupleCurrent: true }],
      nextCursor: null,
    });
    const withdrawPublication = vi.fn(async () => {
      published = null;
      return { ok: true as const };
    });
    const result = await reconcileTeamCredentialDirectMaterial({
      shareAdmission: plainShareAdmission(),
      teamId: 'team', resourceId: 'resource', sourceMemberKey,
      fetchPreparation: async () => page,
      resolveSourceSnapshot: async () => {
        if (failure === 'transient_http_503') {
          throw new axios.AxiosError('Service Unavailable', 'ERR_BAD_RESPONSE', undefined, undefined, {
            status: 503, statusText: 'Service Unavailable', headers: {}, config: {} as never, data: {},
          });
        }
        if (failure === 'transient_network_error') {
          throw new axios.AxiosError('connect ECONNRESET', 'ECONNRESET');
        }
        throw new QualifiedConnectedAccountMaterialError(failure, `Local failure: ${failure}`);
      },
      upsert: async ({ items }) => storedBatch({ items }),
      withdrawPublication,
    });
    expect(result).toEqual({ ok: false, reason: 'source_unavailable', prepared: 0 });
    expect(withdrawPublication).not.toHaveBeenCalled();
    expect(published).toBe('source-v1');
  });

  it.each([
    { deployment: 'own Home', refused: false },
    { deployment: 'Cloud', refused: true },
  ])('publishes the next recipient page on $deployment', async ({ refused }) => {
    const homeServerIdentityId = 'srv_team_direct';
    const { census } = await createTeamCredentialDirectMaterialRecipientFixture({ homeServerIdentityId, recipientAccountId: 'b' });
    const firstPage = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
        homeServerIdentityId, teamId: 'team', resourceId: 'resource', resourceRevision: 4,
        source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId, connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
        sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion: 'source-v1',
        recipients: [{ recipientAccountId: 'a', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null, expectedStoredSourceVersion: null, storedTupleCurrent: false }],
        nextCursor: 'next',
      });
    const secondPage = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
        homeServerIdentityId, teamId: 'team', resourceId: 'resource', resourceRevision: 4,
        source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId, connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
        sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion: refused ? 'source-v1' : 'source-v2',
        recipients: [{ ...census, expectedStoredSourceVersion: 'source-v1', storedTupleCurrent: false }],
        nextCursor: null,
      });
    const fetchPreparation = vi.fn(async (input: Readonly<{
      teamId: string;
      resourceId: string;
      sourceMemberKey: string;
      cursor?: string;
      signal?: AbortSignal;
    }>) => (
      input.cursor === 'next' ? secondPage : firstPage
    ));
    const upsert = vi.fn(async (body: TeamCredentialDirectMaterialUpsertRequestV1) => {
      const first = body.items[0]!;
      if (!refused || first.recipientMode === 'e2ee') return storedBatch(body);
      return { results: [{
        status: 'unavailable' as const,
        recipientAccountId: first.recipientAccountId,
        sourceMemberKey: first.sourceMemberKey,
        reason: 'broker_operation_unavailable' as const,
      }] };
    });
    const withdrawPublication = vi.fn(async () => ({ ok: true }));

    await expect(reconcileTeamCredentialDirectMaterial({
      shareAdmission: plainShareAdmission(),
      teamId: 'team', resourceId: 'resource', sourceMemberKey,
      fetchPreparation,
      resolveSourceSnapshot: vi.fn(async () => sourceSnapshot),
      upsert,
      withdrawPublication,
    })).resolves.toEqual(refused
      ? { ok: false, reason: 'broker_operation_unavailable', prepared: 1 }
      : { ok: true, prepared: 2 });

    expect(fetchPreparation).toHaveBeenNthCalledWith(1, expect.objectContaining({ cursor: undefined }));
    expect(fetchPreparation).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'next' }));
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(upsert.mock.calls.map(([body]) => body.items[0]?.expectedPublishedSourceVersion)).toEqual(['source-v1', refused ? 'source-v1' : 'source-v2']);
    expect(upsert.mock.calls[1]?.[0].items[0]?.stored.t).toBe('encrypted-other');
    expect(withdrawPublication).not.toHaveBeenCalled();
  });

  it('counts a stored recipient even when the same batch refuses another recipient', async () => {
    let publishedSourceVersion: string | null = null;
    const page = () => TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
      homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 4,
      source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId, connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
      sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion,
      recipients: [
        { recipientAccountId: 'a', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null, expectedStoredSourceVersion: null, storedTupleCurrent: false },
        { recipientAccountId: 'b', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null, expectedStoredSourceVersion: null, storedTupleCurrent: false },
      ],
      nextCursor: null,
    });
    const upsert = vi.fn(async (body: TeamCredentialDirectMaterialUpsertRequestV1) => {
      const [first, second] = storedBatch(body).results;
      publishedSourceVersion = second!.sourceVersion;
      return { results: [{ status: 'unavailable' as const, recipientAccountId: first!.recipientAccountId,
        sourceMemberKey: first!.sourceMemberKey, reason: 'recipient_binding_changed' as const }, second!] };
    });
    const withdrawPublication = vi.fn(async () => ({ ok: true }));

    await expect(reconcileTeamCredentialDirectMaterial({
      shareAdmission: plainShareAdmission(),
      teamId: 'team', resourceId: 'resource', sourceMemberKey,
      fetchPreparation: vi.fn(async () => page()),
      resolveSourceSnapshot: vi.fn(async () => sourceSnapshot),
      upsert,
      withdrawPublication,
    })).resolves.toEqual({ ok: false, reason: 'recipient_binding_changed', prepared: 1 });
    expect(upsert.mock.calls.map(([body]) => body.items.map(item => item.expectedPublishedSourceVersion))).toEqual([[null, null]]);
    expect(withdrawPublication).not.toHaveBeenCalled();
  });

  // Child 06 L10D-R13: preparation reconciles only missing or stale tuples.
  // Rewriting a tuple the Home already reports current for the snapshot's own
  // source version would publish a Team change that restarts this reconciler.
  it('prepares only recipients whose stored tuple is missing or stale for the current source version', async () => {
    const page = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
      homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 4,
      source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId, connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
      sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion: 'source-v2',
      recipients: [
        { recipientAccountId: 'current', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null, expectedStoredSourceVersion: 'source-v2', storedTupleCurrent: true },
        { recipientAccountId: 'rekeyed', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null, expectedStoredSourceVersion: 'source-v2', storedTupleCurrent: false },
        { recipientAccountId: 'missing', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null, recipientContentPublicKey: null, expectedStoredSourceVersion: null, storedTupleCurrent: false },
      ],
      nextCursor: null,
    });
    const upsert = vi.fn(async (body: TeamCredentialDirectMaterialUpsertRequestV1) => storedBatch(body));

    await expect(reconcileTeamCredentialDirectMaterial({
      shareAdmission: plainShareAdmission(),
      teamId: 'team', resourceId: 'resource', sourceMemberKey,
      fetchPreparation: vi.fn(async () => page),
      resolveSourceSnapshot: vi.fn(async () => sourceSnapshot),
      upsert,
      withdrawPublication: async () => ({ ok: true }),
    })).resolves.toEqual({ ok: true, prepared: 2 });
    expect(upsert.mock.calls.flatMap(([body]) => body.items.map(item => item.recipientAccountId))).toEqual(['rekeyed', 'missing']);

    // The same Home-current tuple needs repair once the source changes.
    let published = 'source-v2';
    const rotatedUpsert = vi.fn(async (body: TeamCredentialDirectMaterialUpsertRequestV1) => {
      published = body.items[0]!.sourceVersion;
      return storedBatch(body);
    });
    await expect(reconcileTeamCredentialDirectMaterial({
      shareAdmission: plainShareAdmission(),
      teamId: 'team', resourceId: 'resource', sourceMemberKey,
      fetchPreparation: vi.fn(async () => ({ ...page, publishedSourceVersion: published })),
      resolveSourceSnapshot: vi.fn(async () => ({
        ...sourceSnapshot,
        currentness: { ...sourceSnapshot.currentness, sourceVersion: 'source-v3' },
      })),
      upsert: rotatedUpsert,
      withdrawPublication: async () => ({ ok: true }),
    })).resolves.toEqual({ ok: true, prepared: 3 });
    expect(rotatedUpsert.mock.calls.flatMap(([body]) => body.items.map(item => item.recipientAccountId))).toEqual(['current', 'rekeyed', 'missing']);
  });

  it('fails closed when the preparation source member differs from the canonical snapshot', async () => {
    const upsert = vi.fn();
    await expect(reconcileTeamCredentialDirectMaterial({
      shareAdmission: plainShareAdmission(),
      teamId: 'team', resourceId: 'resource', sourceMemberKey: 'member',
      fetchPreparation: vi.fn(async () => TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
        homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 1,
        source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId, connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
        sourceMember: { ...sourceMember, credentialSlotId: 'other' }, sourceCredentialIncarnation: null, publishedSourceVersion: null,
        recipients: [], nextCursor: null,
      })),
      resolveSourceSnapshot: vi.fn(async () => sourceSnapshot),
      upsert,
      withdrawPublication: async () => ({ ok: true }),
    })).resolves.toEqual({ ok: false, reason: 'source_changed', prepared: 0 });
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe('direct delivery of an account its owner shared', () => {
  const page = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
    homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 4,
    source: { v: 1, kind: 'provider_connection', connectionId: sourceMember.connectionId,
      connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:test'), credentialSlotId: 'apiKey' },
    sourceMember, sourceCredentialIncarnation: null, publishedSourceVersion: 'published',
    recipients: [{ recipientAccountId: 'member', recipientMode: 'plain', recipientContentPublicKeyFingerprint: null,
      recipientContentPublicKey: null, expectedStoredSourceVersion: null, storedTupleCurrent: false }], nextCursor: null,
  });
  const shared = (overrides: Partial<Parameters<typeof shareEntry>[0]> = {}) =>
    shareEntry({ teamId: 'team', resourceId: 'resource', source: page.source, routes: ['direct'], ...overrides });
  const deliver = async (shareAdmission: Parameters<typeof reconcileTeamCredentialDirectMaterial>[0]['shareAdmission']) => {
    const resolveSourceSnapshot = vi.fn(async () => sourceSnapshot);
    const upsert = vi.fn(async (body: TeamCredentialDirectMaterialUpsertRequestV1) => storedBatch(body));
    const withdrawPublication = vi.fn(async () => ({ ok: true }));
    const result = await reconcileTeamCredentialDirectMaterial({ teamId: 'team', resourceId: 'resource', sourceMemberKey,
      shareAdmission, fetchPreparation: async () => page, resolveSourceSnapshot, upsert, withdrawPublication });
    return { result, opened: resolveSourceSnapshot.mock.calls.length, sent: upsert.mock.calls.length,
      withdrawn: withdrawPublication.mock.calls.length };
  };

  it.each([
    ['nobody shared it', []],
    ['only the broker was allowed', [shared({ routes: ['brokered'] })]],
    ['it was shared with another Team', [shared({ teamId: 'other-team' })]],
    ['another key slot was shared', [shared({ source: { ...page.source, credentialSlotId: 'other' } as typeof page.source })]],
  ])('opens nothing and withdraws the copy when %s', async (_name, entries) => {
    expect(await deliver(recordedShareAdmission(entries))).toEqual({
      result: { ok: false, reason: 'share_again_required', prepared: 0 }, opened: 0, sent: 0, withdrawn: 1 });
  });

  it('sends a readable copy only when its owner turned that on', async () => {
    expect(await deliver(recordedShareAdmission([shared()]))).toMatchObject({
      result: { ok: false, reason: 'unencrypted_recipient_not_shared' }, sent: 0, withdrawn: 0 });
    expect(await deliver(recordedShareAdmission([shared({ unencryptedRecipients: true })]))).toMatchObject({
      result: { ok: true, prepared: 1 }, sent: 1 });
  });

  it.each(['source-v2', 'source-v1'])('withdraws a readable copy (%s) its owner turned off and seals the other members again', async plainVersion => {
    const homeServerIdentityId = 'srv_team_direct';
    const { census } = await createTeamCredentialDirectMaterialRecipientFixture({ homeServerIdentityId, recipientAccountId: 'sealed-member' });
    const version = sourceSnapshot.currentness.sourceVersion;
    let published: string | null = version;
    const stored = new Map([['member', plainVersion], ['sealed-member', version]]);
    const withdrawPublication = vi.fn(async () => { published = null; stored.clear(); return { ok: true }; });
    const reconcile = () => reconcileTeamCredentialDirectMaterial({ teamId: 'team', resourceId: 'resource', sourceMemberKey,
      shareAdmission: recordedShareAdmission([shared()]), resolveSourceSnapshot: async () => sourceSnapshot, withdrawPublication,
      fetchPreparation: async () => TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({ ...page, homeServerIdentityId, publishedSourceVersion: published,
        recipients: [page.recipients[0], census].map(recipient => { const expectedStoredSourceVersion = stored.get(recipient!.recipientAccountId) ?? null;
          return { ...recipient, expectedStoredSourceVersion, storedTupleCurrent: published !== null && expectedStoredSourceVersion === published }; }) }),
      upsert: async body => { published = version; body.items.forEach(item => stored.set(item.recipientAccountId, version)); return storedBatch(body); } });
    await expect(reconcile()).resolves.toEqual({ ok: false, reason: 'unencrypted_recipient_not_shared', prepared: 1 });
    expect([...stored.keys()]).toEqual(['sealed-member']);
    await expect(reconcile()).resolves.toEqual({ ok: false, reason: 'unencrypted_recipient_not_shared', prepared: 0 });
    expect(withdrawPublication).toHaveBeenCalledTimes(1);
  });

  it('keeps delivered copies while the record cannot be read', async () => {
    const { TeamCredentialShareRecordUnavailableError } = await import('@/providers/broker/teamCredentialShareAdmission');
    expect(await deliver({ admit: async () => { throw new TeamCredentialShareRecordUnavailableError(new Error('offline')); } }))
      .toEqual({ result: { ok: false, reason: 'share_record_unavailable', prepared: 0 }, opened: 0, sent: 0, withdrawn: 0 });
  });
});
