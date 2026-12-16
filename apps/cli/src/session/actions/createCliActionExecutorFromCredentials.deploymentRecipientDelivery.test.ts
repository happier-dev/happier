import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ArtifactRecipientKeyEnvelopeCommitInputV1Schema,
  type ArtifactHttpReadV1,
  type ArtifactRecipientKeyEnvelopeInputV1,
} from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { readTelemetryCollectorKeyPinsV1 } from '@happier-dev/deployments/telemetry';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { encodeBase64, encryptWithDataKey, libsodiumEncryptForPublicKey, libsodiumPublicKeyFromSecretKey } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

const dispatchOriginalAccountActionMock = vi.hoisted(() => vi.fn());
vi.mock('@/api/externalActionExecutionAuthorization', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/externalActionExecutionAuthorization')>();
  return {
    ...actual,
    dispatchOriginalAccountAction: (...args: unknown[]) => dispatchOriginalAccountActionMock(...args),
  };
});

afterEach(() => {
  dispatchOriginalAccountActionMock.mockReset();
  vi.restoreAllMocks();
});

async function createE2eeAccount(accountId: string, homeId: string, mode: 'dataKey' | 'legacy' = 'dataKey') {
  const secret = new Uint8Array(randomBytes(32));
  const publicKey = libsodiumPublicKeyFromSecretKey(secret);
  const token = `e30.${Buffer.from(
    JSON.stringify({
      sub: accountId,
      tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' },
    }),
  ).toString('base64url')}.signature`;
  const credentials = {
    token,
    encryption:
      mode === 'legacy'
        ? { type: 'legacy' as const, secret }
        : { type: 'dataKey' as const, machineKey: secret, publicKey, contentRoot: secret },
    credentialProvenance: 'stored_session' as const,
  };
  const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId,
    accountId,
    recoverySecret: secret,
    randomBytes: (length) => new Uint8Array(randomBytes(length)),
  });
  return {
    accountId,
    token,
    credentials,
    secret,
    publicKey,
    signedXWingRecipient,
    store: createAccountArtifactStore({
      credentials,
      serverIdentityId: homeId,
      getAccountEncryptionMode: async () => 'e2ee',
    }),
  };
}

