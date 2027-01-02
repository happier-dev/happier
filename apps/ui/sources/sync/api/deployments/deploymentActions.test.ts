import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationListV2RequestSchema, ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { readDeploymentActionOperationRequestIdV1, DeploymentTargetLinkCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { Platform } from 'react-native';
import { reconcileActionOperationsOnce } from '@/sync/domains/actionOperations/actionOperationRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionExecutionAuthorizationRequestV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DeploymentActionInputSchemasV1, DeploymentActionOutputSchemasV1, DeploymentCancelTransitionInputV1Schema, DeploymentEnvironmentCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { type ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createHomeGovernanceHarness, createAccountTokenForTests, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createLegacyAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createBrokerEffectSigningInputV1, SignedPrivateBrokerEffectV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { privateDeploymentEnrollmentKey, privateDeploymentEnrollments } from './privateDeploymentEnrollment';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { bindPresentUserActionConfirmation } from '@/sync/ops/actions/presentUserConfirmation';
import { admitPresentUserConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { DeploymentHostedTelemetrySetStorageInputV1Schema, type DeploymentHostedTelemetrySetStorageInputV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { createUiActionAutomationPortV1 } from '@/sync/ops/actions/actionAutomations';
import { formatSavedSecretCatalogReferenceV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { prepareInstalledBrokerEntry, signInstalledDeploymentTargetClaim } from '@/sync/ops/actions/actionAccountAutomationArming';
import { plainInstalledBrokerSignerKey } from '@/sync/ops/actions/plainInstalledBrokerSigner';
import { removeDeviceLocalStorageString } from '@/auth/storage/deviceLocalStorage';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { projectHostedDeploymentOperationV1, projectHostedDeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { randomUUID } from '@/platform/randomUUID';
import { prepareInstalledBrokerPersonPermissions } from '@/sync/ops/actions/actionBrokerSchedulePermission';
import { BrokerPersonJobV1Schema, createBrokerPersonPressSigningInputV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { teamCredentialDirectMaterialPathV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import * as appConfig from '@/sync/runtime/appConfig';

// Only authenticated Home HTTP, daemon transport and device credential IO are replaced.
vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const homes = createHomeGovernanceHarness();
const initialPlatform = Platform.OS;
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createUiDeploymentActionDeps } = await import('./deploymentActions');
const { prepareCatalogAppPublish } = await import('@/sync/ops/actions/deploymentPublishActions');
let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
let operationSocketBoundary: ReturnType<typeof installDisconnectedServerSocketBoundary> | undefined;
let serverId: string;
const content = { contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1 };
const uiHost = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };

async function seedDeploymentTransportHome() {
    serverId = await homes.addHome({ name: 'Deployment transport', serverUrl: 'https://deployment-transport.test',
        serverIdentityId: 'srv_deployment_transport', accountId: 'owner', currentAccount: true, active: false });
    account = await captureLazyActionAccountContext(serverId);
}

beforeEach(async () => {
    installDisconnectedServerSocketBoundary();
    installHomeGovernanceBoundaries(homes);
    await homes.reset();
    await seedDeploymentTransportHome();
});
afterEach(async () => { operationSocketBoundary?.dispose(); operationSocketBoundary = undefined;
    account?.dispose(); account = null; await homes.reset();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: initialPlatform }); });

function requireAccount() {
    if (!account) throw new Error('Expected captured Account');
    return account;
}

it.each(['plain', 'e2ee'] as const)('creates a zero-Machine Environment through Home on a %s Account', async encryptionMode => {
    account?.dispose();
    const secret = encryptionMode === 'e2ee' ? new Uint8Array(32).fill(27) : undefined;
    serverId = await homes.addHome({ name: 'Hosted creation', serverUrl: 'https://hosted-creation.test',
        serverIdentityId: 'srv_hosted_creation', accountId: 'owner', currentAccount: true, active: false, accountEncryptionMode: encryptionMode,
        ...(secret ? { credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url') } } : {}) });
    if (secret) homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
        body: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
    });
    account = await captureLazyActionAccountContext(serverId);
    const writer = requireAccount();
    const input = { serverId, controllerMachineId: null, projectSourceId: 'hosted-project-source', name: 'Staging', requestKey: 'hosted-create',
        purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers',
        definition: { from: 'repository', ref: 'staging' } };
    const path = '/v1/deployments/environments';
    const result = { ok: true, environmentId: 'hosted-env', projectSourceId: input.projectSourceId, revision: 1 };
    homes.answer(serverId, `POST ${path}`, { select: payload => {
        expect(payload).toEqual({ ...input, serverId: writer.serverIdentityId, requestKey: 'hosted-create' });
        return { body: result };
    } });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const created = await createDefaultActionExecutor().executeConfirmed('deployments.environments.create', input, {
        ...uiHost, serverId, expectedAccountId: writer.accountId, actionRequestId: 'hosted-create',
    });
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result });
    expect(homes.requestsFor(path)).toHaveLength(1);
    expect(homes.requestsFor('/v1/artifacts')).toHaveLength(0);
});

it('uses the Environment telemetry Action on a collectorless Environment and carries the plan refusal back', async () => {
    const writer = requireAccount();
    const { DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1: kind } = await import('@happier-dev/protocol/artifacts/deploymentArtifactKindsV1');
    const body = JSON.stringify({ name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [] });
    const stored = await writer.createArtifactDocument({ header: { kind, title: 'Production' }, body });
    const input = { serverId, environmentId: 'hosted-env', expectedRevision: 1, hostedEvents: true };
    const environmentPath = '/v1/deployments/environments/hosted-env';
    homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: input.environmentId,
            contentArtifactId: stored.artifactId, contentHeaderVersion: stored.revision.headerVersion,
            contentBodyVersion: stored.revision.bodyVersion }), targetLinks: [],
    } });
    homes.answer(serverId, `POST ${environmentPath}/telemetry`, { status: 403, body: { ok: false, error: 'hosted_analytics_not_included' } });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const result = await createDefaultActionExecutor().executeConfirmed(actionId, input, {
        ...uiHost, serverId, expectedAccountId: writer.accountId, actionRequestId: 'hosted-analytics-refusal',
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'hosted_analytics_not_included' });
});

it('refuses to save a hosted variable whose Saved Secret has no Broker entry', async ({ onTestFinished }) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    account?.dispose();
    const homeId = 'srv_hosted_variable_broker';
    const homeOrigin = 'https://hosted-variable-broker.test';
    const accountId = 'owner';
    serverId = await homes.addHome({ name: 'Installed Broker variables', serverUrl: homeOrigin, serverIdentityId: homeId,
        accountId, currentAccount: true, active: false, accountEncryptionMode: 'plain' });
    account = await captureLazyActionAccountContext(serverId);
    const writer = requireAccount();
    const signerKey = await plainInstalledBrokerSignerKey(homeId, accountId);
    const { publicKey, secretKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(17));
    secretKey.fill(0);
    const wrappingKey = { keyId: 'broker-key', publicKey: encodeBase64(publicKey, 'base64url') };
    const brokerId = 'variable-broker';
    const pin = { v: 1 as const, homeOrigin, homeId, brokerId, wrappingKey, proofLifetimeMs: 55_000,
        callbackUrl: 'https://broker.example.test/v1/broker/oauth/callback',
        appCallbackUrl: 'https://app.example.test/oauth/connected-account/callback' };
    const config = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...appConfig.loadAppConfig(), happierCloudBrokerPin: pin });
    onTestFinished(async () => { config.mockRestore(); await removeDeviceLocalStorageString(signerKey); });

    const hostedCredential = { resourceId: 'target-token', resourceRevision: 1 };
    const authority = { homeId, accountId, encryptionMode: 'plain' as const, credentials: writer.credentials,
        isCurrent: () => writer.accountLifetime.isCurrent() };
    const prepared = await prepareInstalledBrokerEntry(authority, {
        brokerId, wrappingKey, secret: 'fixture-target-token',
        entry: { entryVersion: 1, entryId: randomUUID(), ref: { savedSecret: hostedCredential.resourceId, revision: 1 },
            authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, settings: {}, destination: null },
    });
    if (!prepared) throw new Error('Expected the App to enroll a Broker entry');

    const environmentId = 'hosted-env';
    const targetLinkId = 'hosted-link';
    const contribution = { pluginId: 'happier.deploy.vercel', localId: 'runtime' };
    const provider = DeploymentTargetLinkProviderContentV1Schema.parse({
        sourceMethod: 'gitIntegration', credentialPrincipal: { kind: 'account', accountId,
            purpose: { consumer: contribution, purpose: 'deploy.manage' }, target: { kind: 'hosted', hostedCredential } },
        providerIdentity: { providerAccountId: 'account', providerResourceId: 'project', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
        repositoryAccess: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' } },
    });
    const targetClaim = await signInstalledDeploymentTargetClaim(authority, { environmentId, targetLinkId,
        target: `${contribution.pluginId}/vercel`, targetLocalId: contribution.localId, provider });
    if (!targetClaim) throw new Error('Expected a signed target claim');
    const writeArtifact = async (kind: string, value: unknown) => {
        const stored = await writer.createArtifactDocument({ header: { kind, title: 'Production' }, body: JSON.stringify(value) });
        return { contentArtifactId: stored.artifactId, contentHeaderVersion: stored.revision.headerVersion,
            contentBodyVersion: stored.revision.bodyVersion };
    };
    const environment = createDeploymentEnvironmentHeaderV1({ id: environmentId, runtimeTargetLinkId: targetLinkId,
        owner: { kind: 'account', accountId }, controllerMachineId: null,
        ...await writeArtifact(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, { name: 'Production', retainPreviousDeployments: 1,
            definition: { kind: 'repository', ref: 'main' }, bindings: [] }) });
    const targetLink = createDeploymentTargetLinkHeaderV1({ id: targetLinkId, environmentId,
        source: { kind: 'plugin', contribution }, targetKind: 'vercel', machines: [], members: [],
        ...await writeArtifact(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, { ...provider, targetClaim }) });
    const environmentPath = `/v1/deployments/environments/${environmentId}`;
    homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true, environment, targetLinks: [targetLink] } });

    const getMaterial = (resourceId: string, brokerEntry?: Pick<typeof prepared, 'entryDigest' | 'signedEntry'>) => {
        const name = resourceId;
        const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
        const storedContent = sealSavedSecretResourceStoredContentV1({ mode: 'plain', resourceId,
            content: { v: 4, name, kind: 'token', ...(brokerEntry ? { brokerEntry } : {}) } });
        homes.answer(serverId, `GET /v1/account/saved-secrets/resources/materials?resourceId=${resourceId}&expectedRevision=1`, { body: {
            resources: [{ resourceId, encryptionMode: 'plain', storedContent, recipientEnvelope: null,
                entry: { ref, source: 'shared_resource', relationship: 'owner', name, kind: 'token', ownerAccountId: accountId,
                    revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }],
        } });
        return ref;
    };
    getMaterial(hostedCredential.resourceId, { entryDigest: prepared.entryDigest, signedEntry: prepared.signedEntry });
    const ref = getMaterial('variable-token');
    await expect(createUiDeploymentActionDeps(writer).deploymentAction!('deployments.bindings.set', {
        serverId, environmentId, expectedRevision: environment.revision, remove: [],
        set: [{ purpose: 'variable', name: 'SERVICE_TOKEN', phase: 'runtime', source: { kind: 'secret', ref, resourceRevision: 1 } }],
    }, uiHost)).resolves.toMatchObject({ ok: false, errorCode: 'secret_use_client_required' });
    expect(homes.requestsFor(`${environmentPath}/bindings`)).toHaveLength(0);
});

it('refuses telemetry reads and writes for an erased Environment without looking up an Artifact', async () => {
    const { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1: read, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1: write } =
        await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
    const environmentId = 'erased-environment';
    const path = `/v1/deployments/environments/${environmentId}`;
    homes.answer(serverId, `GET ${path}`, { body: { ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, contentArtifactId: null, deletedAtMs: 2000 }),
        targetLinks: [],
    } });
    const deps = createUiDeploymentActionDeps(requireAccount());
    const failure = { ok: false, errorCode: 'deployment_content_unavailable' };
    await expect(deps.deploymentAction!(read, { serverId, environmentId, includeTelemetryFunnel: true }, {}))
        .resolves.toMatchObject({ ...failure, failureCause: { phase: 'deployment.artifact.missing' } });
    await expect(deps.deploymentAction!(write, { serverId, environmentId, expectedRevision: 1, hostedEvents: true }, {}))
        .resolves.toMatchObject(failure);
    expect(homes.requestsFor('/v1/artifacts/null')).toHaveLength(0);
    expect(homes.requestsFor(`${path}/telemetry`)).toHaveLength(0);
});

it('uses the Environment Artifact key for collectorless setup on an encrypted Environment', async () => {
    account?.dispose();
    const secret = new Uint8Array(32).fill(27);
    serverId = await homes.addHome({ name: 'Encrypted Events', serverUrl: 'https://encrypted-events.test',
        serverIdentityId: 'srv_encrypted_events', accountId: 'owner', currentAccount: true, active: false, accountEncryptionMode: 'e2ee',
        credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') },
    });
    homes.answer(serverId, 'GET /v1/account/encryption/currentness', { body: await createSealingLegacyAccountEncryptionCurrentnessFixture({
        secret, homeId: 'srv_encrypted_events', accountId: 'owner',
    }) });
    account = await captureLazyActionAccountContext(serverId);
    const writer = requireAccount();
    const { DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1: kind } = await import('@happier-dev/protocol/artifacts/deploymentArtifactKindsV1');
    const { createHash } = await import('node:crypto');
    const futureSettings = { schedule: ['once', null, { enabled: false }] };
    const body = JSON.stringify({ name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'private-ref' },
        bindings: [], futureSettings });
    const stored = await writer.createArtifactDocument({ header: { kind, title: 'Production' }, body });
    const input = { serverId, environmentId: 'sealed-events', expectedRevision: 1, hostedEvents: true };
    const environmentPath = `/v1/deployments/environments/${input.environmentId}`;
    homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: input.environmentId, contentArtifactId: stored.artifactId,
            contentHeaderVersion: stored.revision.headerVersion, contentBodyVersion: stored.revision.bodyVersion }), targetLinks: [],
    } });
    const artifacts = homes.artifacts(serverId);
    let sealedContent: DeploymentHostedTelemetrySetStorageInputV1['sealedContent'];
    homes.answer(serverId, `POST ${environmentPath}/telemetry`, { select: async payload => {
        sealedContent = DeploymentHostedTelemetrySetStorageInputV1Schema.parse(payload).sealedContent;
        if (!sealedContent) throw new Error('Expected encrypted Environment content');
        const committed = await artifacts.handle(`/v1/artifacts/${stored.artifactId}`, {
            method: 'POST',
            body: JSON.stringify({ body: sealedContent.body, expectedBodyVersion: stored.revision.bodyVersion }),
        });
        if (!committed?.ok) throw new Error('Expected the Environment Artifact CAS to commit');
        return { body: { ok: true, state: 'saved', environmentId: input.environmentId, revision: 2 } };
    } });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const result = await createDefaultActionExecutor().executeConfirmed(actionId, input, {
        ...uiHost, serverId, expectedAccountId: writer.accountId, actionRequestId: 'encrypted-events-save',
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { eventsPublicKey: expect.stringMatching(/^pub_/u) } });
    if (!result.ok) throw new Error(result.error);
    const saved = DeploymentActionOutputSchemasV1[actionId].parse(result.result);
    if (!saved.ok || !saved.eventsPublicKey) throw new Error('Expected the local Product events key');
    const key = saved.eventsPublicKey;
    expect(sealedContent?.body).toEqual(expect.any(String));
    expect(sealedContent?.eventsPublicKeyHash).toBe(createHash('sha256').update(key).digest('hex'));
    expect(JSON.stringify(sealedContent)).not.toContain(key);
    expect(sealedContent?.body).not.toContain('private-ref');

    writer.dispose();
    account = await captureLazyActionAccountContext(serverId);
    const reopened = await requireAccount().readArtifactContent(stored.artifactId, { fresh: true });
    expect(reopened?.revision).toEqual({ headerVersion: stored.revision.headerVersion,
        bodyVersion: stored.revision.bodyVersion + 1 });
    if (typeof reopened?.body !== 'string') throw new Error('Expected the reopened Environment JSON body');
    expect(JSON.parse(reopened.body)).toMatchObject({
        name: 'Production',
        definition: { kind: 'repository', ref: 'private-ref' },
        retainPreviousDeployments: 1,
        bindings: [],
        telemetry: { events: true },
        eventsPublicKey: key,
        futureSettings,
    });
});

it.each(['plain', 'e2ee'] as const)('saves and removes the private connected project through telemetry on %s', async mode => {
    account?.dispose();
    const secret = mode === 'e2ee' ? new Uint8Array(32).fill(27) : undefined;
    serverId = await homes.addHome({ name: 'Connected project', serverUrl: 'https://connected-project.test',
        serverIdentityId: 'srv_connected_project', accountId: 'owner', currentAccount: true, active: false, accountEncryptionMode: mode,
        ...(secret ? { credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url') } } : {}) });
    if (secret) homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
        body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: 'srv_connected_project', accountId: 'owner' }),
    });
    account = await captureLazyActionAccountContext(serverId);
    const writer = requireAccount();
    const environmentId = 'production';
    const project = { origin: 'https://us.posthog.com', projectId: '7', name: 'Production app',
        account: { service: { pluginId: 'happier.posthog', localId: 'posthog-api' }, accountId: 'my-posthog' } };
    const original = { name: 'Production', retainPreviousDeployments: 1,
        definition: { kind: 'repository' as const, ref: 'private-ref' }, bindings: [],
        telemetry: { events: true }, eventsPublicKey: 'pub_existing' };
    const { readDeploymentEnvironmentArtifactV1 } = await import('@happier-dev/protocol/deployments/deploymentEnvironmentContentV1');
    const { withDeploymentHostedEventsV1, withDeploymentPosthogProjectV1 } = await import('@happier-dev/protocol/deployments/deploymentTelemetryV1');
    const actionId = 'deployments.environments.telemetry.set' as const;
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    let record = await writer.createArtifactDocument({ header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: original.name },
        body: JSON.stringify(original) });
    let revision = 1;
    const header = () => createDeploymentEnvironmentHeaderV1({ id: environmentId, contentArtifactId: record.artifactId,
        revision, contentHeaderVersion: record.revision.headerVersion, contentBodyVersion: record.revision.bodyVersion });
    const path = `/v1/deployments/environments/${environmentId}`;
    homes.answer(serverId, `GET ${path}`, { select: () => ({ body: { ok: true, environment: header(), targetLinks: [] } }) });
    const artifacts = homes.artifacts(serverId);
    homes.answer(serverId, `POST ${path}/telemetry`, { select: async payload => {
        const input = DeploymentHostedTelemetrySetStorageInputV1Schema.parse(payload);
        expect(input.expectedRevision).toBe(revision);
        if (secret) {
            expect(JSON.stringify(payload)).not.toContain('Production app');
            const sealed = input.sealedContent;
            if (!sealed) throw new Error('Expected sealed choice');
            const committed = await artifacts.handle(`/v1/artifacts/${record.artifactId}`, {
                method: 'POST',
                body: JSON.stringify({ body: sealed.body, expectedBodyVersion: record.revision.bodyVersion }),
            });
            if (!committed?.ok) throw new Error('Expected the Environment Artifact CAS to commit');
            record = { ...record, revision: { ...record.revision, bodyVersion: record.revision.bodyVersion + 1 } };
        } else {
            const current = readDeploymentEnvironmentArtifactV1(header(), await writer.readArtifactContent(record.artifactId, { fresh: true }));
            if (!current.ok || input.posthogProject === 'sealed') throw new Error('Expected plain choice');
            const next = input.posthogProject === undefined
                ? withDeploymentHostedEventsV1(current.content, undefined)
                : withDeploymentPosthogProjectV1(current.content, input.posthogProject, 'owner');
            const saved = await writer.updateArtifactDocument({ artifactId: record.artifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: original.name },
                expectedRevision: record.revision, body: JSON.stringify(next) });
            if (!saved.ok) throw new Error('Expected the plain Environment Artifact CAS to commit');
            record = { ...record, revision: saved.revision };
        }
        revision++;
        return { body: { ok: true, state: 'saved', environmentId, revision } };
    } });
    const replacement = { ...project, projectId: '8', name: 'Replacement' };
    let choice: typeof project | null = null;
    let events = true;
    for (const intent of [{ posthogProject: project }, { hostedEvents: false as const },
        { posthogProject: replacement }, { posthogProject: null }]) {
        const result = await createDefaultActionExecutor().executeConfirmed(actionId, {
            serverId, environmentId, expectedRevision: revision, ...intent,
        }, { ...uiHost, serverId, expectedAccountId: 'owner', actionRequestId: `choice-${revision}` });
        if (intent.posthogProject !== undefined) choice = intent.posthogProject;
        if (intent.hostedEvents !== undefined) events = intent.hostedEvents;
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { revision } });
        const reader = await captureLazyActionAccountContext(serverId);
        try {
            const reopened = readDeploymentEnvironmentArtifactV1(header(), await reader.readArtifactContent(record.artifactId, { fresh: true }));
            expect(reopened).toMatchObject({ ok: true, content: { name: original.name, telemetry: { events } } });
            if (!reopened.ok) throw new Error('Expected the reopened Environment content');
            expect(reopened.content.eventsPublicKey).toBe(events ? 'pub_existing' : undefined);
            expect(reopened.content.posthogProject).toEqual(choice === null ? undefined : { ...choice, chooserAccountId: 'owner' });
        } finally {
            reader.dispose();
        }
    }
});

