import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, MachineOperationProtocolCapabilitiesV1Schema, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { createSignedDiscussionHttpFixture } from '@/app/api/routes/actions/discussionExecutionAuthorization.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { resolveMachineAccess } from '@/app/machines/machineAccess';
import { verifyCurrentExternalActionPrincipal } from './externalActionExecutionAuthorization';

describe('managed creation continuation authority', () => {
    const homeId = `srv_${'b'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-continuation-', initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('uses the same requester for direct and Pool-linked Session start on an enrolled guest', async () => {
        const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, custodian.id, { machineReads: true });
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({ requesterExecutionIsolation: { protocolVersions: [1] },
                    externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
            const controller = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
                installationId: crypto.randomUUID(), metadata: '{}' } });
            const provider = { pluginId: 'native.provisioner', localId: 'guest' };
            const poolGuest = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
                controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
                admittedActionRequestId: crypto.randomUUID(), admittedInput: { enrollmentAccountId: f.account.id },
                launch: { provider, schemaVersion: 1, name: 'Pool guest', choices: {} },
                allocation: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'pool-resource' } },
                enrolledMachineId: f.machine.id, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
            const input = { executionTarget: { serverId: homeId, machineId: f.machine.id },
                directory: { kind: 'managed' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } },
                modelSelection: { v: 1, updatedAt: 0, ref: { agentTargetKey: 'agent:happier.agent.muse/muse',
                    providerConnectionId: null, modelId: 'muse-spark-1.3-contributor' } },
                connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.muse/muse-account': {
                    source: 'connected', selection: 'profile', profileId: 'requester-muse-profile',
                } } } };
            const body = { homeId, managedId: poolGuest.id };
            const [direct, linked] = await Promise.all([
                f.mint(SESSION_SPAWN_NEW_ACTION_ID_V1, input, true),
                f.mint(SESSION_SPAWN_NEW_ACTION_ID_V1, { ...input, managedCreation: { ...body,
                    controller: { machineId: controller.id, installationId: controller.installationId! } } }, true),
            ]);
            const requester = await f.verify(direct, { method: 'GET', path: '/v1/account/encryption/currentness' });
            expect(requester?.principal.accountId).toBe(f.account.id);
            const path = managedMachineActionEndpointPathV1(MANAGED_GET_ACTION_ID_V1);
            const compare = await f.app.inject({ method: 'POST', url: path, payload: body, headers: {
                authorization: `Bearer ${f.presentUserToken}`, 'x-happier-account-stored-content-protocol': '4',
            } });
            expect(compare.statusCode, compare.body).toBe(200);
            const read = (payload: typeof body) => f.app.inject({ method: 'POST', url: path, payload, headers: {
                'x-happier-account-stored-content-protocol': '4',
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: linked.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: SESSION_SPAWN_NEW_ACTION_ID_V1,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(linked.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: linked.token, effectActionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
                    target: linked.binding.target, installationId: f.machine.installationId!,
                    requestId: linked.binding.requestId, method: 'POST', path, body: payload, privateKey: f.keyPair.secretKey }),
            } });
            const selected = await read(body);
            expect(selected.statusCode, selected.body).toBe(200);
            expect(selected.json()).toEqual(compare.json());
            const resolved = await f.verify(linked, { method: 'POST', path, body });
            expect(resolved?.principal).toEqual(requester?.principal);
            expect(resolved?.binding.custodianAccountId).toBe(custodian.id);

            const otherGuest = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id, metadata: '{}' } });
            await db.managedMachine.update({ where: { id: poolGuest.id }, data: { enrolledMachineId: otherGuest.id } });
            const mismatch = await read(body);
            expect(mismatch.statusCode).toBe(404);
            expect(mismatch.json()).toMatchObject({ code: 'managed_not_found' });
            expect((await read({ ...body, homeId: `srv_${'x'.repeat(32)}` })).statusCode).toBe(401);
        } finally {
            await f.app.close();
        }
    });

    it('lets a Project open on an enrolled guest read only its own managed computer', async () => {
        const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const people = [await createSignedDiscussionHttpFixture(undefined, [], false, custodian.id, { machineReads: true }),
            await createSignedDiscussionHttpFixture(undefined, [], false, custodian.id, { machineReads: true })];
        try {
            const guests = await Promise.all(people.map(async f => {
                await db.machine.update({ where: { id: f.machine.id }, data: { active: true, operationProtocolCapabilitiesRevision: 1,
                    operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({ requesterExecutionIsolation: { protocolVersions: [1] },
                        externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
                const controller = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
                    installationId: crypto.randomUUID(), metadata: '{}' } });
                const provider = { pluginId: 'native.provisioner', localId: 'guest' };
                const managed = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
                    controllerMachineId: controller.id, controllerInstallationId: controller.installationId!,
                    admittedActionRequestId: crypto.randomUUID(), admittedInput: { enrollmentAccountId: f.account.id },
                    launch: { provider, schemaVersion: 1, name: 'Own guest', choices: {} },
                    allocation: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { id: f.machine.id } },
                    enrolledMachineId: f.machine.id, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
                const root = await f.mint('projects.open', { serverId: homeId, machineId: f.machine.id,
                    source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' } }, true);
                return { f, managed, root };
            }));
            const path = managedMachineActionEndpointPathV1(MANAGED_GET_ACTION_ID_V1);
            const read = ({ f, root }: typeof guests[number], payload: Readonly<{ homeId: string; managedId: string }>, effect = 'projects.open') =>
                f.app.inject({ method: 'POST', url: path, payload, headers: {
                    'x-happier-account-stored-content-protocol': '4',
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effect,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(root.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: root.token, effectActionId: effect, target: root.binding.target,
                        installationId: f.machine.installationId!, requestId: root.binding.requestId,
                        method: 'POST', path, body: payload, privateKey: f.keyPair.secretKey }),
                } });
            const [mine, theirs] = guests as [typeof guests[number], typeof guests[number]];
            const own = { homeId, managedId: mine.managed.id };
            const opened = await read(mine, own);
            expect(opened.statusCode, opened.body).toBe(200);
            expect(opened.json()).toMatchObject({ id: mine.managed.id });

            const stranger = await read(theirs, own);
            expect(stranger.statusCode).toBe(404);
            expect(stranger.json()).toMatchObject({ code: 'managed_not_found' });
            expect((await read(mine, { ...own, managedId: theirs.managed.id })).statusCode).toBe(404);
            expect((await read(mine, { ...own, homeId: `srv_${'x'.repeat(32)}` })).statusCode).toBe(401);
            expect((await read(mine, own, 'projects.trust.list')).statusCode).toBe(401);
        } finally {
            await Promise.all(people.map(f => f.app.close()));
        }
    });

    it.each([false, true].flatMap(controllerPresent => (['account', 'pat'] as const).map(credentialKind => ({ controllerPresent, credentialKind }))))('accepts the reviewed creator/custodian and refuses a guest Machine manager (controller=$controllerPresent credential=$credentialKind)', async ({ controllerPresent, credentialKind }) => {
        const owner = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const capabilities = MachineOperationProtocolCapabilitiesV1Schema.parse({ externalActionExecutionAuthorization: { protocolVersions: [1] } });
        const guest = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            active: true, installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: capabilities } });
        const controller = controllerPresent ? await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            active: true, installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: guest.metadata, dataEncryptionKey: guest.dataEncryptionKey,
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: capabilities } }) : undefined;
        const requestId = crypto.randomUUID();
        const digest = 'a'.repeat(43);
        const provider = { pluginId: 'native.provisioner', localId: 'guest' };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id,
            ...(controller ? { controllerMachineId: controller.id, controllerInstallationId: controller.installationId } : {}),
            admittedActionRequestId: requestId, admittedInput: { enrollmentAccountId: owner.id,
                continuation: { requestEnvelopeDigest: digest } },
            launch: { provider, schemaVersion: 1, name: 'Reviewed guest', choices: {} },
            allocation: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'reviewed-resource' } },
            enrolledMachineId: guest.id, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        // Retained Home proof captures the root grant; the finite child does not
        // require that bearer to remain live or grant the child as a new Action.
        const capturedGrant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['machines.managed.acquire'] } };
        const credential = credentialKind === 'account' ? { authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch } }
            : { principalId: owner.id, credentialId: 'withdrawn-creator-token', grant: capturedGrant };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-child', binding: {
            serverIdentityId: homeId, accountId: owner.id, custodianAccountId: owner.id,
            ...credential, actionId: 'session.spawn_new',
            machineId: guest.id, installationId: guest.installationId, requestId, requestEnvelopeDigest: digest,
            target: { kind: 'machine', machineId: guest.id }, managedContinuation: { managedId: row.id,
                creationRequestId: requestId, expectedIntentRevision: row.intentRevision, acquireRequestEnvelopeDigest: digest,
                ...(controller ? { controller: { machineId: controller.id, installationId: controller.installationId } } : {}) } } });
        if (!controllerPresent) expect(authorization.binding.managedContinuation).not.toHaveProperty('controller');
        if (credentialKind === 'pat') await expect(verifyCurrentExternalActionPrincipal(authorization.binding)).resolves.toMatchObject({
            accountId: owner.id, credentialId: 'withdrawn-creator-token', grant: capturedGrant, authority: 'account_automation' });
        await expect(verifyCurrentExternalActionPrincipal(authorization.binding)).resolves.toMatchObject({ accountId: owner.id });

        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: guest.id,
            principal: { kind: 'account', accountId: outsider.id }, level: 'admin' }));
        expect(await resolveMachineAccess({ actorAccountId: outsider.id, machineId: guest.id })).toMatchObject({ role: 'manage', accessState: 'ready' });
        const substitutedRequester = { ...authorization.binding, accountId: outsider.id,
            authentication: { kind: 'account' as const, tokenEpoch: outsider.tokenEpoch } };
        await expect(verifyCurrentExternalActionPrincipal(substitutedRequester)).resolves.toBeNull();
        await expect(verifyCurrentExternalActionPrincipal({ ...authorization.binding, custodianAccountId: outsider.id })).resolves.toBeNull();
        await expect(verifyCurrentExternalActionPrincipal(authorization.binding)).resolves.toMatchObject({ accountId: owner.id });
        const continuation = authorization.binding.managedContinuation!;
        for (const changed of [
            { ...continuation, creationRequestId: 'other-creation' },
            { ...continuation, expectedIntentRevision: continuation.expectedIntentRevision + 1 },
            { ...continuation, acquireRequestEnvelopeDigest: 'b'.repeat(43) },
            ...(controller ? [{ ...continuation, controller: { machineId: controller.id, installationId: crypto.randomUUID() } }] : []),
        ]) await expect(verifyCurrentExternalActionPrincipal({ ...authorization.binding, managedContinuation: changed })).resolves.toBeNull();
        await db.account.update({ where: { id: owner.id }, data: { tokenEpoch: { increment: 1 } } });
        await expect(verifyCurrentExternalActionPrincipal(authorization.binding)).resolves.toMatchObject({ accountId: owner.id });
        await db.machine.update({ where: { id: guest.id }, data: { installationId: crypto.randomUUID() } });
        await expect(verifyCurrentExternalActionPrincipal(authorization.binding)).resolves.toBeNull();
        await db.machine.update({ where: { id: guest.id }, data: { installationId: guest.installationId } });
        await db.managedMachine.update({ where: { id: row.id }, data: { creationState: 'canceled' } });
        await expect(verifyCurrentExternalActionPrincipal(authorization.binding)).resolves.toBeNull();
    });
});
