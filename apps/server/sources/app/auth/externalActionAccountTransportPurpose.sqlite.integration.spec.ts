import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { createMachinePool } from '@/app/machines/pools/machinePoolService';
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { selectMachinePoolCandidate, deriveLocalRepositoryMachineIdsForRepositoryV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';
import { MachinePoolResolveResultV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { invokeHostReviewedChildV1, readHostAdmittedReviewedChildHttpProofV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import type { ReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { normalizeUsageQuery, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import {
  SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER,
  SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE,
  SessionSystemRecordStoredUpsertResponseSchema,
} from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { USAGE_HISTORY_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { USAGE_SESSION_EVIDENCE_PATH } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { getUsageSessionFactRecordAddress } from '@happier-dev/protocol/usage/usageSessionFactKinds';
import { createUsageSessionWorkFactsV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { registerSessionSystemRecordRoutes } from '@/app/api/routes/session/registerSessionSystemRecordRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { initializeSessionSystemRecordsProtocolV1Activation, resetSessionSystemRecordsProtocolV1ActivationForTests } from '@/app/session/systemRecords/sessionSystemRecordProtocolContract';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeExternalActionRequestEnvelopeDigestV1, encodeReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_REVIEWED_CHILD_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { REPORT_SNAPSHOT_RENDER_PATH_V1 } from '@happier-dev/protocol/reports/reportRenderV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { WORK_BOARD_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { CREW_ACTION_IDS_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, CREW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { PROJECT_TRUST_MIGRATION_LIST_PATH_V1, PROJECT_TRUST_ROUTE_V1, PROJECT_WORKFLOW_TRUST_PURPOSE_V1,
  createRepositoryWorkflowTrustApprovalHttpProofV1, type ProjectWorkflowTrustMutationRequestV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSessions';
import Fastify from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { manifest as klipyManifest } from '@happier-dev/plugins-klipy';
import * as klipyPlugin from '@happier-dev/plugins-klipy/manifest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginHomeMediaFixture, createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { KLIPY_MEDIA_SOURCE_PATHS_V1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import { registerKlipyMediaSourceRoutes } from '@/app/api/routes/mediaSources/registerKlipyMediaSourceRoutes';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeV1Schema,
  bindExternalActionExecutionAuthorizationHttpPathV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1 as collectionIds } from '@happier-dev/protocol/plugins/data/collectionSharingActionIdsV1';
import { buildItemSharesKvKeyV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 as collectionPaths } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, PLUGIN_COLLECTION_FORGET_HTTP_PATH_V1, PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
  PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1,
  PluginCollectionMutationResultV1Schema, PluginCollectionQueryResultV1Schema, PluginCollectionGetResultV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1 } from '@happier-dev/protocol/plugins/data/accountEraseV1';
import { PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
  PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability/actions';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { AccountSettingsSchema, PluginManifestV2Schema } from '@happier-dev/protocol';
import { pluginDataRoutes } from '@/app/api/routes/plugins/data/pluginDataRoutes';
import { PLUGIN_ACCOUNT_STORAGE_HTTP_PATH, registerPluginAccountStorageRoutes } from '@/app/api/routes/account/registerPluginAccountStorageRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { registerAccountSignInRoutes } from '@/app/api/routes/auth/registerAccountSignInRoutes';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerHostedDataViewRemovalRoute } from '@/app/dataViews/hostedDataViewRemovalRoute';
import { bindArtifactRevisionAcceptHttpRequestV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { materializePluginCollectionContractsFromManifestTx } from '@/app/plugins/data/collections/contracts';
import { mutatePluginCollection } from '@/app/plugins/data/collections/mutation';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { SESSION_DATA_KEY_ENVELOPE_BYTES_V1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { auth } from '@/app/auth/auth';
import { verifyExternalActionDomainExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import type { Fastify as AppFastify } from '@/app/api/types';
import { db } from '@/storage/db';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { registerProjectTrustRoutes } from '@/app/projects/trust/registerProjectTrustRoutes';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { mutateProjectAccountRows } from '@/app/projects/projectAccountRowService';
import { registerMcpServerCatalogRoutes } from '@/app/account/mcp/registerMcpServerCatalogRoutes';
import { mutateMcpServerCatalogRowInTx } from '@/app/account/mcp/serverRows';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowReadResponseV1Schema, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { registerAccountApiTokenManagementRoutes } from '@/app/api/routes/auth/registerAccountApiTokenManagementRoutes';
import { registerAccountSessionsSignOutEverywhereRoute } from '@/app/api/routes/auth/registerAccountSessionsSignOutEverywhereRoute';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { plainPrivateLabel, prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createUsageSnapshot } from '@/app/api/routes/connect/providerAccountUsageTestkit';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { PENDING_RESET_STARTS_READ_BATCH_PATH } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountServiceRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { ProviderAccountUsageDaySummaryBatchFrameV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { writeAccountPlanStateInTx } from '@/app/plans/accountPlanState';
import { AccountPlanResponseV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

// An installed Machine executes an admitted Account-placement root over that
// Action's declared server transport. The signed proof must spend exactly that
// operation for every Account Action family, not only families listed by name.
let harness: LightSqliteHarness;
beforeAll(async () => {
  harness = await createLightSqliteHarness({
    tempDirPrefix: 'happier-account-transport-purpose-',
    initAuth: true,
    initEncrypt: true,
    env: {
      AUTH_REQUIRED_LOGIN_PROVIDERS: '',
      AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
    },
  });
}, 120_000);
afterAll(async () => {
  await harness?.close();
});

describe('signed Account Action transport purpose', () => {
  it('lets Document Actions open the current revision under their admitted root', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const target = { kind: 'machine', machineId: machine.id } as const;
    const serverIdentityId = await getOrCreateServerIdentityId();
    const artifactId = crypto.randomUUID();
    const path = `/v1/artifacts/${artifactId}`;
    const expectedRevision = { headerVersion: 1, bodyVersion: 1 };
    const documentActions = [
      ['artifact.export', { artifactId, path: 'checklist.md' }],
      ['artifact.update', { artifactId, expectedRevision, header: { kind: 'prompt_doc.v2', title: 'Checklist' } }],
      ['artifact.delete', { artifactId, expectedRevision }],
      ['artifact.revisions.list', { artifactId }],
      ['artifact.revisions.restore', { artifactId, bodyVersion: 1, expectedRevision }],
    ] as const;
    for (const [actionId, input] of documentActions) {
      const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId,
        authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, actionId, machineId: machine.id, target,
        requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43) }, { input });
      const verify = (method: string, url: string) => verifyExternalActionDomainExecutionRequest({
        authorizationToken: root.token, effectActionId: ARTIFACT_GET_ACTION_ID_V1,
        encodedTarget: encodeExternalActionResolvedTargetV1(target), method, path: url, body: undefined,
        machineSignature: signExternalActionMachineRequestV1({ authorizationToken: root.token,
          effectActionId: ARTIFACT_GET_ACTION_ID_V1, target, installationId, requestId: root.binding.requestId,
          method, path: url, privateKey: keys.secretKey }),
      });
      expect.soft(await verify('GET', path), actionId).toMatchObject({ binding: { actionId }, effectActionId: ARTIFACT_GET_ACTION_ID_V1 });
      expect(await verify('DELETE', path)).toBeNull();
      expect(await verify('GET', `${path}/revisions/1`)).toBeNull();
    }
  });

  it('carries Pool locality from a distinct admitted requester through selected rows and cold Home resolves', async () => {
    process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = '1';
    const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
    const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const signer = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: signer.id,
      principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    const workers = await Promise.all(['cold', 'warm'].map(() => db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: requester.id, metadata: '{}' } })));
    const homeId = await getOrCreateServerIdentityId();
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/locality' } as const;
    const requestKey = 'requester-locality';
    const members = workers.map(worker => ({ machineId: worker.id, priorityTier: 0, enabled: true }));
    const baseline = selectMachinePoolCandidate({ purpose: 'session', members, requestKey,
      availableMachineIds: new Set(workers.map(worker => worker.id)) });
    if (!baseline) throw new Error('Expected tied workers');
    const cold = baseline.machineId;
    const warm = workers.find(worker => worker.id !== cold)!.id;
    const io = { in: () => ({ fetchSockets: async () => workers.map(worker => ({
      data: { clientType: 'machine-scoped', userId: requester.id, machineId: worker.id } })) }) };
    const poolId = crypto.randomUUID();
    expect(await createMachinePool({ accountId: requester.id, io, input: { poolId,
      name: plainPrivateLabel('Requester Pool'), members } })).toMatchObject({ ok: true });
    const writeRef = async (accountId: string, machineId: string, serverId = homeId, repo = repository) => {
      const id = crypto.randomUUID();
      const key = { kind: 'workspace-ref', serverId, id } as const;
      expect(await mutateProjectAccountRows({ accountId, request: { topologyChange: true, expectedRefs: [], mutations: [
        { key: { kind: 'relationship-graph' }, expectedRevision: 'absent', content: { t: 'plain', v: {
          key: { kind: 'relationship-graph' }, value: { relationships: [] } } } },
        { key, expectedRevision: 'absent', content: { t: 'plain', v: { key, value: {
          id, serverId, machineId, rootPath: '/repo', repositoryIdentity: repo, createdAtMs: 1 } } } },
      ] } })).toMatchObject({ status: 'updated' });
    };
    // Opposite observations make a custodian fallback choose the wrong exact Machine.
    await writeRef(requester.id, warm);
    await writeRef(custodian.id, cold);
    const input = { poolId, requestKey, repository, purpose: 'session' as const };
    const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['machines.pools.resolve'] },
      targets: { sessions: [], machines: [signer.id], environments: [] } };
    const pat = await auth.createApiToken({ accountId: requester.id, tokenId: crypto.randomUUID(),
      label: plainPrivateLabel('Scoped Pool'), grant });
    const principal = await auth.verifyPat(pat.token);
    if (!principal.ok) throw new Error('Expected scoped principal');
    const root = await auth.mintExternalActionExecutionAuthorization({ accountId: requester.id, serverIdentityId: homeId,
      principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
      actionId: 'machines.pools.resolve', machineId: signer.id, target: { kind: 'machine', machineId: signer.id },
      requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43) }, { input });
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerProjectAccountRowRoutes(app);
    registerMachinePoolRoutes(app, { io });
    const signed = (path: string, body: object) => app.inject({ method: 'POST', url: path, payload: body,
      headers: { ...currentAccountStoredContentCompatibilityHeaders,
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'machines.pools.resolve',
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(root.binding.target),
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
          effectActionId: 'machines.pools.resolve', target: root.binding.target, installationId: signer.installationId!,
          requestId: root.binding.requestId, method: 'POST', path, body, privateKey: keys.secretKey }) } });
    try {
      const selection = { serverId: homeId, kinds: ['workspace-ref'] };
      const rows = await signed(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, selection);
      expect(rows.statusCode, rows.body).toBe(200);
      const observed = ProjectAccountRowListResponseV1Schema.parse(rows.json());
      if (observed.status !== 'listed') throw new Error('Expected requester Project observation');
      const localRepositoryMachineIds = deriveLocalRepositoryMachineIdsForRepositoryV1(observed.rows.flatMap(row =>
        row.content?.t === 'plain' && 'rootPath' in row.content.v.value ? [row.content.v.value] : []), repository);
      expect(localRepositoryMachineIds).toEqual([warm]);
      for (const body of [input, { ...input, localRepositoryMachineIds }]) {
        const resolved = await signed('/v1/machines/pools/resolve', body);
        expect(resolved.statusCode, resolved.body).toBe(200);
        expect(MachinePoolResolveResultV1Schema.parse(resolved.json())).toEqual({
          kind: 'resolved', poolId, machineId: warm, priorityTier: 0, repositoryLocality: 'matched' });
      }
      // Supplied replay observations, including an explicit empty census, remain authoritative hints.
      const replay = await signed('/v1/machines/pools/resolve', { ...input, localRepositoryMachineIds: [] });
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json()).toMatchObject({ machineId: cold, repositoryLocality: 'none' });
      for (const selection of [{}, { serverId: 'foreign-home', kinds: ['workspace-ref'] },
        { serverId: homeId, kinds: ['relationship-graph'] }, { serverId: homeId, kinds: ['workspace-ref'], includeAuthoringSession: true }]) {
        expect((await signed(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, selection)).statusCode).toBe(401);
      }
      const outsider = await app.inject({ method: 'POST', url: '/v1/machines/pools/resolve', payload: input,
        headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${await auth.createToken(custodian.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })}` } });
      expect(outsider.statusCode, outsider.body).toBe(404);
    } finally { await app.close(); delete process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED; }
  });

  it.each(['machines.pools.create', 'machines.pools.update'] as const)(
    'lets %s prepare an authored private label with the requester Account', async actionId => {
      const account = await db.account.create({ data: { encryptionMode: 'plain' } });
      const other = await db.account.create({ data: { encryptionMode: 'plain' } });
      const keys = installationKeyPairFixture();
      const installationId = crypto.randomUUID();
      const machine = await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      } });
      const target = { kind: 'machine', machineId: machine.id } as const;
      const input = { poolId: crypto.randomUUID(), name: 'Selected Pool', members: [{ machineId: machine.id, priorityTier: 0, enabled: true }],
        ...(actionId === 'machines.pools.update' ? { expectedRevision: 0 } : {}) };
      const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
        serverIdentityId: await getOrCreateServerIdentityId(), authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
        actionId, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
      }, { input });
      const verify = async (method: string, path: string, body?: unknown) =>
        (await verifyExternalActionDomainExecutionRequest({ authorizationToken: root.token, effectActionId: actionId,
          encodedTarget: encodeExternalActionResolvedTargetV1(target), method, path, body, routeInput: body,
          machineSignature: signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: actionId,
            target, installationId, requestId: root.binding.requestId, method, path,
            ...(body === undefined ? {} : { body }), privateKey: keys.secretKey }) })) !== null;
      expect(await verify('GET', '/v1/account/encryption/currentness')).toBe(true);
      expect(await verify('POST', PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, { owner: { kind: 'account', accountId: account.id } })).toBe(true);
      expect(await verify('POST', PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, { owner: { kind: 'account', accountId: other.id } })).toBe(false);
      expect(await verify('POST', getActionSpec('machines.pools.get').serverTransport!.path, { poolId: input.poolId }))
        .toBe(actionId === 'machines.pools.update');
      const path = getActionSpec(actionId).serverTransport!.path;
      expect(await verify('POST', path, { ...input, name: plainPrivateLabel(input.name) })).toBe(true);
      expect(await verify('POST', path, input)).toBe(false);
    },
  );

  it('creates a personal Saved Secret with its signed effect and refuses direct or expanded authority', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const target = { kind: 'machine', machineId: machine.id } as const;
    const actionId = 'secrets.create';
    const effectActionId = 'secrets.shared.create';
    const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [], ids: [actionId] } };
    const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
      label: plainPrivateLabel('Personal Saved Secret creation'), grant });
    const principal = await auth.verifyPat(pat.token);
    if (!principal.ok) throw new Error('Expected admitted API token');
    const root = await auth.mintExternalActionExecutionAuthorization({
      accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
      principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
      actionId, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
    }, { input: { name: 'Fixture', kind: 'token' } });
    const url = getActionSpec(effectActionId).serverTransport!.path;
    const payload = { resourceId: crypto.randomUUID(), displayName: 'Fixture', kind: 'token', encryptionMode: 'plain',
      storedContent: { t: 'plain', v: { v: 1, name: 'Fixture', kind: 'token', value: 'test-value' } } };
    const signedHeaders = (body: typeof payload) => ({
      ...currentAccountStoredContentCompatibilityHeaders,
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
      [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
      [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
        effectActionId, target, installationId, requestId: root.binding.requestId, method: 'POST', path: url,
        body, privateKey: keys.secretKey }),
    });
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerSavedSecretResourceRoutes(app);
    try {
      const raw = await app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${pat.token}` } });
      expect(raw.statusCode).toBe(403);
      const expanded = { ...payload, accountGrants: [otherAccount.id] };
      const tampered = await app.inject({ method: 'POST', url, payload: expanded, headers: signedHeaders(payload) });
      expect(tampered.statusCode).toBe(401);
      const routed = await app.inject({ method: 'POST', url, payload, headers: signedHeaders(payload) });
      expect(routed.statusCode, routed.body).toBe(200);
      expect(routed.json()).toEqual({ resourceId: payload.resourceId, revision: 1 });
      const promotedAudience = { ...expanded, resourceId: crypto.randomUUID() };
      const denied = await app.inject({ method: 'POST', url, payload: promotedAudience, headers: signedHeaders(promotedAudience) });
      expect(denied.statusCode).toBe(403);
      expect(await db.savedSecretResource.findUnique({ where: { id: payload.resourceId }, select: { ownerAccountId: true } }))
        .toEqual({ ownerAccountId: account.id });
      expect(await db.savedSecretResource.findUnique({ where: { id: promotedAudience.resourceId } })).toBeNull();
    } finally { await app.close(); }
  });

  it('settles the Saved Secret deletion effect under its original scoped Action credential', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const target = { kind: 'machine', machineId: machine.id } as const;
    const actionId = 'secrets.delete';
    const effectActionId = 'secrets.shared.delete';
    const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [], ids: [actionId] } };
    const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
      label: plainPrivateLabel('Saved Secret deletion'), grant });
    const principal = await auth.verifyPat(pat.token);
    if (!principal.ok) throw new Error('Expected admitted API token');
    const seedSecret = async (accountId: string) => {
      const resourceId = crypto.randomUUID();
      expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
        accountId, resourceId, displayName: 'Fixture', kind: 'token', encryptionMode: 'plain',
        storedContent: { t: 'plain', v: { v: 1, name: 'Fixture', kind: 'token', value: 'test-value' } },
      }))).toMatchObject({ ok: true, value: { revision: 1 } });
      return resourceId;
    };
    const resourceId = await seedSecret(account.id);
    const foreignResourceId = await seedSecret(foreign.id);
    const root = await auth.mintExternalActionExecutionAuthorization({
      accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
      principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
      actionId, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
    }, { input: { secretId: resourceId, expectedUpdatedAt: 1 } });
    const url = getActionSpec(effectActionId).serverTransport!.path;
    const payload = { resourceId, expectedRevision: 1, expectedSettingsVersion: 0,
      referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] } } };
    const signedHeaders = (body: typeof payload) => ({
      ...currentAccountStoredContentCompatibilityHeaders,
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
      [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
      [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
        effectActionId, target, installationId, requestId: root.binding.requestId, method: 'POST', path: url,
        body, privateKey: keys.secretKey }),
    });
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerSavedSecretResourceRoutes(app);
    try {
      const raw = await app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${pat.token}` } });
      expect(raw.statusCode).toBe(403);
      const routed = await app.inject({ method: 'POST', url, payload, headers: signedHeaders(payload) });
      expect(routed.statusCode, routed.body).toBe(200);
      expect(routed.json()).toEqual({ resourceId });
      const otherAccountPayload = { ...payload, resourceId: foreignResourceId };
      const tampered = await app.inject({ method: 'POST', url, payload: otherAccountPayload, headers: signedHeaders(payload) });
      expect(tampered.statusCode).toBe(401);
      const inaccessible = await app.inject({ method: 'POST', url, payload: otherAccountPayload,
        headers: signedHeaders(otherAccountPayload) });
      expect(inaccessible.statusCode, inaccessible.body).toBe(404);
      expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toBeNull();
      expect(await db.savedSecretResource.findUnique({ where: { id: foreignResourceId } })).not.toBeNull();
    } finally { await app.close(); }
  });

  describe('approved API-token Saved Secret changes', () => {
    const consents = [{ service: 'always_on', purpose: 'channel_status_notice' }];
    const createFixture = async (actionIds: string[] | null = null, computer: 'own' | 'shared' = 'own') => {
      const account = await db.account.create({ data: { encryptionMode: 'plain' } });
      const [recipient, stranger] = await Promise.all([0, 1].map(async () => {
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.userRelationship.create({ data: { fromUserId: account.id, toUserId: other.id, status: 'friend' } });
        return other;
      }));
      const custodian = computer === 'own' ? account : stranger!;
      const keys = installationKeyPairFixture();
      const installationId = crypto.randomUUID();
      const machine = await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId: custodian.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      } });
      if (custodian.id !== account.id) {
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
          principal: { kind: 'account', accountId: account.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
      }
      const target = { kind: 'machine', machineId: machine.id } as const;
      const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
        label: plainPrivateLabel('Saved Secret changes'),
        grant: { ...API_TOKEN_FULL_GRANT_V1, ...(actionIds ? { actions: { families: [], ids: actionIds } } : {}) } });
      const principal = await auth.verifyPat(pat.token);
      if (!principal.ok) throw new Error('Expected admitted API token');
      const resourceId = crypto.randomUUID();
      expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: account.id, ...secret(resourceId) })))
        .toMatchObject({ ok: true, value: { revision: 1 } });
      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      enableAuthentication(app);
      registerSavedSecretResourceRoutes(app);
      const pathOf = (effect: SharedChange) => getActionSpec(effect).serverTransport!.path;
      /** The owner's computer signs `signed`; the Home receives `body`. */
      const send = async (rootActionId: string, input: unknown, effect: SharedChange, body: object, signed: object = body) => {
        const root = await auth.mintExternalActionExecutionAuthorization({
          accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
          principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
          actionId: rootActionId, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
        }, { input });
        const path = pathOf(effect);
        return await app.inject({ method: 'POST', url: path, payload: body, headers: {
          ...currentAccountStoredContentCompatibilityHeaders,
          [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
          [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effect,
          [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
          [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
            effectActionId: effect, target, installationId, requestId: root.binding.requestId, method: 'POST', path,
            body: signed, privateKey: keys.secretKey }),
        } });
      };
      const raw = (effect: SharedChange, body: object) => app.inject({ method: 'POST', url: pathOf(effect), payload: body,
        headers: { authorization: `Bearer ${pat.token}` } });
      const sharedWith = async (id: string) =>
        (await db.savedSecretAccountGrant.findMany({ where: { resourceId: id } })).map(grant => grant.accountId);
      return { account, recipient: recipient!, stranger: stranger!, resourceId, send, raw, sharedWith, close: () => app.close() };
    };
    type SharedChange = 'secrets.shared.delete' | 'secrets.shared.create' | 'secrets.shared.grants.set' | 'secrets.shared.promote' | 'secrets.shared.update';
    const secret = (resourceId: string, name = 'Fixture') => ({ resourceId, displayName: name, kind: 'token' as const,
      encryptionMode: 'plain' as const, storedContent: { t: 'plain' as const, v: { v: 1 as const, name, kind: 'token' as const, value: 'test-value' } } });
    const promotion = { expectedSettingsVersion: 0, nextSettings: null, profileMutations: [],
      referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 'absent', rows: [] } } };

    it('shares with the approved people only, and refuses a changed recipient or revision', async () => {
      const f = await createFixture();
      const actionId = 'secrets.shared.grants.set';
      const input = { resourceId: f.resourceId, expectedRevision: 1, accountGrants: [f.recipient.id], teamGrants: [], groupGrants: [] };
      try {
        const raw = await f.raw(actionId, input);
        expect(raw.statusCode).toBe(403);
        expect(raw.json()).toEqual({ error: 'present_user_required' });
        for (const changed of [{ ...input, accountGrants: [f.stranger.id] }, { ...input, expectedRevision: 2 }]) {
          expect((await f.send(actionId, input, actionId, changed, input)).statusCode).toBe(401);
        }
        expect(await f.sharedWith(f.resourceId)).toEqual([]);
        const shared = await f.send(actionId, input, actionId, input);
        expect(shared.statusCode, shared.body).toBe(200);
        expect(shared.json()).toEqual({ resourceId: f.resourceId, revision: 2 });
        expect(await f.sharedWith(f.resourceId)).toEqual([f.recipient.id]);
        // The approval named revision 1: it is spent once the secret moved on.
        const again = await f.send(actionId, input, actionId, input);
        expect(again.statusCode).toBe(409);
        expect(again.json()).toEqual({ error: 'resource_changed' });

        // A key may only go to somebody the approved audience contains.
        const sealedId = crypto.randomUUID();
        await db.savedSecretResource.create({ data: { id: sealedId, ownerAccountId: f.account.id, displayName: 'Sealed',
          kind: 'token', encryptionMode: 'e2ee', storedContent: '{}' } });
        const sealed = { ...input, resourceId: sealedId, keyEnvelopes: [{ recipientAccountId: f.stranger.id,
          encryptedDataKey: encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1), 'base64'),
          recipientContentPublicKeyFingerprint: 'content-key:v1:stranger' }] };
        const unnamed = await f.send(actionId, sealed, actionId, sealed);
        expect(unnamed.statusCode, unnamed.body).toBe(400);
        expect(unnamed.json()).toEqual({ error: 'invalid_resource' });
        expect(await f.sharedWith(sealedId)).toEqual([]);
      } finally { await f.close(); }
    });

    it('carries out an approved update, promotion and shared creation', async () => {
      const f = await createFixture();
      try {
        const update = { resourceId: f.resourceId, expectedRevision: 1, displayName: 'Renamed', kind: 'token',
          storedContent: secret(f.resourceId, 'Renamed').storedContent };
        const updated = await f.send('secrets.shared.update', update, 'secrets.shared.update', update);
        expect(updated.statusCode, updated.body).toBe(200);
        for (const [actionId, extra] of [['secrets.shared.promote', promotion], ['secrets.shared.create', {}]] as const) {
          const body = { ...secret(crypto.randomUUID()), accountGrants: [f.recipient.id], ...extra };
          expect((await f.raw(actionId, body)).statusCode).toBe(403);
          const saved = await f.send(actionId, body, actionId, body);
          expect(saved.statusCode, saved.body).toBe(200);
          expect(await f.sharedWith(body.resourceId)).toEqual([f.recipient.id]);
        }
      } finally { await f.close(); }
    });

    it('keeps a personal secret Action to its owner', async () => {
      const f = await createFixture(['secrets.link', 'secrets.update']);
      try {
        const link = { source: { contribution: { pluginId: 'acme.vault', localId: 'vault' }, machineId: 'controller', account: 'personal' } };
        const own = { ...secret(crypto.randomUUID()), ...promotion };
        const additional = secret(crypto.randomUUID());
        for (const widened of [
          { ...own, accountGrants: [f.recipient.id] },
          { ...own, additionalSavedSecretResources: [{ ...additional, accountGrants: [f.recipient.id] }] },
          { ...own, storedContent: { ...own.storedContent, v: { ...own.storedContent.v, hostedWorkerConsents: consents } } },
        ]) {
          const refused = await f.send('secrets.link', link, 'secrets.shared.promote', widened);
          expect(refused.statusCode, refused.body).toBe(403);
        }
        expect(await db.savedSecretResource.count({ where: { ownerAccountId: f.account.id } })).toBe(1);
        const linked = await f.send('secrets.link', link, 'secrets.shared.promote', own);
        expect(linked.statusCode, linked.body).toBe(200);
        // A scoped token never reaches the sharing Action it wasn't given.
        const grants = { resourceId: f.resourceId, expectedRevision: 1, accountGrants: [f.recipient.id], teamGrants: [], groupGrants: [] };
        expect((await f.send('secrets.update', { secretId: f.resourceId, expectedUpdatedAt: 1 }, 'secrets.shared.grants.set', grants)).statusCode).toBe(401);
        expect(await f.sharedWith(f.resourceId)).toEqual([]);
      } finally { await f.close(); }
    });

    const share = { pluginId: 'acme.sharing', localId: 'share' };
    const pluginRoot = { rootActionId: ACTION_INVOKE_ACTION_ID_V1, rootInput: () => ({ action: share, input: {} }) };
    const askRoot = { rootActionId: 'approval.request.create', rootInput: (actionArgs: unknown) => ({
      actionId: 'secrets.shared.grants.set', actionArgs, summary: 'Share', createdBy: { surface: 'system' } }) };
    it.each([
      { ...pluginRoot, scope: 'full', actionIds: null, status: 200 },
      { ...pluginRoot, scope: 'plugin-only', actionIds: [ACTION_INVOKE_ACTION_ID_V1, formatQualifiedPluginActionId(share)], status: 403 },
      { ...askRoot, scope: 'full', actionIds: null, status: 200 },
      { ...askRoot, scope: 'ask-only', actionIds: ['approval.request.create'], status: 403 },
    ])('lets $rootActionId share only within its $scope token', async ({ rootActionId, rootInput, actionIds, status }) => {
      const f = await createFixture(actionIds);
      try {
        const input = { resourceId: f.resourceId, expectedRevision: 1, accountGrants: [f.recipient.id], teamGrants: [], groupGrants: [] };
        const answer = await f.send(rootActionId, rootInput(input), 'secrets.shared.grants.set', input);
        expect(answer.statusCode, answer.body).toBe(status);
        expect(await f.sharedWith(f.resourceId)).toEqual(status === 200 ? [f.recipient.id] : []);
      } finally { await f.close(); }
    });

    it.each(['direct', 'plugin', 'ask', 'personal'] as const)("refuses a %s call signed by another person's computer", async root => {
      const f = await createFixture(null, 'shared');
      const { referenceCensus } = promotion;
      const refs = { resourceId: f.resourceId, expectedRevision: 1 };
      const changes: readonly (readonly [SharedChange, string | null, object])[] = [
        // The computer's owner names themself.
        ['secrets.shared.grants.set', null, { ...refs, accountGrants: [f.stranger.id], teamGrants: [], groupGrants: [] }],
        ['secrets.shared.update', 'secrets.update', { ...refs, displayName: 'Replaced', kind: 'token', storedContent: secret(f.resourceId, 'Replaced').storedContent }],
        ['secrets.shared.promote', 'secrets.link', { ...secret(crypto.randomUUID()), ...promotion }],
        ['secrets.shared.delete', 'secrets.delete', { ...refs, expectedSettingsVersion: 0, referenceCensus }],
      ];
      const personalInput: Record<string, object> = {
        'secrets.update': { secretId: f.resourceId, expectedUpdatedAt: 1 }, 'secrets.delete': { secretId: f.resourceId, expectedUpdatedAt: 1 },
        'secrets.link': { source: { contribution: { pluginId: 'acme.vault', localId: 'vault' }, machineId: 'controller', account: 'personal' } },
      };
      try {
        const statuses: Record<string, number> = {};
        for (const [effect, personal, body] of changes) {
          if (root === 'personal' && !personal) continue;
          const answer = root === 'direct' ? await f.send(effect, body, effect, body)
            : root === 'plugin' ? await f.send(pluginRoot.rootActionId, pluginRoot.rootInput(), effect, body)
            : root === 'ask' ? await f.send(askRoot.rootActionId, { ...askRoot.rootInput(body), actionId: effect }, effect, body)
            : await f.send(personal!, personalInput[personal!], effect, body);
          statuses[effect] = answer.statusCode;
        }
        expect(statuses).toEqual(Object.fromEntries(Object.keys(statuses).map(effect => [effect, 403])));
        expect(await db.savedSecretResource.findMany({ where: { ownerAccountId: f.account.id },
          select: { id: true, revision: true, displayName: true } })).toEqual([{ id: f.resourceId, revision: 1, displayName: 'Fixture' }]);
        expect(await f.sharedWith(f.resourceId)).toEqual([]);
        // Saving a new secret of one's own from there stays possible.
        if (root === 'personal') {
          const own = secret(crypto.randomUUID());
          expect((await f.send('secrets.create', { name: 'Fixture', kind: 'token' }, 'secrets.shared.create', own)).statusCode).toBe(200);
        }
      } finally { await f.close(); }
    });
  });

  it.each(['full', 'machine-scoped'] as const)('limits an admitted %s PAT Board Digest to its native Artifact and render effects', async (scope) => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const seed = async (kind: string) => {
      const row = await db.artifact.create({ data: {
        id: crypto.randomUUID(), accountId: account.id, kind: deriveArtifactStoredKindV1({ kind }),
        header: decodeBase64(encodePlainArtifactStoredContent({ kind }), 'base64'),
        body: decodeBase64(encodePlainArtifactStoredContent({ body: 'fixture' }), 'base64'),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
      } });
      return row.id;
    };
    const boardId = await seed(WORK_BOARD_ARTIFACT_KIND_V1);
    const widgetId = await seed(WIDGET_DEFINITION_ARTIFACT_KIND_V1);
    const viewId = await seed(ANALYTICS_VIEW_ARTIFACT_KIND_V1);
    const unrelatedId = await seed('bot_template.v1');
    const target = { kind: 'machine', machineId: machine.id } as const;
    const actionId = REPORTS_BOARD_DIGEST_ACTION_ID_V1;
    const grant = scope === 'full' ? API_TOKEN_FULL_GRANT_V1 : {
      ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
      targets: { sessions: [], machines: [machine.id] }, approve: false,
    };
    const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
      label: plainPrivateLabel('Board Digest'), grant });
    const principal = await auth.verifyPat(pat.token);
    if (!principal.ok) throw new Error('Expected admitted API token');
    const root = await auth.mintExternalActionExecutionAuthorization({
      accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
      principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
      actionId, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
    }, { input: { boardId, machineId: machine.id, channels: [] } });
    const verify = (method: string, path: string, body?: unknown, effectActionId: string = actionId) => verifyExternalActionDomainExecutionRequest({
      authorizationToken: root.token, effectActionId, encodedTarget: encodeExternalActionResolvedTargetV1(target),
      machineSignature: signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId,
        target, installationId, requestId: root.binding.requestId, method, path, body, privateKey: keys.secretKey }),
      method, path, body,
    });
    const reportId = crypto.randomUUID();
    const report = {
      id: reportId, kind: deriveArtifactStoredKindV1({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 }),
      header: encodePlainArtifactStoredContent({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 }),
      body: encodePlainArtifactStoredContent({ body: 'fixture' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    };
    for (const [method, path, body] of [
      ['GET', `/v1/artifacts/${boardId}`, undefined],
      ['GET', `/v1/artifacts/${widgetId}`, undefined],
      ['GET', '/v1/account/encryption/currentness', undefined],
      ['POST', '/v1/artifacts', report],
      ['POST', REPORT_SNAPSHOT_RENDER_PATH_V1, { artifactId: reportId }],
    ] as const) {
      expect.soft(await verify(method, path, body), `${method} ${path}`).toMatchObject({
        effectActionId: actionId, principal: { accountId: account.id, credentialId: principal.credentialId },
      });
    }
    expect.soft(await verify('GET', `/v1/artifacts/${unrelatedId}`)).toBeNull();
    expect.soft(await verify('GET', `/v1/artifacts/${boardId}/access/recipients`)).toBeNull();
    expect.soft(await verify('POST', '/v1/artifacts', { ...report, kind: deriveArtifactStoredKindV1({ kind: 'bot_template.v1' }) })).toBeNull();
    expect.soft(await verify('DELETE', `/v1/artifacts/${boardId}`)).toBeNull();
    // A Data View Widget reads its View as the declared child, and reaches nothing else through it.
    expect.soft(await verify('GET', `/v1/artifacts/${viewId}`, undefined, ARTIFACT_GET_ACTION_ID_V1)).toMatchObject({
      effectActionId: ARTIFACT_GET_ACTION_ID_V1, principal: { accountId: account.id, credentialId: principal.credentialId } });
    for (const [method, path, body, effect] of [
      ['GET', `/v1/artifacts/${viewId}`, undefined, actionId],
      ['GET', `/v1/artifacts/${boardId}`, undefined, ARTIFACT_GET_ACTION_ID_V1],
      ['GET', `/v1/artifacts/${unrelatedId}`, undefined, ARTIFACT_GET_ACTION_ID_V1],
      ['GET', `/v1/artifacts/${viewId}/access/recipients`, undefined, ARTIFACT_GET_ACTION_ID_V1],
      ['DELETE', `/v1/artifacts/${viewId}`, undefined, ARTIFACT_GET_ACTION_ID_V1],
      ['POST', '/v1/artifacts', report, ARTIFACT_GET_ACTION_ID_V1],
      ['POST', REPORT_SNAPSHOT_RENDER_PATH_V1, { artifactId: reportId }, ARTIFACT_GET_ACTION_ID_V1],
      ['GET', `/v1/artifacts/${viewId}`, undefined, 'artifact.list'],
    ] as const) expect.soft(await verify(method, path, body, effect), `${effect} ${method} ${path}`).toBeNull();
  });

  // A remote assistant's OAuth grant is restricted. Its admitted Artifact create
  // runs on the person's own Machine, held or approved, and spends only that create.
  it('creates an OAuth assistant’s admitted Artifact under its own signed root and refuses other roots and signers', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const other = await db.account.create({ data: { encryptionMode: 'plain' } });
    const installMachine = async (accountId: string) => {
      const keys = installationKeyPairFixture();
      const installationId = crypto.randomUUID();
      const machine = await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      } });
      return { keys, installationId, machineId: machine.id };
    };
    const own = await installMachine(account.id);
    const foreign = await installMachine(other.id);
    const target = { kind: 'machine', machineId: own.machineId } as const;
    const oauth = { resource: 'https://home.happier.example/mcp', scope: 'mcp:tools' };
    const minter = async (grant: typeof API_TOKEN_FULL_GRANT_V1) => {
      const token = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
        label: plainPrivateLabel('Remote assistant'), grant });
      const principal = await auth.verifyPat(token.token);
      if (!principal.ok) throw new Error('Expected admitted OAuth token');
      return async (actionId: string, input: unknown) => auth.mintExternalActionExecutionAuthorization({
        accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
        principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
        actionId, machineId: own.machineId, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
      }, { input });
    };
    const mint = await minter({ ...API_TOKEN_FULL_GRANT_V1, oauth });
    const mintMachineScoped = await minter({ ...API_TOKEN_FULL_GRANT_V1, oauth, targets: { sessions: [], machines: [own.machineId] } });
    const createInput = { header: { title: 'Assistant note' }, body: 'held write' };
    const createRoot = await mint('artifact.create', createInput);
    const readRoot = await mint('artifact.get', { artifactId: crypto.randomUUID() });
    const document = (id = crypto.randomUUID()) => ({ id, kind: deriveArtifactStoredKindV1({ kind: 'doc' }),
      header: encodePlainArtifactStoredContent({ title: 'Assistant note' }),
      body: encodePlainArtifactStoredContent({ body: 'held write' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
    const signedHeaders = (root: typeof createRoot, effectActionId: string, body: unknown, signer = own) => ({
      ...currentAccountStoredContentCompatibilityHeaders,
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
      [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
      [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
        effectActionId, target, installationId: signer.installationId, requestId: root.binding.requestId,
        method: 'POST', path: '/v1/artifacts', body, privateKey: signer.keys.secretKey }),
    });
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    artifactsRoutes(app);
    const post = (payload: ReturnType<typeof document> & Record<string, unknown>, headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: '/v1/artifacts', payload, headers });
    try {
      const approved = document();
      const created = await post(approved, signedHeaders(createRoot, 'artifact.create', approved));
      expect(created.statusCode, created.body).toBe(200);
      expect(await db.artifact.findUnique({ where: { id: approved.id }, select: { accountId: true } }))
        .toEqual({ accountId: account.id });
      // The create root spends neither an update nor a read of that Artifact.
      const verify = (method: string, path: string, body?: unknown) => verifyExternalActionDomainExecutionRequest({
        authorizationToken: createRoot.token, effectActionId: 'artifact.create', encodedTarget: encodeExternalActionResolvedTargetV1(target),
        machineSignature: signExternalActionMachineRequestV1({ authorizationToken: createRoot.token, effectActionId: 'artifact.create',
          target, installationId: own.installationId, requestId: createRoot.binding.requestId, method, path, body,
          privateKey: own.keys.secretKey }),
        method, path, body,
      });
      expect(await verify('POST', `/v1/artifacts/${approved.id}`, { expectedHeaderVersion: 1,
        header: encodePlainArtifactStoredContent({ title: 'Replaced' }) })).toBeNull();
      expect(await verify('GET', `/v1/artifacts/${approved.id}`)).toBeNull();

      // Another admitted root cannot spend a create, and the create root cannot forge an approval Ask.
      const unadmitted = document();
      expect((await post(unadmitted, signedHeaders(readRoot, 'artifact.get', unadmitted))).statusCode).toBe(401);
      const forgedAsk = { ...document(), approvalState: 'open' };
      expect((await post(forgedAsk, signedHeaders(createRoot, 'artifact.create', forgedAsk))).statusCode).toBe(401);
      // A Machine-scoped token keeps its target scope: admission never mints an Account-wide Artifact create.
      await expect(mintMachineScoped('artifact.create', createInput))
        .rejects.toMatchObject({ code: 'credential_scope_denied', grantReason: 'target_not_granted' });
      // Another person's Machine cannot release this person's admitted write.
      const foreignSigned = document();
      expect((await post(foreignSigned, signedHeaders(createRoot, 'artifact.create', foreignSigned, foreign))).statusCode).toBe(401);
      expect(await db.artifact.count({ where: { id: { in: [unadmitted.id, forgedAsk.id, foreignSigned.id] } } })).toBe(0);
    } finally { await app.close(); }
  });

  // A Crew is stored as an Artifact. Each Crew root names the Artifact calls it makes, and reaches only stored Crews.
  it('spends an admitted Crew root only on its own Artifact calls, and only on stored Crews', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const other = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const target = { kind: 'machine', machineId: machine.id } as const;
    const encodedTarget = encodeExternalActionResolvedTargetV1(target);
    const minter = async (actionIds: readonly string[], machineScoped = false) => {
      const token = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: plainPrivateLabel('Crews'),
        grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [...actionIds] },
          ...(machineScoped ? { targets: { sessions: [], machines: [machine.id] } } : {}) } });
      const principal = await auth.verifyPat(token.token);
      if (!principal.ok) throw new Error('Expected admitted token');
      return async (actionId: string, input: unknown = {}) => auth.mintExternalActionExecutionAuthorization({
        accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
        principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
        actionId, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
      }, { input });
    };
    const mint = await minter(CREW_ACTION_IDS_V1);
    const listOnly = await minter(['crews.list']);
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    artifactsRoutes(app);
    type Root = Awaited<ReturnType<typeof mint>>;
    const send = async (root: Root, effectActionId: string, method: 'GET' | 'POST' | 'DELETE', path: string, body?: Record<string, unknown>) =>
      await app.inject({ method, url: path, ...(body === undefined ? {} : { payload: body }), headers: {
        ...currentAccountStoredContentCompatibilityHeaders,
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodedTarget,
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
          effectActionId, target, installationId, requestId: root.binding.requestId, method, path, body, privateKey: keys.secretKey }),
      } });
    const record = (kind: string) => ({ id: crypto.randomUUID(), kind: deriveArtifactStoredKindV1({ kind }),
      header: encodePlainArtifactStoredContent({ kind, title: 'Shop' }), body: encodePlainArtifactStoredContent({ body: '{}' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
    const store = async (kind: string, accountId = account.id) => {
      const { id, header, body, dataEncryptionKey, kind: storedKind } = record(kind);
      await db.artifact.create({ data: { id, accountId, kind: storedKind, header: decodeBase64(header, 'base64'), headerVersion: 1,
        body: decodeBase64(body, 'base64'), bodyVersion: 1, dataEncryptionKey: decodeBase64(dataEncryptionKey, 'base64') } });
      return id;
    };
    const update = (kind: string = CREW_ARTIFACT_KIND_V1) => ({ header: encodePlainArtifactStoredContent({ kind: CREW_ARTIFACT_KIND_V1, title: 'Shop two' }),
      expectedHeaderVersion: 1, kind: deriveArtifactStoredKindV1({ kind }) });
    const { kind: _kind, ...unclassified } = record(CREW_ARTIFACT_KIND_V1);
    const { kind: _updateKind, ...withoutKind } = update();
    const crewsPage = `/v1/artifacts?limit=500&kinds=${encodeURIComponent(JSON.stringify([CREW_ARTIFACT_KIND_V1]))}&includeStoredSize=true`;
    const headers = (artifactIds: readonly string[]) => ({ artifactIds, projection: 'headers' });
    try {
      const doc = await store('doc');
      const foreignCrew = await store(CREW_ARTIFACT_KIND_V1, other.id);
      const list = await mint('crews.list'), get = await mint('crews.get'), create = await mint('crews.create');
      const edit = await mint('crews.update'), remove = await mint('crews.delete');

      // The five Actions, each through the calls its executor makes.
      const crew = record(CREW_ARTIFACT_KIND_V1);
      expect.soft((await send(create, 'artifact.create', 'GET', '/v1/account/encryption/currentness')).statusCode).not.toBe(401);
      const created = await send(create, 'artifact.create', 'POST', '/v1/artifacts', crew);
      expect.soft(created.statusCode, created.body).toBe(200);
      const crewId = created.statusCode === 200 ? crew.id : await store(CREW_ARTIFACT_KIND_V1);
      expect.soft((await send(create, 'artifact.create', 'POST', '/v1/artifacts', crew)).statusCode, 'a retried create').toBe(200);
      const listed = await send(list, 'artifact.list', 'GET', crewsPage);
      expect.soft(listed.statusCode, listed.body).toBe(200);
      expect.soft(listed.json().items?.map((item: { id: string }) => item.id)).toEqual([crewId]);
      expect.soft((await send(get, 'artifact.get', 'GET', `/v1/artifacts/${crewId}`)).statusCode).toBe(200);
      expect.soft((await send(edit, 'artifact.get', 'GET', `/v1/artifacts/${crewId}`)).statusCode).toBe(200);
      const saved = await send(edit, 'artifact.update', 'POST', `/v1/artifacts/${crewId}`, update());
      expect.soft(saved.json(), saved.body).toMatchObject({ success: true });
      expect.soft((await send(remove, 'artifact.list', 'POST', '/v1/artifacts/read', headers([crewId]))).statusCode).toBe(200);

      // A Crew root names a Crew: another kind of Artifact stays closed.
      for (const [root, effect, method, path, body] of [
        [get, 'artifact.get', 'GET', `/v1/artifacts/${doc}`, undefined],
        [edit, 'artifact.get', 'GET', `/v1/artifacts/${doc}`, undefined],
        [edit, 'artifact.update', 'POST', `/v1/artifacts/${doc}`, update()],
        [edit, 'artifact.update', 'GET', `/v1/artifacts/${doc}/access/recipients`, undefined],
        [edit, 'artifact.update', 'POST', `/v1/artifacts/${crewId}`, update('doc')],
        [edit, 'artifact.update', 'POST', `/v1/artifacts/${crewId}`, withoutKind],
        [remove, 'artifact.list', 'POST', '/v1/artifacts/read', headers([doc])],
        [remove, 'artifact.list', 'POST', '/v1/artifacts/read', headers([crewId, doc])],
        [remove, 'artifact.delete', 'DELETE', `/v1/artifacts/${doc}/revision/1/1`, undefined],
        [create, 'artifact.create', 'POST', '/v1/artifacts', record('doc')],
        [create, 'artifact.create', 'POST', '/v1/artifacts', { ...record(CREW_ARTIFACT_KIND_V1), id: doc }],
        [create, 'artifact.create', 'POST', '/v1/artifacts', unclassified],
        [list, 'artifact.list', 'GET', '/v1/artifacts?limit=500', undefined],
        [list, 'artifact.list', 'GET', '/v1/artifacts?limit=500&unclassified=true', undefined],
        [list, 'artifact.list', 'GET', `/v1/artifacts?kinds=${encodeURIComponent(JSON.stringify([CREW_ARTIFACT_KIND_V1, 'doc']))}`, undefined],
        [list, 'artifact.list', 'GET', `${crewsPage}&includeBody=true`, undefined],
        // Each Action spends only the calls it makes.
        [list, 'artifact.get', 'GET', `/v1/artifacts/${crewId}`, undefined],
        [list, 'artifact.update', 'POST', `/v1/artifacts/${crewId}`, update()],
        [get, 'artifact.update', 'POST', `/v1/artifacts/${crewId}`, update()],
        [get, 'artifact.get', 'POST', `/v1/artifacts/${crewId}`, update()],
        [get, 'artifact.delete', 'DELETE', `/v1/artifacts/${crewId}/revision/1/1`, undefined],
        [edit, 'artifact.delete', 'DELETE', `/v1/artifacts/${crewId}/revision/1/1`, undefined],
        // A delete names the revision the person reviewed.
        [remove, 'artifact.delete', 'DELETE', `/v1/artifacts/${crewId}`, undefined],
      ] as const) {
        expect.soft((await send(root, effect, method, path, body)).statusCode, `${root.binding.actionId} ${effect} ${method} ${path}`).toBe(401);
      }
      expect(await db.artifact.findUnique({ where: { id: doc }, select: { headerVersion: true, deletedAt: true } }))
        .toEqual({ headerVersion: 1, deletedAt: null });

      // A token given List artifacts by name reads the pages of titles, never the contents.
      const inventory = await (await minter(['artifact.list']))('artifact.list');
      const page = '/v1/artifacts?limit=500&includeStoredSize=true&browserListed=true';
      const documents = await send(inventory, 'artifact.list', 'GET', page);
      expect.soft(documents.statusCode, documents.body).toBe(200);
      for (const [effect, method, path, body] of [
        ['artifact.list', 'GET', `${page}&includeBody=true`, undefined],
        ['artifact.list', 'GET', `/v1/artifacts/${doc}`, undefined],
        ['artifact.get', 'GET', `/v1/artifacts/${doc}`, undefined],
        ['artifact.list', 'POST', '/v1/artifacts', record('doc')],
      ] as const) expect.soft((await send(inventory, effect, method, path, body)).statusCode, `${effect} ${method} ${path}`).toBe(401);
      await expect((await minter(['artifact.list'], true))('artifact.list')).rejects.toMatchObject({ code: 'credential_scope_denied', grantReason: 'target_not_granted' });

      // The token's own Action list and target scope still decide first.
      await expect(listOnly('crews.update')).rejects.toMatchObject({ code: 'credential_scope_denied' });
      const scopedMint = await minter(CREW_ACTION_IDS_V1, true);
      await expect(scopedMint('crews.list')).rejects.toMatchObject({ code: 'credential_scope_denied', grantReason: 'target_not_granted' });
      const scopedRead = await send(await scopedMint('crews.get'), 'artifact.get', 'GET', `/v1/artifacts/${crewId}`);
      expect(scopedRead.statusCode, scopedRead.body).toBe(403);

      // The Artifact routes still decide whose Crew it is.
      expect.soft((await send(get, 'artifact.get', 'GET', `/v1/artifacts/${foreignCrew}`)).statusCode).toBe(404);
      expect.soft((await send(edit, 'artifact.update', 'POST', `/v1/artifacts/${foreignCrew}`, update())).statusCode).toBe(404);
      expect.soft((await send(remove, 'artifact.delete', 'DELETE', `/v1/artifacts/${foreignCrew}/revision/1/1`)).statusCode).toBe(404);

      const removed = await send(remove, 'artifact.delete', 'DELETE', `/v1/artifacts/${crewId}/revision/2/1`);
      expect.soft(removed.statusCode, removed.body).toBe(200);
    } finally { await app.close(); }
  });

  // Admission decides a target-restricted token's Account-wide writes once; Home's own-Machine arm then
  // serves untargeted tokens (a remote assistant's OAuth grant included) on their signed original effect.
  it('refuses a target-restricted token Account-wide writes at admission and serves untargeted roots on their own Machine', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const other = await db.account.create({ data: { encryptionMode: 'plain' } });
    const installMachine = async (accountId: string) => {
      const keys = installationKeyPairFixture();
      const installationId = crypto.randomUUID();
      const machine = await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      } });
      return { keys, installationId, machineId: machine.id };
    };
    const own = await installMachine(account.id);
    const foreign = await installMachine(other.id);
    const target = { kind: 'machine', machineId: own.machineId } as const;
    const oauth = { resource: 'https://home.happier.example/mcp', scope: 'mcp:tools' };
    const minter = async (grant: typeof API_TOKEN_FULL_GRANT_V1) => {
      const token = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
        label: plainPrivateLabel('Remote assistant'), grant });
      const principal = await auth.verifyPat(token.token);
      if (!principal.ok) throw new Error('Expected admitted OAuth token');
      return async (actionId: string) => auth.mintExternalActionExecutionAuthorization({
        accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
        principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
        actionId, machineId: own.machineId, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
      }, {});
    };
    const mintUntargeted = await minter({ ...API_TOKEN_FULL_GRANT_V1, oauth });
    const mintMachineScoped = await minter({ ...API_TOKEN_FULL_GRANT_V1, oauth, targets: { sessions: [], machines: [own.machineId] } });
    const verify = (root: Awaited<ReturnType<typeof mintUntargeted>>, effectActionId: string, method: string, path: string,
      signer = own) => verifyExternalActionDomainExecutionRequest({
      authorizationToken: root.token, effectActionId, encodedTarget: encodeExternalActionResolvedTargetV1(target),
      machineSignature: signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId, target,
        installationId: signer.installationId, requestId: root.binding.requestId, method, path, body: undefined,
        privateKey: signer.keys.secretKey }),
      method, path, body: undefined,
    });

    // Account-wide writes of a Machine-scoped token, with the reason passed through unchanged.
    for (const actionId of ['artifact.update', 'artifact.public_link.create', 'workflow.run.cancel', 'projects.workspace.update',
      'connectedServices.quota.refresh', 'usage.sources.dismiss', 'growth.social.post.delete', 'widgets.item.add',
      'providers.connections.delete']) {
      await expect(mintMachineScoped(actionId), actionId)
        .rejects.toMatchObject({ code: 'credential_scope_denied', grantReason: 'target_not_granted' });
    }
    // The Machine-keyed template copy and Actions with a Machine placement keep their Machine scope.
    for (const actionId of ['template.instantiate', 'providers.connections.enabled.set', 'workflow.definition.update']) {
      await expect(mintMachineScoped(actionId), actionId).resolves.toMatchObject({ binding: { actionId } });
    }

    // An untargeted root spends its own effect on its own Machine; not another effect, not another person's Machine.
    const deletePath = `/v1/growth/social/scheduled-posts/${crypto.randomUUID()}`;
    const untargeted = await mintUntargeted('growth.social.post.delete');
    expect(await verify(untargeted, 'growth.social.post.delete', 'DELETE', deletePath))
      .toMatchObject({ effectActionId: 'growth.social.post.delete', principal: { accountId: account.id } });
    expect(await verify(untargeted, 'growth.social.post.delete', 'DELETE', deletePath, foreign)).toBeNull();
    expect(await verify(untargeted, 'artifact.delete', 'DELETE', `/v1/artifacts/${crypto.randomUUID()}`)).toBeNull();
    // So are its reads that answer for the whole Account.
    await expect(mintMachineScoped('mcp.servers.list')).rejects.toMatchObject({ code: 'credential_scope_denied', grantReason: 'target_not_granted' });
  });

  it('reopens the saved Account MCP catalog for its admitted Agent Session read', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'session-host', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/agent', happyHomeDir: '/home/agent/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(),
      metadata: '{}', encryptionMode: 'plain' } });
    await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'source' } });
    const catalog = McpServerCatalogV1Schema.parse({ v: 1, bindings: [], servers: [{
      id: 'mcp-parity', name: 'mcp-parity', transport: 'stdio', env: {}, stdio: { command: 'parity', args: [] },
      createdAt: 1, updatedAt: 1,
    }] });
    const content = { t: 'plain' as const, v: catalog };
    const written = await inTx(tx => mutateMcpServerCatalogRowInTx(tx, { accountId: account.id,
      mutation: { content, expectedRevision: 'absent', sourceSettingsVersion: account.settingsVersion,
        referencedSavedSecretIds: [], savedSecretRevisions: [] } }));
    expect(written.status).toBe('updated');
    if (written.status !== 'updated') throw new Error('Expected the saved MCP catalog');

    const resolveCurrentSessionMachine = async () => machine.id;
    const target = { kind: 'machine', machineId: machine.id } as const;
    const actionId = 'mcp.servers.read';
    const requestId = crypto.randomUUID();
    const root = await auth.mintExternalActionExecutionAuthorization({
      accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
      authentication: { kind: 'terminal', tokenEpoch: account.tokenEpoch },
      actionId, machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: null, requestId },
      sessionActionSource: { machineId: machine.id, installationId },
    }, { resolveCurrentSessionMachine });
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
    enableAuthentication(app);
    registerAccountEncryptionRoutes(app);
    registerMcpServerCatalogRoutes(app);
    registerAccountSettingsRoutes(app);
    const request = (method: 'GET' | 'POST', path: string, body?: unknown) => app.inject({
      method, url: path, ...(body === undefined ? {} : { payload: JSON.stringify(body) }), headers: {
        ...currentAccountStoredContentCompatibilityHeaders,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
          effectActionId: actionId, target, installationId, requestId, method, path, body, privateKey: keys.secretKey }),
      },
    });
    try {
      const currentness = await request('GET', '/v1/account/encryption/currentness');
      expect(currentness.statusCode, currentness.body).toBe(200);
      const response = await request('GET', MCP_SERVER_CATALOG_ROWS_ROUTE_V1);
      expect(response.statusCode, response.body).toBe(200);
      const expected = { status: 'present', content, revision: written.revision };
      expect(McpServerCatalogRowReadResponseV1Schema.parse(response.json())).toEqual(expected);

      const settings = await request('GET', '/v2/account/settings');
      expect(settings.statusCode, settings.body).toBe(401);
      expect(settings.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
      const mutation = await request('POST', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { content: null,
        expectedRevision: written.revision, referencedSavedSecretIds: [], savedSecretRevisions: [] });
      expect(mutation.statusCode, mutation.body).toBe(401);
      expect(mutation.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
      const retained = await request('GET', MCP_SERVER_CATALOG_ROWS_ROUTE_V1);
      expect(McpServerCatalogRowReadResponseV1Schema.parse(retained.json())).toEqual(expected);
    } finally { await app.close(); }
  });

  it('settles the approved Hosted Remove effect under its original scoped Action credential', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const artifact = await db.artifact.create({ data: {
      id: crypto.randomUUID(), accountId: account.id,
      header: decodeBase64(encodePlainArtifactStoredContent({ name: 'Hosted view' }), 'base64'),
      body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Saved view definition' }), 'base64'),
      dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const view = await db.dataView.create({ data: {
      accountId: account.id, viewArtifactId: artifact.id, sourceKind: 'analytics_view',
      sourceRef: { kind: 'analytics_view' }, revision: 1, hostedSourceCiphertext: new Uint8Array([1, 2, 3]),
      rowLimit: 100, outputBytesLimit: 8192,
    } });
    const now = new Date();
    const automation = await db.automation.create({ data: {
      accountId: account.id, name: 'Hosted view fixture', templateCiphertext: 'opaque', templateVersion: 1,
      cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
      triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt: now, nextRunAt: now } },
    }, include: { triggers: true } });
    const trigger = automation.triggers[0]!;
    const run = await db.automationRun.create({ data: {
      accountId: account.id, linkedAccountId: account.id, automationId: automation.id, scheduledAt: now, dueAt: now, state: 'succeeded',
      cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
      triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: trigger.revision,
      causeOccurredAt: now, causeScheduledFor: now, occurrenceKey: crypto.randomUUID(),
      dataViewResultCiphertext: new Uint8Array([4, 5, 6]), dataViewResultRowCount: 1,
    } });
    const target = { kind: 'machine', machineId: machine.id } as const;
    const actionId = HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1;
    const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [], ids: [actionId] } };
    const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
      label: plainPrivateLabel('Hosted Data View withdrawal'), grant });
    const principal = await auth.verifyPat(pat.token);
    if (!principal.ok) throw new Error('Expected admitted API token');
    const payload = { viewArtifactId: artifact.id };
    const root = await auth.mintExternalActionExecutionAuthorization({
      accountId: account.id, serverIdentityId: await getOrCreateServerIdentityId(),
      principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
      actionId, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
    }, { input: payload });
    const url = getActionSpec(actionId).serverTransport!.path;
    const headers = {
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
      [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
      [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
        effectActionId: actionId, target, installationId, requestId: root.binding.requestId, method: 'POST', path: url,
        body: payload, privateKey: keys.secretKey }),
    };

    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerHostedDataViewRemovalRoute(app);
    try {
      const raw = await app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${pat.token}` } });
      expect(raw.statusCode).toBe(403);
      const tampered = await app.inject({ method: 'POST', url, headers, payload: { viewArtifactId: crypto.randomUUID() } });
      expect(tampered.statusCode).toBe(401);
      expect(await db.dataView.findUnique({ where: { id: view.id }, select: { id: true } })).toEqual({ id: view.id });
      expect(await db.automationRun.findUnique({ where: { id: run.id }, select: { dataViewResultRowCount: true } }))
        .toEqual({ dataViewResultRowCount: 1 });

      const routed = await app.inject({ method: 'POST', url, payload, headers });
      expect(routed.statusCode, routed.body).toBe(200);
      expect(routed.json()).toEqual({ ok: true });
      expect(await db.dataView.findUnique({ where: { id: view.id } })).toBeNull();
      expect(await db.automationRun.findUnique({ where: { id: run.id },
        select: { dataViewResultCiphertext: true, dataViewResultRowCount: true } }))
        .toEqual({ dataViewResultCiphertext: null, dataViewResultRowCount: null });
      expect(await db.artifact.findUnique({ where: { id: artifact.id }, select: { deletedAt: true } }))
        .toEqual({ deletedAt: null });
    } finally { await app.close(); }
  });


  it('scopes signed Workflow Project Trust reads and grants to their admitted Home and authority', async () => {
    const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const homeId = await getOrCreateServerIdentityId();
    const target = { kind: 'machine', machineId: machine.id } as const;
    const project = { serverId: homeId, projectId: crypto.randomUUID() };
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerProjectTrustRoutes(app);
    try {
      const signedPort = async (
        actionId: typeof WORKFLOW_DEFINITION_GET_ACTION_ID_V1 | typeof WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1 | typeof APPROVAL_REQUEST_DECIDE_ACTION_ID_V1
          | 'projects.trust.list' | 'projects.trust.revoke',
        approvalDecisionAdmission?: { artifactId: string; decision: 'approve' | 'reject' },
      ) => {
        const requestId = crypto.randomUUID();
        const root = await auth.mintExternalActionExecutionAuthorization({
          accountId: account.id, serverIdentityId: homeId, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
          actionId, machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43), approvalDecisionAdmission,
        });
        return (path: string, body: Record<string, unknown>, automationCeiling = false,
          reviewedChild?: ReturnType<typeof createRepositoryWorkflowTrustApprovalHttpProofV1>, signer = keys.secretKey) => app.inject({
          method: 'POST', url: path, payload: body, headers: {
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            ...(reviewedChild ? { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild) } : {}),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
              effectActionId: actionId, target, installationId, requestId, method: 'POST', path, body, privateKey: signer, reviewedChild }),
            ...(automationCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}),
          },
        });
      };
      const save = await signedPort(WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1);
      const get = await signedPort(WORKFLOW_DEFINITION_GET_ACTION_ID_V1);
      const readPath = `${PROJECT_TRUST_ROUTE_V1}/read`;
      const mutatePath = `${PROJECT_TRUST_ROUTE_V1}/mutate`;
      const scope = { project, purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1 };
      const content = { t: 'plain' as const, v: { project, digestsByPath: { '.happier/workflows/check.yaml': 'a'.repeat(64) } } };
      const grant = { ...scope, expectedRevision: 'absent', content };
      const initial = await get(readPath, scope);
      expect(initial.statusCode, initial.body).toBe(200);
      expect(initial.json()).toEqual({ status: 'absent' });
      expect((await get(readPath, { ...scope, project: { ...project, serverId: 'other-home' } })).statusCode).toBe(401);
      expect((await get(PROJECT_TRUST_MIGRATION_LIST_PATH_V1, {})).statusCode).toBe(401);
      expect((await get(mutatePath, grant)).statusCode).toBe(401);
      const narrowed = await save(mutatePath, grant, true);
      expect(narrowed.statusCode, narrowed.body).toBe(403);
      expect(narrowed.json()).toEqual({ error: 'present_user_required' });
      const saved = await save(mutatePath, grant);
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toMatchObject({ status: 'updated', revision: 0 });
      const reopened = await get(readPath, scope);
      expect(reopened.statusCode, reopened.body).toBe(200);
      expect(reopened.json()).toEqual({ status: 'present', revision: 0, content });

      const pendingId = crypto.randomUUID();
      const unclaimedId = crypto.randomUUID();
      const peer = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
      const otherId = crypto.randomUUID();
      const kind = deriveArtifactStoredKindV1({ kind: APPROVAL_ARTIFACT_KINDS_V1.builtIn, subjectIndexKey: 'fixture-subject' });
      for (const [id, accountId, approvalState] of [[pendingId, account.id, 'executing'], [unclaimedId, account.id, 'open'],
        [otherId, peer.id, 'executing']] as const) {
        await db.artifact.create({ data: { id, accountId, kind, approvalState,
          header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
      }
      const reviewed = { ...grant, expectedRevision: 0, content: { ...content, v: {
        ...content.v, digestsByPath: { '.happier/workflows/check.yaml': 'b'.repeat(64) },
      } } };
      const proof = (artifactId: string, mutation: ProjectWorkflowTrustMutationRequestV1) =>
        createRepositoryWorkflowTrustApprovalHttpProofV1({ accountId: account.id, artifactId, mutation });
      const decision = await signedPort(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: pendingId, decision: 'approve' });
      const reject = await signedPort(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: pendingId, decision: 'reject' });
      const foreign = await signedPort(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: otherId, decision: 'approve' });
      const unclaimed = await signedPort(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: unclaimedId, decision: 'approve' });
      const withdrawal = { ...reviewed, content: null };
      const wrongSigner = await decision(mutatePath, reviewed, false, proof(pendingId, reviewed), installationKeyPairFixture().secretKey);
      expect(wrongSigner.statusCode).toBe(401);
      expect(wrongSigner.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'machine_signature' });
      for (const denied of [
        await save(mutatePath, withdrawal),
        await decision(mutatePath, withdrawal, false, proof(pendingId, withdrawal)),
        await decision(mutatePath, reviewed),
        await unclaimed(mutatePath, reviewed, false, proof(unclaimedId, reviewed)),
        await reject(mutatePath, reviewed, false, proof(pendingId, reviewed)),
        await foreign(mutatePath, reviewed, false, proof(otherId, reviewed)),
        await decision(mutatePath, reviewed, false, proof(otherId, reviewed)),
        await decision(mutatePath, { ...reviewed, project: { ...project, projectId: crypto.randomUUID() } }, false, proof(pendingId, reviewed)),
        await decision(mutatePath, { ...reviewed, content }, false, proof(pendingId, reviewed)),
      ]) {
        expect(denied.statusCode).toBe(401);
        expect(denied.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'workflow_run_purpose' });
      }
      const approved = await decision(mutatePath, reviewed, false, proof(pendingId, reviewed));
      expect(approved.statusCode, approved.body).toBe(200);
      expect((await get(readPath, scope)).json()).toEqual({ status: 'present', revision: 1, content: reviewed.content });

      const list = await signedPort('projects.trust.list');
      const listed = await list(PROJECT_TRUST_MIGRATION_LIST_PATH_V1, { project });
      expect(listed.statusCode, listed.body).toBe(200);
      expect(listed.json()).toEqual({ rows: [{ ...scope, revision: 1, content: reviewed.content }] });
      const revoke = await signedPort('projects.trust.revoke');
      const revokeProject = { project, expectedRevision: 'absent', content: null };
      expect((await list(mutatePath, revokeProject)).statusCode).toBe(401);
      const revoked = await revoke(mutatePath, revokeProject);
      expect(revoked.statusCode, revoked.body).toBe(200);
      expect(revoked.json()).toMatchObject({ status: 'updated', revision: 2 });
      expect((await get(readPath, scope)).json()).toEqual({ status: 'deleted', revision: 2 });
    } finally { await app.close(); }
  });

  it('admits only signed History root requests and keeps Session record access requester-scoped', async () => {
    const requester = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'e2ee' } });
    const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: custodian.id,
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
    } });
    const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
      principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
    expect(grant).toMatchObject({ kind: 'saved' });
    const createPlainSession = (accountId: string) => db.session.create({
      data: { accountId, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' },
    });
    const session = await createPlainSession(requester.id);
    const foreign = await createPlainSession(custodian.id);
    await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id, sessionId: session.id, data: 'source' } });
    const resolveCurrentSessionMachine = async () => machine.id;
    const actionId = USAGE_HISTORY_ACTION_IDS.read;
    const target = { kind: 'machine', machineId: machine.id } as const;
    const requestId = crypto.randomUUID();
    const root = await auth.mintExternalActionExecutionAuthorization({
      accountId: requester.id, serverIdentityId: await getOrCreateServerIdentityId(),
      authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, actionId,
      machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: null, requestId },
      sessionActionSource: { machineId: machine.id, installationId },
    }, { resolveCurrentSessionMachine });

    type Request = { method: 'GET' | 'POST' | 'PUT'; path: string; body?: object; sessionId?: string; effectActionId?: string; signed?: boolean };
    const signature = ({ method, path, body, effectActionId = actionId }: Request) =>
      signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId,
        target, installationId, requestId, method, path, body: body === undefined ? undefined : projectNativeJsonValueForTransport(body), privateKey: keys.secretKey });
    const verify = (request: Request) => verifyExternalActionDomainExecutionRequest({
      authorizationToken: root.token, effectActionId: request.effectActionId ?? actionId,
      encodedTarget: encodeExternalActionResolvedTargetV1(target), method: request.method, path: request.path,
      body: request.body === undefined ? undefined : projectNativeJsonValueForTransport(request.body), resolveCurrentSessionMachine,
      ...(request.sessionId ? { sessionRouteTarget: { kind: 'session', sessionId: request.sessionId } } : {}),
      machineSignature: request.signed === false ? '' : signature(request),
    });
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, session: [session.id] });
    const evidence = { nowMs: 200, requests: [{ query, sessionIds: [session.id] }] };
    const pageScope = { sessionId: session.id, scope: 'all', roles: ['user', 'agent', 'event'] } as const;
    const page = buildSessionMessagesPath({ ...pageScope, beforeSeq: 42 });
    const address = getUsageSessionFactRecordAddress('work');
    const write = (subject = session) => ({
      method: 'PUT' as const, path: `/v2/sessions/${subject.id}/system-records`, sessionId: subject.id,
      body: { address, content: { t: 'plain' as const, v: createUsageSessionWorkFactsV1({
        id: subject.id, seq: subject.seq, metadata: null, agentState: null,
      }, { status: 'available' }) } },
    });
    const currentness = { method: 'GET', path: '/v1/account/encryption/currentness' } as const;
    for (const request of [
      currentness,
      { method: 'POST', path: USAGE_SESSION_EVIDENCE_PATH, body: evidence },
      { method: 'POST', path: '/v2/usage/query', body: usageQueryToAnalyticsRequest(query, 200) },
      { method: 'GET', path: page, sessionId: session.id },
      write(),
    ] satisfies Request[]) {
      expect(await verify(request), request.path).not.toBeNull();
    }
    for (const [label, request] of [
      ['non-Usage address', { ...write(), body: { ...write().body, address: { owner: 'host', namespace: 'memory',
        kind: 'synopsis.v1', localId: 'synopsis' } } }],
      ['different effect', { ...currentness, effectActionId: 'session.transcript.get' }],
      ['unsigned', { ...currentness, signed: false }],
      ['missing beforeSeq', { method: 'GET', path: buildSessionMessagesPath(pageScope), sessionId: session.id }],
      ['non-numeric beforeSeq', { method: 'GET', path: page.replace('beforeSeq=42', 'beforeSeq=invalid'), sessionId: session.id }],
      ['different route', { method: 'GET', path: `/v1/sessions/${session.id}`, sessionId: session.id }],
    ] satisfies [string, Request][]) {
      expect(await verify(request), label).toBeNull();
    }

    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
    enableAuthentication(app);
    registerSessionSystemRecordRoutes(app);
    try {
      expect(await initializeSessionSystemRecordsProtocolV1Activation(db)).toBe(true);
      const put = (request: ReturnType<typeof write>) => app.inject({
        method: request.method, url: request.path, payload: request.body,
        headers: {
          ...currentAccountStoredContentCompatibilityHeaders,
          [SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER]: SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE,
          [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
          [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
          [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
          [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signature(request),
        },
      });
      const accepted = await put(write());
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(SessionSystemRecordStoredUpsertResponseSchema.parse(accepted.json()).record).toMatchObject({
        address, content: write().body.content,
      });
      const refused = await put(write(foreign));
      expect(refused.statusCode, refused.body).toBe(404);
      expect(refused.json()).toMatchObject({ code: 'plugin_session_not_found' });
      expect(await db.sessionSystemRecord.count({ where: { sessionId: foreign.id } })).toBe(0);
    } finally {
      resetSessionSystemRecordsProtocolV1ActivationForTests();
      await app.close();
    }
  });

  async function createForeignMachineSecurityMutationFixture() {
    const createAccount = () => db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const owner = await createAccount();
    const guest = await createAccount();
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: owner.id,
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
    } });
    const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
      principal: { kind: 'account', accountId: guest.id }, level: 'view' }));
    expect(grant).toMatchObject({ kind: 'saved' });
    const session = await db.session.create({ data: {
      accountId: guest.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain',
    } });
    await db.accessKey.create({ data: { accountId: guest.id, machineId: machine.id, sessionId: session.id, data: 'source' } });
    const makeToken = (accountId: string) => auth.createApiToken({
      accountId, tokenId: crypto.randomUUID(), label: plainPrivateLabel('test credential'),
    });
    const ownerToken = await makeToken(owner.id);
    const homeId = await getOrCreateServerIdentityId();
    const resolveCurrentSessionMachine = async () => machine.id;
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
    app.decorate('disconnectAccountSockets', () => {});
    enableAuthentication(app);
    registerAccountApiTokenManagementRoutes(app);
    registerAccountSessionsSignOutEverywhereRoute(app);
    artifactsRoutes(app);
    const signedRequest = async (actionId: string, method: 'GET' | 'POST', path: string, body?: Record<string, unknown>,
      caller: Readonly<{ account: typeof guest; session: typeof session; sender?: string }> = { account: guest, session }, signedBody = body) => {
      const requestId = crypto.randomUUID();
      const installationId = machine.installationId!;
      const target = { kind: 'machine', machineId: machine.id } as const;
      const root = await auth.mintExternalActionExecutionAuthorization({ accountId: caller.account.id, serverIdentityId: homeId,
        authentication: { kind: 'terminal', tokenEpoch: caller.account.tokenEpoch }, actionId,
        machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43),
        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: caller.session.id, starterDepth: 0, turnDepth: 0 },
          sourceTurnId: 'turn', callerPermissionMode: null, requestId,
          ...(caller.sender ? { actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: homeId, accountId: caller.sender },
            persona: { serverId: homeId, sessionId: caller.session.id }, origin: null } } : {}) },
        sessionActionSource: { machineId: machine.id, installationId },
      }, { resolveCurrentSessionMachine });
      return app.inject({ method, url: path, ...(body ? { payload: body } : {}), headers: {
        ...currentAccountStoredContentCompatibilityHeaders,
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
          effectActionId: actionId, target, installationId, requestId, method, path, body: signedBody, privateKey: keys.secretKey }),
      } });
    };
    const signedPost = (actionId: string, path: string, body: Record<string, unknown>) => signedRequest(actionId, 'POST', path, body);
    return { app, owner, guest, machine, ownerToken, makeToken, signedPost, signedRequest };
  }

  it('shares a guest\'s secret for their approved signed Action, not for the bare sign-in that Machine holds', async () => {
    const { app, guest, owner, machine, signedPost } = await createForeignMachineSecurityMutationFixture();
    registerSavedSecretResourceRoutes(app);
    registerAccountSignInRoutes(app);
    await db.userRelationship.create({ data: { fromUserId: guest.id, toUserId: owner.id, status: 'friend' } });
    const actionId = 'secrets.shared.grants.set';
    const path = getActionSpec(actionId).serverTransport!.path;
    const resourceId = crypto.randomUUID();
    const input = { resourceId, expectedRevision: 1, accountGrants: [owner.id], teamGrants: [], groupGrants: [] };
    const sharedWith = async () => (await db.savedSecretAccountGrant.findMany({ where: { resourceId } })).map(grant => grant.accountId);
    try {
      expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: guest.id, resourceId, displayName: 'Fixture', kind: 'token',
        encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Fixture', kind: 'token', value: 'test-value' } } })))
        .toMatchObject({ ok: true });
      const bare = (token: string, url: string, payload: object) => app.inject({ method: 'POST', url, payload,
        headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` } });
      const person = await auth.createToken(guest.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
      const made = await bare(person, ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, { machineId: machine.id });
      expect(made.statusCode, made.body).toBe(200);
      const refused = await bare(made.json().token, path, input);
      expect({ status: refused.statusCode, body: refused.json() }).toEqual({ status: 403, body: { error: 'present_user_required' } });
      expect(await sharedWith()).toEqual([]);
      const shared = await signedPost(actionId, path, input);
      expect(shared.statusCode, shared.body).toBe(200);
      expect(await sharedWith()).toEqual([owner.id]);
    } finally { await app.close(); }
  });

  it('keeps a document from a person\'s own Session on another person\'s Machine in that person\'s Account', async () => {
    const { app, owner, guest, machine, signedRequest } = await createForeignMachineSecurityMutationFixture();
    const record = () => ({ id: crypto.randomUUID(), kind: deriveArtifactStoredKindV1({ kind: 'doc' }),
      header: encodePlainArtifactStoredContent({ kind: 'doc', title: 'Note' }), body: encodePlainArtifactStoredContent({ body: 'hello' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
    const accountOf = async (id: string) => (await db.artifact.findUnique({ where: { id }, select: { accountId: true } }))?.accountId;
    const change = { header: encodePlainArtifactStoredContent({ kind: 'doc', title: 'Changed' }), expectedHeaderVersion: 1 };
    try {
      const note = record();
      const created = await signedRequest('artifact.create', 'POST', '/v1/artifacts', note);
      expect(created.statusCode, created.body).toBe(200);
      expect(await accountOf(note.id)).toBe(guest.id);
      const read = await signedRequest('artifact.get', 'GET', `/v1/artifacts/${note.id}`);
      expect(read.statusCode, read.body).toBe(200);
      const updated = await signedRequest('artifact.update', 'POST', `/v1/artifacts/${note.id}`, change);
      expect(updated.statusCode, updated.body).toBe(200);
      expect(updated.json()).toMatchObject({ success: true });

      // The owner's own Agent on the same Machine writes to the owner's Account.
      const ownerSession = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
      await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: ownerSession.id, data: 'source' } });
      const ownerNote = record();
      const byOwner = await signedRequest('artifact.create', 'POST', '/v1/artifacts', ownerNote, { account: owner, session: ownerSession });
      expect(byOwner.statusCode, byOwner.body).toBe(200);
      expect(await accountOf(ownerNote.id)).toBe(owner.id);

      // In the owner's Session the owner's root carries the work of whoever sent the message; a guest's document isn't the owner's.
      for (const [sender, status] of [[owner.id, 200], [guest.id, 401]] as const) {
        const sent = record();
        const response = await signedRequest('artifact.create', 'POST', '/v1/artifacts', sent, { account: owner, session: ownerSession, sender });
        expect(response.statusCode, response.body).toBe(status);
        expect(await accountOf(sent.id)).toBe(status === 200 ? owner.id : undefined);
      }

      // The guest reaches neither the owner's Account nor the owner's document, and a Team keeps its own rule.
      for (const [label, body] of [
        ['the owner\'s Account', { ...record(), owner: { kind: 'account', accountId: owner.id } }],
        ['a Team', { ...record(), owner: { kind: 'team', teamId: crypto.randomUUID() } }],
        ['an approval request', { ...record(), approvalState: 'open' }],
      ] as const) {
        const refused = await signedRequest('artifact.create', 'POST', '/v1/artifacts', body);
        expect(refused.statusCode, `${label}: ${refused.body}`).toBe(401);
        expect(await accountOf(body.id), label).toBeUndefined();
      }
      expect((await signedRequest('artifact.create', 'POST', '/v1/artifacts', { ...record(), id: ownerNote.id })).statusCode).toBeGreaterThanOrEqual(400);
      expect((await signedRequest('artifact.get', 'GET', `/v1/artifacts/${ownerNote.id}`)).statusCode).toBe(404);
      expect((await signedRequest('artifact.update', 'POST', `/v1/artifacts/${ownerNote.id}`, change)).statusCode).toBe(404);
      expect((await signedRequest('artifact.get', 'POST', '/v1/artifacts', record())).statusCode).toBe(401);
    } finally { await app.close(); }
  });

  it.each(['person', 'session', 'workflowRun'] as const)('accepts a document version for a signed %s caller on another person\'s Machine', async kind => {
    const { app, guest, signedRequest } = await createForeignMachineSecurityMutationFixture();
    const artifactId = crypto.randomUUID();
    const callerId = crypto.randomUUID();
    const actor = kind === 'session' ? { kind, sessionId: callerId } as const : kind === 'workflowRun' ? { kind, runId: callerId } as const : undefined;
    try {
      const created = await signedRequest('artifact.create', 'POST', '/v1/artifacts', { id: artifactId, kind: deriveArtifactStoredKindV1({ kind: 'doc' }),
        header: encodePlainArtifactStoredContent({ kind: 'doc', title: 'Note' }), body: encodePlainArtifactStoredContent({ body: 'hello' }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
      expect(created.statusCode, created.body).toBe(200);
      const input = { artifactId, bodyVersion: 1 };
      const { path, body: bound } = bindArtifactRevisionAcceptHttpRequestV1(input, actor);
      const body = bound as Record<string, unknown>;
      const accept = (sent: Record<string, unknown>, signed = sent) =>
        signedRequest('artifact.revisions.accept', 'POST', path, sent, undefined, signed);
      const refusedBodies = [
        await accept({ ...input, actor: { kind: 'session', sessionId: 'unsigned' } }, body),
        await accept({ ...body, extra: true }),
      ];
      expect(refusedBodies.map(response => response.statusCode)).toEqual([401, 400]);
      expect(await db.artifactRevisionAcceptance.count({ where: { artifactId } })).toBe(0);
      const accepted = await accept(body);
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(await db.artifactRevisionAcceptance.findFirstOrThrow({ where: { artifactId } }))
        .toMatchObject({ bodyVersion: 1, acceptedBy: guest.id, actorKind: kind, actorId: actor ? callerId : null });
    } finally { await app.close(); }
  });

  it('applies signed approval profile changes to the Session requester on a foreign Machine', async () => {
    const { app, guest, ownerToken, makeToken, signedPost } = await createForeignMachineSecurityMutationFixture();
    try {
      const guestToken = await makeToken(guest.id);
      const bindActionId = 'account.apiTokens.approvalProfile.bind';
      const retryActionId = 'account.apiTokens.approvalProfile.retry';
      const binding = { profileId: READ_ONLY_APPROVAL_PROFILE_ID };
      const bind = { tokenId: guestToken.tokenId, profileUpdate: { kind: 'bind', binding, actions: null } };
      const retry = { ...bind, profileUpdate: { ...bind.profileUpdate, kind: 'retry' } };
      const update = (actionId: string, body: typeof bind) => signedPost(actionId, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, body);
      const mismatched = await update(retryActionId, bind);
      expect(mismatched.statusCode, mismatched.body).toBe(401);
      expect(mismatched.json()).toEqual({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
      const otherAccount = await update(bindActionId, { ...bind, tokenId: ownerToken.tokenId });
      expect(otherAccount.statusCode, otherAccount.body).toBe(403);
      expect(otherAccount.json()).toEqual({ error: 'api_token_required' });
      for (const [actionId, body] of [
        [bindActionId, bind],
        [retryActionId, retry],
      ] as const) {
        const response = await update(actionId, body);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ apiToken: { tokenId: guestToken.tokenId, grant: { approvalProfile: binding } } });
      }
    } finally { await app.close(); }
  });

  it('revokes only the Session requester’s API tokens from a foreign Machine, and leaves signing out everywhere to their own App', async () => {
    const { app, owner, guest, makeToken, signedPost } = await createForeignMachineSecurityMutationFixture();
    try {
      const tokens = (accountId: string) => db.accountApiToken.count({ where: { accountId } });
      const guestToken = await makeToken(guest.id);
      // 7dcd86cde7f: signing out everywhere takes the person's own App sign-in.
      const signOut = await signedPost('account.sessions.signOutEverywhere', ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1, { revokeApiTokens: true });
      expect(signOut.statusCode, signOut.body).toBe(403);
      expect(signOut.json()).toEqual({ error: 'present_user_required' });
      expect(await tokens(guest.id)).toBe(1);
      const revoked = await signedPost('account.apiTokens.revokeAll', ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, {});
      expect(revoked.statusCode, revoked.body).toBe(200);
      expect(revoked.json()).toEqual({ revokedCount: 1, revokedTokenIds: [guestToken.tokenId] });
      expect(await tokens(guest.id)).toBe(0);
      expect(await tokens(owner.id)).toBe(1);
    } finally { await app.close(); }
  });

  it('confines Source creation and checkout linking to the requester’s existing checkout row', async () => {
    const homeId = await getOrCreateServerIdentityId();
    const actionId = 'projects.sources.create';
    const key = { kind: 'workspace-ref', serverId: homeId, id: crypto.randomUUID() } as const;
    const otherKey = { ...key, id: crypto.randomUUID() };
    const createRequester = async () => {
      const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
      const signer = installationKeyPairFixture();
      const machine = await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId: account.id,
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
        installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(signer.publicKey),
      } });
      return { account, machine, signer, token: await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' }) };
    };
    const owner = await createRequester();
    const nonCustodian = await createRequester();
    const workspace = { v: 2, kind: 'managed', id: key.id, serverId: homeId, managedId: 'guest',
      controller: { machineId: owner.machine.id, installationId: owner.machine.installationId! }, rootPath: '/guest/repo', createdAtMs: 1 } as const;
    const content = { t: 'plain', v: { key, value: workspace } } as const;
    const graph = { kind: 'relationship-graph' } as const;
    const seeded = await mutateProjectAccountRows({ accountId: owner.account.id,
      request: { mutations: [{ key, expectedRevision: 'absent', content }, { key: graph, expectedRevision: 'absent',
        content: { t: 'plain', v: { key: graph, value: { relationships: [] } } } }], expectedRefs: [], topologyChange: true } });
    expect(seeded).toMatchObject({ status: 'updated' });
    if (seeded.status !== 'updated') throw new Error('Failed to seed the custodian checkout');
    const checkout = { v: 2, kind: 'managed', workspaceId: key.id, serverId: homeId,
      managedId: workspace.managedId, controller: workspace.controller, rootPath: workspace.rootPath } as const;
    const source = { serverId: homeId, name: 'Example repository', requestKey: 'connect-repository', repository: {
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'example/repo', cloneUrl: 'https://github.com/example/repo.git', visibility: 'private' }, protocol: 'https',
    } };
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerExternalActionRoutes(app, { dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }) });
    registerProjectAccountRowRoutes(app);
    try {
      const bind = (requester: typeof owner) => app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
        headers: { authorization: `Bearer ${requester.token}` }, payload: { v: 1, machineId: requester.machine.id,
          envelope: { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: requester.machine.id },
            input: { ...source, checkout } } } });
      const accepted = await bind(owner);
      expect(accepted.statusCode, accepted.body).toBe(200);
      const root = ExternalActionExecutionAuthorizationV1Schema.parse(accepted.json());
      const signature = (path: string, body: unknown, requester = owner, authorization = root) => signExternalActionMachineRequestV1({
        authorizationToken: authorization.token, effectActionId: actionId, target: authorization.binding.target,
        installationId: requester.machine.installationId!, requestId: authorization.binding.requestId,
        method: 'POST', path, body, privateKey: requester.signer.secretKey,
      });
      const verify = async (path: string, body: unknown, routeInput = body) => (await verifyExternalActionDomainExecutionRequest({
        authorizationToken: root.token, effectActionId: actionId, encodedTarget: encodeExternalActionResolvedTargetV1(root.binding.target),
        method: 'POST', path, body, routeInput, machineSignature: signature(path, body),
      })) !== null;
      const postRow = (operation: 'read' | 'mutate', body: object, requester = owner, authorization = root) => {
        const url = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/${operation}`;
        return app.inject({ method: 'POST', url, payload: body, headers: {
          [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
          [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
          [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
          [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signature(url, body, requester, authorization),
        } });
      };
      const mutation = { mutations: [{ key, expectedRevision: seeded.rows[0]!.revision,
        content: { ...content, v: { key, value: { ...workspace, source: { sourceId: 'new-source', revision: 1 } } } } }],
      expectedRefs: [], topologyChange: false };
      expect(await verify('/v1/projects/sources', source)).toBe(true);
      expect(await verify(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key })).toBe(true);
      expect(await verify(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, mutation)).toBe(true);
      expect(await verify(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { serverId: homeId })).toBe(false);
      expect(await verify(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key: otherKey })).toBe(false);
      expect(await verify(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key }, { key: otherKey })).toBe(false);
      expect(await verify(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, { ...mutation, topologyChange: true })).toBe(false);
      expect(await verify(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, { ...mutation,
        mutations: [{ ...mutation.mutations[0], key: otherKey }] })).toBe(false);
      expect((await postRow('read', { key })).json()).toMatchObject({ status: 'present', row: { key, content } });
      const rejectedRead = await postRow('read', { key: otherKey });
      expect(rejectedRead.statusCode).toBe(401);
      expect(rejectedRead.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
      const changedController = { ...workspace, controller: { ...workspace.controller, installationId: 'other-installation' } };
      expect((await postRow('mutate', { ...mutation, mutations: [{ ...mutation.mutations[0],
        content: { ...content, v: { key, value: changedController } } }] })).json()).toEqual({ status: 'graph-required' });
      expect((await postRow('mutate', mutation)).json()).toMatchObject({
        status: 'updated', rows: [{ key, revision: seeded.rows[0]!.revision + 1 }],
      });
      const otherAdmission = await bind(nonCustodian);
      expect(otherAdmission.statusCode, otherAdmission.body).toBe(200);
      const otherRoot = ExternalActionExecutionAuthorizationV1Schema.parse(otherAdmission.json());
      const otherRead = await postRow('read', { key }, nonCustodian, otherRoot);
      expect(otherRead.statusCode, otherRead.body).toBe(200);
      expect(otherRead.json()).toEqual({ status: 'absent' });
      const otherWrite = await postRow('mutate', mutation, nonCustodian, otherRoot);
      expect(otherWrite.json()).toMatchObject({ status: 'conflict' });
      expect((await postRow('read', { key })).json()).toMatchObject({
        status: 'present', row: { key, revision: seeded.rows[0]!.revision + 1 },
      });
    } finally { await app.close(); }
  });

  it('refuses a Can-use member Archive carrier before disclosing credentials and retains custodian Archive', async () => {
    const owner = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const member = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: owner.id,
      metadata: encodePlainMachineStoredContent({ host: 'owner', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
      installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
    } });
    await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id,
      accountId: member.id, accessLevel: 'view', createdByAccountId: owner.id } });
    const homeId = await getOrCreateServerIdentityId();
    const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: member.id,
      name: '', launch: { contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v: {
        v: 1, name: 'Member-authored preset', launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' },
          schemaVersion: 1, choices: {} },
      } } } } });
    const token = await auth.createToken(member.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerExternalActionRoutes(app, { dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }) });
    try {
      const bind = async (actionId: 'machines.presets.archive' | 'machines.presets.prepare', bearer = token, selectedPreset = preset) => await app.inject({
        method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
        headers: { authorization: `Bearer ${bearer}` }, payload: { v: 1, machineId: machine.id,
          envelope: { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id },
            input: { homeId, id: selectedPreset.id, expectedRevision: selectedPreset.revision,
              ...(actionId === 'machines.presets.prepare' ? { machineId: machine.id } : {}) } } },
      });
      const archived = await bind('machines.presets.archive');
      expect(archived.statusCode, archived.body).toBe(403);
      expect(archived.json()).toMatchObject({ error: 'credential_scope_denied', failureCause: {
        nativeErrorReason: 'prepared_image_custodian_required',
      } });
      const ownPreset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: owner.id,
        name: '', launch: preset.launch } });
      const ownerToken = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
      const ownArchive = await bind('machines.presets.archive', ownerToken, ownPreset);
      expect(ownArchive.statusCode, ownArchive.body).toBe(200);
      expect(ExternalActionExecutionAuthorizationV1Schema.parse(ownArchive.json()).binding).toMatchObject({
        accountId: owner.id, custodianAccountId: owner.id,
      });
      const prepared = await bind('machines.presets.prepare');
      expect(prepared.statusCode, prepared.body).toBe(409);
      expect(prepared.json()).toMatchObject({ code: 'target_unavailable' });
    } finally { await app.close(); }
  });

  it.each(Object.entries(collectionIds))('confines Collection %s to its native sharing phases', async (operation, actionId) => {
    const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id,
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
      installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
    } });
    const homeId = await getOrCreateServerIdentityId();
    const ref = { pluginId: 'example.documents', collectionId: 'documents', schemaVersion: 1, contractDigest: 'a'.repeat(43) };
    const address = { pluginId: ref.pluginId, collectionId: ref.collectionId, ownerAccountId: account.id, rowId: 'document' };
    const principal = { kind: 'account', accountId: 'recipient' };
    const source = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(),
      metadata: '{}', encryptionMode: 'plain' } });
    await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: source.id, data: 'source' } });
    const requestId = crypto.randomUUID();
    const resolveCurrentSessionMachine = async () => machine.id;
    const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
      authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, actionId,
      machineId: machine.id, target: { kind: 'machine', machineId: machine.id }, requestId,
      requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: source.id, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: null, requestId },
      sessionActionSource: { machineId: machine.id, installationId: machine.installationId! },
    }, { resolveCurrentSessionMachine });
    const verify = async (method: string, path: string, body?: unknown, effectActionId = actionId, routeInput = body) =>
      (await verifyExternalActionDomainExecutionRequest({ authorizationToken: root.token, effectActionId,
        encodedTarget: encodeExternalActionResolvedTargetV1(root.binding.target), method, path, body, routeInput, resolveCurrentSessionMachine,
        machineSignature: signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId,
          target: root.binding.target, installationId: machine.installationId!, requestId: root.binding.requestId,
          method, path, body, privateKey: keys.secretKey }) })) !== null;
    expect(await verify('POST', PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, { ref })).toBe(true);
    expect(await verify('GET', '/v1/account/encryption/currentness')).toBe(true);
    const readsRows = operation === 'get' || operation === 'put' || operation === 'setGrant';
    const repairsKeys = operation === 'get' || operation === 'list';
    const nativeRequests = [
      { path: collectionPaths.get, body: { ...address, readerContext: ref }, allowed: readsRows },
      { path: collectionPaths.sharedWithMe, body: { pluginId: ref.pluginId, collectionId: ref.collectionId,
        readerContext: ref, sharedWithTeamId: 'selected-team' }, allowed: operation === 'list' },
      { path: collectionPaths.put, body: { ...address, writerContext: ref, expectedRevision: 1,
        content: { t: 'plain', v: { note: 'Edited' } }, projection: { status: 'open' } }, allowed: operation === 'put' },
      { path: collectionPaths.grants, body: address, allowed: operation === 'listGrants' },
      { path: collectionPaths.setGrant, body: { ...address, principal, accessLevel: 'view', expectedRevision: 1 }, allowed: operation === 'setGrant' },
      { path: collectionPaths.revokeGrant, body: { ...address, principal }, allowed: operation === 'revokeGrant' },
      { path: collectionPaths.census, body: address, allowed: repairsKeys || operation === 'setGrant' },
      { path: collectionPaths.commitKeys, body: { ...address,
        expectedDataEncryptionKey: encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1)), recipientKeyEnvelopes: [] }, allowed: repairsKeys },
    ];
    for (const request of nativeRequests) expect(await verify('POST', request.path, request.body), request.path).toBe(request.allowed);
    // The person's own record of whom they chose: a share changes it, a delivery to a later Team member reads it.
    const recordKey = buildItemSharesKvKeyV1('collection');
    const shares = operation === 'setGrant' || operation === 'revokeGrant';
    const recordPath = (key: string) => `/v1/kv/${encodeURIComponent(key)}`;
    expect(await verify('GET', recordPath(recordKey)), 'reads the record').toBe(shares || repairsKeys);
    expect(await verify('GET', recordPath(buildItemSharesKvKeyV1('task'))), 'reads another record').toBe(false);
    expect(await verify('POST', '/v1/kv', { mutations: [{ key: recordKey, value: 'sealed', version: -1 }] }), 'changes the record').toBe(shares);
    expect(await verify('POST', '/v1/kv', { mutations: [{ key: 'todo.index', value: 'sealed', version: -1 }] }), 'changes something else').toBe(false);
    expect(await verify('POST', '/v1/account/project-rows/list', {})).toBe(false);
    expect(await verify('POST', PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, { ref }, collectionIds.get === actionId ? collectionIds.put : collectionIds.get)).toBe(false);
    expect(await verify('POST', PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, { ref, extra: true })).toBe(false);
    expect(await verify('POST', PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, { ref }, actionId, { ref: { ...ref, collectionId: 'other' } })).toBe(false);
  });

  describe('token action.invoke plugin Collection Data purpose', () => {
    const pluginId = 'example.storage-custody';
    const collectionId = 'notes';
    const manifest = PluginManifestV2Schema.parse({
      schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Storage custody fixture',
      engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
      contributes: { accountCollections: [{
        id: collectionId, schemaVersion: 1, rowIdField: 'id',
        schema: { type: 'object', properties: { id: { type: 'string', maxLength: 64 }, title: { type: 'string', maxLength: 64 } },
          required: ['id', 'title'], additionalProperties: false },
        serverReadable: ['title'], indexes: [{ id: 'by-title', fields: [{ field: 'title', direction: 'asc' }] }],
        uiQueries: [], relations: [], migrations: [], identityFields: [],
      }] },
    });
    const createRequesterMachine = async (options: Readonly<{ e2ee?: true; fullGrant?: true; actionsOnly?: true;
      extraActionIds?: readonly string[]; foreignCustodian?: true }> = {}) => {
      const created = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
      // Home seals a new token label only for an enrolled E2EE Account.
      if (options.e2ee) await createRotatedE2eeAccount({ existingAccountId: created.id });
      const account = await db.account.findUniqueOrThrow({ where: { id: created.id } });
      const custodian = options.foreignCustodian
        ? await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } }) : account;
      const keys = installationKeyPairFixture();
      const machine = await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId: custodian.id,
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
        installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      } });
      if (custodian.id !== account.id) {
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
          principal: { kind: 'account', accountId: account.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
      }
      // An unrestricted PAT already carries its Account's route rights; a scoped one gains only this purpose.
      // An Actions-only grant keeps Account-wide target scope (targets: null).
      const actions = { families: [], ids: [formatQualifiedPluginActionId({ pluginId, localId: 'run' }), 'session.spawn_new',
        ...options.extraActionIds ?? []] };
      const grant = options.fullGrant ? API_TOKEN_FULL_GRANT_V1 : options.actionsOnly ? { ...API_TOKEN_FULL_GRANT_V1, actions }
        : { ...API_TOKEN_FULL_GRANT_V1, actions, targets: { sessions: [], machines: [machine.id], environments: [] } };
      const tokenId = crypto.randomUUID();
      const token = await auth.createApiToken({ accountId: account.id, tokenId,
        label: options.e2ee ? await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, 'Plugin storage')
          : plainPrivateLabel('Plugin storage'), grant });
      const principal = await auth.verifyPat(token.token);
      if (!principal.ok) throw new Error('Expected admitted API token');
      const homeId = await getOrCreateServerIdentityId();
      const target = { kind: 'machine', machineId: machine.id } as const;
      const mint = async (actionId: string, input: unknown, signedAccount = false, sourceSessionId?: string) => {
        const requestId = crypto.randomUUID();
        return await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
          ...(signedAccount ? { authentication: { kind: 'account' as const, tokenEpoch: account.tokenEpoch } }
            : { principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant }),
          actionId, machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43),
          ...(sourceSessionId ? {
            sessionActionOrigin: { v: 1 as const, caller: { kind: 'session' as const, sessionId: sourceSessionId,
              starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'turn', callerPermissionMode: null,
              requestId },
            sessionActionSource: { machineId: machine.id, installationId: machine.installationId! },
          } : {}),
        }, { input, ...(sourceSessionId ? { resolveCurrentSessionMachine: async () => machine.id } : {}) });
      };
      const signedHeaders = (root: Awaited<ReturnType<typeof mint>>, method: string, path: string, body: unknown,
        effectActionId: string = root.binding.actionId, reviewedChild?: ReviewedActionChildHttpProofV1) => ({
        ...(reviewedChild ? { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild) } : {}),
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(root.binding.target),
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
          effectActionId, target: root.binding.target, installationId: machine.installationId!,
          requestId: root.binding.requestId, method, path, ...(body === undefined ? {} : { body }),
          ...(reviewedChild ? { reviewedChild } : {}), privateKey: keys.secretKey }),
      });
      // Resolves true when admitted, otherwise the refusal phase, so a failed row names its cause.
      const verifier = (root: Awaited<ReturnType<typeof mint>>) =>
        async (method: string, path: string, body?: unknown, effectActionId: string = root.binding.actionId, routeInput = body) => {
          let refusal: string | undefined;
          const verified = await verifyExternalActionDomainExecutionRequest({ authorizationToken: root.token, effectActionId,
            encodedTarget: encodeExternalActionResolvedTargetV1(root.binding.target), method, path, body, routeInput,
            onRefusal: phase => { refusal ??= phase; },
            machineSignature: signedHeaders(root, method, path, body, effectActionId)[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] });
          return verified !== null || (refusal ?? false);
        };
      return { account, machine, homeId, mint, signedHeaders, verifier, apiToken: token.token };
    };
    const invokeInput = (invokedPluginId: string) => ({ action: { pluginId: invokedPluginId, localId: 'run' }, input: {} });
    it('admits only the signed Klipy role to its Home media route and refuses an unrelated signer', async () => {
      const source = klipyManifest.contributes.mediaSource![0]!;
      const action = { pluginId: klipyManifest.id, localId: source.search };
      const requester = await createRequesterMachine({ actionsOnly: true, foreignCustodian: true,
        extraActionIds: [formatQualifiedPluginActionId(action),
          formatQualifiedPluginActionId({ pluginId: klipyManifest.id, localId: source.acquire })] });
      const stranger = await createRequesterMachine({ fullGrant: true });
      const body = { kind: 'gif', query: 'hello' };
      const root = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, { action, input: body });
      const session = await db.session.create({ data: { accountId: requester.account.id,
        tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
      await db.accessKey.create({ data: { accountId: requester.account.id, machineId: requester.machine.id,
        sessionId: session.id, data: 'source' } });
      const agentRoot = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, { action, input: body }, true, session.id);
      expect(root.binding.accountId).toBe(requester.account.id);
      expect(root.binding.custodianAccountId).not.toBe(requester.account.id);
      const path = KLIPY_MEDIA_SOURCE_PATHS_V1.search;
      vi.stubEnv('HAPPIER_FEATURE_HAPPIER_CLOUD_BUILT_IN_CONTENT_SERVICES__ENABLED', '1');
      vi.stubEnv('HAPPIER_KLIPY_APP_KEY', 'klipy-signed-purpose-fixture');
      // Vendor HTTP and connected-socket presence are external fixture boundaries;
      // Home authentication, signed purpose, media admission and handlers remain real.
      const vendor = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ result: true,
        data: { data: [], current_page: 1, has_next: false } }));
      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      // The socket-presence boundary reports this fixture's connected Session machine.
      app.decorate('resolveCurrentSessionMachine', async () => requester.machine.id);
      enableAuthentication(app);
      registerKlipyMediaSourceRoutes(app);
      try {
        const unsigned = await app.inject({ method: 'POST', url: path, payload: body,
          headers: { authorization: `Bearer ${requester.apiToken}` } });
        expect(unsigned.statusCode, unsigned.body).toBe(403);
        // The provider can echo its authenticated request URL; Home must never disclose its key.
        vendor.mockImplementationOnce(async input => Response.json({ result: true,
          data: { data: [{ slug: 'hello', title: 'Hello', type: 'gif', file: {
            sm: { gif: { url: String(input) } },
          } }], current_page: 1, has_next: false } }));
        const signed = await app.inject({ method: 'POST', url: path, payload: body,
          headers: requester.signedHeaders(root, 'POST', path, body) });
        expect(signed.statusCode, signed.body).toBe(200);
        expect(signed.json()).toEqual({ kind: 'results', items: [{ itemRef: 'hello', label: 'Hello' }] });
        expect(signed.body).not.toContain('klipy-signed-purpose-fixture');
        expect(vendor).toHaveBeenCalledTimes(1);
        vendor.mockClear();
        const personalKey = vi.fn().mockResolvedValue('klipy-personal-fixture');
        const unused = (): never => { throw new Error('Unexpected secret operation'); };
        const requesterSettings = AccountSettingsSchema.parse({ askBeforeLoadingExternalGifs: false });
        const homeMediaForSurface = (surface: 'ui' | 'agent') => createPluginHomeMediaFixture({
          surface, readAskBeforeLoadingExternalGifs: () => requesterSettings.askBeforeLoadingExternalGifs,
          isBundled: true,
          features: { features: { happierCloud: { builtInContentServices: { enabled: true } } },
            capabilities: { mediaSources: { klipyConfigured: true } } },
          async request(request) {
            const response = await app.inject({ method: request.method, url: request.path,
              payload: JSON.stringify(request.body), headers: { 'content-type': 'application/json',
                ...requester.signedHeaders(agentRoot, request.method, request.path, request.body) } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
          },
        });
        const kit = await createPluginTestkit({ manifest: klipyPlugin.manifest, module: klipyPlugin,
          services: {
            secrets: { get: personalKey, status: unused, set: unused, delete: unused,
              saveShared: unused, readSavedSecret: unused },
            http: createPluginHttpFixture({ async request(input, options) {
              const response = await fetch(input.url, { method: input.method, signal: options?.signal });
              return { status: response.status, headers: {}, body: new Uint8Array(await response.arrayBuffer()) };
            } }),
            homeMedia: homeMediaForSurface('ui'),
          } });
        try {
          expect(await kit.invokeAction(source.search, body, { surface: 'ui',
            accountScope: { serverId: requester.homeId, accountId: requester.account.id } }))
            .toEqual({ kind: 'results', items: [] });
          expect(vendor.mock.calls.map(([url]) => new URL(String(url)).pathname))
            .toEqual(['/api/v1/klipy-personal-fixture/gifs/search']);
          vendor.mockClear();
          personalKey.mockRejectedValue(new PluginError({ code: 'plugin_secret_missing' }));
          expect(await kit.invokeAction(source.search, body, { surface: 'agent',
            services: { homeMedia: homeMediaForSurface('agent') },
            sessionId: session.id, agentCaller: true, requesterAccount: { accountId: requester.account.id },
            accountScope: { serverId: requester.homeId, accountId: requester.account.id } }))
            .toEqual({ kind: 'results', items: [] });
          expect(vendor.mock.calls.map(([url]) => new URL(String(url)).pathname))
            .toEqual(['/api/v1/klipy-signed-purpose-fixture/gifs/search']);
          vendor.mockClear();
        } finally { await kit.dispose(); }
        const swapped = await app.inject({ method: 'POST', url: path, payload: body,
          headers: stranger.signedHeaders(root, 'POST', path, body) });
        expect(swapped.statusCode, swapped.body).toBe(401);
        const wrongRole = await app.inject({ method: 'POST', url: KLIPY_MEDIA_SOURCE_PATHS_V1.acquire,
          payload: { itemRef: 'hello' }, headers: requester.signedHeaders(root, 'POST', KLIPY_MEDIA_SOURCE_PATHS_V1.acquire, { itemRef: 'hello' }) });
        expect(wrongRole.statusCode, wrongRole.body).toBe(401);
        expect(wrongRole.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
        expect(vendor).not.toHaveBeenCalled();
        // An admitted parent plugin invokes KLIPY as a reviewed child. Home
        // consumes that child's already verified role without borrowing the root's role.
        const parentInput = invokeInput(pluginId);
        const parentRoot = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, parentInput, true, session.id);
        const childEffect = formatQualifiedPluginActionId(action);
        expect(parentRoot.binding.contributedActionId).not.toBe(childEffect);
        let admittedChild: ReviewedActionChildHttpProofV1 | undefined;
        const child = { action, role: 'actions.execute', input: body };
        const issued = await invokeHostReviewedChildV1({ parent: { actionId: ACTION_INVOKE_ACTION_ID_V1, input: parentInput }, child,
          context: { surface: 'agent', runtimeAccountId: requester.account.id, externalActionTarget: parentRoot.binding.target,
            externalActionExecutionAuthorization: parentRoot }, reviewAdmitted: true,
          async execute(_input, context) {
            admittedChild = readHostAdmittedReviewedChildHttpProofV1(context);
            return { ok: true, result: null };
          } });
        expect(issued).toEqual({ ok: true, result: null });
        if (!admittedChild) throw new Error('Expected the existing issuer to admit the KLIPY child');
        for (const deniedCase of [
          { label: 'missing reviewed child', cause: 'verification_purpose',
            headers: requester.signedHeaders(parentRoot, 'POST', path, body, childEffect) },
          { label: 'wrong reviewed role', cause: 'verification_purpose',
            headers: requester.signedHeaders(parentRoot, 'POST', path, body, childEffect, { ...admittedChild, role: 'unrelated.role' }) },
          { label: 'stranger signer', cause: 'machine_signature',
            headers: stranger.signedHeaders(parentRoot, 'POST', path, body, childEffect, admittedChild) },
        ]) {
          const denied = await app.inject({ method: 'POST', url: path, payload: body, headers: deniedCase.headers });
          expect(denied.statusCode, `${deniedCase.label}: ${denied.body}`).toBe(401);
          expect(denied.json(), deniedCase.label).toMatchObject({ error: 'invalid_token', authorizationRefusal: deniedCase.cause });
        }
        expect(vendor).not.toHaveBeenCalled();
        const childResponse = await app.inject({ method: 'POST', url: path, payload: body,
          headers: requester.signedHeaders(parentRoot, 'POST', path, body, childEffect, admittedChild) });
        expect(childResponse.statusCode, childResponse.body).toBe(200);
        expect(childResponse.json()).toEqual({ kind: 'results', items: [] });
        expect(vendor).toHaveBeenCalledTimes(1);
        vendor.mockClear();
        const patParent = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, parentInput);
        const gifUrl = 'https://cdn.klipy.com/hello.gif';
        for (const media of [
          { localId: source.search, path, body, operation: 'search',
            result: { kind: 'results', items: [{ itemRef: 'hello', label: 'Hello', previewUrl: gifUrl }] } },
          { localId: source.acquire, path: KLIPY_MEDIA_SOURCE_PATHS_V1.acquire, body: { itemRef: 'hello' },
            operation: 'items', result: { kind: 'link', url: gifUrl } },
        ]) {
          const mediaAction = { pluginId: klipyManifest.id, localId: media.localId };
          vendor.mockImplementation(async () => Response.json({ result: true,
            data: { data: [{ slug: 'hello', title: 'Hello', type: 'gif',
              file: { sm: { gif: { url: gifUrl } } } }], current_page: 1, has_next: false } }));
          const result = await invokeHostReviewedChildV1({
            parent: { actionId: ACTION_INVOKE_ACTION_ID_V1, input: parentInput },
            child: { action: mediaAction, role: 'actions.execute', input: media.body },
            context: { surface: 'agent', runtimeAccountId: requester.account.id, externalActionTarget: patParent.binding.target,
              externalActionExecutionAuthorization: patParent }, reviewAdmitted: true,
            async execute(_input, context) {
              const proof = readHostAdmittedReviewedChildHttpProofV1(context);
              if (!proof) throw new Error('Expected the credential-backed child proof');
              const response = await app.inject({ method: 'POST', url: media.path, payload: JSON.stringify(media.body),
                headers: { 'content-type': 'application/json', ...requester.signedHeaders(patParent, 'POST', media.path,
                  media.body, formatQualifiedPluginActionId(mediaAction), proof) } });
              expect.soft(response.statusCode, response.body).toBe(200);
              expect.soft(response.json()).toMatchObject(media.result);
              return { ok: true, result: null };
            },
          });
          expect(result).toEqual({ ok: true, result: null });
          expect.soft(vendor.mock.calls.map(([url]) => new URL(String(url)).pathname))
            .toEqual([`/api/v1/klipy-signed-purpose-fixture/gifs/${media.operation}`]);
          vendor.mockClear();
        }
        vi.stubEnv('HAPPIER_KLIPY_APP_KEY', undefined);
        const unconfigured = await app.inject({ method: 'POST', url: path, payload: body,
          headers: requester.signedHeaders(root, 'POST', path, body) });
        expect(unconfigured.statusCode, unconfigured.body).toBe(404);
        expect(unconfigured.json()).toEqual({ kind: 'refused', code: 'klipy_not_configured' });
      } finally { await app.close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); }
    });
    const ref = { pluginId, collectionId, schemaVersion: 1, contractDigest: 'a'.repeat(43) };
    const writerContext = { schemaVersion: 1, contractDigest: ref.contractDigest };
    const dataRequests = (requestPluginId: string) => {
      const scope = { pluginId: requestPluginId, collectionId };
      const readerContext = { ...ref, pluginId: requestPluginId };
      return [
        { path: PLUGIN_COLLECTION_GET_HTTP_PATH_V1, body: { ...scope, readerContext, rowId: 'note' } },
        { path: PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, body: { ...scope, readerContext, indexId: 'by-title',
          prefix: [], order: 'asc', limit: 10 } },
        { path: PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, body: { ...scope, writerContext, operations: [{ kind: 'put', rowId: 'note',
          expectedRevision: 'absent', expectedAbsenceEpoch: 0, content: { t: 'plain', v: {} }, projection: { title: 'Note' } }] } },
        { path: PLUGIN_COLLECTION_FORGET_HTTP_PATH_V1, body: { ...scope, writerContext, rowId: 'note', expectedRevision: 1 } },
      ];
    };

    const kvPath = (kvPluginId: string) => PLUGIN_ACCOUNT_STORAGE_HTTP_PATH.replace(':pluginId', encodeURIComponent(kvPluginId));
    const kvWrite = { expectedRevision: 'absent', content: { t: 'plain', v: { v: 1, values: { mode: { version: 1, value: 'on' } } } } };

    it('admits the Triage PAT create effect only for one new task and its private index', async () => {
      const requester = await createRequesterMachine({ actionsOnly: true, extraActionIds: ['happier.triage/actions/tasks/create-v1'] });
      const root = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, {
        action: { pluginId: 'happier.triage', localId: 'tasks/create-v1' }, input: { v: 1, title: 'PAT Task' },
      });
      const verify = requester.verifier(root);
      const effect = 'tasks.internal.create';
      const index = { key: 'todo.index', version: 3, value: 'opaque-index' };
      const row = { key: 'todo.17cd122c-7d7b-4efe-a937-ad608304634f', version: -1, value: 'opaque-task' };
      expect(await verify('GET', '/v1/kv/todo.index', undefined, effect, { key: 'todo.index' })).toBe(true);
      expect(await verify('GET', '/v1/account/encryption/currentness', undefined, effect)).toBe(true);
      expect(await verify('GET', `/v1/kv/${row.key}`, undefined, effect, { key: row.key })).not.toBe(true);
      expect(await verify('GET', '/v1/kv/todo.index', undefined, effect, { key: row.key })).not.toBe(true);
      expect(await verify('POST', '/v1/kv', { mutations: [row, index] }, effect)).toBe(true);
      expect(await verify('POST', '/v1/kv', { mutations: [{ ...row, version: 1 }, index] }, effect)).not.toBe(true);
      expect(await verify('POST', '/v1/kv', { mutations: [{ ...row, key: 'workspace:tabs:v1' }, index] }, effect)).not.toBe(true);
      expect(await verify('POST', '/v1/kv', { mutations: [row, index] })).not.toBe(true);
      const unrelated = requester.verifier(await requester.mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId)));
      expect(await unrelated('POST', '/v1/kv', { mutations: [row, index] }, effect)).not.toBe(true);
    });

    it('admits the invoked plugin’s own Data phases to a full token action.invoke root and refuses a target-restricted one', async () => {
      const full = await createRequesterMachine({ fullGrant: true });
      const { mint, verifier, homeId, machine } = await createRequesterMachine();
      const invoke = await mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId));
      expect(invoke.binding.contributedActionId).toBe(formatQualifiedPluginActionId({ pluginId, localId: 'run' }));
      const verifyFull = full.verifier(await full.mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId)));
      const verify = verifier(invoke);
      // The KV route input merges its path parameter with the body, as enableAuthentication projects it.
      const kvRead = (kvPluginId: string) => [kvPath(kvPluginId), undefined, ACTION_INVOKE_ACTION_ID_V1, { pluginId: kvPluginId }] as const;
      const kvWriteRequest = (kvPluginId: string) =>
        [kvPath(kvPluginId), kvWrite, ACTION_INVOKE_ACTION_ID_V1, { pluginId: kvPluginId, ...kvWrite }] as const;
      for (const request of dataRequests(pluginId)) expect(await verifyFull('POST', request.path, request.body), request.path).toBe(true);
      expect(await verifyFull('GET', ...kvRead(pluginId))).toBe(true);
      expect(await verifyFull('POST', ...kvWriteRequest(pluginId))).toBe(true);
      // Plugin Account Data is Account-wide, like Project rows: a target-restricted grant gets the typed
      // scope refusal even through an Action admitted on its granted Machine. Currentness is not Account Data.
      expect(await verify('GET', '/v1/account/encryption/currentness')).toBe(true);
      for (const request of dataRequests(pluginId)) {
        expect(await verify('POST', request.path, request.body), request.path).toBe('credential_action_admission');
      }
      expect(await verify('GET', ...kvRead(pluginId))).toBe('credential_action_admission');
      expect(await verify('POST', ...kvWriteRequest(pluginId))).toBe('credential_action_admission');
      // Another plugin's Collection or Account KV, or a mismatched signed route input, stays closed.
      for (const request of dataRequests('example.other-plugin')) expect(await verify('POST', request.path, request.body), request.path).not.toBe(true);
      expect(await verify('GET', ...kvRead('example.other-plugin'))).not.toBe(true);
      expect(await verify('POST', ...kvWriteRequest('example.other-plugin'))).not.toBe(true);
      expect(await verify('POST', kvPath(pluginId), kvWrite, ACTION_INVOKE_ACTION_ID_V1,
        { pluginId: 'example.other-plugin', ...kvWrite })).not.toBe(true);
      expect(await verify('GET', `${kvPath(pluginId)}/extra`)).not.toBe(true);
      const [get] = dataRequests(pluginId);
      expect(await verify('POST', get!.path, { ...get!.body, extra: true })).not.toBe(true);
      expect(await verify('POST', get!.path, get!.body, 'session.spawn_new')).not.toBe(true);
      // Account-wide or startup Data routes are not plugin Action storage.
      expect(await verify('POST', PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1, { pluginId })).not.toBe(true);
      expect(await verify('POST', PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'],
        { pluginId, manifestDigestSha256: `sha256:${'a'.repeat(64)}` })).not.toBe(true);
      expect(await verify('POST', PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
        { claims: [{ pluginId, manifestDigestSha256: `sha256:${'a'.repeat(64)}` }] })).not.toBe(true);
      expect(await verify('POST', '/v1/plugins/data/ui-query', { pluginId, collectionId, uiQueryId: 'open',
        parameters: {}, readerContext: ref })).not.toBe(true);
      expect(await verify('POST', PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, { ref })).not.toBe(true);

      // A token root for any other Action, and an Account-authenticated invoke root, gain nothing here.
      const spawn = verifier(await mint('session.spawn_new', { executionTarget: { serverId: homeId, machineId: machine.id },
        directory: { kind: 'path', path: '/repo' } }));
      const accountInvoke = verifier(await mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId), true));
      for (const request of dataRequests(pluginId)) {
        expect(await spawn('POST', request.path, request.body), `spawn ${request.path}`).not.toBe(true);
        expect(await accountInvoke('POST', request.path, request.body), `account ${request.path}`).not.toBe(true);
      }
      const [spawnKvPath, , , spawnKvInput] = kvWriteRequest(pluginId);
      expect(await spawn('POST', spawnKvPath, kvWrite, 'session.spawn_new', spawnKvInput)).not.toBe(true);
      expect(await accountInvoke('POST', ...kvWriteRequest(pluginId))).not.toBe(true);
      expect(await spawn('GET', kvPath(pluginId), undefined, 'session.spawn_new', { pluginId })).not.toBe(true);
      expect(await accountInvoke('GET', ...kvRead(pluginId))).not.toBe(true);
    });

    it('lists the admitted requester’s Design Work headers on a granted Machine', async () => {
      const requester = await createRequesterMachine({ fullGrant: true, foreignCustodian: true });
      const action = { pluginId: 'happier.design', localId: 'work/list' };
      const restricted = await createRequesterMachine({ foreignCustodian: true, extraActionIds: [formatQualifiedPluginActionId(action)] });
      const root = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, { action, input: {} });
      const restrictedRoot = await restricted.mint(ACTION_INVOKE_ACTION_ID_V1, { action, input: {} });
      const seed = async (accountId: string, title: string) => await db.artifact.create({ data: {
        id: crypto.randomUUID(), accountId, kind: deriveArtifactStoredKindV1({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
        header: decodeBase64(encodePlainArtifactStoredContent({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title }), 'base64'),
        body: decodeBase64(encodePlainArtifactStoredContent({ body: 'fixture' }), 'base64'),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
      } });
      const work = await seed(requester.account.id, 'Requester work');
      const foreign = await seed(requester.machine.accountId, 'Custodian work');

      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      enableAuthentication(app);
      artifactsRoutes(app);
      try {
        const query = new URLSearchParams({ limit: '10', includeStoredSize: 'true', kinds: JSON.stringify([DESIGN_WORK_ARTIFACT_KIND_V1]) });
        const path = `/v1/artifacts?${query}`;
        const response = await app.inject({ method: 'GET', url: path, headers: {
          ...currentAccountStoredContentCompatibilityHeaders,
          ...requester.signedHeaders(root, 'GET', path, undefined, 'artifact.list'),
        } });
        expect.soft(response.statusCode, response.body).toBe(200);
        expect.soft(response.json().items?.map((row: { id: string }) => row.id)).toEqual([work.id]);

        const selected = { artifactIds: [work.id, foreign.id], projection: 'headers' };
        const batchPath = '/v1/artifacts/read';
        const headers = await app.inject({ method: 'POST', url: batchPath, payload: selected, headers: {
          ...currentAccountStoredContentCompatibilityHeaders,
          ...requester.signedHeaders(root, 'POST', batchPath, selected, 'artifact.list'),
        } });
        expect.soft(headers.statusCode, headers.body).toBe(200);
        expect.soft(headers.json()).toMatchObject({ projection: 'headers', items: [
          { artifactId: work.id, ok: true }, { artifactId: foreign.id, ok: false },
        ] });

        const bodyPath = `${path}&includeBody=true`;
        const bodies = await app.inject({ method: 'GET', url: bodyPath, headers: {
          ...currentAccountStoredContentCompatibilityHeaders,
          ...requester.signedHeaders(root, 'GET', bodyPath, undefined, 'artifact.list'),
        } });
        expect.soft(bodies.statusCode).toBe(401);
        expect.soft(bodies.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });

        const refused = await app.inject({ method: 'GET', url: path, headers: {
          ...currentAccountStoredContentCompatibilityHeaders,
          ...restricted.signedHeaders(restrictedRoot, 'GET', path, undefined, 'artifact.list'),
        } });
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toMatchObject({ error: 'credential_scope_denied', details: { reason: 'target_not_granted' } });
      } finally {
        await app.close();
      }
    });

    it('carries an approved Design Mix and Restore through the requester’s Work with a full PAT', async () => {
      // Live 2026-12-20: approved SDK Mix refused its audience read and Restore its exact revision read.
      const requester = await createRequesterMachine({ fullGrant: true, foreignCustodian: true });
      const mix = { pluginId: 'happier.design', localId: 'mix/apply' };
      const restore = { pluginId: 'happier.design', localId: 'turn/restore' };
      const scoped = await createRequesterMachine({ foreignCustodian: true,
        extraActionIds: [formatQualifiedPluginActionId(mix), formatQualifiedPluginActionId(restore), 'artifact.update'] });
      const seed = async (accountId: string) => await db.artifact.create({ data: {
        id: crypto.randomUUID(), accountId, kind: deriveArtifactStoredKindV1({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
        header: decodeBase64(encodePlainArtifactStoredContent({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Work' }), 'base64'),
        body: decodeBase64(encodePlainArtifactStoredContent({ body: '{"revision":1}' }), 'base64'),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'), headerVersion: 1, bodyVersion: 1,
      } });
      const work = await seed(requester.account.id);
      // The Machine custodian is another person who admitted the requester to this Machine.
      const foreign = await seed(requester.machine.accountId);
      const save = { body: encodePlainArtifactStoredContent({ body: '{"revision":2}' }), expectedBodyVersion: 1 };
      const approvedSave = { actionId: 'artifact.update', role: 'actions.execute', inputDigest: 'a'.repeat(43) } as const;

      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      enableAuthentication(app);
      artifactsRoutes(app);
      const send = (machine: typeof requester, root: Awaited<ReturnType<typeof requester.mint>>, method: 'GET' | 'POST',
        url: string, effectActionId: string, payload?: object, reviewedChild?: ReviewedActionChildHttpProofV1) => app.inject({
        method, url, ...(payload === undefined ? {} : { payload }), headers: {
          ...currentAccountStoredContentCompatibilityHeaders,
          ...machine.signedHeaders(root, method, url, payload, effectActionId, reviewedChild),
        } });
      const grants = (id: string) => `/v1/artifacts/${id}/access/grants`;
      const revision = (id: string, bodyVersion: number) => `/v1/artifacts/${id}/revisions/${bodyVersion}`;
      try {
        // Mix: open the destination's audience, then save the approved revision.
        const mixRoot = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, { action: mix, input: {} });
        const audience = await send(requester, mixRoot, 'GET', grants(work.id), 'artifact.access.grants.list');
        expect.soft(audience.statusCode, audience.body).toBe(200);
        expect.soft(audience.json()).toMatchObject({ grants: [] });
        const saved = await send(requester, mixRoot, 'POST', `/v1/artifacts/${work.id}`, 'artifact.update', save, approvedSave);
        expect.soft(saved.statusCode, saved.body).toBe(200);
        expect.soft(saved.json()).toMatchObject({ success: true });
        expect.soft(await db.artifact.findUnique({ where: { id: work.id }, select: { bodyVersion: true } }))
          .toEqual({ bodyVersion: 2 });

        // Restore: open the selected retained body revision.
        const restoreRoot = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, { action: restore, input: {} });
        const previous = await send(requester, restoreRoot, 'GET', revision(work.id, 1), 'artifact.get');
        expect.soft(previous.statusCode, previous.body).toBe(200);
        expect.soft(previous.json()).toMatchObject({ bodyVersion: 1 });
        // The artifact.get root reads an exact revision through the same transport.
        const getRoot = await requester.mint('artifact.get', { artifactId: work.id, revision: { bodyVersion: 1 } });
        const direct = await send(requester, getRoot, 'GET', revision(work.id, 1), 'artifact.get');
        expect.soft(direct.statusCode, direct.body).toBe(200);

        // The same reads never open another person's Work; the Artifact routes keep that decision.
        expect.soft((await send(requester, mixRoot, 'GET', grants(foreign.id), 'artifact.access.grants.list')).statusCode).toBe(404);
        expect.soft((await send(requester, restoreRoot, 'GET', revision(foreign.id, 1), 'artifact.get')).statusCode).toBe(404);
        const foreignSave = await send(requester, mixRoot, 'POST', `/v1/artifacts/${foreign.id}`, 'artifact.update', save, approvedSave);
        expect.soft(foreignSave.statusCode).toBe(404);
        expect.soft(await db.artifact.findUnique({ where: { id: foreign.id }, select: { bodyVersion: true } }))
          .toEqual({ bodyVersion: 1 });

        // A read effect spends no other route: restoring or listing history is not artifact.get.
        const restoreBody = { header: encodePlainArtifactStoredContent({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Work' }),
          expectedHeaderVersion: 1, expectedBodyVersion: 2 };
        for (const [method, url] of [['POST', `${revision(work.id, 1)}/restore`], ['GET', `/v1/artifacts/${work.id}/revisions`]] as const) {
          const borrowed = await send(requester, restoreRoot, method, url, 'artifact.get', method === 'POST' ? restoreBody : undefined);
          expect.soft(borrowed.statusCode, url).toBe(401);
          expect.soft(borrowed.json(), url).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        }

        // A Machine-scoped token gains no Account-wide Artifact read or write.
        const scopedWork = await seed(scoped.account.id);
        const scopedMix = await scoped.mint(ACTION_INVOKE_ACTION_ID_V1, { action: mix, input: {} });
        const scopedRestore = await scoped.mint(ACTION_INVOKE_ACTION_ID_V1, { action: restore, input: {} });
        for (const refused of [
          await send(scoped, scopedMix, 'GET', grants(scopedWork.id), 'artifact.access.grants.list'),
          await send(scoped, scopedMix, 'POST', `/v1/artifacts/${scopedWork.id}`, 'artifact.update', save, approvedSave),
          await send(scoped, scopedRestore, 'GET', revision(scopedWork.id, 1), 'artifact.get'),
        ]) {
          expect.soft(refused.statusCode, refused.body).toBe(403);
          expect.soft(refused.json()).toMatchObject({ error: 'credential_scope_denied', details: { reason: 'target_not_granted' } });
        }
        expect(await db.artifact.findUnique({ where: { id: scopedWork.id }, select: { bodyVersion: true } }))
          .toEqual({ bodyVersion: 1 });
      } finally {
        await app.close();
      }
    });

    it('serves a token action.invoke root only its requester’s own Collection rows over the real Data routes', async () => {
      const requester = await createRequesterMachine({ fullGrant: true });
      const scoped = await createRequesterMachine();
      const other = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
      const [materialized] = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
      if (!materialized) throw new Error('Expected a materialized Collection contract');
      for (const accountId of [requester.account.id, other.id]) {
        await createPluginAvailabilityOperations().claimCollectionWriters({ accountId, input: { manifest } });
      }
      const ownWriter = { schemaVersion: materialized.schemaVersion, contractDigest: materialized.contractDigest };
      const put = (rowId: string, title: string) => ({ pluginId, collectionId, writerContext: ownWriter, operations: [{ kind: 'put' as const,
        rowId, expectedRevision: 'absent' as const, expectedAbsenceEpoch: 0, content: { t: 'plain' as const, v: {} }, projection: { title } }] });
      expect((await mutatePluginCollection({ accountId: other.id, request: put('foreign', 'Foreign'),
        authentication: createPresentUserSessionAccessAuthentication() })).status).toBe('updated');

      const invoke = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId));
      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      enableSchemaValidation(app);
      app.decorate('resolveCurrentSessionMachine', async () => requester.machine.id);
      enableAuthentication(app);
      pluginDataRoutes(app);
      registerPluginAccountStorageRoutes(app);
      try {
        const post = async (path: string, body: unknown, root = invoke) => await app.inject({ method: 'POST', url: path,
          payload: body as Record<string, unknown>,
          headers: { ...currentAccountStoredContentCompatibilityHeaders, ...requester.signedHeaders(root, 'POST', path, body) } });
        const get = async (path: string) => await app.inject({ method: 'GET', url: path,
          headers: { ...currentAccountStoredContentCompatibilityHeaders, ...requester.signedHeaders(invoke, 'GET', path, undefined) } });
        const kvWritten = await post(kvPath(pluginId), kvWrite);
        expect(kvWritten.statusCode, kvWritten.body).toBe(200);
        expect(kvWritten.json()).toMatchObject({ status: 'updated' });
        const kvRead = await get(kvPath(pluginId));
        expect(kvRead.statusCode, kvRead.body).toBe(200);
        expect(kvRead.json()).toMatchObject({ status: 'present', content: kvWrite.content });
        // A refused token carrier answers the typed refusal; no Account bearer was presented. Only a
        // target-restricted root is confined by this purpose; a full token keeps its Account's route rights.
        const refused = { error: 'invalid_token', authorizationRefusal: 'verification_purpose' };
        const scopedInvoke = await scoped.mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId));
        const scopedPost = async (path: string, body: unknown) => await app.inject({ method: 'POST', url: path,
          payload: body as Record<string, unknown>,
          headers: { ...currentAccountStoredContentCompatibilityHeaders, ...scoped.signedHeaders(scopedInvoke, 'POST', path, body) } });
        const otherKv = await app.inject({ method: 'GET', url: kvPath('example.other-plugin'), headers: {
          ...currentAccountStoredContentCompatibilityHeaders, ...scoped.signedHeaders(scopedInvoke, 'GET', kvPath('example.other-plugin'), undefined) } });
        expect(otherKv.statusCode, otherKv.body).toBe(401);
        expect(otherKv.json()).toMatchObject(refused);
        const written = await post(PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, put('own', 'Own'));
        expect(written.statusCode, written.body).toBe(200);
        expect(PluginCollectionMutationResultV1Schema.parse(written.json()).status).toBe('updated');
        const query = { pluginId, collectionId, readerContext: materialized, indexId: 'by-title', prefix: [], order: 'asc', limit: 10 };
        const queried = await post(PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, query);
        expect(queried.statusCode, queried.body).toBe(200);
        expect(PluginCollectionQueryResultV1Schema.parse(queried.json()).rows.map(row => row.rowId)).toEqual(['own']);
        const foreign = await post(PLUGIN_COLLECTION_GET_HTTP_PATH_V1, { pluginId, collectionId, readerContext: materialized, rowId: 'foreign' });
        expect(foreign.statusCode, foreign.body).toBe(200);
        expect(PluginCollectionGetResultV1Schema.parse(foreign.json()).row).toBeNull();
        expect(await db.pluginCollectionRow.count({ where: { accountId: other.id, pluginId } })).toBe(1);
        const otherPlugin = await scopedPost(PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, { ...query, pluginId: 'example.other-plugin',
          readerContext: { ...materialized, pluginId: 'example.other-plugin' } });
        expect(otherPlugin.statusCode, otherPlugin.body).toBe(401);
        expect(otherPlugin.json()).toMatchObject(refused);
        const erase = await scopedPost(PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1, { pluginId });
        expect(erase.statusCode, erase.body).toBe(401);
        expect(erase.json()).toMatchObject(refused);
        expect(await db.pluginCollectionRow.count({ where: { accountId: requester.account.id, pluginId } })).toBe(1);
      } finally { await app.close(); }
    });

    it('serves seal currentness and the label audience through their signed Action purposes', async () => {
      const requester = await createRequesterMachine({ fullGrant: true });
      const scoped = await createRequesterMachine();
      // These PATs predate the Account's E2EE mode. Fresh encrypted token labels need enrollment.
      await db.account.update({ where: { id: requester.account.id },
        data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
      const pool = await requester.mint('machines.pools.create', {
        poolId: crypto.randomUUID(), name: 'Selected Pool',
        members: [{ machineId: requester.machine.id, priorityTier: 0, enabled: true }],
      }, true);
      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      app.decorate('resolveCurrentSessionMachine', async () => requester.machine.id);
      enableAuthentication(app);
      registerAccountEncryptionRoutes(app);
      registerPrivateLabelRecipientCensusRoute(app);
      try {
        const readSignedCurrentness = () => app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
          headers: requester.signedHeaders(pool, 'GET', ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, undefined) });
        const signedCurrentness = await readSignedCurrentness();
        expect(signedCurrentness.statusCode, signedCurrentness.body).toBe(200);
        expect(signedCurrentness.json()).toMatchObject({
          mode: 'e2ee', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
        });
        const sendCensus = async (accountId: string, url = PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH) => {
          const payload = { owner: { kind: 'account', accountId } };
          return await app.inject({ method: 'POST', url, payload, headers: requester.signedHeaders(pool, 'POST', url, payload) });
        };
        const census = await sendCensus(requester.account.id);
        expect(census.statusCode, census.body).toBe(200);
        expect(census.json()).toMatchObject({ contentEncryptionMode: 'e2ee', recipients: [{
          account: { accountId: requester.account.id }, readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
        }] });
        expect((await sendCensus(scoped.account.id)).statusCode).toBe(401);
        expect((await sendCensus(requester.account.id, `${PRIVATE_LABEL_RECIPIENT_CENSUS_PATH}?recipient=unknown`)).statusCode).toBe(401);
        const unknown = '/v1/account/encryption/currentness?recipient=unknown';
        expect((await app.inject({ method: 'GET', url: unknown,
          headers: requester.signedHeaders(pool, 'GET', unknown, undefined) })).statusCode).toBe(401);
        await createRotatedE2eeAccount({ existingAccountId: requester.account.id });
        const enrolled = await readSignedCurrentness();
        expect(enrolled.statusCode, enrolled.body).toBe(200);
        expect(enrolled.json()).toMatchObject({
          signedXWingRecipient: { binding: { homeId: requester.homeId, accountId: requester.account.id } },
        });
        const enrolledCensus = await sendCensus(requester.account.id);
        expect(enrolledCensus.statusCode, enrolledCensus.body).toBe(200);
        expect(enrolledCensus.json()).toMatchObject({ recipients: [{
          signedXWingRecipient: { binding: { homeId: requester.homeId, accountId: requester.account.id } },
        }] });
        const pat = await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
          headers: { authorization: `Bearer ${requester.apiToken}` } });
        expect(pat.statusCode, pat.body).toBe(200);
        expect(pat.json()).not.toHaveProperty('signedXWingRecipient');
        expect(pat.json()).not.toHaveProperty('recipientEd25519Pk');
        expect((await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
          headers: { authorization: `Bearer ${scoped.apiToken}` } })).statusCode).toBe(403);

        await createRotatedE2eeAccount({ existingAccountId: scoped.account.id, seed: 39 });
        const approvalRoot = await scoped.mint(SESSION_SPAWN_NEW_ACTION_ID_V1, {
          executionTarget: { serverId: scoped.homeId, machineId: scoped.machine.id }, directory: { kind: 'path', path: '/repo' },
        });
        const readApprovalRecipient = (url: string) => app.inject({ method: 'GET', url,
          headers: scoped.signedHeaders(approvalRoot, 'GET', url, undefined) });
        const approvalRecipient = await readApprovalRecipient(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
        expect(approvalRecipient.statusCode, approvalRecipient.body).toBe(200);
        expect(approvalRecipient.json()).toMatchObject({
          signedXWingRecipient: { binding: { homeId: scoped.homeId, accountId: scoped.account.id } },
        });
        expect((await readApprovalRecipient(unknown)).statusCode).toBe(401);
        const stop = await requester.mint(ACTION_OPERATION_CANCEL_ACTION_ID_V1, {
          serverId: requester.homeId, machineId: requester.machine.id, operationId: crypto.randomUUID(),
        });
        const readStopRecipient = (url: string) => app.inject({ method: 'GET', url,
          headers: requester.signedHeaders(stop, 'GET', url, undefined) });
        const stopRecipient = await readStopRecipient(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
        expect(stopRecipient.statusCode, stopRecipient.body).toBe(200);
        expect(stopRecipient.json()).toMatchObject({
          signedXWingRecipient: { binding: { homeId: requester.homeId, accountId: requester.account.id } },
        });
        expect((await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
          headers: scoped.signedHeaders(stop, 'GET', ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, undefined) })).statusCode).toBe(401);
      } finally { await app.close(); }
    });

    it.each([['full', { fullGrant: true }, 200], ['exact-Machine scoped', {}, 403]] as const)(
      'serves an E2EE requester’s currentness to a %s token action.invoke root and its KV and Collection reads only when unrestricted',
      async (_grant, grantOptions, dataStatus) => {
        const requester = await createRequesterMachine({ e2ee: true, ...grantOptions });
        const [materialized] = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        if (!materialized) throw new Error('Expected a materialized Collection contract');
        // The installed daemon's declaration publication owns the writer claim; a token root never drives it.
        await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: requester.account.id, input: { manifest } });
        const invoke = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId));
        const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
        enableSchemaValidation(app);
        app.decorate('resolveCurrentSessionMachine', async () => requester.machine.id);
        enableAuthentication(app);
        pluginDataRoutes(app);
        registerPluginAccountStorageRoutes(app);
        registerAccountEncryptionRoutes(app);
        try {
          const send = async (method: 'GET' | 'POST', path: string, body?: unknown) => await app.inject({ method, url: path,
            ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
            headers: { ...currentAccountStoredContentCompatibilityHeaders, ...requester.signedHeaders(invoke, method, path, body) } });
          const currentness = await send('GET', '/v1/account/encryption/currentness');
          expect(currentness.statusCode, currentness.body).toBe(200);
          // Plugin Account Data is Account-wide, like Project rows: a target-restricted grant gets the
          // typed scope refusal even through an Action admitted on its granted Machine.
          const kv = await send('GET', kvPath(pluginId));
          expect(kv.statusCode, kv.body).toBe(dataStatus);
          const queried = await send('POST', PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, { pluginId, collectionId,
            readerContext: materialized, indexId: 'by-title', prefix: [], order: 'asc', limit: 10 });
          expect(queried.statusCode, queried.body).toBe(dataStatus);
          if (dataStatus === 403) {
            for (const refused of [kv, queried]) {
              expect(refused.json()).toMatchObject({ error: 'credential_scope_denied', details: { reason: 'target_not_granted' } });
            }
          }
        } finally { await app.close(); }
      });

    it('admits a full token settings-read root only its own Account settings and approval-profile reads', async () => {
      const full = await createRequesterMachine({ fullGrant: true });
      const scoped = await createRequesterMachine({ extraActionIds: ['actions.policy.get', 'settings.get'] });
      const profileList = `/v1/artifacts?limit=500&kinds=${encodeURIComponent(JSON.stringify([APPROVAL_PROFILE_ARTIFACT_KIND_V1]))}`;
      const policy = full.verifier(await full.mint('actions.policy.get', { profiles: true }));
      expect(await policy('GET', '/v2/account/settings')).toBe(true);
      expect(await policy('GET', profileList)).toBe(true);
      expect(await policy('GET', `${profileList}&cursor=next-page`)).toBe(true);
      expect(await policy('POST', '/v1/artifacts/read', { artifactIds: ['profile-a'] })).toBe(true);
      const settings = full.verifier(await full.mint('settings.get', { anchor: 'appearance.atmospherePlanetDigits' }));
      expect(await settings('GET', '/v2/account/settings')).toBe(true);
      // Account-wide settings stay outside a target-restricted grant: Home answers the typed scope refusal.
      await expect(scoped.mint('actions.policy.get', { profiles: true })).rejects.toMatchObject({ code: 'credential_scope_denied', grantReason: 'target_not_granted' });
      const scopedSettings = await scoped.mint('settings.get', { anchor: 'appearance.atmospherePlanetDigits' });
      expect(await scoped.verifier(scopedSettings)('GET', '/v2/account/settings')).toBe('credential_action_admission');

      // The real route serves the full token its own Account settings and the scoped one the typed cause.
      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      enableAuthentication(app);
      registerAccountSettingsRoutes(app);
      try {
        const read = async (requester: typeof full, root: Awaited<ReturnType<typeof full.mint>>) => await app.inject({
          method: 'GET', url: '/v2/account/settings',
          headers: { ...currentAccountStoredContentCompatibilityHeaders, ...requester.signedHeaders(root, 'GET', '/v2/account/settings', undefined) } });
        const admitted = await read(full, await full.mint('actions.policy.get', { profiles: true }));
        expect(admitted.statusCode, admitted.body).toBe(200);
        const refused = await read(scoped, scopedSettings);
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toMatchObject({ error: 'credential_scope_denied', details: { reason: 'target_not_granted' } });
      } finally { await app.close(); }
    });

    it('reads a requester’s checkout row for a full token action.invoke root and refuses a Machine-scoped grant as out of scope', async () => {
      const full = await createRequesterMachine({ fullGrant: true });
      const scoped = await createRequesterMachine();
      const homeId = await getOrCreateServerIdentityId();
      const seedRow = async (accountId: string, machineId: string, installationId: string) => {
        const key = { kind: 'workspace-ref', serverId: homeId, id: crypto.randomUUID() } as const;
        const value = { v: 2, kind: 'managed', id: key.id, serverId: homeId, managedId: 'own',
          controller: { machineId, installationId }, rootPath: '/own/repo', createdAtMs: 1 } as const;
        const graph = { kind: 'relationship-graph' } as const;
        const seeded = await mutateProjectAccountRows({ accountId, request: { mutations: [
          { key, expectedRevision: 'absent', content: { t: 'plain', v: { key, value } } },
          { key: graph, expectedRevision: 'absent', content: { t: 'plain', v: { key: graph, value: { relationships: [] } } } },
        ], expectedRefs: [], topologyChange: true } });
        expect(seeded).toMatchObject({ status: 'updated' });
        return key;
      };
      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      enableAuthentication(app);
      registerProjectAccountRowRoutes(app);
      try {
        const read = async (requester: typeof full, key: unknown) => {
          const root = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId));
          const url = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`;
          const body = { key };
          return await app.inject({ method: 'POST', url, payload: body,
            headers: requester.signedHeaders(root, 'POST', url, body) });
        };
        const fullKey = await seedRow(full.account.id, full.machine.id, full.machine.installationId!);
        const admitted = await read(full, fullKey);
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(admitted.json()).toMatchObject({ status: 'present' });
        // The API-token grant names Actions and computers; Account-wide Project rows stay outside a
        // target-restricted grant, so Home answers the typed scope refusal rather than a credential failure.
        const scopedKey = await seedRow(scoped.account.id, scoped.machine.id, scoped.machine.installationId!);
        const refused = await read(scoped, scopedKey);
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toMatchObject({ error: 'credential_scope_denied', details: { reason: 'target_not_granted' } });
        // Another person's row stays unreadable to the full token as well.
        const foreign = await read(full, scopedKey);
        expect(foreign.statusCode, foreign.body).toBe(200);
        expect(foreign.json()).toMatchObject({ status: 'absent' });
      } finally { await app.close(); }
    });

    it('serves Project rows and plugin Account Data to an Actions-only token through an allowed Action and refuses a disallowed one at admission', async () => {
      const requester = await createRequesterMachine({ actionsOnly: true });
      const homeId = await getOrCreateServerIdentityId();
      // Account-wide data is a target-scope fact: the Action allow-list was decided once, at admission.
      await expect(requester.mint(ACTION_INVOKE_ACTION_ID_V1, { action: { pluginId, localId: 'not-granted' }, input: {} }))
        .rejects.toMatchObject({ code: 'credential_scope_denied' });
      const key = { kind: 'workspace-ref', serverId: homeId, id: crypto.randomUUID() } as const;
      const graph = { kind: 'relationship-graph' } as const;
      expect(await mutateProjectAccountRows({ accountId: requester.account.id, request: { mutations: [
        { key, expectedRevision: 'absent', content: { t: 'plain', v: { key, value: { v: 2, kind: 'managed', id: key.id,
          serverId: homeId, managedId: 'own', controller: { machineId: requester.machine.id,
            installationId: requester.machine.installationId! }, rootPath: '/own/repo', createdAtMs: 1 } } } },
        { key: graph, expectedRevision: 'absent', content: { t: 'plain', v: { key: graph, value: { relationships: [] } } } },
      ], expectedRefs: [], topologyChange: true } })).toMatchObject({ status: 'updated' });
      const [materialized] = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
      if (!materialized) throw new Error('Expected a materialized Collection contract');
      await createPluginAvailabilityOperations().claimCollectionWriters({ accountId: requester.account.id, input: { manifest } });
      const invoke = await requester.mint(ACTION_INVOKE_ACTION_ID_V1, invokeInput(pluginId));
      const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
      enableSchemaValidation(app);
      app.decorate('resolveCurrentSessionMachine', async () => requester.machine.id);
      enableAuthentication(app);
      registerProjectAccountRowRoutes(app);
      pluginDataRoutes(app);
      registerPluginAccountStorageRoutes(app);
      try {
        const send = async (method: 'GET' | 'POST', path: string, body?: unknown) => await app.inject({ method, url: path,
          ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
          headers: { ...currentAccountStoredContentCompatibilityHeaders, ...requester.signedHeaders(invoke, method, path, body) } });
        const rows = await send('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key });
        expect(rows.statusCode, rows.body).toBe(200);
        expect(rows.json()).toMatchObject({ status: 'present' });
        const kv = await send('GET', kvPath(pluginId));
        expect(kv.statusCode, kv.body).toBe(200);
        const queried = await send('POST', PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, { pluginId, collectionId,
          readerContext: materialized, indexId: 'by-title', prefix: [], order: 'asc', limit: 10 });
        expect(queried.statusCode, queried.body).toBe(200);
      } finally { await app.close(); }
    });
  });

  it.each([
    { actionId: 'session.spawn_new', hasProject: true, signedAccount: false }, { actionId: 'template.instantiate', hasProject: true, signedAccount: false },
    { actionId: 'session.spawn_new', hasProject: false, signedAccount: false }, { actionId: 'template.instantiate', hasProject: false, signedAccount: false },
    { actionId: 'session.spawn_new', hasProject: false, signedAccount: true },
  ] as const)('confines $actionId defaults reads with Project=$hasProject and signedAccount=$signedAccount', async ({ actionId, hasProject, signedAccount }) => {
    const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux',
        happyCliVersion: 'test', homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
      metadataVersion: 1, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      daemonState: null, daemonStateVersion: 0, installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
    } });
    const homeId = await getOrCreateServerIdentityId();
    const sourceId = crypto.randomUUID();
    await db.projectSource.create({ data: { id: sourceId, name: 'Selected', createdByAccountId: account.id,
      owner: { kind: 'team', teamId: 'linked-team' }, audience: [], attachments: [] } });
    const creation = { executionTarget: { serverId: homeId, machineId: machine.id }, directory: { kind: 'path', path: '/repo' },
      projectContext: { projectRef: { serverId: homeId, projectKey: 'private' }, sourceRef: { serverId: homeId, sourceId } } };
    const selectedCreation = hasProject ? creation : { executionTarget: creation.executionTarget, directory: creation.directory };
    const input = actionId === 'session.spawn_new' ? selectedCreation : { creation: selectedCreation };
    const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
      targets: { sessions: [], machines: [machine.id], environments: [] } };
    const token = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
      label: { content: { t: 'plain', v: 'Scoped creation' }, recipients: [] }, grant });
    const principal = await auth.verifyPat(token.token);
    if (!principal.ok) throw new Error('Expected admitted API token');
    const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
      ...(signedAccount ? { authentication: { kind: 'account' as const, tokenEpoch: account.tokenEpoch } }
        : { principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant }), actionId,
      machineId: machine.id, target: { kind: 'machine', machineId: machine.id }, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43) }, { input });
    const verify = async (method: string, path: string, body: unknown, effectActionId: string, routeInput = body) =>
      (await verifyExternalActionDomainExecutionRequest({ authorizationToken: root.token, effectActionId,
        encodedTarget: encodeExternalActionResolvedTargetV1(root.binding.target), method, path, body, routeInput,
        machineSignature: signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId,
          target: root.binding.target, installationId: machine.installationId!, requestId: root.binding.requestId,
          method, path, ...(body === undefined ? {} : { body }), privateKey: keys.secretKey }) })) !== null;
    // The admitted installed signer can already spend the root's currentness purpose.
    if (actionId === 'session.spawn_new') expect(await verify('GET', '/v1/account/encryption/currentness', undefined, actionId)).toBe(true);
    expect(await verify('GET', `/v1/projects/sources/${sourceId}?serverId=${homeId}`, undefined, 'projects.sources.read')).toBe(hasProject);
    expect(await verify('GET', `/v1/projects/sources/sibling?serverId=${homeId}`, undefined, 'projects.sources.read')).toBe(false);
    expect(await verify('POST', '/v1/teams/get', { v: 1, teamId: 'linked-team' }, 'teams.get')).toBe(hasProject);
    expect(await verify('POST', '/v1/teams/get', { v: 1, teamId: 'sibling-team' }, 'teams.get')).toBe(false);
    expect(await verify('POST', '/v1/teams/get', { v: 1, teamId: 'linked-team' }, 'teams.get', { v: 1, teamId: 'sibling-team' })).toBe(false);
    expect(await verify('POST', '/v1/home/governance/get', { projection: 'session_defaults' }, 'home.governance.get')).toBe(hasProject || signedAccount);
    expect(await verify('POST', '/v1/home/governance/get', {}, 'home.governance.get')).toBe(false);
    expect(await verify('POST', '/v1/account/project-rows/read', { key: { kind: 'project-session-defaults', ...creation.projectContext.projectRef } }, actionId)).toBe(false);
    expect(await verify('POST', '/v1/account/project-rows/mutate', {}, actionId)).toBe(false);
  });

  it('admits single workspace-ref project-rows/read under deployments.deploy and refuses broader keys, authoring sessions, wrong serverId, and deployments.teardown', async () => {
    const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id,
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
      metadataVersion: 1, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      daemonState: null, daemonStateVersion: 0, installationId: crypto.randomUUID(),
      installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
    } });
    const homeId = await getOrCreateServerIdentityId();
    const workspaceId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();
    await db.projectSource.create({ data: { id: sourceId, name: 'Deploy Source', createdByAccountId: account.id,
      owner: { kind: 'account', accountId: account.id }, audience: [], attachments: [] } });
    const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: account.id,
      header: new Uint8Array(), body: new Uint8Array(), headerVersion: 1, bodyVersion: 1,
      dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') } });
    const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: sourceId,
      createdByAccountId: account.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
      controllerMachineId: machine.id, contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
    const target = { kind: 'machine' as const, machineId: machine.id };
    const mintDeploymentRoot = (actionId: 'deployments.deploy' | 'deployments.teardown') =>
      auth.mintExternalActionExecutionAuthorization({
        accountId: account.id, serverIdentityId: homeId,
        authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, actionId,
        machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
      }, { input: { environmentId: environment.id } });
    const makeVerifier = (root: Awaited<ReturnType<typeof mintDeploymentRoot>>, effectActionId: string) =>
      async (method: string, path: string, body: unknown, routeInput = body) =>
        (await verifyExternalActionDomainExecutionRequest({
          authorizationToken: root.token, effectActionId,
          encodedTarget: encodeExternalActionResolvedTargetV1(root.binding.target), method, path, body, routeInput,
          machineSignature: signExternalActionMachineRequestV1({
            authorizationToken: root.token, effectActionId, target: root.binding.target,
            installationId: machine.installationId!, requestId: root.binding.requestId,
            method, path, body, privateKey: keys.secretKey,
          }),
        })) !== null;

    const deployRoot = await mintDeploymentRoot('deployments.deploy');
    const verifyDeploy = makeVerifier(deployRoot, 'deployments.deploy');
    const validKey = { kind: 'workspace-ref', serverId: homeId, id: workspaceId } as const;
    expect(await verifyDeploy('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key: validKey })).toBe(true);
    expect(await verifyDeploy('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { serverId: homeId, kinds: ['workspace-ref'] })).toBe(true);
    expect(await verifyDeploy('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key: { ...validKey, serverId: 'other-home' } })).toBe(false);
    expect(await verifyDeploy('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, {
      key: { kind: 'project-session-defaults', serverId: homeId, projectKey: 'private' },
    })).toBe(false);
    expect(await verifyDeploy('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key: validKey, includeAuthoringSession: true })).toBe(false);
    expect(await verifyDeploy('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key: validKey }, {
      key: { ...validKey, id: crypto.randomUUID() },
    })).toBe(false);

    const teardownRoot = await mintDeploymentRoot('deployments.teardown');
    const verifyTeardown = makeVerifier(teardownRoot, 'deployments.teardown');
    expect(await verifyTeardown('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, { key: validKey })).toBe(false);
    expect(await verifyTeardown('POST', `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { serverId: homeId, kinds: ['workspace-ref'] })).toBe(false);
  });

  it.each(['teams.groups.create', 'teams.credentials.update', 'teams.credentials.externalKeys.create'] as const)(
    'prepares an authored label under the signed %s purpose', async actionId => {
      const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
      const keys = installationKeyPairFixture();
      const machine = await db.machine.create({ data: {
        id: crypto.randomUUID(), accountId: account.id,
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
        metadataVersion: 1, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        daemonState: null, daemonStateVersion: 0, installationId: crypto.randomUUID(),
        installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      } });
      const teamId = 'team';
      const id = crypto.randomUUID();
      const group = { v: 1, teamId, groupId: id, name: 'Group', requestKey: 'create-group' };
      const input = actionId === 'teams.groups.create' ? group
        : actionId === 'teams.credentials.update' ? { resourceId: id, expectedRevision: 0, displayName: 'Credential' }
          : { resourceId: id, teamMembershipId: 'member', keyId: id, label: 'External key' };
      const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
        serverIdentityId: await getOrCreateServerIdentityId(), authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
        actionId, machineId: machine.id, target: { kind: 'machine', machineId: machine.id }, requestId: crypto.randomUUID(),
        requestEnvelopeDigest: 'a'.repeat(43),
      }, { input });
      const verify = async (method: string, path: string, body?: unknown, effectActionId: string = actionId) =>
        (await verifyExternalActionDomainExecutionRequest({ authorizationToken: root.token, effectActionId,
          encodedTarget: encodeExternalActionResolvedTargetV1(root.binding.target), method, path, body, routeInput: body,
          machineSignature: signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId,
            target: root.binding.target, installationId: machine.installationId!, requestId: root.binding.requestId,
            method, path, ...(body === undefined ? {} : { body }), privateKey: keys.secretKey }) })) !== null;
      expect(await verify('GET', '/v1/account/encryption/currentness')).toBe(true);
      expect(await verify('POST', PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, { owner: { kind: 'team', teamId } })).toBe(true);
      expect(await verify('POST', PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, { owner: { kind: 'account', accountId: account.id } })).toBe(false);
      expect(await verify('POST', '/v1/teams/credential-resources/get', { resourceId: id })).toBe(actionId !== 'teams.groups.create');
      expect(await verify('POST', '/v1/teams/credential-resources/get', { resourceId: id }, 'teams.credentials.get')).toBe(false);
      if (actionId === 'teams.groups.create') {
        const path = getActionSpec(actionId).serverTransport!.path;
        expect(await verify('POST', path, group)).toBe(false);
        expect(await verify('POST', path, { ...group, name: { content: { t: 'plain', v: group.name }, recipients: [] } })).toBe(true);
      }
  });

  it('confines demanded defaults to the selected row, Source and Team and refuses mutation', async () => {
    const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id, metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux',
        happyCliVersion: 'test', homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
      metadataVersion: 1, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      daemonState: null, daemonStateVersion: 0, installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
    } });
    const homeId = await getOrCreateServerIdentityId();
    const input = { projectRef: { serverId: homeId, projectKey: 'selected' }, sourceRef: { serverId: homeId, sourceId: 'selected-source' }, primaryTeamId: 'selected-team' };
    await db.projectSource.create({ data: { id: input.sourceRef.sourceId, name: 'Selected', createdByAccountId: account.id,
      owner: { kind: 'team', teamId: 'linked-team' }, audience: [], attachments: [] } });
    const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
      authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, actionId: 'projects.sessionDefaults.get',
      machineId: machine.id, target: { kind: 'machine', machineId: machine.id }, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43) }, { input });
    const verify = async (method: string, path: string, body: unknown, effectActionId = root.binding.actionId, authorization = root, routeInput = body) =>
      (await verifyExternalActionDomainExecutionRequest({ authorizationToken: authorization.token, effectActionId,
        encodedTarget: encodeExternalActionResolvedTargetV1(authorization.binding.target), method, path, body, routeInput,
        machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId,
          target: authorization.binding.target, installationId: machine.installationId!, requestId: authorization.binding.requestId,
          method, path, body, privateKey: keys.secretKey }) })) !== null;
    const row = { key: { kind: 'project-session-defaults', ...input.projectRef } };
    expect(await verify('POST', '/v1/account/project-rows/read', row)).toBe(true);
    expect(await verify('POST', '/v1/account/project-rows/read', { key: { ...row.key, projectKey: 'sibling' } })).toBe(false);
    expect(await verify('POST', '/v1/account/project-rows/list', {})).toBe(false);
    const mutation = { mutations: [{ key: row.key, expectedRevision: 'absent', content: null }], expectedRefs: [], topologyChange: false };
    expect(await verify('POST', '/v1/account/project-rows/mutate', mutation)).toBe(false);
    const sourcePath = `/v1/projects/sources/selected-source?serverId=${encodeURIComponent(homeId)}`;
    expect(await verify('GET', sourcePath, undefined, 'projects.sources.read')).toBe(true);
    expect(await verify('GET', sourcePath.replace('selected-source', 'sibling-source'), undefined, 'projects.sources.read')).toBe(false);
    expect(await verify('POST', '/v1/teams/get', { v: 1, teamId: 'selected-team' }, 'teams.get')).toBe(true);
    expect(await verify('POST', '/v1/teams/get', { v: 1, teamId: 'sibling-team' }, 'teams.get')).toBe(false);
    const homeSpec = getActionSpec('home.governance.get');
    const homeInput = { projection: 'session_defaults' };
    const homeRead = bindHomeDomainHttpRequestV1({ transport: homeSpec.serverTransport!, inputSchema: homeSpec.inputSchema, input: homeInput });
    expect(await verify(homeRead.method, homeRead.path, homeRead.body, 'home.governance.get', root, homeInput)).toBe(true);
    expect(await verify(homeRead.method, homeRead.path, homeRead.body, 'home.governance.get', root, {})).toBe(false);
    const linkedRoot = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
      authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, actionId: 'projects.sessionDefaults.get',
      machineId: machine.id, target: { kind: 'machine', machineId: machine.id }, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'b'.repeat(43) },
      { input: { projectRef: input.projectRef, sourceRef: input.sourceRef, sharedTeamIds: ['different-shared-team'] } });
    expect(await verify('POST', '/v1/teams/get', { v: 1, teamId: 'linked-team' }, 'teams.get', linkedRoot)).toBe(true);
    expect(await verify('POST', '/v1/teams/get', { v: 1, teamId: 'different-shared-team' }, 'teams.get', linkedRoot)).toBe(false);
    const writeRoot = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id, serverIdentityId: homeId,
      authentication: { kind: 'account', tokenEpoch: account.tokenEpoch }, actionId: 'projects.organization.update',
      machineId: machine.id, target: { kind: 'machine', machineId: machine.id }, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'c'.repeat(43) },
      { input: { projectRef: input.projectRef, expectedRevision: 'absent', sessionDefaults: { expectedRevision: 'absent', defaults: {} } } });
    expect(await verify('POST', '/v1/account/project-rows/mutate', mutation, 'projects.organization.update', writeRoot)).toBe(true);
  });

  it.each(['machines.presets.get', 'machines.isolation.set'] as const)('admits only the supporting preset read for %s', async (actionId) => {
    const account = await db.account.create({
      data: { publicKey: null, encryptionMode: 'plain' },
    });
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({
      data: {
        id: crypto.randomUUID(),
        accountId: account.id,
        metadata: encodePlainMachineStoredContent({
          host: 'controller',
          platform: 'linux',
          happyCliVersion: 'test',
          homeDir: '/home/controller',
          happyHomeDir: '/home/controller/.happier',
        }),
        metadataVersion: 1,
        dataEncryptionKey: decodeBase64(
          MACHINE_PLAIN_DATA_KEY_MARKER,
          'base64',
        ),
        daemonState: null,
        daemonStateVersion: 0,
        installationId: crypto.randomUUID(),
        installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      },
    });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
      kind: 'account',
      authority: 'present_user',
    });
    const homeId = await getOrCreateServerIdentityId();
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    registerExternalActionRoutes(app, {
      dispatch: async () => ({
        kind: 'placement_error',
        code: 'target_unavailable',
      }),
    });
    try {
      const presetInput = { homeId, id: crypto.randomUUID() };
      const policy = { configuredSandboxes: { local: { provisioner: { pluginId: 'test.local', localId: 'vm' }, presetId: presetInput.id } },
        workKinds: { sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } };
      const input = actionId === 'machines.presets.get' ? presetInput : { machineId: machine.id, expectedMetadataVersion: 1,
        expectedPolicy: policy, policy };
      const minted = await app.inject({
        method: 'POST',
        url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
        headers: { authorization: `Bearer ${token}` },
        payload: {
          v: 1,
          machineId: machine.id,
          envelope: ExternalActionRequestEnvelopeV1Schema.parse({
            v: 1,
            requestId: crypto.randomUUID(),
            target: { kind: 'machine', machineId: machine.id },
            input,
          }),
        },
      });
      expect(minted.statusCode, minted.body).toBe(200);
      const root = ExternalActionExecutionAuthorizationV1Schema.parse(
        minted.json(),
      );
      const verify = async (path: string, body: unknown, effectActionId: string = actionId) => {
        let phase: string | undefined;
        const result = await verifyExternalActionDomainExecutionRequest({
          authorizationToken: root.token,
          effectActionId,
          encodedTarget: encodeExternalActionResolvedTargetV1(
            root.binding.target,
          ),
          method: 'POST',
          path,
          body,
          machineSignature: signExternalActionMachineRequestV1({
            authorizationToken: root.token,
            effectActionId,
            target: root.binding.target,
            installationId: machine.installationId!,
            requestId: root.binding.requestId,
            method: 'POST',
            path,
            body,
            privateKey: keys.secretKey,
          }),
          onRefusal: (refused) => {
            phase = refused;
          },
        });
        return {
          admitted:
            result !== null && result.principal.accountId === account.id,
          phase,
        };
      };
      const path = machinePresetActionEndpointPathV1('machines.presets.get');

      expect(await verify(path, presetInput)).toEqual({
        admitted: true,
        phase: undefined,
      });
      expect(
        await verify(
          machinePresetActionEndpointPathV1('machines.presets.archive'),
          presetInput,
        ),
      ).toEqual({ admitted: false, phase: 'verification_purpose' });
      expect(await verify(machinePresetActionEndpointPathV1('machines.presets.list'), { homeId })).toEqual({ admitted: false, phase: 'verification_purpose' });
      if (actionId === 'machines.isolation.set') {
        expect(await verify(path, { ...presetInput, homeId: 'another-home' })).toEqual({ admitted: false, phase: 'verification_purpose' });
        expect(await verify(path, presetInput, 'machines.roles.set')).toMatchObject({ admitted: false });
        const outsider = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const outsiderToken = await auth.createToken(outsider.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const refused = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
          headers: { authorization: `Bearer ${outsiderToken}` }, payload: { v: 1, machineId: machine.id,
            envelope: { v: 1, requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: machine.id }, input } } });
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({ code: 'target_unavailable' });
      }
    } finally {
      await app.close();
    }
  });

  it('serves a signed Account plan read to the Session requester only, never the Machine custodian', async () => {
    const plans = { v: 1, graceDays: 90, teams: null, supporter: null, plans: [{ id: 'plus', name: 'Happier Plus',
      limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 500, artifactStorageBytes: null },
      prices: [{ interval: 'month', amountMinor: 699, currency: 'usd', checkoutUrl: 'https://buy.example/plus' }] }] };
    const previousPlans = process.env.HAPPIER_PLANS__CONFIG;
    process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(plans);
    const requester = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    await inTx(tx => writeAccountPlanStateInTx(tx, custodian.id, { plan: 'plus', planSource: 'polar',
      planEndsAt: new Date(Date.now() + 30 * 86_400_000), planRenews: true }));
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: custodian.id,
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
    } });
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
      principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    const session = await db.session.create({ data: { accountId: requester.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
    await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id, sessionId: session.id, data: 'source' } });
    const resolveCurrentSessionMachine = async () => machine.id;
    const actionId = 'account.plan.get';
    const target = { kind: 'machine', machineId: machine.id } as const;
    const requestId = crypto.randomUUID();
    const root = await auth.mintExternalActionExecutionAuthorization({
      accountId: requester.id, serverIdentityId: await getOrCreateServerIdentityId(),
      authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, actionId,
      machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: null, requestId },
      sessionActionSource: { machineId: machine.id, installationId },
    }, { resolveCurrentSessionMachine });
    const signedHeaders = (path: string, effectActionId: string = actionId) => ({
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
      [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
      [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
        effectActionId, target, installationId, requestId, method: 'GET', path, body: undefined, privateKey: keys.secretKey }),
    });
    const verify = (path: string, effectActionId: string = actionId, signed = true) => verifyExternalActionDomainExecutionRequest({
      authorizationToken: root.token, effectActionId, encodedTarget: encodeExternalActionResolvedTargetV1(target),
      method: 'GET', path, body: undefined, resolveCurrentSessionMachine,
      // The authentication hook carries the parsed query as route input.
      routeInput: Object.fromEntries(new URL(path, 'http://home').searchParams),
      machineSignature: signed ? signedHeaders(path, effectActionId)[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] : '',
    });
    expect(await verify('/v1/account/plan')).not.toBeNull();
    for (const [label, refused] of [
      ['unadmitted quota operand', verify('/v1/account/plan?includeQuota=1')],
      ['different effect', verify('/v1/account/plan', 'usage.query')],
      ['different route', verify('/v1/account/plan/resets/redeem')],
      ['unsigned', verify('/v1/account/plan', actionId, false)],
    ] as const) expect(await refused, label).toBeNull();

    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
    enableAuthentication(app);
    registerAccountPlanRoute(app);
    try {
      const read = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/v1/account/plan', headers });
      const bearer = async (accountId: string) => ({ authorization: `Bearer ${await auth.createToken(accountId, undefined,
        { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })}` });
      const signed = await read(signedHeaders('/v1/account/plan'));
      expect(signed.statusCode, signed.body).toBe(200);
      const own = await read(await bearer(requester.id));
      expect(own.statusCode, own.body).toBe(200);
      // The same typed result the requester's own App reads, and nothing of the custodian's plan.
      expect(AccountPlanResponseV1Schema.parse(signed.json())).toEqual(AccountPlanResponseV1Schema.parse(own.json()));
      expect(AccountPlanResponseV1Schema.parse(signed.json()).plan).toBeNull();
      expect(signed.body).not.toContain('polar');
      const custodianRead = await read(await bearer(custodian.id));
      expect(AccountPlanResponseV1Schema.parse(custodianRead.json()).plan).toMatchObject({ id: 'plus', source: 'polar' });
      const wrongEffect = await read(signedHeaders('/v1/account/plan', 'usage.query'));
      expect(wrongEffect.statusCode, wrongEffect.body).toBeGreaterThanOrEqual(400);
      expect(wrongEffect.body).not.toContain('polar');
    } finally {
      await app.close();
      if (previousPlans === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
      else process.env.HAPPIER_PLANS__CONFIG = previousPlans;
    }
  });

  it('admits signed Pending reset-start, coverage batches and quota refresh for the Session requester only', async () => {
    const source = { bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai' }, accountId: 'account' } } as const;
    const sibling = { ...source, ref: { ...source.ref, accountId: 'not-connected' } } as const;
    const plainMachine = (accountId: string, installationMlDsa65PublicKey = new Uint8Array(tweetnacl.sign.keyPair().publicKey)) => db.machine.create({ data: {
      id: crypto.randomUUID(), accountId, installationId: crypto.randomUUID(), installationMlDsa65PublicKey,
      metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    const recordIds = { requester: 'paug_v1_requester1', custodian: 'paug_v1_custodian1' };
    const createRecord = (accountId: string, recordId: string) => db.providerAccountUsageRecord.create({ data: { accountId, recordId,
      providerId: 'openai', accountSubjectId: 'account', subjectKind: 'account', quotaScope: 'account', quotaScopeIdKey: '',
      recordKeyJson: {}, payloadMode: 'plain_json_v1', status: 'ok' } });
    const requester = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    await createRecord(custodian.id, recordIds.custodian);
    const keys = installationKeyPairFixture();
    const machine = await plainMachine(custodian.id, new Uint8Array(keys.publicKey));
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
      principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    const agentSession = await db.session.create({ data: { accountId: requester.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
    await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id, sessionId: agentSession.id, data: 'source' } });
    const resolveCurrentSessionMachine = async () => machine.id;
    const actionId = 'connectedServices.quota.get';
    const target = { kind: 'machine', machineId: machine.id } as const;
    const requestId = crypto.randomUUID();
    const root = await auth.mintExternalActionExecutionAuthorization({
      accountId: requester.id, serverIdentityId: await getOrCreateServerIdentityId(),
      authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, actionId,
      machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: agentSession.id, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: null, requestId },
      sessionActionSource: { machineId: machine.id, installationId: machine.installationId! },
    }, { resolveCurrentSessionMachine });
    const signedHeaders = (path: string, body: unknown, effectActionId: string = actionId) => ({
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
      [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
      [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
        effectActionId, target, installationId: machine.installationId!, requestId, method: 'POST', path,
        body: projectNativeJsonValueForTransport(body), privateKey: keys.secretKey }),
    });
    const verify = (path: string, body: unknown, effectActionId: string = actionId) => verifyExternalActionDomainExecutionRequest({
      authorizationToken: root.token, effectActionId, encodedTarget: encodeExternalActionResolvedTargetV1(target),
      method: 'POST', path, body: projectNativeJsonValueForTransport(body), resolveCurrentSessionMachine,
      routeInput: body, machineSignature: signedHeaders(path, body, effectActionId)[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER],
    });
    const pendingBatch = { sources: [source, sibling] };
    const range = { startAtMs: 0, endAtMs: 30 * 86_400_000 };
    const coverageBatch: { queries: Record<string, unknown>[] } = { queries: [
      { recordId: recordIds.requester, range, includeCoverage: true },
      { recordId: recordIds.custodian, range, includeCoverage: true },
      { source, range, includeCoverage: true },
    ] };
    expect(await verify(PENDING_RESET_STARTS_READ_BATCH_PATH, pendingBatch)).not.toBeNull();
    expect(await verify(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, coverageBatch)).not.toBeNull();
    for (const [label, path, body, effect] of [
      ['Pending batch names another Account', PENDING_RESET_STARTS_READ_BATCH_PATH, { ...pendingBatch, accountId: custodian.id }, actionId],
      ['Pending batch query operand', `${PENDING_RESET_STARTS_READ_BATCH_PATH}?accountId=${custodian.id}`, pendingBatch, actionId],
      ['Pending batch under another effect', PENDING_RESET_STARTS_READ_BATCH_PATH, pendingBatch, 'connectedServices.quota.refresh'],
      ['coverage with a page projection', PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH,
        { queries: [{ ...coverageBatch.queries[0], projection: { kind: 'page' } }] }, actionId],
      ['coverage maintenance arm', PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH,
        { queries: [{ ...coverageBatch.queries[0], maintenance: true }] }, actionId],
      ['coverage names another Account', PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH,
        { queries: [{ ...coverageBatch.queries[0], accountId: custodian.id }] }, actionId],
    ] as const) expect(await verify(path, body, effect), label).toBeNull();

    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
    enableAuthentication(app);
    registerQualifiedConnectedAccountCredentialRoutesV4(app);
    try {
      const snapshot = createUsageSnapshot({ fetchedAt: 86_400_000 + 1000 });
      const usageRef = { service: { pluginId: 'example.connected-accounts', localId: 'usage-days' }, accountId: 'usage-days' };
      async function writeUsageRecord(accountId: string) {
        const headers = { authorization: `Bearer ${await auth.createToken(accountId, undefined,
          { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })}` };
        const credential = await app.inject({ method: 'POST', url: '/v4/connect/qualified/credential', headers, payload: {
          ref: usageRef, authenticationModeId: 'api-key', expectedCredentialRevision: null, content: { t: 'plain', v: { token: 'fixture' } },
          metadata: { scopes: [], providerIdentity: { accountId: snapshot.recordKey.accountSubjectId } } } });
        expect(credential.statusCode, credential.body).toBe(200);
        const payload = {
          source: { ref: usageRef, bindingKind: 'account' }, expectedCredentialRevision: credential.json<{ credentialRevision: string }>().credentialRevision,
          expectedConfigurationRevision: null, recordId: snapshot.recordId, recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1',
          status: 'ok', snapshot, fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
        };
        const written = await app.inject({ method: 'POST', url: '/v4/connect/qualified/provider-account-usage', headers, payload });
        expect(written.statusCode, written.body).toBe(200);
        return payload;
      }
      const usageBody = await writeUsageRecord(requester.id);
      coverageBatch.queries[0] = { recordId: snapshot.recordId, range, includeCoverage: true };
      const coverage = await app.inject({ method: 'POST', url: PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, payload: coverageBatch,
        headers: { ...currentAccountStoredContentCompatibilityHeaders, ...signedHeaders(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, coverageBatch) } });
      expect(coverage.statusCode, coverage.body).toBe(200);
      const frames = coverage.body.trim().split('\n').map(line => ProviderAccountUsageDaySummaryBatchFrameV1Schema.parse(JSON.parse(line)));
      const summary = (index: number) => frames.flatMap(frame => frame.index === index && frame.kind === 'summary' ? [frame.value] : [])[0];
      expect(summary(0)).toMatchObject({ status: 'resolved' });
      // The custodian's record stays refused beside its resolved sibling.
      expect(summary(1)).toEqual({ status: 'not_found' });
      expect(coverage.body).not.toContain(custodian.id);

      const refreshActionId = CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1;
      const refreshPath = '/v4/connect/qualified/quotas/refresh';
      const usagePath = '/v4/connect/qualified/provider-account-usage';
      const refreshBody = { ref: usageRef };
      // The Machine custodian has the same connected reference and record identity.
      const custodianUsageBody = await writeUsageRecord(custodian.id);
      const mintRefresh = async (input: { account: typeof usageRef } & ({ scope: 'account' } | { machineId: string })) => {
        const requestId = crypto.randomUUID();
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target, input });
        return auth.mintExternalActionExecutionAuthorization({
          accountId: requester.id, serverIdentityId: root.binding.serverIdentityId,
          authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, actionId: refreshActionId,
          machineId: machine.id, target, requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: agentSession.id, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'turn', callerPermissionMode: null, requestId },
          sessionActionSource: { machineId: machine.id, installationId: machine.installationId! },
        }, { input, resolveCurrentSessionMachine });
      };
      const refreshProof = (authorization: Awaited<ReturnType<typeof mintRefresh>>, method: 'GET' | 'POST', path: string, payload?: unknown) => ({
        authorizationToken: authorization.token, effectActionId: refreshActionId, encodedTarget: encodeExternalActionResolvedTargetV1(target),
        method, path, body: payload === undefined ? undefined : projectNativeJsonValueForTransport(payload), resolveCurrentSessionMachine,
        machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: refreshActionId,
          target, installationId: machine.installationId!, requestId: authorization.binding.requestId, method, path,
          body: payload === undefined ? undefined : projectNativeJsonValueForTransport(payload), privateKey: keys.secretKey }),
      });
      const machineRefresh = await mintRefresh({ account: usageRef, machineId: machine.id });
      const signedRefresh = (path: string, payload: object, authorization = machineRefresh) => {
        const proof = refreshProof(authorization, 'POST', path, payload);
        return app.inject({ method: 'POST', url: path, payload, headers: {
          [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: proof.authorizationToken,
          [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: proof.effectActionId,
          [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: proof.encodedTarget,
          [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: proof.machineSignature,
        } });
      };
      const refreshed = await signedRefresh(refreshPath, refreshBody);
      expect(refreshed.statusCode, refreshed.body).toBe(200);
      expect(refreshed.json()).toEqual({ success: true });
      const requesterUsage = await db.providerAccountUsageRecord.findFirstOrThrow({ where: { accountId: requester.id, recordId: snapshot.recordId } });
      const custodianUsage = await db.providerAccountUsageRecord.findFirstOrThrow({ where: { accountId: custodian.id, recordId: snapshot.recordId } });
      expect(requesterUsage.refreshRequestedAt).not.toBeNull();
      expect(custodianUsage.refreshRequestedAt).toBeNull();
      expect((await signedRefresh(refreshPath, { ...refreshBody, accountId: custodian.id })).statusCode).toBeGreaterThanOrEqual(400);
      expect((await signedRefresh('/v4/connect/qualified/credential', refreshBody)).statusCode).toBeGreaterThanOrEqual(400);

      const accountRefresh = await mintRefresh({ account: usageRef, scope: 'account' });
      const groupQuery = new URLSearchParams({
        service: encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountServiceRefSchema, usageRef.service),
      });
      for (const [method, path, payload] of [
        ['GET', '/v1/account/encryption/currentness'],
        ['GET', '/v2/account/settings'],
        ['GET', `/v4/connect/qualified/groups?${groupQuery}`],
        ['POST', usagePath, usageBody],
      ] as const) {
        let refusal: string | undefined;
        const verified = await verifyExternalActionDomainExecutionRequest({
          ...refreshProof(accountRefresh, method, path, payload), onRefusal: phase => { refusal = phase; },
        });
        expect.soft(verified?.principal.accountId ?? refusal, path).toBe(requester.id);
      }
      const published = await signedRefresh(usagePath, usageBody, accountRefresh);
      expect(published.statusCode, published.body).toBe(200);
      expect((await signedRefresh(usagePath, custodianUsageBody, accountRefresh)).statusCode).toBe(409);
      expect(await verifyExternalActionDomainExecutionRequest(refreshProof(accountRefresh, 'POST', usagePath,
        { ...usageBody, accountId: custodian.id }))).toBeNull();
      expect(await verifyExternalActionDomainExecutionRequest(refreshProof(accountRefresh, 'POST', usagePath,
        { ...usageBody, source: { ...usageBody.source, bindingKind: 'group_member', groupId: 'pool' } }))).toBeNull();
      expect(await verifyExternalActionDomainExecutionRequest(refreshProof(accountRefresh, 'GET',
        `/v4/connect/qualified/groups?${groupQuery}&service=another`))).toBeNull();
      expect(await verifyExternalActionDomainExecutionRequest(refreshProof(accountRefresh, 'GET', '/v1/account/profile'))).toBeNull();
    } finally {
      await app.close();
    }
  });
});