it.each(['deploy', 'rollback'] as const)('preserves the broker refusal for a legacy zero-Machine %s', async operation => {
    const writer = requireAccount();
    const input = { serverId, environmentId: 'hosted-env', targetLinkId: 'hosted-link',
        hostedCredential: { resourceId: 'hosted-provider-token', resourceRevision: 1 },
        ...(operation === 'rollback' ? { deploymentId: 'earlier-receipt' } : {}) };
    const environmentPath = '/v1/deployments/environments/hosted-env';
    const path = `${environmentPath}/${operation}`;
    const detail = createDeploymentEnvironmentDetailV1();
    homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true,
        environment: { ...detail.environment, id: input.environmentId, controllerMachineId: null },
        targetLinks: detail.targetLinks.map(item => item.targetLink),
    } });
    homes.answer(serverId, `POST ${path}`, { select: payload => {
        expect(payload).toEqual({ ...input, serverId: writer.serverIdentityId, requestKey: 'hosted-request' });
        return { status: 503, body: { ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' } };
    } });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const deployed = await createDefaultActionExecutor().executeConfirmed(`deployments.${operation}`, input, {
        ...uiHost, serverId, expectedAccountId: writer.accountId, actionRequestId: 'hosted-request',
    });
    expect(deployed, JSON.stringify(deployed)).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
    expect(homes.requestsFor(path)).toHaveLength(1);
});


it('signs the native deploy of a confirmed target and refuses a substituted project before Home submission', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    account?.dispose();
    const secret = new Uint8Array(32).fill(27);
    serverId = await homes.addHome({ name: 'Installed broker', serverUrl: 'https://installed-broker.test',
        serverIdentityId: 'srv_installed_broker', accountId: 'owner', currentAccount: true, active: false, accountEncryptionMode: 'e2ee',
        credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') } });
    homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
        body: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
    });
    account = await captureLazyActionAccountContext(serverId);
    const writer = requireAccount();
    const homeId = writer.serverIdentityId!;
    const signingKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret));
    const wrap = await createXWingDraft11Recipient(new Uint8Array(32).fill(19));
    wrap.secretKey.fill(0);
    const hostedCredential = { resourceId: 'broker:vercel', resourceRevision: 1 };
    const target = { projectSourceId: 'source', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' },
        providerAccountId: 'team_bound', providerProjectId: 'prj_bound', providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } as const;
    const enrollmentKey = privateDeploymentEnrollmentKey(writer.accountLifetime, target.projectSourceId);
    privateDeploymentEnrollments.set(enrollmentKey, {
        v: 1, binding: { homeId, accountId: writer.accountId, brokerId: 'broker', tenantId: 'tenant', projectId: 'project', ...hostedCredential },
        target: { ...target, sourceRevision: 3 }, proofLifetimeMs: 60_000,
        accountSigningPublicKey: encodeBase64(signingKey, 'base64url'), wrappingKey: { keyId: 'wrapping', publicKey: encodeBase64(wrap.publicKey, 'base64url') },
    });
    try {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const effect = { operation: 'vercel.deploy', environmentId: 'environment', targetLinkId: 'target', expectedTargetLinkRevision: 2, branch: 'main' } as const;
        const contribution = { pluginId: 'happier.deploy.vercel', localId: 'runtime' };
        const provider = DeploymentTargetLinkProviderContentV1Schema.parse({
            credentialPrincipal: { kind: 'account', accountId: writer.accountId,
                purpose: { consumer: { ...contribution, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                target: { kind: 'hosted', hostedCredential } },
            providerIdentity: { providerAccountId: target.providerAccountId, providerResourceId: target.providerProjectId, providerEnvironment: 'production' },
            providerEnvironment: target.providerEnvironment, repositoryAccess: { status: 'ready', repository: target.repository },
        });
        const operationId = 'cee8fa9f-abc1-4ad0-9c4a-0f65a3da5ff9';
        const environmentPath = `/v1/deployments/environments/${effect.environmentId}`;
        const path = `${environmentPath}/deploy`;
        const detail = createDeploymentEnvironmentDetailV1();
        homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true,
            environment: { ...detail.environment, id: effect.environmentId, projectSourceId: target.projectSourceId, controllerMachineId: null },
            targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        let captured: ReturnType<typeof SignedPrivateBrokerEffectV1Schema.parse> | undefined;
        const receipt = { ok: true, environmentId: effect.environmentId, revision: 3, deploymentId: operationId, deploymentRevision: 1, state: 'queued' };
        homes.answer(serverId, `POST ${path}`, { select: payload => {
            expect(payload).not.toHaveProperty('brokerReview');
            captured = SignedPrivateBrokerEffectV1Schema.parse((payload as { brokerEffect?: unknown }).brokerEffect);
            expect(captured.request).toMatchObject({ ...effect, targetLinkId, ...target, homeId, sourceRevision: 3, operationId });
            return { body: receipt };
        } });
        const context = { ...uiHost, serverId, expectedAccountId: writer.accountId, actionRequestId: operationId };
        const executor = createDefaultActionExecutor();
        const requestKey = 'confirm-target';
        const { deriveDeploymentTargetLinkIdV1 } = await import('@happier-dev/protocol/deployments/deploymentDeployIntentV1');
        const targetLinkId = deriveDeploymentTargetLinkIdV1(effect.environmentId, requestKey);
        const link = { serverId, environmentId: effect.environmentId,
            expectedRevision: 1, requestKey, role: 'runtime', targetId: contribution.localId, targetKind: 'vercel', machines: [],
            source: { kind: 'plugin', contribution }, hostedProvider: { t: 'plain', v: provider } };
        // Swapping another person's link to one's own key: the Home names who can, and that cause reaches the person.
        homes.answer(serverId, `POST ${environmentPath}/targets`, { status: 403, body: { ok: false,
            errorCode: 'broker_credential_owner_required', error: 'broker_credential_owner_required' } });
        const swapped = await executor.executeConfirmed('deployments.targets.link', { ...link, requestKey: 'swap-target',
            replacesLinkId: 'another-members-link', expectedTargetLinkRevision: 4 }, { ...context, actionRequestId: 'swap-target' });
        expect(swapped, JSON.stringify(swapped)).toMatchObject({ ok: false, errorCode: 'broker_credential_owner_required' });
        homes.answer(serverId, `POST ${environmentPath}/targets`, { body: { ok: true, environmentId: effect.environmentId,
            revision: 2, targetLinkId, targetLinkRevision: 2 } });
        const linked = await executor.executeConfirmed('deployments.targets.link', link, { ...context, actionRequestId: requestKey });
        const answer = linked.ok ? DeploymentActionOutputSchemasV1['deployments.targets.link'].parse(linked.result) : null;
        if (!answer?.ok || !('targetClaim' in answer) || !answer.targetClaim) throw new Error(`Expected a signed target: ${JSON.stringify(linked)}`);
        const input = { serverId, environmentId: effect.environmentId, targetLinkId, branch: effect.branch, hostedCredential,
            brokerReview: { target, effect: { ...effect, targetLinkId } },
            hostedReview: { environmentRevision: 2, targetLinkRevision: 2, target: `${contribution.pluginId}/vercel`,
                targetLocalId: contribution.localId, claim: { ...provider, targetClaim: answer.targetClaim } } };
        const substituted = await executor.executeConfirmed('deployments.deploy', { ...input, hostedReview: { ...input.hostedReview,
            claim: { ...input.hostedReview.claim, providerIdentity: { ...provider.providerIdentity, providerResourceId: 'prj_substituted' } } } }, context);
        expect(substituted, JSON.stringify(substituted)).toMatchObject({ ok: false, errorCode: 'client_required',
            details: { requiredFact: 'targetLinkedForEnvironment' } });
        expect(homes.requestsFor(path)).toHaveLength(0);
        const deployed = await executor.executeConfirmed('deployments.deploy', input, context);
        expect(deployed, JSON.stringify(deployed)).toMatchObject({ ok: true, result: receipt });
        if (!captured) throw new Error('Expected the installed Action to send its signed operation');
        await expect(verifyAccountMlDsa65(createBrokerEffectSigningInputV1(captured.request),
            decodeBase64(captured.signature, 'base64url'), signingKey)).resolves.toBe(true);
    } finally { privateDeploymentEnrollments.remove(enrollmentKey); }
});

it.each([
    ['deploy', 'a key the private service holds', 'broker:vercel'],
    ['rollback', 'a key the private service holds', 'broker:vercel'],
    ['deploy', 'a saved key', 'hosted-provider-token'],
] as const)('asks the Home for a %s with %s that another person linked, and passes its cause on', async (operation, _key, resourceId) => {
    const writer = requireAccount();
    const environmentId = 'team-env';
    const targetLinkId = 'team-link';
    const hostedCredential = { resourceId, resourceRevision: 1 };
    const contribution = { pluginId: 'happier.deploy.vercel', localId: 'runtime' };
    const providerEnvironment = { kind: 'native', selection: { kind: 'production' } } as const;
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'example/app' } as const;
    const claim = DeploymentTargetLinkProviderContentV1Schema.parse({
        credentialPrincipal: { kind: 'account', accountId: 'another-member',
            purpose: { consumer: { ...contribution, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
            target: { kind: 'hosted', hostedCredential } },
        providerIdentity: { providerAccountId: 'team_bound', providerResourceId: 'prj_bound', providerEnvironment: 'production' },
        providerEnvironment, repositoryAccess: { status: 'ready', repository },
    });
    const priorDeploymentId = '00000000-0000-4000-8000-000000000207';
    const press = operation === 'deploy' ? { branch: 'main' } : { deploymentId: priorDeploymentId };
    const effect = { environmentId, targetLinkId, expectedTargetLinkRevision: 2, ...(operation === 'deploy'
        ? { operation: 'vercel.deploy', branch: 'main' } : { operation: 'vercel.rollback', priorDeploymentId }) };
    const input = { serverId, environmentId, targetLinkId, hostedCredential, ...press,
        ...(resourceId === 'broker:vercel' ? { brokerReview: { effect, target: { projectSourceId: 'source', repository,
            providerAccountId: 'team_bound', providerProjectId: 'prj_bound', providerEnvironment } } } : {}),
        hostedReview: { environmentRevision: 2, targetLinkRevision: 2, target: `${contribution.pluginId}/vercel`,
            targetLocalId: contribution.localId, claim } };
    const environmentPath = `/v1/deployments/environments/${environmentId}`;
    const detail = createDeploymentEnvironmentDetailV1();
    homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true,
        environment: { ...detail.environment, id: environmentId, controllerMachineId: null },
        targetLinks: detail.targetLinks.map(item => item.targetLink) } });
    homes.answer(serverId, `POST ${environmentPath}/${operation}`, { select: payload => {
        expect(payload).toEqual({ serverId: writer.serverIdentityId, environmentId, targetLinkId, hostedCredential, ...press, requestKey: 'member-press' });
        return { status: 403, body: { ok: false, errorCode: 'broker_credential_owner_required', error: 'broker_credential_owner_required' } };
    } });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const result = await createDefaultActionExecutor().executeConfirmed(`deployments.${operation}`, input, {
        ...uiHost, serverId, expectedAccountId: writer.accountId, actionRequestId: 'member-press' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'broker_credential_owner_required' });
    expect(homes.requestsFor(`${environmentPath}/${operation}`)).toHaveLength(1);
});

describe('a provider key another person shares with the Team', () => {
    const environmentId = 'team-env';
    const targetLinkId = 'team-link';
    const teamId = 'team-a';
    const hostedCredential = { resourceId: 'sharers-token', resourceRevision: 1, teamCredentialResourceId: 'team-share' };
    const priorDeploymentId = '00000000-0000-4000-8000-000000000208';
    const environmentPath = `/v1/deployments/environments/${environmentId}`;

    /** The person's phone at a private service's Home, and one share another member signed for them. */
    async function seedSharedKey() {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        account?.dispose();
        const homeId = 'srv_team_key';
        const homeOrigin = 'https://team-key.test';
        const secret = new Uint8Array(32).fill(41);
        serverId = await homes.addHome({ name: 'Team key', serverUrl: homeOrigin, serverIdentityId: homeId, accountId: 'owner',
            currentAccount: true, active: false, accountEncryptionMode: 'e2ee',
            credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') } });
        homes.answer(serverId, 'GET /v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
        const { publicKey, secretKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(43));
        secretKey.fill(0);
        const wrappingKey = { keyId: 'team-key', publicKey: encodeBase64(publicKey, 'base64url') };
        const brokerId = 'team-broker';
        const config = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...appConfig.loadAppConfig(), happierCloudBrokerPin: {
            v: 1, homeOrigin, homeId, brokerId, wrappingKey, proofLifetimeMs: 55_000,
            callbackUrl: 'https://broker.example.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.example.test/oauth/connected-account/callback' } });
        onTestFinished(() => { config.mockRestore(); });
        const sharerSecret = new Uint8Array(32).fill(47);
        const sharer = { homeId, accountId: 'another-member', encryptionMode: 'e2ee' as const, isCurrent: () => true,
            credentials: { token: createAccountTokenForTests('another-member', { currentAccount: true }), secret: encodeBase64(sharerSecret, 'base64url') } };
        const entry = await prepareInstalledBrokerEntry(sharer, { brokerId, wrappingKey, secret: 'sharers-provider-token',
            entry: { entryVersion: 1, entryId: randomUUID(), ref: { savedSecret: hostedCredential.resourceId, revision: 1 },
                authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, settings: {}, destination: null } });
        if (!entry) throw new Error('Expected the sharer to enroll the key');
        const signingKey = encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)), 'base64url');
        const signed = await prepareInstalledBrokerPersonPermissions(sharer, { brokerId, wrappingKey, entries: [entry] }, [{
            subject: { kind: 'person', teamId, resourceId: hostedCredential.teamCredentialResourceId, accountId: 'owner', signingPublicKey: signingKey,
                savedSecret: { resourceId: hostedCredential.resourceId, resourceRevision: 1,
                    name: { content: { t: 'plain', v: 'Team Vercel' }, recipientEnvelope: null } } } }]);
        const enrollment = signed?.[0]?.enrollment;
        if (!enrollment) throw new Error('Expected the sharer to sign the share');
        account = await captureLazyActionAccountContext(serverId);
        const detail = createDeploymentEnvironmentDetailV1();
        homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true,
            environment: { ...detail.environment, id: environmentId, controllerMachineId: null, owner: { kind: 'team', teamId } },
            targetLinks: detail.targetLinks.map(item => item.targetLink) } });
        const permissionPath = `${teamCredentialDirectMaterialPathV1({ teamId, resourceId: hostedCredential.teamCredentialResourceId })}?view=broker-permission`;
        return { permissionPath, entry, signingKey, permission: { kind: 'saved_secret', ownerSigningPublicKey: entry.signedEntry.entry.ownerSigningPublicKey,
            stored: { t: 'broker_permission', permission: enrollment.permission, signature: enrollment.signature } } };
    }

    function press(operation: 'deploy' | 'rollback') {
        const contribution = { pluginId: 'happier.deploy.vercel', localId: 'runtime' };
        const claim = DeploymentTargetLinkProviderContentV1Schema.parse({ sourceMethod: 'gitIntegration',
            credentialPrincipal: { kind: 'account', accountId: 'another-member',
                purpose: { consumer: { ...contribution, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' }, target: { kind: 'hosted', hostedCredential } },
            providerIdentity: { providerAccountId: 'team_bound', providerResourceId: 'prj_bound', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            repositoryAccess: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' } } });
        return { serverId, environmentId, targetLinkId, hostedCredential,
            ...(operation === 'deploy' ? { branch: 'main' } : { deploymentId: priorDeploymentId }),
            hostedReview: { environmentRevision: 2, targetLinkRevision: 4, target: `${contribution.pluginId}/vercel`, targetLocalId: contribution.localId, claim,
                ...(operation === 'deploy' ? { source: { id: 'source', revision: 3 } }
                    : { priorDeployment: { environmentId, deploymentId: priorDeploymentId, expectedRevision: 5, providerDeploymentId: 'dpl_prior' } }) } };
    }

    async function send(operation: 'deploy' | 'rollback', actionRequestId: string) {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        return createDefaultActionExecutor().executeConfirmed(`deployments.${operation}`, press(operation), {
            ...uiHost, serverId, expectedAccountId: 'owner', actionRequestId });
    }

    it.each(['deploy', 'rollback'] as const)('signs %s as the person who presses it, with no key of their own', async operation => {
        const shared = await seedSharedKey();
        homes.answer(serverId, `GET ${shared.permissionPath}`, { body: shared.permission });
        const operationId = randomUUID();
        let job: ReturnType<typeof BrokerPersonJobV1Schema.parse> | undefined;
        homes.answer(serverId, `POST ${environmentPath}/${operation}`, { select: payload => {
            const { brokerJob, ...request } = payload as Record<string, unknown>;
            job = BrokerPersonJobV1Schema.parse(brokerJob);
            expect(request).toEqual({ serverId: 'srv_team_key', environmentId, targetLinkId, hostedCredential, requestKey: operationId,
                ...(operation === 'deploy' ? { branch: 'main' } : { deploymentId: priorDeploymentId }) });
            return { body: { ok: true, environmentId, revision: 3, deploymentId: operationId, deploymentRevision: 1, state: 'queued' } };
        } });
        const result = await send(operation, operationId);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        expect(job).toMatchObject({ teamId, resourceId: hostedCredential.teamCredentialResourceId,
            press: { request: { actionId: `deployments.${operation}`, operationId, homeId: 'srv_team_key',
                requester: { accountId: 'owner', sessionId: null }, entries: [{ entryDigest: shared.entry.entryDigest }] } } });
        await expect(verifyAccountMlDsa65(createBrokerPersonPressSigningInputV1(job!.press.request, job!.permission, job!.sealedInput),
            decodeBase64(job!.press.signature, 'base64url'), decodeBase64(shared.signingKey, 'base64url'))).resolves.toBe(true);
        // The Home digests its own projection of the current Environment, link and receipt: both must be the same operands.
        const { hostedReview } = press(operation);
        const common = { serverId: 'srv_team_key', environmentId, targetLinkId, actionOperationId: operationId,
            environmentRevision: 2, targetLinkRevision: 4, claim: hostedReview.claim };
        const operands = 'priorDeployment' in hostedReview
            ? projectHostedDeploymentOperationV1({ ...common, role: 'rollback', priorDeployment: hostedReview.priorDeployment })
            : projectHostedDeploymentOperationV1({ ...common, role: 'deploy', sourceIntent: projectHostedDeploymentSourceIntentV1({
                source: hostedReview.source, target: hostedReview.target, preparedBranch: undefined, branch: 'main', commitSha: undefined }) });
        expect(job!.press.request.inputDigest).toBe(computeActionInputApprovalDigestV1(`deployments.${operation}`,
            projectNativeJsonValueForTransport({ target: hostedReview.target, ...operands })));
    });

    it.each(['broker_credential_withdrawn', 'broker_credential_replaced', 'share_again_required', 'access_removed'] as const)(
        'asks the Home when the person holds no share, and passes %s on', async errorCode => {
            const shared = await seedSharedKey();
            homes.answer(serverId, `GET ${shared.permissionPath}`, { status: 404, body: { error: 'resource_not_found' } });
            homes.answer(serverId, `POST ${environmentPath}/deploy`, { select: payload => {
                expect(payload).not.toHaveProperty('brokerJob');
                return { status: 403, body: { ok: false, errorCode, error: errorCode } };
            } });
            const result = await send('deploy', 'shared-press');
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode });
        });

    it('stops a waiting deploy for a person who holds no key', async () => {
        await seedSharedKey();
        homes.answer(serverId, `GET /v1/account/saved-secrets/resources/materials?resourceId=${hostedCredential.resourceId}&expectedRevision=1`,
            { status: 404, body: { error: 'resource_not_found' } });
        const path = `${environmentPath}/deployments/receipt/transitions`;
        homes.answer(serverId, `POST ${path}`, { select: payload => {
            expect(payload).not.toHaveProperty('brokerJob');
            return { body: { ok: true, environmentId, revision: 4, deploymentId: 'receipt', deploymentRevision: 4, state: 'cancelled' } };
        } });
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const stopped = await createFrontDoorActionExecute()('deployments.cancel', { serverId, environmentId, deploymentId: 'receipt',
            expectedReceiptRevision: 3, hostedCredential }, { ...uiHost, serverId, expectedAccountId: 'owner', actionRequestId: 'stop-shared' });
        expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result: { state: 'cancelled' } });
        expect(homes.requestsFor(path)).toHaveLength(1);
    });
});

