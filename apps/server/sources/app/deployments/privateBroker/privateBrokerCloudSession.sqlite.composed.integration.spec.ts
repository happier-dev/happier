import { z } from 'zod/mini';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { defineBrokerHostedOperation } from './privateBrokerJobs';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import pino from 'pino';

import { ACTION_INVOKE_ACTION_ID_V1, AGENT_MODELS_LIST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1,
    SHARED_SAVED_SECRET_CREATE_ACTION_ID_V1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    SignedBrokerPressV1Schema, computeBrokerEntryDigestV1, createBrokerEntrySigningInputV1, readBrokerEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { CLAUDE_OAUTH_TOKEN_URL, OPENAI_CODEX_OAUTH_PROFILE, computeConnectedAccountAccessTokenFingerprint } from '@happier-dev/plugin-sdk/connected-accounts';
import { HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import {
    TeamCredentialBrokerPermissionPreparationV1Schema,
    TeamCredentialBrokerPermissionReadV1Schema,
    TeamCredentialDirectMaterialUpsertResponseV1Schema,
    teamCredentialDirectMaterialPathV1,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { SessionSpawnNewHomeActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { deriveBrokerApiKeySigningPublicKeyV1, signBrokerApiKeyPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    bindPluginUiNewSessionPostCreateActionV1, bindPluginUiNewSessionStartRefusalV1, PluginUiOpenNewSessionRequestV1Schema,
} from '@happier-dev/protocol/plugins/ui';
import { isPluginError, isRecord } from '@happier-dev/plugin-sdk';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import {
    createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1,
    projectAdmittedSessionOwnerCompatibilityViewV1, SESSION_METADATA_LAYOUT_VERSION_V1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import {
    applyAcpConfigOptionIntentSessionMetadata, applyAcpSessionModeIntentSessionMetadata, applyModelIntentSessionMetadata,
} from '@happier-dev/agents/session/state/metadataWriters';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it, onTestFinished, vi } from 'vitest';

import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { readQualifiedConnectedAccountSourceIdentityInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerHomeSessionInputPictureRoutes } from '@/app/api/routes/session/registerHomeSessionInputPictureRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from '@/app/api/routes/session/registerSessionReadBatchRoute';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { eventRouter } from '@/app/events/eventRouter';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readAdmittedHomeCloudOwnerMetadata } from '@/app/session/cloud/homeCloudOwnerMetadata';
import { updateSessionMetadataEnvelopeTuple } from '@/app/session/sessionWriteService';
import { createHomeCloudPublisherHost } from '@/app/session/cloud/createHomeCloudPublisherHost';
import { startHomeCloudPublisherHost } from '@/app/session/cloud/startHomeCloudPublisherHost';
import { sendWorkflowHomeOriginInput } from '@/app/workflows/sendWorkflowHomeOriginInput';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { adoptBrokerSignerChangeInTx, deliverBrokerSignerChange } from '@/app/encryption/brokerSignerChange';
import { storePlainAccountSettingsDbValue } from '@/app/encryption/accountSettingsStorage';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { decodeSessionMessageContentFromStorage } from '@/storage/sessionMessageContent';
import { encrypt } from '../../../../../cli/src/api/encryption';
import { createMachineTerminalTokenForTests } from '@/testkit/machineTerminal.testkit';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { auth } from '@/app/auth/auth';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { connect } from '../../../../../../packages/sdk/src/connect';
import { createSignedAccountContentBinding, createConversionRecipientFixture, storeAccountPqEnrollmentFixture } from '@/testkit/accountEncryption';
import tweetnacl from 'tweetnacl';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { resolveActionSessionTargets } from '../../../../../../packages/protocol/src/actions/executor/sessionTargets';
import { TRIAGE_ACCOUNT_ACTIONS } from '../../../../../../packages/plugins/triage/src/accountDefinition';
import { createTriageLinkEntryToSessionActionHandler } from '../../../../../../packages/plugins/triage/src/actions/sessionLinks';
import { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, TriageLinkEntryToSessionInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/sessionLinksProtocol';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../../../../../packages/plugins/triage/src/internalTasks/identity';
import { requestTriageNewSessionAuthoringV1 } from '../../../../../../packages/plugins/triage/src/sessions/newSessionAuthoring';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '../../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { prepareInstalledBrokerEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal, signInstalledPrivateBrokerProof, withInstalledBrokerJobSigningSeed } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { prepareInstalledBrokerPermission, withdrawInstalledBrokerComputerPermission } from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';
import { createBrokerTestDatabase, signBrokerSignerChange } from './privateBroker.testFixture';
import { readBrokerNdjson } from './privateBrokerNdjson';
import { BROKER_SESSIONS_PATH, privateBrokerSessionAcceptedSchema, privateBrokerSessionEventSchema } from './privateBrokerSessionContract';
import { connectPrivateBrokerStore } from './privateBrokerStore';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});

vi.mock('socket.io-client', async original =>
    (await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

// Each case drives a Home, a Broker and the App through many Sessions; a full worker needs several times the usual 20 seconds.
vi.setConfig({ testTimeout: 180_000 });

it('streams, resumes, and stops a signed Home Cloud Session using credentials held only by its Broker', () =>
    exerciseBrokerCloudSession('e2ee'));

it.each(['full replay', 'suffix only'] as const)('keeps Broker Cloud text and tools ordered after Home restarts with %s', transcriptReplay =>
    exerciseBrokerCloudSession('e2ee', undefined, transcriptReplay));

it('recovers Broker Cloud after failed immediate take-up by Send, Open, and Stop', () =>
    exerciseBrokerCloudSession('e2ee', { outageOnly: true }));

it.each(['plain', 'e2ee'] as const)('requires current Allow for a signed Broker Start and inactive Open (%s)', mode =>
    exerciseBrokerCloudSession(mode, { verifyAllow: true }));

it.each(['available', 'leased'] as const)('handles Allow for a previously connected Codex sign-in (%s)', renewableAllow =>
    exerciseBrokerCloudSession('e2ee', { renewableAllow }));

it.each(['composer', 'trigger'] as const)('keeps the original Cursor subscription after Allow in the %s', cursorAllow =>
    exerciseBrokerCloudSession('e2ee', { renewableAllow: 'available', cursorAllow }));

it.each(['codex', 'claude'] as const)('delivers the App sign-in to an offline own computer and renews its native access (%s)', ownDelivery =>
    exerciseBrokerCloudSession('e2ee', { renewableAllow: 'available', ownDelivery }));

it('delivers signed pictures on Start and on a waiting Send', () =>
    exerciseBrokerCloudSession('e2ee', { pictures: true }));

it('delivers the Session selection signed by the App on Send through the Broker', () =>
    exerciseBrokerCloudSession('e2ee', { sessionChoice: true }));

it('holds a chosen effort when only the App model catalog is unavailable', () =>
    exerciseBrokerCloudSession('e2ee', { sessionChoice: 'catalog_unavailable' }));

it.each([false, true])('addresses a Task before the signed Broker Start and retries its lost reply (picture: %s)', pictures =>
    exerciseBrokerCloudSession('e2ee', { taskStart: true, ...(pictures ? { pictures } : {}) }));

it.each(['plain', 'e2ee'] as const)('uses the enrolled API key for the pinned model request (%s)', mode =>
    exerciseBrokerCloudSession(mode, { apiKeyModels: true }));

const signerCurrentnessScenarios = ['restored', 'held', 'computer', 'overlap', 'refused'] as const;

it.each(signerCurrentnessScenarios)('handles a waiting Broker signer change on currentness reads (%s)', signerCurrentness =>
    exerciseBrokerCloudSession('e2ee', { signerCurrentness }));

const firstDeliveryScenarios = [
    'lost_admission_press', 'lost_admission_open', 'offered_options', 'before_start',
    'withdrawn_after_admission', 'replaced_after_admission', 'changed_launch',
    'picture_refusal', 'lost_receipt', 'lost_original_observations', 'lost_original_acceptance', 'lost_original_turn_start',
    'lost_turn_start_before_receipt_then_open', 'lost_turn_start_before_receipt_then_restart',
    'twice', 'concurrent', 'restart_home', 'restart_broker', 'expired_before_broker',
] as const;

it.each(firstDeliveryScenarios)('settles first-message delivery after %s', firstDelivery =>
    exerciseBrokerCloudSession(firstDelivery.startsWith('lost_turn_start_before_receipt') ? 'plain' : 'e2ee', { pictures: true, firstDelivery }));

async function exerciseBrokerCloudSession(mode: 'plain' | 'e2ee', options?: {
    apiKeyModels?: true; verifyAllow?: true; renewableAllow?: 'available' | 'leased'; outageOnly?: true; pictures?: true; sessionChoice?: true | 'catalog_unavailable';
    firstDelivery?: typeof firstDeliveryScenarios[number]; taskStart?: true; ownDelivery?: 'codex' | 'claude'; cursorAllow?: 'composer' | 'trigger';
    signerCurrentness?: typeof signerCurrentnessScenarios[number];
}, transcriptReplay?: 'full replay' | 'suffix only') {
    const outageOnly = options?.outageOnly === true;
    const uncertainChoiceText = 'Cursor received this message but its receipt was lost';
    const origin = 'https://cloud-broker.example.test';
    const submitToken = randomBytes(32).toString('base64url');
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, initFiles: options?.pictures, tempDirPrefix: 'broker-cloud-session-', env: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        ...(options?.pictures ? { HAPPIER_FEATURE_ATTACHMENTS_UPLOADS__ENABLED: '1' } : {}),
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
    } });
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        const storage = await createBrokerTestDatabase();
        try {
            const proofLifetimeMs = 55_000;
            const brokerId = 'cloud-broker';
            const keyId = 'cloud-wrapping-key';
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
            const secret = randomBytes(32);
            const { id: accountId } = await db.account.create({ data: {
                encryptionMode: mode,
                ...(mode === 'e2ee' ? {
                    ...(options?.apiKeyModels ? createSignedAccountContentBinding(undefined, tweetnacl.sign.keyPair.fromSeed(secret)) : createSignedAccountContentBinding()),
                    pqSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret))),
                } : {}),
            } });
            const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const credentials = { token, ...(mode === 'e2ee' ? { secret: encodeBase64(secret, 'base64url') } : {}) };
            const authority = { homeId, accountId, isCurrent: () => true, credentials, encryptionMode: mode };
            const ownInstallation = options?.ownDelivery ? await (async () => {
                const ed25519 = installationKeyPairFixture(randomBytes(32));
                const xwingSeed = Uint8Array.from(randomBytes(32));
                const recipient = await createXWingDraft11Recipient(xwingSeed);
                const machineId = randomUUID();
                const installationId = randomUUID();
                const binding = await signMachineInstallationBindingV1({
                    payload: { v: 1, homeId, accountId, machineId, installationId,
                        installationMlDsa65Pk: encodeBase64(ed25519.publicKey, 'base64url'),
                        installationXWingPk: encodeBase64(recipient.publicKey, 'base64url') },
                    recoverySecret: secret,
                    accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)), 'base64url'),
                    randomBytes,
                });
                if (!binding) throw new Error('Expected the App to certify its computer');
                const metadata = encodeBase64(encrypt(secret, 'legacy', { host: 'offline', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }));
                const daemonState = encodeBase64(encrypt(secret, 'legacy', { status: 'stopped' }));
                await db.machine.create({ data: {
                    id: machineId, accountId, active: false, metadata, daemonState, installationBinding: binding, installationId,
                    installationMlDsa65PublicKey: decodeBase64(binding.installationMlDsa65Pk, 'base64url'),
                    installationXWingPublicKey: recipient.publicKey,
                } });
                const swappedInstallationId = randomUUID();
                const swappedMachineId = randomUUID();
                const certified = await signMachineInstallationBindingV1({
                    payload: { v: 1, homeId, accountId, installationId: swappedInstallationId, machineId: swappedMachineId,
                        installationMlDsa65Pk: binding.installationMlDsa65Pk, installationXWingPk: binding.installationXWingPk },
                    recoverySecret: secret,
                    accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)), 'base64url'),
                    randomBytes,
                });
                if (!certified) throw new Error('Expected the App to certify its second computer');
                await db.machine.create({ data: {
                    id: swappedMachineId, accountId, active: false, metadata, daemonState, installationBinding: certified, installationId: swappedInstallationId,
                    installationMlDsa65PublicKey: installationKeyPairFixture(randomBytes(32)).publicKey,
                    installationXWingPublicKey: recipient.publicKey,
                } });
                return { ed25519, installationId, machineId, xwingSeed, swappedMachineId, swappedInstallationId };
            })() : undefined;
            const homeOrigin = 'https://cloud-home.example.test';
            const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'broker-cursor' };
            let selected = await prepareInstalledBrokerEntry(authority, {
                brokerId, wrappingKey,
                entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'api-key', destination: null, ref, settings: {} },
                secret: { credentialValues: { apiKey: 'cursor-private-boundary-key' }, configurationValues: {} },
            });
            if (!selected) throw new Error('Expected the App to prepare the entry');
            if (options?.firstDelivery || options?.taskStart) {
                // Register the already-completed credential at the custody boundary. This fixture exercises Cloud delivery.
                const { sealedSecret } = selected.enrollment;
                if (!sealedSecret) throw new Error('Expected a sealed test credential');
                const completed = { ...selected.signedEntry.entry, completion: {
                    stateDigest: selected.entryDigest, callbackUrl: 'https://cloud-broker.example.test/v1/broker/oauth/callback',
                } };
                const signature = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) =>
                    encodeBase64(await signAccountMlDsa65(createBrokerEntrySigningInputV1(completed), seed, randomBytes), 'base64url'));
                if (!signature) throw new Error('Expected the App to sign the completed entry');
                const entryDigest = computeBrokerEntryDigestV1(completed);
                const store = await connectPrivateBrokerStore(storage.url);
                try {
                    expect(await store.enrollEntry(readBrokerEntryHeaderV1(completed), sealedSecret, entryDigest)).toBe(true);
                } finally {
                    await store.close();
                }
                selected = { signedEntry: { entry: completed, signature }, enrollment: { entry: completed, signature, sealedSecret }, entryDigest };
            }
            const providerSessionId = 'bc-00000000-0000-0000-0000-000000000001';
            const posts: unknown[] = [];
            const providerPaths: string[] = [];
            const openingText = 'I will inspect the project. ';
            const unfinishedText = 'All tests ';
            const suffixText = 'pass.';
            let transcriptStreams = 0;
            const releaseRetryProvider = Promise.withResolvers<void>();
            const reachedRetryProvider = Promise.withResolvers<void>();
            const lostAdmission = options?.firstDelivery === 'lost_admission_open' || options?.firstDelivery === 'lost_admission_press';
            let dropAdmissionReply = lostAdmission;
            let checkRetryReadScope = options?.firstDelivery === 'lost_admission_open';
            const signedRetries: Array<{ operationId: string; input: { configuration: { options: Record<string, unknown> } } }> = [];
            const credentialChangesAfterAdmission = options?.firstDelivery === 'withdrawn_after_admission'
                || options?.firstDelivery === 'replaced_after_admission';
            let changeAdmittedCredential: (() => Promise<unknown>) | undefined;
            let refusalsRemaining = options?.firstDelivery === 'twice' ? 2
                : options?.firstDelivery === 'before_start' || options?.firstDelivery === 'concurrent'
                || options?.firstDelivery === 'restart_home' || options?.firstDelivery === 'restart_broker'
                || credentialChangesAfterAdmission || options?.firstDelivery === 'changed_launch'
                || lostAdmission || options?.firstDelivery === 'offered_options' ? 1 : 0;
            const observations: { kind?: string; code?: string }[] = [];
            const releaseThirdReply = Promise.withResolvers<void>();
            const heldRecoveryReplies = new Map<string, Promise<void>>();
            let finishedWithoutStream: string | undefined;
            const releaseFirstReceipt = Promise.withResolvers<void>();
            const followUpReceived = Promise.withResolvers<void>();
            const releaseFollowUpReceipt = Promise.withResolvers<void>();
            const followUpStartPrompt = 'Start before stopping the next turn';
            const followUpPrompt = 'Stop while the follow-up receipt is held';
            let heldCancel: Promise<Response> | undefined;
            let slowStartReached = false;
            const slowStartPrompt = 'Start with a slow Broker receipt';
            const withdrawnStartPrompt = 'Start before withdrawing its Broker credential';
            const renewals: string[] = [];
            const originalRefreshToken = randomUUID();
            const providerRefreshToken = randomUUID();
            const providerAccountId = randomUUID();
            const organizationUuid = randomUUID();
            const brokerClock = new AsyncLocalStorage<number>();
            let brokerOffsetMs = 0;
            const foreignHomeId = randomUUID();
            const foreignSubmitToken = randomBytes(32).toString('base64url');
            const hostedAction = { pluginId: ref.service.pluginId, localId: 'describe-fixture' };
            const brokerSettings: Parameters<typeof createPrivateDeploymentBroker>[0] = {
                ...(options?.apiKeyModels ? { hostedContributions: [{
                    pluginId: ref.service.pluginId,
                    readCredentialLifecycle: () => ({
                        async materialize({ credentialValues }) { return credentialValues.apiKey ?? ''; },
                        async refresh() { return { status: 'reconnectRequired', diagnostic: { code: 'reauth_required', severity: 'error', message: 'Fixture key expired' } }; },
                    }),
                    operations: [defineBrokerHostedOperation({
                        id: hostedAction.localId, actionId: formatQualifiedPluginActionId(hostedAction),
                        effect: 'read', inputSchema: z.strictObject({ view: z.string() }),
                        authenticationModeIds: { [ref.service.localId]: ['api-key'] },
                        async run({ input, credentials }) {
                            expect(credentials.map(item => item.grant)).toEqual(['cursor-private-boundary-key']);
                            return { view: input.view };
                        },
                    })],
                }] } : {}),
                databaseUrl: storage.url, brokerId, proofLifetimeMs, key: { keyId, publicKey, privateKey },
                submissionTokens: [{ homeId, token: submitToken }, { homeId: foreignHomeId, token: foreignSubmitToken }],
                resolveProviderAddresses: async () => ['1.1.1.1'],
                async fetchProvider(target, init) {
                    const url = new URL(String(target));
                    if (options?.ownDelivery && url.href === (options.ownDelivery === 'claude'
                        ? CLAUDE_OAUTH_TOKEN_URL : OPENAI_CODEX_OAUTH_PROFILE.tokenUrl)) {
                        const body = await new Response(init?.body).text();
                        const refreshToken = options.ownDelivery === 'claude' ? JSON.parse(body).refresh_token
                            : new URLSearchParams(body).get('refresh_token');
                        expect(refreshToken === (renewals.length ? providerRefreshToken : originalRefreshToken)).toBe(true);
                        const accessToken = randomUUID();
                        renewals.push(accessToken);
                        return Response.json({ access_token: accessToken, refresh_token: providerRefreshToken, expires_in: 3600,
                            account: { uuid: providerAccountId }, organization: { uuid: organizationUuid } });
                    }
                    // Claude refuses a profile read with the expired access token that this renewal replaces.
                    if (options?.ownDelivery === 'claude' && url.href === 'https://api.anthropic.com/api/oauth/profile') {
                        return Response.json({ type: 'error' }, { status: 401 });
                    }
                    expect(url.origin).toBe('https://api.cursor.com');
                    providerPaths.push(url.pathname);
                    expect(new Headers(init?.headers).get('authorization')).toBe(`Basic ${Buffer.from('cursor-private-boundary-key:').toString('base64')}`);
                    if (url.pathname === '/v1/models') return Response.json({ items: (options?.sessionChoice && posts.length > 0
                        ? [['broker-model', 'Broker Model'], ['second-model', 'Second Model']]
                        : [['broker-model', 'Broker Model']]).map(([id, displayName]) => ({ id, displayName,
                        ...(options?.sessionChoice || options?.firstDelivery === 'offered_options' ? {
                            parameters: [{ id: PROVIDER_REASONING_EFFORT_OPTION_ID, values: ['low', 'high'].map(value => ({ value })) }],
                            variants: ['low', 'high'].map(value => ({
                                params: [{ id: PROVIDER_REASONING_EFFORT_OPTION_ID, value }],
                            })),
                        } : {}),
                    })) });
                    if (url.pathname === '/v1/environments/broker-fixture') {
                        if (refusalsRemaining > 0) {
                            refusalsRemaining -= 1;
                            return new Response(null, { status: 503 });
                        }
                        if (options?.firstDelivery === 'before_start') {
                            reachedRetryProvider.resolve();
                            await releaseRetryProvider.promise;
                        }
                        return Response.json({ id: 'broker-fixture', name: 'Broker fixture' });
                    }
                    if (url.pathname === '/v1/agents' && init?.method === 'POST') {
                        const payload: { prompt: { text: string } } = await new Response(init.body).json();
                        if (payload.prompt.text === slowStartPrompt) {
                            slowStartReached = true;
                            await releaseFirstReceipt.promise;
                            return Response.json({ agent: { id: providerSessionId }, run: { id: 'run-51', agentId: providerSessionId, status: 'CREATING' } });
                        }
                        if (payload.prompt.text === withdrawnStartPrompt) {
                            return Response.json({ agent: { id: providerSessionId }, run: { id: 'run-52', agentId: providerSessionId, status: 'CREATING' } });
                        }
                        if (payload.prompt.text === followUpStartPrompt) {
                            return Response.json({ agent: { id: providerSessionId }, run: { id: 'run-53', agentId: providerSessionId, status: 'CREATING' } });
                        }
                        posts.push(payload);
                        if (options?.firstDelivery === 'lost_receipt' && posts.length === 1) throw new TypeError('Response lost after vendor Start');
                        return Response.json({ agent: { id: providerSessionId }, run: { id: 'run-1', agentId: providerSessionId, status: 'CREATING' } });
                    }
                    if (url.pathname.endsWith('/runs') && init?.method === 'POST') {
                        const payload: { prompt: { text: string } } = await new Response(init.body).json();
                        if (payload.prompt.text === followUpPrompt) {
                            followUpReceived.resolve();
                            await releaseFollowUpReceipt.promise;
                            return Response.json({ run: { id: 'run-54', agentId: providerSessionId, status: 'CREATING' } });
                        }
                        posts.push(payload);
                        if (payload.prompt.text === uncertainChoiceText) return Response.json({});
                        return Response.json({ run: { id: `run-${posts.length}`, agentId: providerSessionId, status: 'CREATING' } });
                    }
                    if (url.pathname.endsWith('/usage')) return Response.json({ runs: [] });
                    const runId = url.pathname.match(/\/runs\/(run-\d+)/)?.[1];
                    const answer = 'reply from Broker for ' + runId;
                    if (url.pathname.endsWith('/cancel')) {
                        if (heldCancel) return await heldCancel;
                        return Response.json({ id: runId });
                    }
                    if (url.pathname.endsWith('/stream')) {
                        const frame = (type: string, value: unknown) => 'event: ' + type + '\ndata: ' + JSON.stringify(value) + '\n\n';
                        if (transcriptReplay && runId === 'run-1') {
                            const headers = { 'content-type': 'text/event-stream' };
                            const prefix = frame('assistant', { text: openingText })
                                + frame('tool_call', { callId: 'inspect', name: 'read_file', status: 'completed',
                                    args: { path: 'README.md' }, result: { success: { content: '# Project' } } })
                                + frame('assistant', { text: unfinishedText });
                            if (++transcriptStreams > 1) {
                                return new Response((transcriptReplay === 'full replay' ? prefix : '')
                                    + frame('assistant', { text: suffixText })
                                    + frame('result', { runId, status: 'FINISHED', text: openingText + unfinishedText + suffixText }), { headers });
                            }
                            return new Response(new ReadableStream<Uint8Array>({
                                start(controller) {
                                    const signal = init?.signal;
                                    controller.enqueue(new TextEncoder().encode(prefix));
                                    signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
                                },
                            }), { headers });
                        }
                        const release = outageOnly || options?.pictures || options?.sessionChoice ? heldRecoveryReplies.get(runId ?? '')
                            : runId === 'run-3' ? releaseThirdReply.promise : undefined;
                        if (release || (!outageOnly && !options?.sessionChoice && (runId === 'run-4' || runId === 'run-51' || runId === 'run-52' || runId === 'run-54'))) return new Response(new ReadableStream({
                            start(controller) {
                                const signal = init?.signal;
                                if (signal?.aborted) controller.error(signal.reason);
                                else {
                                    const encoder = new TextEncoder();
                                    controller.enqueue(encoder.encode(frame('status', { runId, status: 'RUNNING' })));
                                    const abort = () => controller.error(signal?.reason);
                                    signal?.addEventListener('abort', abort, { once: true });
                                    if (release) void release.then(() => {
                                        if (signal?.aborted) return;
                                        signal?.removeEventListener('abort', abort);
                                        controller.enqueue(encoder.encode(frame('assistant', { text: answer })
                                            + frame('result', { runId, status: 'FINISHED', text: answer })));
                                        controller.close();
                                    });
                                }
                            },
                        }), { headers: { 'content-type': 'text/event-stream' } });
                        return new Response(frame('status', { runId, status: 'RUNNING' }) + frame('assistant', { text: answer })
                            + frame('result', { runId, status: 'FINISHED', text: answer }), { headers: { 'content-type': 'text/event-stream' } });
                    }
                    if ((transcriptReplay && runId === 'run-1')
                        || (outageOnly && heldRecoveryReplies.has(runId ?? '') && finishedWithoutStream !== runId)) {
                        return Response.json({ id: runId, agentId: providerSessionId, status: 'RUNNING' });
                    }
                    if (url.pathname.endsWith('/runs/' + runId)) return Response.json({ id: runId, agentId: providerSessionId, status: 'FINISHED', result: answer });
                    throw new Error(`Unexpected provider path ${url.pathname}`);
                },
            };
            const reopenBeforeReceipt = options?.firstDelivery === 'lost_turn_start_before_receipt_then_open';
            const restartBeforeReceipt = options?.firstDelivery === 'lost_turn_start_before_receipt_then_restart';
            const delayStartReceipt = reopenBeforeReceipt || restartBeforeReceipt;
            const releaseStartReceipt = Promise.withResolvers<void>();
            const originalRecovery = Promise.withResolvers<{ ok: boolean; result: unknown }>();
            const signedRecoveryRead = new AsyncLocalStorage<{ issued: boolean }>();
            let startReceiptWriteHeld = false;
            let heldStartOperation: string | undefined;
            const originalQuery = Pool.prototype.query;
            const databaseTiming = delayStartReceipt ? vi.spyOn(Pool.prototype, 'query').mockImplementation(function (this: Pool, ...args: unknown[]) {
                const [sql, parameters] = args;
                if (typeof sql === 'string' && Array.isArray(parameters) && parameters[0] === heldStartOperation) {
                    if (sql === 'UPDATE broker_operation SET result = $2 WHERE operation_id = $1 AND result IS NULL') {
                        startReceiptWriteHeld = true;
                        return releaseStartReceipt.promise.then(() => Reflect.apply(originalQuery, this, args));
                    }
                    const recovery = signedRecoveryRead.getStore();
                    if (recovery && sql.includes('FROM broker_operation o WHERE o.operation_id = $1')) {
                        recovery.issued = true;
                        return Promise.resolve(Reflect.apply(originalQuery, this, args)).finally(releaseStartReceipt.resolve);
                    }
                }
                return Reflect.apply(originalQuery, this, args);
            } as Pool['query']) : undefined;
            async function createBroker() {
                const broker = await createPrivateDeploymentBroker(brokerSettings);
                broker.app.addHook('preHandler', (request, _reply, done) => {
                    const body = request.body as { kind?: string; startOperationId?: string; startRetry?: unknown } | undefined;
                    if (delayStartReceipt && request.url === BROKER_SESSIONS_PATH && body?.kind === 'read'
                        && body.startOperationId === heldStartOperation && body.startRetry) {
                        const recovery = { issued: false };
                        signedRecoveryRead.run(recovery, () => brokerClock.run(brokerOffsetMs, done));
                        // A read that joins the running Start cannot issue SQL until this write is released.
                        setImmediate(() => { if (!recovery.issued) releaseStartReceipt.resolve(); });
                    } else if (request.url === BROKER_SESSIONS_PATH) brokerClock.run(brokerOffsetMs, done);
                    else done();
                });
                return broker;
            }
            let broker = await createBroker();
            async function closeBroker() {
                const closed = broker.close();
                // A spare connection of the Home's HTTP client would otherwise hold this for its keep-alive time.
                broker.app.server.closeAllConnections();
                await closed;
            }
            const realNow = Date.now;
            let expiredPressOffset = 0;
            const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + expiredPressOffset + (brokerClock.getStore() ?? 0));
            const signerLogs: string[] = [];
            const app = createAuthenticatedTestApp({ authentication: 'real',
                ...(options?.signerCurrentness ? { loggerInstance: pino({ level: 'warn' }, { write: line => { signerLogs.push(line); } }) } : {}),
            });
            const publisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
            const priorFetch = globalThis.fetch;
            let address = await broker.app.listen({ host: '127.0.0.1', port: 0 });
            let brokerConnectionRefused = false;
            const disconnectStartedReply = new AbortController();
            let failedAttaches = 0;
            const traffic: Array<{ path: string; kind?: string; status: number; failure?: string }> = [];
            let dropFirstStart = options?.firstDelivery === 'expired_before_broker';
            const concurrentPresses = new Set<string>();
            const brokerStopRequests: string[] = [];
            const brokerStopReplies: unknown[] = [];
            let startTurnId: string | undefined;
            let checkAppSelectionSignature = false;
            let checkBrokerSelectionDigest = false;
            let corruptNextPicture = options?.firstDelivery === 'picture_refusal';
            let corruptedPictureResponse: unknown;
            const lostOriginalAcceptance = options?.firstDelivery === 'lost_original_acceptance';
            const lostOriginalTurnStart = options?.firstDelivery === 'lost_original_turn_start' || delayStartReceipt;
            let cutOriginalStream = lostOriginalAcceptance || lostOriginalTurnStart || options?.firstDelivery === 'lost_original_observations';
            const originalAcceptance = Promise.withResolvers<string>();
            let interceptSignerChange: ((forward: () => Promise<Response>) => Promise<Response>) | undefined;
            const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(origin);
                if (interceptSignerChange && url.pathname === BROKER_ENTRIES_PATH_V1 && typeof init?.body === 'string'
                    && 'signerChange' in JSON.parse(init.body)) {
                    return interceptSignerChange(() => priorFetch(new URL(url.pathname, address), init));
                }
                if (brokerConnectionRefused && url.pathname === BROKER_JOBS_PATH_V1) {
                    throw new TypeError('Broker connection refused', {
                        cause: Object.assign(new Error('TCP connection refused'), { code: 'ECONNREFUSED', syscall: 'connect' }),
                    });
                }
                const request = url.pathname === BROKER_SESSIONS_PATH && typeof init?.body === 'string'
                    ? JSON.parse(init.body) : undefined;
                const signal = request?.kind === 'start' && !disconnectStartedReply.signal.aborted
                    ? AbortSignal.any([disconnectStartedReply.signal, ...(init?.signal ? [init.signal] : [])])
                    : init?.signal;
                if (dropFirstStart && url.pathname === BROKER_SESSIONS_PATH
                    && new Headers(init?.headers).get('content-type') === 'application/octet-stream') {
                    dropFirstStart = false;
                    throw new TypeError('First Start lost before reaching the Broker');
                }
                if (options?.firstDelivery === 'concurrent' && request?.kind === 'admit-start-retry') {
                    concurrentPresses.add(request.job.press.request.operationId);
                    await vi.waitFor(() => expect(concurrentPresses.size).toBe(2), { timeout: 6000 });
                }
                if (checkRetryReadScope && request?.kind === 'read' && request.startRetry && !dropAdmissionReply) {
                    checkRetryReadScope = false;
                    const refused = await priorFetch(new URL(url.pathname, address), {
                        ...init, body: JSON.stringify({ ...request, sessionId: randomUUID() }), signal,
                    });
                    expect(refused.status).toBe(403);
                    expect(await refused.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                }
                if (request?.kind === 'start') startTurnId = request.turnId;
                if (request?.kind === 'stop') brokerStopRequests.push(request.sessionId);
                if (checkBrokerSelectionDigest && request?.kind === 'send' && request.sessionSelection) {
                    checkBrokerSelectionDigest = false;
                    const { sessionSelection: _selection, ...withoutSelection } = request;
                    const count = posts.length;
                    const refused = await priorFetch(new URL(url.pathname + url.search, address), {
                        ...init, body: JSON.stringify(withoutSelection), signal,
                    });
                    expect(await refused.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    expect(posts).toHaveLength(count);
                }
                let body = init?.body;
                const willCorruptPicture = corruptNextPicture && url.pathname === BROKER_SESSIONS_PATH
                    && new Headers(init?.headers).get('content-type') === 'application/octet-stream';
                if (willCorruptPicture) {
                    corruptNextPicture = false;
                    const altered = Buffer.from(await new Response(body).arrayBuffer());
                    const last = altered.length - 1;
                    expect(last).toBeGreaterThanOrEqual(4 + altered.readUInt32BE());
                    altered[last] = altered[last]! ^ 1;
                    body = altered;
                }
                const response = await priorFetch(new URL(url.pathname + url.search, address), { ...init, body, signal }).catch(error => {
                    if (request?.kind === 'attach') failedAttaches += 1;
                    throw error;
                });
                if (cutOriginalStream && url.pathname === BROKER_SESSIONS_PATH
                    && new Headers(init?.headers).get('content-type') === 'application/octet-stream') {
                    cutOriginalStream = false;
                    expect(response.ok).toBe(true);
                    let acceptedInput: string | undefined;
                    let prefix = '';
                    let droppedTurnStart = false;
                    for await (const frame of readBrokerNdjson(response.body!)) {
                        const event = privateBrokerSessionEventSchema.safeParse(frame);
                        if (lostOriginalTurnStart && !acceptedInput && event.success) prefix += JSON.stringify(frame) + '\n';
                        if (event.success && event.data.event.kind === 'input-accepted') acceptedInput = event.data.event.inputIds[0];
                        if (acceptedInput && delayStartReceipt) {
                            originalAcceptance.resolve(acceptedInput);
                            return new Response(prefix, { headers: response.headers });
                        }
                        if (acceptedInput && event.success && event.data.event.kind === 'turn-start') droppedTurnStart = true;
                        if (privateBrokerSessionAcceptedSchema.safeParse(frame).success) {
                            if (!acceptedInput) throw new Error('Expected the Broker to accept the original input before its durable receipt');
                            originalAcceptance.resolve(acceptedInput);
                            if (lostOriginalAcceptance) throw new TypeError('Start response lost');
                            if (lostOriginalTurnStart) {
                                expect(droppedTurnStart).toBe(true);
                                return new Response(prefix, { headers: response.headers });
                            }
                            return new Response(JSON.stringify(frame) + '\n', { headers: response.headers });
                        }
                    }
                    throw new Error('Expected the Broker to settle the original Start');
                }
                if (delayStartReceipt && request?.kind === 'read' && request.startRetry) {
                    originalRecovery.resolve(await response.clone().json());
                }
                if (willCorruptPicture && !options?.firstDelivery) corruptedPictureResponse = await response.clone().json();
                if (request?.kind === 'stop') brokerStopReplies.push(await response.clone().json());
                traffic.push({ kind: request?.kind, path: url.pathname, status: response.status, ...(response.ok ? {} : { failure: await response.clone().text() }) });
                if (request?.kind === 'admit-start-retry' && response.ok) {
                    signedRetries.push({ operationId: request.job.press.request.operationId, input: request.job.input });
                    await changeAdmittedCredential?.();
                    if (dropAdmissionReply) {
                        dropAdmissionReply = false;
                        throw new TypeError('The admitted Retry reply was lost');
                    }
                }
                if (response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
                    const stream = response.clone().body!;
                    void (async () => {
                        let buffered = '';
                        const decoder = new TextDecoder();
                        for await (const chunk of stream) {
                            const pieces = (buffered + decoder.decode(chunk, { stream: true })).split('\n');
                            buffered = pieces.pop() ?? '';
                            for (const piece of pieces) {
                                const item = JSON.parse(piece);
                                observations.push({ kind: item.event?.kind, code: item.event?.diagnostic?.code ?? item.errorCode });
                            }
                        }
                    })().catch(() => undefined);
                }
                return response;
            });
            let device: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
            try {
                registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Cloud must execute from its Home'); } });
                registerHomeBrokerRoutes(app);
                if (options?.signerCurrentness) registerAccountEncryptionRoutes(app);
                if (options?.renewableAllow) {
                    machinesRoutes(app);
                    registerSessionListingRoutes(app);
                }
                if (options?.pictures) registerHomeSessionInputPictureRoutes(app);
                registerTeamCredentialResourceRoutes(app);
                if (options?.firstDelivery) {
                    sessionPendingRoutes(app);
                    registerSessionListingRoutes(app);
                    registerSessionReadBatchRoute(app);
                }
                registerQualifiedConnectedAccountCredentialRoutesV4(app);
                registerSavedSecretResourceRoutes(app);
                if (options?.apiKeyModels) registerAccountProfileRoute(app);
                const sendPath = `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}`;
                const receivedSends: unknown[] = [];
                const pendingEdits: unknown[] = [];
                let appModelListUnavailable = false;
                let failedAppModelReads = 0;
                let sendHome = app;
                app.addHook('preHandler', async request => {
                    if (request.url === sendPath) receivedSends.push(request.body);
                });
                const config = await import('../../../../../ui/sources/sync/runtime/appConfig');
                let dropTaskStartResponse = false;
                let refuseTaskPictureUpload = false;
                let startRequests = 0;
                let uploadRequests = 0;
                const startPath = `/v1/actions/${SESSION_SPAWN_NEW_ACTION_ID_V1}`;
                const installedBroker = (options?.firstDelivery || options?.taskStart || options?.renewableAllow) ? vi.spyOn(config, 'loadAppConfig').mockReturnValue({
                    ...config.loadAppConfig(),
                    happierCloudBrokerPin: { v: 1, homeId, homeOrigin, brokerId, proofLifetimeMs,
                        callbackUrl: origin + '/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
                        wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') } },
                }) : undefined;
                app.addHook('onClose', async () => { installedBroker?.mockRestore(); });
                let retryHome = app;
                async function restoreDevice(deviceCredentials: typeof credentials) {
                    const serverId = await homes.addHome({ name: 'Cloud Home', serverUrl: homeOrigin, serverIdentityId: homeId,
                        accountId, credentials: deviceCredentials, accountEncryptionMode: mode });
                    if (mode === 'e2ee') homes.answer(serverId, '/v1/account/encryption/currentness', {
                        body: createAccountEncryptionCurrentnessFixtureForCredentials(deviceCredentials),
                    });
                    return restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId,
                        credentials: deviceCredentials, configureSocket: configureConnectedServerSocketBoundary,
                        async request(input, init) {
                            const url = new URL(String(input));
                            const modelListRoute = options?.sessionChoice && url.pathname === `/v1/actions/${AGENT_MODELS_LIST_ACTION_ID_V1}`;
                            if (modelListRoute && appModelListUnavailable) {
                                failedAppModelReads += 1;
                                return Response.json({ error: 'invalid_request', code: 'target_unavailable' }, { status: 409 });
                            }
                            const sessionRoute = (options?.sessionChoice || options?.renewableAllow) && /^\/v[1-5]\/sessions(?:\/|$)/.test(url.pathname);
                            const pictureRoute = options?.taskStart && options.pictures && url.pathname.startsWith('/v1/session-input-pictures');
                            if (pictureRoute && init?.method === 'POST') {
                                uploadRequests++;
                                if (refuseTaskPictureUpload) {
                                    refuseTaskPictureUpload = false;
                                    return Response.json({ error: 'session_input_picture_invalid' }, { status: 400 });
                                }
                            }
                            if (url.pathname !== '/v4/connect/qualified/credential' && url.pathname !== sendPath && !sessionRoute && !modelListRoute
                                && url.pathname !== HOME_BROKER_PERMISSIONS_PATH_V1
                                && url.pathname !== HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1
                                && !url.pathname.startsWith('/v1/teams/')
                                && !url.pathname.startsWith('/v1/account/saved-secrets/resources')
                                && !(options?.apiKeyModels && url.pathname === '/v1/account/profile')
                                && !(options?.taskStart && url.pathname === startPath) && !pictureRoute
                                && !(options?.firstDelivery && (url.pathname.startsWith('/v1/actions/') || url.pathname.startsWith('/v2/sessions/')))
                                && !(options?.renewableAllow && (url.pathname.startsWith('/v1/actions/')
                                    || url.pathname.startsWith('/v1/machines') || url.pathname === HOME_BROKER_ENTRIES_PATH_V1))) return homes.request(input, init);
                            if (url.pathname === sendPath && checkAppSelectionSignature) {
                                checkAppSelectionSignature = false;
                                const altered = JSON.parse(String(init?.body));
                                expect(altered.input.sessionSelection.mode.value).toBe('agent');
                                altered.input.sessionSelection.mode.value = 'plan';
                                const count = posts.length;
                                const refused = await sendHome.inject({
                                    method: 'POST', url: sendPath, headers: Object.fromEntries(new Headers(init?.headers)), payload: altered,
                                });
                                expect(refused.json(), refused.body).toMatchObject({
                                    execution: { ok: false, errorCode: 'broker_operation_unavailable' },
                                });
                                expect(posts).toHaveLength(count);
                            }
                            if (sessionRoute && init?.method === 'PATCH' && /\/pending\/[^/]+$/.test(url.pathname)) {
                                pendingEdits.push(JSON.parse(String(init.body)));
                            }
                            const response = await (options?.firstDelivery ? retryHome : (url.pathname === sendPath || sessionRoute ? sendHome : app)).inject({
                                method: (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'PATCH',
                                url: url.pathname + url.search,
                                headers: Object.fromEntries(new Headers(init?.headers)),
                                ...(init?.body ? { payload: init.body instanceof ArrayBuffer ? Buffer.from(init.body) : String(init.body) } : {}),
                            });
                            if (options?.taskStart && url.pathname === startPath) {
                                startRequests++;
                                if (dropTaskStartResponse) {
                                    dropTaskStartResponse = false;
                                    throw new TypeError('Start reply lost');
                                }
                            }
                            return new Response(response.statusCode === 304 ? null : response.body, {
                                status: response.statusCode,
                                headers: options?.firstDelivery
                                    ? Object.fromEntries(Object.entries(response.headers)
                                        .filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
                                    : { 'Content-Type': 'application/json' },
                            });
                        },
                    });
                }
                const [{ captureLazyActionAccountContext }, { createUiConnectedAccountCredentialPersistence },
                    { prepareSavedSecretResourceCreateInContext, updateSavedSecretResourceInContext },
                    { readHomeCloudDisclosureRefusal, executeAccountHomeCloudAction }] = await Promise.all([
                    import('../../../../../ui/sources/sync/ops/actions/actionAccountContext'),
                    import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountCredentialPersistence'),
                    import('../../../../../ui/sources/sync/ops/settings/savedSecretResourceOperations'),
                    import('../../../../../ui/sources/sync/api/externalActionAccountTransport'),
                ]);
                type DeviceAccount = Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
                const consent = { service: 'always_on', purpose: 'cloud_session' } as const;
                async function allowCloud(account: DeviceAccount) {
                    const prepared = await prepareSavedSecretResourceCreateInContext(account, mode, {
                        resourceId: randomUUID(), displayName: 'Cursor Cloud', kind: 'token',
                        source: { kind: 'qualified-connected-account', ref }, accountGrants: [], teamGrants: [], groupGrants: [],
                        hostedWorkerConsents: [consent], createdForCloudSession: true,
                    });
                    try {
                        const allowed = await account.request(homeDomainActionPathForMethod(SHARED_SAVED_SECRET_CREATE_ACTION_ID_V1, 'POST'), {
                            method: 'POST', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ ...prepared.input, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } }),
                        });
                        expect(allowed.status, await allowed.clone().text()).toBe(200);
                        return SharedSavedSecretMutationOutputV1Schema.parse(await allowed.json());
                    } finally {
                        prepared.dispose();
                    }
                }
                const headers = { authorization: `Bearer ${token}` };
                if (options?.sessionChoice) {
                    // Start with the enrolled result. Cloud Send uses its real App custody and signer.
                    const { sealedSecret } = selected.enrollment;
                    const entry = { ...selected.signedEntry.entry, completion: {
                        stateDigest: encodeBase64(randomBytes(32), 'base64url'), callbackUrl: origin + '/oauth/callback',
                    } };
                    const signature = await signInstalledPrivateBrokerProof(authority, entry.ownerSigningPublicKey, createBrokerEntrySigningInputV1(entry));
                    if (!signature) throw new Error('Expected the App to sign the enrolled entry');
                    const signedEntry = { entry, signature };
                    const entryDigest = computeBrokerEntryDigestV1(entry);
                    const store = await connectPrivateBrokerStore(storage.url);
                    try {
                        expect(await store.enrollEntry(readBrokerEntryHeaderV1(entry), sealedSecret, entryDigest)).toBe(true);
                    } finally {
                        await store.close();
                    }
                    selected = { signedEntry, entryDigest, enrollment: { ...signedEntry, sealedSecret } };
                } else if (!options?.firstDelivery && !options?.taskStart && !options?.renewableAllow) {
                    const enrolled = await app.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1, headers, payload: selected.enrollment });
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                }
                const { entry } = selected.enrollment;
                device = await restoreDevice(credentials);
                if (options?.renewableAllow) await settleInitialHomeReadsForTest();
                const firstApp = await captureLazyActionAccountContext(device.serverId);
                const persistence = createUiConnectedAccountCredentialPersistence(firstApp);
                if (options?.renewableAllow) {
                    const [{ act, renderHook }, { useHomeCloudConsent }, { CLAUDE_CONNECTED_ACCOUNT_SERVICE, OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE }] = await Promise.all([
                        import('../../../../../ui/sources/dev/testkit/hooks/renderHook'),
                        import('../../../../../ui/sources/components/settings/connectedServices/account/useHomeCloudConsent'),
                        import('@happier-dev/plugin-sdk/connected-accounts'),
                    ]);
                    const account = {
                        service: options.cursorAllow ? { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }
                            : options.ownDelivery === 'claude' ? CLAUDE_CONNECTED_ACCOUNT_SERVICE : OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
                        accountId: randomUUID(),
                    };
                    const oldCredential = await persistence.mutateCredential({
                        ref: account, authenticationModeId: options.cursorAllow ? 'subscription' : 'oauth', expectedCredentialRevision: null,
                        content: await persistence.content.seal('credential', 'e2ee', {
                            v: 1, values: { accessToken: randomUUID(), refreshToken: originalRefreshToken,
                                idToken: randomUUID(), providerAccountId, organizationUuid,
                                expiresAtMs: String(Date.now() + (options.ownDelivery ? -1_000 : 60_000)) },
                        }),
                        metadata: { kind: 'oauth' }, savedSecretResourceIds: [], directExportContract: null,
                    });
                    if (options.renewableAllow === 'leased') {
                        const { acquireQualifiedConnectedServiceRefreshLease } = await import('@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository');
                        expect(await acquireQualifiedConnectedServiceRefreshLease({ accountId, ref: account,
                            expectedCredentialRevision: oldCredential.credentialRevision, ownerId: randomUUID(), ttlMs: 120_000,
                        })).toMatchObject({ status: 'resolved', acquired: true });
                    }
                    const scope = firstApp.accountLifetime.scope;
                    try {
                        if (options.cursorAllow === 'trigger') {
                            const before = await persistence.readCredential(account);
                            expect(before?.credentialRevision).toBe(oldCredential.credentialRevision);
                            const { useHeldWorkflowSignIns } = await import('../../../../../ui/sources/components/workflows/triggers/useHeldWorkflowSignIns');
                            const steps = JSON.stringify([{ name: 'Cursor step', connectedServices: {
                                v: 2, bindingsByServiceId: { 'happier.agent.cursor/cursor-account': {
                                    source: 'connected', selection: 'profile', profileId: account.accountId,
                                } },
                            } }]);
                            const trigger = await renderHook(() => useHeldWorkflowSignIns(scope, steps, null));
                            try {
                                await vi.waitFor(() => expect(trigger.getCurrent().ask).toBeTruthy());
                                await act(async () => { trigger.getCurrent().ask?.allow(); });
                                await vi.waitFor(() => expect(trigger.getCurrent().ask?.pending ?? false).toBe(false));
                            } finally {
                                await trigger.unmount();
                            }
                            expect(await persistence.readCredential(account)).toEqual(before);
                            expect(await persistence.readBrokerCredentialSnapshot(account)).toBeNull();
                            return;
                        }
                        const hook = await renderHook(() => useHomeCloudConsent(scope, account, 'start', oldCredential.credentialRevision));
                        try {
                            await vi.waitFor(() => expect(hook.getCurrent().canGrant).toBe(true));
                            let allowed: boolean | undefined;
                            await act(async () => { allowed = await hook.getCurrent().change('grant'); });
                            if (options.cursorAllow || options.renewableAllow === 'leased') {
                                expect(allowed).not.toBe(true);
                                expect(await persistence.readCredential(account)).toMatchObject({ credentialRevision: oldCredential.credentialRevision });
                                expect(await persistence.readBrokerCredentialSnapshot(account)).toBeNull();
                            } else {
                                expect(allowed, 'Allow must transfer the Happier-managed sign-in').toBe(true);
                                const row = await persistence.readBrokerCredentialSnapshot(account);
                                expect(row?.credentialRevision).toBeDefined();
                                expect(row?.credentialRevision).not.toBe(oldCredential.credentialRevision);
                                await vi.waitFor(() => expect(hook.getCurrent().snapshot?.ready).toBe(true));
                                if (ownInstallation && row) {
                                    const pointer = await persistence.openBrokerCredential(row);
                                    expect(pointer?.machinePermissions).toEqual([{ installationId: ownInstallation.installationId, installationKeyFingerprint: expect.any(String), receiptPublicKey: expect.any(String),
                                        permission: { permissionId: expect.any(String), permissionDigest: expect.any(String) } }]);
                                    const [{ createOwnMachineBrokerCredentialOpener }, { runWithServerHttpBaseUrl },
                                        { readQualifiedConnectedAccountCredentialV4 }, { createAdmittedPluginRuntimeFixture },
                                        { createQualifiedConnectedAccountEstablishedRuntimeOwner }] = await Promise.all([
                                        import('../../../../../cli/src/daemon/connectedServices/brokerMachineCredential'),
                                        import('../../../../../cli/src/api/client/serverHttpBaseUrl'),
                                        import('../../../../../cli/src/api/client/qualifiedConnectedAccountApi'),
                                        import('../../../../../cli/src/plugins/testkit/admittedRuntime'),
                                        import('../../../../../cli/src/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner'),
                                    ]);
                                    const terminalToken = await createMachineTerminalTokenForTests({ accountId, machineId: ownInstallation.machineId });
                                    const terminalCredentials = { token: terminalToken, encryption: { type: 'legacy' as const, secret } };
                                    const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
                                    const identity = {
                                        version: 1 as const, installationId: ownInstallation.installationId, createdAt: Date.now(),
                                        publicKey: encodeBase64(ownInstallation.ed25519.secretKey.slice(32), 'base64url'),
                                        privateKey: encodeBase64(ownInstallation.ed25519.secretKey, 'base64url'),
                                    };
                                    const openerOptions = { credentials: terminalCredentials, readServerHttpBaseUrl: () => serverUrl,
                                        readInstallationSeed: async () => ownInstallation.xwingSeed.slice() };
                                    const open = createOwnMachineBrokerCredentialOpener({ ...openerOptions,
                                        readInstallation: async () => ({ machineId: ownInstallation.machineId, identity }),
                                    });
                                    const delivery = { requesterAccountId: accountId, sessionId: randomUUID() };
                                    await runWithServerHttpBaseUrl(serverUrl, async () => {
                                        const readSnapshot = () => readQualifiedConnectedAccountCredentialV4({ token: terminalToken, ref: account,
                                            requestPurpose: 'connected-accounts:purpose-binding' });
                                        const beforeRestore = await readSnapshot();
                                        if (!beforeRestore) throw new Error('Expected the daemon to read the transferred credential');
                                        expect(beforeRestore.credentialRevision).toBe(row.credentialRevision);
                                        const oldPermission = pointer.machinePermissions?.[0]?.permission.permissionId;
                                        if (!oldPermission) throw new Error('Expected an enrolled permission before restore');
                                        // The Broker was restored without this permission; the sealed Account row survived.
                                        await storage.database.query('DELETE FROM broker_credential_binding WHERE resource_id = $1',
                                            [`permission:${oldPermission}`]);
                                        await expect(open({ snapshot: beforeRestore, delivery, accountMode: 'e2ee' }))
                                            .rejects.toMatchObject({ code: 'broker_machine_credential_permission_denied' });
                                        const { createUiConnectedAccountBroker } = await import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountBroker');
                                        const appBroker = createUiConnectedAccountBroker(firstApp);
                                        if (!appBroker) throw new Error('Expected the App to reach the Broker');
                                        await appBroker.computerPermissions.allowExisting(account);
                                        const repairedRow = await persistence.readBrokerCredentialSnapshot(account);
                                        if (!repairedRow) throw new Error('Expected the App to save the renewed permission');
                                        const repaired = await persistence.openBrokerCredential(repairedRow);
                                        expect(repaired?.machinePermissions).toEqual([
                                            expect.objectContaining({ installationId: ownInstallation.installationId }),
                                            pointer?.machinePermissions?.[0],
                                        ]);
                                        expect(repaired?.machinePermissions?.[0]?.permission.permissionId).not.toBe(oldPermission);
                                        const snapshot = await readSnapshot();
                                        if (!snapshot) throw new Error('Expected the daemon to read the repaired credential');
                                        expect(snapshot.credentialRevision).not.toBe(beforeRestore.credentialRevision);
                                        const opened = { snapshot, delivery, accountMode: 'e2ee' as const };
                                        const swappedOpener = createOwnMachineBrokerCredentialOpener({ ...openerOptions,
                                            readInstallation: async () => ({ machineId: ownInstallation.swappedMachineId,
                                                identity: { ...identity, installationId: ownInstallation.swappedInstallationId } }),
                                        });
                                        await expect(swappedOpener(opened)).rejects.toMatchObject({ code: 'broker_machine_credential_permission_denied' });
                                        await expect(open({ ...opened, delivery: { ...delivery, requesterAccountId: randomUUID() } }))
                                            .rejects.toMatchObject({ code: 'broker_machine_credential_permission_denied' });
                                        expect(renewals).toHaveLength(0);
                                        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [account.service.pluginId] } });
                                        try {
                                            const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
                                                reloadController: runtime.controller, credentials: terminalCredentials,
                                                getAccountEncryptionMode: async () => 'e2ee',
                                                openBrokerCredential: open,
                                                configuration: { read: async () => null, secrets: {
                                                    admit: async () => undefined, has: async () => false,
                                                    read: async () => { throw new Error('Access-only credential has no Home secret refs'); },
                                                } },
                                            });
                                            const claude = options.ownDelivery === 'claude';
                                            const fileId = claude ? '.credentials.json' : 'auth.json';
                                            async function readNativeAccess(targetAccount = account, local = false): Promise<string> {
                                                const receipt = await owner.invokeWithReceipt({ account: targetAccount,
                                                    operation: { kind: 'materialize', request: { kind: 'files', fileIds: [fileId] } },
                                                    ...(local ? {} : { delivery }),
                                                });
                                                if (receipt.result.kind !== 'files') throw new Error('Expected a native credential file');
                                                const native = JSON.parse(new TextDecoder().decode(receipt.result.files[fileId]));
                                                if (claude) {
                                                    if (!local) expect(native.claudeAiOauth).not.toHaveProperty('refreshToken');
                                                    return native.claudeAiOauth.accessToken;
                                                }
                                                if (!local) expect(native.tokens.refresh_token).toBe('');
                                                return native.tokens.access_token;
                                            }
                                            const starting = await Promise.all([readNativeAccess(), readNativeAccess()]);
                                            expect(renewals).toHaveLength(1);
                                            expect(starting.every(token => token === renewals[0])).toBe(true);
                                            const fingerprint = computeConnectedAccountAccessTokenFingerprint(renewals[0]);
                                            if (!fingerprint) throw new Error('Expected an access-token fingerprint');
                                            const nextRequest = { ...opened, delivery: { ...delivery, refresh: { attemptId: randomUUID(), refusedAccessTokenFingerprint: fingerprint } } };
                                            const refreshed = await open(nextRequest);
                                            const replay = await open(nextRequest);
                                            expect(replay.values.accessToken === refreshed.values.accessToken).toBe(true);
                                            expect(renewals).toHaveLength(2);
                                            expect((await readNativeAccess()) === renewals[1]).toBe(true);
                                            brokerConnectionRefused = true;
                                            try {
                                                await expect(open(opened)).rejects.toMatchObject({ code: 'server_unreachable' });
                                            } finally {
                                                brokerConnectionRefused = false;
                                            }
                                            expect(renewals).toHaveLength(2);

                                            const localAccount = { ...account, accountId: randomUUID() };
                                            const localAccess = randomUUID();
                                            await persistence.mutateCredential({
                                                ref: localAccount, authenticationModeId: 'oauth', expectedCredentialRevision: null,
                                                content: await persistence.content.seal('credential', 'e2ee', {
                                                    v: 1, values: { accessToken: localAccess, refreshToken: randomUUID(),
                                                        idToken: randomUUID(), providerAccountId, organizationUuid,
                                                        expiresAtMs: String(Date.now() + 60_000) },
                                                }),
                                                metadata: { kind: 'oauth' }, savedSecretResourceIds: [], directExportContract: null,
                                            });
                                            const localHome = createAuthenticatedTestApp({ authentication: 'real' });
                                            registerQualifiedConnectedAccountCredentialRoutesV4(localHome);
                                            try {
                                                const localHomeUrl = await localHome.listen({ host: '127.0.0.1', port: 0 });
                                                expect(await runWithServerHttpBaseUrl(localHomeUrl, () => readNativeAccess(localAccount, true)) === localAccess)
                                                    .toBe(true);
                                            } finally {
                                                await localHome.close();
                                            }
                                            expect(renewals).toHaveLength(2);
                                        } finally {
                                            await runtime.dispose();
                                        }
                                    });
                                }
                            }
                            expect(providerPaths).toHaveLength(0);
                        } finally {
                            await hook.unmount();
                        }
                    } finally {
                        firstApp.dispose();
                    }
                    return;
                }
                // This manually enrolled test key has no OAuth completion.
                const credentialContent = { v: 1, signedEntry: selected.signedEntry, entryDigest: selected.entryDigest,
                    ...(options?.sessionChoice || options?.firstDelivery || options?.taskStart ? { completion: { accountId: options?.sessionChoice ? ref.accountId : null, displayName: null } } : {}),
                };
                const written = await persistence.mutateCredential({
                    ref, authenticationModeId: entry.authenticationModeId, expectedCredentialRevision: null,
                    content: await persistence.content.seal('credential', undefined, credentialContent),
                    metadata: { kind: 'token', secretLocation: 'broker' }, savedSecretResourceIds: [], directExportContract: null,
                });
                async function shareCloudCredentialWithPeer(activeEntry: NonNullable<typeof selected>) {
                    const peerKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(randomBytes(32)));
                    const peer = await db.account.create({ data: {
                        encryptionMode: 'e2ee', ...createSignedAccountContentBinding(), pqSigningPublicKey: Buffer.from(peerKey),
                    } });
                    const sharedTeam = await db.team.create({ data: { name: 'Cloud Session Team' } });
                    await db.teamMembership.createMany({ data: [
                        { teamId: sharedTeam.id, accountId, role: 'owner' },
                        { teamId: sharedTeam.id, accountId: peer.id, role: 'member' },
                    ] });
                    const identity = await inReadSnapshot(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, { accountId, ref }));
                    if (!identity) throw new Error('Expected the Home credential source');
                    const resource = await db.teamCredentialResource.create({ data: {
                        teamId: sharedTeam.id, custodianAccountId: accountId,
                        displayName: storedPlainPrivateLabel('Cloud provider'), disclosureCeiling: 'brokered_only',
                        sourceBindingJson: JSON.stringify({
                            v: 1, kind: 'connected_account', target: { kind: 'account', account: ref },
                            credentialIncarnation: identity.incarnation,
                        }),
                        allMembersDeliveryMode: 'brokered', sessionUsePolicy: 'personal_allowed',
                    } });
                    const share = { teamId: sharedTeam.id, resourceId: resource.id };
                    const path = teamCredentialDirectMaterialPathV1(share);
                    const prepared = await app.inject({ method: 'GET', url: path + '?view=broker-permission-preparation', headers });
                    expect(prepared.statusCode, prepared.body).toBe(200);
                    const page = TeamCredentialBrokerPermissionPreparationV1Schema.parse(prepared.json());
                    const recipient = page.recipients.find(row => row.accountId === peer.id);
                    if (!recipient) throw new Error('Expected the Home to prepare the Team member');
                    const signed = await prepareInstalledBrokerPermission(authority, {
                        brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') }, entries: [activeEntry],
                        subject: { kind: 'person', ...share, accountId: peer.id, signingPublicKey: recipient.signingPublicKey },
                    });
                    if (!signed) throw new Error('Expected the App to sign the member permission');
                    const enrolled = await app.inject({ method: 'POST', url: HOME_BROKER_PERMISSIONS_PATH_V1, headers, payload: signed.enrollment });
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    const { permission, signature } = signed.enrollment;
                    const stored = await app.inject({ method: 'PUT', url: path, headers, payload: { items: [{
                        recipientAccountId: peer.id, sourceMemberKey: page.sourceMemberKey, sourceVersion: page.sourceVersion,
                        recipientMode: recipient.recipientMode, recipientContentPublicKeyFingerprint: recipient.fingerprint,
                        stored: { t: 'broker_permission', permission, signature }, expectedResourceRevision: page.resourceRevision,
                        expectedStoredSourceVersion: recipient.storedSourceVersion, expectedPublishedSourceVersion: null,
                    }] } });
                    expect(stored.statusCode, stored.body).toBe(200);
                    expect(TeamCredentialDirectMaterialUpsertResponseV1Schema.parse(stored.json()).results)
                        .toEqual([expect.objectContaining({ status: 'stored', recipientAccountId: peer.id })]);
                    const peerToken = await createAccountTokenForTests(peer.id, { kind: 'account', authority: 'present_user' });
                    const peerHeaders = { authorization: `Bearer ${peerToken}` };
                    const read = await app.inject({
                        method: 'GET', url: teamCredentialDirectMaterialPathV1(share) + '?view=broker-permission', headers: peerHeaders,
                    });
                    expect(read.statusCode).toBe(200);
                    const readPermission = TeamCredentialBrokerPermissionReadV1Schema.parse(read.json());
                    expect(readPermission.stored.permission).toMatchObject({
                        entries: [{ entryDigest: activeEntry.entryDigest }], subject: { kind: 'person', accountId: peer.id, ...share },
                    });
                    return peerHeaders;
                }
                const selectedSnapshot = await persistence.readBrokerCredentialSnapshot(ref);
                expect(selectedSnapshot).toMatchObject({
                    credentialRevision: written.credentialRevision, content: { t: mode === 'e2ee' ? 'encrypted' : 'plain' },
                });
                const asked = { ref, brokerCredentialRevision: written.credentialRevision };
                expect(await readHomeCloudDisclosureRefusal({ account: firstApp, ...asked })).toMatchObject({
                    errorCode: 'cloud_credential_missing', effectAttempted: false,
                });
                const allowed = await allowCloud(firstApp);
                expect(await readHomeCloudDisclosureRefusal({ account: firstApp, ...asked })).toBe(null);
                const sessionId = randomUUID();
                const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
                const input = {
                    agentTarget: { kind: 'agent', identity: { pluginId: ref.service.pluginId, localId: 'cursor' } },
                    directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' },
                    configuration: { mode: { value: options?.sessionChoice ? 'plan' : null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
                        permissionIntent: { value: 'yolo', updatedAtMs: 1 }, options: {},
                        providerEnvironment: { selection: { savedEnvironmentId: 'broker-fixture' } } },
                    connectedServices: { v: 2, bindingsByServiceId: {
                        'happier.agent.cursor/cursor-account': { source: 'connected', selection: 'profile', profileId: ref.accountId },
                    } },
                    initialInput: { text: 'Start on the Broker' },
                    creationKey: randomUUID(),
                };
                if (options?.taskStart) {
                    const taskInput = SessionSpawnNewHomeActionInputV2Schema.parse(input);
                    const requestId = randomUUID();
                    const taskId = randomUUID();
                    const taskKey = `todo.${taskId}`;
                    let row = { version: 1, value: {
                        id: taskId, title: 'Broker Task', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1,
                    } as unknown };
                    let writes = 0;
                    const port: AccountJsonKvCollectionPort = {
                        read: async key => key === taskKey ? row : { value: null, version: -1 },
                        list: async () => [],
                        mutate: async mutations => {
                            const task = mutations.find(mutation => mutation.key === taskKey);
                            if (task) {
                                expect(task.version).toBe(row.version);
                                row = { version: row.version + 1, value: task.value };
                                writes++;
                            }
                            return { success: true, results: mutations.map(mutation => ({ key: mutation.key, version: mutation.version + 1 })) };
                        },
                    };
                    const transition = (value: unknown) => executeInternalTaskAction({
                        actionId: INTERNAL_TASK_TRANSITION_ACTION_ID_V1, input: value,
                        scope: { serverId: homeId, accountId }, port,
                        requireCurrent: () => firstApp.assertCurrent(), createId: randomUUID,
                    });
                    const linkAction = TRIAGE_ACCOUNT_ACTIONS[TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1];
                    const sessionTarget = linkAction.sessionTarget;
                    if (!sessionTarget) throw new Error('Expected the Triage Action to declare its live Session target');
                    const writeLink = createTriageLinkEntryToSessionActionHandler();
                    let boundSessionId: string | undefined;
                    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==', 'base64');
                    const pictureSubmission = options.pictures ? {
                        drafts: [{ id: 'authored-picture', status: 'pending', source: {
                            kind: 'memory', bytes: new Uint8Array(image), name: 'picture.png', mimeType: 'image/png',
                        } } as const],
                    } : undefined;
                    const retained: { input?: typeof taskInput; phase?: 'preparing' | 'submitted' } = {};
                    const launch = async (press: string, startInput: typeof taskInput, expectedVersion: number, priorStart?: typeof retained.phase,
                        authoredInput?: 'review') => {
                        let seed: ReturnType<typeof PluginUiOpenNewSessionRequestV1Schema.parse> | undefined;
                        expect(await requestTriageNewSessionAuthoringV1({
                            version: () => ({ methods: ['openNewSession'] }),
                            openNewSession: async request => { seed = PluginUiOpenNewSessionRequestV1Schema.parse(request); },
                            selectActionInput: async () => { throw new Error('Expected a managed Home start'); },
                        }, {
                            entries: [], linkEntry: {
                                entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId) },
                                display: { locator: { v: 1 }, scopeLabel: 'Happier tasks' },
                            },
                            take: { expectedVersion }, checkoutIntent: 'none', placement: null, profileId: null,
                            promptText: taskInput.initialInput?.text ?? null,
                        })).toEqual({ status: 'seeded' });
                        const intent = seed?.postCreateAction;
                        if (!intent) throw new Error('Expected a Task action in the authored seed');
                        const invokeLink = async (
                            binding: ReturnType<typeof bindPluginUiNewSessionPostCreateActionV1>, target: string, requestId: string,
                        ) => {
                            // Match action.invoke's declared operand admission with SQLite as the Session authority.
                            const admitted = await resolveActionSessionTargets({
                                resolveSessionReference: async ({ sessionId }) => sessionId && await db.session.findUnique({
                                    where: { id: sessionId },
                                }) ? { kind: 'unique', address: { serverId: homeId, sessionId } } : { kind: 'none' },
                            }, {
                                actionId: ACTION_INVOKE_ACTION_ID_V1, input: binding,
                                declaration: { ...sessionTarget, field: `input.${sessionTarget.field}` },
                                context: { surface: 'ui', authority: 'present_user', serverId: homeId, defaultSessionId: target },
                            });
                            if (admitted && 'ok' in admitted) throw createActionExecuteFailureError(admitted);
                            const context = {
                                requestId, signal: new AbortController().signal,
                                services: { actions: { execute: async (id: string, value: unknown) => {
                                    expect(id).toBe(INTERNAL_TASK_TRANSITION_ACTION_ID_V1);
                                    return transition(value);
                                } } },
                            } as unknown as Parameters<typeof writeLink>[1]; // Minimal Account Action transport at the SQLite test boundary.
                            try { return await writeLink(TriageLinkEntryToSessionInputV1Schema.parse(binding.input), context); }
                            catch (error) {
                                if (isPluginError(error)) {
                                    throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.code });
                                }
                                throw error;
                            }
                        };
                        let taken: Awaited<ReturnType<typeof invokeLink>>;
                        const attempt = {
                            account: firstApp, actionId, requestId: press, input: startInput, pictureSubmission,
                            startPrerequisite: {
                                priorStart, authoredInput,
                                retain: async (exactInput: typeof taskInput, phase: NonNullable<typeof retained.phase>) => {
                                    retained.input = exactInput;
                                    retained.phase = phase;
                                },
                                take: async (target: string) => {
                                    if (priorStart !== 'submitted') expect(await db.session.findUnique({ where: { id: target } })).toBeNull();
                                    taken = await invokeLink(bindPluginUiNewSessionPostCreateActionV1(intent, target, seed?.prompt ?? ''),
                                        target, `${press}:postCreate`);
                                    boundSessionId = target;
                                },
                                releaseAfterRefusal: async () => {
                                    if (!boundSessionId) throw new Error('Expected a bound Task claim');
                                    const release = bindPluginUiNewSessionStartRefusalV1(intent, taken, boundSessionId);
                                    if (!release) throw new Error('Expected the authored release instruction');
                                    expect(await invokeLink(release, boundSessionId, `${press}:releasePostCreate`)).toMatchObject({ status: 'linked' });
                                },
                            },
                        };
                        return executeAccountHomeCloudAction(attempt);
                    };
                    try {
                        const { initialInput: _firstInput, ...empty } = taskInput;
                        expect(await launch(randomUUID(), { ...empty, deferInitialInput: true }, 1)).toMatchObject({
                            ok: false, errorCode: 'invalid_parameters', effectAttempted: false,
                        });
                        expect(await launch(randomUUID(), taskInput, 1, undefined, 'review')).toMatchObject({
                            ok: false, errorCode: 'invalid_parameters', effectAttempted: false,
                        });
                        expect(startRequests).toBe(0);
                        expect(uploadRequests).toBe(0);
                        expect(writes).toBe(0);
                        expect(await launch(requestId, taskInput, 0)).toMatchObject({ ok: false, errorCode: 'task_version_conflict' });
                        expect(startRequests).toBe(0);
                        expect(uploadRequests).toBe(0);
                        expect(posts).toHaveLength(0);
                        expect(writes).toBe(0);
                        const refused = { ...taskInput, creationKey: randomUUID(), configuration: {
                            ...taskInput.configuration, permissionIntent: { value: 'read-only' as const, updatedAtMs: 1 },
                        } };
                        expect(await launch(randomUUID(), refused, 1)).toMatchObject({ ok: false, errorCode: 'cloud_permission_policy_unsupported' });
                        expect(row.value).toMatchObject({ state: 'unstarted' });
                        expect(row.value).not.toHaveProperty('attemptBinding');
                        expect(await db.session.count({ where: { accountId } })).toBe(0);
                        expect(posts).toHaveLength(0);
                        expect(writes).toBe(2);

                        const readyVersion = row.version;
                        if (options.pictures) {
                            refuseTaskPictureUpload = true;
                            const startsBeforeUpload = startRequests;
                            expect(await launch(requestId, taskInput, readyVersion)).toMatchObject({
                                ok: false, errorCode: 'session_input_picture_invalid',
                            });
                            expect(startRequests).toBe(startsBeforeUpload);
                            expect(row.value).toMatchObject({ state: 'unstarted' });
                            expect(row.value).not.toHaveProperty('attemptBinding');
                        }
                        dropTaskStartResponse = true;
                        expect(await launch(requestId, taskInput, row.version, options.pictures ? 'preparing' : undefined))
                            .toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
                        const sessionId = boundSessionId;
                        expect(sessionId).toBeTruthy();
                        expect(retained.input).toBeDefined();
                        const beforeReplay = { ...row };
                        const uploadsBeforeReplay = uploadRequests;
                        expect(retained.phase).toBe('submitted');
                        expect(await launch(requestId, retained.input!, row.version - 1, retained.phase)).toMatchObject({
                            ok: true, result: { sessionId, disposition: 'rejoined' },
                        });
                        expect(await db.session.count({ where: { accountId } })).toBe(1);
                        expect(row).toEqual(beforeReplay);
                        expect(row.value).toMatchObject({ attemptBinding: { sessionId } });
                        expect(writes).toBe(options.pictures ? 5 : 3);
                        expect(uploadRequests).toBe(uploadsBeforeReplay);
                        await vi.waitFor(() => expect(posts).toHaveLength(1), { timeout: 5000 });
                        expect(posts[0]).toMatchObject({ prompt: {
                            text: taskInput.initialInput?.text,
                            ...(options.pictures ? { images: [expect.objectContaining({ data: image.toString('base64') })] } : {}),
                        } });
                    } finally {
                        firstApp.dispose();
                        await device.dispose();
                        device = undefined;
                    }
                    return;
                }
                const modelInput = { homeCloud: { agentTarget: input.agentTarget, connectedServices: input.connectedServices } };
                if (options?.apiKeyModels) {
                    const { id: requesterAccountId } = await db.account.create({ data: { encryptionMode: mode } });
                    const tokenId = randomUUID();
                    const tokenSecret = randomBytes(32);
                    try {
                        const { createUiConnectedAccountComputerPermissions } = await import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountComputerPermissions');
                        const { postUiBrokerRequest } = await import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountBroker');
                        let loseEnrollmentReceipt = false;
                        let loseWithdrawalReceipt = false;
                        const { apiKeyPermissions } = createUiConnectedAccountComputerPermissions({
                            account: firstApp, brokerId, wrappingKey, authority: async () => authority, persistence,
                            fail: error => { throw new Error(error); },
                            post: (path, value) => postUiBrokerRequest(async (url, init) => {
                                const response = await app.inject({ method: 'POST', url, headers, payload: JSON.parse(String(init?.body)) });
                                if (loseEnrollmentReceipt && url === HOME_BROKER_PERMISSIONS_PATH_V1) {
                                    expect(response.statusCode).toBe(201);
                                    throw new TypeError('Lost the accepted enrollment reply');
                                }
                                const lost = loseWithdrawalReceipt && url === HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1;
                                return new Response(lost ? null : response.body, { status: response.statusCode });
                            }, headers.authorization.slice('Bearer '.length), path, value),
                        });
                        const permission = await apiKeyPermissions.allow({ ref, tokenId, name: 'Test API key', wrappingSecret: tokenSecret });
                        const keptApiKeys = async () => {
                            const row = await persistence.readBrokerCredentialSnapshot(ref);
                            if (!row) throw new Error('Expected the saved credential');
                            return (await persistence.openBrokerCredential(row)).apiKeyPermissions;
                        };
                        const kept = (await keptApiKeys())?.[0];
                        expect(kept).toMatchObject({ tokenId, name: 'Test API key', permission });
                        const regeneratedSecret = randomBytes(32);
                        try {
                            await expect(apiKeyPermissions.allow({ ref, tokenId, name: 'Regenerated API key', wrappingSecret: regeneratedSecret }))
                                .rejects.toMatchObject({ errorCode: 'broker_operation_unavailable' });
                        } finally {
                            regeneratedSecret.fill(0);
                        }
                        expect.soft((await keptApiKeys())?.map(item => item.permission), 'credential after the service refuses regeneration')
                            .toEqual([permission]);
                        const issuedAt = Date.now();
                        const request = {
                            v: 1 as const, homeId, brokerId, issuedAt, expiresAt: issuedAt + proofLifetimeMs,
                            operationId: randomUUID(), requester: { accountId, sessionId: null },
                            actionId: AGENT_MODELS_LIST_ACTION_ID_V1,
                            inputDigest: computeActionInputApprovalDigestV1(AGENT_MODELS_LIST_ACTION_ID_V1, modelInput),
                            entries: [{ entryDigest: selected.entryDigest }],
                        };
                        const press = { request: { ...request, entries: [{ entryDigest: selected.entryDigest }] as [{ entryDigest: string }], requester: { accountId, sessionId: null } }, tokenId };
                        const signature = await signBrokerApiKeyPressV1(press, tokenSecret, randomBytes);
                        const send = (apiKeyPress = { ...press, signature }, input: typeof modelInput & { limit?: number } = modelInput) => broker.app.inject({
                            method: 'POST', url: BROKER_SESSIONS_PATH, headers: { authorization: `Bearer ${submitToken}` },
                            payload: { kind: 'models', apiKeyPress, input },
                        });

                        expect((await send(undefined, { ...modelInput, limit: 1 })).json())
                            .toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                        const peerPress = { ...press, request: { ...press.request, requester: { accountId: requesterAccountId, sessionId: null } } };
                        const peerSignature = await signBrokerApiKeyPressV1(peerPress, tokenSecret, randomBytes);
                        expect((await send({ ...peerPress, signature: peerSignature })).json())
                            .toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                        expect(providerPaths).toEqual([]);
                        const rounds: boolean[] = [];
                        const apiKeyEnrollment = mode === 'e2ee'
                            ? (await createConversionRecipientFixture(accountId, secret)).enrollment : undefined;
                        if (apiKeyEnrollment) await storeAccountPqEnrollmentFixture(accountId, apiKeyEnrollment);
                        const label = mode === 'e2ee' ? await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Test API key')
                            : await preparePlainAccountApiTokenLabel(accountId, 'Test API key');
                        const { token: bearer } = await auth.createApiToken({ accountId, tokenId, label });
                        const modelRequest = {
                            method: 'POST' as const, url: `/v1/actions/${AGENT_MODELS_LIST_ACTION_ID_V1}`,
                            headers: { authorization: `Bearer ${bearer}` },
                            payload: { v: 1, input: modelInput },
                        };
                        const hostedId = formatQualifiedPluginActionId(hostedAction);
                        const hostedInput = { action: hostedAction, input: { view: 'weekly' } };
                        const hostedRequest = { ...modelRequest, url: `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`,
                            payload: { v: 1, input: hostedInput } };
                        const expectBlockedAtHome = async (errorCode: string, key = bearer, keyId = tokenId) => {
                            const callsBefore = traffic.length;
                            const attempts = [
                                { actionId: AGENT_MODELS_LIST_ACTION_ID_V1, request: modelRequest },
                                { actionId: ACTION_INVOKE_ACTION_ID_V1, request: hostedRequest },
                            ];
                            for (const attempt of attempts) {
                                const signed = { tokenId: keyId, request: { ...press.request, actionId: attempt.actionId,
                                    operationId: randomUUID(), inputDigest: computeActionInputApprovalDigestV1(attempt.actionId, attempt.request.payload.input) } };
                                const signature = await signBrokerApiKeyPressV1(signed, tokenSecret, randomBytes);
                                for (const apiKeyPress of [undefined, { ...signed, signature }]) {
                                    const response = await app.inject({ ...attempt.request, headers: { authorization: `Bearer ${key}` },
                                        payload: { ...attempt.request.payload, ...(apiKeyPress ? { apiKeyPress } : {}) } });
                                    expect.soft(response.json(), `${attempt.actionId} ${apiKeyPress ? 'signed' : 'unsigned'}`)
                                        .toMatchObject({ execution: { ok: false, errorCode } });
                                }
                            }
                            expect.soft(traffic.slice(callsBefore), `service requests after ${errorCode}`).toEqual([]);
                        };
                        if (mode === 'plain') {
                            const saveActionPolicy = (override: { approvalRequiredSurfaces: ['api'] } | { disabledSurfaces: ['api'] }) =>
                                db.account.update({ where: { id: accountId }, data: {
                                    settings: storePlainAccountSettingsDbValue({ accountId, content: { t: 'plain', v: {
                                        actionsSettingsV1: { v: 1, actions: {
                                            [AGENT_MODELS_LIST_ACTION_ID_V1]: override, [hostedId]: override,
                                        } },
                                    } } }),
                                } });
                            await saveActionPolicy({ approvalRequiredSurfaces: ['api'] });
                            await expectBlockedAtHome('approval_required');
                            await saveActionPolicy({ disabledSurfaces: ['api'] });
                            await expectBlockedAtHome('action_disabled');
                            await db.account.update({ where: { id: accountId }, data: { settings: null } });
                        } else {
                            await db.account.update({ where: { id: accountId }, data: { settings: 'opaque-settings' } });
                            const askingKeyId = randomUUID();
                            const { token: askingKey } = await auth.createApiToken({
                                accountId, tokenId: askingKeyId,
                                label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, askingKeyId, 'Asking API key'),
                                grant: { ...API_TOKEN_FULL_GRANT_V1, actionPolicy: {
                                    [AGENT_MODELS_LIST_ACTION_ID_V1]: { approvalRequiredSurfaces: ['api'] },
                                    [hostedId]: { approvalRequiredSurfaces: ['api'] },
                                } },
                            });
                            await expectBlockedAtHome('approval_required', askingKey, askingKeyId);
                        }
                        providerPaths.length = 0;
                        const unsigned = await app.inject(modelRequest);
                        expect(unsigned.json()).toMatchObject({ execution: { ok: false, errorCode: 'present_user_required',
                            details: { brokerId, entries: [{ entryDigest: selected.entryDigest }] } } });
                        expect(providerPaths).toEqual([]);
                        const baseCredential = { bearer, serverIdentityId: homeId, accountId, wrappingSecret: encodeBase64(tokenSecret, 'base64url') };
                        const sdkToken = formatAccountApiTokenCredentialV1(apiKeyEnrollment ? {
                            ...baseCredential, accountXWingPublicKey: apiKeyEnrollment.binding.xWingDraft11Pk,
                            contentPublicKey: encodeBase64((await db.account.findUniqueOrThrow({
                                where: { id: accountId }, select: { contentPublicKey: true },
                            })).contentPublicKey!, 'base64'),
                        } : baseCredential);
                        const client = connect({ endpoint: 'http://home.test', token: sdkToken, transport: {
                            fetch: async (url, init) => {
                                const payload = JSON.parse(String(init.body));
                                const authorization = new Headers(init.headers).get('authorization');
                                expect(authorization).toBe(`Bearer ${bearer}`);
                                expect(payload).not.toHaveProperty('wrappingSecret');
                                rounds.push(Object.hasOwn(payload, 'apiKeyPress'));
                                const response = await app.inject({
                                    method: 'POST', url: url.pathname, headers: { authorization: authorization! }, payload,
                                });
                                return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
                            },
                        } });
                        try {
                            expect(await client.actions.execute(AGENT_MODELS_LIST_ACTION_ID_V1, modelInput))
                                .toMatchObject({ items: [{ id: 'broker-model' }] });
                            expect(await client.actions.execute(AGENT_MODELS_LIST_ACTION_ID_V1, { ...modelInput, limit: 1 }))
                                .toMatchObject({ items: [{ id: 'broker-model' }] });
                            expect(await client.actions.execute(ACTION_INVOKE_ACTION_ID_V1, { action: hostedAction, input: { view: 'weekly' } }, { hosted: true }))
                                .toEqual({ view: 'weekly' });
                            expect(rounds).toEqual([false, true, false, true, false, true]);
                        } finally {
                            await client.close();
                        }

                        const readCurrentTokenIds = async () => new Set(
                            (await auth.listApiTokens(accountId)).map(row => row.tokenId),
                        );
                        await expect(apiKeyPermissions.retry(readCurrentTokenIds)).resolves.toEqual([]);
                        expect(await keptApiKeys()).toEqual([kept]);
                        expect(await auth.revokeApiToken({ accountId, tokenId })).toMatchObject({ revoked: true });
                        expect((await app.inject(modelRequest)).statusCode).toBe(401);
                        loseWithdrawalReceipt = true;
                        await expect(apiKeyPermissions.end([tokenId])).resolves.toEqual([
                            { ref, tokenId, name: 'Test API key' },
                        ]);
                        expect(await keptApiKeys()).toEqual([kept]);
                        loseWithdrawalReceipt = false;
                        await expect(apiKeyPermissions.retry(readCurrentTokenIds)).resolves.toEqual([]);
                        expect(await keptApiKeys()).toEqual([]);
                        expect((await send()).json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                        expect(providerPaths).toEqual(['/v1/models', '/v1/models']);
                        const unconfirmedId = randomUUID();
                        loseEnrollmentReceipt = true;
                        await expect(apiKeyPermissions.allow({ ref, tokenId: unconfirmedId, name: 'Unconfirmed key', wrappingSecret: tokenSecret }))
                            .rejects.toThrow('Lost the accepted enrollment reply');
                        expect((await keptApiKeys())?.map(item => item.tokenId)).toEqual([unconfirmedId]);
                        await expect(apiKeyPermissions.end([unconfirmedId], ref)).resolves.toEqual([]);
                        expect(await keptApiKeys()).toEqual([]);
                    } finally {
                        tokenSecret.fill(0);
                    }
                    return;
                }
                const modelPress = await prepareInstalledBrokerPress(authority, {
                    brokerId, actionId: AGENT_MODELS_LIST_ACTION_ID_V1, entries: [selected], proofLifetimeMs, input: modelInput,
                });
                if (!modelPress) throw new Error('Expected the App to sign the model request');
                const listModels = (input: unknown) => app.inject({ method: 'POST', url: `/v1/actions/${AGENT_MODELS_LIST_ACTION_ID_V1}`,
                    headers, payload: { v: 1, requestId: randomUUID(), input, brokerPress: modelPress.press } });
                const editedModelRequest = await listModels({ ...modelInput, limit: 1 });
                expect(editedModelRequest.json()).toMatchObject({ execution: { ok: false, errorCode: 'broker_operation_unavailable' } });
                expect(providerPaths).toHaveLength(0);
                const models = await listModels(modelInput);
                expect(models.json(), models.body).toMatchObject({ execution: { ok: true, result: { items: [{ id: 'broker-model', label: 'Broker Model' }] } } });
                expect((await listModels(modelInput)).json()).toMatchObject({ execution: { ok: true } });
                expect(providerPaths).toEqual(['/v1/models', '/v1/models']);
                expect((await storage.database.query('SELECT operation_id FROM broker_operation')).rows).toEqual([]);
                const successor = await prepareInstalledBrokerEntry(authority, {
                    brokerId, wrappingKey,
                    entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'api-key', destination: null, ref, settings: {} },
                    secret: { credentialValues: { apiKey: 'cursor-private-boundary-key' }, configurationValues: {} },
                });
                if (!successor) throw new Error('Expected the App to prepare the replacement entry');
                const enrolledSuccessor = await app.inject({
                    method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1, headers, payload: successor.enrollment,
                });
                expect(enrolledSuccessor.statusCode, enrolledSuccessor.body).toBe(201);
                // Supply the persisted same-identity replacement made by Unit 1's OAuth completion.
                // This Cursor boundary fixture uses a manual key, so it has no OAuth callback.
                const retireSelectedEntry = () => storage.database.query(
                    `UPDATE broker_credential_binding SET replaced_by_digest = $2, envelope = NULL,
                        target = '{"kind":"entry","oauth":"replaced"}'::jsonb WHERE entry_digest = $1`,
                    [selected.entryDigest, successor.entryDigest],
                );
                if (!options?.sessionChoice && !options?.firstDelivery) await retireSelectedEntry();
                if (options?.firstDelivery === 'withdrawn_after_admission') changeAdmittedCredential = withdrawEntry;
                if (options?.firstDelivery === 'replaced_after_admission') changeAdmittedCredential = retireSelectedEntry;
                if (options?.pictures) {
                    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==', 'base64');
                    const secondImage = Buffer.concat([image, Buffer.from([1])]);
                    let activeHome = app;
                    const upload = async (target: URLSearchParams, bytes: Buffer) => {
                        const reply = await activeHome.inject({
                            method: 'POST', url: '/v1/session-input-pictures?' + target,
                            headers: { ...headers, 'content-type': 'application/octet-stream' }, payload: bytes,
                        });
                        expect(reply.statusCode, reply.body).toBe(200);
                        return reply.json<{ uploadId: string }>().uploadId;
                    };
                    const candidate = {
                        ...input,
                        ...(options.firstDelivery === 'offered_options' ? {
                            allowedTools: ['Read'],
                        } : {}),
                        homePictureUploadIds: [await upload(new URLSearchParams({ creationKey: input.creationKey }), image)],
                    };
                    const startJob = await prepareInstalledBrokerPress(authority, {
                        brokerId, actionId, sessionId, entries: [options.firstDelivery ? selected : successor], proofLifetimeMs, input: candidate,
                    });
                    if (!startJob) throw new Error('Expected the App to sign the picture Start');
                    heldStartOperation = startJob.press.request.operationId;
                    const release = Promise.withResolvers<void>();
                    heldRecoveryReplies.set('run-1', release.promise);
                    const startRequest = {
                        method: 'POST' as const, url: '/v1/actions/' + actionId, headers,
                        payload: { v: 1, requestId: randomUUID(), input: candidate, brokerPress: startJob.press },
                    };
                    const startReply = await app.inject(startRequest);
                    expect(startReply.json(), startReply.body).toMatchObject({ execution: { ok: true, result: { sessionId } } });

                    if (lostOriginalAcceptance || lostOriginalTurnStart || options.firstDelivery === 'lost_original_observations') {
                        try {
                            const localId = await originalAcceptance.promise;
                            const operationId = startJob.press.request.operationId;
                            const firstRecovery = delayStartReceipt ? await originalRecovery.promise : undefined;
                            if (delayStartReceipt) expect(startReceiptWriteHeld).toBe(true);
                            await vi.waitFor(async () => {
                                const receipt = await storage.database.query('SELECT result FROM broker_operation WHERE operation_id = $1', [operationId]);
                                expect(receipt.rows).toEqual([expect.objectContaining({ result: {
                                    ok: true, result: expect.objectContaining({ sessionId, providerSessionId }),
                                } })]);
                            }, { timeout: 5000 });
                            expect(posts).toHaveLength(1);
                            release.resolve();
                            const pendingUrl = `/v2/sessions/${sessionId}/pending`;
                            if (firstRecovery?.result === null) {
                                await vi.waitFor(async () => expect(await db.session.findUnique({
                                    where: { id: sessionId }, select: { active: true },
                                })).toEqual({ active: false }), { timeout: 5000 });
                            }
                            if (delayStartReceipt) {
                                const visibleState = async (target: typeof app) => {
                                    const reply = await target.inject({ method: 'GET', url: pendingUrl, headers });
                                    expect(reply.statusCode, reply.body).toBe(200);
                                    return {
                                        pending: reply.json<{ pending: { localId: string; deliveryStatus: unknown }[] }>().pending
                                            .map(({ localId, deliveryStatus }) => ({ localId, deliveryStatus })),
                                        turns: await db.sessionTurn.findMany({ where: { sessionId }, select: { agentTurnId: true, status: true } }),
                                        accepted: await db.sessionMessage.count({ where: { sessionId, localId, acceptedTurnKind: 'newTurn' } }),
                                        transcript: JSON.stringify(await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } })),
                                        providerStarts: posts.length,
                                    };
                                };
                                const first = await visibleState(app);
                                const expectCompleted = async (target: typeof app, openStatus?: unknown) => {
                                    await vi.waitFor(async () => {
                                        expect(await visibleState(target), JSON.stringify({ firstRecovery, first, openStatus })).toMatchObject({
                                            pending: [], turns: [{ agentTurnId: 'run-1', status: 'completed' }], accepted: 1,
                                            transcript: expect.stringContaining('reply from Broker for run-1'), providerStarts: 1,
                                        });
                                        expect(observations.filter(({ kind }) => kind === 'turn-complete'
                                            || kind === 'turn-failed' || kind === 'turn-cancelled')).toEqual([{ kind: 'turn-complete' }]);
                                    }, { timeout: 5000 });
                                };
                                if (restartBeforeReceipt) {
                                    if (firstRecovery?.result !== null) await expectCompleted(app);
                                    await publisher.close();
                                    const restartedHome = createAuthenticatedTestApp({ authentication: 'real' });
                                    const restartedPublisher = startHomeCloudPublisherHost(restartedHome, createSessionPublisherPresence());
                                    try {
                                        sessionPendingRoutes(restartedHome);
                                        await expectCompleted(restartedHome);
                                    } finally {
                                        await restartedPublisher.close();
                                        await restartedHome.close();
                                    }
                                } else {
                                    if (firstRecovery?.result !== null) await expectCompleted(app);
                                    const opened = await app.inject({ method: 'POST', url: '/v1/actions/' + SESSION_OPEN_ACTION_ID_V1,
                                        headers, payload: { v: 1, requestId: randomUUID(), input: { sessionId, intent: 'resume' } } });
                                    const sessionPending = await app.inject({ method: 'GET',
                                        url: `${pendingUrl}?includeDiscarded=1&includeNativeAnswers=1&reconcileAdmittedStart=1`, headers });
                                    expect(sessionPending.statusCode, sessionPending.body).toBe(200);
                                    await expectCompleted(app, opened.json().execution);
                                }
                                return;
                            }
                            await vi.waitFor(async () => {
                                expect((await app.inject({ method: 'GET', url: pendingUrl, headers })).json().pending,
                                    JSON.stringify({ traffic, observations, providerPaths })).toEqual([]);
                                expect(await db.sessionMessage.count({ where: { sessionId, localId, acceptedTurnKind: 'newTurn' } })).toBe(1);
                                expect(JSON.stringify(await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } })))
                                    .toContain('reply from Broker for run-1');
                                expect(await db.sessionTurn.findMany({ where: { sessionId }, select: { agentTurnId: true, status: true } }))
                                    .toEqual([{ agentTurnId: 'run-1', status: 'completed' }]);
                                if (lostOriginalTurnStart) {
                                    expect(observations.filter(({ kind }) => kind === 'turn-complete'
                                        || kind === 'turn-failed' || kind === 'turn-cancelled')).toEqual([{ kind: 'turn-complete' }]);
                                }
                            }, { timeout: 5000 });
                            await publisher.close();
                            const reopenedPublisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
                            try {
                                const opened = await app.inject({ method: 'POST', url: '/v1/actions/' + SESSION_OPEN_ACTION_ID_V1,
                                    headers, payload: { v: 1, requestId: randomUUID(), input: { sessionId, intent: 'resume' } } });
                                expect(opened.json(), opened.body).toMatchObject({ execution: { ok: true, result: { status: 'opened' } } });
                                expect((await app.inject({ method: 'GET', url: pendingUrl, headers })).json().pending).toEqual([]);
                                expect(await db.sessionMessage.count({ where: { sessionId, localId, acceptedTurnKind: 'newTurn' } })).toBe(1);
                                expect(posts).toHaveLength(1);
                            } finally {
                                await reopenedPublisher.close();
                            }
                        } finally {
                            release.resolve();
                        }
                        return;
                    }

                    if (options.firstDelivery) {
                        const { sync } = await import('../../../../../ui/sources/sync/sync');
                        const { storage: uiStorage } = await import('../../../../../ui/sources/sync/domains/state/storage');
                        const { canUseDirectPendingDeliveryActions } = await import(
                            '../../../../../ui/sources/components/sessions/pending/pendingMessageVisualState');
                        const { canRequestBrokerStartRetry } = await import('../../../../../ui/sources/sync/domains/pending/readBrokerStartRetryCandidate');
                        const { createUiPendingSendNowAction } = await import('../../../../../ui/sources/sync/ops/actions/pendingSendNow');
                        const scenario = options.firstDelivery;
                        const lost = scenario === 'lost_receipt';
                        const pendingUrl = `/v2/sessions/${sessionId}/pending`;
                        const neverReached = scenario === 'expired_before_broker';
                        const reason = lost || neverReached ? 'delivery_outcome_uncertain' : 'provider_rejected_before_acceptance';
                        async function waitForBlocked() {
                            return await vi.waitFor(async () => {
                                const response = await retryHome.inject({ method: 'GET', url: pendingUrl, headers });
                                const [first] = response.json().pending;
                                expect(await db.session.findUnique({ where: { id: sessionId }, select: { active: true } }))
                                    .toMatchObject({ active: false });
                                expect(first, JSON.stringify({ observations, traffic, providerPaths })).toMatchObject({
                                    deliveryStatus: { status: 'blocked', reason },
                                });
                                return first as { localId: string; deliveryStatus: { runtimeIssueV1?: { code: string } } };
                            }, { timeout: 10_000 });
                        }
                        const row = await waitForBlocked();
                        if (scenario === 'picture_refusal') {
                            expect(row.deliveryStatus.runtimeIssueV1).toMatchObject({ code: 'session_input_picture_invalid' });
                        }
                        expect(posts).toHaveLength(lost ? 1 : 0);
                        const unsigned = await app.inject({
                            method: 'PATCH', url: `${pendingUrl}/${encodeURIComponent(row.localId)}/action`, headers,
                            payload: { requestedAction: { v: 1, kind: 'send_now' } },
                        });
                        expect(unsigned.statusCode, unsigned.body).toBe(409);
                        expect(unsigned.json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
                        expect(posts).toHaveLength(lost ? 1 : 0);

                        const opened = scenario === 'restart_home' || lostAdmission ? createAuthenticatedTestApp({ authentication: 'real' }) : null;
                        let openedPublisher: ReturnType<typeof startHomeCloudPublisherHost> | undefined;
                        async function press(account: DeviceAccount, readPending = true, expectAction = !lost) {
                            const scope = account.accountLifetime.scope;
                            if (readPending) {
                                await sync.fetchPendingMessages(sessionId, scope, undefined, { accountLifetime: account.accountLifetime });
                                const pending = uiStorage.getState().sessionPending[sessionId]?.messages.find(message => message.localId === row.localId);
                                if (!pending) throw new Error('Expected the App to project the retained first message');
                                expect(pending.pendingDeliveryBlockedReason).toBe(reason);
                                if (neverReached || (lost && expectAction)) {
                                    await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId: scope.serverId, hydrateMessages: false });
                                    expect(canRequestBrokerStartRetry(pending, uiStorage.getState().sessions[sessionId])).toBe(expectAction);
                                } else {
                                    expect(canUseDirectPendingDeliveryActions(pending)).toBe(expectAction);
                                }
                            }
                            const sendNow = createUiPendingSendNowAction(account, async () => {
                                throw new Error('The transcript offers Send now for this Session');
                            });
                            return await sendNow({
                                sessionId, localId: row.localId, serverId: scope.serverId, deliveryIntent: 'interrupt_and_send',
                                context: { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId },
                            });
                        }
                        try {
                            if (scenario === 'changed_launch') {
                                const current = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: accountId });
                                const runtime = current.ownerEnvelope.v.runtime;
                                if (!runtime?.cloudBrokerStartLaunchV1) throw new Error('Expected the Home to retain the launch');
                                expect(await updateSessionMetadataEnvelopeTuple({
                                    mode: 'owner', actorUserId: accountId, sessionId, metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                                    expectedOwnerMetadata: current.ownerEnvelope,
                                    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({
                                        ...current.ownerEnvelope.v, runtime: {
                                            ...runtime, cloudBrokerStartLaunchV1: {
                                                ...runtime.cloudBrokerStartLaunchV1,
                                                providerEnvironment: { selection: { savedEnvironmentId: 'another-broker-fixture' } },
                                            },
                                        },
                                    }),
                                    sharedMetadata: current.sharedMetadata, agentState: current.agentState,
                                })).toMatchObject({ ok: true });
                                expect(await press(firstApp)).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                                expect(traffic).toContainEqual(expect.objectContaining({ kind: 'admit-start-retry', status: 403 }));
                                expect(posts).toHaveLength(0);
                                return;
                            }
                            if (scenario === 'offered_options') {
                                const current = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: accountId });
                                const metadata = projectAdmittedSessionOwnerCompatibilityViewV1({
                                    sharedMetadata: current.admittedSharedMetadata, ownerMetadata: current.ownerEnvelope.v,
                                });
                                const updatedAt = Date.now();
                                const selectedModel = applyModelIntentSessionMetadata(metadata, {
                                    selection: { providerConnectionId: null, modelId: 'broker-model', agentTargetKey: buildBackendTargetKeyV2(input.agentTarget) },
                                    updatedAt,
                                });
                                const next = createSessionOwnerMetadataV1({ metadata: applyAcpConfigOptionIntentSessionMetadata(
                                    applyAcpConfigOptionIntentSessionMetadata(selectedModel, {
                                        configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: 'high', updatedAt,
                                    }), { configId: 'unoffered-option', value: 'injected', updatedAt },
                                ) }, 'stored');
                                if (!next.ok) throw new Error('Expected valid option metadata');
                                expect(await updateSessionMetadataEnvelopeTuple({
                                    mode: 'owner', actorUserId: accountId, sessionId, metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                                    expectedOwnerMetadata: current.ownerEnvelope, ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(next.ownerMetadata),
                                    sharedMetadata: current.sharedMetadata, agentState: current.agentState,
                                })).toMatchObject({ ok: true });
                            }
                            if (lostAdmission) {
                                expect(await press(firstApp)).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                                expect(signedRetries).toHaveLength(1);
                                expect(posts).toHaveLength(0);
                            }
                            if (opened) {
                                await publisher.close();
                                openedPublisher = startHomeCloudPublisherHost(opened, createSessionPublisherPresence());
                                registerExternalActionRoutes(opened, { dispatch: async () => { throw new Error('Cloud must execute from its Home'); } });
                                sessionPendingRoutes(opened);
                                registerSessionListingRoutes(opened);
                                registerSessionReadBatchRoute(opened);
                                registerQualifiedConnectedAccountCredentialRoutesV4(opened);
                                registerSavedSecretResourceRoutes(opened);
                                retryHome = opened;
                            }
                            if (scenario === 'restart_broker') {
                                await closeBroker();
                                broker = await createBroker();
                                address = await broker.app.listen({ host: '127.0.0.1', port: 0 });
                            }
                            let retry: unknown;
                            if (scenario === 'lost_admission_open') {
                                await sync.fetchPendingMessages(sessionId, firstApp.accountLifetime.scope, undefined, {
                                    accountLifetime: firstApp.accountLifetime, reason: 'session_open',
                                });
                            } else if (lost) {
                                const replay = await app.inject(startRequest);
                                expect(replay.json()).toMatchObject({ execution: { ok: true, result: { sessionId } } });
                                await expect(press(firstApp)).rejects.toThrow();
                                expect(traffic.filter(item => item.kind === 'admit-start-retry')).toHaveLength(0);
                                expiredPressOffset = proofLifetimeMs + 1;
                                expect(await press(firstApp, true, true)).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                                expect(traffic.filter(item => item.kind === 'admit-start-retry')).toEqual([
                                    expect.objectContaining({ status: 403, failure: expect.stringContaining('broker_operation_outcome_uncertain') }),
                                ]);
                            } else if (scenario === 'concurrent') {
                                await sync.fetchPendingMessages(sessionId, firstApp.accountLifetime.scope, undefined, { accountLifetime: firstApp.accountLifetime });
                                const { creationKey: _creationKey, ...retainedInput } = candidate;
                                const otherInput = { ...retainedInput, brokerRetryOf: {
                                    operationId: startJob.press.request.operationId, sessionId, localId: row.localId,
                                } };
                                const otherPress = await prepareInstalledBrokerPress(authority, {
                                    brokerId, actionId, sessionId, entries: [selected], proofLifetimeMs, input: otherInput,
                                });
                                if (!otherPress) throw new Error('Expected the other device to sign its own Start');
                                retry = await Promise.allSettled([press(firstApp, false), retryHome.inject({
                                    method: 'POST', url: '/v1/actions/' + actionId, headers,
                                    payload: { v: 1, requestId: randomUUID(), input: otherInput, brokerPress: otherPress.press },
                                }).then(reply => reply.json())]);
                                expect(concurrentPresses.size).toBe(2);
                                expect(traffic.filter(item => item.kind === 'admit-start-retry').map(item => item.status).sort()).toEqual([200, 403]);
                            } else {
                                if (neverReached) {
                                    await expect(press(firstApp, true, false)).rejects.toThrow();
                                    expiredPressOffset = proofLifetimeMs + 1;
                                }
                                retry = await press(firstApp);
                                expect(retry).toMatchObject({ type: 'retry_scheduled' });
                                if (credentialChangesAfterAdmission) {
                                    expect(signedRetries).toHaveLength(1);
                                    await vi.waitFor(async () => {
                                        const reply = await broker.app.inject({
                                            method: 'POST', url: BROKER_SESSIONS_PATH, headers: { authorization: `Bearer ${submitToken}` },
                                            payload: { kind: 'read', sessionId, startOperationId: startJob.press.request.operationId, after: null,
                                                startRetry: { previousJob: startJob } },
                                        });
                                        expect(reply.statusCode, reply.body).toBe(200);
                                        expect(reply.json()).toMatchObject({ ok: true, result: {
                                            state: 'refused', operationId: signedRetries[0]?.operationId,
                                            failure: { ok: false, errorCode: 'broker_credential_withdrawn', effectAttempted: false },
                                        } });
                                        expect(posts).toHaveLength(0);
                                    }, { timeout: 5000 });
                                    return;
                                }
                                if (scenario === 'offered_options') {
                                    expect(signedRetries[0]?.input).toMatchObject({
                                        allowedTools: ['Read'],
                                        configuration: { providerEnvironment: candidate.configuration.providerEnvironment },
                                    });
                                    expect(signedRetries[0]?.input.configuration.options).toEqual({
                                        [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'high', updatedAtMs: expect.any(Number) },
                                    });
                                }
                                if (scenario === 'before_start') {
                                    await reachedRetryProvider.promise;
                                    const inProgress = await retryHome.inject({ method: 'GET', url: pendingUrl, headers });
                                    expect(row.deliveryStatus.runtimeIssueV1?.code).toBeTruthy();
                                    expect(inProgress.json().pending[0].deliveryStatus.runtimeIssueV1).toEqual(row.deliveryStatus.runtimeIssueV1);
                                    releaseRetryProvider.resolve();
                                }
                                if (scenario === 'twice') {
                                    await vi.waitFor(() => {
                                        expect(providerPaths.filter(path => path === '/v1/environments/broker-fixture')).toHaveLength(2);
                                    });
                                    expect((await waitForBlocked()).localId).toBe(row.localId);
                                    expect(posts).toHaveLength(0);
                                    retry = await press(firstApp);
                                    expect(retry).toMatchObject({ type: 'retry_scheduled' });
                                }
                            }
                            await vi.waitFor(() => expect(posts, JSON.stringify({ retry, traffic, providerPaths })).toEqual([
                                expect.objectContaining({ prompt: {
                                    text: candidate.initialInput.text, images: [{ data: image.toString('base64'), mimeType: 'image/png' }],
                                } }),
                            ]), { timeout: 5000 });
                            if (lostAdmission) {
                                expect(signedRetries).toHaveLength(1);
                                if (scenario === 'lost_admission_open') expect(checkRetryReadScope).toBe(false);
                                const current = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: accountId });
                                expect(current.ownerEnvelope.v.runtime?.cloudBrokerStartOperationId).toBe(signedRetries[0]?.operationId);
                                await vi.waitFor(async () => expect(await db.session.findUnique({
                                    where: { id: sessionId }, select: { latestTurnId: true, latestTurnStatus: true },
                                })).toMatchObject({ latestTurnId: expect.any(String), latestTurnStatus: 'in_progress' }), { timeout: 5000 });
                                release.resolve();
                                await vi.waitFor(async () => expect(JSON.stringify(await db.sessionMessage.findMany({
                                    where: { sessionId }, select: { content: true },
                                }))).toContain('reply from Broker for run-1'), { timeout: 5000 });
                                expect(posts).toHaveLength(1);
                            }
                        } finally {
                            releaseRetryProvider.resolve();
                            release.resolve();
                            await openedPublisher?.close();
                            await opened?.close();
                        }
                        return;
                    }

                    function received(text: string, bytes: readonly Buffer[]) {
                        expect(posts).toContainEqual(expect.objectContaining({ prompt: {
                            text, images: bytes.map(value => ({ data: value.toString('base64'), mimeType: 'image/png' })),
                        } }));
                    }
                    async function preparePictureSend(message: string, bytes: readonly Buffer[]) {
                        const ids: string[] = [];
                        for (const value of bytes) ids.push(await upload(new URLSearchParams({ sessionId }), value));
                        const authored = { sessionId, message, localId: randomUUID(), homePictureUploadIds: ids };
                        const signed = await prepareInstalledBrokerPress(authority, {
                            brokerId, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, sessionId, entries: [successor],
                            proofLifetimeMs, input: authored,
                        });
                        if (!signed) throw new Error('Expected the App to sign the picture Send');
                        return { authored, submit: () => activeHome.inject({ method: 'POST', url: sendPath, headers, payload: {
                            v: 1, requestId: authored.localId, input: authored, brokerPress: signed.press,
                        } }) };
                    }
                    const sendPicture = async (message: string, bytes: readonly Buffer[]) => {
                        const { authored, submit } = await preparePictureSend(message, bytes);
                        const sent = await submit();
                        expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                        return authored.localId;
                    };
                    const awaitReply = (run: number) => vi.waitFor(async () => {
                        const transcript = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                        expect(JSON.stringify(transcript)).toContain('reply from Broker for run-' + run);
                    }, { timeout: 5000 });

                    try {
                        await vi.waitFor(() => received(candidate.initialInput.text, [image]));
                        const waitingId = await sendPicture('Waiting with a picture', [secondImage]);
                        expect(await db.sessionPendingMessage.count({ where: { sessionId, localId: waitingId } })).toBe(1);
                        expect(posts).toHaveLength(1);
                    } finally {
                        release.resolve();
                    }
                    await awaitReply(2);
                    received('Waiting with a picture', [secondImage]);
                    await publisher.close();
                    expect(await db.session.findUnique({ where: { id: sessionId }, select: { active: true } })).toEqual({ active: false });

                    activeHome = createAuthenticatedTestApp({ authentication: 'real' });
                    const reopenedPublisher = startHomeCloudPublisherHost(activeHome, createSessionPublisherPresence());
                    try {
                        registerExternalActionRoutes(activeHome, { dispatch: async () => { throw new Error('Cloud must execute from its Home'); } });
                        registerHomeSessionInputPictureRoutes(activeHome);
                        const reopened = await activeHome.inject({ method: 'POST', url: `/v1/actions/${SESSION_OPEN_ACTION_ID_V1}`,
                            headers, payload: { v: 1, requestId: randomUUID(), input: { sessionId, intent: 'resume' } } });
                        expect(reopened.json(), reopened.body).toMatchObject({ execution: { ok: true, result: { sessionId } } });

                        await sendPicture('Two pictures after reopening', [image, secondImage]);
                        await awaitReply(3);
                        received('Two pictures after reopening', [image, secondImage]);

                        const beforeRefusals = providerPaths.length;
                        corruptNextPicture = true;
                        await sendPicture('Picture changed in transit', [image]);
                        await vi.waitFor(() => {
                            expect(corruptedPictureResponse).toMatchObject({ ok: false, errorCode: 'session_input_picture_invalid' });
                        }, { timeout: 5000 });
                        expect(providerPaths).toHaveLength(beforeRefusals);

                        const disconnected = await preparePictureSend('Picture after sign-in withdrawal', [image]);
                        const withdrawal = await prepareInstalledBrokerWithdrawal(authority, { brokerId, entry: successor, proofLifetimeMs, wrappingKey });
                        expect(withdrawal).toBeDefined();
                        const withdrawn = await app.inject({
                            method: 'POST', url: HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, headers, payload: withdrawal!,
                        });
                        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                        const refused = await disconnected.submit();
                        expect(refused.json(), refused.body).toMatchObject({
                            execution: { ok: false, errorCode: 'broker_credential_withdrawn' },
                        });
                        expect(providerPaths).toHaveLength(beforeRefusals);
                    } finally {
                        await reopenedPublisher.close();
                        await activeHome.close();
                    }
                    return;
                }
                if (options?.signerCurrentness) {
                    const scenario = options.signerCurrentness;
                    const { fetchAccountEncryptionIdentity } = await import('../../../../../ui/sources/sync/api/account/apiAccountEncryptionMode');
                    const nextSecret = randomBytes(32);
                    const oldSeed = deriveAccountSigningSeedV2(secret);
                    const nextSeed = deriveAccountSigningSeedV2(nextSecret);
                    const nextKey = await deriveAccountMlDsa65PublicKey(nextSeed);
                    const sign = async (seed: Uint8Array, bytes: Uint8Array) => encodeBase64(await signAccountMlDsa65(bytes, seed, randomBytes), 'base64url');
                    const issuedAt = Date.now();
                    const change = await signBrokerSignerChange({ homeId, brokerId, accountId, signingPublicKey: entry.ownerSigningPublicKey,
                        nextSigningPublicKey: encodeBase64(nextKey, 'base64url'), issuedAt },
                    bytes => sign(scenario === 'refused' ? nextSeed : oldSeed, bytes));
                    const keep = async (request: typeof change, key: Uint8Array) => inTx(async tx => {
                        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'exclusive');
                        await tx.account.update({ where: { id: accountId }, data: { pqSigningPublicKey: Buffer.from(key) } });
                        await adoptBrokerSignerChangeInTx(tx, { accountId, change: request.signerChange, follows: true });
                    });
                    const waiting = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { brokerSignerChange: true } })).brokerSignerChange;
                    await keep(change, nextKey);
                    interceptSignerChange = async () => { throw new TypeError('Broker reply cut before delivery'); };
                    expect((await deliverBrokerSignerChange(accountId, new AbortController().signal))?.delivery).toEqual({ status: 'undelivered' });
                    expect(await waiting()).toEqual([change.signerChange]);
                    const newToken = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                    const newCredentials = { token: newToken, secret: encodeBase64(nextSecret, 'base64url') };
                    const read = (bearer = newToken, ceiling?: 'account_automation') => app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
                        headers: { authorization: `Bearer ${bearer}`, ...(ceiling && { [AUTHORITY_CEILING_HEADER_V1]: ceiling }) } });
                    async function readFromApp(signal?: AbortSignal) {
                        await fetchAccountEncryptionIdentity(newCredentials, { usage: 'identity', signal, async request(path, init) {
                            const response = await app.inject({ method: 'GET', url: path, headers: Object.fromEntries(new Headers(init.headers)) });
                            expect(response.statusCode, response.body).toBe(200);
                            expect(response.json()).toMatchObject({ brokerSignerChangeUndelivered: true });
                            return Response.json(response.json());
                        } });
                    }
                    const laterKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(randomBytes(32)));
                    const later = await signBrokerSignerChange({ homeId, brokerId, accountId, signingPublicKey: change.signerChange.statement.nextSigningPublicKey,
                        nextSigningPublicKey: encodeBase64(laterKey, 'base64url'), issuedAt: issuedAt + 1 }, bytes => sign(nextSeed, bytes));
                    if (scenario === 'refused') await keep(later, laterKey);
                    const gates = scenario === 'overlap' ? [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
                        : scenario === 'held' ? [Promise.withResolvers<void>()] : [];
                    let attempts = 0;
                    interceptSignerChange = async forward => {
                        const gate = gates[attempts++];
                        if (gate) await gate.promise;
                        return forward();
                    };
                    const waitForRefusal = () => vi.waitFor(() => expect(signerLogs.map(line => JSON.parse(line)).filter(log => log.code))
                        .toEqual([expect.objectContaining({ code: 'broker_signer_unavailable' })]));
                    try {
                        if (scenario === 'computer') {
                            const computerToken = await createAccountTokenForTests(accountId, { kind: 'terminal', authority: 'account_automation' });
                            const answer = await read(computerToken, 'account_automation');
                            expect(answer.statusCode, answer.body).toBe(200);
                            expect(answer.json()).toMatchObject({ brokerSignerChangeUndelivered: true });
                            // Run a present-person read too, so both delivery opportunities have reached the same transport.
                            await readFromApp();
                            await vi.waitFor(async () => expect(await waiting()).toBeNull());
                            expect(attempts).toBe(1);
                            return;
                        }
                        if (scenario === 'overlap') {
                            const answers = await Promise.all([read(), read()]);
                            for (const answer of answers) {
                                expect(answer.statusCode, answer.body).toBe(200);
                                expect(answer.json()).toMatchObject({ brokerSignerChangeUndelivered: true });
                            }
                            await vi.waitFor(() => expect(attempts).toBe(2));
                            gates[0]!.resolve();
                            await vi.waitFor(async () => expect(await waiting()).toBeNull());
                            await keep(later, laterKey);
                            // Broker receives the later change while the second transmission of the old one is still held.
                            const advanced = await priorFetch(new URL(BROKER_ENTRIES_PATH_V1, address), { method: 'POST',
                                headers: { authorization: `Bearer ${submitToken}`, 'content-type': 'application/json' }, body: JSON.stringify(later) });
                            expect(advanced.status, await advanced.text()).toBe(200);
                            gates[1]!.resolve();
                            await waitForRefusal();
                            expect(await waiting()).toEqual([later.signerChange]);
                            return;
                        }
                        if (scenario === 'held') {
                            const reader = new AbortController();
                            let answered = false;
                            const reading = readFromApp(reader.signal).then(() => { answered = true; });
                            try {
                                await Promise.race([reading, vi.waitFor(() => expect(answered).toBe(true))]);
                                expect(answered).toBe(true);
                                reader.abort();
                                await vi.waitFor(() => expect(attempts).toBe(1));
                                expect(await waiting()).toEqual([change.signerChange]);
                            } finally {
                                gates[0]!.resolve();
                                await reading;
                            }
                            await vi.waitFor(async () => expect(await waiting()).toBeNull());
                            return;
                        }
                        await readFromApp();
                        if (scenario === 'refused') {
                            await waitForRefusal();
                            expect(await waiting()).toBeNull();
                            expect(attempts).toBe(1);
                            return;
                        }
                        await vi.waitFor(async () => expect(await waiting()).toBeNull());
                        const job = await prepareInstalledBrokerPress({ ...authority, credentials: newCredentials }, {
                            brokerId, actionId, sessionId, entries: [selected], proofLifetimeMs, input,
                        });
                        if (!job) throw new Error('Expected the App to sign Start with the next key');
                        const started = await app.inject({ method: 'POST', url: startPath, headers: { authorization: `Bearer ${newToken}` },
                            payload: { v: 1, requestId: randomUUID(), input, brokerPress: job.press } });
                        expect(started.json(), started.body).toMatchObject({ execution: { ok: true, result: { sessionId } } });
                        expect(attempts).toBe(1);
                        await vi.waitFor(() => expect(posts).toEqual([expect.objectContaining({ prompt: { text: 'Start on the Broker' } })]));
                        return;
                    } finally {
                        for (const gate of gates) gate.resolve();
                    }
                }
                const transcriptPushes = transcriptReplay ? vi.spyOn(eventRouter, 'emitEphemeral') : undefined;
                if (transcriptPushes) onTestFinished(() => { transcriptPushes.mockRestore(); });
                const signedStart = await prepareInstalledBrokerPress(authority, {
                    brokerId, actionId, sessionId, entries: [selected], proofLifetimeMs, input,
                });
                if (!signedStart) throw new Error('Expected the App to sign the Session press');
                const start = () => app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: {
                    v: 1, requestId: `new-session-attempt-${input.creationKey}`, input, brokerPress: signedStart.press,
                } });
                const started = await start();
                expect(started.json(), started.body).toMatchObject({ execution: { ok: true, result: { sessionId } } });
                expect(await db.session.count({ where: { id: sessionId, accountId } })).toBe(1);
                expect((await start()).json()).toMatchObject({ execution: { ok: true, result: { sessionId } } });
                await vi.waitFor(() => expect(posts, JSON.stringify(traffic)).toEqual([expect.objectContaining({ prompt: { text: 'Start on the Broker' } })]));
                expect(started.body).not.toContain('cursor-private-boundary-key');
                if (transcriptReplay) {
                    const readAgentRows = async () => (await db.sessionMessage.findMany({
                        where: { sessionId }, orderBy: { seq: 'asc' }, select: { content: true, contentBytes: true, localId: true },
                    })).flatMap(row => {
                        const content = decodeSessionMessageContentFromStorage(row);
                        if (content.t !== 'plain' || !isRecord(content.v) || content.v.role !== 'agent'
                            || !isRecord(content.v.content) || !isRecord(content.v.content.data)) return [];
                        const data = content.v.content.data;
                        const value = data.type === 'message' ? data.message
                            : data.type === 'tool-call' ? data.name : data.type === 'tool-result' ? data.output : undefined;
                        return value === undefined ? [] : [{ localId: row.localId, type: data.type, value }];
                    });
                    const readTurns = () => db.sessionTurn.findMany({
                        where: { sessionId }, select: { turnId: true, agentTurnId: true, status: true },
                    });
                    const openingRows = [
                        { type: 'message', value: openingText },
                        { type: 'tool-call', value: 'read_file' },
                        { type: 'tool-result', value: { content: '# Project' } },
                    ];
                    const withoutIds = (rows: Awaited<ReturnType<typeof readAgentRows>>) => rows.map(({ type, value }) => ({ type, value }));
                    await vi.waitFor(() => {
                        const pushedUnfinished = transcriptPushes?.mock.calls.some(([{ payload }]) =>
                            payload.type === 'transcript-stream-segment' && payload.sessionId === sessionId
                            && JSON.stringify(payload.message).includes(unfinishedText));
                        expect(pushedUnfinished).toBe(true);
                    }, { timeout: 5000 });
                    const beforeRestart = await vi.waitFor(async () => {
                        const rows = await readAgentRows();
                        expect(withoutIds(rows)).toEqual([...openingRows, { type: 'message', value: unfinishedText }]);
                        return rows;
                    }, { timeout: 5000 });
                    const [running] = await readTurns();
                    expect(running).toMatchObject({ agentTurnId: 'run-1', status: 'in_progress' });

                    await publisher.close();
                    expect(await readTurns()).toEqual([running]);
                    const restartedHome = createAuthenticatedTestApp({ authentication: 'real' });
                    const restartedPublisher = startHomeCloudPublisherHost(restartedHome, createSessionPublisherPresence());
                    try {
                        await vi.waitFor(async () => expect(await readTurns())
                            .toEqual([{ ...running, status: 'completed' }]), { timeout: 5000 });
                        const afterRestart = await readAgentRows();
                        expect(withoutIds(afterRestart)).toEqual([
                            ...openingRows, { type: 'message', value: unfinishedText + suffixText },
                        ]);
                        expect(afterRestart.map(({ localId }) => localId)).toEqual(beforeRestart.map(({ localId }) => localId));
                        expect(transcriptStreams).toBe(2);
                        expect(posts).toHaveLength(1);
                    } finally {
                        await restartedPublisher.close();
                        await restartedHome.close();
                    }
                    return;
                }
                const readTranscript = async () => JSON.stringify(await db.sessionMessage.findMany({
                    where: { sessionId }, orderBy: { seq: 'asc' }, select: { content: true },
                }));
                await vi.waitFor(async () => expect(await readTranscript(), JSON.stringify({ traffic, providerPaths, observations })).toContain('reply from Broker for run-1'), { timeout: 5000 });
                const startReceipt = await storage.database.query(
                    'SELECT result FROM broker_operation WHERE operation_id = $1', [signedStart.press.request.operationId],
                );
                expect(startReceipt.rows).toEqual([expect.objectContaining({ result: expect.objectContaining({
                    result: expect.objectContaining({ entryDigest: selected.entryDigest }),
                }) })]);
                if (options?.sessionChoice) {
                    const config = await import('../../../../../ui/sources/sync/runtime/appConfig');
                    const pin = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ ...config.loadAppConfig(), happierCloudBrokerPin: {
                        v: 1, brokerId, homeId, homeOrigin, proofLifetimeMs,
                        wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                        callbackUrl: origin + '/oauth/callback', appCallbackUrl: homeOrigin + '/oauth/callback',
                    } });
                    const readMetadata = () => readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: accountId });
                    const projectMetadata = (current: Awaited<ReturnType<typeof readMetadata>>) =>
                        projectAdmittedSessionOwnerCompatibilityViewV1({
                            sharedMetadata: current.admittedSharedMetadata, ownerMetadata: current.ownerEnvelope.v,
                        });
                    async function choose(nextMode: string, effort: 'low' | 'high', modelId = 'broker-model', includeHidden = false) {
                        const current = await readMetadata();
                        const updatedAt = Date.now();
                        const model = applyModelIntentSessionMetadata(projectMetadata(current), {
                            selection: { providerConnectionId: null, modelId, agentTargetKey: buildBackendTargetKeyV2(input.agentTarget) },
                            updatedAt,
                        });
                        const metadata = applyAcpConfigOptionIntentSessionMetadata(
                            applyAcpSessionModeIntentSessionMetadata(model, { modeId: nextMode, updatedAt }),
                            { configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: effort, updatedAt },
                        );
                        const next = createSessionOwnerMetadataV1({ metadata: includeHidden
                            ? applyAcpConfigOptionIntentSessionMetadata(metadata, { configId: 'unoffered-option', value: 'injected', updatedAt })
                            : metadata }, 'stored');
                        expect(next).toMatchObject({ ok: true });
                        if (!next.ok) throw new Error('Expected valid Session selection metadata');
                        const committed = await updateSessionMetadataEnvelopeTuple({
                            mode: 'owner', actorUserId: accountId, sessionId, metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                            expectedOwnerMetadata: current.ownerEnvelope, ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(next.ownerMetadata),
                            sharedMetadata: current.sharedMetadata, agentState: current.agentState,
                        });
                        expect(committed).toMatchObject({ ok: true });
                    }
                    async function submitChoice(account: DeviceAccount, message: string, localId: string) {
                        const current = await readMetadata();
                        const input = { sessionId, localId, message };
                        return executeAccountHomeCloudAction({
                            account, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, requestId: localId, sessionEncryptionMode: 'plain',
                            ownerMetadata: current.ownerEnvelope.v, sessionMetadata: projectMetadata(current), personAuthoredInApp: true,
                            input,
                        });
                    }
                    async function sendChoice(account: DeviceAccount, message: string, localId = randomUUID()) {
                        const result = await submitChoice(account, message, localId);
                        expect(result, JSON.stringify({ traffic, providerPaths, observations })).toMatchObject({ ok: true });
                    }
                    async function waitForReply(run: number) {
                        await vi.waitFor(async () => expect(await readTranscript(), JSON.stringify({ traffic, providerPaths }))
                            .toContain('reply from Broker for run-' + run), { timeout: 5000 });
                    }
                    function expectPrompt(message: string, nextMode: string, effort: 'low' | 'high', modelId = 'broker-model') {
                        expect(posts).toContainEqual(expect.objectContaining({
                            mode: nextMode, prompt: { text: message },
                            model: { id: modelId, params: [{ id: PROVIDER_REASONING_EFFORT_OPTION_ID, value: effort }] },
                        }));
                    }
                    const release = Promise.withResolvers<void>();
                    let otherApp: DeviceAccount | undefined;
                    let closeRestartedHome: (() => Promise<void>) | undefined;
                    try {
                        await vi.waitFor(async () => expect((await readMetadata()).ownerEnvelope.v.runtime?.sessionModesV2)
                            .toMatchObject({ availableModes: expect.arrayContaining([expect.objectContaining({ id: 'agent' })]) }));
                        if (options.sessionChoice === 'catalog_unavailable') {
                            await choose('plan', 'low');
                            await sendChoice(firstApp, 'Send with the available catalog');
                            await waitForReply(2);
                            expectPrompt('Send with the available catalog', 'plan', 'low');

                            await choose('agent', 'high', 'broker-model', true);
                            const { resetDynamicModelProbeCacheForTests } = await import(
                                '../../../../../ui/sources/sync/domains/models/dynamicModelProbeCache'
                            );
                            resetDynamicModelProbeCacheForTests();
                            appModelListUnavailable = true;
                            const text = 'Keep this input until the chosen effort can be verified';
                            const localId = randomUUID();
                            const beforeSend = receivedSends.length;
                            const held = await submitChoice(firstApp, text, localId);
                            expect(failedAppModelReads).toBe(1);
                            if (held.ok) await waitForReply(3);
                            expect(posts.slice(2)).toEqual([]);
                            expect(receivedSends).toHaveLength(beforeSend);
                            expect(held).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false });

                            appModelListUnavailable = false;
                            await sendChoice(firstApp, text, localId);
                            await waitForReply(3);
                            expect(posts).toHaveLength(3);
                            expectPrompt(text, 'agent', 'high');
                            expect(receivedSends.at(-1)).toMatchObject({ input: { sessionSelection: { options: {
                                [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'high', updatedAtMs: expect.any(Number) },
                            } } } });
                            const request = receivedSends.at(-1) as { input: { sessionSelection: { options: Record<string, unknown> } } };
                            expect(request.input.sessionSelection.options).not.toHaveProperty('unoffered-option');
                            return;
                        }
                        await choose('plan', 'low');
                        await choose('agent', 'high', 'second-model');
                        heldRecoveryReplies.set('run-2', release.promise);
                        checkAppSelectionSignature = true;
                        checkBrokerSelectionDigest = true;
                        await sendChoice(firstApp, 'Send after two changes');
                        await vi.waitFor(async () => expect(providerPaths, JSON.stringify({
                            traffic, posts, pending: await db.sessionPendingMessage.findMany({
                                where: { sessionId }, select: { deliveryState: true, deliveryFailure: true },
                            }),
                        })).toContain(`/v1/agents/${providerSessionId}/runs/run-2/stream`), { timeout: 5000 });
                        expectPrompt('Send after two changes', 'agent', 'high', 'second-model');
                        expect(checkAppSelectionSignature).toBe(false);
                        expect(checkBrokerSelectionDigest).toBe(false);

                        await choose('plan', 'low');
                        await sendChoice(firstApp, 'Queue a new choice during the reply');
                        expect(posts).toHaveLength(2);
                        await choose('agent', 'high');
                        release.resolve();
                        await waitForReply(3);
                        expectPrompt('Queue a new choice during the reply', 'plan', 'low');
                        await vi.waitFor(async () => expect((await readMetadata()).ownerEnvelope.v.runtime?.sessionModesV2)
                            .toMatchObject({ currentModeId: 'plan' }));
                        await choose('plan', 'low');

                        firstApp.dispose();
                        await device.dispose();
                        device = await restoreDevice(credentials);
                        otherApp = await captureLazyActionAccountContext(device.serverId);
                        const reopened = providerPaths.length;
                        await sendChoice(otherApp, 'Send after reopening the App');
                        await waitForReply(4);
                        expectPrompt('Send after reopening the App', 'plan', 'low');
                        // The reopened App reuses the saved choice after verifying its options against the catalog.
                        expect(providerPaths.slice(reopened)).toEqual([
                            '/v1/models', `/v1/agents/${providerSessionId}/runs`, `/v1/agents/${providerSessionId}/runs/run-4/stream`,
                        ]);

                        otherApp.dispose();
                        await device.dispose();
                        const secondToken = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                        expect(secondToken).not.toBe(token);
                        device = await restoreDevice({ ...credentials, token: secondToken });
                        otherApp = await captureLazyActionAccountContext(device.serverId);
                        await sendChoice(otherApp, 'Send from a second device');
                        await waitForReply(5);
                        expectPrompt('Send from a second device', 'plan', 'low');

                        await publisher.close();
                        sendHome = createAuthenticatedTestApp({ authentication: 'real' });
                        const restarted = startHomeCloudPublisherHost(sendHome, createSessionPublisherPresence());
                        closeRestartedHome = async () => { await restarted.close(); await sendHome.close(); };
                        registerExternalActionRoutes(sendHome, { dispatch: async () => { throw new Error('Cloud must execute from its Home'); } });
                        sessionRoutes(sendHome);
                        sessionPendingRoutes(sendHome);
                        sendHome.addHook('preHandler', async request => {
                            if (request.url === sendPath) receivedSends.push(request.body);
                        });
                        await choose('agent', 'high');
                        await sendChoice(otherApp, 'Send after Home restart');
                        await waitForReply(6);
                        expectPrompt('Send after Home restart', 'agent', 'high');

                        const localId = randomUUID();
                        await choose('plan', 'high', 'unavailable-model');
                        const text = 'Retry this refused message without editing its text';
                        await sendChoice(otherApp, text, localId);
                        await vi.waitFor(async () => expect(await db.sessionPendingMessage.findFirst({
                            where: { sessionId, localId }, select: { deliveryState: true, deliveryFailure: true },
                        })).toMatchObject({
                            deliveryState: 'blocked', deliveryFailure: { code: 'cursor_cloud_model_unavailable' },
                        }));
                        expect(providerPaths.filter(path => path.endsWith('/runs'))).toHaveLength(5);
                        expect(posts).toHaveLength(6);
                        const original = SignedBrokerPressV1Schema.parse(
                            (receivedSends.at(-1) as { brokerPress: unknown }).brokerPress,
                        );
                        const [{ createUiPendingSendNowAction }, { sync }, { storage }, { readDirectPendingDeliveryAction }] = await Promise.all([
                            import('../../../../../ui/sources/sync/ops/actions/pendingSendNow'),
                            import('../../../../../ui/sources/sync/sync'),
                            import('../../../../../ui/sources/sync/domains/state/storage'),
                            import('../../../../../ui/sources/components/sessions/pending/pendingMessageVisualState'),
                        ]);
                        const pressSendNow = createUiPendingSendNowAction(otherApp, async () => {
                            throw new Error('The active Cloud row offers Send now');
                        });
                        await choose('agent', 'low', 'broker-model', true);
                        await sync.fetchPendingMessages(sessionId, otherApp.accountLifetime.scope, undefined, {
                            invalidateSnapshot: true, accountLifetime: otherApp.accountLifetime,
                        });
                        const pending = storage.getState().sessionPending[sessionId]?.messages.find(row => row.localId === localId);
                        if (!pending) throw new Error('The App must see the refused Pending message');
                        expect(pending).toMatchObject({ source: 'server_pending', pendingDeliveryStatus: 'blocked',
                            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance' });
                        expect(readDirectPendingDeliveryAction(pending)).not.toBeNull();
                        const delivery = await pressSendNow({ sessionId, localId, deliveryIntent: 'interrupt_and_send',
                            context: { surface: 'ui', authority: 'present_user', defaultSessionId: sessionId,
                                serverId: otherApp.serverId, expectedAccountId: accountId } });
                        expect(pendingEdits, JSON.stringify(delivery)).toHaveLength(1);
                        await vi.waitFor(async () => {
                            const queued = await db.sessionPendingMessage.findFirst({ where: { sessionId, localId },
                                select: { deliveryState: true, deliveryBlockedReason: true, deliveryFailure: true, requestedAction: true } });
                            expect(posts.slice(6), JSON.stringify({ delivery, queued })).toHaveLength(1);
                        }, { timeout: 5000 });
                        expectPrompt(text, 'agent', 'low');
                        await waitForReply(7);
                        expect(await db.sessionPendingMessage.count({ where: { sessionId, localId } })).toBe(0);
                        const retry = pendingEdits[0] as { brokerPress: unknown; sessionSelection: { options: unknown } };
                        const signed = SignedBrokerPressV1Schema.parse(retry.brokerPress);
                        expect(signed.request.operationId).not.toBe(original.request.operationId);
                        expect(signed.signature).not.toBe(original.signature);
                        expect(retry.sessionSelection.options).toEqual({
                            [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'low', updatedAtMs: expect.any(Number) },
                        });

                        const uncertainId = randomUUID();
                        await sendChoice(otherApp, uncertainChoiceText, uncertainId);
                        await vi.waitFor(async () => expect(await db.sessionPendingMessage.findFirst({
                            where: { sessionId, localId: uncertainId },
                        })).toMatchObject({ deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' }));
                        await sync.fetchPendingMessages(sessionId, otherApp.accountLifetime.scope, undefined, {
                            invalidateSnapshot: true, accountLifetime: otherApp.accountLifetime,
                        });
                        const uncertain = storage.getState().sessionPending[sessionId]?.messages.find(row => row.localId === uncertainId);
                        if (!uncertain) throw new Error('The App must see the uncertain Pending message');
                        expect(readDirectPendingDeliveryAction(uncertain)).toBeNull();
                        expect(posts.filter(post => (post as { prompt: { text: string } }).prompt.text === uncertainChoiceText)).toHaveLength(1);
                        expect(pendingEdits).toHaveLength(1);
                    } finally {
                        release.resolve();
                        firstApp.dispose();
                        otherApp?.dispose();
                        await closeRestartedHome?.();
                        pin.mockRestore();
                    }
                    return;
                }
                if (options?.verifyAllow) {
                    await publisher.close();
                    expect(await db.session.findUnique({ where: { id: sessionId }, select: { active: true } })).toEqual({ active: false });
                    expect(await updateSavedSecretResourceInContext(firstApp, {
                        ...allowed, withdrawHostedWorkerConsent: consent,
                    })).toMatchObject({ ok: true });
                    const reopenedHome = createAuthenticatedTestApp({ authentication: 'real' });
                    const reopenedPublisher = startHomeCloudPublisherHost(reopenedHome, createSessionPublisherPresence());
                    try {
                        registerExternalActionRoutes(reopenedHome, { dispatch: async () => { throw new Error('Cloud must execute from its Home'); } });
                        const reopen = () => reopenedHome.inject({ method: 'POST', url: `/v1/actions/${SESSION_OPEN_ACTION_ID_V1}`, headers, payload: {
                            v: 1, requestId: randomUUID(), input: { sessionId, intent: 'resume' },
                        } });
                        const openWithoutAllow = await reopen();
                        expect.soft(openWithoutAllow.json(), openWithoutAllow.body).toMatchObject({
                            execution: { ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false },
                        });
                        const newSessionId = randomUUID();
                        const newInput = { ...input, creationKey: randomUUID() };
                        const newPress = await prepareInstalledBrokerPress(authority, {
                            brokerId, actionId, sessionId: newSessionId, entries: [successor], proofLifetimeMs, input: newInput,
                        });
                        if (!newPress) throw new Error('Expected the App to sign a fresh Start');
                        const startWithoutAllow = await reopenedHome.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: {
                            v: 1, requestId: newInput.creationKey, input: newInput, brokerPress: newPress.press,
                        } });
                        expect.soft(startWithoutAllow.json(), startWithoutAllow.body).toMatchObject({
                            execution: { ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false },
                        });
                        expect.soft(await db.session.count({ where: { id: newSessionId, accountId } })).toBe(0);
                        await allowCloud(firstApp);
                        const openWithAllow = await reopen();
                        expect(openWithAllow.json(), openWithAllow.body).toMatchObject({ execution: { ok: true, result: { sessionId } } });
                    } finally {
                        firstApp.dispose();
                        await reopenedPublisher.close();
                        await reopenedHome.close();
                    }
                    return;
                }
                const action = SESSION_MESSAGE_SEND_ACTION_ID_V1;
                const message = { sessionId, localId: randomUUID(), message: 'Send once through the Broker' };
                const signedSend = await prepareInstalledBrokerPress(authority, {
                    brokerId, actionId: action, sessionId, entries: [selected], proofLifetimeMs, input: message,
                });
                if (!signedSend) throw new Error('Expected the App to sign the message press');
                const send = (signed: boolean) => app.inject({ method: 'POST', url: `/v1/actions/${action}`, headers, payload: {
                    v: 1, requestId: message.localId, input: message, ...(signed ? { brokerPress: signedSend.press } : {}),
                } });
                const unsigned = await send(false);
                expect(unsigned.json(), unsigned.body).toMatchObject({ execution: { ok: false, errorCode: 'broker_signer_unavailable' } });
                expect(await readHomeCloudDisclosureRefusal({ account: firstApp, ...asked })).toBe(null);
                const sent = await send(true);
                expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true } });
                const replayed = await send(true);
                expect(replayed.json(), replayed.body).toMatchObject({ execution: { ok: true } });
                await vi.waitFor(async () => expect(await readTranscript(), JSON.stringify(traffic)).toContain('reply from Broker for run-2'), { timeout: 5000 });
                expect(posts).toEqual([
                    expect.objectContaining({ prompt: { text: 'Start on the Broker' } }),
                    expect.objectContaining({ prompt: { text: 'Send once through the Broker' } }),
                ]);
                expect(await readTranscript()).not.toContain('cursor-private-boundary-key');

                if (outageOnly) {
                    const recoveryHome = () => {
                        const app = createAuthenticatedTestApp({ authentication: 'real' });
                        const host = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
                        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Cloud must execute from its Home'); } });
                        return { app, host };
                    };
                    let recovering = { app, host: publisher };
                    const click = (actionId: typeof SESSION_OPEN_ACTION_ID_V1 | typeof SESSION_STOP_ACTION_ID_V1) => recovering.app.inject({
                        method: 'POST', url: `/v1/actions/${actionId}`, headers,
                        payload: { v: 1, requestId: randomUUID(),
                            input: actionId === SESSION_OPEN_ACTION_ID_V1 ? { sessionId, intent: 'resume' } : { sessionId },
                        },
                    });
                    async function sendDuringRecovery(message: string) {
                        const input = { sessionId, localId: randomUUID(), message };
                        const job = await prepareInstalledBrokerPress(authority, {
                            brokerId, actionId: action, sessionId, entries: [successor], proofLifetimeMs, input,
                        });
                        if (!job) throw new Error('Expected the App to sign the recovery Send');
                        const reply = await recovering.app.inject({
                            method: 'POST', url: sendPath, headers,
                            payload: { v: 1, requestId: input.localId, input, brokerPress: job.press },
                        });
                        expect(reply.json(), reply.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                        return input.localId;
                    }
                    const sessionTurn = () => db.session.findUnique({
                        where: { id: sessionId }, select: { latestTurnStatus: true, active: true },
                    });
                    const openRecoveredSession = async () => {
                        const opened = await click(SESSION_OPEN_ACTION_ID_V1);
                        expect(opened.json(), opened.body).toMatchObject({ execution: { ok: true, result: { status: 'opened' } } });
                    };
                    try {
                        for (const recoveryAction of ['Send', 'Open', 'Stop', 'Stop again', 'Stop as it finishes'] as const) {
                            const firstPost = posts.length;
                            const runId = `run-${firstPost + 1}`;
                            const streamPath = `/v1/agents/${providerSessionId}/runs/${runId}/stream`;
                            const reads = () => providerPaths.filter(path => path === streamPath).length;
                            const release = Promise.withResolvers<void>();
                            heldRecoveryReplies.set(runId, release.promise);
                            const stopsTwice = recoveryAction === 'Stop again' || recoveryAction === 'Stop as it finishes';
                            const cancelAnswer = Promise.withResolvers<Response>();
                            cancelAnswer.promise.catch(() => undefined);
                            try {
                                const heldMessage = `Held turn before ${recoveryAction}`;
                                const waiting = [`First waiting before ${recoveryAction}`, `Second waiting before ${recoveryAction}`];
                                await sendDuringRecovery(heldMessage);
                                await vi.waitFor(async () => {
                                    expect(reads()).toBe(1);
                                    expect(await sessionTurn()).toEqual({ active: true, latestTurnStatus: 'in_progress' });
                                }, { timeout: 5000 });
                                const waitingIds: string[] = [];
                                for (const message of waiting) waitingIds.push(await sendDuringRecovery(message));
                                const waitingRows = () => db.sessionPendingMessage.count({ where: { sessionId, localId: { in: waitingIds } } });
                                expect(await waitingRows()).toBe(2);

                                const cancels = () => providerPaths.filter(path => path === `/v1/agents/${providerSessionId}/runs/${runId}/cancel`).length;
                                const beforeOutage = failedAttaches;
                                if (stopsTwice) {
                                    // The Stop stays unanswered until the Home has noticed that its reply stream ended.
                                    heldCancel = cancelAnswer.promise;
                                    void click(SESSION_STOP_ACTION_ID_V1);
                                    await vi.waitFor(() => expect(cancels()).toBe(1), { timeout: 5000 });
                                }
                                const brokerClosed = broker.close();
                                await vi.waitFor(async () => {
                                    // The first Stop holds the Session, so nothing reads on by itself.
                                    if (!stopsTwice) {
                                        expect(failedAttaches, `Immediate take-up during the ${recoveryAction} outage`).toBe(beforeOutage + 1);
                                    }
                                    expect(await sessionTurn()).toEqual({ active: false, latestTurnStatus: 'in_progress' });
                                }, { timeout: 5000 });
                                heldCancel = undefined;
                                cancelAnswer.reject(new TypeError('fetch failed'));
                                await brokerClosed;
                                expect(await waitingRows()).toBe(2);
                                expect(posts).toHaveLength(firstPost + 1);

                                if (recoveryAction === 'Send') {
                                    // Both waiting admissions predate this Home process and remain deliverable once their press expires.
                                    await recovering.host.close();
                                    await recovering.app.close();
                                    recovering = recoveryHome();
                                    await vi.waitFor(async () => {
                                        expect(failedAttaches, 'Home startup attempted take-up while the Broker was still away').toBe(beforeOutage + 2);
                                        expect(await sessionTurn()).toEqual({ active: false, latestTurnStatus: 'in_progress' });
                                    }, { timeout: 5000 });
                                }

                                broker = await createBroker();
                                address = await broker.app.listen({ host: '127.0.0.1', port: 0 });
                                if (recoveryAction === 'Send') {
                                    const next = 'Next Send after the Broker returns';
                                    await sendDuringRecovery(next);
                                    waiting.push(next);
                                } else if (recoveryAction === 'Open') {
                                    await openRecoveredSession();
                                } else {
                                    const lostCancels = cancels();
                                    const lateAnswer = Promise.withResolvers<Response>();
                                    if (recoveryAction === 'Stop as it finishes') heldCancel = lateAnswer.promise;
                                    const stopping = click(SESSION_STOP_ACTION_ID_V1);
                                    if (recoveryAction === 'Stop as it finishes') {
                                        await vi.waitFor(() => expect(cancels()).toBe(lostCancels + 1), { timeout: 5000 });
                                        release.resolve();
                                        await vi.waitFor(async () => expect((await sessionTurn())?.latestTurnStatus).toBe('completed'), { timeout: 5000 });
                                        await expect(vi.waitFor(() => expect(posts.length).toBeGreaterThan(firstPost + 1), { timeout: 1000 }),
                                            'A Stop sends nothing that still waits').rejects.toThrow();
                                        heldCancel = undefined;
                                        lateAnswer.resolve(Response.json({ id: runId }));
                                    }
                                    const stopped = await stopping;
                                    expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                                    expect(cancels()).toBe(lostCancels + 1);
                                    const repeated = await click(SESSION_STOP_ACTION_ID_V1);
                                    expect(repeated.json(), repeated.body).toMatchObject({ execution: { ok: true, result: {
                                        stopped: false, stopOutcome: { status: 'already_stopped' },
                                    } } });
                                    expect(cancels()).toBe(lostCancels + 1);
                                    expect(await waitingRows()).toBe(2);
                                    // The explicit Stop holds Pending until the person resumes the Session.
                                    release.resolve();
                                    await openRecoveredSession();
                                }
                                await vi.waitFor(() => expect(reads()).toBe(2), { timeout: 5000 });
                                if (recoveryAction === 'Send') brokerOffsetMs = proofLifetimeMs;
                                release.resolve();
                                await vi.waitFor(async () => {
                                    expect(posts.slice(firstPost)).toEqual([heldMessage, ...waiting].map(text =>
                                        expect.objectContaining({ prompt: { text } })));
                                    expect(await readTranscript()).toContain(`reply from Broker for run-${firstPost + waiting.length + 1}`);
                                    expect(await waitingRows()).toBe(0);
                                    expect((await sessionTurn())?.latestTurnStatus).not.toBe('in_progress');
                                }, { timeout: 5000 });
                            } finally {
                                release.resolve();
                                heldRecoveryReplies.delete(runId);
                                brokerOffsetMs = 0;
                                heldCancel = undefined;
                                cancelAnswer.reject(new TypeError('fetch failed'));
                            }
                        }

                        // The vendor finishes, but its live reply never says so. The Home then reads the answer by itself.
                        const quietRun = `run-${posts.length + 1}`;
                        heldRecoveryReplies.set(quietRun, new Promise(() => undefined));
                        await sendDuringRecovery('A reply that only a reading finds');
                        await vi.waitFor(async () => expect(await sessionTurn()).toEqual({ active: true, latestTurnStatus: 'in_progress' }), { timeout: 5000 });
                        finishedWithoutStream = quietRun;
                        await vi.waitFor(async () => {
                            expect(await readTranscript()).toContain(`reply from Broker for ${quietRun}`);
                            expect((await sessionTurn())?.latestTurnStatus).toBe('completed');
                        }, { timeout: 25_000 });

                        const slowSessionId = randomUUID();
                        const slowInput = { ...input, creationKey: randomUUID(), initialInput: { text: slowStartPrompt } };
                        const slowStart = await prepareInstalledBrokerPress(authority, {
                            brokerId, actionId, sessionId: slowSessionId, entries: [successor], proofLifetimeMs, input: slowInput,
                        });
                        if (!slowStart) throw new Error('Expected the App to sign the slow Start');
                        const slowStarted = await recovering.app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: {
                            v: 1, requestId: slowInput.creationKey, input: slowInput, brokerPress: slowStart.press,
                        } });
                        expect(slowStarted.json(), slowStarted.body).toMatchObject({ execution: { ok: true } });
                        await vi.waitFor(() => expect(slowStartReached).toBe(true), { timeout: 5000 });
                        const lostStop = recovering.app.inject({ method: 'POST', url: `/v1/actions/${SESSION_STOP_ACTION_ID_V1}`, headers, payload: {
                            v: 1, requestId: randomUUID(), input: { sessionId: slowSessionId },
                        } });
                        await vi.waitFor(() => expect(brokerStopReplies).toContainEqual({ ok: true, result: { status: 'notRunning' } }), { timeout: 5000 });
                        const closed = broker.close();
                        // The vendor may have the message, so this Stop must not claim that the work ended.
                        expect((await lostStop).json()).not.toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                        releaseFirstReceipt.resolve();
                        await closed;
                        broker = await createBroker();
                    } finally {
                        await recovering.host.close();
                        await recovering.app.close();
                    }

                    return;
                }

                firstApp.dispose();
                await device.dispose();
                const secondToken = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                expect(secondToken).not.toBe(token);
                device = await restoreDevice({ ...credentials, token: secondToken });
                const secondApp = await captureLazyActionAccountContext(device.serverId);
                try {
                    const list = await secondApp.request(homeDomainActionPathForMethod(SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1, 'POST'), {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ purpose: consent.purpose, ...asked }),
                    });
                    expect(list.status, await list.clone().text()).toBe(200);
                    expect(await list.json()).toMatchObject({
                        cloudSelection: 'ready', resources: [expect.objectContaining(allowed)],
                    });
                    expect(await updateSavedSecretResourceInContext(secondApp, {
                        ...allowed, withdrawHostedWorkerConsent: consent,
                    })).toMatchObject({ ok: true });
                } finally {
                    secondApp.dispose();
                }
                await device.dispose();

                device = await restoreDevice(credentials);
                const resumedApp = await captureLazyActionAccountContext(device.serverId);
                try {
                    const refusedDraft = { sessionId, localId: randomUUID(), message: 'Draft after another device withdrew Allow' };
                    const beforeDraft = receivedSends.length;
                    const refusal = await readHomeCloudDisclosureRefusal({ account: resumedApp, ...asked });
                    if (!refusal) {
                        const attempted = await prepareInstalledBrokerPress(authority, {
                            brokerId, actionId: action, sessionId, entries: [selected], proofLifetimeMs, input: refusedDraft,
                        });
                        if (!attempted) throw new Error('Expected to sign with the retained entry');
                        await app.inject({ method: 'POST', url: sendPath, headers, payload: {
                            v: 1, requestId: refusedDraft.localId, input: refusedDraft, brokerPress: attempted.press,
                        } });
                    }
                    expect(refusal).toMatchObject({ errorCode: 'cloud_credential_missing', effectAttempted: false });
                    expect(receivedSends).toHaveLength(beforeDraft);
                    expect(await db.sessionPendingMessage.count({ where: { sessionId, localId: refusedDraft.localId } })).toBe(0);
                    expect(posts).toHaveLength(2);
                    await allowCloud(resumedApp);
                    expect(await readHomeCloudDisclosureRefusal({ account: resumedApp, ...asked })).toBe(null);
                } finally {
                    resumedApp.dispose();
                    await device.dispose();
                    device = undefined;
                }

                const retriedStart = await prepareInstalledBrokerPress(authority, {
                    brokerId, actionId, sessionId, entries: [selected], proofLifetimeMs, input,
                });
                if (!retriedStart) throw new Error('Expected the App to sign again for the same Session');
                const rejoined = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: {
                    v: 1, requestId: randomUUID(), input, brokerPress: retriedStart.press,
                } });
                expect.soft(rejoined.json(), rejoined.body).toMatchObject({ execution: { ok: true, result: { sessionId, disposition: 'rejoined' } } });
                expect(posts).toHaveLength(2);

                const next = { sessionId, localId: randomUUID(), message: 'A turn that outlives Home' };
                const signedNext = await prepareInstalledBrokerPress(authority, {
                    brokerId, actionId: action, sessionId, entries: [successor], proofLifetimeMs, input: next,
                });
                if (!signedNext) throw new Error('Expected the App to sign the message before restart');
                const nextRequest = { method: 'POST' as const, url: `/v1/actions/${action}`, headers, payload: {
                    v: 1, requestId: next.localId, input: next, brokerPress: signedNext.press,
                } };
                const nextAccepted = await app.inject(nextRequest);
                expect(nextAccepted.json(), nextAccepted.body).toMatchObject({ execution: { ok: true, result: { status: 'accepted' } } });
                const livePath = `/v1/agents/${providerSessionId}/runs/run-3/stream`;
                const liveReads = () => providerPaths.filter(path => path === livePath).length;
                await vi.waitFor(async () => {
                    const session = await db.session.findUnique({ where: { id: sessionId }, select: { latestTurnStatus: true, active: true } });
                    const pending = await db.sessionPendingMessage.findMany({ where: { sessionId }, select: { localId: true, deliveryBlockedReason: true } });
                    expect(liveReads(), JSON.stringify({ providerPaths, traffic, observations, session, pending })).toBe(1);
                    expect(session).toMatchObject({ latestTurnStatus: 'in_progress' });
                }, { timeout: 15_000 });
                // Break the Home's live response while the vendor still owns this turn.
                disconnectStartedReply.abort();
                await vi.waitFor(async () => {
                    expect(liveReads()).toBe(2);
                    expect(await db.session.findUnique({ where: { id: sessionId }, select: { latestTurnStatus: true, active: true } }))
                        .toEqual({ latestTurnStatus: 'in_progress', active: true });
                }, { timeout: 5000 });
                expect(posts).toHaveLength(3);

                await publisher.close();
                expect(providerPaths.filter(path => path.endsWith('/cancel'))).toHaveLength(0);
                await closeBroker();
                broker = await createBroker();
                address = await broker.app.listen({ host: '127.0.0.1', port: 0 });

                const reopened = createAuthenticatedTestApp({ authentication: 'real' });
                const resumed = startHomeCloudPublisherHost(reopened, createSessionPublisherPresence());
                try {
                    registerExternalActionRoutes(reopened, { dispatch: async () => { throw new Error('Cloud must execute from its Home'); } });
                    sessionPendingRoutes(reopened);
                    await vi.waitFor(() => expect(liveReads()).toBe(3), { timeout: 5000 });
                    expect((await reopened.inject(nextRequest)).json()).toMatchObject({ execution: { ok: true } });

                    async function queueRequest(message: string) {
                        const queued = { sessionId, localId: randomUUID(), message };
                        const job = await prepareInstalledBrokerPress(authority, {
                            brokerId, actionId: action, sessionId, entries: [selected], proofLifetimeMs, input: queued,
                        });
                        if (!job) throw new Error('Expected the App to sign the queued Send');
                        return { method: 'POST' as const, url: `/v1/actions/${action}`, headers, payload: {
                            v: 1, requestId: queued.localId, input: queued, brokerPress: job.press,
                        } };
                    }

                    const expired = await queueRequest('An expired press must stay outside the transcript');
                    brokerOffsetMs = proofLifetimeMs;
                    const refused = await reopened.inject(expired);
                    expect.soft(refused.json(), refused.body).toMatchObject({
                        execution: { ok: false, errorCode: 'broker_operation_unavailable' },
                    });
                    expect.soft(await db.sessionPendingMessage.count({
                        where: { sessionId, localId: expired.payload.input.localId },
                    })).toBe(0);
                    brokerOffsetMs = 0;

                    const queued = await queueRequest('A Send waiting behind the held reply');
                    expect((await reopened.inject(queued)).json()).toMatchObject({ execution: { ok: true } });
                    expect(posts).toHaveLength(3);

                    const { localId } = queued.payload.input;
                    const pendingWhere = { sessionId_localId: { sessionId, localId } };
                    const original = await db.sessionPendingMessage.findUniqueOrThrow({ where: pendingWhere });
                    expect.soft(original.requesterBootstrap).toMatchObject({
                        brokerSendAdmission: { operationId: queued.payload.brokerPress.request.operationId },
                    });
                    expect.soft(Object.hasOwn(original.requesterBootstrap ?? {}, 'brokerJob')).toBe(false);

                    if (original.content.t !== 'plain') throw new Error('Expected the Home’s readable waiting message');
                    const { OutgoingUserTextRecordSchema } = await import('../../../../../ui/sources/sync/domains/messages/outgoingUserMessage');
                    const rawRecord = OutgoingUserTextRecordSchema.parse(original.content.v);
                    const editedText = 'Edited while the previous reply is held';
                    const editPress = await prepareInstalledBrokerPress(authority, {
                        brokerId, actionId: action, sessionId, entries: [selected], proofLifetimeMs,
                        input: { sessionId, localId, message: editedText },
                    });
                    if (!editPress) throw new Error('Expected the installed Account to sign the edited Send');
                    const edited = await reopened.inject({
                        method: 'PATCH', url: `/v2/sessions/${sessionId}/pending/${localId}`, headers,
                        payload: {
                            content: { t: 'plain', v: { ...rawRecord, content: { type: 'text', text: editedText } } },
                            brokerPress: editPress.press,
                        },
                    });
                    expect(edited.statusCode, edited.body).toBe(200);
                    expect(edited.json()).toMatchObject({ ok: true, localId });
                    const updated = await db.sessionPendingMessage.findUniqueOrThrow({ where: pendingWhere });
                    expect.soft(updated.id).toBe(original.id);
                    expect.soft(updated.requesterBootstrap).toHaveProperty('brokerSendAdmission.operationId', editPress.press.request.operationId);
                    expect.soft(Object.hasOwn(updated.requesterBootstrap ?? {}, 'brokerJob')).toBe(false);

                    brokerOffsetMs = proofLifetimeMs;
                    releaseThirdReply.resolve();
                    await vi.waitFor(() => expect(posts).toEqual([
                        expect.objectContaining({ prompt: { text: 'Start on the Broker' } }),
                        expect.objectContaining({ prompt: { text: 'Send once through the Broker' } }),
                        expect.objectContaining({ prompt: { text: 'A turn that outlives Home' } }),
                        expect.objectContaining({ prompt: { text: editedText } }),
                    ]), { timeout: 5000 });
                    const editedRunStream = `/v1/agents/${providerSessionId}/runs/run-4/stream`;
                    brokerOffsetMs = 0;
                    await vi.waitFor(async () => {
                        expect(providerPaths).toContain(editedRunStream);
                        const running = await db.session.findUnique({
                            where: { id: sessionId }, select: { latestTurnStatus: true, active: true },
                        });
                        expect(running).toEqual({ latestTurnStatus: 'in_progress', active: true });
                    }, { timeout: 5000 });
                    expect(await readTranscript()).not.toContain(expired.payload.input.message);
                } finally {
                    brokerOffsetMs = 0;
                    releaseThirdReply.resolve();
                    await resumed.close();
                    await reopened.close();
                }

                async function withdrawEntry() {
                    const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                        brokerId, entry: selected, proofLifetimeMs, wrappingKey,
                    });
                    if (!withdrawal) throw new Error('Expected the App to sign the withdrawal');
                    const withdrawn = await app.inject({
                        method: 'POST', url: HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, headers, payload: withdrawal,
                    });
                    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                }

                // Stop can arrive before this Home has recovered an inactive publisher.
                const stopHome = createAuthenticatedTestApp({ authentication: 'real' });
                const recovery = createHomeCloudPublisherHost({
                    presence: createSessionPublisherPresence(),
                    operations: { host: { logger: { debug() {}, warn() {}, infoFile() {} },
                        classifyRuntimeIssue() { throw new Error('Unexpected provider failure'); } } },
                    classifyTurnFailure() { throw new Error('Unexpected turn failure'); },
                    logSink: { write() {} },
                    reportCleanupFailure(error) { throw error; },
                });
                stopHome.openHomeCloudPublisher = recovery.openPublisher;
                stopHome.stopHomeCloudPublisher = recovery.stopPublisher;
                try {
                    registerExternalActionRoutes(stopHome, { dispatch: async () => { throw new Error('Cloud must execute from its Home'); } });
                    const stopped = await stopHome.inject({ method: 'POST', url: `/v1/actions/${SESSION_STOP_ACTION_ID_V1}`, headers, payload: {
                        v: 1, requestId: randomUUID(), input: { sessionId },
                    } });
                    expect(stopped.json(), stopped.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    expect(providerPaths.filter(path => path.endsWith('/cancel'))).toEqual([`/v1/agents/${providerSessionId}/runs/run-4/cancel`]);

                    async function startForStop(text: string) {
                        const newSessionId = randomUUID();
                        const startInput = { ...input, creationKey: randomUUID(), initialInput: { text } };
                        const signed = await prepareInstalledBrokerPress(authority, {
                            brokerId, actionId, sessionId: newSessionId, entries: [selected], proofLifetimeMs, input: startInput,
                        });
                        if (!signed) throw new Error('Expected the App to sign the Session press');
                        const started = await stopHome.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers, payload: {
                            v: 1, requestId: randomUUID(), input: startInput, brokerPress: signed.press,
                        } });
                        expect(started.json(), started.body).toMatchObject({ execution: { ok: true, result: { sessionId: newSessionId } } });
                        return { startOperationId: signed.press.request.operationId, sessionId: newSessionId };
                    }

                    const stop = (sessionId: string) => stopHome.inject({ method: 'POST', url: `/v1/actions/${SESSION_STOP_ACTION_ID_V1}`, headers, payload: {
                        v: 1, requestId: randomUUID(), input: { sessionId },
                    } });

                    const slow = await startForStop(slowStartPrompt);
                    await vi.waitFor(() => expect(slowStartReached, JSON.stringify({ traffic, providerPaths, observations })).toBe(true), { timeout: 5000 });
                    const beforeSlowStop = brokerStopReplies.length;
                    const stopping = stop(slow.sessionId);
                    try {
                        await vi.waitFor(() => expect(brokerStopReplies.slice(beforeSlowStop)).toEqual([
                            { ok: true, result: { status: 'notRunning' } },
                        ]), { timeout: 5000 });
                        releaseFirstReceipt.resolve();
                        const response = await stopping;
                        expect(response.json(), response.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                        // The first try finds nothing to cancel; Stop tries again once the turn has started.
                        expect(brokerStopReplies.slice(beforeSlowStop)).toEqual([{ ok: true, result: { status: 'notRunning' } }, { ok: true, result: {
                            status: 'requested', turnId: startTurnId, providerStopAccepted: true,
                        } }]);
                    } finally {
                        releaseFirstReceipt.resolve();
                        await stopping;
                    }

                    await vi.waitFor(() => expect(providerPaths).toContain(
                        `/v1/agents/${providerSessionId}/runs/run-51/cancel`,
                    ), { timeout: 5000 });

                    const followUp = await startForStop(followUpStartPrompt);
                    await vi.waitFor(async () => {
                        expect(await db.session.findUnique({
                            where: { id: followUp.sessionId }, select: { latestTurnStatus: true, active: true },
                        })).toEqual({ latestTurnStatus: 'completed', active: true });
                    }, { timeout: 5000 });
                    const followUpMessage = { sessionId: followUp.sessionId, localId: randomUUID(), message: followUpPrompt };
                    const followUpPress = await prepareInstalledBrokerPress(authority, {
                        brokerId, actionId: action, sessionId: followUp.sessionId, entries: [selected], proofLifetimeMs, input: followUpMessage,
                    });
                    if (!followUpPress) throw new Error('Expected the App to sign the follow-up');
                    const sendingFollowUp = stopHome.inject({ method: 'POST', url: `/v1/actions/${action}`, headers, payload: {
                        v: 1, requestId: followUpMessage.localId, input: followUpMessage, brokerPress: followUpPress.press,
                    } });
                    try {
                        await vi.waitFor(() => Promise.race([
                            followUpReceived.promise,
                            sendingFollowUp.then(response => { throw new Error(response.body); }),
                        ]), { timeout: 5000 });
                        const stoppingFollowUp = stop(followUp.sessionId);
                        try {
                            await vi.waitFor(() => expect(brokerStopRequests).toContain(followUp.sessionId), { timeout: 5000 });
                            // Hold the vendor receipt while the Stop reaches the Broker.
                            await Promise.race([stoppingFollowUp, new Promise(resolve => setTimeout(resolve, 250))]);
                            releaseFollowUpReceipt.resolve();
                            const response = await stoppingFollowUp;
                            expect(response.json(), response.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                            expect(providerPaths.filter(path => path === `/v1/agents/${providerSessionId}/runs/run-54/cancel`)).toHaveLength(1);
                        } finally {
                            releaseFollowUpReceipt.resolve();
                            await stoppingFollowUp;
                        }
                    } finally {
                        releaseFollowUpReceipt.resolve();
                        await sendingFollowUp;
                    }

                    const idle = await startForStop(followUpStartPrompt);
                    await vi.waitFor(async () => {
                        expect(await db.session.findUnique({
                            where: { id: idle.sessionId }, select: { latestTurnStatus: true, active: true },
                        })).toEqual({ latestTurnStatus: 'completed', active: true });
                    }, { timeout: 5000 });

                    const live = await startForStop(withdrawnStartPrompt);
                    await vi.waitFor(async () => {
                        const receipt = await storage.database.query('SELECT result FROM broker_operation WHERE operation_id = $1', [live.startOperationId]);
                        expect(receipt.rows).toEqual([expect.objectContaining({ result: expect.objectContaining({ ok: true }) })]);
                        const session = await db.session.findUnique({
                            where: { id: live.sessionId }, select: { latestTurnStatus: true, active: true },
                        });
                        expect(session).toEqual({ latestTurnStatus: 'in_progress', active: true });
                    }, { timeout: 5000 });
                    expect(startTurnId).toBeDefined();
                    const peerHeaders = await shareCloudCredentialWithPeer(successor);
                    const beforePeerRequests = providerPaths.length;
                    const beforePeerStops = brokerStopRequests.length;
                    for (const actionId of [SESSION_OPEN_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1] as const) {
                        const denied = await stopHome.inject({
                            method: 'POST', url: `/v1/actions/${actionId}`, headers: peerHeaders,
                            payload: { v: 1, requestId: randomUUID(), input: {
                                sessionId: live.sessionId, ...(actionId === SESSION_OPEN_ACTION_ID_V1 ? { intent: 'resume' } : {}),
                            } },
                        });
                        expect(denied.json(), denied.body).toMatchObject({ execution: { ok: false } });
                    }
                    expect(providerPaths).toHaveLength(beforePeerRequests);
                    expect(brokerStopRequests).toHaveLength(beforePeerStops);
                    const directStop = (submissionToken: string, sessionId: string) => broker.app.inject({
                        method: 'POST', url: BROKER_SESSIONS_PATH, headers: { authorization: `Bearer ${submissionToken}` },
                        payload: { kind: 'stop', startOperationId: live.startOperationId, sessionId, turnId: startTurnId },
                    });
                    const foreign = await directStop(foreignSubmitToken, live.sessionId);
                    expect(foreign.statusCode).toBe(403);
                    expect(foreign.json(), foreign.body).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    const wrongSession = await directStop(submitToken, randomUUID());
                    expect(wrongSession.statusCode).toBe(403);
                    expect(wrongSession.json(), wrongSession.body).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    const machineId = randomUUID();
                    const installationId = randomUUID();
                    const runId = randomUUID();
                    const invocationRecordId = randomUUID();
                    await db.machine.create({ data: { id: machineId, accountId, metadata: '{}', installationId } });
                    await db.automationRun.create({ data: {
                        id: runId, accountId, linkedAccountId: accountId, originKind: 'direct', causeKind: null, originSessionId: live.sessionId,
                        state: 'running', scheduledAt: new Date(), dueAt: new Date(), claimedByMachineId: machineId,
                        leaseExpiresAt: new Date(Date.now() + 60_000),
                        workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}',
                        assignments: { create: { machineId, admittedMachineInstallationId: installationId, priority: 0 } },
                        workflowInvocations: { create: { id: invocationRecordId, sequence: 0n, memberOrdinal: 0n,
                            lifecycle: 'running', contentEnvelope: '{}' } },
                    } });
                    const workflow = {
                        runId, accountId, machineId, installationId,
                        authentication: { authority: 'account_automation' as const, authenticationEvidence: undefined, env: process.env },
                        openPublisher: recovery.openPublisher, cancelTurn: recovery.cancelAdmittedTurn,
                        reportPublicationFailure(error: unknown) { throw error; },
                    };
                    expect(await sendWorkflowHomeOriginInput(workflow)).toEqual({ kind: 'home', sessionId: live.sessionId });
                    const pendingBefore = await db.sessionPendingMessage.count({ where: { sessionId: live.sessionId } });
                    expect.soft(await sendWorkflowHomeOriginInput({
                        ...workflow, input: { invocationRecordId, text: 'Workflow follow-up' },
                    })).toEqual({ kind: 'refused', code: 'broker_signer_unavailable' });
                    expect.soft(await db.sessionPendingMessage.count({ where: { sessionId: live.sessionId } })).toBe(pendingBefore);

                    const waiting = { sessionId: idle.sessionId, localId: randomUUID(), message: 'A waiting message' };
                    const waitingJob = await prepareInstalledBrokerPress(authority, {
                        brokerId, actionId: action, sessionId: idle.sessionId, entries: [selected], proofLifetimeMs, input: waiting,
                    });
                    if (!waitingJob) throw new Error('Expected the App to sign the waiting message');
                    const submit = (payload: Record<string, unknown>) => broker.app.inject({
                        method: 'POST', url: BROKER_SESSIONS_PATH, headers: { authorization: `Bearer ${submitToken}` },
                        payload: { startOperationId: idle.startOperationId, sessionId: idle.sessionId, ...payload },
                    });
                    const admitted = await submit({ kind: 'admit-send', job: waitingJob });
                    expect(admitted.json(), admitted.body).toMatchObject({ ok: true });
                    await withdrawEntry();
                    const beforeWaitingSend = providerPaths.length;
                    const dispatch = await submit({
                        kind: 'send', admission: admitted.json().result, localId: waiting.localId, message: waiting.message, turnId: randomUUID(),
                    });
                    expect.soft(dispatch.json(), dispatch.body).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    expect.soft(providerPaths).toHaveLength(beforeWaitingSend);
                    const beforeWithdrawnStop = brokerStopReplies.length;
                    const response = await stop(live.sessionId);
                    expect(response.json(), response.body).toMatchObject({ execution: { ok: true, result: { stopped: true } } });
                    expect(brokerStopReplies.slice(beforeWithdrawnStop)).toEqual([{ ok: true, result: {
                        status: 'requested', turnId: startTurnId, providerStopAccepted: true,
                    } }]);
                    expect(providerPaths.filter(path => path.endsWith('/cancel'))).toEqual([
                        `/v1/agents/${providerSessionId}/runs/run-4/cancel`,
                        `/v1/agents/${providerSessionId}/runs/run-51/cancel`,
                        `/v1/agents/${providerSessionId}/runs/run-54/cancel`,
                        `/v1/agents/${providerSessionId}/runs/run-52/cancel`,
                    ]);
                } finally {
                    await recovery.close();
                    await stopHome.close();
                }

                const attach = (submissionToken: string) => broker.app.inject({
                    method: 'POST', url: BROKER_SESSIONS_PATH, headers: { authorization: `Bearer ${submissionToken}` },
                    payload: { kind: 'attach', startOperationId: signedStart.press.request.operationId, sessionId },
                });
                const beforeRefusals = providerPaths.length;
                const foreignAttach = await attach(foreignSubmitToken);
                expect(foreignAttach.statusCode, foreignAttach.body).toBe(403);
                expect(foreignAttach.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                const withdrawnAttach = await attach(submitToken);
                expect(withdrawnAttach.json(), withdrawnAttach.body).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                const modelJob = await prepareInstalledBrokerPress(authority, {
                    brokerId, actionId: AGENT_MODELS_LIST_ACTION_ID_V1, entries: [selected], proofLifetimeMs, input: modelInput,
                });
                if (!modelJob) throw new Error('Expected a new model-list press');
                const refusedModel = await app.inject({
                    method: 'POST', url: `/v1/actions/${AGENT_MODELS_LIST_ACTION_ID_V1}`, headers,
                    payload: { v: 1, requestId: randomUUID(), input: modelInput, brokerPress: modelJob.press },
                });
                expect(refusedModel.json(), refusedModel.body).toMatchObject({ execution: { ok: false, errorCode: 'broker_credential_withdrawn' } });
                const lateMessage = { sessionId, localId: randomUUID(), message: 'A new Send after credential withdrawal' };
                const lateJob = await prepareInstalledBrokerPress(authority, {
                    brokerId, actionId: action, sessionId, entries: [selected], proofLifetimeMs, input: lateMessage,
                });
                if (!lateJob) throw new Error('Expected a new Send press');
                const refusedSend = await app.inject({ method: 'POST', url: `/v1/actions/${action}`, headers, payload: {
                    v: 1, requestId: lateMessage.localId, input: lateMessage, brokerPress: lateJob.press,
                } });
                expect(refusedSend.json(), refusedSend.body).toMatchObject({ execution: { ok: false, errorCode: 'broker_credential_withdrawn' } });
                expect(await db.sessionPendingMessage.count({ where: { sessionId, localId: lateMessage.localId } })).toBe(0);
                expect(providerPaths).toHaveLength(beforeRefusals);
            } finally {
                releaseFirstReceipt.resolve();
                releaseThirdReply.resolve();
                await device?.dispose();
                releaseStartReceipt.resolve();
                await publisher.close();
                databaseTiming?.mockRestore();
                clock.mockRestore();
                relay.mockRestore();
                await app.close();
                await closeBroker();
            }
        } finally {
            await storage.close();
        }
    } finally {
        await home.close();
    }
}
