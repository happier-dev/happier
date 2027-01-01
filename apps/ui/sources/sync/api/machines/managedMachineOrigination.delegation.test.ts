import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { bindManagedPresetAcquireOriginV1 } from '@happier-dev/cli-common/machines/managed';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1, ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ManagedAcquireInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_EXEC_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createManagedMachinePresetAcquireOverrideV1,
    projectManagedMachinePresetForRecipientV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { MachineProvisionerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema,
    projectExternalActionManagedAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { describe, expect, it, onTestFinished } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDelegatedManagedPresetFixture, createManagedPresetRecipientCensusFixture,
    sealManagedPresetForFixtureAccount, withManagedPresetFixtureDataKey } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture,
    createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { isServerFetchConnectivityProbeRequest } from '@/dev/testkit/mocks/serverFetch';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

installApprovalCommonModuleMocks();
const { executeManagedMachineNativeAction } = await import('./managedMachineOrigination');

describe('delegated managed guest command origination', () => {
    it.each(['available', 'missing'] as const)('keeps foreign E2EE input and output on the exact installation codec (carrier: %s)', async carrier => {
        const actionId = MANAGED_EXEC_ACTION_ID_V1;
        const homeId = `srv_delegated_exec_${carrier}`;
        const serverUrl = `https://${carrier}.delegated-exec.example.test`;
        const accountId = 'guest-manager';
        const custodianAccountId = 'guest-owner';
        const controller = { machineId: 'company-controller', installationId: 'company-installation' };
        const binding = { serverIdentityId: homeId, accountId, actionId, requestId: 'delegated-exec',
            target: { kind: 'machine' as const, machineId: controller.machineId },
            authentication: { kind: 'account' as const, tokenEpoch: 0 } };
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(47));
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(53), 'base64url') };
        const provider = { pluginId: 'custom.compute', localId: 'vm' };
        const machine = ManagedMachineFullV1Schema.parse({ id: 'team-guest', homeId, custodianAccountId, controller,
            guestActivityRole: 'manage', ...(carrier === 'available' ? { controllerAccess: {
                custodian: { accountId: custodianAccountId }, installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'),
            } } : {}), launch: { provider, schemaVersion: 1, name: 'Team guest', choices: {} },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            resource: { contributionRef: provider, schemaVersion: 1, value: { resourceId: 'native-guest' } },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        const script = 'printf private-command-marker';
        const input = { homeId, managedId: machine.id, argv: ['/bin/sh', '-c', script] };
        const output = { exitCode: 7, stdout: 'private-stdout-marker', stderr: 'private-stderr-marker', stdoutTruncated: false, stderrTruncated: true };
        const route = `/v1/actions/${actionId}`;
        await upsertServerProfile({ serverUrl, name: 'Team Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, credentials)).toBe(true);

        let delivered: unknown;
        let transportFailure: unknown;
        const dispatchPaths: string[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (isServerFetchConnectivityProbeRequest(url)) return Response.json({});
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            if (path === '/v1/machines/managed/actions/get') return Response.json(machine);
            if (!path.startsWith(route)) return Response.json({ error: 'not_found' }, { status: 404 });
            dispatchPaths.push(path);
            try {
                expect(String(init?.body)).not.toContain(script);
                expect(String(init?.body)).not.toContain(credentials.token);
                const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (envelope.v !== 2) throw new Error('Expected an encrypted guest command');
                const managedAdmission = { actionId, input: { homeId, managedId: machine.id } };
                expect(envelope.managedAdmission).toEqual(managedAdmission);
                if (path === `${route}/execution-authorization`) return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1, token: 'home-signed-exec-authorization', installationRecipient: installationRecipientAnswerFixture(keys, controller.installationId), binding: { ...binding, ...controller, custodianAccountId,
                        // Home signs the sleeping-computer demand the caller declared beside its sealed input.
                        ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                        accountEncryptionMode: 'e2ee', managedAdmission, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
                }));
                if (!executionAuthorization) throw new Error('Expected signed installation carrier');
                const material = openManagedControllerActionCodecV1({ authorization: executionAuthorization, serverIdentityId: homeId,
                    ...controller, installationXWing: installationXWingFixture(keys.secretKey) });
                if (!material) throw new Error('Expected exact installation to open the invocation codec');
                delivered = openExternalActionRequestV2({ envelope, binding, material,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
                const response = prepareExternalActionResponseV2({ request: envelope, binding, material, randomBytes: getRandomBytes,
                    executedMachineId: controller.machineId, execution: { ok: true, result: output } }).response;
                expect(JSON.stringify(response)).not.toContain(output.stdout);
                expect(JSON.stringify(response)).not.toContain(output.stderr);
                return Response.json(response);
            } catch (error) {
                transportFailure = error;
                throw error;
            }
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        const execution = await executeManagedMachineNativeAction({ account, actionId, input, confirmInFlow: true,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: binding.requestId } });
        expect(transportFailure).toBeUndefined();
        if (carrier === 'missing') {
            expect(execution).toMatchObject({ ok: false, errorCode: 'controller_unavailable' });
            expect(dispatchPaths).toEqual([]);
            return;
        }
        expect(execution).toEqual({ ok: true, result: output });
        expect(delivered).toEqual({ input });
        expect(dispatchPaths).toEqual([`${route}/execution-authorization`, route]);
    });
});

describe('a Start by somebody who may only use the computer', () => {
    it('reaches the computer that manages it, sealed for that computer and without their sign-in', async () => {
        const actionId = 'machines.managed.power.set';
        const homeId = 'srv_use_start';
        const serverUrl = 'https://use-start.example.test';
        const accountId = 'guest-user';
        const custodianAccountId = 'guest-owner';
        const controller = { machineId: 'company-controller', installationId: 'company-installation' };
        const binding = { serverIdentityId: homeId, accountId, actionId, requestId: 'use-start',
            target: { kind: 'machine' as const, machineId: controller.machineId }, authentication: { kind: 'account' as const, tokenEpoch: 0 } };
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(47));
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(53), 'base64url') };
        const provider = { pluginId: 'custom.compute', localId: 'vm' };
        const machine = ManagedMachineFullV1Schema.parse({ id: 'team-guest', homeId, custodianAccountId, controller, guestActivityRole: 'use',
            controllerAccess: { custodian: { accountId: custodianAccountId }, installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url') },
            launch: { provider, schemaVersion: 1, name: 'Team guest', choices: {} }, allocation: 'bound', creationState: 'active',
            desired: 'stop', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            resource: { contributionRef: provider, schemaVersion: 1, value: { resourceId: 'native-guest' } } });
        const input = { homeId, managedId: machine.id, when: 'now', intent: 'start', expectedRevision: 1 };
        const output = { kind: 'accepted', managedId: machine.id, intentRevision: 2 };
        const route = `/v1/actions/${actionId}`;
        await upsertServerProfile({ serverUrl, name: 'Team Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, credentials)).toBe(true);
        const paths: string[] = [];
        let delivered: unknown;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (isServerFetchConnectivityProbeRequest(url)) return Response.json({});
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            if (path === '/v1/machines/managed/actions/get') return Response.json(machine);
            // They have no access to the managing computer, so the Home doesn't show it.
            if (!path.startsWith(route)) return Response.json({ error: 'not_found' }, { status: 404 });
            paths.push(path);
            expect(String(init?.body)).not.toContain(credentials.token);
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            if (envelope.v !== 2) throw new Error('Expected a sealed request');
            if (path === `${route}/execution-authorization`) return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'home-signed-start', installationRecipient: installationRecipientAnswerFixture(keys, controller.installationId), binding: { ...binding, ...controller, custodianAccountId, restrictedTarget: true,
                    ...(envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                    accountEncryptionMode: 'e2ee', managedAdmission: envelope.managedAdmission,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } }));
            const opened = openManagedControllerActionCodecV1({ authorization: executionAuthorization!, serverIdentityId: homeId,
                ...controller, installationXWing: installationXWingFixture(keys.secretKey), includeInvocation: true });
            if (!opened) throw new Error('Expected the managing computer to open the request');
            expect(Object.keys(opened).sort()).toEqual(['invocation', 'material']);
            delivered = openExternalActionRequestV2({ envelope, binding, material: opened.material,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            return Response.json(prepareExternalActionResponseV2({ request: envelope, binding, material: opened.material, randomBytes: getRandomBytes,
                executedMachineId: controller.machineId, execution: { ok: true, result: output } }).response);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());
        expect(await executeManagedMachineNativeAction({ account, actionId, input,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: binding.requestId } })).toMatchObject({ ok: true, result: output });
        expect(delivered).toMatchObject({ input });
        expect(paths).toEqual([`${route}/execution-authorization`, route]);
    });
});

