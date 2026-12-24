import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import { accountSettingsParse, formatSharedSavedSecretRefV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as persistence from '@/persistence';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { listActivityNotificationChannels } from '@/notifications/activity/dispatchActivityNotification';
import { notificationCatalogFixture, notificationSettingsFixture } from '@/notifications/activity/activityNotification.testkit';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { readCurrentCommittedPluginGenerations } from '@/plugins/store/registry/generationStore';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { notificationChannelSettingFieldId } from '@/plugins/settings/notificationChannelSettings';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

import { resolveExecutablePluginRuntimeRegistry, type ResolvedExecutablePluginRuntimeRegistry } from './resolveExecutablePluginRuntimeRegistry';

const PLUGIN_ID = 'acme.notification-availability';
const CHANNEL_ID = `${PLUGIN_ID}/external`;

it('delivers with the admitted requester’s Account secret and refuses delivery without their custody', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-notification-requester-home-'));
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-notification-requester-plugin-'));
    const secretId = notificationChannelSettingFieldId('external', 'token');
    const resourceId = 'notification-token';
    const savedSecretId = formatSharedSavedSecretRefV1(resourceId);
    const snapshotFor = (value: string, scopeKey: string) => ({
        source: 'network' as const, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey,
        savedSecretCatalogState: 'ready' as const,
        savedSecretResources: [{ resourceId, ownerAccountId: 'owner', displayName: 'Test channel token', kind: 'other' as const,
            encryptionMode: 'plain' as const, revision: 1, materialStatus: 'ready' as const, relationship: 'owner' as const,
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
                content: { v: 1, name: 'Test channel token', kind: 'other', value } }) }],
        settings: accountSettingsParse({
            pluginSecretBindingsV1: {
                [JSON.stringify([PLUGIN_ID, 'account', secretId])]: {
                    pluginId: PLUGIN_ID, custody: 'account', localId: secretId, savedSecretId, createdForBinding: true,
                },
            },
        }),
    });
    const accountId = 'notification-requester';
    const serverIdentityId = 'notification-home';
    const serverHttpBaseUrl = 'http://notification.test';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const installedToken = `e30.${Buffer.from(JSON.stringify({ sub: 'installed-account' })).toString('base64url')}.signature`;
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token: installedToken, encryption: null });
    const isCurrent = async () => true;
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
    const app = fastify();
    app.get('/v1/account/encryption/currentness', async () => currentness);
    app.get('/v1/account/saved-secrets/resources/materials', async request => ({ resources: [{ resourceId, encryptionMode: 'plain',
        recipientEnvelope: null, storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
            content: { v: 1, name: 'Test channel token', kind: 'other',
                value: request.headers.authorization === `Bearer ${token}` ? 'requester-credential' : 'installed-credential' } }),
        entry: { ref: savedSecretId, source: 'shared_resource', relationship: 'owner', name: 'Test channel token', kind: 'other',
            ownerAccountId: accountId, revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] }));
    const restoreTransport = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    let runtime: ResolvedExecutablePluginRuntimeRegistry | undefined;
    try {
        await app.ready();
        await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
        await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
            schemaVersion: 2, id: PLUGIN_ID, version: '1.0.0', displayName: 'Notification custody fixture',
            engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' }, hostAccess: { required: [], optional: [] },
            contributes: { notificationChannels: [{
                id: 'external', kind: 'plugin', title: 'External', configurable: true, defaultEnabled: true,
                settings: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
            }] },
        }));
        await writeFile(join(pluginRoot, 'daemon.mjs'), `
            export function activate(api) {
                api.notifications.registerChannel('external', async (request, context) => {
                    const delivery = { deliveryId: request.deliveryId, channelId: request.channelId };
                    try {
                        const value = await context.services.secrets.get(${JSON.stringify(secretId)}, { reason: 'Deliver notification' });
                        return value === request.destination
                            ? { ...delivery, status: 'accepted', evidence: 'provider' }
                            : { ...delivery, status: 'failed', code: 'wrong_channel_credential' };
                    } catch (error) {
                        return { ...delivery, status: 'failed', code: error.code ?? 'credential_unavailable' };
                    }
                });
            }
        `);
        await seedCurrentLocalPathPluginFixture({ happyHomeDir, pluginRoot, pluginId: PLUGIN_ID, manifestVersion: '1.0.0' });
        const generationAuthority = await readCurrentCommittedPluginGenerations(resolvePluginStorePaths({ happyHomeDir }),
            { isolateInvalidInstalledGenerations: false });
        if (!generationAuthority?.generations.has(PLUGIN_ID)) throw new Error('Expected the admitted fixture generation');
        const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external', existingAgentIds: new Set(),
        }));
        setActiveAccountSettingsSnapshot(snapshotFor('installed-credential', resolveAccountSettingsScopeKeyForToken(installedToken)));
        runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes, generationAuthority });
        const owner = runtime.pluginNotifications;
        if (!owner) throw new Error('Expected the real notification owner');
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'fixture-admission', binding: {
                serverIdentityId, accountId, custodianAccountId: 'installed-account',
                authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
                machineId: 'machine', installationId: 'installation', actionId: 'notifications.notify_me',
                requestId: 'notification-request', requestEnvelopeDigest: 'A'.repeat(43),
                target: { kind: 'machine', machineId: 'machine' },
            },
        });
        const projected = await projectRequesterAccountActionAuthorization({
            authorization, serverIdentityId, bootstrap: {
                credentials, serverHttpBaseUrl, isCurrent,
                attribution: { serverId: serverIdentityId, accountId, machineId: 'machine', installationId: 'installation' },
            },
        });
        if (!projected) throw new Error('Expected admitted notification requester custody');
        const snapshot = snapshotFor('requester-credential', resolveAccountSettingsScopeKeyForToken(token));
        const requesterAuthorization = rebindRequesterAccountActionContext(projected, projected, {
            authorization: projected, credentials, serverHttpBaseUrl, isCurrent,
            savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl, isCurrent }),
            accountSettingsContext: { ...snapshot, whenRefreshed: null },
            accountEncryptionCurrentness: currentness,
            resolveEncryption: async () => null, refreshAccountSettings: isCurrent,
            subscribeEnvironmentAccess: () => () => undefined, retain: () => async () => undefined, dispose: async () => undefined,
        });
        const request = { channelId: CHANNEL_ID, title: 'Notification custody' };
        await expect(runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
            owner.sendHostNotification({ ...request, destination: 'installed-credential' }))).resolves.toBe(true);
        await expect.soft(owner.sendHostNotification({
            ...request, destination: 'requester-credential',
            actionContext: { surface: 'cli', externalActionExecutionAuthorization: requesterAuthorization },
        })).resolves.toBe(true);
        await expect.soft(owner.sendHostNotification({
            ...request, destination: 'installed-credential',
            actionContext: { surface: 'cli', externalActionExecutionAuthorization: authorization },
        })).rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
    } finally {
        vi.restoreAllMocks();
        await runtime?.dispose();
        restoreTransport();
        await app.close();
        resetActiveAccountSettingsSnapshotForTests();
        await rm(happyHomeDir, { recursive: true, force: true });
        await rm(pluginRoot, { recursive: true, force: true });
    }
});