it('reads structured target options from the signed-in Home without a Machine', async () => {
    const writer = requireAccount();
    const input = {
        serverId, projectSourceId: 'hosted-project-source', controllerMachineId: null,
        target: { pluginId: 'happier.deploy.railway', localId: 'runtime' },
        hostedCredential: { resourceId: 'hosted-provider-token', resourceRevision: 1 },
        fieldPath: 'providerEnvironment', fields: { providerAccountId: 'project', railwayEnvironmentId: 'production' },
        query: 'web', cursor: 'next',
    };
    const path = '/v1/deployments/targets/check';
    const result = { options: [{ label: 'Web', value: { kind: 'native', selection: {
        projectId: 'project', environmentId: 'production', serviceId: 'web',
    } } }], nextCursor: 'last' };
    homes.answer(serverId, `POST ${path}`, { select: payload => {
        expect(payload).toEqual({ ...input, serverId: writer.serverIdentityId });
        return { body: result };
    } });
    const module = await import('./deploymentActions');
    expect(await module.readHostedDeploymentTargetOptions(input, { accountLifetime: writer.accountLifetime })).toEqual(result);
    expect(homes.requestsFor(path)).toHaveLength(1);
});

it('checks a zero-Machine platform target through the signed-in Home and preserves its typed refusal', async () => {
    const writer = requireAccount();
    const input = { serverId, projectSourceId: 'hosted-project-source', controllerMachineId: null,
        target: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
        hostedCredential: { resourceId: 'hosted-provider-token', resourceRevision: 1 }, fields: {} };
    const path = '/v1/deployments/targets/check';
    homes.answer(serverId, `POST ${path}`, { select: payload => {
        expect(payload).toEqual({ ...input, serverId: writer.serverIdentityId });
        return { status: 403, body: { ok: false, errorCode: 'hosted_worker_use_not_allowed', error: 'hosted_worker_use_not_allowed' } };
    } });
    const executor = createActionExecutor(createUiDeploymentActionDeps(writer) as ActionExecutorDeps);
    expect(await executor.execute('deployments.targets.check', input, {
        ...uiHost, serverId, runtimeAccountId: writer.accountId,
    })).toMatchObject({ ok: false, errorCode: 'hosted_worker_use_not_allowed' });
    expect(homes.requestsFor(path)).toHaveLength(1);
});

it.each(['current', 'validation refused'] as const)('handles the r20 repository-backed UI Link (%s)', async outcome => {
    const input = {
    "environmentId": "cmw1zbyut002kmc4mg5avw0at",
    "expectedRevision": 1,
    "targetId": "runtime",
    "role": "runtime",
    "targetKind": "vercel",
    "machines": [],
    "source": {
        "kind": "plugin",
        "contribution": {
            "pluginId": "happier.deploy.vercel",
            "localId": "runtime"
        }
    },
    "provider": {
        "credentialPrincipal": {
            "kind": "account",
            "accountId": "owner",
            "purpose": {
                "consumer": {
                    "pluginId": "happier.deploy.vercel",
                    "localId": "targets-inspect-v1"
                },
                "purpose": "deploy.manage"
            },
            "target": {
                "kind": "account",
                "account": {
                    "service": {
                        "pluginId": "happier.machine.vercel",
                        "localId": "vercel-account"
                    },
                    "accountId": "e200efeb-bcd4-417b-bad1-9c600b4fb89f"
                }
            }
        },
        "providerIdentity": {
            "providerAccountId": "team_IfWoDydKwqFwMDLSXA80FDAW",
            "providerResourceId": "prj_Uyy9CT3gK5T1FkB9QCZZu5ZXoxUj",
            "providerEnvironment": "production"
        },
        "providerEnvironment": {
            "kind": "native",
            "selection": {
                "kind": "production"
            }
        },
        "repositoryAccess": {
            "status": "ready",
            "repository": {
                "kind": "github",
                "deployment": "https://github.com",
                "repository": "happier-dev/triage-qa-sandbox"
            }
        },
        "preparedNative": {
            "projectName": "happier-qa-deploy",
            "gitSource": {
                "type": "github",
                "repoId": "1424792902"
            }
        }
    },
    "requestKey": "06c15826-78df-4528-bdf6-b89e029c0e44",
    "serverId": serverId
};
    const writer = requireAccount();
    const base = createDeploymentEnvironmentDetailV1();
    const environment = { ...base.environment, id: input.environmentId, revision: input.expectedRevision,
        owner: { kind: 'account' as const, accountId: 'owner' } };
    homes.answer(serverId, `GET /v1/deployments/environments/${input.environmentId}`, {
        body: { ok: true, environment, targetLinks: [] },
    });
    const diagnostic = { step: 'target_link.provider_links_read', field: 'selection', rule: 'invalid_type' };
    const linked = { ok: true, environmentId: input.environmentId, revision: 2,
        targetLinkId: 'r20-link', targetLinkRevision: 1 };
    await answerLinkController(environment.controllerMachineId, body => {
        expect(DeploymentActionInputSchemasV1['deployments.targets.link'].parse(body)).toMatchObject({ ...input, serverId: writer.serverIdentityId });
        return outcome === 'current' ? linked : { ok: false, errorCode: 'deployment_invalid', error: 'deployment_invalid',
            details: { diagnostic } };
    }, result => ActionExecuteFailureSchema.safeParse(result).data ?? null);
    const executor = createActionExecutor(createUiDeploymentActionDeps(writer) as ActionExecutorDeps);
    const prepared = await executor.prepare('deployments.targets.link', input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, runtimeAccountId: writer.accountId, serverId,
        actionRequestId: 'r20-parent-link' });
    if (prepared.kind !== 'ready') throw new Error('Expected the confirmed Link invocation');
    const result = await prepared.invocation.run();
    expect(result).toMatchObject(outcome === 'current' ? { ok: true, result: linked }
        : { ok: false, errorCode: 'deployment_invalid', details: { diagnostic } });
    if (outcome === 'validation refused') {
        expect(homes.requestsFor(`/v1/deployments/environments/${input.environmentId}/targets`)).toHaveLength(0);
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
    }
});

// O-DEPLOY, 2026-11-05 13:35: original template roots execute on the controller.
it.each(['explicit', 'project default'] as const)(
    'keeps catalog create preparation and apply on the chosen controller while retaining the runtime target (%s)', async controllerSource => {
    const writer = requireAccount();
    const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId, mode: 'apply',
        requestKey: 'catalog-create', name: 'Catalog app', newProject: { name: 'App Project', requestKey: 'catalog-project',
            owner: { kind: 'account', accountId: 'owner' } }, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
        definition: { from: 'catalogApp', templateRef: { sourceId: 'apps', itemId: 'app', version: '1',
            ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } } },
        ...(controllerSource === 'explicit' ? { controllerMachineId: 'controller' } : {}),
        buildMachineId: 'builder', retainPreviousDeployments: 1,
        firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] } });
    const resolvedInput = { ...input, controllerMachineId: 'controller' };
    const machines = ['runtime', 'controller'].map(id => createPlainMachineRowFixture({ id, accountId: 'owner' }));
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => machines.find(machine => machine.id === id) ?? null).json(),
    }) });
    let requests = 0;
    homes.answer(serverId, '/v1/actions/deployments.environments.create', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        const preview = typeof envelope.input === 'object' && envelope.input !== null && 'mode' in envelope.input && envelope.input.mode === 'preview';
        expect(envelope.target).toEqual({ kind: 'machine', machineId: preview && controllerSource === 'project default' ? 'runtime' : 'controller' });
        expect(envelope.input).toMatchObject({ buildMachineId: 'builder', newProject: input.newProject,
            firstTargetLink: { machines: [{ machineId: 'runtime' }] },
            ...(preview && controllerSource === 'project default' ? {} : { controllerMachineId: 'controller' }) });
        requests++;
        return { body: { v: 1, actionId: 'deployments.environments.create', requestId: envelope.requestId, execution: { ok: true, result: preview
            ? { kind: 'preview', input: resolvedInput, review: { creationDefaults: { values: { controllerMachineId: 'controller', buildMachineId: 'builder',
                retainPreviousDeployments: 1 }, sources: { controllerMachineId: controllerSource === 'explicit' ? 'explicit' : 'project',
                    buildMachineId: 'explicit', retainPreviousDeployments: 'explicit' } } } }
            : { ok: true, environmentId: 'created-catalog-app', projectSourceId: 'created-catalog-source', revision: 1 } } } };
    } });
    const deps = createUiDeploymentActionDeps(writer);
    const prepared = await deps.prepareDeploymentEnvironmentCreate!({ input, context: {} });
    expect(prepared).toMatchObject({ input: resolvedInput });
    expect(await deps.deploymentAction!('deployments.environments.create', resolvedInput, {})).toEqual({
        ok: true, environmentId: 'created-catalog-app', projectSourceId: 'created-catalog-source', revision: 1 });
    expect(requests).toBe(2);
    expect(homes.requestsFor('/v1/projects/sources')).toHaveLength(0);
});

function answerMachine(machineId: string) {
    const machine = { ...createPlainMachineRowFixture({ id: machineId, accountId: 'owner' }), installationId: `installation-${machineId}` };
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine } });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => id === machineId ? machine : null).json(),
    }) });
}

function answerReceivingDeploymentAutomations(writer: ReturnType<typeof requireAccount>) {
    homes.answer(writer.serverId, `GET ${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`, {
        body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }),
    });
    return createUiActionAutomationPortV1(writer);
}

// O-DEPLOY 2026-11-07: UI Link retains private preparation, then the controller
// owns association and enrollment. Keep both Account-mode codecs real.
async function answerApprovalSessionPublication(writer: ReturnType<typeof requireAccount>, sessionId: string,
    boundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>, secret: Uint8Array) {
    const serverId = writer.serverId;
    const { encryption } = await writer.resolveAccountEncryption();
    if (!writer.serverIdentityId) throw new Error('Expected Home identity');
    const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
    const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
    const sessionBoundary = createSessionMetadataHttpBoundary(() => ({}));
    const sessionReads = createSessionReadBatchFetchBoundary(async (url, init) => sessionBoundary.handle(url, init));
    let sessionRow = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId,
        metadata: { path: '/workspace', host: 'controller', machineId: boundary.machine.id } });
    if (encryption) {
        const { SessionCurrentProjectionRecordV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
        const { sealSessionOwnerMetadataEnvelopeV1 } =
            await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        if (sessionRow.ownerMetadata?.t !== 'plain') throw new Error('Expected canonical Session owner metadata fixture');
        const codec = await encryption.openEncryption(null);
        const [metadata] = await codec.encrypt([JSON.parse(sessionRow.metadata)]);
        sessionRow = SessionCurrentProjectionRecordV1Schema.parse({ ...sessionRow, encryptionMode: 'e2ee',
            metadata: encodeBase64(metadata!, 'base64'), dataEncryptionKey: null,
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret },
                ownerMetadata: sessionRow.ownerMetadata.v, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) }),
        });
    }
    sessionBoundary.replaceSession(sessionId, sessionRow);
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { select: async (_body, request) => {
        const response = sessionBoundary.handle(request.url, request.init);
        if (!response) throw new Error('Expected Session metadata HTTP boundary');
        return { status: response.status, body: await response.json() };
    } });
    homes.answer(serverId, 'POST /v2/sessions/read-batch', { select: async (_body, request) => {
        const response = await sessionReads(request.url, request.init);
        if (!response) throw new Error('Expected originating Session row');
        return { status: response.status, body: await response.json() };
    } });
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { DEFAULT_SESSION_CAPABILITIES } = await import('@happier-dev/protocol/features/payload/capabilities/sessionCapabilities');
    const { PENDING_INPUT_PROTOCOL_VERSION_V4 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: writer.serverIdentityId },
        session: { ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } },
    } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const { createSessionPendingHttpBoundary } = await import('@/dev/testkit/harness/sessionPendingHttpBoundary');
    const pending = createSessionPendingHttpBoundary(sessionId);
    // Result publication uses durable Pending custody; the real sender retains
    // its Session codec, input provenance and idempotent publication identity.
    homes.answer(serverId, `POST /v2/sessions/${sessionId}/pending`, { select: async (_input, request) => {
        const response = pending.handle(request.url, request.init);
        if (!response) throw new Error('Expected Pending result publication');
        for (const row of pending.enqueued.values()) {
            expect(row.localId).toMatch(/^approval-result:/);
            expect(row.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
            expect(row.content.t).toBe(encryption ? 'encrypted' : 'plain');
        }
        return { status: response.status, body: await response.json() };
    } });

    // Current Session delivery validates the receiving Machine capability and
    // re-reads the canonical message input schema before publishing the
    // retained approval result. Keep this fixture on that real transport path.
    const receivingMachine = boundary.machine;
    Object.assign(receivingMachine, {
        operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
        operationProtocolCapabilitiesRevision: 1,
    });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body,
            id => id === receivingMachine.id ? receivingMachine : null).json(),
    }) });

    const actionSpecBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl: writer.endpointUrl, serverIdentityId: writer.serverIdentityId,
        accountId: writer.accountId, machineId: receivingMachine.id,
        installationId: receivingMachine.installationId ?? undefined,
        actionId: 'action.spec.get', tokenEpoch: 0, requesterInvocation: 'required',
        ...(encryption ? { encryption } : {}),
        execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'),
            { surface: 'mcp', includeOutputSchema: false }) }),
    });
    const sessionMessageBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl: writer.endpointUrl, serverIdentityId: writer.serverIdentityId,
        accountId: writer.accountId, machineId: receivingMachine.id,
        installationId: receivingMachine.installationId ?? undefined,
        actionId: 'session.message.send', tokenEpoch: 0, requesterInvocation: 'required',
        ...(encryption ? { encryption } : {}),
        execute: input => ({ status: 'accepted',
            localId: typeof input === 'object' && input !== null && 'localId' in input
                && typeof input.localId === 'string' ? input.localId : 'approval-result' }),
    });
    for (const [actionId, actionBoundary] of [
        ['action.spec.get', actionSpecBoundary], ['session.message.send', sessionMessageBoundary],
    ] as const) {
        for (const path of [`POST ${bindExternalActionExecutionAuthorizationHttpPathV1(actionId)}`, `POST /v1/actions/${actionId}`]) {
            homes.answer(serverId, path, { select: async (_body, request) => {
                const response = await actionBoundary.handle(new URL(request.url), request.init);
                if (!response) throw new Error(`Expected ${actionId} HTTP boundary`);
                return { status: response.status, body: await response.json() };
            } });
        }
    }
    return pending.enqueued;
}

async function answerControllerAction(actionId: ActionId, machineId: string,
    execute: Extract<Parameters<typeof createExternalActionAccountHttpBoundary>[0], { requesterInvocation?: 'required' }>['execute'],
    failure?: (result: unknown) => { errorCode: string; error: string } | null,
    deploymentSource?: Readonly<{ id: string; revision: number }>, loseResponse = false) {
    const writer = requireAccount();
    const { encryption } = await writer.resolveAccountEncryption();
    if (!writer.serverIdentityId) throw new Error('Expected Home identity');
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: writer.endpointUrl,
        serverIdentityId: writer.serverIdentityId, accountId: writer.accountId, machineId,
        installationId: `installation-${machineId}`, ...(deploymentSource ? { deploymentSource } : {}),
        actionId, tokenEpoch: 0, requesterInvocation: 'required',
        ...(encryption ? { encryption } : {}), ...(failure ? { failure } : {}), execute });
    for (const path of ['/v1/machines', `/v1/machines/${machineId}`, '/v1/machines/read-batch',
        bindExternalActionExecutionAuthorizationHttpPathV1(actionId), `/v1/actions/${actionId}`]) {
        homes.answer(serverId, path, { select: async (_body, request) => {
            const response = await boundary.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected controller HTTP boundary');
            if (loseResponse && new URL(request.url).pathname === `/v1/actions/${actionId}`) return { dispatchThenFail: true };
            return { status: response.status, body: await response.json() };
        } });
    }
}

async function answerLinkController(machineId: string, execute: (input: unknown) => unknown,
    failure?: (result: unknown) => { errorCode: string; error: string } | null) {
    return answerControllerAction('deployments.targets.link', machineId, execute, failure);
}

it('routes reviewed resource creation to the controller without authoring a guessed target-link Artifact', async () => {
    const writer = requireAccount();
    const detail = createDeploymentEnvironmentDetailV1();
    const credentialRef = { service: { pluginId: 'example.deploy', localId: 'account' }, accountId: 'credential' };
    const input = DeploymentTargetLinkCreateIntentInputV1Schema.parse({
        serverId, environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        requestKey: 'reviewed-create', targetId: 'runtime', targetKind: 'example', role: 'runtime', machines: [],
        source: { kind: 'plugin', contribution: { pluginId: 'example.deploy', localId: 'runtime' } },
        providerCreate: { credentialRef, credentialPrincipal: { kind: 'account', accountId: 'owner',
            purpose: { consumer: { pluginId: 'example.deploy', localId: 'create' }, purpose: 'manage' },
            target: { kind: 'account', account: credentialRef } },
            providerAccountId: 'organization', providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, resourceName: 'new-project' },
    });
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
        ok: true, environment: detail.environment, targetLinks: [] } });
    const linked = { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1,
        targetLinkId: 'created-link', targetLinkRevision: 1 };
    await answerLinkController(detail.environment.controllerMachineId, body => {
        expect(DeploymentTargetLinkCreateIntentInputV1Schema.parse(body)).toEqual({ ...input, serverId: writer.serverIdentityId });
        return linked;
    });
    const executor = createActionExecutor(createUiDeploymentActionDeps(writer) as ActionExecutorDeps);
    const prepared = await executor.prepare('deployments.targets.link', input, { ...uiHost,
        runtimeAccountId: writer.accountId, serverId, actionRequestId: 'reviewed-create' });
    if (prepared.kind !== 'ready') throw new Error('Expected reviewed resource creation');
    expect(await prepared.invocation.run()).toMatchObject({ ok: true, result: linked });
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
});

it.each([false, true])('retains controller failure-observer enrollment after UI Link (prepared: %s)', async preparedInput => {
    const writer = requireAccount();
    const detail = createDeploymentEnvironmentDetailV1();
    const source = { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'runtime' } } as const;
    const provider = DeploymentTargetLinkProviderContentV1Schema.parse({ credentialPrincipal: { kind: 'account', accountId: 'owner',
        purpose: { consumer: source.contribution, purpose: 'manage' }, target: { kind: 'account', account: {
            service: { pluginId: source.contribution.pluginId, localId: 'account' }, accountId: 'credential' } } },
        providerIdentity: { providerAccountId: 'organization', providerResourceId: 'pages-project', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
    const input = { serverId, environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        requestKey: 'ui-observed-link', role: 'runtime', targetId: 'cloudflare', targetKind: 'cloudflare', machines: [],
        source, ...(preparedInput ? content : { provider }) };
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
        ok: true, environment: detail.environment, targetLinks: [] } });
    const linked = { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1,
        targetLinkId: 'cloudflare-link', targetLinkRevision: 1 };
    const enrolled = { ...linked, failureObserver: { status: 'enrolled',
        deploymentEnvironment: { serverId, projectSourceId: detail.environment.projectSourceId, environmentId: detail.environment.id },
        targetLinkId: linked.targetLinkId, controller: { machineId: detail.environment.controllerMachineId, online: true },
        execution: 'observationOnly', approvalProfile: null, disclosure: { kind: 'account_notices' }, sources: [] } };
    // The daemon boundary returns the enrollment owner's result; raw storage cannot enroll.
    homes.answer(serverId, `POST /v1/deployments/environments/${detail.environment.id}/targets`, { body: linked });
    await answerLinkController(detail.environment.controllerMachineId, body => {
        expect(body).toEqual(DeploymentActionInputSchemasV1['deployments.targets.link'].parse({ ...input, serverId: writer.serverIdentityId }));
        return enrolled;
    });
    const executor = createActionExecutor(createUiDeploymentActionDeps(writer) as ActionExecutorDeps);
    const invocation = await executor.prepare('deployments.targets.link', input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, runtimeAccountId: writer.accountId, serverId, actionRequestId: 'ui-observed-link' });
    if (invocation.kind !== 'ready') throw new Error('Expected confirmed Link invocation');
    const result = await invocation.invocation.run();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: enrolled });
    expect(homes.requestsFor(`/v1/deployments/environments/${detail.environment.id}/targets`)).toHaveLength(0);
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
});

