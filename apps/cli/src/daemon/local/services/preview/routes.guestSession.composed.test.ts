import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { DaemonLocalServicePreviewAdmissionResponseV1Schema, LocalServicePreviewResourceV1Schema, localServicePreviewDirectBindingV1,
    type LocalServicePreviewResourceV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { LOCAL_SERVICES_PREVIEW_ADMISSION_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { registerDaemonLocalServicePreviewSnapshotHandler } from '@/rpc/handlers/daemonLocalServicePreviewSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createLocalServiceInventoryRegistry } from '../inventory/registry';
import { normalizeLocalServiceScan } from '../inventory/scanner';
import { readProcessCensus } from '@/processes/census/processCensus';
import { createLocalServicePreviewRegistry, previewIdForInventoryEntry } from './registry';
import { createLocalServicePreviewRoutes } from './routes';

const MACHINE_ID = 'machine_1';
const attribution = { serverId: 'home-a', accountId: 'guest', machineId: MACHINE_ID, installationId: 'installation_1' };
const trackingKey = legacyPidSessionTrackingKey(4103);
type Start = Readonly<{ signedIn: boolean; managedTargetPlacement?: Readonly<{ managedId: string; workspaceRoot: string }> }>;

const startGuestSession = async ({ signedIn, ...respawn }: Start) => await writeSessionMarker({
    trackingKey, pid: 4103, happySessionId: 'guest-session', respawn: { version: 1, directory: process.cwd(), ...respawn },
    ...(signedIn ? { requesterWorkAttributionV1: attribution }
        : { scopedSessionRequester: { attribution, homeServerIdentityId: 'home-a' } }) });

/**
 * A guest opens a program that runs in their own Session on another person's Machine. Real: the
 * listener, its process facts, the inventory, the preview registry, the Session record, the preview
 * owner and the admission Home asks for. Replaced: Home's HTTP answer and its admission of the call.
 */
describe("opening a program found in a guest's own Session", () => {
    const servers: ReturnType<typeof createServer>[] = [];
    const programs: ChildProcess[] = [];
    afterEach(async () => {
        await removeSessionMarker(trackingKey);
        for (const program of programs.splice(0)) program.disconnect();
        await Promise.all(servers.splice(0).map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); })));
    });

    const setup = async () => {
        const program = spawn(process.execPath, ['-e', `
            const servers = [0, 1].map(() => require('node:http').createServer((_request, response) => response.end('BYTES')));
            Promise.all(servers.map(server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))))
                .then(ports => process.send(ports));
            process.on('disconnect', () => process.exit(0));
        `], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
        programs.push(program);
        const [[guestPort, ownerPort]] = await once(program, 'message') as [[number, number]];
        const pid = program.pid!;
        // Home answers over HTTP that the guest's Account is unchanged.
        const home = createServer((_request, response) => response.setHeader('content-type', 'application/json')
            .end(JSON.stringify(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }))));
        servers.push(home);
        home.listen(0, '127.0.0.1');
        await once(home, 'listening');
        const homeAddress = home.address();
        if (!homeAddress || typeof homeAddress === 'string') throw new Error('missing fixture Home');
        const serverHttpBaseUrl = `http://127.0.0.1:${homeAddress.port}`;
        const census = await readProcessCensus({ freshness: 'fresh', scope: 'all', pids: [pid], fields: [], includeAncestors: false });
        if (census.status !== 'ok') throw new Error('process census unavailable');
        const processStartTimeMs = census.rows.find(row => row.pid === pid)?.start.startTimeMs;
        const scanned = normalizeLocalServiceScan({ machineId: MACHINE_ID, now: Date.now(), previous: null, workspaces: [], ownership: [],
            listeners: [guestPort, ownerPort].map(port => ({ address: '127.0.0.1', port, protocol: 'tcp' as const, pid })),
            processes: new Map([[pid, { pid, processStartTimeMs, command: 'fixture' }]]) });
        const entries = scanned.entries.map(entry => ({ ...entry,
            endpoint: { scheme: 'http' as const, host: '127.0.0.1', port: entry.port, probeState: 'ready' as const, probedAt: Date.now() },
            provenance: { ...entry.provenance, session: { id: entry.port === guestPort ? 'guest-session' : 'owner-session' } } }));
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        inventoryRegistry.replaceSnapshot({ ...scanned, entries });
        const entryOf = (port: number) => entries.find(entry => entry.port === port)!.id;
        const published: { authorization: string | undefined; resource: LocalServicePreviewResourceV1 }[] = [];
        const removed: (string | undefined)[] = [];
        const registry = createLocalServicePreviewRegistry();
        const routes = createLocalServicePreviewRoutes({ machineId: MACHINE_ID, serverId: 'home-a', accountId: 'custodian', registry, inventoryRegistry,
            server: { token: 'custodian-token', serverBaseUrl: 'https://home.example.test', http: {
                async post(_url, body, options) {
                    const resource = LocalServicePreviewResourceV1Schema.parse(body);
                    published.push({ authorization: options.headers.Authorization, resource });
                    return { data: { resource, accessUrl: `https://${resource.previewId}.preview.example.test/?previewToken=one`, expiresAt: 61_000 } };
                },
                async delete(_url, options) { removed.push(options.headers.Authorization); return { data: { ok: true } }; },
            } } });
        const admissionOf = (actorAccountId: string) => ({ actorAccountId, custodianAccountId: 'custodian', machineId: MACHINE_ID,
            installationId: 'installation_1', role: 'use' as const, encryptionMode: 'plain' as const });
        const guestContext = async (): Promise<RpcHandlerContext> => {
            const token = `e30.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.fixture`;
            const credentials = { token, encryption: null };
            const isCurrent = async () => true;
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-root', binding: {
                accountId: 'guest', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
                serverIdentityId: 'home-a', machineId: MACHINE_ID, installationId: 'installation_1', admittedMachineRole: 'use',
                actionId: 'localServices.preview.openOrCreate', requestId: 'open', target: { kind: 'machine', machineId: MACHINE_ID },
                requestEnvelopeDigest: 'a'.repeat(43) } });
            const projected = await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId: 'home-a',
                bootstrap: { credentials, serverHttpBaseUrl, isCurrent, attribution } });
            if (!projected) throw new Error('Expected requester projection');
            const snapshot = createWithheldRequesterAccountSettings(credentials, 0);
            return { signal: new AbortController().signal, verifyMachineAdmissionCurrent: isCurrent, machineAdmission: admissionOf('guest'),
                callerInputAuthorization: rebindRequesterAccountActionContext(projected, projected, { authorization: projected, credentials, serverHttpBaseUrl, isCurrent,
                    savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl, isCurrent }),
                    accountSettingsContext: null, accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
                    resolveEncryption: async () => null, refreshAccountSettings: isCurrent, subscribeEnvironmentAccess: () => () => undefined,
                    retain: () => async () => undefined, dispose: async () => undefined }) };
        };
        const handlers = new Map<string, (payload: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
        const registrar: RpcHandlerRegistrar = { registerHandler(method, handler) {
            handlers.set(method, handler as (payload: unknown, context?: RpcHandlerContext) => Promise<unknown>);
        } };
        registerDaemonLocalServicePreviewSnapshotHandler(registrar, { machineId: MACHINE_ID, serverId: 'home-a', localServicesPreview: routes });
        /** What Home asks this Machine before it registers a preview for a person. */
        const admit = async (actorAccountId: string, inventoryEntryId = entryOf(guestPort), sessionId = 'guest-session') =>
            DaemonLocalServicePreviewAdmissionResponseV1Schema.parse(await handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_ADMISSION)!(
                { v: 1, kind: 'read', target: { kind: 'inventory_entry', inventoryEntryId, machineId: MACHINE_ID, sessionId } },
                { signal: new AbortController().signal, authorization: LOCAL_SERVICES_PREVIEW_ADMISSION_SERVER_ORIGIN,
                    machineAdmission: admissionOf(actorAccountId), verifyMachineAdmissionCurrent: async () => true }));
        const open = async (request: Readonly<{ inventoryEntryId?: string; launchTargetId?: string; sessionId?: string }>) =>
            await routes.openOrCreate({ machineId: MACHINE_ID, ...request }, undefined, await guestContext());
        return { routes, registry, open, admit, published, removed, guestContext, guestPort, guestEntry: entryOf(guestPort), ownerEntry: entryOf(ownerPort) };
    };

    it.each([true, false])('publishes it as the guest for as long as that Session runs (signed in there: %s)', async (signedIn) => {
        await startGuestSession({ signedIn });
        const { routes, registry, open, admit, published, removed, guestContext, guestPort, guestEntry } = await setup();
        const opened = await open({ inventoryEntryId: guestEntry, sessionId: 'guest-session' });
        const previewId = previewIdForInventoryEntry('guest', MACHINE_ID, 'guest-session', guestEntry);
        expect(opened).toMatchObject({ ok: true, response: { status: 'created', preview: { previewId, accessUrl: expect.stringContaining('previewToken=one'),
            resource: { owner: { kind: 'session', id: 'guest-session' }, inventoryEntryId: guestEntry,
                target: { scheme: 'http', host: '127.0.0.1', port: guestPort } } }, snapshot: { resources: [{ previewId }] } } });
        expect(published).toHaveLength(1);
        expect(published[0]!.authorization).not.toContain('custodian-token');
        // The guest's access stays in their own answer; the Machine's shared record keeps the row without it.
        expect(registry.previewsById.get(previewId)).toMatchObject({ accessUrl: null, expiresAt: null });

        const binding = localServicePreviewDirectBindingV1(published[0]!.resource);
        expect((await routes.resolveApplication(binding)).target.port).toBe(guestPort);
        expect(await admit('guest')).toMatchObject({ kind: 'admitted', instanceId: previewId, starterAccountId: 'guest' });
        expect(await admit('someone-else')).toMatchObject({ kind: 'refused' });
        expect(await admit('custodian')).toMatchObject({ kind: 'refused' });

        await removeSessionMarker(trackingKey);
        await expect(routes.resolveApplication(binding)).rejects.toThrow('preview_target_unresolved');
        expect(await admit('guest')).toMatchObject({ kind: 'refused' });
        await startGuestSession({ signedIn });
        expect((await routes.resolveApplication(binding)).target.port).toBe(guestPort);

        expect(await routes.revoke({ machineId: MACHINE_ID, previewId }, await guestContext())).toMatchObject({ ok: true, response: { revoked: true } });
        expect(removed).toHaveLength(1);
        expect(removed[0]).not.toContain('custodian-token');
    });

    it('refuses every program outside a Session that runs here for that guest', async () => {
        const { routes, open, published, guestContext, guestEntry, ownerEntry } = await setup();
        const refused = { ok: false, reasonCode: 'unknown_inventory_entry' };
        // The Session has ended, or never ran here.
        expect(await open({ inventoryEntryId: guestEntry, sessionId: 'guest-session' })).toEqual(refused);
        await startGuestSession({ signedIn: true });
        expect(await open({ inventoryEntryId: ownerEntry, sessionId: 'guest-session' })).toEqual(refused);
        expect(await open({ inventoryEntryId: ownerEntry, sessionId: 'owner-session' })).toEqual(refused);
        expect(await open({ inventoryEntryId: guestEntry })).toEqual(refused);
        await startGuestSession({ signedIn: true, managedTargetPlacement: { managedId: 'managed-1', workspaceRoot: '/workspace' } });
        expect(await open({ inventoryEntryId: guestEntry, sessionId: 'guest-session' })).toEqual(refused);
        expect(published).toEqual([]);

        // A preview the Machine's owner opened stays theirs, by whatever name it is asked for.
        const owned = await routes.openOrCreate({ machineId: MACHINE_ID, inventoryEntryId: ownerEntry, sessionId: 'owner-session' });
        if (!owned.ok) throw new Error(owned.reasonCode);
        const { previewId } = owned.response.preview;
        expect((await routes.getSnapshot(await guestContext())).resources).toEqual([]);
        expect(await open({ launchTargetId: previewId, sessionId: 'owner-session' })).toMatchObject({ ok: false });
        expect(await routes.revoke({ machineId: MACHINE_ID, previewId }, await guestContext())).toMatchObject({ ok: false });
    });
});
