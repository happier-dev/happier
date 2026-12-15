import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { LocalServicePublicExposureV1, LocalServicePublicPreviewSnapshotV1 } from '@happier-dev/protocol';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createDeferred } from '@/testkit/async/deferred';

import { createLocalServicePublicPreviewServerRoutes, LocalServicePublicPreviewCreateRefusal } from './routes';
import { getTemporaryRelayAccessOffer, openTemporaryRelayAccess } from '@happier-dev/cli-common/relayAccess';
import { DaemonLocalServicePublicPreviewCreateRequestV1Schema, DaemonLocalServicePublicPreviewStatusResponseV1Schema } from '@happier-dev/protocol/local/services/public/v1';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

const exposure: LocalServicePublicExposureV1 = {
    exposureId: 'public_preview_1',
    previewId: 'preview_1',
    sessionId: 'session_1',
    machineId: 'machine_1',
    mode: 'secret_link',
    state: 'active',
    publicUrl: 'https://preview.happier.test/v1/local-services/public/public_preview_1?publicToken=token_1',
    issuedAt: 1_000,
    expiresAt: 61_000,
    auditEventIds: ['audit_create_1'],
    rateLimitProfileId: 'default',
};

const snapshot: LocalServicePublicPreviewSnapshotV1 = {
    v: 1,
    machineId: 'machine_1',
    sessionId: 'session_1',
    previewId: 'preview_1',
    generatedAt: 2_000,
    refreshState: 'idle',
    policy: {
        enabled: true,
        allowedModes: ['secret_link'],
        maxTtlMs: 60_000,
        dnsTlsRequired: false,
        auditRequired: true,
        rateLimitProfileIds: [],
    },
    exposures: [exposure],
    diagnostics: [],
};

