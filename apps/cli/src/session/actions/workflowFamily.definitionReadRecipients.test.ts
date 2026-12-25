import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import { shareArtifactWithV1 } from '@happier-dev/protocol/actions/executor/artifactShares';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { encodeBase64 } from '@/api/encryption';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { editItemShares } from '@/api/client/readShareRecord';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createArtifactOwnerRecipientFixture, createKeepingArtifactHome } from '@/api/artifacts/accountArtifactStore.testkit';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createCliWorkflowFamily, type CliWorkflowFamilyHost } from './workflowFamily';
import type { CliWorkflowRunStorage } from './workflowRunStorage';

function makeJwt(accountId: string): string {
  const payload = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
  return `header.${payload}.signature`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('workflowFamily passive workflow definition readback recipient preparation', () => {
  it('skips GET /v1/artifacts/:id/access/recipients on passive workflow.definition.get and exact list while preserving sharing/repair preparation', async () => {
    const accountId = 'acct-wf-e2ee';
    const recipientAccountId = 'acct-wf-recipient';
    const token = makeJwt(accountId);
    const serverId = 'srv_wf_e2ee';
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const recipientSigning = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(11));
    const recipientKeyPair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(12));
    // The recipient's current key is its Home-signed X-Wing recipient.
    const signedRecipient = await createArtifactOwnerRecipientFixture({ homeId: serverId, accountId: recipientAccountId,
      accountSecret: new Uint8Array(32).fill(12) });
    const recipientFingerprint = projectVerifiedOtherResourceRecipientV1(signedRecipient.signedXWingRecipient.binding).bindingFingerprint;
    const credentials = {
      token,
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
    };

    const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, serverId);
    const storedRows = new Map<string, Record<string, unknown>>();
    const accountRecords = createKeepingArtifactHome(accountId, {});
    const recipientCensusPaths: string[] = [];
    const keyEnvelopeCommits: unknown[] = [];

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const target = new URL(String(url));
      const path = target.pathname;
      if (path.startsWith('/v1/kv')) return accountRecords.handleKv('GET', path, undefined);
      if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return { status: 200, data: sealCurrentness };
      if (path === '/v1/account/encryption') {
        return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      }
      if (path.endsWith('/access/recipients')) {
        recipientCensusPaths.push(path);
        const artifactId = path.split('/').at(-3)!;
        const row = storedRows.get(artifactId);
        if (!row) return { status: 404, data: {} };
        return {
          status: 200,
          data: {
            artifactId,
            ownerAccountId: accountId,
            access: 'owner',
            encryptionMode: 'e2ee',
            dataEncryptionKey: row.dataEncryptionKey,
            callerDataEncryptionKey: row.dataEncryptionKey,
            ...(typeof row.provenanceDataEncryptionKey === 'string'
              ? {
                  provenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
                  callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
                }
              : {}),
            recipients: [
              {
                recipientAccountId,
                ...signedRecipient,
                contentPublicKeyFingerprint: recipientFingerprint,
                encryptedDataKey: null,
                recipientContentPublicKeyFingerprint: null,
                contentKey: {
                  status: 'available',
                  accountSigningPublicKey: Buffer.from(recipientSigning.publicKey).toString('hex'),
                  contentPublicKey: encodeBase64(recipientKeyPair.publicKey, 'base64'),
                  contentPublicKeySignature: encodeBase64(
                    signAccountContentKeyBindingV1({
                      accountSigningSecretKey: recipientSigning.secretKey,
                      contentPublicKey: recipientKeyPair.publicKey,
                    }),
                    'base64',
                  ),
                },
              },
            ],
          },
        };
      }
      if (path.startsWith('/v1/artifacts/')) {
        const artifactId = decodeURIComponent(path.slice('/v1/artifacts/'.length));
        const row = storedRows.get(artifactId);
        return row ? { status: 200, data: row } : { status: 404, data: {} };
      }
      return { status: 404, data: {} };
    });

    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const target = new URL(String(url));
      const path = target.pathname;
      if (path.startsWith('/v1/kv')) return accountRecords.handleKv('POST', path, body);
      if (path === '/v1/artifacts') {
        const payload = body as Record<string, unknown>;
        const id = String(payload.id);
        const row = {
          id,
          ownerAccountId: accountId,
          access: 'owner',
          publicAudience: 'none',
          encryptionMode: 'e2ee',
          header: payload.header,
          body: payload.body,
          dataEncryptionKey: payload.dataEncryptionKey,
          ...(typeof payload.provenance === 'string' ? { provenance: payload.provenance } : {}),
          ...(typeof payload.provenanceDataEncryptionKey === 'string'
            ? { provenanceDataEncryptionKey: payload.provenanceDataEncryptionKey }
            : {}),
          headerVersion: 1,
          bodyVersion: 1,
          seq: 1,
          createdAt: 1,
          updatedAt: 1,
        };
        storedRows.set(id, row);
        return { status: 200, data: { id, success: true, headerVersion: 1, bodyVersion: 1 } };
      }
      if (path.endsWith('/access/key-envelopes')) {
        keyEnvelopeCommits.push(body);
        return {
          status: 200,
          data: {
            appliedRecipientAccountIds: [recipientAccountId],
            skippedRecipientAccountIds: [],
          },
        };
      }
      return { status: 404, data: {} };
    });

    const enabledFeatures = {
      status: 'ready' as const,
      features: {
        features: {
          workflows: { enabled: true },
          automations: { enabled: true },
          artifacts: { queryHints: { enabled: false } },
        },
        capabilities: {
          serverIdentity: { serverId },
        },
      },
    };

    const roleArtifactStore = createCredentialedAccountArtifactStore(credentials, {
      serverIdentityId: serverId,
      resolveServerFeaturesSnapshot: () => enabledFeatures as never,
    });

    const unused = (name: string) => () => {
      throw new Error(`unexpected_call:${name}`);
    };

    const host: CliWorkflowFamilyHost = {
      readLocalActionSpec: unused('readLocalActionSpec'),
      deploymentAction: unused('deploymentAction'),
      executeFilesystem: unused('executeFilesystem'),
      roleArtifactStore,
      readRoleSources: unused('readRoleSources'),
      projectHomeId: serverId,
      actionHomeId: serverId,
      callMachineAction: unused('callMachineAction'),
      sessionList: unused('sessionList'),
      approvalsStore: null,
      readCurrentSessionMetadata: async () => null,
      resolveAgentStartContext: unused('resolveAgentStartContext'),
      isSameActionHomeId: (id: string) => id === serverId,
      resolveServerRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
      resolveCurrentSessionValue: async () => null,
      resolveProjectHomeIdentity: async () => serverId,
      readServerFeaturesSnapshot: async () => enabledFeatures as never,
      resolveActionCallerSession: async () => null,
      resolveSessionAgentIdentity: async () => undefined,
      invokeSessionPullRequestBinding: unused('invokeSessionPullRequestBinding'),
      resolveTransportForSession: unused('resolveTransportForSession'),
      readTransportSessionOwnerMetadata: unused('readTransportSessionOwnerMetadata'),
      callSessionRpcForTransport: unused('callSessionRpcForTransport'),
      callDetachedExecutionRunRpc: unused('callDetachedExecutionRunRpc'),
      accountCallerContext: context => context,
      callerSessionResolution: unused('callerSessionResolution'),
      normalizeStringValue: value => (typeof value === 'string' && value.trim() ? value.trim() : null),
      readExecutionRunTransportMachineId: () => null,
    };

    const runStorage: CliWorkflowRunStorage = {
      workflowRunServerHttpBaseUrl: 'https://home.example',
      createWorkflowRunStorage: () => ({} as never),
      workflowRunStorage: { execute: unused('workflowRunStorage') },
    };

    const family = createCliWorkflowFamily(
      {
        token,
        credentials,
        serverId,
        serverIdentityId: serverId,
        serverHttpBaseUrl: 'https://home.example',
        sessionId: 'cli-global',
        mode: 'e2ee',
        ctx: null,
      },
      host,
      runStorage,
    );

    const context = {
      surface: 'cli' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
      runtimeAccountId: accountId,
    };

    const created = await family.workflowActionPort({
      actionId: 'workflow.definition.create',
      input: {
        definitionId,
        metadata: { title: 'Passive Readback Check' },
        definition: {
          version: 1,
          blocks: [
            { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } },
          ],
        },
      },
      context,
    });
    expect(created, JSON.stringify(created)).not.toHaveProperty('ok', false);
    expect(recipientCensusPaths).toHaveLength(0);

    const fetched = await family.workflowActionPort({
      actionId: 'workflow.definition.get',
      input: { definitionId },
      context,
    });
    expect(fetched, JSON.stringify(fetched)).not.toHaveProperty('ok', false);
    expect(fetched).toMatchObject({
      definitionId,
      revision: { headerVersion: 1, bodyVersion: 1 },
      metadata: { title: 'Passive Readback Check' },
    });
    // Passive workflow.definition.get must not trigger GET /v1/artifacts/:id/access/recipients.
    expect(recipientCensusPaths).toHaveLength(0);
    expect(keyEnvelopeCommits).toHaveLength(0);

    const listed = await family.workflowActionPort({
      actionId: 'workflow.definition.list',
      input: { definitionId },
      context,
    });
    expect(listed, JSON.stringify(listed)).not.toHaveProperty('ok', false);
    expect(listed).toMatchObject({
      definitions: [expect.objectContaining({ definitionId, contentStatus: 'available' })],
    });
    // Exact workflow.definition.list readback must also stay passive.
    expect(recipientCensusPaths).toHaveLength(0);
    expect(keyEnvelopeCommits).toHaveLength(0);

    // The owner's record names the recipient.
    await editItemShares({ credentials, serverBaseUrl: resolveServerHttpBaseUrl() }, 'artifact',
      document => shareArtifactWithV1(document, definitionId, { kind: 'account', accountId: recipientAccountId }));
    // Sharing / recipient repair still goes through roleArtifactStore and delivers envelopes.
    const openedForSharing = await roleArtifactStore.read(definitionId);
    expect(openedForSharing?.artifactId).toBe(definitionId);
    expect(recipientCensusPaths).toEqual([`/v1/artifacts/${definitionId}/access/recipients`]);
    expect(keyEnvelopeCommits).toHaveLength(1);
  });
});