describe('createCliActionExecutorFromCredentials original CLI deployment recipient delivery', () => {
  it.each([
    'deployments.environments.update',
    'deployments.bindings.set',
  ] as const)(
    'delivers E2EE Team View recipient key envelopes after Machine-dispatched %s rotates Environment contentArtifactId',
    async (actionId) => {
      await withConfiguredDaemonTestHome(
        {
          prefix: 'happier-cli-recipient-delivery-',
          env: {
            HAPPIER_SERVER_URL: 'https://home.test',
            HAPPIER_WEBAPP_URL: 'https://home.test',
          },
        },
        async () => {
          const serverId = 'srv_home';
          const owner = await createE2eeAccount('owner', serverId, 'dataKey');
          const member = await createE2eeAccount('member', serverId, 'legacy');
          const environmentId = 'env-a';
          const rotatedArtifactId = '22222222-2222-4222-8222-222222222222';
          const sampleDetail = createDeploymentEnvironmentDetailV1();

          const artifactsById = new Map<string, ArtifactHttpReadV1>();
          const envelopesByArtifact = new Map<
            string,
            Map<string, ArtifactRecipientKeyEnvelopeInputV1>
          >();

          const accountFrom = (config?: { headers?: unknown }) => {
            const headers = config?.headers;
            const auth =
              headers && typeof headers === 'object'
                ? Reflect.get(headers, 'Authorization')
                : undefined;
            if (auth === `Bearer ${owner.token}`) return 'owner';
            if (auth === `Bearer ${member.token}`) return 'member';
            return 'outsider';
          };

          const currentHeader = () =>
            createDeploymentEnvironmentHeaderV1({
              id: environmentId,
              serverId,
              revision: 16,
              controllerMachineId: 'machine-1',
              contentArtifactId: rotatedArtifactId,
              contentHeaderVersion: 1,
              contentBodyVersion: 1,
            });

          const httpLog: string[] = [];
          // HTTP storage is the only mocked boundary; real E2EE sealing, census, and opening run.
          vi.spyOn(axios, 'get').mockImplementation(async (rawUrl, config) => {
            const path = new URL(String(rawUrl)).pathname;
            httpLog.push(`GET ${path}`);
            const actor = accountFrom(config);
            if (path === '/v1/account/encryption') {
              return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            }
            if (path === '/v1/account/encryption/currentness') {
              const acct = actor === 'owner' ? owner : member;
              return {
                status: 200,
                data: {
                  mode: 'e2ee',
                  version: 1,
                  signingKeyFingerprint: null,
                  contentKeyFingerprint: computeContentPublicKeyFingerprint(acct.publicKey),
                  updatedAt: 1,
                },
              };
            }
            if (path === `/v1/artifacts/${rotatedArtifactId}/access/recipients`) {
              const stored = artifactsById.get(rotatedArtifactId);
              if (!stored || actor !== 'owner') {
                return { status: 404, data: { error: 'artifact_not_found' } };
              }
              const envMap = envelopesByArtifact.get(rotatedArtifactId) ?? new Map();
              const memberEnvelope = envMap.get('member');
              return {
                status: 200,
                data: {
                  artifactId: rotatedArtifactId,
                  ownerAccountId: 'owner',
                  access: 'owner',
                  encryptionMode: 'e2ee',
                  dataEncryptionKey: stored.dataEncryptionKey,
                  callerDataEncryptionKey: stored.dataEncryptionKey,
                  recipients: [
                    {
                      recipientAccountId: 'member',
                      contentPublicKeyFingerprint:
                        projectVerifiedOtherResourceRecipientV1(
                          member.signedXWingRecipient.binding,
                        ).bindingFingerprint,
                      contentKey: {
                        status: 'unavailable',
                        reason: 'encryption_setup_required',
                      },
                      recipientEd25519Pk: member.signedXWingRecipient.binding.ed25519Pk,
                      signedXWingRecipient: member.signedXWingRecipient,
                      encryptedDataKey: memberEnvelope?.encryptedDataKey ?? null,
                      recipientContentPublicKeyFingerprint:
                        memberEnvelope?.recipientContentPublicKeyFingerprint ?? null,
                    },
                  ],
                },
              };
            }
            if (path === `/v1/artifacts/${rotatedArtifactId}`) {
              const stored = artifactsById.get(rotatedArtifactId);
              if (!stored) return { status: 404, data: { error: 'artifact_not_found' } };
              if (actor === 'owner') return { status: 200, data: stored };
              const memberEnvelope = envelopesByArtifact.get(rotatedArtifactId)?.get('member');
              if (actor === 'member' && memberEnvelope) {
                return {
                  status: 200,
                  data: {
                    ...stored,
                    access: 'view',
                    dataEncryptionKey: memberEnvelope.encryptedDataKey,
                  },
                };
              }
              return { status: 404, data: { error: 'artifact_not_found' } };
            }
            return { status: 404, data: { error: 'not_found' } };
          });

          vi.spyOn(axios, 'post').mockImplementation(async (rawUrl, rawBody, config) => {
            const path = new URL(String(rawUrl)).pathname;
            httpLog.push(`POST ${path}`);
            const actor = accountFrom(config);
            if (path === '/v1/artifacts') {
              const body = rawBody as Record<string, unknown>;
              const id = String(body.id);
              artifactsById.set(id, {
                id,
                ownerAccountId: actor,
                access: 'owner',
                publicAudience: 'none',
                encryptionMode: 'e2ee',
                header: String(body.header),
                body: String(body.body),
                headerVersion: 1,
                bodyVersion: 1,
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                dataEncryptionKey: String(body.dataEncryptionKey),
              });
              return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
            }
            if (path === `/v1/artifacts/${rotatedArtifactId}/access/key-envelopes`) {
              const parsed = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse(rawBody);
              const envMap = envelopesByArtifact.get(rotatedArtifactId) ?? new Map();
              for (const envelope of parsed.recipientKeyEnvelopes) {
                envMap.set(envelope.recipientAccountId, envelope);
              }
              envelopesByArtifact.set(rotatedArtifactId, envMap);
              return {
                status: 200,
                data: {
                  appliedRecipientAccountIds: parsed.recipientKeyEnvelopes.map(
                    (e) => e.recipientAccountId,
                  ),
                  skippedRecipientAccountIds: [],
                },
              };
            }
            return { status: 404, data: { error: 'not_found' } };
          });

          vi.spyOn(axios, 'request').mockImplementation(async (config) => {
            const path = new URL(String(config.url)).pathname;
            httpLog.push(`${String(config.method ?? 'GET').toUpperCase()} ${path}`);
            if (path === `/v1/deployments/environments/${environmentId}`) {
              return {
                status: 200,
                headers: {},
                data: { ok: true, environment: currentHeader(), targetLinks: [] },
              };
            }
            return { status: 404, headers: {}, data: { error: 'not_found' } };
          });

          // Simulate the remote controller Machine rotating Environment A's E2EE Artifact.
          dispatchOriginalAccountActionMock.mockImplementation(async () => {
            httpLog.push(`DISPATCH ${actionId}`);
            const dataKey = new Uint8Array(randomBytes(32));
            const sealedForOwner = libsodiumEncryptForPublicKey(dataKey, owner.publicKey);
            const ownerDataKeyBundle = new Uint8Array(1 + sealedForOwner.length);
            ownerDataKeyBundle[0] = 0;
            ownerDataKeyBundle.set(sealedForOwner, 1);
            artifactsById.set(rotatedArtifactId, {
              id: rotatedArtifactId,
              ownerAccountId: 'owner',
              access: 'owner',
              publicAudience: 'none',
              encryptionMode: 'e2ee',
              header: encodeBase64(
                encryptWithDataKey(
                  { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Env A' },
                  dataKey,
                ),
              ),
              body: encodeBase64(
                encryptWithDataKey({ body: JSON.stringify(sampleDetail.content) }, dataKey),
              ),
              headerVersion: 1,
              bodyVersion: 1,
              seq: 1,
              createdAt: 1,
              updatedAt: 1,
              dataEncryptionKey: encodeBase64(ownerDataKeyBundle),
            });
            return {
              ok: true as const,
              result: { ok: true as const, environmentId, revision: 16 },
            };
          });

          const executor = createCliActionExecutorFromCredentials({
            credentials: owner.credentials,
            externalActionClient: true,
            serverId: configuration.activeServerId,
            serverIdentityId: serverId,
            serverApiUrl: 'https://home.test',
            actionsSettingsProvider: createActionSettingsProvider({
              accountSettings: accountSettingsParse({}),
            }),
          });

          const input =
            actionId === 'deployments.environments.update'
              ? {
                  serverId,
                  environmentId,
                  expectedRevision: 15,
                  contentArtifactId: '11111111-1111-4111-8111-111111111111',
                  contentHeaderVersion: 1,
                  contentBodyVersion: 1,
                  patch: {
                    definition: {
                      from: 'compose' as const,
                      document: 'services:\n  app:\n    image: nginx:alpine\n',
                      profiles: [],
                      services: [],
                    },
                  },
                }
              : {
                  serverId,
                  environmentId,
                  expectedRevision: 15,
                  set: [],
                  remove: [],
                };

          const executed = await executor.execute(actionId, input, {
            surface: 'cli',
            externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
            actionRequestId: `req-${actionId}`,
          });
          expect(executed).toEqual({
            ok: true,
            result: { ok: true, environmentId, revision: 16 },
          });

          // The E2EE Team View member must now have an ArtifactKeyEnvelope for rotatedArtifactId,
          // pass listEnvironments header filtering, and open collector key pins cleanly.
          expect(envelopesByArtifact.get(rotatedArtifactId)?.has('member'), JSON.stringify(httpLog)).toBe(true);

          const pins = await runWithServerHttpBaseUrl('https://home.test', () =>
            readTelemetryCollectorKeyPinsV1([environmentId], {
              listEnvironments: async () =>
                envelopesByArtifact.get(rotatedArtifactId)?.has('member')
                  ? [currentHeader()]
                  : [],
              readArtifacts: async (ids) =>
                Promise.all(
                  ids.map((id) =>
                    member.store.read(id, {
                      prepareRecipients: false,
                      includeSharedAudience: false,
                    }),
                  ),
                ),
            }),
          );
          expect(pins).toEqual([{ environmentId }]);
        },
      );
    },
  );
});
