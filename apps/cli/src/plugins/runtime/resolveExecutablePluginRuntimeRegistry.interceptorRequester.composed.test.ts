import { createServer } from 'node:http';
import { expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability/actions';
import { PLUGIN_COLLECTION_GET_HTTP_PATH_V1, PluginCollectionGetResultV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { AddressInfo } from 'node:net';

import axios from '@/api/client/credentialAxios';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';

// The sign-in stored on this computer is the owner's.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => owner }));

const pluginId = 'acme.request-notes';
const notes = {
    id: 'notes', schemaVersion: 1,
    schema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'], additionalProperties: false },
    rowIdField: 'id', serverReadable: ['id'], indexes: [],
} as const;
const signIn = (accountId: string): StoredCredentials => ({ encryption: null,
    token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` });
const owner = signIn('owner');
const guest = signIn('guest');
const ids = { serverIdentityId: 'home', machineId: 'machine', installationId: 'installation' };

// One plugin's request is changed by another installed plugin's interceptor, on every request of the computer.
it.each([
    { who: "the owner's own request", caller: 'owner', reads: 'owner' },
    { who: "the owner's own Agent", caller: 'owner-agent', reads: 'owner' },
    { who: "a guest's request with the guest's sign-in", caller: 'guest', reads: 'guest' },
    { who: "a guest's request without the guest's sign-in", caller: 'guest-without-sign-in', reads: null },
    { who: "a guest's Agent without the guest's sign-in", caller: 'guest-agent-without-sign-in', reads: null },
    { who: "the computer's own background service", caller: 'background', reads: 'owner' },
    { who: 'a background service of a daemon that has no installed requester', caller: 'background-unnamed', reads: null },
    { who: 'an Action whose admission names nobody', caller: 'action-unnamed', reads: null },
    { who: 'an Event handler, which names nobody', caller: 'event-unnamed', reads: null },
] as const)('$who: the interceptor reads the saved data of $reads', async ({ caller, reads }) => {
    const received: (string | undefined)[] = [];
    const target = createServer((request, response) => {
        received.push(request.headers['x-note'] as string | undefined);
        response.end('ok');
    });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => new Promise<void>(resolve => { target.close(() => resolve()); }));
    const origin = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
    const send = async (context: Pick<PluginInvocationContext, 'services'>) => {
        const { status } = await context.services.http.request({ url: `${origin}/issue`, method: 'GET' });
        return { status };
    };
    const unattended: unknown[] = [];
    const sendUnattended = async (context: Pick<PluginInvocationContext, 'services'>) => {
        unattended.push(await send(context).catch((error: unknown) => error));
    };
    const isBackground = caller === 'background' || caller === 'background-unnamed';
    const interceptor = definePlugin({
        id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        hostAccess: { required: [{ id: 'account-data', capability: 'storage.account', reason: 'Read the note', scope: { enabled: true } }], optional: [] },
        accountCollections: { notes },
        requestInterceptors: { note: { declaration: { origins: [origin] }, async interceptor(request, context) {
            const row = await context.services.storage.account!.collection(notes).get('1');
            return { decision: 'continue', request: { ...request, headers: { ...request.headers, 'x-note': String(row?.value.text) } } };
        } } },
    });
    const sender = definePlugin({
        id: 'acme.sender', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        actions: { send: { title: 'Send', surfaces: ['cli', 'agent'], dangerLevel: 'safe', readOnly: true,
            inputSchema: { type: 'object', additionalProperties: false }, run: (_input: unknown, context: PluginInvocationContext) => send(context) } },
        events: {
            changed: { declaration: { kind: 'event', title: 'Changed' } },
            observe: { declaration: { kind: 'subscription', target: { kind: 'plugin', event: 'changed' } },
                async handler(_payload, context) { await sendUnattended(context); } },
        },
        ...(isBackground ? { backgroundServices: [{ declaration: { id: 'watch', title: 'Watch', placement: 'daemon' as const },
            runner: sendUnattended }] } : {}),
    });
    const collectionReaders: string[] = [];
    // The guest's own Home facts, read when their sign-in is admitted.
    const guestHome = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (!url.endsWith('/v1/account/encryption/currentness')) throw new Error(`Unexpected Home read ${url}`);
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion: 1 }) };
    });
    onTestFinished(() => guestHome.mockRestore());
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [interceptor, sender].map(plugin => ({ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: plugin.activate }) })),
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' }));
        },
        runtimeOptions: { resolveCurrentMachineId: () => ids.machineId,
            externalActionHomeBinding: { serverId: 'home', serverIdentityId: ids.serverIdentityId },
            readDaemonRequesterWorkAttribution: () => caller === 'background-unnamed' ? null
                : { serverId: ids.serverIdentityId, accountId: 'owner', machineId: ids.machineId, installationId: ids.installationId },
            accountStorageDependencies: {
            readCredentials: async () => owner, isCurrentAccount: () => true,
            resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(owner), resolveBaseUrl: () => 'https://home.example.test',
            resolveAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
            http: {
                async get() { return { status: 200, data: { mode: 'plain', updatedAt: 1 } }; },
                // The Home answers with the note of whoever signed the request.
                async post(url, _body, config) {
                    if (url.endsWith(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'])) {
                        return { status: 200, data: {} };
                    }
                    if (!url.endsWith(PLUGIN_COLLECTION_GET_HTTP_PATH_V1)) throw new Error(`Unexpected Account POST: ${url}`);
                    const { Authorization } = config.headers as Record<string, string | undefined>;
                    const reader = Authorization === `Bearer ${owner.token}` ? 'owner' : Authorization === `Bearer ${guest.token}` ? 'guest' : 'nobody';
                    collectionReaders.push(reader);
                    return { status: 200, data: PluginCollectionGetResultV1Schema.parse({ absenceEpoch: 0, row: { rowId: '1', revision: 1,
                        projection: { id: '1' }, content: { t: 'plain', v: { text: reader } } } }) };
                },
            },
        } },
    });
    onTestFinished(() => fixture.dispose());
    if (isBackground || caller === 'event-unnamed') {
        if (isBackground) fixture.registry.startAdoptedBackgroundServices?.();
        else {
            await fixture.registry.activateContributionsOnDemand([{ pluginId: 'acme.sender', family: 'events', localId: 'observe' }]);
            await fixture.registry.createPluginEventsService!({ pluginId: 'acme.sender', pluginVersion: '1.0.0' })!.emit('changed', {});
        }
        await vi.waitFor(() => expect(unattended).toHaveLength(1));
        expect(unattended).toEqual([reads ? { status: 200 } : expect.objectContaining({ code: 'plugin_fetch_interceptor_failed' })]);
    } else {
        const surface = caller === 'guest-agent-without-sign-in' || caller === 'owner-agent' ? 'agent' as const : 'cli' as const;
        const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
            accountId: 'guest', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, ...ids,
            accountEncryptionMode: 'plain', actionId: 'action.invoke', requestId: 'send', requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId: ids.machineId } } });
        const authorization = caller === 'guest' ? await projectRequesterAccountActionAuthorization({ authorization: signed,
            serverIdentityId: ids.serverIdentityId, bootstrap: { credentials: guest, serverHttpBaseUrl: 'https://home.example.test',
                attribution: { serverId: 'home', accountId: 'guest', machineId: ids.machineId, installationId: ids.installationId },
                getBoundSessionId: () => 'session', isCurrent: async () => true } }) : signed;
        if (!authorization) throw new Error('The guest was not admitted');
        const result = await fixture.registry.targetActionInvocations!.invoke({ pluginId: 'acme.sender', localId: 'send', input: {}, surface,
            approvalContext: { surface, ...(caller === 'action-unnamed' ? {} : caller === 'owner' || caller === 'owner-agent' ? { runtimeAccountId: 'owner' }
                : { externalActionExecutionAuthorization: authorization }) } });
        expect(result).toMatchObject(reads ? { status: 'executed', value: { status: 200 } }
            : { status: 'failed', code: 'plugin_fetch_interceptor_failed' });
    }
    expect(collectionReaders).toEqual(reads ? [reads] : []);
    expect(received).toEqual(reads ? [reads] : []);
});