describe('delegated managed preset origination', () => {
    it.each(['current', 'pool', 'pool-unavailable', 'pool-malformed', 'stale'] as const)(
        'binds opaque preset origins through the canonical public Pool projection ($mode)',
        async mode => {
            const homeId = 'srv_delegated';
            const poolId = '4d783830-8626-4da8-8fde-a6da516025e1';
            const controller = { machineId: 'company-controller', installationId: 'company-installation' };
            const descriptor = MachineProvisionerContributionV1Schema.parse({ id: 'vm', title: 'VM', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
                enrollmentRole: 'sandbox', launchSchema: { type: 'object', properties: {}, additionalProperties: false },
                resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
                billing: { location: 'cloud', stoppedBilling: 'billed' }, retention: { supportedIntents: ['delete'] },
                actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' } });
            const usesPool = mode === 'pool' || mode === 'pool-unavailable' || mode === 'pool-malformed';
            const preset = createDelegatedManagedPresetFixture({
                preset: { id: 'team-preset', homeId, revision: 4, name: 'Team VM private snapshot',
                    owner: { kind: 'team', teamId: 'company-team' },
                    ...(usesPool ? { controllerPoolId: poolId } : { controller }),
                    launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1,
                        name: 'Team VM private launch', choices: {} } },
                descriptor, custodianAccountId: 'company',
                installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(3)).publicKey, 'base64url'),
            });
            const publicCarrier = JSON.parse(JSON.stringify(preset)) as Record<string, unknown>;
            expect(publicCarrier).not.toHaveProperty('name');
            expect(publicCarrier).not.toHaveProperty('launch');
            expect(publicCarrier).not.toHaveProperty('delegatedAcquire');
            expect(publicCarrier).not.toHaveProperty('opened');
            expect(preset.opened.launch.name).toBe('Team VM private launch');

            const projection = projectManagedMachinePresetForRecipientV1({ content: preset.content,
                recipients: preset.recipients, recipientAccountId: 'requester' });
            const override = createManagedMachinePresetAcquireOverrideV1({ presetId: preset.id, mode: 'plain', projection,
                enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' } });
            expect(override).not.toBeNull();
            if (!override) throw new Error('Expected an opaque preset acquire override');
            const input = ManagedAcquireInputV1Schema.parse({
                selection: { kind: 'preset', homeId, id: preset.id, revision: mode === 'stale' ? 3 : preset.revision },
                ...(usesPool ? {} : { controller }),
                retention: preset.retention,
                wakeOnAcceptedMessage: preset.wakeOnAcceptedMessage,
                presetContentOverride: override,
            });
            const poolRequests: unknown[] = [];
            const result = await bindManagedPresetAcquireOriginV1({ input, preset, requestKey: 'delegated-create',
                resolveExact: async () => ({ kind: 'resolved', controller, controllerAccess: preset.opened.controllerAccess }),
                resolvePool: async request => {
                    poolRequests.push(request);
                    if (mode === 'pool-unavailable') return { kind: 'unavailable', poolId,
                        reason: 'managed_preset_unavailable', code: 'controller_unavailable' };
                    const managedPreset = {
                        preset: { id: preset.id, revision: preset.revision, contentEncryptionMode: preset.contentEncryptionMode },
                        controller, controllerAccess: preset.opened.controllerAccess,
                        retention: preset.retention, wakeOnAcceptedMessage: preset.wakeOnAcceptedMessage,
                    };
                    return { kind: 'resolved', poolId, machineId: controller.machineId, priorityTier: 0,
                        managedPreset: mode === 'pool-malformed'
                            ? { preset: managedPreset.preset, controllerAccess: managedPreset.controllerAccess,
                                retention: managedPreset.retention, wakeOnAcceptedMessage: managedPreset.wakeOnAcceptedMessage }
                            : managedPreset };
                },
            });

            if (mode === 'stale') {
                expect(result).toEqual({ kind: 'refused', code: 'request_conflict' });
                expect(poolRequests).toEqual([]);
                return;
            }
            if (mode === 'pool-unavailable') {
                expect(result).toEqual({ kind: 'refused', code: 'controller_unavailable' });
            } else if (mode === 'pool-malformed') {
                expect(result).toEqual({ kind: 'refused', code: 'managed_response_invalid' });
            } else {
                expect(result).toEqual({ kind: 'bound',
                    ...(!usesPool ? { requestAtTeamPreset: true } : {}),
                    controllerAccess: preset.opened.controllerAccess,
                    input: usesPool ? { ...input, controller } : input });
            }
            expect(poolRequests).toEqual(usesPool ? [{ poolId, requestKey: 'delegated-create', purpose: 'managed-preset',
                preset: { homeId, id: preset.id, revision: preset.revision } }] : []);
        },
    );

    it.each(['team-controller', 'pressed-workflow', 'captured-workflow-preset', 'local-refusal'] as const)(
        'routes exact E2EE preset acquisition from the public Action (%s)', async placement => {
            const captured = placement === 'captured-workflow-preset';
            const pressed = captured || placement === 'pressed-workflow';
            const homeId = 'srv_e2ee_preset';
            const serverUrl = 'https://e2ee-preset-acquire.example.test';
            const accountId = 'team-member';
            const custodianAccountId = 'team-owner';
            const requestId = 'team-preset-acquire';
            const actionId = 'machines.managed.acquire';
            const route = '/v1/actions/machines.managed.acquire';
            const controller = { machineId: 'team-controller', installationId: 'team-controller-installation' };
            const keys = installationKeyPairFixture(new Uint8Array(32).fill(37));
            const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(new Uint8Array(32).fill(41), 'base64url') };
            const encryption = await createEncryptionFromAuthCredentials(credentials);
            const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId,
                secret: decodeBase64(credentials.secret, 'base64url') });
            const recipient = createManagedPresetRecipientCensusFixture({ accountId, currentness, contentPublicKey: encryption.contentDataKey });
            const presetId = 'team-private-preset';
            const launchName = 'Team private installation-only launch';
            const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId, encryption, preset: { presetId,
                content: { v: 1, name: 'Team delegated preset', launch: { provider: { pluginId: 'custom.compute', localId: 'vm' },
                    schemaVersion: 1, name: launchName, choices: {} } },
                recipientCensus: [recipient], randomBytes: getRandomBytes } });
            const preset = ManagedMachinePresetV1Schema.parse({ id: presetId, homeId, revision: 4,
                owner: { kind: 'team', teamId: 'team' }, contentEncryptionMode: 'e2ee', ...sealed,
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                ...(placement !== 'local-refusal' ? { controller, teamAcquireDelegated: true } : {}) });
            const projection = projectManagedMachinePresetForRecipientV1({ ...sealed, recipientAccountId: accountId });
            const override = await withManagedPresetFixtureDataKey({ serverId: homeId, accountId, encryption, projection },
                dataKey => createManagedMachinePresetAcquireOverrideV1({ presetId, mode: 'e2ee', dataKey,
                    randomBytes: getRandomBytes, projection, enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' } }));
            if (!override) throw new Error('Expected a sealed acquisition override');
            const input = ManagedAcquireInputV1Schema.parse({
                selection: { kind: 'preset', homeId, id: presetId, revision: preset.revision }, presetContentOverride: override });
            const boundInput = ManagedAcquireInputV1Schema.parse({ ...input, controller,
                ...(pressed ? { reuse: true } : {}) });
            const binding = { serverIdentityId: homeId, accountId, actionId, requestId,
                target: { kind: 'machine' as const, machineId: controller.machineId },
                authentication: { kind: 'account' as const, tokenEpoch: 0 } };
            const approval = { kind: 'approval_request_created', artifactId: 'create-approval', actionId };
            await upsertServerProfile({ serverUrl, name: 'Team Home' });
            await setServerProfileIdentityForUrl(serverUrl, homeId);
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, credentials)).toBe(true);

            let deliveredInput: unknown;
            let deliveryError: unknown;
            const envelopes: unknown[] = [];
            const routingReads: unknown[] = [];
            let presetReads = 0;
            setRuntimeFetch(async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (isServerFetchConnectivityProbeRequest(url)) return Response.json({});
                const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
                if (path === '/v1/machines/presets/get') {
                    presetReads += 1;
                    return Response.json({ kind: 'found', preset });
                }
                if (path === MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1) {
                    routingReads.push(body);
                    return Response.json({ kind: 'resolved', controller, controllerAccess: {
                        custodian: { accountId: custodianAccountId }, installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'),
                    } });
                }
                if (path === `${route}/execution-authorization`) {
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-team-preset-authorization', installationRecipient: installationRecipientAnswerFixture(keys, controller.installationId),
                        binding: { ...binding, ...controller, custodianAccountId, accountEncryptionMode: 'e2ee',
                            managedAcquireDelegation: true, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } }));
                }
                if (path === route) {
                    try {
                        expect(JSON.stringify(body)).not.toContain(launchName);
                        expect(JSON.stringify(body)).not.toContain(credentials.token);
                        const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                        if (envelope.v !== 2 || !executionAuthorization) throw new Error('Expected a signed encrypted controller request');
                        const material = openManagedControllerActionCodecV1({ authorization: executionAuthorization, serverIdentityId: homeId,
                            ...controller, installationXWing: installationXWingFixture(keys.secretKey) });
                        if (!material) throw new Error('Expected the exact installation to open the invocation codec');
                        expect(material.machineKey).not.toEqual(encryption.getContentPrivateKey());
                        envelopes.push(envelope);
                        deliveredInput = openExternalActionRequestV2({ envelope, binding, material,
                            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
                        return Response.json(prepareExternalActionResponseV2({ request: envelope, binding, material, randomBytes: getRandomBytes,
                            executedMachineId: controller.machineId, execution: { ok: true, result: approval } }).response);
                    } catch (error) {
                        deliveryError = error;
                        throw error;
                    }
                }
                return Response.json({}, { status: 404 });
            });
            onTestFinished(resetRuntimeFetch);
            const account = await captureLazyActionAccountContext(homeId);
            onTestFinished(() => account.dispose());

            const managedAcquireSentRequest = {};
            const press = () => executeManagedMachineNativeAction({ account, actionId, input,
                context: { surface: 'ui', authority: 'present_user', actionRequestId: requestId, managedAcquireSentRequest,
                    ...(pressed ? { workflowComputerStart: true } : {}),
                    ...(captured ? { managedPresetOrigin: { id: presetId, homeId, revision: preset.revision, controller,
                        retention: preset.retention, wakeOnAcceptedMessage: preset.wakeOnAcceptedMessage, teamAcquireDelegated: true } } : {}) } });
            const result = await press();
            if (placement === 'local-refusal') {
                expect(result).toMatchObject({ ok: false, errorCode: 'guest_cli_identity_unavailable',
                    failureCause: { errorCode: 'guest_cli_identity_unavailable' } });
                expect(routingReads).toEqual([]);
                expect(deliveredInput).toBeUndefined();
                return;
            }
            expect(deliveryError).toBeUndefined();
            expect(result).toEqual({ ok: true, result: approval });
            expect(routingReads).toEqual([{ homeId, id: presetId, revision: preset.revision, controller }]);
            expect(deliveredInput).toEqual({ input: boundInput });
            expect(presetReads).toBe(captured ? 0 : 1);

            // Asked again, the controller gets the same sealed request with the one key that opens it and its answer.
            const again = await press();
            expect(deliveryError).toBeUndefined();
            expect(again).toEqual({ ok: true, result: approval });
            expect(envelopes).toHaveLength(2);
            expect(envelopes[1]).toEqual(envelopes[0]);
        },
    );

    it('says why the preset could not be read when the Home refuses it before a computer is made', async () => {
        const homeId = 'srv_preset_read_refused';
        const serverUrl = 'https://preset-read-refused.example.test';
        const credentials = { token: createAccountTokenForTests('requester', { currentAccount: true }) };
        await upsertServerProfile({ serverUrl, name: 'Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, credentials)).toBe(true);
        setRuntimeFetch(async url => {
            const path = new URL(String(url)).pathname;
            if (isServerFetchConnectivityProbeRequest(url)) return Response.json({});
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            expect(path).toBe('/v1/machines/presets/get');
            return Response.json({}, { status: 403 });
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());

        expect(await executeManagedMachineNativeAction({ account, actionId: 'machines.managed.acquire',
            input: ManagedAcquireInputV1Schema.parse({ selection: { kind: 'preset', homeId, id: 'team-preset', revision: 4 } }),
            context: { surface: 'ui', authority: 'present_user', actionRequestId: 'preset-read-refused' } }))
            .toMatchObject({ ok: false, errorCode: 'forbidden' });
    });

    it('routes deletion from an opaque captured preset row without reopening its private preset', async () => {
        const homeId = 'srv_delegated_delete';
        const serverUrl = 'https://delegated-delete.example.test';
        const accountId = 'requester';
        const controller = { machineId: 'company-controller', installationId: 'company-installation' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
        const requestId = 'delegated-delete';
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        const credentials = { token };
        await upsertServerProfile({ serverUrl, name: 'Team Home' });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, credentials)).toBe(true);
        const descriptor = MachineProvisionerContributionV1Schema.parse({ id: 'vm', title: 'VM', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
            enrollmentRole: 'sandbox', launchSchema: { type: 'object', properties: {}, additionalProperties: false },
            resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
            billing: { location: 'cloud', stoppedBilling: 'billed' }, retention: { supportedIntents: ['delete'] },
            actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' } });
        const preset = createDelegatedManagedPresetFixture({
            preset: { id: 'team-preset', homeId, revision: 4, name: 'Team VM private snapshot',
                owner: { kind: 'team', teamId: 'company-team' }, controller,
                launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1,
                    name: 'Team VM private launch', choices: {} } },
            descriptor, custodianAccountId: 'company',
            installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
        });
        const read = {
            machine: { id: 'created-resource', homeId, custodianAccountId: 'company', enrollmentAccountId: accountId,
                preset: { id: preset.id, revision: preset.revision, contentEncryptionMode: preset.contentEncryptionMode },
                controller, controllerAccess: preset.opened.controllerAccess,
                allocation: 'bound' as const, creationState: 'active' as const, desired: 'stop' as const,
                desiredWhen: 'now' as const, intentRevision: 4, retention: preset.retention,
                wakeOnAcceptedMessage: preset.wakeOnAcceptedMessage },
            presetContent: projectManagedMachinePresetForRecipientV1({ content: preset.content,
                recipients: preset.recipients, recipientAccountId: accountId }),
        };
        const input = { homeId, managedId: read.machine.id, when: 'now' as const, expectedRevision: 4,
            intent: 'delete' as const, reviewedDependencies: true as const };
        const approval = { kind: 'approval_request_created' as const, artifactId: 'requester-approval', actionId: 'machines.managed.delete' as const };
        let presetReads = 0;
        let authorizations = 0;
        let executions = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (isServerFetchConnectivityProbeRequest(url)) return Response.json({});
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            if (path === '/v1/machines/managed/actions/get') return Response.json(read);
            if (path === '/v1/machines/presets/get') { presetReads += 1; return Response.json({ code: 'not_found' }, { status: 404 }); }
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, machineId => machineId === controller.machineId
                ? { ...createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId: 'company',
                    machine: createMachineFixture({ id: machineId, activeAt: Date.now() }) }),
                installationId: controller.installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') }
                : null);
            if (path.endsWith('/execution-authorization')) {
                authorizations += 1;
                const request = body as Readonly<{ envelope: unknown }>;
                const envelope = ExternalActionRequestEnvelopeSchema.parse(request.envelope);
                return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-root', installationRecipient: installationRecipientAnswerFixture(installation, controller.installationId), binding: {
                    serverIdentityId: homeId, accountId, authentication: { kind: 'account', tokenEpoch: 0 },
                    actionId: 'machines.managed.delete', requestId, target: { kind: 'machine', machineId: controller.machineId },
                    machineId: controller.machineId, installationId: controller.installationId, custodianAccountId: 'company',
                    accountEncryptionMode: 'plain',
                    managedAdmission: { ...projectExternalActionManagedAdmissionV1('machines.managed.delete', input), authority: 'creator_recovery' },
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                } }));
            }
            expect(path).toBe('/v1/actions/machines.managed.delete');
            executions += 1;
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (envelope.v !== 2 || !executionAuthorization) throw new Error('Expected the sealed controller request');
            expect(envelope.target).toEqual({ kind: 'machine', machineId: controller.machineId });
            expect(JSON.stringify(envelope)).not.toContain('Team VM private launch');
            const material = openManagedControllerActionCodecV1({ authorization: executionAuthorization, serverIdentityId: homeId,
                ...controller, installationXWing: installationXWingFixture(installation.secretKey) });
            if (!material) throw new Error('Expected the controller to open the Action codec');
            const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
            const opened = openExternalActionRequestV2({ envelope, binding, material,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            expect(opened?.input).toEqual(input);
            return Response.json(prepareExternalActionResponseV2({ request: envelope, binding, material, randomBytes: getRandomBytes,
                executedMachineId: controller.machineId, execution: { ok: true, result: approval } }).response);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(homeId);
        onTestFinished(() => account.dispose());

        const result = await executeManagedMachineNativeAction({ account, actionId: 'machines.managed.delete', input, confirmInFlow: true,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: requestId } });

        expect(result).toEqual({ ok: true, result: approval });
        expect(authorizations).toBe(1);
        expect(executions).toBe(1);
        expect(presetReads).toBe(0);
    });
});
