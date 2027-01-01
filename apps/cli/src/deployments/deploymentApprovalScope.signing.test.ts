import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createExternalActionAuthorizedRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCliDeploymentActionDeps } from './createCliDeploymentActionDeps';

afterEach(() => vi.restoreAllMocks());

it.each(['deployments.environments.update', 'deployments.bindings.set'] as const)(
    'prepares %s scope under its original signed root without claiming mutation custody', async actionId => {
        const { environment, targetLinks } = createDeploymentEnvironmentDetailV1();
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(41));
        const target = { kind: 'machine' as const, machineId: 'controller' };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-home-root', binding: {
            accountId: 'owner', custodianAccountId: 'owner', serverIdentityId: environment.serverId,
            machineId: target.machineId, installationId: 'installed-controller', actionId,
            authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
            requestId: 'scope-request', requestEnvelopeDigest: 'a'.repeat(43), target,
        } });
        let metadataReads = 0;
        let issuedMutations = 0;
        let current = true;
        // Home HTTP is the boundary. Real executor, scope resolver, binding and
        // installation signer run beneath it; no scope or policy is mocked.
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            expect(request.method).toBe('GET');
            const path = new URL(request.url!).pathname + new URL(request.url!).search;
            expect(path).toBe(`/v1/deployments/environments/${environment.id}?serverId=${environment.serverId}`);
            const effectActionId = request.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
            const signed = effectActionId === actionId && verifyExternalActionMachineRequestV1({
                authorizationToken: authorization.token, effectActionId, target,
                installationId: authorization.binding.installationId, requestId: authorization.binding.requestId,
                method: 'GET', path, signature: String(request.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]),
                publicKey: keys.publicKey,
            });
            metadataReads++;
            return signed ? { status: 200, data: { ok: true, environment,
                targetLinks: targetLinks.map(item => item.targetLink) } }
                : { status: 403, data: { ok: false, error: 'deployment_access_denied' } };
        });
        const storage = createCliDeploymentActionDeps({ serverHttpBaseUrl: 'https://home.test',
            admitAccount: async () => current ? null : { ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' },
            resolveRequestHeaders: async (_context, effectActionId, wire) => createExternalActionAuthorizedRequestHeaders({
                authorization, effectActionId, target, installationId: authorization.binding.installationId,
                privateKey: keys.secretKey, ...wire,
            }),
            async dispatchReceipt() { throw new Error('Scope preparation cannot dispatch a receipt'); },
        });
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...storage,
            actionAutomations: createEmptyActionAutomationPort() });
        const input = { serverId: environment.serverId, environmentId: environment.id, expectedRevision: environment.revision,
            contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
            contentBodyVersion: environment.contentBodyVersion,
            ...(actionId === 'deployments.bindings.set' ? { referencedSavedSecretRevisions: [] } : {}) };
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId: environment.serverId, runtimeAccountId: 'owner',
            actionsSettings: setScopedActionApprovalPreference({ settings: ActionsSettingsV1Schema.parse({ v: 1 }),
                actionId, scope: { kind: 'environment', environmentId: environment.id }, surface: 'ui', mode: 'waived' }),
            externalActionExecutionAuthorization: authorization, onTransportIssued() { issuedMutations++; } };
        const prepared = await executor.prepare(actionId, input, context);
        expect(prepared.kind, JSON.stringify(prepared)).toBe('ready');
        expect(metadataReads).toBeGreaterThan(0);
        expect(issuedMutations).toBe(0);
        current = false;
        const readsBeforeRevocation = metadataReads;
        expect(await executor.prepare(actionId, input, context)).toMatchObject({ kind: 'settled', result: { ok: false } });
        expect(metadataReads).toBe(readsBeforeRevocation);
        expect(issuedMutations).toBe(0);
    });


