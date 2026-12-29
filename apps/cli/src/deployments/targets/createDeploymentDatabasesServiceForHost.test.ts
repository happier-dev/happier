import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createUnavailablePluginServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { projectDeploymentException } from '@/deployments/deploymentFailure';
import { machineSecretGrantTestIssuer } from '@/deployments/secrets/machineSecretGrant.testkit';
import { execFileSync, spawn } from 'node:child_process';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { logger } from '@/ui/logger';
import { DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_STATS_ENABLE_ACTION_ID_V1, TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1, TELEMETRY_FUNNEL_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encryptWithDataKey } from '@/api/encryption';
import { projectRequesterTelemetryArtifact } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter, once } from 'node:events';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import type { ActionExecutorContext, ActionExecuteFailure } from '@happier-dev/protocol/actions';
import { createDeferred } from '@/testkit/async/deferred';
import { SharedSavedSecretCreateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { EnvironmentSecretLaunchAdmissionInputV1Schema } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import * as installationStore from '@/daemon/identity/store';
import { sealMachineSecretGrant } from '@/deployments/secrets/machineSecretGrant';
import { createDatabaseEnginesService } from '@/plugins/runtime/lifecycle/contributions/databaseEngines';
import type { DatabaseDescriptorV1, DatabaseManagedDeploymentTargetV1, DatabaseOperationInputV1 } from '@happier-dev/plugin-sdk/database';
import type { DeploymentTargetDatabaseRuntimeV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createConnectedAccountPluginHttpPurposeHost } from '@/plugins/runtime/fetch/connectedAccountPurpose';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createDeploymentDatabasesServiceForHost } from './createDeploymentDatabasesServiceForHost';
import { createManagedPostgresBackupPortForHost } from './managedPostgresBackup';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/deployment-neon/src/manifest';

