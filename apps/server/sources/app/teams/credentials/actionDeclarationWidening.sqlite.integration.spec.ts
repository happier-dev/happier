/** Composed real-SQLite negatives for declared optionsAction widening (adopted from SEC-BATCH-25-1204). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routeGrantKeyFixture } from '@/app/machines/peer/mediation/routeGrantKey.testkit';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { encodePlainMachineStoredContent, decodeBase64, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { getMachineDaemonPresenceInventory } from '@/app/machines/machineDaemonPresence';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { createTeamDirectActionMaterialFixture } from '@/app/teams/credentials/directActionMaterial.testkit';
import { openTeamCredentialActionBroker } from '@/app/teams/credentials/actionBrokerAdmission';

const action = (id: string, readOnly: boolean) => ({ id, title: id, scopes: ['machine'], surfaces: ['plugin'], dangerLevel: 'safe',
    execution: { target: 'daemon' }, hostAccess: ['cloud-api'], inputSchema: { type: 'object' }, resultSchema: { type: 'object' },
    ...(readOnly ? { readOnly: true } : {}) });
const manifest = { schemaVersion: 2, id: 'example.cloud', version: '1.0.0', displayName: 'Cloud', engines: { happier: '^0.3.0' },
    runtime: { apiVersion: 1 },
    hostAccess: { required: [{ id: 'cloud-api', capability: 'connectedAccounts', reason: 'Provision', scope: { serviceRefs: ['cloud'], operations: ['use'] } }], optional: [] },
    contributes: {
        actions: [action('options', true), action('create', false), action('logs', true)],
        inputTypes: [{ id: 'cloud-project', semantic: 'cloud-project', title: 'Project', options: { resource: 'cloud-options' }, valueSchema: { type: 'string', minLength: 1 } }],
        resources: [{ id: 'cloud-options', kind: 'config', scope: 'global', source: 'dynamic', contentType: 'application/json',
            optionsAction: 'options', execution: { target: 'daemon' } }],
    } };

describe('SEC-25 optionsAction widening keeps cross-person and cross-plugin refusals', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'sec25-', initAuth: true, initEncrypt: true, env: {
            HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('admits a member under a same-plugin root, refuses outsiders, other-plugin roots, non-deployment plugins under deployments.targets.link, and non-options reads', async () => {
        const shared = await createTeamDirectActionMaterialFixture({ deliveryMode: 'brokered', manifest: manifest as never, actionId: 'options' });
        const broker = shared.broker!;
        const outsider = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
        const outsiderMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: outsider.id,
            metadata: encodePlainMachineStoredContent({ host: 'o', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/h', happyHomeDir: '/h/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), active: true, operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: 'c'.repeat(64) } } } });
        await db.accountPluginIntent.create({ data: { accountId: outsider.id, pluginId: 'example.cloud', enabled: true, writableCollections: [],
            desiredVersion: null, releaseLessDeclaration: (await db.accountPluginIntent.findUniqueOrThrow({
                where: { accountId_pluginId: { accountId: shared.recipient.id, pluginId: 'example.cloud' } } })).releaseLessDeclaration as never } });
        const keys = routeGrantKeyFixture();
        const presence = async (accountId: string, machineId: string) => await getMachineDaemonPresenceInventory({
            accountId, machineIds: [machineId], io: { in: () => ({ fetchSockets: async () => [
                { data: { clientType: 'machine-scoped', userId: accountId, machineId } }] }) } });
        const open = async (o: Readonly<{ actor: string; machineId: string; root: string; localId?: string }>) => {
            const localId = o.localId ?? 'options';
            const consumer = { ...shared.consumer, operationId: crypto.randomUUID(), actionId: `example.cloud/actions/${localId}` as const,
                purpose: { ...shared.consumer.purpose, consumer: { pluginId: 'example.cloud', localId } } };
            return await openTeamCredentialActionBroker({ actorAccountId: o.actor, rootActionId: o.root,
                initiatorInstallation: { accountId: o.actor, installationId: 'fixture-installation' },
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user', authTokenAuthenticationEvidence: [] }),
                request: { v: 3, resourceId: shared.resource.id, initiatorMachineId: o.machineId, consumer,
                    inputDigest: computeActionInputApprovalDigestV1(consumer.actionId, {}) },
                readCurrentPresence: async () => ({ initiatorPresence: await presence(o.actor, o.machineId),
                    brokerPresence: await presence(shared.custodian.id, broker.id) }),
                nowMs: Date.now(), grantId: crypto.randomUUID(), signingKey: { keyId: 'k', secretKey: keys.secretKey } });
        };
        // Positive control: the widened same-plugin root branch is reachable for a member.
        expect(await open({ actor: shared.recipient.id, machineId: shared.machine.id, root: 'example.cloud/actions/create' })).toMatchObject({ ok: true });
        // Widened root, non-member requester with the same declaration: refused before declaration admission.
        const outsiderResult = await open({ actor: outsider.id, machineId: outsiderMachine.id, root: 'example.cloud/actions/create' });
        expect(outsiderResult).toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        expect(outsiderResult.ok ? null : outsiderResult.reasonCode).not.toBe('action_not_declared');
        // Same widened root for deployment roots, non-member.
        expect(await open({ actor: outsider.id, machineId: outsiderMachine.id, root: 'deployments.targets.check' })).toMatchObject({ ok: false });
        expect(await open({ actor: outsider.id, machineId: outsiderMachine.id, root: 'deployments.targets.link' })).toMatchObject({ ok: false, reasonCode: 'resource_forbidden' });
        // A plugin without a matching deploymentTarget role stays refused under deployments.targets.link.
        expect(await open({ actor: shared.recipient.id, machineId: shared.machine.id, root: 'deployments.targets.link' }))
            .toEqual({ ok: false, reasonCode: 'action_not_declared' });
        // Cross-plugin root does not admit this plugin's options read.
        expect(await open({ actor: shared.recipient.id, machineId: shared.machine.id, root: 'other.plugin/actions/create' }))
            .toEqual({ ok: false, reasonCode: 'action_not_declared' });
        // A non-options read-only Action stays refused under the widened same-plugin root.
        const logs = await open({ actor: shared.recipient.id, machineId: shared.machine.id, root: 'example.cloud/actions/create', localId: 'logs' });
        expect(logs).toMatchObject({ ok: false, reasonCode: 'action_not_declared' });
        // Prior root shape is unchanged: consumer-as-root still admitted for the member.
        expect(await open({ actor: shared.recipient.id, machineId: shared.machine.id, root: 'example.cloud/actions/options' })).toMatchObject({ ok: true });
        // Removing the member's grant refuses the next open under the widened root (revocation at next admission).
        await db.teamCredentialResource.update({ where: { id: shared.resource.id }, data: { memberGrants: { deleteMany: {} } } });
        expect(await open({ actor: shared.recipient.id, machineId: shared.machine.id, root: 'example.cloud/actions/create' })).toMatchObject({ ok: false });
    });
});
