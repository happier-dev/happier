import { installationRecipientFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import axios from 'axios';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createCommittedContributedActionInvoker, listRuntimeContributedActionDefinitions } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createActionExecutor, computeExternalActionRequestEnvelopeDigestV1, openExternalActionResponseV2,
    sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { prepareRecipientSealedExternalActionTransportV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1, sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeRequesterCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonPluginUiResourceWatchOpenResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { RpcHandler } from '@/api/rpc/types';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import { prepareRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const credentials = vi.hoisted(() => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: 'resource-owner' })).toString('base64url')}.signature`,
    encryption: null as null | { type: 'legacy'; secret: Uint8Array } }));
// Stored credentials are an OS boundary. Admission, crypto, registry and Resource lifecycle stay real.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => credentials }));
afterEach(() => resetActiveAccountSettingsSnapshotForTests());

it.each([
    { guest: 'off', owner: 'allow', outcome: 'off' },
    { guest: 'ask', owner: 'allow', outcome: 'ask' },
    { guest: 'allow', owner: 'off', outcome: 'run' },
    { guest: 'allow', owner: 'off', outcome: 'run', own: true },
    { guest: 'off', owner: 'allow', outcome: 'off', write: true },
    { guest: 'ask', owner: 'allow', outcome: 'ask', write: true },
    { guest: 'allow', owner: 'off', outcome: 'run', write: true },
] as const)('uses requester $guest / installed $owner at the Restricted contributed Action (own: $own, write: $write)', async example => {
    const { guest, owner, outcome } = example;
    const own = 'own' in example;
    const write = 'write' in example;
    const actionId = write ? DATABASE_STATEMENT_RUN_ACTION_ID_V1 : DATABASE_DESCRIBE_ACTION_ID_V1;
    const action = parseQualifiedPluginActionId(actionId)!;
    const guestId = own ? 'resource-owner' : 'link-only-guest';
    const ownerId = 'resource-owner';
    credentials.encryption = null;
    const settings = (choice: 'off' | 'ask' | 'allow') => ActionsSettingsV1Schema.parse({ v: 1,
        actions: { [actionId]: choice === 'off' ? { enabled: false }
            : choice === 'ask' ? { approvalRequiredSurfaces: ['ui'] } : {} } });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({ actionsSettingsV1: settings(owner) }),
        settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) });
    let reads = 0;
    const database = definePlugin({ id: DATABASE_PLUGIN_ID_V1, version: '0.0.0', entrypoints: { daemon: './daemon.mjs' },
        actions: { [action.localId]: { title: 'Database', surfaces: ['ui'], inputSchema: { type: 'object', additionalProperties: true },
            resultSchema: { type: 'object', properties: { read: { type: 'boolean' } }, required: ['read'], additionalProperties: false }, run: async () => { reads++; return { read: true }; } } } });
    const target = { kind: 'machine' as const, machineId: 'resource-machine' };
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: database.manifest,
        files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: database.activate }) }],
        async resolveContributes(happyHomeDir) { return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })); },
        runtimeOptions: { resolveCurrentMachineId: () => target.machineId,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_resource', machineId: target.machineId }) } });
    try {
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            actionAutomations: createEmptyActionAutomationPort(ownerId), readActionsSettings: () => settings(owner),
            listContributedActionDefinitions: selection => listRuntimeContributedActionDefinitions(fixture.registry, selection),
            invokeContributedAction: createCommittedContributedActionInvoker({
                daemonHoldsApprovalWaiter: true,
                requestCurrentIntent: async () => { throw new Error('The caller must review in the UI'); },
                acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
            }),
        });
        const binding = { serverIdentityId: 'srv_resource', accountId: guestId, authentication: { kind: 'account' as const, tokenEpoch: 0 },
            actionId: 'action.invoke' as const, requestId: `guest-policy-${guest}`, target };
        const input = { action, input: {
            ...(write ? { operation: 'statement.run', mode: 'write', executionMode: 'transaction',
                statements: [{ sql: 'UPDATE test_rows SET active = 1', parameters: [] }] } : { operation: 'describe' }),
            target: { kind: 'managed_deployment', environment: {
                serverId: 'srv_resource', projectSourceId: 'source', environmentId: 'environment',
            }, targetLinkId: 'data-link', contribution: { pluginId: 'happier.neon', contributionId: 'database' },
            platformProjectId: 'project', branchId: 'branch', database: 'selected' },
        } };
        const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17));
        const material = { type: 'dataKey' as const, machineKey: tweetnacl.randomBytes(32) };
        const envelope = sealExternalActionRequestV2({ writePolicy: 'invocation',
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input, material, randomBytes: tweetnacl.randomBytes });
        const admission = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-home-proof', binding: {
            ...binding, contributedActionId: actionId, custodianAccountId: ownerId, machineId: target.machineId,
            installationId: 'installation', admittedMachineRole: 'use', accountEncryptionMode: 'plain', restrictedTarget: true,
            deploymentReadAdmission: projectDeploymentReadAdmissionV1(binding.actionId, input),
            ...(write ? { deploymentDatabaseAccess: {
                summary: { canRead: true, canWrite: true }, agentLevel: 'read', policyEnvironmentId: 'environment', policyRevision: 1,
            } } : {}),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } });
        const invocation = projectExternalActionRequesterInvocationV1({ actionId: binding.actionId,
            account: { accountId: guestId, serverId: 'srv_resource' }, target, authentication: binding.authentication,
            context: { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user' },
            requesterPolicy: { requestId: binding.requestId, input, settings: settings(guest), settingsVersion: 1, settingsWithheld: true },
        });
        if (!invocation || 'ok' in invocation) throw new Error('Expected carried requester settings');
        const authorization = sealManagedControllerActionCodecV1({ authorization: admission, material, invocation,
            ...installationRecipientFixture(installation), randomBytes: tweetnacl.randomBytes });
        const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: binding.actionId, envelope,
            principal: { accountId: guestId, authentication: binding.authentication, authority: 'present_user' },
            executionAuthorization: authorization, currentMachineId: target.machineId, currentAccountId: ownerId,
            machineAdmission: { kind: 'admitted', actorAccountId: guestId, custodianAccountId: ownerId,
                machineId: target.machineId, installationId: 'installation', role: 'use', encryptionMode: 'plain' },
            currentInstallationId: 'installation', currentServerId: 'srv_resource', surface: 'ui',
            externalActionMachineRequestPrivateKey: installation.secretKey, verifyExecutionAuthorization: async () => true,
            resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
        });
        if (result.kind !== 'response') throw new Error(JSON.stringify(result));
        const execution = openExternalActionResponseV2({ envelope: result.response, binding, material, request: envelope });
        if (outcome === 'run') expect(execution).toMatchObject({ ok: true, result: { read: true } });
        if (outcome === 'off') expect(execution).toMatchObject({ ok: false, errorCode: 'plugin_action_unavailable' });
        if (outcome === 'ask') expect(execution).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
        expect(reads).toBe(outcome === 'run' ? 1 : 0);
    } finally { await fixture.dispose(); }
});

it.each([
    { mode: 'plain', requesterId: 'resource-owner', refusal: undefined },
    { mode: 'e2ee', requesterId: 'resource-owner', refusal: undefined },
    { mode: 'e2ee', requesterId: 'link-only-guest', refusal: undefined },
    { mode: 'e2ee', requesterId: 'resource-owner', refusal: 'read_role_invalid' },
    { mode: 'e2ee', requesterId: 'resource-owner', refusal: 'target_unavailable' },
] as const)('shares and closes signed $mode database demand for $requesterId ($refusal)', async ({ mode, requesterId, refusal }) => {
    const ownerId = 'resource-owner';
    const foreign = requesterId !== ownerId;
    const secret = new Uint8Array(32).fill(18);
    const requesterEncryption = mode === 'plain' ? null : { type: 'legacy' as const, secret };
    credentials.encryption = foreign ? null : requesterEncryption;
    const requesterCredentials = foreign
        ? { token: `e30.${Buffer.from(JSON.stringify({ sub: requesterId })).toString('base64url')}.signature`,
            encryption: requesterEncryption }
        : credentials;
    const channel = await createRequesterCurrentnessSocketHarness();
    // Home HTTP and its push socket are genuine transport boundaries. The
    // requester admission, settings crypto and private custody owner stay real.
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
        const requester = config?.headers?.Authorization === `Bearer ${requesterCredentials.token}`;
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: requester ? requesterId : ownerId } };
        if (url.includes('/v2/changes?')) return { status: 200, data: { changes: [], nextCursor: 0 } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
            mode: requester || !foreign ? mode : 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1,
            content: mode === 'plain' || (foreign && !requester) ? { t: 'plain', v: {} } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'account_settings', material: { type: 'legacy', secret }, payload: {}, randomBytes: tweetnacl.randomBytes }) } } };
        throw new Error(`Unexpected requester HTTP read: ${url}`);
    });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) });
    let acquisitions = 0;
    let disposals = 0;
    let producerSignal: AbortSignal | undefined;
    let invalidate: (() => void) | undefined;
    let revision = 0;
    let producerReads = 0;
    const database = definePlugin({ id: DATABASE_PLUGIN_ID_V1, version: '0.0.0', entrypoints: { daemon: './daemon.mjs' }, resources: {
        connection: { source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', execution: { target: 'daemon' },
            runtime: { read() { throw new Error('A captured producer is required'); }, observe() { throw new Error('A captured producer is required'); },
                createProducer(context) {
                    if (context.requesterAccount?.accountId !== requesterId || !context.secrets) throw new Error('Requester custody is required');
                    acquisitions++; producerSignal = context.signal;
                    return {
                        read: () => {
                            producerReads++;
                            if (refusal) {
                                throw new PluginError({ code: refusal, details: refusal === 'read_role_invalid'
                                    ? { reason: 'provider_read_available' } : { reason: 'private-boundary-fixture' } });
                            }
                            return JSON.stringify({ revision,
                                selected: context.context.kind === 'surface' ? context.context.launchInput : null });
                        },
                        invoke: value => value,
                        observe(callback) { invalidate = callback; return { dispose() { invalidate = undefined; } }; },
                        dispose() { disposals++; },
                    };
                } },
        },
    } });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: database.manifest,
        files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: database.activate }) }],
        async resolveContributes(happyHomeDir) { return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })); },
        runtimeOptions: { resolveCurrentMachineId: () => 'resource-machine',
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_resource', machineId: 'resource-machine' }) } });
    const handlers = new Map<string, RpcHandler>();
    registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
        resolveRuntimeRegistry: async () => fixture.registry, resolveInstalledPackages: async () => [],
        readHostResourceAccountId: () => ownerId,
        resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: 'srv_resource', machineId: 'resource-machine' }),
    });
    const action = parseQualifiedPluginActionId(DATABASE_DESCRIBE_ACTION_ID_V1)!;
    const describeInput = { operation: 'describe', target: { kind: 'managed_deployment',
        environment: { serverId: 'srv_resource', projectSourceId: 'source', environmentId: 'environment' },
        targetLinkId: 'selected-link', contribution: { pluginId: 'happier.neon', contributionId: 'database' },
        platformProjectId: 'project', branchId: 'branch', database: 'selected' } };
    const input = { action, input: describeInput };
    const occurrenceId = fixture.registry.readPluginOccurrenceId?.(DATABASE_PLUGIN_ID_V1);
    if (!occurrenceId) throw new Error('The admitted database occurrence is required');
    const resource = { hostRead: 'database.connection' as const, input, binding: {
        expectedCallerOccurrenceId: occurrenceId, callerPluginId: DATABASE_PLUGIN_ID_V1,
        resource: { pluginId: DATABASE_PLUGIN_ID_V1, localId: 'connection' },
        context: { kind: 'surface' as const, mountInstanceKey: 'selected-surface', launchInput: describeInput },
    } };
    const target = { kind: 'machine' as const, machineId: 'resource-machine' };
    const accountMaterial = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
    const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(17));
    const executor = createActionExecutor(createUnavailableActionTransportDeps());
    const run = async (method: typeof RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN | typeof RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ | typeof RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE,
        selected = resource, stream?: { id?: string; signal: AbortSignal; receive(value: unknown): void }) => {
        const binding = { serverIdentityId: 'srv_resource', accountId: requesterId, authentication: { kind: 'account' as const, tokenEpoch: 0 },
            actionId: 'action.invoke' as const, requestId: `${mode}-${method}-${stream?.id ?? 'first'}`, target };
        const resourceContinuation = method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ
            ? { method, params: { machineId: target.machineId, resource: selected } }
            : { method, params: { machineId: target.machineId, resource: selected, subscriptionId: stream?.id ?? 'held-database' } };
        // Another person's computer gets a key for this one request, never the Account's own.
        const transport = prepareRecipientSealedExternalActionTransportV2({ foreignCustodian: foreign, accountEncryptionMode: mode }, tweetnacl.randomBytes);
        const material = transport?.material ?? accountMaterial;
        const envelope = mode === 'e2ee' ? sealExternalActionRequestV2({ writePolicy: transport?.writePolicy ?? admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding, input, material, randomBytes: tweetnacl.randomBytes, resourceContinuation })
            : { v: 1 as const, requestId: binding.requestId, target, input, resourceContinuation };
        const admitted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-home-proof', binding: {
            ...binding, contributedActionId: DATABASE_DESCRIBE_ACTION_ID_V1, custodianAccountId: ownerId, machineId: target.machineId, installationId: 'installation',
            admittedMachineRole: foreign ? 'use' : 'manage', accountEncryptionMode: mode, deploymentReadAdmission: projectDeploymentReadAdmissionV1(binding.actionId, input),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
        // The guest's own choices travel sealed with the request; this computer can't read their Settings.
        const invocation = foreign ? projectExternalActionRequesterInvocationV1({ actionId: binding.actionId,
            account: { accountId: requesterId, serverId: 'srv_resource' }, target, authentication: binding.authentication,
            context: { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user' },
            requesterPolicy: { requestId: binding.requestId, input, settings: { v: 1, actions: {} }, settingsVersion: 1 } }) : null;
        if (foreign && (!invocation || 'ok' in invocation)) throw new Error('Requester policy was not admitted');
        const authorization = foreign ? sealExternalActionRequesterAccountContextV1({
            authorization: admitted, credentials: await encodeRequesterCredentials(requesterCredentials), accountProofKeys: resolveAccountProofKeys(requesterCredentials),
            purpose: { kind: 'external_action' }, ...(transport ? { transportMaterial: transport.material } : {}),
            ...(invocation && !('ok' in invocation) ? { invocation } : {}),
            ...installationRecipientFixture(installation), randomBytes: tweetnacl.randomBytes,
        }) : admitted;
        const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: binding.actionId, envelope,
            principal: { accountId: binding.accountId, authentication: binding.authentication, authority: 'present_user' },
            executionAuthorization: authorization, currentMachineId: target.machineId, currentAccountId: ownerId,
            ...(foreign ? { machineAdmission: { kind: 'admitted' as const, actorAccountId: requesterId, custodianAccountId: ownerId,
                machineId: target.machineId, installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const } } : {}),
            currentInstallationId: 'installation', currentServerId: 'srv_resource', surface: 'ui', signal: stream?.signal ?? new AbortController().signal,
            externalActionMachineRequestPrivateKey: installation.secretKey, verifyExecutionAuthorization: async () => true,
            resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
            prepareRequesterAccountContext: preparation => prepareRequesterAccountActionContext({
                authorization: preparation.authorization, purpose: { kind: 'external_action' },
                machineId: target.machineId, installationId: 'installation', installationPrivateKey: installation.secretKey,
                serverId: 'srv_resource', serverIdentityId: 'srv_resource', serverHttpBaseUrl: channel.serverUrl,
                ownCredentials: credentials, isCurrent: async () => true, isCustodyCurrent: async () => true,
                isRetainedCustodyCurrent: async () => true,
                createExecutor: () => executor }),
            invokeResource: async (resourceMethod, params, context) => handlers.get(resourceMethod)!(params, context),
            ...(stream ? { sendHostResourceWatchFrame: async frame => {
                const response = frame as Parameters<typeof openExternalActionResponseV2>[0]['envelope'] | {
                    v: 1; execution: { ok: true; result: unknown };
                };
                const execution = response.v === 2
                    ? openExternalActionResponseV2({ envelope: response, binding, material, request: envelope })
                    : response.execution;
                if (!execution?.ok) throw new Error('Could not open Resource frame');
                stream.receive(execution.result);
            } } : {}),
        });
        if (result.kind !== 'response') return result;
        return envelope.v === 2 ? openExternalActionResponseV2({ envelope: result.response, binding, material, request: envelope })
            : result.response.v === 1 ? result.response.execution : null;
    };
    try {
        if (refusal) {
            const signal = new AbortController();
            const frames: unknown[] = [];
            const rejected = await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, resource, {
                signal: signal.signal,
                receive: value => frames.push(value),
            });
            expect(frames).toEqual([]);
            if (refusal === 'read_role_invalid') {
                expect(rejected).toMatchObject({ ok: false, errorCode: refusal,
                    error: refusal, details: { reason: 'provider_read_available' } });
            } else {
                expect(rejected).toMatchObject({ ok: true, result: { ok: false, code: refusal, reason: 'unavailable' } });
                expect(JSON.stringify(rejected)).not.toContain('private-boundary-fixture');
            }
            return;
        }
        const opened = await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN);
        expect(opened).toEqual(expect.objectContaining({ ok: true,
            result: expect.objectContaining({ ok: true, subscriptionId: 'held-database' }) }));
        expect(acquisitions).toBe(1);
        expect(await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toMatchObject({ ok: true, result: { ok: true } });
        expect(acquisitions).toBe(1);
        expect(await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, { ...resource, binding: { ...resource.binding,
            context: { ...resource.binding.context, launchInput: { ...describeInput, target: { ...describeInput.target, targetLinkId: 'neighbor' } } } } }))
            .toMatchObject({ kind: 'invalid_request' });
        expect(await run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE)).toMatchObject({ ok: true, result: { ok: true, closed: true } });
        await Promise.resolve();
        expect(producerSignal?.aborted).toBe(true);
        expect(disposals).toBe(1);

        const signal = new AbortController();
        const frames: unknown[] = [];
        const openedFrame = Promise.withResolvers<void>();
        const invalidatedFrame = Promise.withResolvers<void>();
        const beforeFollow = producerReads;
        const following = run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, resource, {
            signal: signal.signal,
            receive(value) {
                frames.push(value);
                if (DaemonPluginUiResourceWatchOpenResponseSchema.safeParse(value).success) openedFrame.resolve();
                if (frames.length === 3) invalidatedFrame.resolve();
            },
        });
        const peerSignal = new AbortController();
        const peerFrames: unknown[] = [];
        const peerOpened = Promise.withResolvers<void>();
        const peerInvalidated = Promise.withResolvers<void>();
        const peer = run(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, {
            ...resource, binding: { ...resource.binding, context: { ...resource.binding.context, mountInstanceKey: 'peer-surface' } },
        }, { id: 'peer-database', signal: peerSignal.signal, receive(value) {
            peerFrames.push(value);
            if (DaemonPluginUiResourceWatchOpenResponseSchema.safeParse(value).success) peerOpened.resolve();
            if (peerFrames.length === 3) peerInvalidated.resolve();
        } });
        try {
            await Promise.race([openedFrame.promise, following.then(result => {
                throw new Error(`Resource stream settled before it opened: ${JSON.stringify(result)}`);
            })]);
            await Promise.race([peerOpened.promise, peer.then(result => {
                throw new Error(`Peer Resource stream settled before it opened: ${JSON.stringify(result)}`);
            })]);
            expect(acquisitions).toBe(2);
            const baselineBytes = Buffer.from(JSON.stringify({ revision, selected: describeInput })).toString('base64');
            expect(frames).toHaveLength(2);
            expect(producerReads - beforeFollow).toBe(2);
            expect(frames[0]).toMatchObject({ ok: true, status: 'event', event: { kind: 'pages',
                pages: [{ contentType: 'application/json', bytesBase64: baselineBytes }] } });
            expect(frames[1]).toMatchObject({ ok: true, subscriptionId: 'held-database' });
            expect(peerFrames[0]).toMatchObject({ ok: true, status: 'event', event: { kind: 'pages',
                subscriptionId: 'peer-database', pages: [{ bytesBase64: baselineBytes }] } });
            const watches = fixture.registry.uiResourceWatches!;
            const invoke = () => watches.invokeDemand({ callerPluginId: DATABASE_PLUGIN_ID_V1,
                resourceId: 'connection', requesterAccountId: requesterId, subscriptionId: 'held-database',
                occurrenceId, input: 'selected-operation' });
            expect(await invoke()).toBe('selected-operation');
            revision++;
            if (!invalidate) throw new Error('The stream must hold one producer observer');
            invalidate();
            await Promise.race([invalidatedFrame.promise, following.then(result => {
                throw new Error(`Resource stream settled before invalidation: ${JSON.stringify(result)}`);
            })]);
            expect(frames[2]).toMatchObject({ ok: true, status: 'event',
                event: { kind: 'invalidated', digest: expect.any(String) } });
            await Promise.race([peerInvalidated.promise, peer.then(result => {
                throw new Error(`Peer Resource stream settled before invalidation: ${JSON.stringify(result)}`);
            })]);
            expect(peerFrames[2]).toMatchObject({ ok: true, status: 'event',
                event: { subscriptionId: 'peer-database', kind: 'invalidated', digest: expect.any(String) } });
            signal.abort();
            await following;
            expect(disposals).toBe(1);
            expect(producerSignal?.aborted).toBe(false);
            expect(frames).toHaveLength(3);
            expect(peerFrames).toHaveLength(3);
            peerSignal.abort();
            await peer;
            expect(producerSignal?.aborted).toBe(true);
            expect(disposals).toBe(2);
            await expect(invoke()).rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
        } finally { signal.abort(); peerSignal.abort(); await Promise.all([following, peer]); }
    } finally { await fixture.dispose(); http.mockRestore(); await channel.close(); }
});