it.each([
    ['create', 'preview'], ['create', 'apply'], ['existing', 'preview'], ['existing', 'apply'],
] as const)('routes a template %s Environment %s through its controller and retains the runtime input', async (environmentKind, mode) => {
    const base = createDeploymentEnvironmentDetailV1();
    const detail = createDeploymentEnvironmentDetailV1({ environment: { ...base.environment, controllerMachineId: 'template-controller' } });
    const input = DeploymentActionInputSchemasV1['deployments.templates.instantiate'].parse({
        mode: 'apply', serverId, machineId: 'template-runtime', projectSourceId: detail.environment.projectSourceId,
        templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
        environment: environmentKind === 'create'
            ? { kind: 'create', name: 'App', requestKey: 'template-create', protection: 'nonProduction', purpose: 'standard',
                deployerMode: 'managers', controllerMachineId: 'template-controller' }
            : { kind: 'existing', environmentId: detail.environment.id, expectedRevision: detail.environment.revision },
        target: { kind: 'new', installationId: 'installation-template-runtime' },
        destination: environmentKind === 'create' ? { kind: 'stored' }
            : { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
        bindings: [],
    });
    const machines = ['template-runtime', 'template-controller'].map(id => createPlainMachineRowFixture({ id, accountId: 'owner' }));
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => machines.find(machine => machine.id === id) ?? null).json(),
    }) });
    let environmentReads = 0;
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { select: () => {
        environmentReads++;
        return { body: { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) } };
    } });
    const result = DeploymentActionOutputSchemasV1['deployments.templates.instantiate'].parse(mode === 'preview'
        ? { kind: 'preview', review: { templateRef: input.templateRef, profiles: [], services: ['web'], bindings: [], generatedSecrets: [], domains: [] } }
        : { kind: 'applied', environmentId: detail.environment.id, revision: 2, targetLinkId: 'runtime-link',
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` }, savedSecrets: [] });
    homes.answer(serverId, '/v1/actions/deployments.templates.instantiate', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        expect(envelope.target).toEqual({ kind: 'machine', machineId: 'template-controller' });
        expect(envelope.input).toEqual({ ...input, mode, serverId: requireAccount().serverIdentityId });
        return { body: { v: 1, actionId: 'deployments.templates.instantiate', requestId: envelope.requestId, execution: { ok: true, result } } };
    } });
    const deps = createUiDeploymentActionDeps(requireAccount());
    expect(mode === 'preview'
        ? await deps.prepareDeploymentTemplateInstantiation!({ input, context: {} })
        : await deps.deploymentTemplateInstantiate!(input, {})).toEqual(mode === 'preview' && result.kind === 'preview'
            ? { input, preview: result.review } : result);
    expect(homes.requestsFor('/v1/actions/deployments.templates.instantiate')).toHaveLength(1);
    expect(environmentReads).toBe(environmentKind === 'existing' ? 1 : 0);
});

it('preserves a template Environment read refusal before issuing a Machine Action', async () => {
    const input = DeploymentActionInputSchemasV1['deployments.templates.instantiate'].parse({
        mode: 'apply', serverId, machineId: 'runtime', projectSourceId: 'source',
        templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
        environment: { kind: 'existing', environmentId: 'refused-environment', expectedRevision: 1 },
        target: { kind: 'new', installationId: 'installation-runtime' },
        destination: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` }, bindings: [],
    });
    homes.answer(serverId, 'GET /v1/deployments/environments/refused-environment', {
        status: 403, body: { ok: false, error: 'deployment_access_denied' },
    });
    expect(await createUiDeploymentActionDeps(requireAccount()).deploymentTemplateInstantiate!(input, {}))
        .toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    expect(homes.requestsFor('/v1/actions/deployments.templates.instantiate')).toHaveLength(0);
    expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);
});

it.each(['partial', 'refusal'] as const)('settles a %s template preview as an Action failure with its native reason', async scenario => {
    const writer = requireAccount();
    answerMachine('runtime');
    const input = DeploymentActionInputSchemasV1['deployments.templates.instantiate'].parse({
        mode: 'apply', serverId, machineId: 'runtime', projectSourceId: 'source',
        templateRef: { sourceId: 'apps', itemId: 'app', version: '1',
            ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
        environment: { kind: 'create', name: 'App', requestKey: 'app-preview',
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'runtime' },
        target: { kind: 'new', installationId: 'installation-runtime' },
        destination: { kind: 'stored' }, bindings: [],
    });
    const refusal = { ok: false as const, errorCode: 'deployment_content_unavailable',
        error: 'The template source is unavailable.', details: { sourceId: 'apps' } };
    homes.answer(serverId, '/v1/actions/deployments.templates.instantiate', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        expect(envelope.input).toMatchObject({ mode: 'preview' });
        return { body: { v: 1, actionId: 'deployments.templates.instantiate', requestId: envelope.requestId,
            execution: scenario === 'refusal' ? refusal
                : { ok: true, result: { kind: 'partial', phase: 'generation', savedSecrets: [],
                    errorCode: 'deployment_content_unavailable' } } } };
    } });
    const result = await createUiDeploymentActionDeps(writer).prepareDeploymentTemplateInstantiation!({ input,
        context: { actionRequestId: 'template-preview' } });
    expect(result).toEqual(scenario === 'refusal' ? { ...refusal, requestId: 'template-preview' }
        : { ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
});

it.each(['add', 'remove', 'verify', 'invalid target'] as const)(
    'routes Domain %s through its Environment controller and retains its typed outcome', async scenario => {
    const detail = createDeploymentEnvironmentDetailV1();
    const actionId = scenario === 'remove' ? 'deployments.domains.remove'
        : scenario === 'verify' ? 'deployments.domains.verify' : 'deployments.domains.add';
    const domainId = 'local-domain';
    const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId, environmentId: detail.environment.id,
        domainId, expectedRevision: detail.environment.revision, requestKey: 'local-domain-request',
        ...(actionId === 'deployments.domains.add' ? { targetLinkId: scenario === 'invalid target' ? 'missing-target' : detail.targetLinks[0]!.targetLink.id,
            expectedTargetLinkRevision: 1, ...content } : { expectedDomainRevision: 1 }) });
    const domain = { v: 1 as const, id: domainId, environmentId: detail.environment.id,
        targetLinkId: detail.targetLinks[0]!.targetLink.id, revision: 1, state: 'active' as const,
        ...content, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1 };
    const success = DeploymentActionOutputSchemasV1[actionId].parse({ ok: true,
        environmentId: detail.environment.id, revision: detail.environment.revision + 1, domain });
    const refusal = { ok: false as const, errorCode: 'target_mismatch', error: 'target_mismatch' };
    const saved: typeof domain[] = [];
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
        ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
    } });
    // Home/daemon HTTP are system boundaries. A public intent has no discovered
    // placements: only the receiving controller can admit and execute it.
    await answerControllerAction(actionId, detail.environment.controllerMachineId, (admitted, transport) => {
        expect(transport.target).toEqual({ kind: 'machine', machineId: detail.environment.controllerMachineId });
        expect(admitted).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
        if (scenario === 'add') saved.push(domain);
        return scenario === 'invalid target' ? refusal : success;
    }, result => result === refusal ? refusal : null);
    const domainPath = `/v1/deployments/environments/${detail.environment.id}/domains`;
    homes.answer(serverId, `POST ${domainPath}`, { status: 400, body: { ok: false, error: 'deployment_invalid' } });
    homes.answer(serverId, `GET ${domainPath}`, { select: () => ({ body: { ok: true,
        environmentId: detail.environment.id, revision: detail.environment.revision + 1, domains: saved, nextCursor: null } }) });
    const deps = createUiDeploymentActionDeps(requireAccount());
    expect(await deps.deploymentAction!(actionId, input, { ...uiHost, actionRequestId: 'domain-original' }))
        .toEqual(scenario === 'invalid target' ? { ...refusal, requestId: 'domain-original' } : success);
    expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
    expect(homes.requests.filter(request => request.path === domainPath && request.method === 'POST')).toHaveLength(0);
    if (scenario === 'add') expect(await deps.deploymentAction!('deployments.domains.list', {
        serverId, environmentId: detail.environment.id,
    }, {})).toMatchObject({ ok: true, domains: [domain] });
});

it.each([true, false])('routes current health through the selected native Machine after Environment admission (%s)', async admitted => {
    const detail = createDeploymentEnvironmentDetailV1();
    detail.environment.controllerMachineId = 'different-controller';
    const input = DeploymentActionInputSchemasV1['deployments.health.current'].parse({ serverId,
        environmentId: detail.environment.id, targetLinkId: detail.targetLinks[0]!.targetLink.id, machineId: 'health-controller' });
    const result = DeploymentActionOutputSchemasV1['deployments.health.current'].parse({ ok: true,
        environmentId: input.environmentId, targetLinkId: input.targetLinkId, observation: null });
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: admitted
        ? { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) }
        : { ok: false, error: 'deployment_access_denied' } });
    await answerControllerAction('deployments.health.current', input.machineId, (admittedInput, transport) => {
        expect(transport.target).toEqual({ kind: 'machine', machineId: input.machineId });
        expect(admittedInput).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
        return result;
    });
    expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.health.current', input,
        { ...uiHost, actionRequestId: 'current-health' })).toEqual(admitted ? result
            : { ok: false, errorCode: 'deployment_access_denied', error: 'deployment_access_denied', effectAttempted: false });
    expect(homes.requestsFor('/v1/actions/deployments.health.current')).toHaveLength(admitted ? 1 : 0);
    expect(homes.requestsFor('/v1/machines/different-controller')).toHaveLength(0);
});

