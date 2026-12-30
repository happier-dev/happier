import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ArtifactRecipientKeyEnvelopeCommitInputV1Schema,
  type ArtifactHttpReadV1,
  type ArtifactRecipientKeyEnvelopeInputV1,
} from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectSourceShareIdV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { shareArtifactWithV1 } from '@happier-dev/protocol/actions/executor/artifactShares';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import {
  DeploymentBindingsSetStorageInputV1Schema,
  DeploymentEnvironmentUpdateStorageInputV1Schema,
} from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import * as deploymentsModule from '@happier-dev/deployments';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { readTelemetryCollectorKeyPinsV1 } from '@happier-dev/deployments/telemetry';
import * as accountArtifactStoreModule from '@/api/artifacts/accountArtifactStore';
import { createAccountArtifactStore, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createKeepingArtifactHome } from '@/api/artifacts/accountArtifactStore.testkit';
import { editItemShares } from '@/api/client/readShareRecord';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createDaemonDeploymentActionDeps } from '@/deployments/createDaemonDeploymentActionDeps';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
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
  const publicKey = mode === 'legacy' ? deriveBoxPublicKeyFromSeed(secret) : x25519.getPublicKey(secret);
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
        : {
            type: 'dataKey' as const,
            machineKey: secret,
            publicKey,
            contentRoot: deriveAccountContentRootV2(secret),
          },
    credentialProvenance: 'stored_session' as const,
  };
  const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId,
    accountId,
    recoverySecret: secret,
    randomBytes: (length) => new Uint8Array(randomBytes(length)),
  });
  const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, homeId);
  return {
    accountId,
    token,
    credentials,
    secret,
    publicKey,
    signedXWingRecipient,
    sealCurrentness,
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
    'delivers E2EE Team View recipient key envelopes after real Machine-dispatched %s rotates Environment contentArtifactId and keeps foreign readers refused',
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
          const machineId = 'machine-1';
          const installationId = 'installation-1';
          const owner = await createE2eeAccount('owner', serverId, 'dataKey');
          const member = await createE2eeAccount('member', serverId, 'legacy');
          const outsider = await createE2eeAccount('outsider', serverId, 'dataKey');
          const environmentId = 'env-a';
          const initialArtifactId = '11111111-1111-4111-8111-111111111111';
          const sampleDetail = createDeploymentEnvironmentDetailV1();
          const initialContent = {
            ...sampleDetail.content,
            ingress: undefined,
          };

          const initialResource = await createResourceDataKey({
            suite: 'legacy',
            purpose: 'artifact',
            credentials: owner.credentials,
            mode: 'e2ee',
          });
          if (initialResource.mode !== 'e2ee') throw new Error('Expected e2ee initial resource key');

          const artifactsById = new Map<string, ArtifactHttpReadV1>([
            [
              initialArtifactId,
              {
                id: initialArtifactId,
                ownerAccountId: 'owner',
                access: 'owner',
                publicAudience: 'none',
                encryptionMode: 'e2ee',
                header: encodeBase64(
                  encryptWithDataKey(
                    { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: initialContent.name },
                    initialResource.dataKey,
                  ),
                ),
                body: encodeBase64(
                  encryptWithDataKey({ body: JSON.stringify(initialContent) }, initialResource.dataKey),
                ),
                headerVersion: 1,
                bodyVersion: 1,
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                dataEncryptionKey: initialResource.dataEncryptionKey,
              },
            ],
          ]);
          const envelopesByArtifact = new Map<
            string,
            Map<string, ArtifactRecipientKeyEnvelopeInputV1>
          >();

          let currentRevision = 15;
          let currentContentArtifactId = initialArtifactId;
          let currentHeaderVersion = 1;
          let currentBodyVersion = 1;
          const createdArtifactIds: string[] = [];

          const currentHeader = () =>
            createDeploymentEnvironmentHeaderV1({
              id: environmentId,
              serverId,
              revision: currentRevision,
              controllerMachineId: machineId,
              contentArtifactId: currentContentArtifactId,
              contentHeaderVersion: currentHeaderVersion,
              contentBodyVersion: currentBodyVersion,
            });

          const accountFrom = (config?: { headers?: unknown }) => {
            const headers = config?.headers;
            const auth =
              headers && typeof headers === 'object'
                ? Reflect.get(headers, 'Authorization')
                : undefined;
            if (auth === `Bearer ${owner.token}`) return 'owner';
            if (auth === `Bearer ${member.token}`) return 'member';
            if (auth === `Bearer ${outsider.token}`) return 'outsider';
            return 'unknown';
          };

          const httpLog: string[] = [];
          // The owner's own encrypted record, which names the people of the Project.
          const records = createKeepingArtifactHome('owner', {});
          // HTTP storage is the only mocked boundary; real daemon rotation, E2EE sealing, census, and opening run.
          vi.spyOn(axios, 'get').mockImplementation(async (rawUrl, config) => {
            const path = new URL(String(rawUrl)).pathname;
            const actor = accountFrom(config);
            httpLog.push(`GET ${path} (${actor})`);
            if (path.startsWith('/v1/kv') && actor === 'owner') return records.handleKv('GET', path, undefined);
            if (path === '/v1/account/encryption') {
              return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            }
            if (path === '/v1/account/encryption/currentness') {
              const acct = actor === 'owner' ? owner : actor === 'member' ? member : outsider;
              return {
                status: 200,
                data: acct.sealCurrentness,
              };
            }
            if (path === '/v1/account/profile') {
              return { status: 200, data: { id: actor } };
            }
            const recipientsMatch = /^\/v1\/artifacts\/([^/]+)\/access\/recipients$/u.exec(path);
            if (recipientsMatch) {
              const artifactId = decodeURIComponent(recipientsMatch[1]!);
              const stored = artifactsById.get(artifactId);
              if (!stored || actor !== 'owner') {
                return { status: 404, data: { error: 'artifact_not_found' } };
              }
              const envMap = envelopesByArtifact.get(artifactId) ?? new Map();
              const memberEnvelope = envMap.get('member');
              return {
                status: 200,
                data: {
                  artifactId,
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
            const artifactMatch = /^\/v1\/artifacts\/([^/]+)$/u.exec(path);
            if (artifactMatch) {
              const artifactId = decodeURIComponent(artifactMatch[1]!);
              const stored = artifactsById.get(artifactId);
              if (!stored) return { status: 404, data: { error: 'artifact_not_found' } };
              if (actor === 'owner') return { status: 200, data: stored };
              const memberEnvelope = envelopesByArtifact.get(artifactId)?.get('member');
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
            const actor = accountFrom(config);
            httpLog.push(`POST ${path} (${actor})`);
            if (path.startsWith('/v1/kv') && actor === 'owner') return records.handleKv('POST', path, rawBody);
            if (path === '/v1/artifacts') {
              const body = rawBody as Record<string, unknown>;
              const id = String(body.id);
              createdArtifactIds.push(id);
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
            const envelopesMatch = /^\/v1\/artifacts\/([^/]+)\/access\/key-envelopes$/u.exec(path);
            if (envelopesMatch) {
              const artifactId = decodeURIComponent(envelopesMatch[1]!);
              const parsed = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse(rawBody);
              const envMap = envelopesByArtifact.get(artifactId) ?? new Map();
              for (const envelope of parsed.recipientKeyEnvelopes) {
                envMap.set(envelope.recipientAccountId, envelope);
              }
              envelopesByArtifact.set(artifactId, envMap);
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
            const method = String(config.method ?? 'GET').toUpperCase();
            httpLog.push(`${method} ${path}`);
            if (method === 'GET' && path === `/v1/deployments/environments/${environmentId}`) {
              return {
                status: 200,
                headers: {},
                data: { ok: true, environment: currentHeader(), targetLinks: [] },
              };
            }
            if (method === 'PATCH' && path === `/v1/deployments/environments/${environmentId}`) {
              const update = DeploymentEnvironmentUpdateStorageInputV1Schema.parse(config.data);
              expect(update.expectedRevision).toBe(currentRevision);
              currentRevision += 1;
              if (update.contentArtifactId) {
                currentContentArtifactId = update.contentArtifactId;
                currentHeaderVersion = update.contentHeaderVersion ?? 1;
                currentBodyVersion = update.contentBodyVersion ?? 1;
              }
              return {
                status: 200,
                headers: {},
                data: { ok: true, environmentId, revision: currentRevision },
              };
            }
            if (method === 'POST' && path === `/v1/deployments/environments/${environmentId}/bindings`) {
              const bindingsUpdate = DeploymentBindingsSetStorageInputV1Schema.parse(config.data);
              expect(bindingsUpdate.expectedRevision).toBe(currentRevision);
              currentRevision += 1;
              currentContentArtifactId = bindingsUpdate.contentArtifactId;
              currentHeaderVersion = bindingsUpdate.contentHeaderVersion;
              currentBodyVersion = bindingsUpdate.contentBodyVersion;
              return {
                status: 200,
                headers: {},
                data: { ok: true, environmentId, revision: currentRevision },
              };
            }
            return { status: 404, headers: {}, data: { error: 'not_found' } };
          });

          await editItemShares({ credentials: owner.credentials, serverBaseUrl: 'https://home.test' }, 'artifact', document =>
            shareArtifactWithV1(document, projectSourceShareIdV1(currentHeader().projectSourceId), { kind: 'account', accountId: 'member' }));

          // Route Machine dispatch into the real controller daemon executor so the Artifact rotation is genuinely produced and committed.
          const ownerIdentity = createFilesystemEffectAdmission({
            resolveHomeServerIdentityId: async () => serverId,
            resolveHostIdentity: async () => ({
              machineId,
              installationId,
              custodianAccountId: 'owner',
            }),
          });
          const resolveOwnerRequesterIdentity = async (context: ActionExecutorContext) => {
            const requester = await ownerIdentity.resolveActionRequester!(context);
            try {
              return requester.identity;
            } finally {
              await requester.dispose();
            }
          };
          const daemonDeps = createDaemonDeploymentActionDeps({
            credentials: owner.credentials,
            accountArtifacts: createCredentialedAccountArtifactStore(owner.credentials, {
              serverIdentityId: serverId,
            }),
            serverId,
            serverHttpBaseUrl: 'https://home.test',
            machineId,
            resolveRequesterIdentity: resolveOwnerRequesterIdentity,
            runtime: {
              async acquire() {
                throw new Error('Environment content rotation must not acquire a native deployment');
              },
            },
          });
          const daemonExecutor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            ...daemonDeps,
          });
          const daemonContext: RpcActionExecutorContext & ActionExecutorContext = {
            surface: 'cli',
            authority: 'present_user',
            serverId,
            serverIdentityId: serverId,
            runtimeAccountId: 'owner',
            actionCaller: { kind: 'host' },
            interactivePresentation: 'unavailable',
            signal: new AbortController().signal,
            actionsSettings: setActionApprovalOverride({
              settings: normalizeActionsSettingsV1(undefined),
              actionId,
              surface: 'cli',
              approvalRequired: false,
            }),
            machineAdmission: {
              actorAccountId: 'owner',
              custodianAccountId: 'owner',
              machineId,
              installationId,
              role: 'manage',
              encryptionMode: 'e2ee',
            },
            verifyMachineAdmissionCurrent: async () => true,
          };

          dispatchOriginalAccountActionMock.mockImplementation(async (params: { actionId: string; input: unknown }) => {
            httpLog.push(`DISPATCH ${params.actionId}`);
            return await daemonExecutor.execute(params.actionId as typeof actionId, params.input, daemonContext);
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
                  contentArtifactId: initialArtifactId,
                  contentHeaderVersion: 1,
                  contentBodyVersion: 1,
                  patch: {
                    ingress: { kind: 'cloudflareTunnel' as const },
                  },
                }
              : {
                  serverId,
                  environmentId,
                  expectedRevision: 15,
                  set: [],
                  remove: [{ purpose: 'dataRole' as const, service: 'database', role: 'write' as const }],
                };

          const executed = await executor.execute(actionId, input, {
            surface: 'cli',
            externalActionTarget: { kind: 'machine', machineId },
            actionRequestId: `req-${actionId}`,
          });
          expect(executed, JSON.stringify({ executed, httpLog })).toMatchObject({
            ok: true,
            result: { ok: true, environmentId, revision: 16 },
          });

          // The real daemon must have rotated the E2EE Environment Artifact to a brand-new ID.
          expect(createdArtifactIds, JSON.stringify(httpLog)).toHaveLength(1);
          const rotatedArtifactId = createdArtifactIds[0]!;
          expect(rotatedArtifactId).not.toBe(initialArtifactId);
          expect(currentContentArtifactId).toBe(rotatedArtifactId);

          // The E2EE Team View member must now have an ArtifactKeyEnvelope for rotatedArtifactId,
          // open the new rotated revision cleanly, and pass collector key pins.
          expect(envelopesByArtifact.get(rotatedArtifactId)?.has('member'), JSON.stringify(httpLog)).toBe(true);
          expect(envelopesByArtifact.get(rotatedArtifactId)?.has('outsider')).toBe(false);

          const memberArtifact = await runWithServerHttpBaseUrl('https://home.test', () =>
            member.store.read(rotatedArtifactId, {
              prepareRecipients: false,
              includeSharedAudience: false,
            }),
          );
          expect(memberArtifact, JSON.stringify(httpLog)).not.toBeNull();
          const parsedMemberContent = readDeploymentEnvironmentArtifactV1(currentHeader(), memberArtifact!);
          expect(parsedMemberContent).toMatchObject({ ok: true });
          if (actionId === 'deployments.environments.update') {
            expect(parsedMemberContent).toMatchObject({
              ok: true,
              content: { ingress: { kind: 'cloudflareTunnel' } },
            });
          }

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

          // A foreign reader with no Team grant must remain refused on the new rotated revision.
          const outsiderRead = await runWithServerHttpBaseUrl('https://home.test', () =>
            outsider.store
              .read(rotatedArtifactId, {
                prepareRecipients: false,
                includeSharedAudience: false,
              })
              .catch(() => null),
          );
          expect(outsiderRead).toBeNull();
          expect(httpLog).toContain(`GET /v1/artifacts/${rotatedArtifactId} (outsider)`);
        },
      );
    },
  );

  it('delegates delivery eligibility to withDeploymentEnvironmentRecipientDeliveryV1 and acquires requester ports lazily', async () => {
    await withConfiguredDaemonTestHome(
      {
        prefix: 'happier-cli-recipient-lazy-',
        env: {
          HAPPIER_SERVER_URL: 'https://home.test',
          HAPPIER_WEBAPP_URL: 'https://home.test',
        },
      },
      async () => {
        const serverId = 'srv_home';
        const owner = await createE2eeAccount('owner', serverId, 'dataKey');
        const wrapperSpy = vi.spyOn(deploymentsModule, 'withDeploymentEnvironmentRecipientDeliveryV1');
        const artifactStoreSpy = vi.spyOn(accountArtifactStoreModule, 'createCredentialedAccountArtifactStore');

        vi.spyOn(axios, 'request').mockImplementation(async (config) => {
          const path = new URL(String(config.url)).pathname;
          if (path === '/v1/deployments/environments/env-a') {
            return {
              status: 200,
              headers: {},
              data: {
                ok: true,
                environment: createDeploymentEnvironmentHeaderV1({
                  id: 'env-a',
                  serverId,
                  revision: 15,
                  controllerMachineId: 'machine-1',
                }),
                targetLinks: [],
              },
            };
          }
          return { status: 404, headers: {}, data: { error: 'not_found' } };
        });

        dispatchOriginalAccountActionMock.mockResolvedValue({
          ok: true as const,
          result: { ok: true as const, environmentId: 'env-a', revision: 15 },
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

        // 1. A non-advancing update (revision === expectedRevision) must not eagerly build requester artifact ports.
        const unchangedResult = await executor.execute(
          'deployments.environments.update',
          {
            serverId,
            environmentId: 'env-a',
            expectedRevision: 15,
            contentArtifactId: '11111111-1111-4111-8111-111111111111',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            patch: { ingress: { kind: 'cloudflareTunnel' as const } },
          },
          {
            surface: 'cli',
            externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
            actionRequestId: 'req-unchanged-no-ports',
          },
        );
        expect(unchangedResult, JSON.stringify(unchangedResult)).toMatchObject({ ok: true });
        expect(wrapperSpy).toHaveBeenCalledTimes(1);
        expect(artifactStoreSpy).not.toHaveBeenCalled();

        // 2. A Machine-dispatched non-delivering action still passes through the canonical wrapper once (no duplicate CLI Action list) without building ports.
        const restartResult = await executor.execute(
          'deployments.restart',
          { serverId, environmentId: 'env-a', expectedRevision: 15, requestKey: 'req-restart-1' },
          {
            surface: 'cli',
            externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
            actionRequestId: 'req-restart-canonical-wrapper',
          },
        );
        expect(restartResult, JSON.stringify(restartResult)).toMatchObject({ ok: true });
        expect(wrapperSpy).toHaveBeenCalledTimes(2);
        expect(artifactStoreSpy).not.toHaveBeenCalled();
      },
    );
  });
});