it('reuses the CLI Environment GET admitted for immediate dispatch and reads a new revision on the next invocation', async () => {
    const { environment, targetLinks } = createDeploymentEnvironmentDetailV1();
    const address = { serverId: environment.serverId, environmentId: environment.id };
    const actionId = 'deployments.environments.get';
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: address.serverId, serverIdentityId: address.serverId, runtimeAccountId: 'owner' } as const;
    const links = targetLinks.map(item => item.targetLink);
    let storedEnvironment = environment;
    let remainingAdmissions = Infinity;
    const retiredAccount = { ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' } as const;
    const environmentGet = vi.spyOn(axios, 'request').mockImplementation(async request => {
        expect(request.method).toBe('GET');
        const url = new URL(request.url!);
        expect(url.pathname).toBe(`/v1/deployments/environments/${address.environmentId}`);
        expect(url.searchParams.get('serverId')).toBe(address.serverId);
        return { status: 200, data: { ok: true, environment: storedEnvironment, targetLinks: links } };
    });
    const storage = createCliDeploymentActionDeps({ serverHttpBaseUrl: 'https://home.test',
        admitAccount: async () => remainingAdmissions-- > 0 ? null : retiredAccount,
        resolveRequestHeaders: () => ({}),
        async dispatchReceipt() { throw new Error('An Environment read cannot dispatch a receipt'); } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...storage });

    for (const revision of [environment.revision, environment.revision, environment.revision + 1]) {
        storedEnvironment = { ...environment, revision };
        await expect(executor.execute(actionId, address, context)).resolves.toEqual({
            ok: true, result: { ok: true, environment: storedEnvironment, targetLinks: links },
        });
    }
    expect(environmentGet).toHaveBeenCalledTimes(3);

    // Let Home answer the preparation read and the transport admit its result.
    // The Account then retires before immediate dispatch releases the data.
    remainingAdmissions = 2;
    environmentGet.mockClear();
    await expect(executor.execute(actionId, address, context)).resolves.toMatchObject({
        ok: false, errorCode: retiredAccount.errorCode,
    });
    expect(environmentGet).toHaveBeenCalledTimes(1);
});


it('keeps a delegated CLI Environment GET on its signed transport and returns the changed Home revision', async () => {
    const { environment, targetLinks } = createDeploymentEnvironmentDetailV1();
    const actionId = 'deployments.environments.get';
    const address = { serverId: environment.serverId, environmentId: environment.id };
    const accountId = 'owner';
    const installationId = 'installed-controller';
    const target = { kind: 'machine', machineId: 'controller' } as const;
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(42));
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-home-root', binding: {
        accountId, custodianAccountId: accountId, serverIdentityId: address.serverId,
        machineId: target.machineId, installationId, actionId, authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', requestId: 'delegated-environment-get', requestEnvelopeDigest: 'a'.repeat(43), target,
    } });
    const links = targetLinks.map(item => item.targetLink);
    const revisions: number[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const url = new URL(request.url!);
        const path = url.pathname + url.search;
        expect(request.method).toBe('GET');
        expect(path).toBe(`/v1/deployments/environments/${address.environmentId}?serverId=${address.serverId}`);
        expect(request.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(actionId);
        expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: actionId,
            target, installationId, requestId: authorization.binding.requestId, method: 'GET', path,
            signature: String(request.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey })).toBe(true);
        const revision = environment.revision + revisions.length;
        revisions.push(revision);
        return { status: 200, data: { ok: true, environment: { ...environment, revision }, targetLinks: links } };
    });
    const storage = createCliDeploymentActionDeps({ serverHttpBaseUrl: 'https://home.test', admitAccount: async () => null,
        resolveRequestHeaders: (_context, effectActionId, wire) => createExternalActionAuthorizedRequestHeaders({
            authorization, effectActionId, target, installationId, privateKey: keys.secretKey, ...wire,
        }),
        async dispatchReceipt() { throw new Error('An Environment read cannot dispatch a receipt'); } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...storage,
        actionAutomations: createEmptyActionAutomationPort(accountId) });
    await expect(executor.execute(actionId, address, { surface: 'cli', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: address.serverId, serverIdentityId: address.serverId,
        runtimeAccountId: accountId, externalActionExecutionAuthorization: authorization,
    })).resolves.toEqual({ ok: true, result: { ok: true, environment: { ...environment, revision: environment.revision + 1 },
        targetLinks: links } });
    expect(revisions).toEqual([environment.revision, environment.revision + 1]);
});