describe('notification discovery after plugin activation failure', () => {
    it.each(['activation', 'readiness'] as const)('omits a sender after %s failure while retaining cold discovery', async (failure) => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-notification-availability-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-notification-availability-plugin-'));
        const activationMarker = join(pluginRoot, 'activation-count');
        let runtime: ResolvedExecutablePluginRuntimeRegistry | undefined;
        try {
            await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
            await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
                schemaVersion: 2, id: PLUGIN_ID, version: '1.0.0', displayName: 'Notification availability fixture',
                engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
                entrypoints: { daemon: './daemon.mjs' }, hostAccess: { required: [], optional: [] },
                contributes: { notificationChannels: [{
                    id: 'external', kind: 'plugin', title: 'External', configurable: true, defaultEnabled: true,
                }] },
            }));
            await writeFile(join(pluginRoot, 'daemon.mjs'), `
                import { appendFile } from 'node:fs/promises';
                export async function activate(api) {
                    await appendFile(${JSON.stringify(activationMarker)}, 'activated\\n');
                    ${failure === 'activation' ? "throw new Error('fixture activation failed');" : `
                    api.notifications.registerChannel('external', async request => ({
                        deliveryId: request.deliveryId, channelId: request.channelId,
                        status: 'accepted', evidence: 'provider',
                    }));`}
                }
            `);
            await seedCurrentLocalPathPluginFixture({ happyHomeDir, pluginRoot, pluginId: PLUGIN_ID, manifestVersion: '1.0.0' });
            const generationAuthority = await readCurrentCommittedPluginGenerations(resolvePluginStorePaths({ happyHomeDir }),
                { isolateInvalidInstalledGenerations: false });
            if (!generationAuthority?.generations.has(PLUGIN_ID)) throw new Error('Expected the admitted fixture generation');
            const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external', existingAgentIds: new Set(),
            }));
            runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes, generationAuthority });
            const owner = runtime.pluginNotifications;
            if (!owner) throw new Error('Expected the real notification owner');
            const settings = notificationSettingsFixture({ attentionDeliveryPolicyV1: { v: 1, events: { notify_me: { enabled: true } } } });
            const list = () => listActivityNotificationChannels({ settings, ...notificationCatalogFixture(settings), pluginNotifications: owner });

            // A null binding before demand is discoverable and must not activate the plugin.
            expect(await list()).toContainEqual(expect.objectContaining({ value: CHANNEL_ID, disabled: false }));
            await expect(access(activationMarker)).rejects.toMatchObject({ code: 'ENOENT' });
            const request = { channelId: CHANNEL_ID, title: 'Fixture', body: 'Notification availability' };
            expect(await owner.sendHostNotification(request)).toBe(failure === 'readiness');
            if (failure === 'readiness') {
                await runtime.recordPluginActivationFailure?.(PLUGIN_ID, 'fixture readiness failed');
            }
            expect(runtime.targetActivationFacts?.filter(fact => fact.pluginId === PLUGIN_ID))
                .toEqual([expect.objectContaining({ status: 'unavailable', bound: [] })]);

            // Notify me consumes the activation owner's failure, even though readChannel is null in both states.
            expect(await list()).not.toContainEqual(expect.objectContaining({ value: CHANNEL_ID }));
            expect(await owner.availableHostChannels()).toEqual([]);
            expect(await owner.sendHostNotification(request)).toBe(false);
            expect(await readFile(activationMarker, 'utf8')).toBe('activated\n');
        } finally {
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    });
});