describe('createLocalServicePublicPreviewServerRoutes', () => {
    it.skipIf(process.platform === 'win32')('publishes the stopped Quick Tunnel and closes its loopback origin on connector exit', async () => {
        const fixture = await mkdtemp(join(tmpdir(), 'happier-quick-tunnel-exit-'));
        const connector = join(fixture, 'connector');
        const exitFile = join(fixture, 'exit');
        const lifetime = new AbortController();
        const server = createServer((_request, response) => response.end('quick-tunnel-fixture'));
        let closePromise: Promise<void> | undefined;
        const close = () => closePromise ??= new Promise<void>(resolve => server.close(() => resolve()));
        let connectorSettled: Promise<unknown> | undefined;
        const publishStopped = vi.fn();
        try {
            await writeFile(connector, `#!/bin/sh
set -eu
printf '%s\n' 'INF | https://process-exit.trycloudflare.com |' >&2
printf '%s\n' 'INF Registered tunnel connection connIndex=0 protocol=quic' >&2
while [ ! -f "\${0%/*}/exit" ]; do sleep 0.02; done
exit 7
`, { mode: 0o700 });
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Expected the loopback preview address');
            const url = `http://127.0.0.1:${address.port}`;
            const routes = createLocalServicePublicPreviewServerRoutes({ token: 'fixture-token', accountId: 'owner',
                homeEnabled: () => false, temporary: {
                    machineId: exposure.machineId, signal: lifetime.signal, isEnabled: provider => provider === 'cloudflareQuick',
                    inspect: async () => ({ kind: 'available' }),
                    acquire: async () => ({ url, signal: lifetime.signal, close }),
                    async open(id, origin, signal) {
                        const opened = await openTemporaryRelayAccess({ provider: { kind: 'builtin', id }, origin, signal,
                            ctx: { env: process.env,
                                resolveCloudflared: async () => ({ ok: true, executablePath: connector }) } });
                        if (opened.kind === 'ready') connectorSettled = opened.handle.settled;
                        return opened;
                    },
                    publishStopped,
                },
            });
            const binding = { machineId: exposure.machineId, sessionId: exposure.sessionId, previewId: exposure.previewId };
            const created = await routes.createExposure({ ...binding, temporaryProvider: 'cloudflareQuick', mode: 'public',
                ttlMs: 60_000, confirmation: { acknowledged: true } });
            expect(created.exposure.state).toBe('active');
            const served = await fetch(url, { headers: { connection: 'close' } });
            expect(await served.text()).toBe('quick-tunnel-fixture');
            const closed = once(server, 'close');
            await writeFile(exitFile, '');
            await expect(connectorSettled).resolves.toMatchObject({ reason: 'connector_exited', exitCode: 7 });
            await closed;
            expect(publishStopped).toHaveBeenCalledExactlyOnceWith({
                actorAccountId: 'owner',
                previewId: binding.previewId,
                exposureId: created.exposure.exposureId,
            });
            expect((await routes.getStatus(binding)).exposures).toEqual([
                expect.objectContaining({ state: 'stopped', stopReason: 'connector_exited' }),
            ]);
            expect(routes.readNativeRoutes?.('owner')).toEqual([]);
            await expect(routes.copyUrl({ ...binding, exposureId: created.exposure.exposureId })).rejects.toThrow();
            await expect(fetch(url)).rejects.toThrow();
        } finally {
            lifetime.abort();
            await connectorSettled;
            await close();
            await rm(fixture, { recursive: true, force: true });
        }
    });

    it('opens an explicitly selected temporary route against the admitted preview and settles on connector exit', async () => {
        const origin = new AbortController();
        const { promise: settled, resolve: settle } = createDeferred<{ reason: 'connector_exited' }>();
        const close = vi.fn(async () => {});
        const acquire = vi.fn(async () => ({ url: 'http://127.0.0.1:39101', signal: origin.signal, close }));
        const open = vi.fn(async () => ({ kind: 'ready' as const, handle: {
            route: { url: 'https://fixture.trycloudflare.com', audience: 'public' as const, testOnly: true },
            settled, stop: async () => ({ reason: 'stopped_by_request' as const }),
        } }));
        const post = vi.fn(async () => { throw new Error('Unexpected Home HTTP request'); });
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'fixture-token', accountId: 'account_owner', homeEnabled: () => false,
            http: { post, async delete() { throw new Error('Unexpected revoke'); } },
            temporary: { machineId: exposure.machineId, signal: origin.signal, isEnabled: provider => provider === 'cloudflareQuick',
                describe: id => getTemporaryRelayAccessOffer({ kind: 'builtin', id }),
                acquire, open, inspect: async () => ({ kind: 'available' }), now: () => 5_000 },
        });
        const binding = { machineId: exposure.machineId, sessionId: exposure.sessionId, previewId: exposure.previewId };
        const available = DaemonLocalServicePublicPreviewStatusResponseV1Schema.parse({
            protocolVersion: 1, snapshot: await routes.getStatus(binding),
        });
        expect(available.snapshot.temporaryOffers).toEqual([
            { provider: 'cloudflareQuick', audience: 'public', testOnly: true, availability: 'available' },
        ]);
        const created = await routes.createExposure({ ...binding, temporaryProvider: 'cloudflareQuick', mode: 'public', ttlMs: 60_000,
            confirmation: { acknowledged: true } });
        expect(created.exposure).toMatchObject({ publicUrl: 'https://fixture.trycloudflare.com', state: 'active',
            temporaryRoute: { provider: 'cloudflareQuick', audience: 'public', testOnly: true } });
        expect(acquire).toHaveBeenCalledWith(expect.objectContaining({ ...binding, temporaryProvider: 'cloudflareQuick' }), undefined);
        expect(open).toHaveBeenCalledWith('cloudflareQuick', expect.objectContaining({ url: 'http://127.0.0.1:39101' }), undefined);
        expect(routes.readNativeRoutes?.('account_owner')).toEqual([{ kind: 'visible', audience: 'public',
            target: { ...binding, exposureId: created.exposure.exposureId },
        }]);
        expect(routes.readNativeRoutes?.('account_other')).toEqual([{ kind: 'restricted' }]);
        settle({ reason: 'connector_exited' });
        const state = await routes.getStatus(binding);
        expect(state.exposures).toEqual([expect.objectContaining({ state: 'stopped', stopReason: 'connector_exited' })]);
        expect(routes.readNativeRoutes?.('account_owner')).toEqual([]);
        await expect(routes.copyUrl({ ...binding, exposureId: created.exposure.exposureId })).rejects.toThrow();
        expect(close).toHaveBeenCalledOnce();
        expect(post).not.toHaveBeenCalled();
    });

    it.each(['session', 'managed_service'] as const)('forwards selected people through the strict HTTP create contract (%s)', async binding => {
        const audience = [{ kind: 'account' as const, accountId: 'recipient_1' },
            { kind: 'team' as const, teamId: 'team_1' },
            { kind: 'group' as const, teamId: 'team_1', groupId: 'group_1' }];
        const peopleExposure: LocalServicePublicExposureV1 = { ...exposure, mode: 'people', audience,
            ...(binding === 'managed_service' ? { sessionId: undefined, serviceTarget: { kind: 'managed_service',
                machineId: exposure.machineId, managedServiceId: 'instance_1', cwd: '/workspace/app',
                declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest', name: 'web' } } } } : {}) };
        const peopleSnapshot = { ...snapshot, sessionId: peopleExposure.sessionId, exposures: [peopleExposure] };
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'token_1', serverBaseUrl: 'https://home.example.test', http: {
            async post(url, body) {
                if (url.endsWith('/status')) return { data: { protocolVersion: 1, snapshot: peopleSnapshot } };
                // The remote server uses this strict schema; missing people are rejected,
                // rather than replaced by a successful canned HTTP response.
                const request = DaemonLocalServicePublicPreviewCreateRequestV1Schema.parse(body);
                return { data: { exposure: { ...peopleExposure, audience: request.audience }, snapshot: peopleSnapshot } };
            }, async delete() { throw new Error('Unexpected revoke'); },
        } });
        await expect(routes.createExposure({ machineId: peopleExposure.machineId, sessionId: peopleExposure.sessionId,
            ...(peopleExposure.serviceTarget ? { serviceTarget: peopleExposure.serviceTarget } : {}), previewId: peopleExposure.previewId,
            mode: 'people', audience, ttlMs: 60_000, rateLimitProfileId: 'default', confirmation: { acknowledged: true } }))
            .resolves.toMatchObject({ exposure: { mode: 'people', audience }, snapshot: { exposures: [{ audience }] } });
    });
    it('retains the positive create-refusal phase and code', async () => {
        const refusal = { isAxiosError: true, response: { status: 503,
            data: { error: 'public_preview_unavailable', reasonCode: 'audit_sink_unavailable' } } };
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'token_1', http: {
            async post() { throw refusal; }, async delete() { return { data: {} }; },
        } });
        let caught: unknown;
        try { await routes.createExposure({ machineId: exposure.machineId, sessionId: exposure.sessionId,
            previewId: exposure.previewId, mode: 'secret_link', ttlMs: 60_000 }); } catch (error) { caught = error; }
        expect(caught).toMatchObject({ rpcErrorCode: 'audit_sink_unavailable' });
        expect(caught instanceof LocalServicePublicPreviewCreateRefusal).toBe(true);
    });
    // NEON-A #3 keeps the minted link as the result while removing the confirming HTTP read.
    it.each([
        ['absent', undefined],
        ['malformed', ''],
        ['foreign binding', { ...snapshot, machineId: 'another_machine',
            exposures: [{ ...exposure, machineId: 'another_machine' }] }],
    ] as const)('reports the created link without optional mutation snapshot context (%s)', async (_label, returnedSnapshot) => {
        const post = vi.fn(async () => ({ data: { exposure, snapshot: returnedSnapshot } }));
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'token_1', http: {
            post, async delete() { throw new Error('Unexpected revoke'); },
        } });
        const result = await routes.createExposure({ machineId: exposure.machineId, sessionId: exposure.sessionId,
            previewId: exposure.previewId, mode: 'secret_link', ttlMs: 60_000, confirmation: { acknowledged: true } });
        expect(result).toEqual({ protocolVersion: 1, exposure });
        expect(post).toHaveBeenCalledTimes(1);
    });
    // SEC-BATCH-1120E Part B, SV-C17 narrows noncreate disclosures while preserving create policy refusals.
    it.each(['status', 'create', 'revoke', 'copy'] as const)('keeps disabled policy detail on create and a generic refusal on other controls (%s)', async operation => {
        const refusal = { isAxiosError: true, response: { status: 403,
            data: { error: 'public_preview_denied', reasonCode: 'public_preview_disabled' } } };
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'token_1', http: {
            async post() { throw refusal; },
            async delete() { throw refusal; },
        } });
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {} });
        const binding = { machineId: 'machine_1', sessionId: 'session_1', previewId: 'preview_1', exposureId: 'public_preview_1' };
        rpc.registerHandler('public-status', async () => operation === 'status' ? routes.getStatus({ machineId: 'machine_1' })
            : operation === 'create' ? routes.createExposure({ machineId: binding.machineId, sessionId: binding.sessionId,
                previewId: binding.previewId, mode: 'secret_link', ttlMs: 60_000 })
                : operation === 'revoke' ? routes.revokeExposure(binding) : routes.copyUrl(binding));
        await expect(rpc.handleRequest({ method: 'machine:public-status', params: {} })).resolves.toMatchObject({
            errorCode: operation === 'create' ? 'public_preview_disabled' : RPC_ERROR_CODES.FORBIDDEN,
            error: operation === 'create' ? 'public_preview_disabled' : 'public_preview_denied',
        });
    });

    // SEC-BATCH-1120E Part B, SV-C17: only these control failure causes may reach the requester.
    it.each([
        { status: 404, data: { error: 'public_preview_not_found', reasonCode: 'exposure_not_found' } },
        { status: 403, data: { error: 'public_preview_denied', reasonCode: 'audit_sink_unavailable' } },
        { status: 503, data: { error: 'public_preview_unavailable', reasonCode: 'audit_sink_unavailable' } },
    ])('preserves the approved public control cause through RPC: $data.reasonCode ($status)', async ({ status, data }) => {
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'token_1', http: {
            async post() { throw { isAxiosError: true, response: { status, data } }; },
            async delete() { throw { isAxiosError: true, response: { status, data } }; },
        } });
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {} });
        const binding = { machineId: 'machine_1', sessionId: 'session_1', previewId: 'preview_1', exposureId: 'public_preview_1' };
        rpc.registerHandler('public-control', async () => status === 404 ? routes.revokeExposure(binding) : routes.getStatus(binding));
        await expect(rpc.handleRequest({ method: 'machine:public-control', params: {} })).resolves.toMatchObject({
            errorCode: data.reasonCode, error: data.reasonCode,
        });
    });

    it.each(['session_not_authorized', 'preview_binding_mismatch', 'exposure_binding_mismatch', 'machine_not_authorized'] as const)(
        'does not disclose %s to a public control requester', async reasonCode => {
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'token_1', http: {
            async post() { throw { isAxiosError: true, response: { status: 403,
                data: { error: 'public_preview_denied', reasonCode } } }; },
            async delete() { throw { isAxiosError: true, response: { status: 403,
                data: { error: 'public_preview_denied', reasonCode } } }; },
        } });
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {} });
        const binding = { machineId: 'machine_1', sessionId: 'session_1', previewId: 'preview_1', exposureId: 'public_preview_1' };
        rpc.registerHandler('public-status', async () => routes.getStatus(binding));
        rpc.registerHandler('public-create', async () => routes.createExposure({ ...binding, mode: 'secret_link', ttlMs: 60_000 }));
        rpc.registerHandler('public-revoke', async () => routes.revokeExposure(binding));
        for (const method of ['public-status', 'public-create', 'public-revoke']) {
            const response = await rpc.handleRequest({ method: `machine:${method}`, params: {} });
            expect(response).toMatchObject({
                errorCode: RPC_ERROR_CODES.FORBIDDEN, error: 'public_preview_denied',
            });
            expect(JSON.stringify(response)).not.toContain(reasonCode);
        }
    });

    it('does not mislabel an untyped missing endpoint as feature disabled', async () => {
        const error = { isAxiosError: true, response: { status: 404, data: { error: 'not_found' } } };
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'token_1', http: {
            async post() { throw error; }, async delete() { return { data: {} }; },
        } });
        await expect(routes.getStatus({ machineId: 'machine_1' })).rejects.toBe(error);
    });
    it('refuses foreign Machine actors before reading or mutating with the custodian credential', async () => {
        let httpReached = false;
        const input = { accountId: 'custodian', token: 'custodian-token', serverBaseUrl: 'https://home.example.test', http: {
            async post() { httpReached = true; return { data: { protocolVersion: 1, snapshot } }; },
            async delete() { httpReached = true; return { data: { ok: true } }; },
        } };
        const routes = createLocalServicePublicPreviewServerRoutes(input);
        const context: RpcHandlerContext = { signal: new AbortController().signal, machineAdmission: {
            actorAccountId: 'foreign-viewer', custodianAccountId: 'custodian', machineId: exposure.machineId,
            installationId: 'installation-1', role: 'use', encryptionMode: 'plain' } };
        await expect(routes.getStatus({ machineId: exposure.machineId, sessionId: exposure.sessionId }, context))
            .rejects.toThrow('requester_credentials_unavailable');
        await expect(routes.copyUrl({ machineId: exposure.machineId, sessionId: exposure.sessionId,
            previewId: exposure.previewId, exposureId: exposure.exposureId }, context)).rejects.toThrow('requester_credentials_unavailable');
        await expect(routes.revokeExposure({ machineId: exposure.machineId, sessionId: exposure.sessionId,
            previewId: exposure.previewId, exposureId: exposure.exposureId }, context)).rejects.toThrow('requester_credentials_unavailable');
        expect(httpReached).toBe(false);
        const ownContext: RpcHandlerContext = { ...context,
            machineAdmission: { ...context.machineAdmission!, actorAccountId: 'custodian' },
            verifyMachineAdmissionCurrent: async () => true };
        await expect(routes.getStatus({ machineId: exposure.machineId, sessionId: exposure.sessionId }, ownContext))
            .resolves.toEqual(snapshot);
        httpReached = false;
        await expect(routes.getStatus({ machineId: exposure.machineId, sessionId: exposure.sessionId },
            { ...ownContext, verifyMachineAdmissionCurrent: async () => false }))
            .resolves.toEqual(snapshot);
        expect(httpReached).toBe(true);
        httpReached = false;
        const cancelled = new AbortController();
        cancelled.abort();
        await expect(routes.getStatus({ machineId: exposure.machineId, sessionId: exposure.sessionId },
            { ...ownContext, signal: cancelled.signal })).rejects.toThrow('requester_credentials_unavailable');
        await expect(routes.revokeExposure({ machineId: exposure.machineId, sessionId: exposure.sessionId,
            previewId: exposure.previewId, exposureId: exposure.exposureId },
        { ...ownContext, verifyMachineAdmissionCurrent: async () => false }))
            .rejects.toThrow('requester_credentials_unavailable');
        expect(httpReached).toBe(false);
    });
    it('transports the actual sessionless service binding and copies only its server-returned public URL', async () => {
        const serviceTarget = { kind: 'managed_service' as const, machineId: exposure.machineId, managedServiceId: 'instance_1', cwd: '/workspace/app',
            declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest' as const, name: 'web' } } };
        const nativeExposure = { ...exposure, sessionId: undefined, serviceTarget };
        const nativeSnapshot = { ...snapshot, sessionId: undefined, exposures: [nativeExposure] };
        let responseExposure = nativeExposure;
        const routes = createLocalServicePublicPreviewServerRoutes({ token: 'token_1', serverBaseUrl: 'https://app.happier.test', http: {
            async post(url, body) {
                if (url.endsWith('/status')) return { data: { protocolVersion: 1, snapshot: nativeSnapshot } };
                // The HTTP peer enforces the real wire schema, not an internal daemon implementation.
                DaemonLocalServicePublicPreviewCreateRequestV1Schema.parse(body);
                return { data: { exposure: responseExposure } };
            }, async delete() { return { data: { ok: true } }; },
        } });
        const request = { machineId: nativeExposure.machineId, previewId: nativeExposure.previewId, serviceTarget,
            mode: 'secret_link' as const, ttlMs: 60_000, confirmation: { acknowledged: true as const } };
        await expect(routes.createExposure(request)).resolves.toMatchObject({ exposure: nativeExposure });
        await expect(routes.copyUrl({ machineId: request.machineId, previewId: request.previewId,
            serviceTarget, exposureId: nativeExposure.exposureId })).resolves.toMatchObject({ publicUrl: nativeExposure.publicUrl, serviceTarget });
        responseExposure = { ...nativeExposure, serviceTarget: { ...serviceTarget, managedServiceId: 'another_instance' } };
        await expect(routes.createExposure(request)).rejects.toThrow('local_services_public_preview_binding_mismatch');
    });
    it('loads status through the authenticated server status route', async () => {
        const post = vi.fn(async () => ({
            data: {
                protocolVersion: 1,
                snapshot,
            },
        }));
        const routes = createLocalServicePublicPreviewServerRoutes({
            token: 'token_1',
            serverBaseUrl: 'https://app.happier.test',
            http: {
                post,
                delete: vi.fn(),
            },
        });

        await expect(routes.getStatus({
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
        })).resolves.toEqual(snapshot);

        expect(post).toHaveBeenCalledWith(
            'https://app.happier.test/v1/local-services/public/status',
            {
                machineId: 'machine_1',
                sessionId: 'session_1',
                previewId: 'preview_1',
            },
            {
                headers: {
                    Authorization: 'Bearer token_1',
                    ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                },
            },
        );
    });
    it.each([false, true])('uses one custody admission for a Home status read (cancelled in flight: %s)', async (cancelled) => {
        const lifetime = new AbortController();
        const cancelReason = new DOMException('Status read cancelled', 'AbortError');
        let custodyReads = 0;
        const context: RpcHandlerContext = {
            signal: lifetime.signal,
            machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: exposure.machineId,
                installationId: 'installation-1', role: 'use', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
            // Count accesses to the host's retained authorization at the ingress boundary.
            get callerInputAuthorization() { custodyReads += 1; return undefined; },
        };
        const homeReads = vi.fn(async () => {
            if (cancelled) lifetime.abort(cancelReason);
            return { data: { protocolVersion: 1, snapshot } };
        });
        const routes = createLocalServicePublicPreviewServerRoutes({
            accountId: 'owner', token: 'owner-token', serverBaseUrl: 'https://home.example.test',
            http: { post: homeReads, delete: vi.fn() },
        });
        const status = routes.getStatus({ machineId: exposure.machineId, sessionId: exposure.sessionId }, context);
        if (cancelled) {
            await expect(status).rejects.toBe(cancelReason);
        } else {
            await expect(status).resolves.toEqual(snapshot);
        }
        expect(homeReads).toHaveBeenCalledOnce();
        expect(custodyReads).toBe(1);
    });

    it('creates, copies, and revokes bound exposures with one HTTP request per mutation', async () => {
        const revokedExposure: LocalServicePublicExposureV1 = {
            ...exposure,
            state: 'revoked',
            revokedAt: 3_000,
            auditEventIds: ['audit_create_1', 'audit_revoke_1'],
        };
        const post = vi.fn(async (url: string) => {
            if (url.endsWith('/status')) {
                return {
                    data: {
                        protocolVersion: 1,
                        snapshot,
                    },
                };
            }
            return { data: { exposure, snapshot } };
        });
        const deleteRequest = vi.fn(async () => ({ data: { ok: true, snapshot: { ...snapshot, exposures: [revokedExposure] } } }));
        const routes = createLocalServicePublicPreviewServerRoutes({
            token: 'token_1',
            serverBaseUrl: 'https://app.happier.test/',
            http: {
                post,
                delete: deleteRequest,
            },
        });

        await expect(routes.createExposure({
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
            mode: 'secret_link',
            ttlMs: 60_000,
            rateLimitProfileId: 'default',
            confirmation: { acknowledged: true },
        })).resolves.toEqual({
            protocolVersion: 1,
            exposure,
            snapshot,
        });
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith(
            'https://app.happier.test/v1/local-services/public',
            {
                machineId: 'machine_1',
                sessionId: 'session_1',
                previewId: 'preview_1',
                mode: 'secret_link',
                ttlMs: 60_000,
                rateLimitProfileId: 'default',
                confirmation: { acknowledged: true },
            },
            {
                headers: {
                    Authorization: 'Bearer token_1',
                    ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                },
            },
        );

        await expect(routes.copyUrl({
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
            exposureId: 'public_preview_1',
        })).resolves.toEqual({
            protocolVersion: 1,
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
            exposureId: 'public_preview_1',
            publicUrl: exposure.publicUrl,
        });
        expect(post).toHaveBeenCalledTimes(2);

        await expect(routes.revokeExposure({
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
            exposureId: 'public_preview_1',
        })).resolves.toEqual({
            protocolVersion: 1,
            exposureId: 'public_preview_1',
            revokedAt: 3_000,
            snapshot: {
                ...snapshot,
                exposures: [revokedExposure],
            },
        });
        expect(post).toHaveBeenCalledTimes(2);
        expect(deleteRequest).toHaveBeenCalledTimes(1);
        expect(deleteRequest).toHaveBeenCalledWith(
            'https://app.happier.test/v1/local-services/public/public_preview_1',
            {
                headers: {
                    Authorization: 'Bearer token_1',
                    ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                },
                data: {
                    machineId: 'machine_1',
                    sessionId: 'session_1',
                    previewId: 'preview_1',
                    exposureId: 'public_preview_1',
                },
            },
        );

    });

    it('rejects status snapshots that do not bind to the daemon request', async () => {
        const post = vi.fn(async () => ({
            data: {
                protocolVersion: 1,
                snapshot: {
                    ...snapshot,
                    machineId: 'machine_2',
                    exposures: [{ ...exposure, machineId: 'machine_2' }],
                },
            },
        }));
        const routes = createLocalServicePublicPreviewServerRoutes({
            token: 'token_1',
            serverBaseUrl: 'https://app.happier.test',
            http: {
                post,
                delete: vi.fn(),
            },
        });

        await expect(routes.getStatus({
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
        })).rejects.toThrow('local_services_public_preview_status_binding_mismatch');
    });

    it('refuses to copy stale or unconfirmed public preview URLs', async () => {
        const post = vi.fn(async () => ({
            data: {
                protocolVersion: 1,
                snapshot: {
                    ...snapshot,
                    generatedAt: exposure.expiresAt,
                    refreshState: 'error',
                    exposures: [exposure],
                },
            },
        }));
        const routes = createLocalServicePublicPreviewServerRoutes({
            token: 'token_1',
            serverBaseUrl: 'https://app.happier.test',
            http: {
                post,
                delete: vi.fn(),
            },
        });

        await expect(routes.copyUrl({
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
            exposureId: 'public_preview_1',
        })).rejects.toThrow('local_services_public_preview_exposure_unavailable');
    });
});