describe('deployment record Actions retain receiving-daemon preparation', () => {
    it('observes a compact provider receipt through the Environment controller', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const environmentPath = `/v1/deployments/environments/${detail.environment.id}`;
        const input = DeploymentActionInputSchemasV1['deployments.receipts.observe'].parse({ serverId,
            environmentId: detail.environment.id, deploymentId: 'running-provider-receipt' });
        const result = DeploymentActionOutputSchemasV1['deployments.receipts.observe'].parse({ ok: true,
            environmentId: detail.environment.id, revision: 2, deploymentId: input.deploymentId,
            deploymentRevision: 2, state: 'succeeded' });
        homes.answer(serverId, `GET ${environmentPath}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        await answerControllerAction('deployments.receipts.observe', detail.environment.controllerMachineId, (admitted, transport) => {
            expect(transport.target).toEqual({ kind: 'machine', machineId: detail.environment.controllerMachineId });
            expect(admitted).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
            return result;
        });
        expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.receipts.observe', input,
            { ...uiHost, actionRequestId: 'observe-original' })).toEqual(result);
        expect(homes.requests.filter(request => request.serverId === serverId && request.method === 'GET'
            && new URL(request.path, request.serverUrl).pathname === environmentPath)).toHaveLength(1);
        expect(homes.requestsFor('/v1/actions/deployments.receipts.observe')).toHaveLength(1);
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
    });

    it.each(['forbidden', 'stale'] as const)('retains the server link refusal after private preparation for a %s Environment', async admission => {
        const detail = createDeploymentEnvironmentDetailV1();
        const environmentPath = `/v1/deployments/environments/${detail.environment.id}`;
        if (admission === 'forbidden') detail.environment.capabilities.manageTargets = false;
        homes.answer(serverId, `GET ${environmentPath}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const errorCode = admission === 'forbidden' ? 'deployment_access_denied' : 'deployment_conflict';
        await answerLinkController(detail.environment.controllerMachineId, () => ({ ok: false, error: errorCode }),
            () => ({ errorCode, error: errorCode }));
        const result = await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.targets.link', {
            serverId, environmentId: detail.environment.id,
            expectedRevision: detail.environment.revision + (admission === 'stale' ? 1 : 0),
            requestKey: 'unadmitted-link', role: 'runtime', targetId: 'own-server',
            machines: [{ machineId: 'runtime', installationId: 'installation-runtime' }],
        }, uiHost);
        expect(result).toMatchObject({ ok: false, errorCode: admission === 'forbidden' ? 'deployment_access_denied' : 'deployment_conflict' });
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        expect(homes.requests.filter(request => request.serverId === serverId && request.method === 'GET'
            && new URL(request.path, request.serverUrl).pathname === environmentPath)).toHaveLength(1);
        expect(homes.requestsFor('/v1/actions/deployments.targets.link')).toHaveLength(1);
    });

    it.each([['plain', false, false], ['e2ee', false, false], ['plain', true, false], ['e2ee', true, false],
        ['plain', false, true], ['e2ee', false, true], ['plain', true, true], ['e2ee', true, true]] as const)(
        'leaves Link publication to the controller under the captured %s Account (Team: %s, provider: %s)', async (mode, team, managed) => {
        if (mode === 'e2ee') {
            const secret = new Uint8Array(32).fill(27);
            account?.dispose();
            serverId = await homes.addHome({ name: 'Encrypted link', serverUrl: 'https://encrypted-link.test',
                serverIdentityId: 'srv_encrypted_link', accountId: 'owner', currentAccount: true, active: false,
                accountEncryptionMode: 'e2ee', credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }),
                    secret: encodeBase64(secret, 'base64url') } });
            homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
                body: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
            });
            account = await captureLazyActionAccountContext(serverId);
        }
        const writer = requireAccount();
        const base = createDeploymentEnvironmentDetailV1();
        const detail = team ? createDeploymentEnvironmentDetailV1({ environment: { ...base.environment,
            owner: { kind: 'team', teamId: 'source-team' } } }) : base;
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const provider = DeploymentTargetLinkProviderContentV1Schema.parse({ credentialPrincipal: { kind: 'account', accountId: 'owner',
            purpose: { consumer: { pluginId: 'example.data', localId: 'link' }, purpose: 'manage' },
            target: { kind: 'account', account: { service: { pluginId: 'example.data', localId: 'service' }, accountId: 'credential' } } },
            providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'branch' },
            providerEnvironment: { kind: 'native', selection: { branchId: 'branch' } } });
        const input = { serverId, environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
            requestKey: 'parent-first-link', role: 'runtime', targetId: 'own-server',
            machines: [{ machineId: 'runtime', installationId: 'installation-runtime' }], ...(managed ? {
                role: 'data', targetId: 'managed-data', targetKind: 'database', machines: [],
                provider: { ...provider, providerResourceOrigin: 'created' as const },
                source: { kind: 'plugin', contribution: { pluginId: 'example.data', localId: 'database' } },
            } : {}) };
        const linked = { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1,
            targetLinkId: 'linked-runtime', targetLinkRevision: 1 };
        const executor = createActionExecutor(createUiDeploymentActionDeps(writer) as ActionExecutorDeps);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
            runtimeAccountId: writer.accountId, serverId, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
                actions: { 'artifact.create': { approvalRequiredSurfaces: ['ui'] } } }) };
        const before = homes.requestsFor('/v1/artifacts').length;
        const prepared = await executor.prepare('deployments.targets.link', input, { ...context, actionRequestId: 'link-confirmed' });
        expect(prepared.kind).toBe('ready');
        expect(homes.requestsFor('/v1/artifacts')).toHaveLength(before);
        expect(homes.requestsFor(`/v1/deployments/environments/${detail.environment.id}/targets`)).toHaveLength(0);
        await answerLinkController(detail.environment.controllerMachineId, body => {
            expect(body).toEqual(DeploymentActionInputSchemasV1['deployments.targets.link'].parse({ ...input, serverId: writer.serverIdentityId }));
            return linked;
        });
        if (prepared.kind !== 'ready') throw new Error('Expected a parent invocation ready for the UI confirmation');
        expect(await prepared.invocation.run())
            .toMatchObject({ ok: true, result: linked });
        expect(homes.requestsFor('/v1/artifacts')).toHaveLength(before);
        expect(homes.requestsFor('/v1/actions/artifact.create')).toHaveLength(0);
    });

    it.each(['accountChanged', 'cancelled'] as const)('does not prepare link content after %s during parent confirmation', async withdrawal => {
        const writer = requireAccount();
        const detail = createDeploymentEnvironmentDetailV1();
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const abort = new AbortController();
        const executor = createActionExecutor(createUiDeploymentActionDeps(writer) as ActionExecutorDeps);
        const before = homes.requestsFor('/v1/artifacts').length;
        const prepared = await executor.prepare('deployments.targets.link', { serverId, environmentId: detail.environment.id,
            expectedRevision: detail.environment.revision, requestKey: 'withdrawn-link', role: 'runtime', targetId: 'own-server',
            machines: [{ machineId: 'runtime', installationId: 'installation-runtime' }] }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: writer.accountId,
            serverId, signal: abort.signal, actionRequestId: 'withdrawn-link',
        });
        expect(prepared.kind).toBe('ready');
        if (prepared.kind !== 'ready') throw new Error('Expected a parent invocation ready for confirmation');
        if (withdrawal === 'accountChanged') await homes.switchAccount(serverId, 'replacement-owner', { currentAccount: true });
        else abort.abort();
        if (withdrawal === 'accountChanged') await expect(prepared.invocation.run()).rejects.toMatchObject({ code: 'action_account_scope_changed' });
        else expect(await prepared.invocation.run()).toMatchObject({ ok: false });
        expect(homes.requestsFor('/v1/artifacts')).toHaveLength(before);
        expect(homes.requestsFor(`/v1/deployments/environments/${detail.environment.id}/targets`)).toHaveLength(0);
    });

    it('requires a creation host selection before any Machine, Action or Artifact request', async () => {
        const input = { serverId, projectSourceId: 'project', requestKey: 'unselected-create', name: 'App',
            protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
            definition: { from: 'image' as const, image: 'nginx:1', port: 80 } };
        const priorRequests = homes.requests.length;
        const result = await createUiDeploymentActionDeps(requireAccount()).prepareDeploymentEnvironmentCreate!({ input,
            context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId } });
        expect(result).toEqual({ ok: false, errorCode: 'client_required', error: 'client_required' });
        expect(homes.requests.slice(priorRequests)).toEqual([]);
    });

    it.each(['prepare', 'preview'] as const)('prepares ordinary creation on the selected runtime and returns the reviewed controller and protected refs (%s)', async ingress => {
        const actionId = 'deployments.environments.create';
        const input = { serverId, projectSourceId: 'project', requestKey: 'review-create', name: 'App',
            protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
            definition: { from: 'image' as const, image: 'nginx:1', port: 80 },
            firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'installation-runtime' }] } };
        const prepared = { serverId, projectSourceId: 'project', requestKey: input.requestKey,
            protection: input.protection, purpose: input.purpose, deployerMode: input.deployerMode,
            controllerMachineId: 'project-controller', buildMachineId: 'project-builder',
            contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
        const review = { creationDefaults: { values: { buildMachineId: 'project-builder', controllerMachineId: 'project-controller', retainPreviousDeployments: 0 },
            sources: { buildMachineId: 'project', controllerMachineId: 'project', retainPreviousDeployments: 'project' } },
            creationDefaultsBasis: { projectSourceId: 'project', sourceRevision: 2, projectDefaultsRevision: 3, content: null } };
        // The installed daemon response is the genuine transport boundary; its
        // real Source/default/Artifact composition has CLI coverage in both modes.
        await answerControllerAction(actionId, 'runtime', (admitted, transport) => {
            expect(transport.target).toEqual({ kind: 'machine', machineId: 'runtime' });
            expect(admitted).toEqual({ ...input, mode: 'preview', serverId: requireAccount().serverIdentityId });
            return { kind: 'preview', input: prepared, review };
        });
        const deps = createUiDeploymentActionDeps(requireAccount());
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const }, serverId };
        const result = ingress === 'prepare' ? await deps.prepareDeploymentEnvironmentCreate!({ input, context })
            : await deps.deploymentAction!(actionId, { ...input, mode: 'preview' }, context);
        expect(result).toEqual(ingress === 'prepare' ? { input: prepared, preview: review }
            : { kind: 'preview', input: prepared, review });
        expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
        expect(homes.requests.some(request => request.path.includes('/deployments/environments'))).toBe(false);
    });

    it.each(['prepared', 'approval'] as const)('prepares a pinned catalog entry on the explicitly selected Machine without reading an Environment (%s)', async outcome => {
        const actionId = 'deployments.publish.prepare';
        const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId, machineId: 'catalog-target',
            installationId: 'installation-catalog-target', projectSourceId: 'project', sourceRevision: 2,
            templateRef: { sourceId: 'apps', itemId: 'app', version: '1',
                ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } } });
        const result = outcome === 'approval'
            ? ActionApprovalRequestCreatedResultSchema.parse({ kind: 'approval_request_created', actionId, artifactId: 'catalog-read-approval' })
            : DeploymentActionOutputSchemasV1[actionId].parse({ kind: 'prepared', templateRef: input.templateRef,
            project: { projectSourceId: 'project', sourceRevision: 2, owner: { kind: 'team', teamId: 'team' } },
            machine: { machineId: input.machineId, installationId: input.installationId },
            template: { schemaVersion: 1, title: 'App', compose: { document: 'services:\n  web:\n    image: nginx:1\n',
                profiles: [], services: ['web'] }, variables: [], generatedSecrets: [], domains: [], volumes: [] },
            creationDefaults: { values: { retainPreviousDeployments: 1 }, sources: { retainPreviousDeployments: 'builtin' } } });
        await answerControllerAction(actionId, input.machineId, (admitted, transport) => {
            expect(transport.target).toEqual({ kind: 'machine', machineId: input.machineId });
            expect(admitted).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
            return result;
        });
        const mounted = requireAccount();
        const executor = createActionExecutor(createUiDeploymentActionDeps(mounted) as ActionExecutorDeps);
        expect(await prepareCatalogAppPublish(input, mounted.accountLifetime,
            (id, args, options) => executor.execute(id, args, { ...uiHost, actionRequestId: 'catalog-entry',
                serverId, runtimeAccountId: 'owner', signal: options?.signal }))).toEqual(result);
        expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
        expect(homes.requests.some(request => request.path.includes('/deployments/environments'))).toBe(false);
    });
    it.each(['prepared', 'patch'] as const)('routes admitted binding edits to the controller without creating a UI candidate (%s)', async kind => {
        const base = createDeploymentEnvironmentDetailV1();
        const detail = createDeploymentEnvironmentDetailV1({ environment: { ...base.environment, controllerMachineId: 'bindings-controller' } });
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const selectors = { serverId, environmentId: detail.environment.id, expectedRevision: detail.environment.revision };
        const input = kind === 'patch' ? { ...selectors, set: [{ purpose: 'variable' as const, phase: 'runtime' as const,
            name: 'PORT', source: { kind: 'value' as const, value: '3000' } }], remove: [] }
            : { ...selectors, ...content, referencedSavedSecretRevisions: [] };
        const result = { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1 };
        await answerControllerAction('deployments.bindings.set', 'bindings-controller', (admitted, transport) => {
            expect(transport.target).toEqual({ kind: 'machine', machineId: 'bindings-controller' });
            expect(admitted).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
            return result;
        });
        const beforeArtifacts = homes.requestsFor('/v1/artifacts').length;
        expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.bindings.set', input,
            { ...uiHost, actionRequestId: 'approved-bindings' })).toEqual(result);
        expect(homes.requestsFor('/v1/actions/deployments.bindings.set')).toHaveLength(1);
        expect(homes.requestsFor('/v1/artifacts')).toHaveLength(beforeArtifacts);
        expect(homes.requests.some(request => request.path.endsWith('/secret-launch-admission') || request.path.endsWith('/bindings'))).toBe(false);
    });
    it('returns the controller binding refusal without local secret admission or artifact writes', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const refusal = { ok: false as const, errorCode: 'secret_missing', error: 'secret_missing' };
        await answerControllerAction('deployments.bindings.set', detail.environment.controllerMachineId,
            () => refusal, () => refusal);
        expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.bindings.set', {
            serverId, environmentId: detail.environment.id, expectedRevision: detail.environment.revision, set: [], remove: [],
        }, uiHost)).toMatchObject({ ok: false, errorCode: 'secret_missing' });
        expect(homes.requests.some(request => request.path.endsWith('/secret-launch-admission') || request.path === '/v1/artifacts')).toBe(false);
    });
    it.each([
        ['deployments.health.read', 'health', true],
        ['deployments.drift.read', 'drift', true],
        ['deployments.drift.read', 'referenceFacts', true],
        ['deployments.logs.read', 'runtime', true],
        ['deployments.logs.read', 'build', true],
        ['deployments.health.read', 'health', false],
    ] as const)('relays native %s/%s to the selected Machine only after Environment admission (%s)', async (actionId, kind, admitted) => {
        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.controllerMachineId = 'different-controller';
        const machineId = kind === 'build' ? 'selected-builder' : 'selected-target';
        let environmentReads = 0;
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { select: () => {
            environmentReads++;
            return { body: admitted ? { ok: true, environment: detail.environment,
                targetLinks: detail.targetLinks.map(item => item.targetLink) } : { ok: false, error: 'deployment_access_denied' } };
        } });
        const target = { environmentId: detail.environment.id, deploymentId: 'retained-receipt',
            targetLinkId: detail.targetLinks[0]!.targetLink.id, machineId, installationId: `installation-${machineId}` };
        const service = { kind: 'deployment' as const, machineId, environmentId: target.environmentId,
            environmentInstanceId: 'instance', composeService: 'app', serviceId: 'instance/app' };
        const cursor = { sourceRevision: 'native-source-a', token: 'next-window' };
        // These are HTTP boundary responses in the canonical schemas; no native observer is replaced internally.
        const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId, ...target,
            ...(kind === 'health' ? { service } : kind === 'drift' ? { service, expectedRevision: 1 }
                : kind === 'referenceFacts' ? { projection: kind, expectedRevision: 1 }
                    : kind === 'build' ? { kind, cursor } : { kind, service, cursor }) });
        const result = DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, ...target,
            ...(kind === 'health' ? { service, observedAtMs: null, freshness: 'unavailable', native: null, health: 'unknown', evidence: [] }
                : kind === 'drift' ? { service, revision: 1, observedAtMs: null, freshness: 'unavailable', status: 'unknown', differingFields: [], missingFields: [] }
                    : kind === 'referenceFacts' ? { projection: kind, revision: 1,
                        referenceFacts: [{ name: 'DATABASE_URL', phase: 'runtime', status: 'unknown' }] }
                    : { kind, ...(kind === 'runtime' ? { service } : {}), logs: { kind: 'unavailable', reason: 'secret_redaction_unavailable' } }) });
        await answerControllerAction(actionId, machineId, (admittedInput, transport) => {
            expect(environmentReads).toBe(1);
            expect(transport.target).toEqual({ kind: 'machine', machineId });
            expect(admittedInput).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
            return result;
        });
        const actual = await createUiDeploymentActionDeps(requireAccount()).deploymentAction!(actionId, input,
            { ...uiHost, actionRequestId: `native-${kind}` });
        expect(actual).toEqual(admitted ? result
            : { ok: false, errorCode: 'deployment_access_denied', error: 'deployment_access_denied', effectAttempted: false });
        expect(environmentReads).toBe(1);
        expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(admitted ? 1 : 0);
        expect(homes.requestsFor('/v1/machines/different-controller')).toHaveLength(0);
        if (!admitted) expect(homes.requestsFor(`/v1/machines/${machineId}`)).toHaveLength(0);
    });

    it.each(['build', 'runtime'] as const)('reads addressed %s logs through the public front door while the focused Home is signed out', async kind => {
        const detail = createDeploymentEnvironmentDetailV1();
        const machineId = 'retained-log-machine';
        let environmentReads = 0;
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { select: () => {
            environmentReads++;
            return { body: { ok: true, environment: detail.environment,
                targetLinks: detail.targetLinks.map(item => item.targetLink) } };
        } });
        const target = { environmentId: detail.environment.id, deploymentId: 'retained-receipt',
            targetLinkId: detail.targetLinks[0]!.targetLink.id, machineId, installationId: `installation-${machineId}` };
        const service = { kind: 'deployment' as const, machineId, environmentId: target.environmentId,
            environmentInstanceId: 'instance', composeService: 'app', serviceId: 'instance/app' };
        const input = DeploymentActionInputSchemasV1['deployments.logs.read'].parse({ serverId, ...target, kind,
            ...(kind === 'runtime' ? { service } : { tail: true }) });
        const result = DeploymentActionOutputSchemasV1['deployments.logs.read'].parse({ ok: true, ...target, kind,
            ...(kind === 'runtime' ? { service } : {}), logs: { kind: 'unavailable', reason: 'secret_redaction_unavailable' } });
        const readers: unknown[] = [];
        await answerControllerAction('deployments.logs.read', machineId, (admitted, transport) => {
            readers.push({ surface: transport.invocation?.surface, authority: transport.invocation?.authority });
            expect(transport.target).toEqual({ kind: 'machine', machineId });
            expect(admitted).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
            return result;
        });
        const focusedHome = await homes.addHome({ name: 'Signed out focused Home',
            serverUrl: 'https://signed-out-focused-home.test', accountId: null });
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        // Explicit caller custody still wins: its missing credentials must not borrow the operand Home's Account.
        await expect(execute('deployments.logs.read', input, { ...uiHost, serverId: focusedHome }))
            .resolves.toEqual({ ok: false, errorCode: 'action_home_signed_out', error: 'action_home_signed_out' });
        const actual = await execute('deployments.logs.read', input, uiHost);
        expect(actual, JSON.stringify(actual)).toMatchObject({ ok: true, result });
        // The live collector supplies an explicit non-default Home and Account.
        const addressed = await execute('deployments.logs.read', input,
            { ...uiHost, serverId, expectedAccountId: 'owner' });
        expect(addressed, JSON.stringify(addressed)).toMatchObject({ ok: true, result });
        expect(environmentReads).toBe(kind === 'build' ? 2 : 4);
        expect(homes.requestsFor('/v1/actions/deployments.logs.read')).toHaveLength(2);
        // The computer hides secret values from an Agent, so an Agent's read never arrives as the person's.
        expect(await execute('deployments.logs.read', input, { surface: 'agent', authority: 'account_automation',
            actionCaller: { kind: 'host' }, serverId, expectedAccountId: 'owner' })).toMatchObject({ ok: true, result });
        expect(readers).toEqual([{ surface: 'ui', authority: 'present_user' }, { surface: 'ui', authority: 'present_user' },
            { surface: 'agent', authority: 'account_automation' }]);
        expect(homes.requests.filter(request => request.serverId === focusedHome)).toHaveLength(0);
    });

    it.each([
        { platform: 'web', assigned: false },
        { platform: 'ios', assigned: false },
        { platform: 'web', assigned: true },
    ])('records Stop for the exact receipt when the controller is absent before dispatch ($platform, assigned: $assigned)', async ({ platform, assigned }) => {
        requireAccount().dispose();
        await homes.reset();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
        await seedDeploymentTransportHome();
        const detail = createDeploymentEnvironmentDetailV1();
        const environment = assigned ? detail.environment : createDeploymentEnvironmentHeaderV1({
            controllerMachineId: null, buildMachineId: undefined,
        });
        const targetLinks = assigned ? detail.targetLinks.map(item => item.targetLink) : [createDeploymentTargetLinkHeaderV1({
            environmentId: environment.id, targetKind: 'vercel', machines: [], members: [],
            source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'targets-inspect-v1' } },
        })];
        const input = { serverId, environmentId: detail.environment.id, deploymentId: 'receipt', expectedReceiptRevision: 3 };
        const result = { ok: true as const, environmentId: input.environmentId, revision: 4,
            deploymentId: input.deploymentId, deploymentRevision: 4, state: 'outcome_unknown' as const };
        const environmentPath = `/v1/deployments/environments/${input.environmentId}`;
        let environmentReads = 0;
        homes.answer(serverId, `GET ${environmentPath}`, { select: () => {
            environmentReads++;
            return { body: { ok: true, environment, targetLinks } };
        } });
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => null).json(),
        }) });
        const path = `${environmentPath}/deployments/${input.deploymentId}/transitions`;
        homes.answer(serverId, `POST ${path}`, { select: body => {
            expect(DeploymentCancelTransitionInputV1Schema.parse(body)).toEqual({
                ...input, serverId: requireAccount().serverIdentityId, kind: 'cancel',
            });
            return { body: result };
        } });
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const stopped = await createFrontDoorActionExecute()('deployments.cancel', input, {
            ...uiHost, serverId, expectedAccountId: requireAccount().accountId, actionRequestId: 'cancel-original',
        });
        expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result });
        expect(environmentReads).toBe(1);
        expect(homes.requestsFor('/v1/actions/deployments.cancel')).toHaveLength(0);
        expect(homes.requestsFor('/v1/artifacts')).toHaveLength(0);
        expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(assigned ? 1 : 0);
        expect(homes.requestsFor(path)).toHaveLength(1);
    });

    it.each([['use', 'execute'], ['manage', 'execute'], ['use', 'prepare'], ['manage', 'prepare']] as const)(
        'preserves the receiving Create admission through the public UI executor (%s, %s)', async (role, ingress) => {
        const input = { serverId, projectSourceId: 'source', requestKey: `create-${role}`,
            protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
            controllerMachineId: 'create-controller', ...content };
        // The genuine daemon HTTP boundary owns admission; the UI must retain its typed result.
        const result = role === 'use' ? { ok: false as const, error: 'deployment_access_denied' as const }
            : { ok: true as const, environmentId: 'environment-new', revision: 1 };
        await answerControllerAction('deployments.environments.create', input.controllerMachineId, (_admitted, transport) => {
            expect(transport.target).toEqual({ kind: 'machine', machineId: input.controllerMachineId });
            return result;
        }, () => result.ok ? null : { errorCode: result.error, error: result.error });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { ...uiHost, serverId, expectedAccountId: 'owner' };
        const actual = await (async () => {
            if (ingress === 'execute') return executor.execute('deployments.environments.create', input, context);
            const prepared = await executor.prepare('deployments.environments.create', input, context);
            expect(prepared.kind).toBe('ready');
            expect(homes.requestsFor('/v1/actions/deployments.environments.create')).toHaveLength(0);
            if (prepared.kind !== 'ready') throw new Error(JSON.stringify(prepared));
            return prepared.invocation.run();
        })();
        expect(actual).toMatchObject(role === 'use'
            ? { ok: false, errorCode: 'deployment_access_denied' }
            : { ok: true, result });
        expect(homes.requestsFor('/v1/actions/deployments.environments.create')).toHaveLength(1);
        expect(homes.requestsFor('/v1/deployments/environments')).toHaveLength(0);
    });

    it.each(['exact', 'target', 'Home', 'Account', 'input', 'automation'] as const)(
        'keeps native Account consent bound through controller selection (%s)', async changed => {
        const writer = requireAccount();
        const detail = createDeploymentEnvironmentDetailV1();
        const input = { serverId: writer.serverIdentityId!, environmentId: detail.environment.id, expectedRevision: 1, ...content };
        homes.answer(serverId, `GET /v1/deployments/environments/${input.environmentId}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const original = bindPresentUserActionConfirmation('deployments.environments.update', input, {
            ...uiHost, serverId, serverIdentityId: writer.serverIdentityId, runtimeAccountId: writer.accountId,
            actionRequestId: `native-controller-${changed}`,
        }, 'R'.repeat(43));
        if (!original.presentUserConfirmation) throw new Error('Expected the native Account confirmation');
        const confirmation = { ...original.presentUserConfirmation,
            ...(changed === 'target' ? { target: { kind: 'machine' as const, machineId: 'other-controller' } } : {}),
            ...(changed === 'Home' ? { serverId: 'other-home' } : {}),
            ...(changed === 'Account' ? { accountId: 'other-account' } : {}),
        };
        const context = { ...original, presentUserConfirmation: confirmation,
            ...(changed === 'automation' ? { surface: 'agent' as const, authority: 'account_automation' as const } : {}) };
        let received = false;
        await answerControllerAction('deployments.environments.update', detail.environment.controllerMachineId, (admittedInput, transport) => {
            received = true;
            if (!('authentication' in transport.authorization.binding)) throw new Error('Expected Account authentication');
            const admitted = admitPresentUserConfirmationV1('deployments.environments.update', admittedInput, {
                surface: transport.invocation.surface,
                authority: resolveInvocationAuthority({ credential: transport.authorization.binding.authentication.kind,
                    surface: transport.invocation.surface, actionId: 'deployments.environments.update' }),
                actionCaller: transport.invocation.caller, presentUserConfirmation: transport.invocation.presentUserConfirmation,
                serverId, serverIdentityId: writer.serverIdentityId, runtimeAccountId: writer.accountId,
                actionRequestId: transport.requestId, externalActionTarget: transport.target,
                externalActionExecutionAuthorization: transport.authorization,
            });
            expect(admitted !== null).toBe(changed === 'exact');
            expect(transport.invocation.presentUserConfirmation?.reviewDigest).toBe('R'.repeat(43));
            if (changed === 'exact') expect(transport.invocation.presentUserConfirmation?.target).toEqual(transport.target);
            else if (changed === 'target') expect(transport.invocation.presentUserConfirmation?.target).toEqual(confirmation.target);
            return { ok: true, environmentId: input.environmentId, revision: 2 };
        });
        const result = await createUiDeploymentActionDeps(writer).deploymentAction!('deployments.environments.update', {
            ...input, ...(changed === 'input' ? { expectedRevision: 2 } : {}),
        }, context);
        if (changed === 'automation') expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        expect(received).toBe(changed !== 'automation');
    });

    it('resolves update placement from the admitted current Environment and preserves daemon normalization refusal', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.controllerMachineId = 'current-controller';
        answerMachine('current-controller');
        const path = `/v1/deployments/environments/${detail.environment.id}`;
        let reads = 0;
        let writes = 0;
        homes.answer(serverId, `GET ${path}`, { select: () => { reads++; return { body: { ok: true, environment: detail.environment,
            targetLinks: detail.targetLinks.map(item => item.targetLink) } }; } });
        homes.answer(serverId, `PATCH ${path}`, { select: () => { writes++; return { body: { ok: true, environmentId: detail.environment.id, revision: 2 } }; } });
        const input = { serverId, environmentId: detail.environment.id, expectedRevision: 1, ...content };
        homes.answer(serverId, '/v1/actions/deployments.environments.update', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(envelope.target).toEqual({ kind: 'machine', machineId: 'current-controller' });
            expect(envelope.input).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
            return { body: { v: 1, actionId: 'deployments.environments.update', requestId: envelope.requestId,
                execution: { ok: false, errorCode: 'needs_repository', error: 'needs_repository' } } };
        } });
        expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.environments.update', input,
            { actionRequestId: 'update-original' })).toMatchObject({ ok: false, errorCode: 'needs_repository' });
        expect(homes.requestsFor('/v1/actions/deployments.environments.update')).toHaveLength(1);
        expect(writes).toBe(0);
        expect(reads).toBe(1);
    });

    it('saves a hosted funnel through Home when the Environment has no controller', async () => {
        const environment = createDeploymentEnvironmentHeaderV1({ controllerMachineId: null });
        const path = `/v1/deployments/environments/${environment.id}`;
        homes.answer(serverId, `GET ${path}`, { body: { ok: true, environment, targetLinks: [] } });
        const funnel = { expectedRevision: 0, steps: [{ event: 'checkout' }, { event: 'purchase' }] };
        homes.answer(serverId, `PATCH ${path}`, { select: body => {
            expect(body).toMatchObject({ environmentId: environment.id, expectedRevision: environment.revision,
                ...content, hostedTelemetryFunnel: funnel });
            expect(body).not.toHaveProperty('patch');
            return { body: { ok: true, environmentId: environment.id, revision: environment.revision + 1 } };
        } });
        expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.environments.update', {
            serverId, environmentId: environment.id, expectedRevision: environment.revision,
            ...content, patch: { telemetryFunnel: funnel },
        }, uiHost)).toMatchObject({ ok: true, revision: environment.revision + 1 });
        expect(homes.requestsFor('/v1/actions/deployments.environments.update')).toHaveLength(0);
    });

    it('rejects a foreign Home before controller discovery or record transport', async () => {
        const input = { serverId: 'foreign', projectSourceId: 'source', requestKey: 'foreign-create',
            protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
            controllerMachineId: 'controller', ...content };
        const before = homes.requests.length;
        expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.environments.create', input, {}))
            .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(homes.requests.slice(before)).toHaveLength(0);
    });

    it.each(['deployments.promote', 'deployments.teardown', 'deployments.rollback'] as const)('relays %s to the current destination controller until its receipt settles', async actionId => {
        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.controllerMachineId = 'destination-controller';
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const intent = { serverId, environmentId: detail.environment.id, expectedRevision: 1, requestKey: 'effect-a',
            targetLinkId: 'target-link', expectedTargetLinkRevision: 1, ...content };
        const input = actionId === 'deployments.promote' ? { serverId, environmentId: detail.environment.id,
            sourceEnvironmentId: 'staging', sourceDeploymentId: 'receipt-a', requestKey: 'promote-parent',
            artifact: 'image' as const } : actionId === 'deployments.rollback'
            ? { serverId, environmentId: detail.environment.id, deploymentId: 'retained-receipt', requestKey: 'rollback-parent' }
            : { ...intent, reason: 'manual' as const };
        const receipt = { ok: true as const, environmentId: detail.environment.id, revision: 2,
            deploymentId: 'settled-receipt', deploymentRevision: 2, state: 'succeeded' as const };
        const storagePath = `/v1/deployments/environments/${detail.environment.id}/${actionId.slice('deployments.'.length)}`;
        let storageWrites = 0;
        homes.answer(serverId, `POST ${storagePath}`, { select: () => { storageWrites++; return { body: { ...receipt, state: 'queued' } }; } });
        await answerControllerAction(actionId, 'destination-controller', (admitted, transport) => {
            expect(transport.target).toEqual({ kind: 'machine', machineId: 'destination-controller' });
            expect(admitted).toEqual({ ...input, serverId: requireAccount().serverIdentityId });
            expect(transport.invocation).toMatchObject({ surface: 'ui', authority: 'present_user' });
            return receipt;
        }, undefined, { id: detail.environment.projectSourceId, revision: 1 });
        const beforeArtifacts = homes.requestsFor('/v1/artifacts').length;
        const deps = createUiDeploymentActionDeps(requireAccount());
        if (actionId === 'deployments.rollback' || actionId === 'deployments.promote') {
            expect(await createActionExecutor(deps as ActionExecutorDeps).execute(actionId, input, bindPresentUserActionConfirmation(actionId, input, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId, runtimeAccountId: requireAccount().accountId, actionRequestId: 'receipt-original',
                actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
                    actions: { 'artifact.create': { approvalRequiredSurfaces: ['ui'] } } }),
            }))).toMatchObject({ ok: true, result: receipt });
        } else expect(await deps.deploymentAction!(actionId, input, { ...uiHost, actionRequestId: 'receipt-original' })).toEqual(receipt);
        expect(homes.requestsFor('/v1/artifacts')).toHaveLength(beforeArtifacts);
        expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
        expect(storageWrites).toBe(0);
    });
});


it.each(['retained child', 'cold preview', 'template refusal', 'explicit conflict', 'prepared child'] as const)(
    'routes authored preview Create mint through its retained controller (%s)', async scenario => {
    const actionId = 'deployments.environments.create';
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const base = createDeploymentEnvironmentDetailV1().environment;
    const template = { ...base, id: 'preview-template', controllerMachineId: 'template-controller' };
    const child = { ...base, id: 'retained-preview', controllerMachineId: 'retained-controller',
        purpose: 'preview' as const, previewTemplateEnvironmentId: template.id, previewRepositoryId: 'repository',
        previewPullRequestId: 'pull-request', previewTargetLinkId: 'original-runtime' };
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'owner/app' } as const;
    const preview = { templateEnvironmentId: template.id, expectedTemplateRevision: template.revision,
        pullRequestId: child.previewPullRequestId, runtimeTargetLinkId: child.previewTargetLinkId };
    const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId: requireAccount().serverIdentityId, projectSourceId: template.projectSourceId,
        requestKey: 'ui-retained-preview', protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
        ...(scenario === 'prepared child' ? { ...content, controllerMachineId: child.controllerMachineId, preview }
            : { mode: 'preview', preview: { ...preview, headSha: 'a'.repeat(40), provenance: { v: 1,
                templateEnvironmentId: template.id, runtimeTargetLinkId: child.previewTargetLinkId, repository,
                pullRequestId: child.previewPullRequestId, pullRequestNumber: 7, author: { id: 'author', login: 'author' },
                headRepository: repository } } }) });
    const coldPreview = scenario === 'cold preview' || scenario === 'template refusal';
    const rollback = { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' } as const;
    homes.answer(serverId, `GET /v1/deployments/environments/${template.id}`, scenario === 'template refusal'
        ? { status: 503, body: rollback } : { body: { ok: true, environment: template, targetLinks: [] } });
    let pages = 0;
    homes.answer(serverId, 'GET /v1/deployments/environments', { select: (_body, request) => {
        pages++;
        const cursor = new URL(request.url).searchParams.get('cursor');
        return { body: DeploymentActionOutputSchemasV1['deployments.environments.list'].parse({ ok: true,
            items: coldPreview ? [] : cursor === 'retained-page' ? [child]
                : [{ ...child, id: 'other-runtime-preview', previewTargetLinkId: 'different-runtime' }],
            nextCursor: coldPreview || cursor === 'retained-page' ? null : 'retained-page', coverage: 'complete' }) };
    } });
    const machineId = coldPreview ? template.controllerMachineId : child.controllerMachineId;
    const result = scenario === 'prepared child' ? { ok: true, environmentId: child.id, revision: child.revision }
        : { kind: 'preview', input: { ...input, controllerMachineId: machineId }, review: {
            creationDefaults: { values: { retainPreviousDeployments: 1 }, sources: { retainPreviousDeployments: 'builtin' } } } };
    await answerControllerAction(actionId, machineId, (admitted, transport) => {
        expect(transport.target).toEqual({ kind: 'machine', machineId });
        expect(admitted).toEqual(input);
        return result;
    });
    // Prepared execution reaches the real Machine-wake reader, whose app-owned
    // Sync singleton must be loaded through the same canonical test bridge.
    const syncBridge = scenario === 'prepared child' ? await loadSyncSingletonForTests() : undefined;
    const actual = await createDefaultActionExecutor().executeConfirmed(actionId, input, { ...uiHost,
        serverId, expectedAccountId: 'owner', actionRequestId: 'ui-preview-routing',
        ...(scenario === 'explicit conflict' ? { externalActionTarget: { kind: 'machine', machineId: template.controllerMachineId } as const } : {}) })
        .finally(() => syncBridge?.dispose());
    if (scenario === 'template refusal') {
        expect(actual).toMatchObject({ ok: false, errorCode: rollback.error, details: rollback });
    } else {
        expect(actual, actual.ok ? 'success' : `failure:${actual.errorCode}`).toMatchObject(scenario === 'explicit conflict'
            ? { ok: false, errorCode: 'target_not_local' } : { ok: true, result });
    }
    expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(scenario === 'explicit conflict' || scenario === 'template refusal' ? 0 : 1);
    expect(homes.requestsFor('/v1/artifacts')).toHaveLength(0);
    expect(pages).toBe(scenario === 'prepared child' ? 0 : coldPreview ? 1 : 2);
});

it.each(['historical own UI', 'web terminal Session'] as const)('consumes one approved Environment create across the receiving Machine admission (%s)', async originKind => {
    const actionId = 'deployments.environments.create';
    const terminalProposal = originKind === 'web terminal Session';
    if (terminalProposal) {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        account?.dispose();
        const secret = new Uint8Array(32).fill(27);
        serverId = await homes.addHome({ name: 'Encrypted create approval', serverUrl: 'https://encrypted-create.test',
            serverIdentityId: 'srv_encrypted_create', accountId: 'owner', currentAccount: true, active: false,
            accountEncryptionMode: 'e2ee', credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }),
                secret: encodeBase64(secret, 'base64url') } });
        homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
            body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: 'srv_encrypted_create', accountId: 'owner' }),
        });
        account = await captureLazyActionAccountContext(serverId);
    }
    await homes.requireUiApproval(serverId, actionId);
    const writer = requireAccount();
    const { createApprovalArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
    const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId: writer.serverIdentityId, projectSourceId: 'source',
        requestKey: 'reviewed-ui-create', controllerMachineId: 'create-controller', ...content,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers' });
    const effects: unknown[] = [];
    const admissions: unknown[] = [];
    const boundaryObservations: unknown[] = [];
    const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
        actionAutomations: answerReceivingDeploymentAutomations(writer),
        approvalsCreate: ({ request }) => createApprovalArtifact({ request, accountId: writer.accountId,
            read: id => writer.readArtifact(id, { fresh: true, ownerOnly: true }),
            create: async (artifactId, header, body, idScope) =>
                (await writer.createArtifactDocument({ artifactId, header, body, idScope })).artifact }),
        deploymentAction: async (_actionId, admitted) => {
            effects.push(admitted);
            return { ok: true, environmentId: 'created-environment', revision: 1 };
        },
    }));
    const { encryption } = await writer.resolveAccountEncryption();
    if (!writer.serverIdentityId) throw new Error('Expected Home identity');
    // Machine HTTP is the boundary. Its receiving policy and approval identity
    // are production Protocol owners using the same Account Artifact storage.
    let receivingRequest: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse> | null = null;
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: writer.endpointUrl,
        serverIdentityId: writer.serverIdentityId, accountId: writer.accountId, machineId: input.controllerMachineId!,
        actionId, tokenEpoch: 0, requesterInvocation: 'required', ...(encryption ? { encryption } : {}),
        execute: async (admitted, transport) => {
            if (!receivingRequest?.executionAuthorization) throw new Error('Expected Home authorization at Machine ingress');
            expect(transport.invocation).toMatchObject({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
                presentUserConfirmation: { actionId } });
            const result = await receiver.execute(actionId, admitted, {
                surface: transport.invocation.surface, authority: transport.invocation.authority,
                actionCaller: transport.invocation.caller, presentUserConfirmation: transport.invocation.presentUserConfirmation,
                serverId, serverIdentityId: writer.serverIdentityId,
                runtimeAccountId: writer.accountId, externalActionTarget: transport.target,
                externalActionExecutionAuthorization: receivingRequest.executionAuthorization,
                actionRequestId: transport.requestId, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
                    actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }) });
            admissions.push(result);
            return result.ok ? result.result : result;
        },
        failure: result => result && typeof result === 'object' && 'ok' in result && result.ok === false
            && 'errorCode' in result && typeof result.errorCode === 'string'
            ? { errorCode: result.errorCode, error: result.errorCode } : null,
    });
    for (const path of [`/v1/machines/${input.controllerMachineId}`, '/v1/machines/read-batch',
        bindExternalActionExecutionAuthorizationHttpPathV1(actionId), `/v1/actions/${actionId}`]) {
        homes.answer(serverId, path, { select: async (body, request) => {
            const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            if (parsed.success) receivingRequest = parsed.data;
            boundaryObservations.push({ path: new URL(request.url).pathname, authorizedRequest: parsed.success,
                privateRequester: parsed.success && Boolean(parsed.data.executionAuthorization?.requesterAccountContext) });
            const response = await boundary.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected receiving Machine HTTP boundary');
            return { status: response.status, body: await response.json() };
        } });
    }
    // Retain a pre-ruling UI self-request through the real origin and Artifact
    // producers; new person-owned UI Actions must no longer create this request.
    const { buildApprovalExecutionOriginV1 } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { computeActionInputApprovalDigestV1 } = await import('@happier-dev/protocol/actions/decisionAuthority');
    const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
    const caller = { kind: 'session' as const, sessionId: 'create-agent-session', starterDepth: 0, turnDepth: 0 };
    const target = { kind: 'machine' as const, machineId: input.controllerMachineId! };
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'agent-create-proposal', target, input });
    const { projectExternalActionDeploymentPreparationEnvelopeAdmissionV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'create-agent-source', binding: {
        accountId: writer.accountId, authentication: { kind: 'terminal', tokenEpoch: 0 }, accountEncryptionMode: encryption ? 'e2ee' : 'plain',
        serverIdentityId: writer.serverIdentityId, machineId: target.machineId, custodianAccountId: writer.accountId,
        installationId: boundary.machine.installationId ?? undefined, actionId, requestId: envelope.requestId, target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        deploymentPreparationAdmission: projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({ actionId, envelope }),
        sessionActionOrigin: { v: 1, caller, sourceTurnId: 'create-agent-turn', callerPermissionMode: 'default', requestId: envelope.requestId },
        sessionActionSource: { machineId: target.machineId, installationId: boundary.machine.installationId },
    } });
    const executionOriginV1 = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null,
        context: terminalProposal ? { surface: 'agent', authority: 'account_automation', actionCaller: caller,
            serverId, serverIdentityId: writer.serverIdentityId, runtimeAccountId: writer.accountId,
            defaultSessionId: caller.sessionId, callerPermissionMode: 'default',
            sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: 'create-agent-turn', via: 'action' },
            actionRequestId: envelope.requestId, externalActionTarget: target, externalActionExecutionAuthorization: authorization,
            originalActionEnvelope: envelope,
            signExternalActionApprovalInput: args => boundary.signApprovalInput({ authorizationToken: args.authorization.token,
                actionId: args.actionId, input: args.input, target: args.target }),
        } : { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, serverIdentityId: writer.serverIdentityId,
            runtimeAccountId: writer.accountId, actionRequestId: 'ui-create-review' } });
    if (!executionOriginV1) throw new Error('Expected captured approval execution origin');
    if (terminalProposal) await answerApprovalSessionPublication(writer, caller.sessionId, boundary, new Uint8Array(32).fill(27));
    const now = Date.now();
    const created = await createApprovalArtifact({ accountId: writer.accountId,
        request: ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: now, updatedAtMs: now,
            createdBy: terminalProposal ? { surface: 'agent', sessionId: caller.sessionId } : { surface: 'system' },
            requestedSurface: executionOriginV1.surface, executionOriginV1,
            requestInputDigest: computeActionInputApprovalDigestV1(actionId, input),
            actionId, actionArgs: input, summary: 'Create reviewed Environment',
            approval: { flow: 'deferred', result: 'required' } }),
        read: id => writer.readArtifact(id, { fresh: true, ownerOnly: true }),
        create: async (artifactId, header, body, idScope) =>
            (await writer.createArtifactDocument({ artifactId, header, body, idScope })).artifact });
    const executor = createDefaultActionExecutor();
    expect(effects).toEqual([]);
    const decided = await executor.execute('approval.request.decide', { artifactId: created.artifactId, decision: 'approve' },
        terminalProposal ? { surface: 'ui', serverId }
            : { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId,
                expectedAccountId: writer.accountId, actionRequestId: 'ui-create-approve' });
    expect(decided, JSON.stringify({ decided, admissions, boundaryObservations })).toMatchObject({ ok: true,
        result: { status: 'executed', execution: { ok: true } } });
    expect(effects, JSON.stringify({ decided, admissions, boundaryObservations })).toEqual([input]);
    expect(homes.artifacts(serverId).list()).toHaveLength(1);
});


it('saves a person’s own UI Variables under Account Ask after review without a self-approval', async () => {
    const actionId = 'deployments.bindings.set';
    await homes.requireUiApproval(serverId, actionId);
    const writer = requireAccount();
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const detail = createDeploymentEnvironmentDetailV1();
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
        ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
    } });
    const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId: writer.serverIdentityId,
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        set: [{ purpose: 'variable', phase: 'runtime', name: 'PORT', source: { kind: 'value', value: '3000' } }], remove: [] });
    const effects: unknown[] = [];
    const boundaryObservations: unknown[] = [];
    const result = DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1 });
    const { createApprovalArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
    const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
    const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
        actionAutomations: answerReceivingDeploymentAutomations(writer),
        resolveEnvironmentApprovalScope: createUiDeploymentActionDeps(writer).resolveEnvironmentApprovalScope,
        approvalsCreate: ({ request }) => createApprovalArtifact({ request, accountId: writer.accountId,
            read: id => writer.readArtifact(id, { fresh: true, ownerOnly: true }),
            create: async (artifactId, header, body, idScope) =>
                (await writer.createArtifactDocument({ artifactId, header, body, idScope })).artifact }),
        deploymentAction: async (_actionId, admitted) => { effects.push(admitted); return result; },
    }));
    const invocations: unknown[] = [];
    const receiverResults: unknown[] = [];
    const { encryption } = await writer.resolveAccountEncryption();
    if (!writer.serverIdentityId) throw new Error('Expected Home identity');
    let receivingRequest: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse> | null = null;
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: writer.endpointUrl,
        serverIdentityId: writer.serverIdentityId, accountId: writer.accountId,
        machineId: detail.environment.controllerMachineId, actionId, tokenEpoch: 0,
        requesterInvocation: 'required', ...(encryption ? { encryption } : {}), execute: async (admitted, transport) => {
            if (!receivingRequest?.executionAuthorization) throw new Error('Expected Home authorization at Machine ingress');
            invocations.push({ surface: transport.invocation.surface, authority: transport.invocation.authority,
                caller: transport.invocation.caller });
            const executed = await receiver.execute(actionId, admitted, {
                surface: transport.invocation.surface, authority: transport.invocation.authority,
                actionCaller: transport.invocation.caller, presentUserConfirmation: transport.invocation.presentUserConfirmation,
                serverId, serverIdentityId: writer.serverIdentityId, runtimeAccountId: writer.accountId,
                externalActionTarget: transport.target, externalActionExecutionAuthorization: receivingRequest.executionAuthorization,
                signExternalActionApprovalInput: ({ authorization, ...signed }) => boundary.signApprovalInput({ ...signed, authorizationToken: authorization.token }),
                actionRequestId: transport.requestId, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
                    actions: { [actionId]: { approvalRequiredSurfaces: ['ui', 'agent'] } } }) });
            receiverResults.push(executed);
            return executed.ok ? executed.result : executed;
        },
        failure: result => result && typeof result === 'object' && 'ok' in result && result.ok === false
            && 'errorCode' in result && typeof result.errorCode === 'string'
            ? { errorCode: result.errorCode, error: result.errorCode,
                ...('details' in result ? { details: result.details } : {}) } : null,
    });
    for (const path of [`/v1/machines/${detail.environment.controllerMachineId}`, '/v1/machines/read-batch',
        bindExternalActionExecutionAuthorizationHttpPathV1(actionId), `/v1/actions/${actionId}`]) {
        homes.answer(serverId, path, { select: async (body, request) => {
            const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            if (parsed.success) receivingRequest = parsed.data;
            const response = await boundary.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected binding controller HTTP boundary');
            boundaryObservations.push({ path: new URL(request.url).pathname, status: response.status });
            return { status: response.status, body: await response.json() };
        } });
    }
    const reviews: unknown[] = [];
    const saved = await createDefaultActionExecutor({ presentUserActionConfirmation: async review => {
        reviews.push(review);
        expect(review).toMatchObject({ actionId, input });
        return true;
    } }).execute(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId, expectedAccountId: writer.accountId, actionRequestId: 'person-variables-save' });
    expect(saved, JSON.stringify({ saved, receiverResults, boundaryObservations,
        machineReads: homes.requestsFor('/v1/machines/read-batch').length })).toMatchObject({ ok: true, result });
    expect(effects).toEqual([input]);
    expect(reviews).toHaveLength(1);
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
    const automated = await createUiDeploymentActionDeps(writer).deploymentAction!(actionId, input,
        { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
            serverId, runtimeAccountId: writer.accountId, actionRequestId: 'agent-variables-save' });
    // Automation retains its own deferred approval instead of inheriting the
    // person's interactive confirmation or executing another mutation.
    expect(automated).toMatchObject({ kind: 'approval_request_created', actionId });
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(automated);
    const artifact = await writer.readArtifact(artifactId, { fresh: true, ownerOnly: true });
    if (typeof artifact?.body !== 'string') throw new Error('Expected readable automation approval');
    const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    expect(ApprovalRequestV2Schema.parse(JSON.parse(artifact.body))).toMatchObject({
        status: 'open', createdBy: { surface: 'agent' }, actionId,
        actionArgs: input, executionOriginV1: { authority: 'account_automation' },
    });
    expect(effects).toEqual([input]);
    expect(invocations).toEqual([
        { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
        { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
        { surface: 'agent', authority: 'account_automation', caller: { kind: 'host' } },
    ]);
    expect(homes.artifacts(serverId).list()).toHaveLength(1);
});


it.each(['plain value', 'Saved Secret selection', 'Saved Secret selection with public approval creation',
    'unsigned E2EE Saved Secret selection with canonical Home input',
    'agent Saved Secret reference from catalog metadata',
    'web agent Saved Secret reference from catalog metadata',
    'web terminal Session Saved Secret proposal'] as const)(
    'applies an approved agent binding proposal once at its receiving controller (%s)', async variant => {
    const actionId = 'deployments.bindings.set';
    const selectsSecret = variant !== 'plain value';
    const publicProposal = variant === 'Saved Secret selection with public approval creation';
    const terminalProposal = variant === 'web terminal Session Saved Secret proposal';
    const webProposal = terminalProposal || variant === 'web agent Saved Secret reference from catalog metadata';
    if (webProposal) Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    const catalogProposal = webProposal || variant === 'agent Saved Secret reference from catalog metadata';
    const unsignedCanonical = !terminalProposal && (catalogProposal || variant === 'unsigned E2EE Saved Secret selection with canonical Home input');
    const secret = new Uint8Array(32).fill(27);
    if (unsignedCanonical || terminalProposal) {
        account?.dispose();
        serverId = await homes.addHome({ name: 'Encrypted binding approval', serverUrl: 'https://encrypted-binding.test',
            serverIdentityId: 'srv_encrypted_binding', accountId: 'owner', currentAccount: true, active: false,
            accountEncryptionMode: 'e2ee', credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }),
                secret: encodeBase64(secret, 'base64url') } });
        homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
            body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: 'srv_encrypted_binding', accountId: 'owner' }),
        });
        account = await captureLazyActionAccountContext(serverId);
    }
    const writer = requireAccount();
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { createApprovalArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
    const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
    const detail = createDeploymentEnvironmentDetailV1();
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
        ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
    } });
    let catalogSource: { kind: 'secret'; ref: string; resourceRevision: number } | undefined;
    if (catalogProposal) {
        const { SavedSecretCatalogEntryV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretCatalogV1');
        const { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } =
            await import('@happier-dev/protocol/account/settings/personalSavedSecretActionsV1');
        const { createUiPersonalSavedSecretActionExecute } = await import('@/sync/ops/settings/personalSavedSecretActionHost');
        const entry = SavedSecretCatalogEntryV1Schema.parse({ ref: 'happier:shared-secret:v1:binding-credential',
            source: 'shared_resource', relationship: 'owner', name: 'JOP90_TOKEN', kind: 'token', revision: 1,
            materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } });
        homes.answer(serverId, 'GET /v1/account/saved-secrets/resources', { body: { resources: [entry] } });
        const read = createUiPersonalSavedSecretActionExecute(writer, async () => {
            throw new Error('Metadata discovery must not mutate a Saved Secret');
        });
        const listed = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(await read({
            actionId: 'secrets.list', input: {}, context: { surface: 'agent', authority: 'account_automation',
                serverId, runtimeAccountId: writer.accountId },
        }));
        expect(listed).toMatchObject({ secrets: [{ secretId: 'binding-credential', secretRef: entry.ref, updatedAt: 1 }] });
        const discovered = listed.secrets[0];
        if (!discovered?.secretRef) throw new Error('Expected usable reference from value-free metadata');
        catalogSource = { kind: 'secret', ref: discovered.secretRef, resourceRevision: discovered.updatedAt };
    }
    const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId: writer.serverIdentityId,
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        set: [{ purpose: 'variable', phase: 'runtime', name: selectsSecret ? 'API_TOKEN' : 'PORT',
            source: catalogSource ?? (selectsSecret ? { kind: 'secret', ref: 'person_selects' } : { kind: 'value', value: '3000' }) }], remove: [] });
    const selectedInput = selectsSecret ? DeploymentActionInputSchemasV1[actionId].parse({ ...input,
        set: [{ purpose: 'variable', phase: 'runtime', name: 'API_TOKEN', source: {
            kind: 'secret', ref: 'happier:shared-secret:v1:binding-credential', resourceRevision: 1,
        } }] }) : input;
    if (!writer.serverIdentityId) throw new Error('Expected Home identity');
    const effects: unknown[] = [];
    const receiverResults: { ok: boolean; errorCode?: string }[] = [];
    const { resolveApprovalExecutor } = await import('@happier-dev/protocol/approvals/resolveApprovalExecutor');
    let approvalPlacement: ReturnType<typeof resolveApprovalExecutor> | undefined;
    const result = DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1 });
    const approvalsCreate: NonNullable<ActionExecutorDeps['approvalsCreate']> = ({ request }) => {
        approvalPlacement = resolveApprovalExecutor(request);
        return createApprovalArtifact({ request, accountId: writer.accountId,
            read: id => writer.readArtifact(id, { fresh: true, ownerOnly: true }),
            create: async (artifactId, header, body, idScope) =>
                (await writer.createArtifactDocument({ artifactId, header, body, idScope })).artifact });
    };
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } });
    const { createApprovalArtifactAccess } = await import('@/sync/ops/actions/approvalReading');
    const { writeApprovalRequestArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
    const { isApprovalExecutionOriginCurrentForAccountContext } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { sendSessionMessageWithServerScope, projectServerScopedSessionSendMessageResult } =
        await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage');
    const read = (artifactId: string) => writer.readArtifact(artifactId, { fresh: true, ownerOnly: true });
    const receiver = createActionExecutor(createActionExecutorBoundaryFixture({ approvalsCreate,
        actionAutomations: answerReceivingDeploymentAutomations(writer),
        approvalsGet: createApprovalArtifactAccess({ read }).get,
        approvalsUpdate: ({ artifactId, request, expectedStatus }) => writeApprovalRequestArtifact({
            artifactId, request, expectedStatus, read,
            write: async (basis, header, body) => { await writer.updateArtifact(artifactId, header, body, basis); },
        }),
        // This installed source Machine and Account are the runtime boundary;
        // Artifact transitions, replay admission and effects remain real.
        isApprovalExecutionOriginCurrent: async ({ origin, reportStale }) => {
            writer.assertCurrent();
            return origin.machineId === detail.environment.controllerMachineId
                && isApprovalExecutionOriginCurrentForAccountContext({ origin,
                    accountServerId: writer.serverId, accountId: writer.accountId, reportStale });
        },
        sessionSendMessage: async ({ sessionId, message, localId, requestedAction, messageMeta, inputAdmission, signal }) =>
            projectServerScopedSessionSendMessageResult(await sendSessionMessageWithServerScope({
                sessionId, message, messageLocalId: localId, requestedAction, metaOverrides: messageMeta,
                serverId: writer.serverId, signal,
                ...(inputAdmission ? { hostAdmissionOrigin: { kind: 'action', admission: inputAdmission } } : {}),
            })),
        resolveEnvironmentApprovalScope: createUiDeploymentActionDeps(writer).resolveEnvironmentApprovalScope,
        deploymentAction: async (_actionId, admitted) => { effects.push(admitted); return result; },
    }));
    const { encryption } = await writer.resolveAccountEncryption();
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: writer.endpointUrl,
        serverIdentityId: writer.serverIdentityId, accountId: writer.accountId,
        machineId: detail.environment.controllerMachineId, installationId: 'binding-source-installation',
        actionId, tokenEpoch: 0, requesterInvocation: 'required', ...(encryption ? { encryption } : {}),
        execute: async (admitted, transport) => {
            const executed = await receiver.execute(actionId, admitted, {
                surface: transport.invocation.surface, authority: transport.invocation.authority,
                actionCaller: transport.invocation.caller, presentUserConfirmation: transport.invocation.presentUserConfirmation,
                serverId, serverIdentityId: writer.serverIdentityId, runtimeAccountId: writer.accountId,
                externalActionTarget: transport.target, externalActionExecutionAuthorization: transport.authorization,
                originalActionEnvelope: transport.envelope, actionRequestId: transport.requestId, actionsSettings: settings,
            });
            receiverResults.push({ ok: executed.ok, ...(!executed.ok ? { errorCode: executed.errorCode } : {}) });
            return executed.ok ? executed.result : executed;
        },
        failure: execution => execution && typeof execution === 'object' && 'ok' in execution && execution.ok === false
            && 'errorCode' in execution && typeof execution.errorCode === 'string'
            ? { errorCode: execution.errorCode, error: execution.errorCode } : null,
    });
    for (const path of [`/v1/machines/${detail.environment.controllerMachineId}`, '/v1/machines/read-batch',
        bindExternalActionExecutionAuthorizationHttpPathV1(actionId), `/v1/actions/${actionId}`]) {
        homes.answer(serverId, path, { select: async (_body, request) => {
            const response = await boundary.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected binding controller HTTP boundary');
            return { status: response.status, body: await response.json() };
        } });
    }
    const decisionBoundary = await createExternalActionAccountHttpBoundary({ serverUrl: writer.endpointUrl,
        serverIdentityId: writer.serverIdentityId, accountId: writer.accountId,
        machineId: boundary.machine.id, installationId: boundary.machine.installationId ?? undefined,
        actionId: 'approval.request.decide', tokenEpoch: 0, requesterInvocation: 'none',
        ...(encryption ? { encryption } : {}), execute: async (decisionInput, transport) => {
            const executed = await receiver.execute('approval.request.decide', decisionInput, {
                ...uiHost, serverId, serverIdentityId: writer.serverIdentityId, runtimeAccountId: writer.accountId,
                actionRequestId: transport.requestId, actionsSettings: settings,
            });
            return executed.ok ? executed.result : executed;
        },
        failure: execution => execution && typeof execution === 'object' && 'ok' in execution && execution.ok === false
            && 'errorCode' in execution && typeof execution.errorCode === 'string'
            ? { errorCode: execution.errorCode, error: execution.errorCode } : null,
    });
    homes.answer(serverId, '/v1/actions/approval.request.decide', { select: async (_body, request) => {
        const response = await decisionBoundary.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected source Machine approval decision HTTP boundary');
        return { status: response.status, body: await response.json() };
    } });
    const caller = { kind: 'session' as const, sessionId: 'binding-agent-session', starterDepth: 0, turnDepth: 0 };
    const published = await answerApprovalSessionPublication(writer, caller.sessionId, boundary, secret);
    const target = { kind: 'machine' as const, machineId: detail.environment.controllerMachineId };
    const requestId = 'agent-binding-proposal';
    const proposalActionId = publicProposal ? 'approval.request.create' : actionId;
    const proposalInput = publicProposal ? { actionId, actionArgs: input,
        summary: 'Choose the runtime binding', createdBy: { surface: 'agent' } } : input;
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target, input: proposalInput });
    // Home admission and the installed source signer are the external boundaries;
    // proposal policy, origin creation, Artifact persistence/CAS and replay stay real.
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'binding-agent-source', binding: {
        accountId: writer.accountId, authentication: { kind: terminalProposal ? 'terminal' : 'account', tokenEpoch: 0 }, accountEncryptionMode: encryption ? 'e2ee' : 'plain',
        serverIdentityId: writer.serverIdentityId, machineId: target.machineId, custodianAccountId: writer.accountId,
        installationId: boundary.machine.installationId ?? undefined, actionId: proposalActionId, requestId, target,
        ...(!publicProposal ? { environmentId: detail.environment.id } : {}),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        sessionActionOrigin: { v: 1, caller, sourceTurnId: 'binding-agent-turn', callerPermissionMode: null, requestId },
        sessionActionSource: { machineId: target.machineId, installationId: boundary.machine.installationId },
    } });
    const proposal = await receiver.execute(proposalActionId, proposalInput, { surface: 'agent', authority: 'account_automation',
        actionCaller: caller, serverId, serverIdentityId: writer.serverIdentityId, runtimeAccountId: writer.accountId,
        defaultSessionId: caller.sessionId, callerPermissionMode: unsignedCanonical ? 'default' : null,
        ...(unsignedCanonical ? { approvalProfileId: null, causalPermissionAuthority: {
            kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const,
        } } : {}),
        actionRequestId: requestId, externalActionTarget: target,
        ...(!unsignedCanonical ? { externalActionExecutionAuthorization: authorization, originalActionEnvelope: envelope } : {}),
        actionsSettings: settings,
        sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: 'binding-agent-turn', via: 'action' },
        signExternalActionApprovalInput: args => boundary.signApprovalInput({ authorizationToken: args.authorization.token,
            actionId: args.actionId, input: args.input, target: args.target,
            ...(args.requesterConfirmation ? { requesterConfirmation: args.requesterConfirmation } : {}),
            ...(args.sessionTargetsV1 ? { sessionTargetsV1: args.sessionTargetsV1 } : {}) }),
    });
    expect(proposal.ok, JSON.stringify({ ok: proposal.ok, ...(!proposal.ok ? { errorCode: proposal.errorCode } : {}) })).toBe(true);
    if (!proposal.ok) throw new Error('Expected signed agent proposal');
    const { artifactId } = publicProposal
        ? ActionApprovalRequestCreatedResultSchema.parse({ kind: 'approval_request_created', actionId,
            ...(proposal.result && typeof proposal.result === 'object' ? proposal.result : {}) })
        : ActionApprovalRequestCreatedResultSchema.parse(proposal.result);
    expect(effects).toEqual([]);
    const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    const { computeActionInputApprovalDigestV1 } = await import('@happier-dev/protocol/actions/decisionAuthority');
    const openArtifact = await writer.readArtifact(artifactId, { fresh: true, ownerOnly: true });
    if (typeof openArtifact?.body !== 'string') throw new Error('Expected readable open approval Artifact body');
    const pending = ApprovalRequestV2Schema.parse(JSON.parse(openArtifact.body));
    expect(pending).toMatchObject({ status: 'open', actionArgs: input });
    const executor = createDefaultActionExecutor();
    const decide = (choose = false) => executor.execute('approval.request.decide', { artifactId, decision: 'approve',
        ...(choose ? { narrowedInput: selectedInput } : {}) },
        webProposal ? { surface: 'ui', serverId }
            : { ...uiHost, serverId, expectedAccountId: writer.accountId, actionRequestId: 'person-approves-agent-bindings' });
    const decided = await decide(selectsSecret && !catalogProposal);
    const persistedArtifact = await writer.readArtifact(artifactId, { fresh: true, ownerOnly: true });
    if (typeof persistedArtifact?.body !== 'string') throw new Error('Expected readable approval Artifact body');
    const persisted = ApprovalRequestV2Schema.parse(JSON.parse(persistedArtifact.body));
    expect(persisted, JSON.stringify({ status: persisted.status, execution: persisted.execution,
        decided, receiverResults, published: [...published],
        requests: homes.requests.map(({ method, path }) => ({ method, path })) })).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(persisted).toMatchObject({
        actionArgs: null,
        requestInputDigest: computeActionInputApprovalDigestV1(actionId, input),
    });
    expect(persisted.executionOriginV1.externalActionExecutionAuthorization?.binding.actionId).toBe(
        unsignedCanonical ? undefined : proposalActionId);
    expect(persisted.executionOriginV1.originalActionEnvelope).toBeUndefined();
    expect(persisted.executionOriginV1.externalActionExecutionAuthorization?.invocationTransportKey).toBeUndefined();
    expect(persisted.executionOriginV1.serverId).toBe(serverId);
    if (unsignedCanonical) expect(persisted).toMatchObject({
        approval: { flow: 'deferred', result: 'required' },
        executionOriginV1: { callerPermissionMode: 'default', approvalProfileId: null,
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } },
    });
    if (selectsSecret && !catalogProposal) expect(persisted).toMatchObject({ decision: { narrowedInput: null } });
    expect(decided, JSON.stringify({ ok: decided.ok, receiverResults, approvalPlacement, published: [...published],
        persisted: { status: persisted.status, execution: persisted.execution && { ok: persisted.execution.ok,
            errorCode: persisted.execution.errorCode, error: persisted.execution.error } },
        requests: homes.requests.map(({ method, path }) => ({ method, path })),
        ...(!decided.ok ? { errorCode: decided.errorCode, error: decided.error } : {}) })).toMatchObject({ ok: true,
        result: { status: 'executed', execution: { ok: true } } });
    expect(effects).toEqual([selectedInput]);
    expect(await decide()).toEqual(decided);
    expect(effects).toEqual([selectedInput]);
    expect(homes.artifacts(serverId).list().length).toBe(1);
    expect(published.size).toBe(1);
});

it('tears down a person’s own UI Environment under Account Ask after confirmation without a self-approval', async () => {
    const actionId = 'deployments.teardown';
    await homes.requireUiApproval(serverId, actionId);
    const writer = requireAccount();
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const detail = createDeploymentEnvironmentDetailV1();
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
        ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
    } });
    const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId: writer.serverIdentityId,
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        targetLinkId: 'target-link', expectedTargetLinkRevision: 1,
        requestKey: 'person-environment-delete', reason: 'manual', ...content });
    const effects: unknown[] = [];
    const boundaryObservations: unknown[] = [];
    const result = { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1,
        deploymentId: 'teardown-receipt', deploymentRevision: 2, state: 'succeeded' };
    const { encryption } = await writer.resolveAccountEncryption();
    if (!writer.serverIdentityId) throw new Error('Expected Home identity');
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: writer.endpointUrl,
        serverIdentityId: writer.serverIdentityId, accountId: writer.accountId,
        machineId: detail.environment.controllerMachineId, actionId, tokenEpoch: 0,
        requesterInvocation: 'required', ...(encryption ? { encryption } : {}), execute: (admitted, transport) => {
            expect(transport.invocation).toMatchObject({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
                presentUserConfirmation: { actionId } });
            effects.push(admitted);
            return result;
        } });
    for (const path of [`/v1/machines/${detail.environment.controllerMachineId}`, '/v1/machines/read-batch',
        bindExternalActionExecutionAuthorizationHttpPathV1(actionId), `/v1/actions/${actionId}`]) {
        homes.answer(serverId, path, { select: async (_body, request) => {
            const response = await boundary.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Expected teardown controller HTTP boundary');
            boundaryObservations.push({ path: new URL(request.url).pathname, status: response.status });
            return { status: response.status, body: await response.json() };
        } });
    }
    const deleted = await createDefaultActionExecutor().executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId, expectedAccountId: writer.accountId, actionRequestId: 'person-environment-delete' });
    expect(deleted, JSON.stringify({ deleted, boundaryObservations, machineReads: homes.requestsFor('/v1/machines/read-batch').length })).toMatchObject({ ok: true, result });
    expect(effects).toEqual([input]);
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
});

it.each(['catalog Create', 'Deploy after reinstall'] as const)(
    'preserves uncertainty for approved %s when observation ends without an operation', async scenario => {
        const create = scenario === 'catalog Create';
        const actionId = create ? 'deployments.environments.create' : 'deployments.deploy';
        const writer = requireAccount();
        const detail = createDeploymentEnvironmentDetailV1();
        const machineId = create ? 'catalog-controller' : detail.environment.controllerMachineId;
        const input = DeploymentActionInputSchemasV1[actionId].parse(create ? { serverId: writer.serverIdentityId, mode: 'apply',
            requestKey: 'catalog-create', name: 'Catalog app', newProject: { name: 'New Project', requestKey: 'new-project',
                owner: { kind: 'account', accountId: writer.accountId } }, protection: 'nonProduction', purpose: 'standard',
            deployerMode: 'managers', controllerMachineId: machineId,
            definition: { from: 'catalogApp', templateRef: { sourceId: 'apps', itemId: 'app', version: '1',
                ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } } },
            firstTargetLink: { machines: [{ machineId, installationId: `installation-${machineId}` }] },
        } : { serverId: writer.serverIdentityId, environmentId: detail.environment.id, expectedRevision: 1,
            requestKey: 'reinstall-deploy', targetLinkId: 'target', expectedTargetLinkRevision: 1, ...content });
        if (!create) {
            homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
                ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
            } });
        }
        await answerControllerAction(actionId, machineId, () => null,
            () => ({ errorCode: 'invalid_encrypted_envelope', error: 'Request interrupted' }),
            create ? undefined : { id: detail.environment.projectSourceId, revision: 1 }, true);
        const requestId = 'lost-http-request';
        const retainedRequestId = readDeploymentActionOperationRequestIdV1(actionId, input) ?? requestId;
        const operationReads: SocketRpcRequestPayload[] = [];
        operationSocketBoundary = installDisconnectedServerSocketBoundary(socket => {
            configureConnectedServerSocketBoundary(socket);
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (_event, request: SocketRpcRequestPayload) => {
                operationReads.push(request);
                return { ok: true, result: { items: [], nextCursor: null } };
            });
        }, { serverUrl: writer.endpointUrl, token: writer.credentials.token });
        const executor = (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor();
        const controller = new AbortController();
        let result: Awaited<ReturnType<typeof executor.executeConfirmed>> | undefined;
        const run = executor.executeConfirmed(actionId, input, { ...uiHost, serverId,
            expectedAccountId: writer.accountId, actionRequestId: requestId, signal: controller.signal });
        void run.then(value => { result = value; });
        try {
            await vi.waitFor(() => expect(operationReads, JSON.stringify({ result, actionRequests: homes.requestsFor(`/v1/actions/${actionId}`).length })).toContainEqual(expect.objectContaining({
                method: `${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.list}`,
                params: { requestIdentity: { actionId, requestId: retainedRequestId } },
            })));
            const requests = () => homes.requestsFor(`/v1/actions/${actionId}`);
            if (!create) {
                // The recovery wake sends the identical request once more; a Create is never repeated.
                await vi.waitFor(() => expect(requests()).toHaveLength(2));
                controller.abort();
            }
            await expect(run).resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
            expect(requests()).toHaveLength(create ? 1 : 2);
            expect(new Set(requests().map(({ input }) => JSON.stringify(input))).size).toBe(1);
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
        } finally {
            controller.abort();
            await run;
        }
    });

it.each([
    'lost before Home', 'admitted before publication', 'finished offline',
    'Deploy first press lost before Home', 'Deploy first press review reply lost', 'Rollback confirmed press lost',
] as const)(
    'recovers the exact rollout POST (%s)', async scenario => {
        const writer = requireAccount();
        const detail = createDeploymentEnvironmentDetailV1();
        const machineId = detail.environment.controllerMachineId;
        const firstPress = scenario.startsWith('Deploy first press');
        const rollback = scenario === 'Rollback confirmed press lost';
        const actionId = rollback ? 'deployments.rollback' : 'deployments.deploy';
        const actionPath = `/v1/actions/${actionId}`;
        const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
        const input = { serverId: writer.serverIdentityId, environmentId: detail.environment.id, ...(rollback
            ? { deploymentId: 'previous-deploy' } : { targetLinkId: 'target' }) };
        const result = DeploymentActionOutputSchemasV1[actionId].parse({ ok: true, environmentId: detail.environment.id,
            revision: 2, deploymentId: 'retained-deploy', deploymentRevision: 2, state: 'succeeded' });
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const effect = vi.fn(() => result);
        let admitted: ReturnType<typeof effect> | undefined;
        let lostRequestId: string | undefined;
        const review = vi.fn();
        let reviewDigest = 'R'.repeat(43);
        await answerControllerAction(actionId, machineId, (_received, transport) => {
            const publication = transport.authorization.binding.deploymentCandidatePublication;
            if (!publication) throw new Error('Expected the Home deployment candidate');
            if (publication.reviewed) {
                expect(transport.invocation.presentUserConfirmation).toMatchObject({ actionId, reviewDigest, requestId: transport.requestId });
                if (!firstPress) lostRequestId = transport.requestId;
                admitted ??= effect();
                return admitted;
            }
            expect(transport.invocation.presentUserConfirmation).toBeUndefined();
            if (firstPress) lostRequestId = transport.requestId;
            review();
            // The Home can replace the candidate on the repeated initial press.
            if (review.mock.calls.length === 2) reviewDigest = 'S'.repeat(43);
            return { actionArgs: { ...input, ...content, contentArtifactId: publication.contentArtifactId },
                preview: { summary: 'Deploy this revision' } };
        }, response => response === result ? null : { errorCode: 'action_interactive_review_required', error: 'Review required',
            effectAttempted: false, details: { review: response, reviewDigest } }, { id: detail.environment.projectSourceId, revision: 1 });
        const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
        const interruptedPosts: string[] = [];
        let confirmed = false;
        const releaseFetch = pushRuntimeFetchOverlay(next => async (request, init) => {
            if (confirmed === firstPress || new URL(String(request)).pathname !== actionPath) return next(request, init);
            expect(typeof init?.body).toBe('string');
            interruptedPosts.push(String(init?.body));
            if (interruptedPosts.length === 1) {
                if (scenario !== 'lost before Home' && scenario !== 'Deploy first press lost before Home') {
                    await next(request, init);
                }
                throw new TypeError('Failed to fetch');
            }
            if (scenario === 'lost before Home' && interruptedPosts.length === 2) {
                await next(request, init);
                throw new TypeError('Failed to fetch');
            }
            return next(request, init);
        });
        const reads: string[] = [];
        let reconnected = false;
        let operationRequestId: string | undefined;
        operationSocketBoundary = installDisconnectedServerSocketBoundary(socket => {
            configureConnectedServerSocketBoundary(socket);
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (_event, request: SocketRpcRequestPayload) => {
                reads.push(request.method);
                if (request.method === `${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.list}`) {
                    const { requestIdentity } = ActionOperationListV2RequestSchema.parse(request.params);
                    if (!requestIdentity) throw new Error('Expected the requester-scoped Deploy lookup');
                    expect(requestIdentity.actionId).toBe(actionId);
                    operationRequestId = requestIdentity.requestId;
                    if (scenario !== 'admitted before publication' && !reconnected) throw new TypeError('Failed to fetch');
                    const items = scenario === 'finished offline' ? [terminalOperation(requestIdentity.requestId)] : [];
                    return { ok: true, result: { items, nextCursor: null } };
                }
                expect(request.method).toBe(`${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.get}`);
                if (!operationRequestId) throw new Error('Expected a requester-scoped lookup before the exact read');
                return { ok: true, result: { kind: 'found', operation: terminalOperation(operationRequestId) } };
            });
        }, { serverUrl: writer.endpointUrl, token: writer.credentials.token });
        const controller = new AbortController();
        const confirm = vi.fn(async () => { confirmed = true; return true; });
        const executor = (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor({ presentUserActionConfirmation: confirm });
        const run = executor.execute(actionId, input, { ...uiHost, serverId, expectedAccountId: writer.accountId, signal: controller.signal });
        let settled: Awaited<typeof run> | undefined;
        void run.then(response => { settled = response; });
        try {
            if (scenario !== 'admitted before publication') {
                await vi.waitFor(() => expect(reads).toContain(`${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.list}`));
                expect(interruptedPosts).toHaveLength(1);
                if (firstPress) {
                    expect(confirm).not.toHaveBeenCalled();
                    expect(effect).not.toHaveBeenCalled();
                    expect(review).toHaveBeenCalledTimes(scenario === 'Deploy first press lost before Home' ? 0 : 1);
                }
                reconnected = true;
                publishHomeAccountChange(serverId, undefined, { source: 'connected' });
            }
            if (scenario === 'lost before Home') {
                await vi.waitFor(() => expect(effect).toHaveBeenCalledTimes(1));
                const priorReads = reads.length;
                publishHomeAccountChange(serverId, undefined, { deploymentReceiptCompletions: [{
                    projectSourceId: detail.environment.projectSourceId, environmentId: input.environmentId, deploymentId: 'retained-deploy',
                    completion: { revision: 2, state: 'succeeded', occurredAt: 4 },
                }] });
                await vi.waitFor(() => expect(reads.length).toBeGreaterThan(priorReads));
                expect(interruptedPosts).toHaveLength(2);
                publishHomeAccountChange(serverId, undefined, { source: 'connected' });
            }
            await vi.waitFor(() => expect(settled).toMatchObject({ ok: true, result }));
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(effect).toHaveBeenCalledTimes(1);
            expect(interruptedPosts).toHaveLength(scenario === 'finished offline' ? 1 : scenario === 'lost before Home' ? 3 : 2);
            expect(new Set(interruptedPosts).size).toBe(1);
            expect(homes.requestsFor(mintPath)).toHaveLength(2);
            expect(operationRequestId).toBe(lostRequestId);
            if (firstPress) {
                expect(review).toHaveBeenCalledTimes(scenario === 'Deploy first press lost before Home' ? 1 : 2);
            }
        } finally {
            controller.abort();
            await run;
            releaseFetch();
        }
        function terminalOperation(requestId: string) {
            return ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: 'wizard-operation', revision: 2, actionId, requestId,
                state: 'succeeded', scope: { accountId: writer.accountId, machineId }, title: 'Deploy', createdAt: 1, startedAt: 1,
                settledAt: 2, cancellation: 'supported', result });
        }
    });

it.each(['template applied', 'template partial', 'template reviewed partial', 'template front door', 'deploy after reconnect front door', 'database start after reconnect front door', 'restore after reconnect front door', 'restore terminal update during lost read front door', 'restore missing after lookup front door', 'restore front door', 'restore failure front door', 'backup terminal update during lost read front door', 'backup verification front door'] as const)(
    'recovers a lost native Action response from its retained result (%s)', async scenario => {
    const writer = requireAccount();
    const detail = createDeploymentEnvironmentDetailV1();
    const machineId = detail.environment.controllerMachineId;
    const template = scenario.startsWith('template');
    const interruptedRead = scenario.includes('after reconnect');
    const interruptedWait = scenario.includes('terminal update during lost read');
    const missingOperation = scenario === 'restore missing after lookup front door';
    const { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1: backupActionId, DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1: verifyActionId } =
        await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
    const verify = scenario === 'backup verification front door';
    const backup = scenario === 'backup terminal update during lost read front door';
    const actionId = verify ? verifyActionId : backup ? backupActionId : template ? 'deployments.templates.instantiate'
        : scenario.startsWith('restore') ? 'deployments.backups.restore' : 'deployments.deploy';
    const verification = { backupOperationId: 'backup', snapshotId: 'a'.repeat(64), level: 'repositoryCheck' } as const;
    const input = DeploymentActionInputSchemasV1[actionId].parse(verify || backup ? {
        ...(verify ? verification : {}), serverId: writer.serverIdentityId, environmentId: detail.environment.id, machineId,
        installationId: `installation-${machineId}`, targetLinkId: 'target', deploymentId: 'capture',
        expectedRevision: 1, configRevision: 1,
    } : template ? {
        mode: 'apply', serverId: writer.serverIdentityId, machineId, projectSourceId: detail.environment.projectSourceId,
        templateRef: { sourceId: 'apps', itemId: 'database', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
        environment: { kind: 'create', name: 'Database', requestKey: `lost-template-${scenario}`, protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId },
        target: { kind: 'new', installationId: `installation-${machineId}` }, destination: { kind: 'stored' }, bindings: [],
    } : actionId === 'deployments.backups.restore' ? {
        mode: 'confirm', serverId: writer.serverIdentityId, environmentId: detail.environment.id, machineId,
        installationId: `installation-${machineId}`, targetLinkId: 'target', deploymentId: 'capture',
        source: { kind: 'repository', snapshotId: 'backup' }, expectedRevision: 1,
        prepareOperationId: `prepared-restore-${scenario}`,
    } : { serverId: writer.serverIdentityId, environmentId: detail.environment.id, expectedRevision: 1, requestKey: `lost-${scenario}`,
        ...(scenario.startsWith('database start') ? { services: ['db'] } : {}),
        targetLinkId: 'target', expectedTargetLinkRevision: 1, ...content });
    const partial = scenario === 'template partial' || scenario === 'template reviewed partial';
    const reviewedPartial = scenario === 'template reviewed partial';
    const restoreFailure = scenario === 'restore failure front door';
    const result = DeploymentActionOutputSchemasV1[actionId].parse(verify ? {
        ...verification, kind: 'verified', verified: true, operationId: `retained-native-${scenario}`,
        environmentId: detail.environment.id, configRevision: 1, repositoryId: 'd'.repeat(64),
    } : backup ? {
        kind: 'verified', operationId: `retained-native-${scenario}`, manifests: [{
            schemaVersion: 1, kind: 'dump', environmentId: detail.environment.id, sourceId: 'database', configRevision: 1,
            repositoryId: 'd'.repeat(64), snapshot: { snapshotId: 'a'.repeat(64), treeId: 'b'.repeat(64),
                hostname: 'database', time: '2026-12-01T10:00:00Z', paths: ['/backup'], tags: [] },
            totalBytesProcessed: 10, totalFilesProcessed: 1, producerChecksumSha256: 'c'.repeat(64),
        }],
    } : template ? partial
        ? { kind: 'partial', phase: 'generation', environmentId: detail.environment.id, revision: 2,
            savedSecrets: [], errorCode: 'deployment_content_unavailable' }
        : { kind: 'applied', environmentId: detail.environment.id, revision: 2, targetLinkId: 'runtime',
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` }, savedSecrets: [] }
        : actionId === 'deployments.backups.restore' ? { kind: 'restored', verified: true, nextAction: 'none', evidence: {} }
        : { ok: true, environmentId: detail.environment.id, revision: 2, deploymentId: 'receipt', deploymentRevision: 2, state: 'succeeded' });
    const effects: unknown[] = [];
    const failure = reviewedPartial ? { errorCode: 'deployment_content_unavailable', error: 'Template generation stopped', details: result }
        : restoreFailure ? { errorCode: 'restore_failed', error: 'Restore stopped' } : null;
    await answerControllerAction(actionId, machineId, admitted => {
        expect(readDeploymentActionOperationRequestIdV1(actionId, admitted)).toBe(readDeploymentActionOperationRequestIdV1(actionId, input));
        effects.push(admitted); return result;
    }, failure ? () => failure : undefined,
        { id: detail.environment.projectSourceId, revision: 1 }, true);
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
        ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
    } });
    const requestId = `lost-http-envelope-${scenario}`;
    const retainedRequestId = readDeploymentActionOperationRequestIdV1(actionId, input) ?? requestId;
    const operation = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: `retained-native-${scenario}`, revision: 2,
        actionId, requestId: retainedRequestId, state: reviewedPartial || restoreFailure ? 'failed' : 'succeeded',
        scope: { accountId: writer.accountId, machineId }, title: 'Native deployment', createdAt: 1,
        startedAt: 1, settledAt: 2, cancellation: 'supported',
        ...(!reviewedPartial ? { result: restoreFailure ? { steps: [{ id: 'safety', status: 'completed' }, { id: 'restore', status: 'failed' }] } : result } : {}),
        ...(failure ? { error: failure } : {}),
    });
    const observations: string[] = [];
    let reconnected = false;
    let loseWaitReply: (() => void) | undefined;
    const pending = ActionOperationSnapshotV1Schema.parse({
        version: 1, operationId: operation.operationId, revision: 1, actionId, requestId: retainedRequestId,
        state: 'running', scope: operation.scope, title: operation.title, createdAt: 1, startedAt: 1, cancellation: 'supported',
    });
    operationSocketBoundary = installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, request: SocketRpcRequestPayload) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) throw new Error(`Unexpected socket event: ${event}`);
            observations.push(request.method);
            if (request.method === `${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.list}`) {
                if (interruptedWait && loseWaitReply) {
                    expect(request.params).toEqual({});
                    const { result: _result, ...summary } = operation;
                    return { ok: true, result: { items: [summary], nextCursor: null } };
                }
                expect(request.params).toEqual({ requestIdentity: { actionId, requestId: retainedRequestId } });
                if (interruptedRead && !reconnected) throw new TypeError('Failed to fetch');
                const { result: _result, ...summary } = operation;
                return { ok: true, result: { items: [interruptedWait || missingOperation ? pending : summary], nextCursor: null } };
            }
            if (request.method === `${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.get}`) {
                if (missingOperation) return { ok: true, result: { kind: 'not_found' } };
                if (interruptedWait && !loseWaitReply) {
                    await new Promise<void>(resolve => { loseWaitReply = resolve; });
                    throw new TypeError('Failed to fetch');
                }
                return { ok: true, result: { kind: 'found', operation } };
            }
            throw new Error(`Unexpected Machine method: ${request.method}`);
        });
    }, { serverUrl: writer.endpointUrl, token: writer.credentials.token });
    const controller = new AbortController();
    const context = { ...uiHost, serverId, expectedAccountId: writer.accountId, actionRequestId: requestId, signal: controller.signal };
    const run = scenario.endsWith('front door')
        ? (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor().executeConfirmed(actionId, input, context)
        : createUiDeploymentActionDeps(writer).deploymentTemplateInstantiate!(
            DeploymentActionInputSchemasV1['deployments.templates.instantiate'].parse(input), context);
    try {
        if (interruptedRead) {
            await vi.waitFor(() => expect(observations).toEqual([`${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.list}`]));
            reconnected = true;
            publishHomeAccountChange(serverId, undefined, { source: 'connected' });
            await vi.waitFor(() => expect(observations).toContain(`${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.get}`));
        }
        let observed: Awaited<typeof run> | undefined;
        void run.then(value => { observed = value; });
        if (interruptedWait) {
            await vi.waitFor(() => expect(loseWaitReply).toBeDefined());
            await reconcileActionOperationsOnce({
                scope: { serverId: writer.serverId, accountId: writer.accountId, machineId },
            });
            loseWaitReply?.();
            await vi.waitFor(() => expect(observed).toMatchObject({ ok: true, result }));
        }
        if (missingOperation) {
            await vi.waitFor(() => expect(observed).toMatchObject({ ok: false, errorCode: 'outcome_unknown' }));
        }
        const recovered = await run;
        const expected = missingOperation ? expect.objectContaining({ ok: false, errorCode: 'outcome_unknown' }) : failure ? { ok: false, ...failure, ...(restoreFailure ? { details: {
            steps: [{ id: 'safety', status: 'completed' }, { id: 'restore', status: 'failed' }] } } : {}) }
            : scenario.endsWith('front door') ? { ok: true, result } : result;
        expect(recovered, JSON.stringify({ recovered, observations })).toEqual(expected);
        expect(effects).toEqual([input]);
        expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
        expect(observations).toContain(`${machineId}:${ACTION_OPERATION_RPC_METHODS_V2.get}`);
    } finally {
        loseWaitReply?.();
        controller.abort();
        await run;
    }
});

