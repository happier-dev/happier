import { installationKeysAnswerFixture, installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createOtherComputerSignInToken, registerOtherComputerSignInRoute } from '@/testkit/http/otherComputerSignIn';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDeploymentTargetRoleAdmissionHost } from './createDeploymentTargetRoleAdmissionHost';
import { createDeploymentDatabasesServiceForHost } from './createDeploymentDatabasesServiceForHost';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import {
    EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1,
    ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionExecutionAuthorizationV1Schema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
    projectExternalActionDeploymentReadEnvelopeAdmissionV1,
    type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import {
    DatabaseTargetsListInputV1Schema,
    type DatabaseDescriptorV1,
    type DatabaseManagedDeploymentTargetV1,
    type DatabaseTargetsListInputV1,
} from '@happier-dev/plugin-sdk/database';
import type { DeploymentTargetDatabaseRuntimeV1 } from '@happier-dev/plugin-sdk';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/deployment-supabase/src/manifest';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

const homeId = 'srv_catalogue_home';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

function makeAccountJwt(accountId: string): string {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'none' })}.${encode({
        sub: accountId,
        tokenEpoch: 7,
        provenance: { v: 1, kind: 'account', authority: 'present_user' },
    })}.signature`;
}

function readSubFromAuthHeader(header: string | undefined): string {
    if (!header?.startsWith('Bearer ')) throw new Error(`Expected Bearer token, received ${String(header)}`);
    const token = header.slice('Bearer '.length);
    const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as { sub?: unknown };
    if (typeof payload.sub !== 'string') throw new Error('Expected JWT sub claim');
    return payload.sub;
}

type DispatchedActionRecord = Readonly<{
    machineId: string;
    authorizationHeader: string | undefined;
    executionAuthorization: ExternalActionExecutionAuthorizationV1 | undefined;
    scope: DatabaseTargetsListInputV1['scope'];
}>;

async function createMultiLinkCatalogueHarness(options: Readonly<{
    origin: string;
    requesterAccountId: string;
    localCustodianAccountId: string;
    remoteCustodianAccountId: string;
    remoteOffline?: boolean;
    injectExtraRemoteTargets?: boolean;
    onBeforeRemoteActionReply?: () => void;
    onBeforeLocalEnvironmentGet?: () => void;
}>) {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const manifest = normalizePluginManifestV2(PLUGIN_MANIFEST);
    const pluginId = manifest.id;
    const definition = manifest.contributes.deploymentTargets[0]!;
    const account = { service: { pluginId, localId: 'supabase' }, accountId: 'selected-account' };
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({
        ref: account,
        status: 'connected',
        authenticationModeId: 'token',
        revisionSemantics: 'revisioned',
        credentialRevision: revision,
        configurationReady: true,
        configurationRevision: null,
        kind: 'token',
        expiresAt: null,
        displayName: 'Selected Supabase Account',
        scopes: [],
    });
    const unexpected = async (): Promise<never> => { throw new Error('No credential selection or mutation'); };
    const purposeOwner = createConnectedAccountPurposeBindingOwner({
        credentialOwnerAccountId: options.requesterAccountId,
        store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: createPurposeTargetResolver({
            available: true,
            resolveService: async () => ({
                service: account.service,
                authentication: manifest.contributes.connectedAccountDescriptors[0]!.authentication,
            }),
            listAccounts: async () => [profile],
        }),
        resolveCredentialRevision: async () => revision,
        materializeAccount: async ({ credentialRevisionBasis }) => {
            credentialRevisionBasis?.captureCredentialRevision(revision);
            return { kind: 'httpHeaders', headers: { authorization: 'Bearer selected-provider-credential' } };
        },
        projectTargetAccounts: unexpected,
        assertTargetAccountMaterializable: unexpected,
    });
    const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });

    const makeEnvironmentWithLinks = (envId: string, projectSourceId: string, controllerMachineId: string, linkIds: readonly string[]) => {
        const base = createDeploymentEnvironmentDetailV1();
        const header = {
            ...base.environment,
            id: envId,
            serverId: homeId,
            projectSourceId,
            owner: { kind: 'account' as const, accountId: options.requesterAccountId },
            controllerMachineId,
            contentArtifactId: `artifact-${envId}`,
            dataEditorMode: 'managers' as const,
            capabilities: { ...base.environment.capabilities, read: true, editData: true },
        };
        const links = linkIds.map(linkId => ({
            targetLink: createDeploymentTargetLinkHeaderV1({
                id: linkId,
                environmentId: envId,
                createdByAccountId: options.requesterAccountId,
                role: 'data',
                source: { kind: 'plugin', contribution: { pluginId, localId: definition.id } },
                targetKind: definition.targetKind,
                contentArtifactId: `artifact-${linkId}`,
                machines: [],
                members: [],
            }),
            content: {
                credentialPrincipal: {
                    kind: 'account' as const,
                    accountId: options.requesterAccountId,
                    purpose: { consumer: { pluginId, localId: 'projects-link' }, purpose: 'deploy-manage' },
                    target: { kind: 'account' as const, account },
                },
                providerIdentity: {
                    providerAccountId: 'provider-owner',
                    providerResourceId: `provider-${linkId}`,
                    providerEnvironment: `branch:${linkId}`,
                },
                providerEnvironment: { kind: 'native' as const, selection: { branchId: linkId } },
            },
        }));
        return { header, content: { ...base.content, name: `Env ${envId}` }, links };
    };

    const localEnv = makeEnvironmentWithLinks(
        'env-local',
        'project-local',
        'local-controller',
        ['local-link-1', 'local-link-2', 'local-link-3'],
    );
    const remoteEnv = makeEnvironmentWithLinks(
        'env-remote',
        'project-remote',
        'remote-controller',
        ['remote-link-1', 'remote-link-2', 'remote-link-3'],
    );
    const environmentsById = new Map([
        [localEnv.header.id, localEnv],
        [remoteEnv.header.id, remoteEnv],
    ]);

    const localKeyPair = installationKeyPairFixture(new Uint8Array(32).fill(11));
    const remoteKeyPair = installationKeyPairFixture(new Uint8Array(32).fill(22));
    const machinesById = new Map([
        ['local-controller', {
            id: 'local-controller',
            kind: 'persistent',
            active: true,
            revokedAt: null,
            replacedByMachineId: null,
            installationId: 'installation-local',
            ...installationKeysAnswerFixture(localKeyPair, 'installation-local'),
            installationPublicKey: encodeBase64(localKeyPair.ed25519PublicKey, 'base64'),
            storageMode: 'plain',
            accessClass: 'full',
            access: {
                custodian: { accountId: options.localCustodianAccountId, displayName: 'Local Custodian' },
                role: options.localCustodianAccountId === options.requesterAccountId ? 'manage' : 'use',
                resourceMode: 'plain',
                accessState: 'ready',
            },
        }],
        ['remote-controller', {
            id: 'remote-controller',
            kind: 'persistent',
            active: true,
            revokedAt: null,
            replacedByMachineId: null,
            installationId: 'installation-remote',
            ...installationKeysAnswerFixture(remoteKeyPair, 'installation-remote'),
            installationPublicKey: encodeBase64(remoteKeyPair.ed25519PublicKey, 'base64'),
            storageMode: 'plain',
            accessClass: 'full',
            access: {
                custodian: { accountId: options.remoteCustodianAccountId, displayName: 'Remote Custodian' },
                role: options.remoteCustodianAccountId === options.requesterAccountId ? 'manage' : 'use',
                resourceMode: 'plain',
                accessState: 'ready',
            },
        }],
    ]);

    const providerListCalls: string[] = [];
    const runtime: DeploymentTargetDatabaseRuntimeV1 = {
        async listTargets(req) {
            providerListCalls.push(req.target.targetLinkId);
            const database = `db-${req.target.targetLinkId}`;
            const target: DatabaseManagedDeploymentTargetV1 = { ...req.target, database };
            const descriptor: DatabaseDescriptorV1 = {
                target,
                engine: 'postgresql',
                label: database,
                origin: { label: 'Supabase' },
                capabilities: [],
                placement: req.placement,
            };
            return { targets: [descriptor], completeness: { complete: true } };
        },
        async open(): Promise<never> { throw new Error('open is not used during catalogue discovery'); },
    };

    const contributes = {
        deploymentTargets: [{
            pluginId,
            identity: { pluginId, localId: definition.id },
            definition,
            provenance: 'first_party' as const,
            source: { kind: 'bundled' as const },
            manifestPath: '/fixture/supabase/plugin.json',
            pluginVersion: manifest.version,
        }],
        activationTargets: [{
            pluginId,
            manifest,
            provenance: 'first_party' as const,
            source: { kind: 'bundled' as const },
            manifestPath: '/fixture/supabase/plugin.json',
            daemonEntryPath: null,
            sourceSpec: { kind: 'path' as const, locator: '/fixture/supabase', trustPolicy: 'local_trusted' as const, installPolicy: 'link' as const },
        }],
    };
    const targetRegistrations = [{
        pluginId,
        occurrenceId: 'provider',
        registration: { family: 'deploymentTargets' as const, localId: definition.id, value: runtime },
    }];

    const requesterToken = makeAccountJwt(options.requesterAccountId);
    const home = fastify();
    registerAccountHomeHttp(home, { accountId: options.requesterAccountId, serverId: homeId });
    const artifacts = registerAccountArtifactRoutes(home, options.requesterAccountId, { encryptionMode: 'plain' });

    const allLinkArtifactIds = new Set<string>();
    for (const env of environmentsById.values()) {
        artifacts.seed(
            env.header.contentArtifactId,
            encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: env.content.name }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(env.content) }),
        );
        for (const link of env.links) {
            allLinkArtifactIds.add(link.targetLink.contentArtifactId);
            artifacts.seed(
                link.targetLink.contentArtifactId,
                encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: link.targetLink.id }),
                encodePlainArtifactStoredContent({ body: JSON.stringify(link.content) }),
            );
        }
    }

    let inventoryCalls = 0;
    const environmentGetCalls: string[] = [];
    const singleLinkArtifactGets: string[] = [];
    const batchArtifactReads: string[][] = [];
    const actionDispatchCalls: DispatchedActionRecord[] = [];
    const actionAuthorizationCalls: string[] = [];

    home.addHook('preHandler', async request => {
        if (request.method === 'GET') {
            const match = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
            if (match) {
                const id = decodeURIComponent(match[1]!);
                if (allLinkArtifactIds.has(id)) singleLinkArtifactGets.push(id);
            }
        } else if (request.method === 'POST' && request.url.split('?')[0] === '/v1/artifacts/read') {
            const body = request.body as { artifactIds?: string[] } | undefined;
            batchArtifactReads.push(body?.artifactIds ?? []);
        }
    });

    home.get('/v1/kv', async () => ({ items: [] }));
    home.get('/v1/kv/:key', async (_request, reply) => reply.code(404).send({ error: 'not_found' }));
    home.post('/v1/kv', async () => ({ success: true, results: [] }));
    home.post('/v1/account/project-rows/list', async () => ({ status: 'listed', coverage: 'complete', rows: [] }));
    home.get('/v1/machines', async () => [...machinesById.values()]);
    home.get<{ Params: { machineId: string } }>('/v1/machines/:machineId', async (request, reply) => {
        const machine = machinesById.get(request.params.machineId);
        if (!machine) return reply.code(404).send({ error: 'not_found' });
        return { machine };
    });

    home.get('/v1/deployments/environments', async () => {
        inventoryCalls++;
        return {
            ok: true,
            coverage: 'complete',
            nextCursor: null,
            items: [localEnv.header, remoteEnv.header],
            projectSources: [
                { id: localEnv.header.projectSourceId, name: 'Local Project' },
                { id: remoteEnv.header.projectSourceId, name: 'Remote Project' },
            ],
            dataTargetLinks: [
                ...localEnv.links.map(link => link.targetLink),
                ...remoteEnv.links.map(link => link.targetLink),
            ],
        };
    });

    home.get<{ Params: { environmentId: string } }>('/v1/deployments/environments/:environmentId', async (request, reply) => {
        const env = environmentsById.get(request.params.environmentId);
        if (!env) return reply.code(404).send({ error: 'not_found' });
        if (env.header.id === localEnv.header.id) options.onBeforeLocalEnvironmentGet?.();
        environmentGetCalls.push(env.header.id);
        return {
            ok: true,
            environment: env.header,
            targetLinks: env.links.map(link => link.targetLink),
        };
    });

    const createControllerHost = async (machineId: string, installationId: string) => {
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => machineId,
            accountExecution: {
                credentials: { token: requesterToken, encryption: null },
                serverUrl: options.origin,
                serverIdentityId: homeId,
                isCurrent: async () => true,
            },
        });
        if (!host) throw new Error(`Expected host for ${machineId}`);
        return {
            ...host,
            installationId,
            readConnectedAccountPurposes: () => ({ owner: purposeOwner }),
        };
    };

    const localHost = await createControllerHost('local-controller', 'installation-local');
    const remoteHost = await createControllerHost('remote-controller', 'installation-remote');
    const hostsByMachineId = new Map([
        ['local-controller', localHost],
        ['remote-controller', remoteHost],
    ]);

    const invokeControllerEnvironmentDiscovery = async (machineId: string, input: DatabaseTargetsListInputV1) => {
        const targetHost = hostsByMachineId.get(machineId);
        if (!targetHost) throw new Error(`Unknown controller machine ${machineId}`);
        const receiver = createDeploymentDatabasesServiceForHost({
            seed: {
                correlationId: `receiver-${machineId}`,
                surface: 'cli',
                signal: new AbortController().signal,
                admittedRequesterAccountId: options.requesterAccountId,
                approvalContext: {
                    ...stored.request.context,
                    surface: 'cli',
                    authority: 'present_user',
                    actionCaller: { kind: 'host' },
                },
                isOccurrenceCurrent: () => true,
            },
            contributes,
            targetRegistrations,
            readHost: async () => targetHost,
            readCurrentOccurrenceId: () => 'provider',
            createServices: owners.createServices,
            resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
        });
        const listed = await receiver.listTargets(input);
        if (options.injectExtraRemoteTargets && machineId === 'remote-controller'
            && input.scope.kind === 'environment' && input.scope.selection === undefined) {
            const extraNative: DatabaseDescriptorV1 = {
                target: {
                    kind: 'deployment_service',
                    environment: input.scope.environment,
                    deploymentId: 'dep-native',
                    targetLinkId: 'runtime-link',
                    serviceId: 'postgres',
                    database: 'native-extra',
                },
                engine: 'postgresql',
                label: 'native-extra',
                origin: { label: 'Env env-remote' },
                capabilities: [],
                placement: {
                    serverId: homeId,
                    accountId: options.requesterAccountId,
                    machineId: 'remote-controller',
                    installationId: 'installation-remote',
                },
            };
            const extraUnlistedLink: DatabaseDescriptorV1 = {
                target: {
                    kind: 'managed_deployment',
                    environment: input.scope.environment,
                    targetLinkId: 'unlisted-link-not-in-inventory',
                    contribution: { pluginId, contributionId: definition.id },
                    platformProjectId: 'provider-unlisted',
                    branchId: 'branch:unlisted',
                    database: 'db-unlisted',
                },
                engine: 'postgresql',
                label: 'db-unlisted',
                origin: { label: 'Supabase' },
                capabilities: [],
                placement: {
                    serverId: homeId,
                    accountId: options.requesterAccountId,
                    machineId: 'remote-controller',
                    installationId: 'installation-remote',
                },
            };
            return { ...listed, targets: [extraNative, ...listed.targets, extraUnlistedLink] };
        }
        return listed;
    };

    home.post(bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1), async (request, reply) => {
        const prepared = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
        const machine = machinesById.get(prepared.machineId);
        if (!machine) return reply.code(404).send({ error: 'machine_not_found' });
        const requesterId = readSubFromAuthHeader(request.headers.authorization);
        actionAuthorizationCalls.push(prepared.machineId);
        const deploymentReadAdmission = projectExternalActionDeploymentReadEnvelopeAdmissionV1({
            actionId: ACTION_INVOKE_ACTION_ID_V1, envelope: prepared.envelope,
        });
        return ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: `exact-home-root-${prepared.envelope.requestId}`,
            installationRecipient: installationRecipientAnswerFixture(
                machine.id === 'local-controller' ? localKeyPair : remoteKeyPair, machine.installationId),
            binding: {
                serverIdentityId: homeId,
                accountId: requesterId,
                custodianAccountId: machine.access.custodian.accountId,
                authentication: { kind: 'account', tokenEpoch: 7 },
                accountEncryptionMode: 'plain',
                ...(machine.access.custodian.accountId !== requesterId ? { admittedMachineRole: 'use' as const } : {}),
                machineId: machine.id,
                installationId: machine.installationId,
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                contributedActionId: DATABASE_TARGETS_LIST_ACTION_ID_V1,
                requestId: prepared.envelope.requestId,
                target: prepared.envelope.target!,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(prepared.envelope),
                ...(deploymentReadAdmission ? { deploymentReadAdmission } : {}),
            },
        });
    });

    home.post(`${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${ACTION_INVOKE_ACTION_ID_V1}`, async request => {
        const dispatched = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
        const { envelope, executionAuthorization, machineId } = dispatched;
        const opened = envelope.v === 2 ? (() => {
            const machine = machinesById.get(machineId);
            if (!machine || !executionAuthorization) throw new Error('Expected the addressed installation and authorization');
            const keyPair = machineId === 'local-controller' ? localKeyPair : remoteKeyPair;
            const material = openExternalActionInvocationTransportKeyV1({
                authorization: executionAuthorization,
                machineId,
                installationId: machine.installationId,
                serverIdentityId: homeId,
                installationXWing: installationXWingFixture(keyPair.secretKey),
            });
            if (!material) throw new Error('Expected the installation to open the invocation key');
            const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
            const request = openExternalActionRequestV2({
                envelope, binding, material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            });
            if (!request) throw new Error('Expected a sealed request for this installation');
            return { input: request.input, material, binding };
        })() : undefined;
        const invoked = ActionInvokeInputSchema.parse(envelope.v === 1 ? envelope.input : opened?.input);
        const listInput = DatabaseTargetsListInputV1Schema.parse(invoked.input);
        actionDispatchCalls.push({
            machineId: dispatched.machineId,
            authorizationHeader: request.headers.authorization,
            executionAuthorization: dispatched.executionAuthorization,
            scope: listInput.scope,
        });
        if (dispatched.machineId === 'remote-controller') {
            options.onBeforeRemoteActionReply?.();
            if (options.remoteOffline) {
                return {
                    v: 1,
                    actionId: ACTION_INVOKE_ACTION_ID_V1,
                    requestId: dispatched.envelope.requestId,
                    execution: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' },
                };
            }
        }
        const result = await invokeControllerEnvironmentDiscovery(dispatched.machineId, listInput);
        if (envelope.v === 2 && opened) {
            return prepareExternalActionResponseV2({
                request: envelope, binding: opened.binding, material: opened.material, executedMachineId: machineId,
                execution: { ok: true, result }, randomBytes: nacl.randomBytes,
            }).response;
        }
        return {
            v: 1,
            actionId: ACTION_INVOKE_ACTION_ID_V1,
            requestId: dispatched.envelope.requestId,
            execution: { ok: true, result },
        };
    });

    registerOtherComputerSignInRoute(home);
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: options.origin });

    const createCatalogService = (seedOverrides: Readonly<{
        signal?: AbortSignal;
        admittedRequesterAccountId?: string;
        externalActionExecutionAuthorization?: ExternalActionExecutionAuthorizationV1;
    }> = {}) => {
        const signal = seedOverrides.signal ?? new AbortController().signal;
        const seed: PluginInvocationServicesSeed = {
            plugin: { id: 'happier.database.workbench', version: '0.0.0' },
            contribution: { id: 'targets-list', qualifiedId: DATABASE_TARGETS_LIST_ACTION_ID_V1 },
            occurrenceId: 'workbench-local',
            correlationId: 'catalog-group-test',
            surface: 'cli',
            signal,
            admittedRequesterAccountId: seedOverrides.admittedRequesterAccountId ?? options.requesterAccountId,
            approvalContext: {
                ...stored.request.context,
                surface: 'cli',
                authority: 'present_user',
                actionCaller: { kind: 'host' },
                ...(seedOverrides.externalActionExecutionAuthorization
                    ? { externalActionExecutionAuthorization: seedOverrides.externalActionExecutionAuthorization }
                    : {}),
            },
            isOccurrenceCurrent: () => true,
        };
        return createDeploymentDatabasesServiceForHost({
            seed,
            contributes,
            targetRegistrations,
            readHost: async () => localHost,
            readCurrentOccurrenceId: () => 'provider',
            createServices: owners.createServices,
            resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
        });
    };

    const dispose = async () => {
        restoreHttp();
        await home.close();
        await owners.dispose();
    };

    return {
        requesterToken,
        localKeyPair,
        remoteKeyPair,
        createCatalogService,
        readCounters: () => ({
            inventoryCalls,
            environmentGetCalls: [...environmentGetCalls],
            singleLinkArtifactGets: [...singleLinkArtifactGets],
            batchArtifactReads: batchArtifactReads.map(ids => [...ids]),
            actionAuthorizationCalls: [...actionAuthorizationCalls],
            actionDispatchCalls: [...actionDispatchCalls],
            providerListCalls: [...providerListCalls],
        }),
        dispose,
    };
}

describe('Workbench database catalogue environment grouping and local dispatch cost contract', () => {
    it('groups multi-link Environments and short-circuits direct local controller discovery (6 -> 1 remote RPC, 6 -> 2 readEnvironment)', async () => {
        const harness = await createMultiLinkCatalogueHarness({
            origin: 'https://db-cat-local-group.test',
            requesterAccountId: 'custody-account',
            localCustodianAccountId: 'custody-account',
            remoteCustodianAccountId: 'custody-account',
            injectExtraRemoteTargets: true,
        });
        try {
            const service = harness.createCatalogService();
            const result = await service.listTargets({ scope: { kind: 'catalog' } });
            const counters = harness.readCounters();

            // Exact target set: all 6 managed links (3 local + 3 remote), exact projectName, zero duplicates,
            // and unselected remote environment extra native/unlisted targets are filtered out.
            expect(result.completeness).toEqual({ complete: true });
            expect(result.targets).toHaveLength(6);
            expect(result.targets.map(descriptor => ({
                kind: descriptor.target.kind,
                targetLinkId: descriptor.target.kind === 'managed_deployment' ? descriptor.target.targetLinkId : undefined,
                database: descriptor.label,
                projectName: descriptor.origin.projectName,
            }))).toEqual([
                { kind: 'managed_deployment', targetLinkId: 'local-link-1', database: 'db-local-link-1', projectName: 'Local Project' },
                { kind: 'managed_deployment', targetLinkId: 'local-link-2', database: 'db-local-link-2', projectName: 'Local Project' },
                { kind: 'managed_deployment', targetLinkId: 'local-link-3', database: 'db-local-link-3', projectName: 'Local Project' },
                { kind: 'managed_deployment', targetLinkId: 'remote-link-1', database: 'db-remote-link-1', projectName: 'Remote Project' },
                { kind: 'managed_deployment', targetLinkId: 'remote-link-2', database: 'db-remote-link-2', projectName: 'Remote Project' },
                { kind: 'managed_deployment', targetLinkId: 'remote-link-3', database: 'db-remote-link-3', projectName: 'Remote Project' },
            ]);

            // Cost contract: L=6 links across E=2 Environments (1 local, 1 remote)
            // -> 1 Home-mediated Action dispatch (remote only; local short-circuited directly),
            // -> 2 readEnvironment HTTP GETs (1 per Environment),
            // -> 0 single-link artifact GETs + 2 batched POST /v1/artifacts/read calls.
            expect(counters.inventoryCalls).toBe(1);
            expect(counters.actionDispatchCalls).toHaveLength(1);
            expect(counters.actionDispatchCalls[0]?.machineId).toBe('remote-controller');
            expect(counters.actionDispatchCalls[0]?.scope).toEqual({
                kind: 'environment',
                environment: { serverId: homeId, projectSourceId: 'project-remote', environmentId: 'env-remote' },
            });
            expect(counters.environmentGetCalls).toHaveLength(2);
            expect(new Set(counters.environmentGetCalls)).toEqual(new Set(['env-local', 'env-remote']));
            expect(counters.singleLinkArtifactGets).toHaveLength(0);
            expect(counters.batchArtifactReads).toHaveLength(2);
            expect(counters.providerListCalls).toHaveLength(6);
        } finally {
            await harness.dispose();
        }
    });

    it('keeps Home-mediated per-Environment dispatch for signed external Actions when requester != installed custodian Account (6 -> 2 RPCs, 6 -> 2 readEnvironment)', async () => {
        const harness = await createMultiLinkCatalogueHarness({
            origin: 'https://db-cat-signed-foreign.test',
            requesterAccountId: 'requester-bob',
            localCustodianAccountId: 'custodian-alice',
            remoteCustodianAccountId: 'custodian-carol',
        });
        try {
            const signedCatalogRoot = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1,
                token: 'signed-catalog-root-bob',
                binding: {
                    serverIdentityId: homeId,
                    accountId: 'requester-bob',
                    custodianAccountId: 'custodian-alice',
                    authentication: { kind: 'account', tokenEpoch: 7 },
                    accountEncryptionMode: 'plain',
                    admittedMachineRole: 'use',
                    machineId: 'local-controller',
                    installationId: 'installation-local',
                    actionId: ACTION_INVOKE_ACTION_ID_V1,
                    contributedActionId: DATABASE_TARGETS_LIST_ACTION_ID_V1,
                    requestId: 'catalog-root-bob',
                    requestEnvelopeDigest: 'a'.repeat(43),
                    target: { kind: 'machine', machineId: 'local-controller' },
                },
            });
            const service = harness.createCatalogService({
                admittedRequesterAccountId: 'requester-bob',
                externalActionExecutionAuthorization: signedCatalogRoot,
            });
            const result = await service.listTargets({ scope: { kind: 'catalog' } });
            const counters = harness.readCounters();

            expect(result.completeness).toEqual({ complete: true });
            expect(result.targets).toHaveLength(6);

            // Signed external Actions MUST NOT skip Home minting (Home mints per-Environment
            // deploymentReadAdmission required for openMany and enforces machine/link grants),
            // while still collapsing L=6 per-link RPCs to E=2 per-Environment RPCs.
            expect(counters.actionDispatchCalls).toHaveLength(2);
            expect(new Set(counters.actionDispatchCalls.map(call => call.machineId))).toEqual(new Set([
                'local-controller',
                'remote-controller',
            ]));
            expect(counters.environmentGetCalls).toHaveLength(2);
            expect(counters.singleLinkArtifactGets).toHaveLength(0);
            expect(counters.batchArtifactReads).toHaveLength(2);

            // Every child dispatch carries requester-bob's work, with the sign-in the Home made for that controller.
            for (const call of counters.actionDispatchCalls) {
                expect(call.authorizationHeader).toBe(`Bearer ${harness.requesterToken}`);
                expect(call.executionAuthorization?.binding.accountId).toBe('requester-bob');
                const keyPair = call.machineId === 'local-controller' ? harness.localKeyPair : harness.remoteKeyPair;
                const installationId = call.machineId === 'local-controller' ? 'installation-local' : 'installation-remote';
                const opened = openExternalActionRequesterAccountContextV1({
                    authorization: call.executionAuthorization,
                    machineId: call.machineId,
                    installationId,
                    serverIdentityId: homeId,
                    purpose: { kind: 'external_action' },
                    installationXWing: installationXWingFixture(keyPair.secretKey),
                    includeInvocation: true,
                });
                expect(opened?.credentials.token).toBe(createOtherComputerSignInToken('requester-bob', call.machineId));
            }
        } finally {
            await harness.dispose();
        }
    });

    it('preserves cross-person refusal, partial-failure resilience, and AbortSignal cancellation', async () => {
        // 1. Cross-person refusal: admittedRequesterAccountId != host.credentialOwnerAccountId
        const crossPerson = await createMultiLinkCatalogueHarness({
            origin: 'https://db-cat-cross-person.test',
            requesterAccountId: 'custody-account',
            localCustodianAccountId: 'custody-account',
            remoteCustodianAccountId: 'custody-account',
        });
        try {
            const refused = await crossPerson
                .createCatalogService({ admittedRequesterAccountId: 'other-person' })
                .listTargets({ scope: { kind: 'catalog' } });
            const counters = crossPerson.readCounters();
            expect(refused).toEqual({ targets: [], completeness: { complete: false, reason: 'transport_unproven' } });
            expect(counters.inventoryCalls).toBe(0);
            expect(counters.actionDispatchCalls).toHaveLength(0);
            expect(counters.environmentGetCalls).toHaveLength(0);
        } finally {
            await crossPerson.dispose();
        }

        // 2. Partial-failure resilience: failing remote Environment keeps local Environment targets
        const partial = await createMultiLinkCatalogueHarness({
            origin: 'https://db-cat-partial-failure.test',
            requesterAccountId: 'custody-account',
            localCustodianAccountId: 'custody-account',
            remoteCustodianAccountId: 'custody-account',
            remoteOffline: true,
        });
        try {
            const listed = await partial.createCatalogService().listTargets({ scope: { kind: 'catalog' } });
            expect(listed.completeness).toEqual({ complete: false, reason: 'transport_unproven' });
            expect(listed.targets.map(descriptor => descriptor.label)).toEqual([
                'db-local-link-1',
                'db-local-link-2',
                'db-local-link-3',
            ]);
            expect(listed.targets.every(descriptor => descriptor.origin.projectName === 'Local Project')).toBe(true);
        } finally {
            await partial.dispose();
        }

        // 3. Cancellation: aborting signal during discovery rejects instead of returning partial results
        const abortController = new AbortController();
        const cancelled = await createMultiLinkCatalogueHarness({
            origin: 'https://db-cat-abort.test',
            requesterAccountId: 'custody-account',
            localCustodianAccountId: 'custody-account',
            remoteCustodianAccountId: 'custody-account',
            onBeforeRemoteActionReply: () => {
                abortController.abort(new DOMException('catalogue cancelled', 'AbortError'));
            },
        });
        try {
            await expect(
                cancelled.createCatalogService({ signal: abortController.signal }).listTargets({ scope: { kind: 'catalog' } }),
            ).rejects.toMatchObject({ name: 'AbortError' });
        } finally {
            await cancelled.dispose();
        }
    });
});