import { PLUGIN_MANIFEST as SUPABASE_MANIFEST } from '../../../../../packages/plugins/deployment-supabase/src/manifest';
import { supabaseDatabaseRuntime } from '../../../../../packages/plugins/deployment-supabase/src/data/database';
import { createNativePostgresqlFixture, nativePostgresqlAvailable } from './ownServer/nativePostgresql.testkit';
import { DeploymentBindingsPatchInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { createRequire } from 'node:module';
import { machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

// Substitute the provider's trust root for a local TLS fixture, keeping the real
// Supabase endpoint selection, credential materialization and Postgres verifier.
const supabaseFixtureTrust = vi.hoisted(() => ({ certificate: '' }));
vi.mock('../../../../../packages/plugins/deployment-supabase/src/data/databaseRootCa', () => ({
    get SUPABASE_DATABASE_ROOT_CA() { return supabaseFixtureTrust.certificate; },
}));

// Exercise the real engine and dialect, substituting only the external mysql2 connection.
// Under strict pnpm node_modules, mysql2 lives under @happier-dev/databases rather than apps/cli.
const { createConnection } = vi.hoisted(() => ({ createConnection: vi.fn() }));
const databasesMysql2Path = createRequire(new URL('../../../../../packages/databases/package.json', import.meta.url)).resolve('mysql2');
vi.mock('mysql2', () => ({ createConnection }));
vi.doMock(databasesMysql2Path, () => ({ createConnection }));
afterEach(() => { vi.restoreAllMocks(); createConnection.mockReset(); });

describe('managed database attachment at the deployment owner', () => {
    it('matches the reviewed statistics target once and preserves the setup refusal', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
        const { id: environmentId, projectSourceId, revision } = stored.state.environment.environment;
        const target = { kind: 'deployment_service', environment: { serverId: 'home', environmentId, projectSourceId },
            deploymentId: 'deployment-a', targetLinkId: 'target-link', serviceId: 'db', database: 'selected' } as const;
        const setup = { operation: 'stats.enable', target } as const;
        const action = parseQualifiedPluginActionId(DATABASE_STATS_ENABLE_ACTION_ID_V1)!;
        const machine = { kind: 'machine', machineId: stored.host.machineId } as const;
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'admitted-by-home', binding: {
                serverIdentityId: 'home', accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: machine.machineId, installationId: stored.host.installationId, custodianAccountId: 'owner',
                admittedMachineRole: 'use', actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'stats-setup',
                requestEnvelopeDigest: 'a'.repeat(43), target: machine,
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, { action, input: setup }),
                deploymentDatabaseAccess: { agentLevel: 'read', policyEnvironmentId: environmentId,
                    policyRevision: revision, summary: { canRead: true, canWrite: true } },
            },
        });
        const scope = authorization.binding.deploymentReadAdmission;
        if (!scope || !('databaseTarget' in scope)) throw new Error('Expected the signed database target');
        let targetReads = 0;
        const signed = { ...authorization, binding: { ...authorization.binding, deploymentReadAdmission: {
            ...scope, get databaseTarget() { targetReads++; return scope.databaseTarget; },
        } } };
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        const signal = new AbortController().signal;
        const service = createDeploymentDatabasesServiceForHost({
            seed: {
                correlationId: 'stats-setup', surface: 'cli', signal,
                approvalContext: { ...stored.request.context, authority: 'present_user', externalActionExecutionAuthorization: signed },
                isOccurrenceCurrent: () => true },
            contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [],
            readHost: async () => stored.host, createServices: owners.createServices,
            resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
        });
        try {
            await expect(service.resolve({ ...setup, target: { ...target, database: 'different' } }, 'write'))
                .rejects.toMatchObject({ code: 'target_mismatch' });
            expect(stored.state.reads).toBe(0);
            targetReads = 0;
            await expect(service.resolve(setup, 'write')).rejects.toMatchObject({ code: 'deployment_target_role_unavailable' });
            expect(targetReads).toBe(1);
            expect(stored.state.reads).toBe(0);
        } finally { await owners.dispose(); }
    });

    it.each([undefined, 'held'])('uses Home admission without an Environment read (subscription: %s)', async subscriptionId => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
        const { id: environmentId, projectSourceId, revision } = stored.state.environment.environment;
        const target = { kind: 'deployment_service', environment: { serverId: 'home', environmentId, projectSourceId },
            deploymentId: 'deployment-a', targetLinkId: 'target-link', serviceId: 'db', database: 'selected' } as const;
        const request = { operation: 'statement.run', target, ...(subscriptionId === undefined ? {} : { subscriptionId }), mode: 'read',
            statement: { sql: 'select 1', parameters: [] } } satisfies DatabaseOperationInputV1;
        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
        const machine = { kind: 'machine', machineId: stored.host.machineId } as const;
        const summary = { canRead: true, canWrite: false, reason: 'database_agent_access_read_only' } as const;
        const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'admitted-by-home', binding: {
                serverIdentityId: 'home', accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: machine.machineId, installationId: stored.host.installationId, custodianAccountId: 'owner',
                actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'held-read', requestEnvelopeDigest: 'a'.repeat(43), target: machine,
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, { action, input: request }),
                deploymentDatabaseAccess: { agentLevel: 'read', policyEnvironmentId: 'inherited-policy', policyRevision: revision, summary },
            },
        });
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        let hostReads = 0;
        const service = createDeploymentDatabasesServiceForHost({ seed: {
            correlationId: 'held-read', surface: 'agent', signal: new AbortController().signal,
            approvalContext: { ...stored.request.context, surface: 'agent', authority: 'account_automation', externalActionExecutionAuthorization },
            isOccurrenceCurrent: () => true,
        }, contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [],
        readHost: async () => { hostReads++; return stored.host; },
        createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy });
        try {
            await expect(service.admit(request, 'read')).resolves.toEqual({
                access: summary, environment: { serverId: 'home', environmentId: 'inherited-policy', revision },
            });
            expect(hostReads).toBe(0);
            await expect(service.admit({ ...request, target: { ...target, database: 'different' } }, 'read'))
                .rejects.toMatchObject({ code: 'target_mismatch' });
            expect(hostReads).toBe(0);
            // The reused signed decision covers exactly this admitted request (SECURITY-1201-B29).
            for (const other of [{ deploymentId: 'deployment-b' }, { serviceId: 'other-db' }, { targetLinkId: 'other-link' },
                { environment: { ...target.environment, environmentId: 'other-environment' } }]) {
                await expect(service.admit({ ...request, target: { ...target, ...other } }, 'read'))
                    .rejects.toMatchObject({ code: 'target_mismatch' });
            }
            await expect(service.admit(request, 'write')).rejects.toMatchObject({ code: 'target_mismatch' });
            expect(hostReads).toBe(0);
            // Home's refusal or a missing access fact is final; it never falls back to a local Environment decision.
            const readWith = (deploymentDatabaseAccess?: NonNullable<typeof externalActionExecutionAuthorization.binding.deploymentDatabaseAccess>['summary']) => {
                const binding = { ...externalActionExecutionAuthorization.binding };
                if (deploymentDatabaseAccess) binding.deploymentDatabaseAccess = { agentLevel: 'none', policyEnvironmentId: 'inherited-policy',
                    policyRevision: revision, summary: deploymentDatabaseAccess };
                else delete binding.deploymentDatabaseAccess;
                return createDeploymentDatabasesServiceForHost({ seed: {
                    correlationId: 'held-read', surface: 'agent', signal: new AbortController().signal,
                    approvalContext: { ...stored.request.context, surface: 'agent', authority: 'account_automation',
                        externalActionExecutionAuthorization: { ...externalActionExecutionAuthorization, binding } },
                    isOccurrenceCurrent: () => true,
                }, contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [],
                readHost: async () => { hostReads++; return stored.host; },
                createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy }).admit(request, 'read');
            };
            await expect(readWith({ canRead: false, canWrite: false, reason: 'database_agent_access_none' }))
                .rejects.toMatchObject({ code: 'database_agent_access_none' });
            await expect(readWith()).rejects.toMatchObject({ code: 'deployment_target_role_unavailable' });
            expect(hostReads).toBe(0);
        } finally { await owners.dispose(); }
    });

    it('admits telemetry by R16 even when database agent access is off, and refuses withdrawn access or another collector', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
        stored.state.environment.environment.controllerMachineId = 'app-machine';
        stored.state.environment.environment.telemetryMachineId = stored.host.machineId;
        stored.state.environment.environment.dataAgentAccess = 'none';
        const servingLinkId = stored.state.environment.environment.runtimeTargetLinkId;
        stored.state.environment = {
            ...stored.state.environment,
            targetLinks: stored.state.environment.targetLinks.map(row => ({ ...row, targetLink: {
                ...row.targetLink, activeDeploymentId: row.targetLink.id === servingLinkId ? 'serving-release' : 'different-release',
            } })),
        };
        expect(servingLinkId).toBeTruthy();
        expect(stored.state.environment.targetLinks.some(row => row.targetLink.id === servingLinkId)).toBe(true);
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        const service = createDeploymentDatabasesServiceForHost({ seed: {
            correlationId: 'telemetry-admission', surface: 'cli', signal: new AbortController().signal,
            approvalContext: { ...stored.request.context, surface: 'agent', authority: 'present_user' }, isOccurrenceCurrent: () => true,
        }, contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [], readHost: async () => stored.host,
            createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy });
        try {
            const input = { serverId: 'home', environmentId: stored.state.environment.environment.id };
            expect(await service.admitTelemetryRead!(input)).toMatchObject({ collectorMachineId: stored.host.machineId,
                environment: { environmentId: input.environmentId }, servingDeploymentId: 'serving-release' });
            expect(stored.state.reads).toBe(1);
            stored.state.environment.environment.capabilities.read = false;
            await expect(service.admitTelemetryRead!(input)).rejects.toMatchObject({ code: 'deployment_access_denied' });
            stored.state.environment.environment.capabilities.read = true;
            stored.state.environment.environment.telemetryMachineId = 'another-collector';
            await expect(service.admitTelemetryRead!(input)).rejects.toMatchObject({ code: 'machine_unavailable' });
        } finally { await owners.dispose(); }
    });

    it('requires issue status authority on the selected collector without a signed Home admission', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
        const environment = stored.state.environment.environment;
        environment.telemetryMachineId = stored.host.machineId;
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        const service = createDeploymentDatabasesServiceForHost({ seed: {
            correlationId: 'local-issue-status', surface: 'cli', signal: new AbortController().signal,
            approvalContext: { ...stored.request.context, surface: 'cli', authority: 'present_user' }, isOccurrenceCurrent: () => true,
        }, contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [], readHost: async () => stored.host,
            createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy });
        try {
            const request = { serverId: 'home', environmentId: environment.id };
            // These are the capabilities on the existing Home read for each requester.
            environment.capabilities = { ...environment.capabilities, role: 'reader', read: true, deploy: false, manage: false, changeIssueStatus: false };
            await expect(service.admitTelemetryRead(request)).resolves.toMatchObject({ collectorMachineId: stored.host.machineId });
            await expect.soft(service.admitTelemetryRead(request, 'changeIssueStatus')).rejects.toMatchObject({ code: 'source_access_denied' });
            delete environment.capabilities.changeIssueStatus;
            await expect.soft(service.admitTelemetryRead(request, 'changeIssueStatus')).rejects.toMatchObject({ code: 'source_access_denied' });
            // An ordinary member can change status even when deploy and manage are false.
            environment.capabilities.changeIssueStatus = true;
            await expect(service.admitTelemetryRead(request, 'changeIssueStatus')).resolves.toMatchObject({ collectorMachineId: stored.host.machineId });
            await expect(service.admitTelemetryClear(request)).rejects.toMatchObject({ code: 'source_access_denied' });
        } finally { await owners.dispose(); }
    });

    it.each(['plain', 'e2ee'] as const)('reads %s product analytics for own-Account collector telemetry reads without telemetryCollectorCodec', async mode => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
        const environmentId = stored.state.environment.environment.id;
        const revision = stored.state.environment.environment.revision;
        const contentArtifactId = '11111111-1111-4111-8111-111111111111';
        const funnel = { revision: 1, steps: [{ event: 'page_viewed' }, { event: 'signed_up' }] };
        const environmentContent = { ...stored.state.environment.content, telemetry: { events: true }, telemetryFunnel: funnel };
        const machineKey = new Uint8Array(32).fill(29);
        const credentials = {
            token: stored.host.credentials.token,
            encryption: mode === 'plain' ? null : {
                type: 'dataKey' as const,
                machineKey,
                publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey,
            },
        };
        const resourceKey = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
        const encode = (value: unknown) => resourceKey.mode === 'plain'
            ? encodePlainArtifactStoredContent(value)
            : Buffer.from(encryptWithDataKey(value, resourceKey.dataKey)).toString('base64');
        const artifactGet = vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
            expect(url).toBe(`https://home.test/v1/artifacts/${contentArtifactId}`);
            expect(config?.headers).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'admitted-own-funnel' });
            return {
                status: 200,
                data: {
                    id: contentArtifactId,
                    ownerAccountId: 'custody-account',
                    access: 'owner',
                    encryptionMode: mode,
                    header: encode({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' }),
                    body: encode({ body: JSON.stringify(environmentContent) }),
                    dataEncryptionKey: resourceKey.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    headerVersion: 1,
                    bodyVersion: 1,
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                },
            };
        });
        const action = parseQualifiedPluginActionId(TELEMETRY_FUNNEL_READ_ACTION_ID_V1)!;
        const machine = { kind: 'machine', machineId: stored.host.machineId } as const;
        const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'admitted-own-funnel', binding: {
                serverIdentityId: 'home', accountId: 'custody-account', accountEncryptionMode: mode,
                authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: machine.machineId, installationId: stored.host.installationId, custodianAccountId: 'custody-account',
                actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: `own-funnel-${mode}`,
                requestEnvelopeDigest: 'a'.repeat(43), target: machine,
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, {
                    action, input: { serverId: 'home', environmentId },
                }),
                deploymentTelemetryRead: [{
                    environmentId, revision, capabilities: { events: true },
                    environmentContent: { contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
                }],
            },
        });
        const authorization = Object.defineProperty({ ...parsed }, 'requesterHttpProjection', {
            value: {
                accountId: 'custody-account',
                serverId: 'home',
                serverIdentityId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                accountEncryptionMode: mode,
                isCurrent: async () => true,
                createRequestHeaders: async () => ({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'admitted-own-funnel' }),
            },
            enumerable: false,
        });
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        const service = createDeploymentDatabasesServiceForHost({
            seed: {
                correlationId: `own-funnel-${mode}`, surface: 'ui', signal: new AbortController().signal,
                approvalContext: { ...stored.request.context, authority: 'present_user', externalActionExecutionAuthorization: authorization },
                isOccurrenceCurrent: () => true,
            },
            contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [],
            readHost: async () => ({ ...stored.host, credentials }),
            createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
        });
        try {
            const admitted = await service.admitTelemetryRead!({ serverId: 'home', environmentId });
            expect(admitted.readProductAnalytics).toBeTypeOf('function');
            await expect(admitted.readProductAnalytics!()).resolves.toEqual({ eventsEnabled: true, funnel });
            expect(artifactGet).toHaveBeenCalledTimes(1);
            expect(stored.state.reads).toBe(0);
        } finally { await owners.dispose(); }
    });

    it('keeps telemetryCollectorCodec scoped artifact reads and fails closed without host fallback when unavailable', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
        const environmentId = stored.state.environment.environment.id;
        const revision = stored.state.environment.environment.revision;
        const contentArtifactId = '22222222-2222-4222-8222-222222222222';
        const funnel = { revision: 2, steps: [{ event: 'visit' }, { event: 'checkout' }] };
        const environmentContent = { ...stored.state.environment.content, telemetry: { events: true }, telemetryFunnel: funnel };
        let available = true;
        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            expect(url).toBe(`https://home.test/v1/artifacts/${contentArtifactId}`);
            if (!available) return { status: 404, data: {} };
            return {
                status: 200,
                data: {
                    id: contentArtifactId,
                    ownerAccountId: 'requester',
                    access: 'owner',
                    encryptionMode: 'plain',
                    header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(environmentContent) }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    headerVersion: 1,
                    bodyVersion: 1,
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                },
            };
        });
        const action = parseQualifiedPluginActionId(TELEMETRY_FUNNEL_READ_ACTION_ID_V1)!;
        const machine = { kind: 'machine', machineId: stored.host.machineId } as const;
        const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'admitted-codec-funnel', binding: {
                serverIdentityId: 'home', accountId: 'requester', accountEncryptionMode: 'plain',
                authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: machine.machineId, installationId: stored.host.installationId, custodianAccountId: 'custody-account',
                actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'codec-funnel',
                requestEnvelopeDigest: 'a'.repeat(43), target: machine,
                telemetryCollectorCodec: true,
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, {
                    action, input: { serverId: 'home', environmentId },
                }),
                deploymentTelemetryRead: [{
                    environmentId, revision, capabilities: { events: true },
                    environmentContent: { contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
                }],
            },
        });
        const withHttp = Object.defineProperty({ ...parsed }, 'requesterHttpProjection', {
            value: {
                accountId: 'requester',
                serverId: 'home',
                serverIdentityId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                accountEncryptionMode: 'plain',
                isCurrent: async () => true,
                createRequestHeaders: async () => ({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'admitted-codec-funnel' }),
            },
            enumerable: false,
        });
        const projected = projectRequesterTelemetryArtifact(withHttp);
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        let hostReads = 0;
        const makeService = (externalActionExecutionAuthorization: typeof projected) => createDeploymentDatabasesServiceForHost({
            seed: {
                correlationId: 'codec-funnel', surface: 'ui', signal: new AbortController().signal,
                approvalContext: { ...stored.request.context, authority: 'present_user', externalActionExecutionAuthorization },
                isOccurrenceCurrent: () => true,
            },
            contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [],
            readHost: async () => { hostReads++; return stored.host; },
            createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
        });
        try {
            const admitted = await makeService(projected).admitTelemetryRead!({ serverId: 'home', environmentId });
            await expect(admitted.readProductAnalytics!()).resolves.toEqual({ eventsEnabled: true, funnel });
            available = false;
            await expect(admitted.readProductAnalytics!()).rejects.toMatchObject({ code: 'deployment_content_unavailable' });
            // Even without the attached reader, telemetryCollectorCodec must never fall back to host custody.
            const unattached = await makeService(withHttp).admitTelemetryRead!({ serverId: 'home', environmentId });
            await expect(unattached.readProductAnalytics!()).rejects.toMatchObject({ code: 'deployment_content_unavailable' });
            expect(hostReads).toBe(0);
            expect(stored.state.reads).toBe(0);
        } finally { await owners.dispose(); }
    });

    it('uses requesterAccountProjection.readArtifact when present and refuses cross-account host fallback without telemetryCollectorCodec', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
        const environmentId = stored.state.environment.environment.id;
        const revision = stored.state.environment.environment.revision;
        const contentArtifactId = '33333333-3333-4333-8333-333333333333';
        const funnel = { revision: 1, steps: [{ event: 'open' }, { event: 'activate' }] };
        const environmentContent = { ...stored.state.environment.content, telemetry: { events: true }, telemetryFunnel: funnel };
        const action = parseQualifiedPluginActionId(TELEMETRY_FUNNEL_READ_ACTION_ID_V1)!;
        const machine = { kind: 'machine', machineId: stored.host.machineId } as const;
        const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'admitted-projected-funnel', binding: {
                serverIdentityId: 'home', accountId: 'requester', accountEncryptionMode: 'e2ee',
                authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: machine.machineId, installationId: stored.host.installationId, custodianAccountId: 'custody-account',
                actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'projected-funnel',
                requestEnvelopeDigest: 'a'.repeat(43), target: machine,
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, {
                    action, input: { serverId: 'home', environmentId },
                }),
                deploymentTelemetryRead: [{
                    environmentId, revision, capabilities: { events: true },
                    environmentContent: { contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
                }],
            },
        });
        const readArtifact = vi.fn(async () => ({
            artifactId: contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
            document: {
                artifactId: contentArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
                body: JSON.stringify(environmentContent),
                revision: { headerVersion: 1, bodyVersion: 1 },
            },
        }));
        const withProjection = Object.defineProperty({ ...parsed }, 'requesterAccountProjection', {
            value: { accountId: 'requester', serverId: 'home', accountEncryptionMode: 'e2ee', isCurrent: async () => true, readArtifact },
            enumerable: false,
        });
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        let hostReads = 0;
        const makeService = (externalActionExecutionAuthorization: typeof parsed) => createDeploymentDatabasesServiceForHost({
            seed: {
                correlationId: 'projected-funnel', surface: 'api', signal: new AbortController().signal,
                approvalContext: { ...stored.request.context, authority: 'account_automation', externalActionExecutionAuthorization },
                isOccurrenceCurrent: () => true,
            },
            contributes: { deploymentTargets: [], activationTargets: [] }, targetRegistrations: [],
            readHost: async () => { hostReads++; return stored.host; },
            createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
        });
        try {
            const admitted = await makeService(withProjection).admitTelemetryRead!({ serverId: 'home', environmentId });
            await expect(admitted.readProductAnalytics!()).resolves.toEqual({ eventsEnabled: true, funnel });
            expect(readArtifact).toHaveBeenCalledTimes(1);
            // Cross-account without telemetryCollectorCodec or requesterAccountProjection must fail closed without touching custodian host.
            const unprojected = await makeService(parsed).admitTelemetryRead!({ serverId: 'home', environmentId });
            await expect(unprojected.readProductAnalytics!()).rejects.toMatchObject({ code: 'deployment_content_unavailable' });
            expect(hostReads).toBe(0);
            expect(stored.state.reads).toBe(0);
        } finally { await owners.dispose(); }
    });

    it.each([
        { protection: 'production', origin: 'production' },
        { protection: 'nonProduction', origin: 'preview' },
    ] as const)('lists the selected native service with $origin origin without provider credentials', async ({ protection, origin }) => {
        const stored = createDeploymentTargetRoleAdmissionFixture('inspect', { preview: true });
        stored.state.environment.environment.controllerMachineId = 'other-controller';
        stored.state.environment.environment.protection = protection;
        const native = stored.state.environment.targetLinks[0]!;
        native.targetLink.targetKind = 'ownServer';
        native.targetLink.source = { kind: 'host', id: 'own-server' };
        native.targetLink.activeDeploymentId = 'deployment-a';
        native.targetLink.members = [{ machineId: 'controller', installationId: 'installation-controller', state: 'active' }];
        stored.state.environment.content.template = {
            templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1', ref: { kind: 'version', version: '1' } },
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
            services: ['db'], data: [{ engine: 'postgres', service: 'db', version: '17', variables: { database: 'DB_NAME' } }],
        };
        stored.state.environment.content.bindings = [{ purpose: 'variable', name: 'DB_NAME', phase: 'runtime', source: { kind: 'value', value: 'pending' } }];
        const active = [{ purpose: 'variable' as const, name: 'DB_NAME', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'deployed' } }];
        const original = stored.state.receipt.content;
        // Persisted receipt is the external boundary. Use the actual native receipt fixture's approved basis.
        const { createDeploymentReceiptDetailV1 } = await import('@happier-dev/deployments/testing/v1');
        const receipt = createDeploymentReceiptDetailV1();
        const { OwnServerDeploymentInputBasisV1Schema } = await import('@happier-dev/deployments/contracts/v1');
        const basis = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1, environmentId: stored.state.environment.environment.id, environmentRevision: 1,
            targetLinkId: 'target-link', targetLinkRevision: 1, sourceIntent: receipt.content.sourceIntent, manifestFingerprint: 'manifest',
            configInputDigests: [], physicalProjectName: 'native', toolVersion: '2.40.1', services: ['db'], profiles: [], bindings: active,
            images: receipt.content.images, ownServer: stored.state.environment.content.ownServer, members: [{ machineId: 'controller', installationId: 'installation-controller' }] });
        stored.state.receipt = { ...receipt, content: { ...receipt.content, ownServer: { ...receipt.content.ownServer!,
            approvedInputBasis: { ...basis, bindings: active, services: ['db'] } } } };
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
        const environment = { serverId: 'home', environmentId: stored.state.environment.environment.id,
            projectSourceId: stored.state.environment.environment.projectSourceId };
        const provider = normalizePluginManifestV2(PLUGIN_MANIFEST);
        const definition = provider.contributes.deploymentTargets.find(entry => entry.role === 'data');
        if (!definition) throw new Error('Expected a managed data target definition');
        const selected = createDeploymentTargetRoleAdmissionFixture('branches.list').state.environment.targetLinks[0]!;
        selected.targetLink.source = { kind: 'plugin', contribution: { pluginId: provider.id, localId: definition.id } };
        selected.targetLink.targetKind = definition.targetKind;
        const readReceipt = stored.host.readReceipt;
        const readEnvironment = vi.fn(stored.host.readEnvironment);
        let receiptBarrier: Promise<void> | undefined;
        const receiptStarted = createDeferred<void>();
        let providerStarts = 0;
        const service = createDeploymentDatabasesServiceForHost({ seed: {
            correlationId: 'native-selection', surface: 'cli', signal: new AbortController().signal,
            approvalContext: { ...stored.request.context, authority: 'present_user' }, isOccurrenceCurrent: () => true,
        }, contributes: { deploymentTargets: [{ pluginId: provider.id, identity: { pluginId: provider.id, localId: definition.id },
            definition, provenance: 'first_party', source: { kind: 'bundled' }, manifestPath: '/fixture/neon/plugin.json' }],
            activationTargets: [] }, targetRegistrations: [], readHost: async () => ({ ...stored.host, readEnvironment,
            async readReceipt(input) { if (receiptBarrier) { receiptStarted.resolve(); await receiptBarrier; } return readReceipt(input); },
        }), async prepareTarget() {
            providerStarts++;
            throw new PluginError({ code: 'deployment_target_role_unavailable' });
        },
            createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy });
        try {
            expect(await service.listTargets({ scope: { kind: 'environment', environment } })).toMatchObject({ targets: [{
                target: { kind: 'deployment_service', environment, deploymentId: 'deployment-a', targetLinkId: 'target-link', serviceId: 'db', database: 'deployed' },
                engine: 'postgresql', origin: { environment: origin }, access: { canRead: true, canWrite: false },
                automationSubject: { ok: true, subject: { kind: 'database', serverId: environment.serverId,
                    target: { kind: 'environment', environmentId: environment.environmentId, service: 'db' } } },
            }], completeness: { complete: true } });
            stored.state.environment.environment.dataEditorMode = 'managers';
            stored.state.environment.environment.capabilities.editData = true;
            // A held workbench read is admitted per request from the current Environment, with no connection.
            const native = { operation: 'describe' as const, target: { kind: 'deployment_service' as const, environment,
                deploymentId: 'deployment-a', targetLinkId: 'target-link', serviceId: 'db', database: 'deployed' } };
            readEnvironment.mockClear();
            expect(await service.admit(native, 'read')).toEqual({ access: { canRead: true, canWrite: true },
                environment: { serverId: stored.state.environment.environment.serverId, environmentId: environment.environmentId,
                    revision: stored.state.environment.environment.revision } });
            expect(readEnvironment.mock.calls.map(([request]) => request.targetLinkId)).toEqual([undefined]);
            stored.state.environment.environment.dataEditorMode = 'off';
            stored.state.environment.environment.capabilities.editData = false;
            await expect(service.admit(native, 'write')).rejects.toMatchObject({ code: 'database_editing_off' });
            stored.state.environment.environment.controllerMachineId = stored.host.machineId;
            stored.state.environment.targetLinks = [...stored.state.environment.targetLinks, selected];
            const releaseReceipt = createDeferred<void>();
            receiptBarrier = releaseReceipt.promise;
            const listing = service.listTargets({ scope: { kind: 'environment', environment } }).catch((error: unknown) => error);
            await Promise.race([receiptStarted.promise, listing]);
            const providerStartsWhileReceiptPending = providerStarts;
            releaseReceipt.resolve();
            expect(await listing).toMatchObject({ targets: [{ target: { kind: 'deployment_service', database: 'deployed' } }],
                completeness: { complete: false, reason: 'transport_unproven' } });
            expect(providerStartsWhileReceiptPending).toBe(1);
        } finally { await owners.dispose(); }
    });

    it('reads and applies a reviewed MySQL write on the exact managed Link', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
        stored.state.environment.environment.protection = 'production';
        const pluginManifest = normalizePluginManifestV2(PLUGIN_MANIFEST);
        const pluginId = pluginManifest.id;
        const source = pluginManifest.contributes.deploymentTargets.find(entry => entry.role === 'data')!;
        if (source.role !== 'data' || !source.dataV1?.database) throw new Error('Expected managed data declaration');
        const engine = 'mysql';
        const definition = { ...source, dataV1: { ...source.dataV1, database: { ...source.dataV1.database, engineId: engine } } };
        const selected = stored.state.environment.targetLinks[0]!;
        selected.targetLink.source = { kind: 'plugin', contribution: { pluginId, localId: definition.id } };
        selected.targetLink.targetKind = definition.targetKind;
        const account = { service: { pluginId, localId: 'neon' }, accountId: 'selected-account' };
        selected.content!.credentialPrincipal = { kind: 'account', accountId: 'custody-account',
            purpose: { consumer: { pluginId, localId: 'projects-link' }, purpose: 'deploy-manage' }, target: { kind: 'account', account } };
        const revision = 'csr_abcdefghijklmnopqrstuv';
        const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, status: 'connected',
            authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revision,
            configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null,
            displayName: 'Selected Neon Account', scopes: [] });
        const accountDescriptor = pluginManifest.contributes.connectedAccountDescriptors[0]!;
        const unexpected = async (): Promise<never> => { throw new Error('Discovery cannot select or mutate credentials'); };
        const purposeOwner = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: 'custody-account',
            store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
            selectTarget: unexpected, resolveTarget: createPurposeTargetResolver({ available: true,
                resolveService: async () => ({ service: account.service, authentication: accountDescriptor.authentication }), listAccounts: async () => [profile] }),
            resolveCredentialRevision: async () => revision, materializeAccount: async ({ credentialRevisionBasis }) => {
                credentialRevisionBasis?.captureCredentialRevision(revision);
                return { kind: 'httpHeaders', headers: { authorization: 'Bearer selected-provider-credential' } };
            },
            projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected });
        const requests: HttpRequest[] = [];
        // Provider HTTP and stored Environment reads are the actual external boundaries.
        const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} },
            http: createStablePluginHttpHost({ purposeHost: createConnectedAccountPluginHttpPurposeHost(purposeOwner, { registerRawForRedaction() {} }),
                adapter: { async request(request) { requests.push(request);
                    return { status: 200, headers: {}, body: new Uint8Array(), finalUrl: request.url }; },
                    async openWebSocket(): Promise<never> { throw new Error('No WebSocket in database discovery'); } } }) });
        const environment = { serverId: 'home', environmentId: stored.state.environment.environment.id,
            projectSourceId: stored.state.environment.environment.projectSourceId };
        const target: DatabaseManagedDeploymentTargetV1 = { kind: 'managed_deployment', environment,
            targetLinkId: selected.targetLink.id, contribution: { pluginId, contributionId: definition.id },
            platformProjectId: selected.content!.providerIdentity!.providerResourceId,
            branchId: selected.content!.providerIdentity!.providerEnvironment, database: 'selected-database'.padEnd(64, 'x') };
        const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(47));
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1,
            installationId: stored.host.installationId, publicKey: encodeBase64(keys.publicKey, 'base64url'),
            privateKey: encodeBase64(keys.secretKey, 'base64url') });
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        const resourceId = 'fixture-managed-writer';
        stored.state.environment.content.bindings = [{ purpose: 'dataRole', targetLinkId: target.targetLinkId, role: 'write',
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision: 1 } }];
        let writeUrl = `mysql://writer:fixture@selected/${target.database}`;
        let savedReaderId: string | undefined;
        const savedReaderNames: string[] = [];
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            expect(url).toBe('https://home.test/v1/account/encryption/currentness');
            return { status: 200, data: { mode: 'plain', version: 1, updatedAt: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null } };
        });
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            if (request.url === 'https://home.test/v1/account/saved-secrets/resources') {
                expect(request.method).toBe('POST');
                const { resourceId, displayName } = SharedSavedSecretCreateInputV1Schema.parse(request.data);
                if (displayName === undefined) throw new Error('The saved reader needs its generated display name');
                savedReaderId = resourceId;
                savedReaderNames.push(displayName);
                expect(savedReaderId).toEqual(expect.any(String));
                return { status: 200, data: { resourceId: savedReaderId, revision: 1 } };
            }
            return { status: 200, data: { ok: true, grants: [
                await sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer, subject: { v: 1, kind: 'secret', environmentId: environment.environmentId,
                    machineId: stored.host.machineId, installationId: stored.host.installationId, resourceId, resourceRevision: 1 },
                    installationXWingPublicKey: (await machineSecretGrantTestKeys(keys.secretKey)).xWingPublicKey, content: { kind: 'secret', value: writeUrl } }),
            ] } };
        });
        const host = { ...stored.host, credentials: { encryption: null, token: `header.${encodeBase64(
            new TextEncoder().encode(JSON.stringify({ sub: stored.host.credentialOwnerAccountId })), 'base64url')}.signature` },
            readConnectedAccountPurposes: () => ({ owner: purposeOwner }) };

        let committed = 'managed-row';
        let createdReader: string | undefined;
        createConnection.mockImplementation(({ uri }: { uri: string }) => {
            const address = new URL(uri);
            let pending = committed;
            const frame = (values: string[], names: string[]) => [
                [values], names.map(name => ({ name, columnType: 253, characterSet: 45 })),
            ];
            const client = {
                async execute(sql: string, values: readonly string[] = []) {
                    if (sql === 'SELECT label FROM items') return frame([committed], ['label']);
                    if (sql === 'UPDATE items SET label=?' && address.username === 'writer') {
                        pending = values[0]!;
                        return [{ affectedRows: 1 }, []];
                    }
                    throw new Error('Unexpected MySQL statement');
                },
                async query(sql: string) {
                    if (sql.startsWith('SELECT VERSION()')) return frame(['8.4.7', '', address.pathname.slice(1), address.username, address.hostname, '3306', '1', '0'],
                        ['version', 'sql_mode', 'database', 'current_user', 'hostname', 'port', 'autocommit', 'read_only']);
                    if (sql === 'COMMIT') committed = pending;
                    if (sql === 'SELECT @@GLOBAL.partial_revokes, @@GLOBAL.mandatory_roles') {
                        return frame(['0', ''], ['partial_revokes', 'mandatory_roles']);
                    }
                    const created = /^CREATE USER '(happier_ro_[a-f0-9]+)'@'%'/u.exec(sql);
                    if (created) {
                        createdReader = created[1];
                        return frame([createdReader!, '%', 'generated-fixture-password'], ['user', 'host', 'generated password']);
                    }
                    if (createdReader && sql === `SHOW GRANTS FOR '${createdReader}'@'%'`) {
                        const grantee = '`' + createdReader + '`@`%`';
                        return [[['GRANT USAGE ON *.* TO ' + grantee],
                            ['GRANT SELECT, SHOW VIEW ON `' + target.database + '`.* TO ' + grantee]], [{ name: 'Grants', columnType: 253, characterSet: 45 }]];
                    }
                    return [[], []];
                },
            };
            return Object.assign(new EventEmitter(), { connect(callback: () => void) { callback(); },
                promise: () => client, destroy() {} });
        });
        const databaseEngines = createDatabaseEnginesService({ targets: [],
            registry: { targetRegistrations: [], async activateContributionsOnDemand() { return []; } } });
        const read = { operation: 'statement.run', target, mode: 'read',
            statement: { sql: 'SELECT label FROM items', parameters: [] } } satisfies DatabaseOperationInputV1;
        const write = { operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
            statements: [{ sql: 'UPDATE items SET label=?', parameters: [{ type: 'text', value: 'reviewed' }] }] } satisfies DatabaseOperationInputV1;
        const descriptor = (target: DatabaseManagedDeploymentTargetV1): DatabaseDescriptorV1 => ({ target,
            engine, label: target.database, origin: { label: 'Linked database' }, capabilities: [],
            placement: { serverId: 'home', accountId: 'custody-account', machineId: 'controller', installationId: 'installation-controller' } });
        const runtime: DeploymentTargetDatabaseRuntimeV1 = {
            async listTargets(input, context) {
                expect(context.plugin.id).toBe(pluginId);
                await context.services.http.request({ url: 'https://console.neon.tech/api/v2/selected-database', method: 'GET',
                    redirect: 'error',
                    credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'deploy-manage', origin: 'https://console.neon.tech',
                        method: 'GET', headerNames: ['authorization'] } });
                return { targets: [descriptor({ ...input.target, database: target.database })], completeness: { complete: true } };
            },
            async open(input, context) {
                const { services } = context;
                if (!services.databaseEngines || !services.secrets.readDataRole) throw new Error('Missing admitted database services');
                const connectionString = input.access === 'write'
                    ? await services.secrets.readDataRole({ role: 'write' })
                    : `mysql://reader:fixture@selected/${input.target.database}`;
                const connection = await services.databaseEngines.open(engine, {
                    connectionString, access: input.access, signal: context.signal,
                });
                return { descriptor: descriptor(input.target), connection };
            },
        };
        const createService = (approvalContext: ActionExecutorContext = { ...stored.request.context, authority: 'present_user' },
            requesterAccount?: ReturnType<typeof createInvocationSavedSecretOperationContextV1>) =>
            createDeploymentDatabasesServiceForHost({ seed: {
            correlationId: 'host-selection', surface: 'cli', signal: new AbortController().signal,
            databaseEngines, approvalContext, requesterAccount, isOccurrenceCurrent: () => true,
        }, contributes: { deploymentTargets: [{ pluginId, identity: { pluginId, localId: definition.id }, definition,
            provenance: 'first_party', source: { kind: 'bundled' }, manifestPath: '/fixture/neon/plugin.json', pluginVersion: pluginManifest.version }],
            activationTargets: [{ pluginId, manifest: pluginManifest, provenance: 'first_party', source: { kind: 'bundled' },
                manifestPath: '/fixture/neon/plugin.json', daemonEntryPath: null,
                sourceSpec: { kind: 'path', locator: '/fixture/neon', trustPolicy: 'local_trusted', installPolicy: 'link' } }] },
            targetRegistrations: [{ pluginId, occurrenceId: 'provider', registration: { family: 'deploymentTargets', localId: definition.id, value: runtime } }],
            readHost: async () => host,
            readCurrentOccurrenceId: () => 'provider',
            createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
        });
        const service = createService();
        try {
            const beforeSelection = requests.length;
            expect(await service.listTargets({ scope: { kind: 'environment', environment,
                selection: { kind: 'managed_link', targetLinkId: 'another-link' } } }))
                .toEqual({ targets: [], completeness: { complete: true } });
            expect(requests).toHaveLength(beforeSelection);
            const readsBeforeSelectedLink = stored.state.reads;
            const listed = await service.listTargets({ scope: { kind: 'environment', environment,
                selection: { kind: 'managed_link', targetLinkId: target.targetLinkId } } });
            expect(requests).toHaveLength(beforeSelection + 1);
            const origin = {
                label: 'Linked database',
                environment: 'production',
                environmentName: stored.state.environment.content.name,
            };
            expect(listed).toMatchObject({ targets: [{ target, origin, access: { canRead: true, canWrite: false, reason: 'database_editing_off' } }], completeness: { complete: true } });
            const automationSubject = { ok: true, subject: { kind: 'database', serverId: environment.serverId,
                target: { kind: 'managed_deployment', environmentId: environment.environmentId,
                    targetLinkId: target.targetLinkId } } };
            expect(listed.targets[0]?.automationSubject).toEqual(automationSubject);
            expect(stored.state.reads).toBe(readsBeforeSelectedLink + 1);
            expect(requests).toMatchObject([{ headers: { authorization: 'Bearer selected-provider-credential' } }]);
            const resolved = await service.resolve(read, 'read');
            expect(resolved.descriptor).toMatchObject({ target, origin });
            expect(resolved.descriptor.automationSubject).toEqual(automationSubject);
            try {
                await expect(resolved.connection.execute(read)).resolves.toMatchObject({ ok: true,
                    results: [{ rows: [{ cells: [{ type: 'text', value: 'managed-row' }] }] }] });
            } finally { await resolved.connection.close(); }
            await expect(service.resolve(write, 'write'))
                .rejects.toMatchObject({ code: 'database_editing_off' });
            for (const changed of [{ platformProjectId: 'neighbor-project' }, { branchId: 'neighbor-branch' },
                { contribution: { pluginId: 'neighbor.provider', contributionId: definition.id } }]) {
                await expect(service.resolve({ operation: 'describe', target: { ...target, ...changed } }, 'read'))
                    .rejects.toMatchObject({ code: 'target_mismatch' });
            }
            await expect(service.listTargets({ scope: { kind: 'environment', environment: { ...environment, projectSourceId: 'neighbor-source' } } }))
                .rejects.toMatchObject({ code: 'deployment_access_denied' });
            stored.state.environment = { ...stored.state.environment, environment: { ...stored.state.environment.environment,
                dataEditorMode: 'managers', capabilities: { ...stored.state.environment.environment.capabilities, editData: true } } };
            expect(await service.listTargets({ scope: { kind: 'environment', environment } }))
                .toMatchObject({ targets: [{ access: { canRead: true, canWrite: true } }] });
            const writable = await service.resolve(write, 'write');
            try {
                expect(writable.descriptor.access).toMatchObject({ canWrite: true });
                expect(writable.descriptor).not.toHaveProperty('endpointTrust');
                await expect(writable.connection.execute(write)).resolves.toMatchObject({ ok: true,
                    results: [{ affectedRows: '1' }] });
            } finally { await writable.connection.close(); }
            expect(committed).toBe('reviewed');

            for (const mismatched of [`postgresql://writer:fixture@selected/${target.database}`,
                'mysql://writer:fixture@selected/neighbor']) {
                writeUrl = mismatched;
                await expect(service.resolve(write, 'write')).rejects.toMatchObject({ code: 'target_mismatch' });
            }
            // One data connection for each successful open; the mismatches never reach the driver.
            expect(createConnection).toHaveBeenCalledTimes(2);

            // An adapter that exposes the exact direct endpoint uses the shared read-role setup owner.
            runtime.readRoleEndpoint = vi.fn(async () => ({ connectionString: `mysql://selected/${target.database}` }));
            await expect(service.resolve(read, 'read')).rejects.toMatchObject({ code: 'read_role_setup_required' });
            expect(runtime.readRoleEndpoint).not.toHaveBeenCalled();
            expect(createConnection).toHaveBeenCalledTimes(2);
            stored.state.environment.environment.capabilities.manageBindings = true;
            writeUrl = `mysql://writer:fixture@selected/${target.database}`;
            const preview = await service.createReadAccess!({ target, mode: 'preview' });
            expect(preview).toMatchObject({ ok: true, status: 'review', role: expect.stringMatching(/^happier_ro_/u),
                statements: [expect.stringContaining('IDENTIFIED BY RANDOM PASSWORD'), expect.stringContaining('GRANT SELECT, SHOW VIEW'),
                    expect.stringContaining('ACCOUNT UNLOCK')] });
            expect(JSON.stringify(preview)).not.toContain('writer:fixture');
            if (preview.status !== 'review') throw new Error('Expected reviewed read-only login SQL');
            const action = { pluginId: 'happier.database', localId: databaseActionLocalIdV1(DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1) };
            const context: ActionExecutorContext = { ...stored.request.context, authority: 'present_user', surface: 'cli' };
            const refusedChild = { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
                failureCause: { phase: 'deployment.reviewed_child', errorClass: 'Error', errorCode: 'child_mismatch', httpStatus: null } } satisfies ActionExecuteFailure;
            const executeChild = vi.fn<NonNullable<ActionExecutorContext['executeHostReviewedChildAction']>>(async () => refusedChild);
            const applyReview = (review: typeof preview) => {
                const apply = { target, mode: 'apply', role: review.role, statements: review.statements } as const;
                const reviewed = createService({ ...context, executeHostReviewedChildAction: executeChild,
                    hostReviewedChild: createHostReviewedChildPortV1({ actionId: 'action.invoke', input: { action, input: apply },
                        context, reviewAdmitted: true }),
                });
                return reviewed.createReadAccess!(apply).catch((error: unknown) => error);
            };
            const failure = await applyReview(preview);
            expect(createdReader).toBe(preview.role);
            expect(savedReaderId).toEqual(expect.any(String));
            expect(executeChild).toHaveBeenCalledTimes(1);
            expect(failure).toMatchObject({ code: 'database_read_role_binding_failed', data: {
                details: { role: preview.role, savedSecretRef: formatSharedSavedSecretRefV1(savedReaderId!), resourceRevision: 1 },
                failureCause: refusedChild.failureCause,
            } });
            expect(JSON.stringify(failure)).not.toContain('generated-fixture-password');
            const nextPreview = await service.createReadAccess!({ target, mode: 'preview' });
            if (nextPreview.status !== 'review') throw new Error('Expected another read-only login review');
            expect(await applyReview(nextPreview)).toMatchObject({ code: 'database_read_role_binding_failed', data: {
                details: { role: nextPreview.role, savedSecretRef: formatSharedSavedSecretRefV1(savedReaderId!), resourceRevision: 1 },
            } });
            expect(new Set(savedReaderNames).size).toBe(2);
            expect(savedReaderNames[0]).toContain(preview.role);
            expect(savedReaderNames[1]).toContain(nextPreview.role);

            const savedSecretRef = formatSharedSavedSecretRefV1('unlisted-fixture-reference');
            const requesterAccount = createInvocationSavedSecretOperationContextV1({
                credentials: host.credentials, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
                snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
                    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [],
                    scopeKey: resolveAccountSettingsScopeKeyForToken(host.credentials.token) },
            });
            const observeCatalog = vi.mocked(axios.get);
            const originalRead = observeCatalog.getMockImplementation()!;
            let catalogReads = 0;
            observeCatalog.mockImplementation(async (url, config) => {
                if (url !== 'https://home.test/v1/account/saved-secrets/resources/materials') return originalRead(url, config);
                catalogReads++;
                return { status: 200, data: { resources: [] } };
            });
            const attach = { target, savedSecretRef, resourceRevision: 1 };
            const opening = createConnection.mock.calls.length;
            const diagnostic = vi.spyOn(logger, 'warnLocalFile');
            try {
                const attachAction = { pluginId: action.pluginId, localId: databaseActionLocalIdV1(DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1) };
                const attachService = createService({ ...context, executeHostReviewedChildAction: executeChild,
                    hostReviewedChild: createHostReviewedChildPortV1({ actionId: 'action.invoke',
                        input: { action: attachAction, input: attach }, context, reviewAdmitted: true }),
                }, requesterAccount);
                await expect(attachService.attachReadAccess!(attach)).rejects.toMatchObject({ code: 'secret_missing' });
                expect(catalogReads).toBe(1);
                expect(createConnection).toHaveBeenCalledTimes(opening);
                expect(executeChild).toHaveBeenCalledTimes(2);
                expect(diagnostic).toHaveBeenCalledWith('[Deployment] Saved Secret attachment refused', {
                    phase: 'deployment.database.read_access.saved_secret', reason: 'reference_forbidden',
                });
                expect(JSON.stringify(diagnostic.mock.calls)).not.toContain(savedSecretRef);
            } finally { diagnostic.mockRestore(); observeCatalog.mockImplementation(originalRead); }

            const verified = await service.resolve(write, 'write');
            try {
                expect(verified.descriptor).not.toHaveProperty('endpointTrust');
            } finally { await verified.connection.close(); }

            // Workbench writes reach the same declared endpoint as reads: TLS is mandatory and the
            // provider's unverified trust is honoured; the person's URL options cannot turn it off.
            runtime.readRoleEndpoint = vi.fn(async () => ({ connectionString: `mysql://selected/${target.database}`,
                trust: 'encrypted_unverified' as const }));
            writeUrl = `mysql://writer:fixture@selected:3306/${target.database}?ssl=false&sslmode=DISABLED`;
            const encrypted = await service.resolve(write, 'write');
            try {
                expect(encrypted.descriptor).toMatchObject({ endpointTrust: 'encrypted_unverified' });
                await expect(encrypted.connection.execute(write)).resolves.toMatchObject({ ok: true });
            } finally { await encrypted.connection.close(); }
            expect(createConnection.mock.calls.at(-1)?.[0]).toMatchObject({ uri: `mysql://writer:fixture@selected/${target.database}`,
                ssl: { rejectUnauthorized: false, verifyIdentity: false } });
            const opened = createConnection.mock.calls.length;
            writeUrl = `mysql://writer:fixture@private.railway.internal/${target.database}`;
            await expect(service.resolve(write, 'write')).rejects.toMatchObject({ code: 'target_mismatch' });
            expect(createConnection).toHaveBeenCalledTimes(opened);

            const capture = service.captureConnectionEndpoint;
            expect(capture).toBeTypeOf('function');
            await expect(capture!({ ...target, platformProjectId: 'adjacent-project' }))
                .rejects.toMatchObject({ code: 'target_mismatch' });
            const captured = await capture!(target);
            expect(captured).toEqual({ connectionString: `mysql://selected/${target.database}`,
                trust: 'encrypted_unverified' });
            expect(createConnection).toHaveBeenCalledTimes(opened);

            // Only a plugin provider declares an endpoint. A host-owned or legacy data link declares none, so Backup
            // keeps its stored address with verified TLS instead of a refusal.
            const declarationRequest = { targetLinkId: selected.targetLink.id, database: target.database,
                context: { ...stored.request.context, authority: 'present_user' as const }, signal: new AbortController().signal };
            for (const linkSource of [{ kind: 'host' as const, id: selected.targetLink.targetKind }, undefined]) {
                const environmentDetail = { ...stored.state.environment, targetLinks: stored.state.environment.targetLinks.map(row => (
                    row === selected ? { ...row, targetLink: { ...row.targetLink, source: linkSource } } : row)) };
                await expect(service.withManagedDataEndpoint({ ...declarationRequest, environment: environmentDetail as never }, async () => {
                    throw new Error('Unexpected provider declaration');
                }))
                    .resolves.toBeUndefined();
            }
        } finally { await owners.dispose(); }
    });
    it.for(['settings', 'binding', 'backup archive', 'refused native read'] as const)(
        'uses Supabase bound roles and protects a reviewed login across a concurrent %s change', async (changed, { skip }) => {
        if (changed !== 'backup archive' && (!nativePostgresqlAvailable || !existsSync('/usr/bin/openssl'))) skip();
        const root = await mkdtemp(join(tmpdir(), 'happier-supabase-direct-'));
        const cleanup: (() => Promise<void>)[] = [];
        try {
            const setupNative = async () => {
                const certificateFile = join(root, 'fixture.crt');
                const keyFile = join(root, 'fixture.key');
                execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
                    '-out', certificateFile, '-keyout', keyFile], { stdio: 'pipe' });
                const [certificate, key] = await Promise.all([readFile(certificateFile, 'utf8'), readFile(keyFile, 'utf8')]);
                supabaseFixtureTrust.certificate = certificate;
                cleanup.push(async () => { supabaseFixtureTrust.certificate = ''; });
                const postgres = await createNativePostgresqlFixture(root, undefined, { certificate, key });
                cleanup.push(postgres.close);
                await postgres.execute(`
                    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
                    CREATE TABLE items (id bigint PRIMARY KEY, label text NOT NULL);
                    INSERT INTO items VALUES (9007199254740993, 'fixture-row');
                    CREATE ROLE "workbench_reader.branch-main" LOGIN PASSWORD 'fixture-reader';
                    GRANT SELECT ON items TO "workbench_reader.branch-main";
                    CREATE ROLE "workbench_writer.branch-main" LOGIN CREATEROLE PASSWORD 'fixture-writer';
                    GRANT SELECT, UPDATE ON items TO "workbench_writer.branch-main";
                    GRANT USAGE ON SCHEMA public TO "workbench_writer.branch-main" WITH GRANT OPTION;
                    GRANT SELECT ON items TO "workbench_writer.branch-main" WITH GRANT OPTION;
                `);
                return postgres;
            };
            const postgres = changed === 'backup archive' ? undefined : await setupNative();
            const port = postgres?.port ?? 5432;
            const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
            stored.state.environment.environment.capabilities.editData = true;
            stored.state.environment.environment.dataEditorMode = 'managers';
            const manifest = normalizePluginManifestV2(SUPABASE_MANIFEST);
            const pluginId = manifest.id;
            const definition = manifest.contributes.deploymentTargets[0]!;
            const selected = stored.state.environment.targetLinks[0]!;
            selected.targetLink.source = { kind: 'plugin', contribution: { pluginId, localId: definition.id } };
            selected.targetLink.targetKind = definition.targetKind;
            const account = { service: { pluginId, localId: 'supabase' }, accountId: 'selected-account' };
            selected.content!.credentialPrincipal = { kind: 'account', accountId: 'custody-account',
                purpose: { consumer: { pluginId, localId: 'projects-link' }, purpose: 'deploy-manage' },
                target: { kind: 'account', account } };
            const revision = 'csr_abcdefghijklmnopqrstuv';
            const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, status: 'connected',
                authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revision,
                configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null, scopes: [] });
            const unused = async (): Promise<never> => { throw new Error('Unexpected account mutation'); };
            const purposeOwner = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: 'custody-account',
                store: { read: async () => ({ v: 1, bindings: [] }), update: unused, subscribe: () => ({ dispose() {} }) },
                selectTarget: unused, resolveTarget: createPurposeTargetResolver({ available: true,
                    resolveService: async () => ({ service: account.service, authentication: manifest.contributes.connectedAccountDescriptors[0]!.authentication }),
                    listAccounts: async () => [profile] }),
                resolveCredentialRevision: async () => revision, materializeAccount: async ({ credentialRevisionBasis }) => {
                    credentialRevisionBasis?.captureCredentialRevision(revision);
                    return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-provider-token' } };
                }, projectTargetAccounts: unused, assertTargetAccountMaterializable: unused });
            const httpPaths: string[] = [];
            const providerRequestsAtLeaseClose: string[][] = [];
            const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} },
                http: createStablePluginHttpHost({ purposeHost: createConnectedAccountPluginHttpPurposeHost(purposeOwner, { registerRawForRedaction() {} }),
                    adapter: { async request(request) {
                        const path = new URL(request.url).pathname;
                        httpPaths.push(path);
                        const readQueryPath = '/v1/projects/branch-main/database/query/read-only';
                        const query = path === readQueryPath
                            ? (JSON.parse(new TextDecoder().decode(request.body)) as { query: string }).query
                            : undefined;
                        const response = path === '/v1/projects/branch-main/config/database/pooler'
                            ? [{ db_host: 'localhost', db_port: port, db_user: 'postgres.branch-main',
                                db_name: 'postgres', pool_mode: 'session' }]
                            : path === '/v1/branches/branch-main'
                                ? { ref: 'branch-main', db_host: 'legacy.branch.fixture.example', db_port: 5433 }
                                : query === 'SELECT current_database() AS database'
                                    ? [{ database: 'postgres' }]
                                    : changed === 'backup archive' && query?.trimStart().startsWith('WITH namespaces AS (')
                                        ? [{ kind: 'schema', name: 'public', schema: 'public', owner: 'pg_database_owner', count: null }]
                                        : undefined;
                        if (!response) throw new Error('Unexpected provider request');
                        return { status: 200, body: new TextEncoder().encode(JSON.stringify(response)), headers: {}, finalUrl: request.url };
                    }, openWebSocket: unused } }) });
            cleanup.push(owners.dispose);
            const environment = { serverId: 'home', environmentId: stored.state.environment.environment.id,
                projectSourceId: stored.state.environment.environment.projectSourceId };
            const target: DatabaseManagedDeploymentTargetV1 = { kind: 'managed_deployment', environment,
                targetLinkId: selected.targetLink.id, contribution: { pluginId, contributionId: definition.id },
                platformProjectId: 'provider-project', branchId: 'branch:branch-main', database: 'postgres' };
            const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(31));
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1,
                installationId: stored.host.installationId, publicKey: encodeBase64(keys.publicKey, 'base64url'),
                privateKey: encodeBase64(keys.secretKey, 'base64url') });
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            const grantedRoles: ('readOnlyPassword' | 'write')[] = [];
            let retainedReader = false;
            let retainedReaderHost = 'legacy.branch.fixture.example';
            const grants = vi.spyOn(axios, 'request').mockImplementation(async ({ data }) => {
                const { materialization } = EnvironmentSecretLaunchAdmissionInputV1Schema.parse(data);
                if (materialization.kind !== 'dataRole' || !('targetLinkId' in materialization)) throw new Error('Expected one managed data role');
                const role = materialization.role ?? 'readOnlyPassword';
                grantedRoles.push(role);
                const loginUrl = role === 'write' ? `postgresql://workbench_writer.branch-main:fixture-writer@localhost:${port}/postgres`
                    : retainedReader ? `postgresql://workbench_reader:fixture-reader@${retainedReaderHost}:5433/postgres`
                        : `postgresql://workbench_reader.branch-main:fixture-reader@localhost:${port}/postgres`;
                return { status: 200, data: { ok: true, grants: [await sealMachineSecretGrant({ issuer: machineSecretGrantTestIssuer,
                    subject: { v: 1, kind: 'secret', environmentId: environment.environmentId, machineId: stored.host.machineId,
                        installationId: stored.host.installationId, resourceId: role, resourceRevision: 1 },
                    installationXWingPublicKey: (await machineSecretGrantTestKeys(keys.secretKey)).xWingPublicKey,
                    content: { kind: 'secret', value: loginUrl },
                })] } };
            });
            const host = { ...stored.host, credentials: { encryption: null, token: `header.${encodeBase64(
                new TextEncoder().encode(JSON.stringify({ sub: stored.host.credentialOwnerAccountId })), 'base64url')}.signature` },
                readConnectedAccountPurposes: () => ({ owner: purposeOwner }) };
            const context: ActionExecutorContext = { ...stored.request.context, authority: 'present_user', surface: 'cli' };
            const createService = (approvalContext = context) => createDeploymentDatabasesServiceForHost({ seed: {
                correlationId: 'supabase-direct', surface: 'cli', signal: new AbortController().signal,
                approvalContext, isOccurrenceCurrent: () => true,
                databaseEngines: createDatabaseEnginesService({ targets: [], registry: { targetRegistrations: [],
                    async activateContributionsOnDemand() { return []; } } }),
            }, contributes: { deploymentTargets: [{ pluginId, identity: { pluginId, localId: definition.id }, definition,
                provenance: 'first_party', source: { kind: 'bundled' }, manifestPath: '/fixture/supabase/plugin.json', pluginVersion: manifest.version }],
                activationTargets: [{ pluginId, manifest, provenance: 'first_party', source: { kind: 'bundled' },
                    manifestPath: '/fixture/supabase/plugin.json', daemonEntryPath: null,
                    sourceSpec: { kind: 'path', locator: '/fixture/supabase', trustPolicy: 'local_trusted', installPolicy: 'link' } }] },
                targetRegistrations: [{ pluginId, occurrenceId: 'provider', registration: {
                    family: 'deploymentTargets', localId: definition.id, value: supabaseDatabaseRuntime } }],
                readHost: async () => host, readCurrentOccurrenceId: () => 'provider',
                createServices: owners.createServices, resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
                completeDiagnosticScope: () => { providerRequestsAtLeaseClose.push([...httpPaths]); },
            });
            const service = createService();
            const bind = (role: 'write' | 'readOnlyPassword') => stored.state.environment.content.bindings.push({
                purpose: 'dataRole', targetLinkId: target.targetLinkId, role,
                source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(role), resourceRevision: 1 },
            });
            if (changed === 'backup archive') {
                bind('readOnlyPassword');
                retainedReader = true;
                const noActions = createTargetActionInvocationRegistry({ readMachineLocalDatabaseAgentLevel: async () => undefined, actions: [],
                    createServices: createUnavailablePluginServicesFactory(), resolveHostBinding: createTargetActionHostBindingResolver(),
                    readCurrentPluginOccurrenceId: () => null,
                    resolveAuthorizationFacts: action => ({ generation: { targetGeneration: action.occurrenceId,
                        desiredGeneration: action.occurrenceId, appliedGeneration: action.occurrenceId },
                        resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }) });
                const port = createManagedPostgresBackupPortForHost({ ...host,
                    async acquirePluginRuntimeRegistryLease() {
                        return { registry: { withManagedDataEndpoint: service.withManagedDataEndpoint,
                            targetActionInvocations: { ...noActions,
                                readCurrentGithubPreviewSource: async () => { throw new Error('unexpected_current_github_preview_source'); },
                                writeManagedGithubRepositoryHook: async () => { throw new Error('unexpected_managed_github_repository_hook'); } },
                            contributes: { backupDestinations: [] },
                            async activateContributionsOnDemand() { return []; } }, release() {} };
                    },
                });
                const request = { environment: stored.state.environment, targetLinkId: target.targetLinkId,
                    database: target.database, access: 'read' as const, includeBackupScope: true, context, signal: new AbortController().signal };
                await expect(port.resolveConnection(request)).resolves.toMatchObject({
                    connectionString: expect.stringContaining('@legacy.branch.fixture.example:5433/postgres'),
                    tls: { trust: 'verified' }, postgresScope: { includedSchemas: ['public'] },
                });
                expect(providerRequestsAtLeaseClose).toHaveLength(1);
                expect(providerRequestsAtLeaseClose[0]).toContain('/v1/branches/branch-main');
                expect(providerRequestsAtLeaseClose[0]).toEqual(httpPaths);
                retainedReaderHost = 'adjacent.branch.fixture.example';
                const attempt = port.resolveConnection(request).catch(error =>
                    projectDeploymentException(error, { phase: 'deployment.backup.native' }));
                await expect(attempt).resolves.toMatchObject({
                    ok: false, errorCode: 'target_mismatch', failureCause: { errorCode: 'write_connection_setup_required' },
                });
                return;
            }
            if (!postgres) throw new Error('Expected the native PostgreSQL fixture');
            const relation = { schema: 'public', name: 'items' };
            const structure = { operation: 'relation.structure', target, relation } satisfies DatabaseOperationInputV1;
            const rows = { operation: 'rows.read', target, relation, columns: ['id', 'label'], order: [], page: { rows: 10 } } satisfies DatabaseOperationInputV1;
            async function execute(request: DatabaseOperationInputV1, access: 'read' | 'write' = 'read') {
                const resolved = await service.resolve(request, access);
                try { return await resolved.connection.execute(request); }
                finally { await resolved.connection.close(); }
            }
            const describeFallback = await service.resolve({ operation: 'describe', target }, 'read');
            try {
                expect(describeFallback.descriptor.capabilities).toContainEqual(
                    expect.objectContaining({ operation: 'edits.apply', available: false, code: 'read_role_setup_required' }),
                );
                await expect(describeFallback.connection.execute({ operation: 'describe', target })).resolves.toMatchObject({
                    ok: true, operation: 'describe', descriptor: { capabilities: expect.arrayContaining([
                        expect.objectContaining({ operation: 'edits.apply', available: false, code: 'read_role_setup_required' }),
                    ]) },
                });
            } finally { await describeFallback.connection.close(); }
            await expect(execute({ operation: 'statement.run', target, mode: 'read',
                statement: { sql: 'SELECT current_database() AS database', parameters: [] } })).resolves.toMatchObject({ ok: true });
            expect(grants).not.toHaveBeenCalled();
            for (const request of [structure, rows]) {
                await expect(execute(request)).resolves.toMatchObject({ ok: false, code: 'read_role_setup_required' });
            }
            bind('write');
            await expect(execute({ operation: 'statement.run', target, mode: 'read',
                statement: { sql: 'SELECT current_database() AS database', parameters: [] } })).resolves.toMatchObject({ ok: true });
            expect(grants).not.toHaveBeenCalled();
            stored.state.environment.content.bindings.pop();
            bind('readOnlyPassword');
            retainedReader = true;
            await expect(service.resolve({ operation: 'describe', target }, 'read')).rejects.toMatchObject({ code: 'read_role_setup_required' });
            retainedReader = false;
            if (changed === 'refused native read') {
                await postgres.execute('GRANT UPDATE ON items TO "workbench_reader.branch-main"');
                const beforeRefusal = httpPaths.length;
                await expect(service.resolve({ operation: 'describe', target }, 'read')).rejects.toMatchObject({
                    code: 'read_role_invalid', details: { reason: 'provider_read_available' },
                });
                expect(httpPaths.slice(beforeRefusal)).toEqual(['/v1/projects/branch-main/config/database/pooler']);
                stored.state.environment.content.bindings.pop();
                await expect(execute({ operation: 'statement.run', target, mode: 'read',
                    statement: { sql: 'SELECT current_database() AS database', parameters: [] } })).resolves.toMatchObject({ ok: true });
                expect(httpPaths.at(-1)).toBe('/v1/projects/branch-main/database/query/read-only');
                return;
            }
            const describeDirect = await service.resolve({ operation: 'describe', target }, 'read');
            try {
                expect(describeDirect.descriptor.capabilities).toContainEqual({ operation: 'edits.apply', available: true });
            } finally { await describeDirect.connection.close(); }
            const nativeAt = httpPaths.length;
            await expect(execute(structure)).resolves.toMatchObject({ ok: true, structure: { primaryKey: ['id'],
                columns: [{ name: 'id', nativeType: 'bigint' }, { name: 'label', nativeType: 'text' }] } });
            await expect(execute(rows)).resolves.toMatchObject({ ok: true, result: { rows: [{ cells: [
                { type: 'integer', value: '9007199254740993' }, { type: 'text', value: 'fixture-row' },
            ] }] } });
            expect(httpPaths.slice(nativeAt)).toEqual(Array(2).fill('/v1/projects/branch-main/config/database/pooler'));

            const write = { operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
                statements: [{ sql: "UPDATE items SET label = 'applied' WHERE id = 9007199254740993", parameters: [] }] } satisfies DatabaseOperationInputV1;
            await expect(execute(write, 'write')).rejects.toMatchObject({ code: 'write_connection_setup_required' });
            bind('write');
            const resolvedWrite = await service.resolve(write, 'write');
            try {
                expect(resolvedWrite.descriptor.capabilities).toContainEqual({ operation: 'edits.apply', available: true });
                await expect(resolvedWrite.connection.execute(write)).resolves.toMatchObject({ ok: true, results: [{ affectedRows: '1' }] });
            } finally { await resolvedWrite.connection.close(); }
            await expect(execute(rows)).resolves.toMatchObject({ ok: true, result: { rows: [{ cells: [
                { type: 'integer', value: '9007199254740993' }, { type: 'text', value: 'applied' },
            ] }] } });
            expect(grantedRoles).toEqual(['readOnlyPassword', 'readOnlyPassword', 'readOnlyPassword', 'readOnlyPassword', 'write', 'readOnlyPassword']);
            stored.state.environment.content.bindings = stored.state.environment.content.bindings.filter(binding =>
                !('role' in binding && binding.role === 'readOnlyPassword'));
            grants.mockClear();
            await expect(execute(rows)).resolves.toMatchObject({ ok: false, code: 'read_role_setup_required' });
            expect(grants).not.toHaveBeenCalled();

            stored.state.environment.environment.capabilities.manageBindings = true;
            const startingRevision = stored.state.environment.environment.revision;
            const preview = await service.createReadAccess!({ target, mode: 'preview' });
            if (preview.status !== 'review') throw new Error('Expected native PostgreSQL role review');
            const apply = { target, mode: 'apply', role: preview.role, statements: preview.statements } as const;
            const action = parseQualifiedPluginActionId(DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1)!;
            const readRoles = () => postgres.execute("SELECT rolname FROM pg_roles WHERE rolname LIKE 'happier_ro_%' ORDER BY rolname");
            expect((await readRoles()).stdout).not.toContain(preview.role);
            vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1, updatedAt: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null } });
            const readGrant = grants.getMockImplementation()!;
            const savedIds: string[] = [];
            grants.mockImplementation(async (...args) => {
                const [request] = args;
                if (request.url !== 'https://home.test/v1/account/saved-secrets/resources') return readGrant(...args);
                expect((await readRoles()).stdout).toContain(preview.role);
                const { resourceId } = SharedSavedSecretCreateInputV1Schema.parse(request.data);
                savedIds.push(resourceId);
                return { status: 200, data: { resourceId, revision: 1 } };
            });
            const attempts: ReturnType<typeof DeploymentBindingsPatchInputV1Schema.parse>[] = [];
            const reviewed = createService({ ...context, hostReviewedChild: createHostReviewedChildPortV1({
                actionId: ACTION_INVOKE_ACTION_ID_V1, input: { action, input: apply }, context, reviewAdmitted: true,
            }), executeHostReviewedChildAction: async (_id, input) => {
                const patch = DeploymentBindingsPatchInputV1Schema.parse(input);
                attempts.push(patch);
                const revision = stored.state.environment.environment.revision;
                if (patch.expectedRevision !== revision) return { ok: false, errorCode: 'deployment_conflict',
                    error: 'deployment_conflict', failureCause: { phase: 'deployment.bindings.prepare',
                        errorClass: 'Error', errorCode: 'deployment_conflict', httpStatus: null } };
                return { ok: true, result: { ok: true, environmentId: environment.environmentId, revision: revision + 1 } };
            } });
            const lock = spawn(postgres.psqlPath, ['-XqAt', '-v', 'ON_ERROR_STOP=1', '--dbname', postgres.connectionString('postgres')]);
            const exited = once(lock, 'exit');
            lock.stdin.on('error', () => {});
            let lockOutput = '';
            lock.stdout.setEncoding('utf8').on('data', (chunk: string) => { lockOutput += chunk; });
            lock.stdin.write('BEGIN;\nSELECT oid FROM pg_class WHERE oid = \'public.items\'::regclass FOR NO KEY UPDATE;\n\\echo locked\n');
            let settlement: Promise<unknown> | undefined;
            try {
                await vi.waitFor(() => expect(lockOutput).toContain('locked'));
                settlement = reviewed.createReadAccess!(apply).catch(error => error);
                await vi.waitFor(async () => {
                    const waiting = await postgres.execute("SELECT count(*) FROM pg_stat_activity WHERE usename = 'workbench_writer.branch-main' AND wait_event = 'transactionid'");
                    expect(waiting.stdout).toMatch(/^\s*1\s*$/mu);
                });
                expect((await readRoles()).stdout).not.toContain(preview.role);
                const current = structuredClone(stored.state.environment);
                current.environment.revision = startingRevision + 1;
                if (changed === 'binding') current.content.bindings.push({ purpose: 'dataRole', targetLinkId: target.targetLinkId,
                    role: 'readOnlyPassword', source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('concurrent-login'), resourceRevision: 1 } });
                stored.state.environment = current;
            } finally {
                lock.stdin.end('ROLLBACK;\n');
                await exited;
            }
            const result = await settlement;
            expect(savedIds).toHaveLength(1);
            expect(attempts[0]?.set[0]).toMatchObject({ purpose: 'dataRole', role: 'readOnlyPassword',
                source: { ref: formatSharedSavedSecretRefV1(savedIds[0]!), resourceRevision: 1 } });
            expect((await readRoles()).stdout.match(/happier_ro_\w+/gu)).toEqual([preview.role]);
            if (changed === 'binding') {
                expect(result).toMatchObject({ code: 'database_read_role_binding_failed', data: {
                    failureCause: { phase: 'deployment.bindings.prepare', errorCode: 'deployment_conflict' },
                    details: { role: preview.role, savedSecretRef: formatSharedSavedSecretRefV1(savedIds[0]!), resourceRevision: 1 },
                } });
                expect(attempts.map(attempt => attempt.expectedRevision)).toEqual([startingRevision]);
            } else {
                expect(result).toMatchObject({ ok: true, status: 'configured' });
                expect(attempts.map(attempt => attempt.expectedRevision)).toEqual([startingRevision, startingRevision + 1]);
                expect(attempts[1]?.set).toEqual(attempts[0]?.set);
            }
        } finally {
            try { for (const close of cleanup.reverse()) await close(); }
            finally { await rm(root, { recursive: true, force: true }); }
        }
    });

    it('admits delete-actor erasure by an Agent with the signed collector fact and refuses without it', async () => {
        const action = parseQualifiedPluginActionId(TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1)!;
        const makeService = (clearApproval: { purpose: 'standard' } | undefined) => {
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1,
                token: 'signed-delete-actor',
                binding: {
                    serverIdentityId: 'home',
                    accountId: 'owner',
                    custodianAccountId: 'owner',
                    machineId: 'collector',
                    installationId: 'collector-installation',
                    actionId: ACTION_INVOKE_ACTION_ID_V1,
                    requestId: 'req-delete-actor',
                    requestEnvelopeDigest: 'A'.repeat(43),
                    target: { kind: 'machine', machineId: 'collector' },
                    authentication: { kind: 'account', tokenEpoch: 1 },
                    deploymentReadAdmission: {
                        actionId: ACTION_INVOKE_ACTION_ID_V1,
                        action,
                        telemetryCollector: { serverId: 'home', environmentIds: ['env-1'] },
                    },
                    deploymentTelemetryRead: [{
                        environmentId: 'env-1',
                        revision: 1,
                        capabilities: { events: true, metrics: false, exceptions: false, appLlmCost: false },
                        ...(clearApproval ? { clearApproval } : {}),
                    }],
                },
            });
            const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
            return createDeploymentDatabasesServiceForHost({
                seed: {
                    correlationId: 'delete-actor-test',
                    surface: 'cli',
                    signal: new AbortController().signal,
                    approvalContext: {
                        surface: 'agent',
                        authority: 'account_automation',
                        externalActionExecutionAuthorization: authorization,
                    },
                    isOccurrenceCurrent: () => true,
                    owners,
                } as never,
                credentials: { token: 'owner-token', encryption: null },
                serverId: 'home',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'collector',
            } as never);
        };

        await expect(makeService({ purpose: 'standard' })
            .admitTelemetryClear!({ serverId: 'home', environmentId: 'env-1' })).resolves.toBeUndefined();
        await expect(makeService(undefined)
            .admitTelemetryClear!({ serverId: 'home', environmentId: 'env-1' })).rejects.toMatchObject({ code: 'source_access_denied' });
    });
});