it('scopes the knownControllerMachineId fast-path strictly to deployments.data.size when externalActionTarget matches input.machineId', async () => {
    const writer = requireAccount();
    const detail = createDeploymentEnvironmentDetailV1();
    const controllerMachineId = detail.environment.controllerMachineId;
    const dataMachineId = 'data-member-machine';
    const spoofedMachineId = 'spoofed-machine';
    const envPath = `/v1/deployments/environments/${detail.environment.id}`;
    homes.answer(serverId, `GET ${envPath}`, {
        body: { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) },
    });
    const sizeResult = {
        ok: true as const,
        size: {
            service: 'postgres',
            deploymentId: 'serving-receipt',
            size: { status: 'available' as const, bytes: 4096, measurement: 'database_bytes' as const, observedAtMs: 1 },
            growth: { status: 'unavailable' as const, reason: 'previous_sample_required' },
        },
    };
    await answerControllerAction('deployments.data.size', dataMachineId, () => sizeResult);
    const deps = createUiDeploymentActionDeps(writer);
    const dataSizeInput = DeploymentActionInputSchemasV1['deployments.data.size'].parse({
        serverId: writer.serverIdentityId,
        environmentId: detail.environment.id,
        deploymentId: 'serving-receipt',
        targetLinkId: 'runtime-link',
        machineId: dataMachineId,
        installationId: `installation-${dataMachineId}`,
        expectedRevision: detail.environment.revision,
        service: 'postgres',
    });

    const countEnvGets = () => homes.requests.filter(request =>
        request.serverId === serverId && request.method === 'GET'
        && new URL(request.path, request.serverUrl).pathname === envPath).length;

    // 1. Matching externalActionTarget.machineId === input.machineId on deployments.data.size skips readEnvironmentController.
    const envGetsBeforeFastPath = countEnvGets();
    const fastPath = await deps.deploymentAction!('deployments.data.size', dataSizeInput, {
        ...uiHost, serverId, expectedAccountId: writer.accountId,
        externalActionTarget: { kind: 'machine', machineId: dataMachineId },
    });
    expect(fastPath).toEqual(sizeResult);
    expect(countEnvGets() - envGetsBeforeFastPath).toBe(0);
    expect(homes.requestsFor('/v1/actions/deployments.data.size')).toHaveLength(1);

    // 2. Mismatched externalActionTarget.machineId on deployments.data.size does NOT skip readEnvironmentController.
    const envGetsBeforeMismatch = countEnvGets();
    const mismatchedSize = await deps.deploymentAction!('deployments.data.size', dataSizeInput, {
        ...uiHost, serverId, expectedAccountId: writer.accountId,
        externalActionTarget: { kind: 'machine', machineId: spoofedMachineId },
    });
    expect(mismatchedSize).toMatchObject({ ok: false, errorCode: 'target_not_local' });
    expect(countEnvGets() - envGetsBeforeMismatch).toBe(1);
    expect(homes.requestsFor('/v1/actions/deployments.data.size')).toHaveLength(1);

    // 3. Another controller-routed action never uses externalActionTarget.machineId as knownControllerMachineId.
    const deployInput = DeploymentActionInputSchemasV1['deployments.deploy'].parse({
        serverId: writer.serverIdentityId,
        environmentId: detail.environment.id,
        expectedRevision: detail.environment.revision,
        requestKey: 'spoof-check-deploy',
        targetLinkId: 'target',
        expectedTargetLinkRevision: 1,
        ...content,
    });
    const envGetsBeforeDeploy = countEnvGets();
    const spoofedDeploy = await deps.deploymentAction!('deployments.deploy', deployInput, {
        ...uiHost, serverId, expectedAccountId: writer.accountId,
        externalActionTarget: { kind: 'machine', machineId: spoofedMachineId },
    });
    expect(spoofedDeploy).toMatchObject({ ok: false, errorCode: 'target_not_local' });
    expect(countEnvGets() - envGetsBeforeDeploy).toBe(1);
    expect(homes.requestsFor('/v1/actions/deployments.deploy')).toHaveLength(0);
    expect(controllerMachineId).not.toBe(spoofedMachineId);
});
