import { createServer, type IncomingMessage, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';

import { SignedDirectRouteGrantV2Schema, type FeaturesResponse } from '@happier-dev/protocol';
import {
    ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    AccountEncryptionCurrentnessResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import fastify from 'fastify';

import { registerPeerMediationGrantRoutes } from '@/app/api/routes/machines/peer/mediation/registerPeerMediationGrantRoutes';
import { FEATURE_ENV_KEYS } from '@/app/features/catalog/featureEnvSchema';

import { createRouteTestBuilder } from './routeTestBuilder';
import { registerLocalServiceRoutes } from '@/app/api/routes/local/services/registerRoutes';
import { resolvePeerMediationGrantSigningConfig } from '@/app/machines/peer/mediation/mintDirectRouteGrantV1';
import type { Fastify } from '@/app/api/types';
import { peerMediationGrantSigningEnv } from '@/testkit/env';

export async function startNativePreviewHomeIntegrationFixture(input: Readonly<{
    accountId: string;
}>): Promise<Readonly<{
    serverUrl: string;
    token: string;
    trustRoots: readonly Readonly<{ keyId: string; publicKey: string }>[];
    close(): Promise<void>;
}>> {
    const token = 'test-account-token';
    const env = {
        NODE_ENV: 'test', HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home', HANDY_MASTER_SECRET: 'w14-composed-test-secret',
        HAPPIER_PUBLIC_SERVER_URL: 'http://127.0.0.1',
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__ENABLED: 'true',
        [FEATURE_ENV_KEYS.machinesTunnelDirectPeerEnabled]: 'true',
    };
    const signing = resolvePeerMediationGrantSigningConfig(env);
    if (!signing.ok) throw new Error(signing.reasonCode);
    const home = fastify();
    home.decorate('authenticate', async (request: Readonly<{ headers: Record<string, unknown> }>, reply: { code: (status: number) => { send: () => void } }) => {
        if (request.headers.authorization !== `Bearer ${token}`) return reply.code(401).send();
        Object.assign(request, { userId: input.accountId });
    });
    registerLocalServiceRoutes(home as unknown as Fastify, { env });
    try {
        const serverUrl = await home.listen({ host: '127.0.0.1', port: 0 });
        return {
            serverUrl, token,
            trustRoots: [{ keyId: signing.keyId, publicKey: signing.capability.publicKey }],
            close: async () => { await home.close(); },
        };
    } catch (error) {
        await home.close();
        throw error;
    }
}

async function readRequestBody(request: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

async function listen(server: Server): Promise<number> {
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('loopback address unavailable');
    return (address as AddressInfo).port;
}

export async function startMachineCarrierGrantIntegrationFixture(input: Readonly<{
    accountId: string;
    features: FeaturesResponse;
    machine: MachinePublishedRowV1;
    targetEndpointId: string;
    invalidateGrant: boolean;
}>): Promise<Readonly<{
    serverUrl: string;
    signingKeyId: string;
    signingPublicKeyBase64Url: string;
    grantRequests: readonly unknown[];
    grantAuthorizationHeaders: readonly (string | undefined)[];
    close(): Promise<void>;
}>> {
    const env = {
        NODE_ENV: 'test',
        [FEATURE_ENV_KEYS.machinesTransferDirectPeerEnabled]: 'true',
        HAPPIER_FEATURE_MACHINES_RPC_DIRECT_PEER__ENABLED: 'true',
        ...peerMediationGrantSigningEnv(),
    };
    const signing = resolvePeerMediationGrantSigningConfig(env);
    if (!signing.ok) throw new Error(signing.reasonCode);
    const route = createRouteTestBuilder({
        method: 'POST',
        path: '/v1/machines/peer/mediation/route-grants',
        registerRoutes: (app) => registerPeerMediationGrantRoutes(app, {
            env,
            nowMs: () => Date.now(),
            readMachineIrohEndpointAuthority: async ({ machineId }) => (
                machineId === input.machine.id
                    ? { endpointId: input.targetEndpointId, revision: 1 }
                    : null
            ),
        }),
    });
    const settings = AccountSettingsV2GetResponseSchema.parse({ content: null, version: 0 });
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse({
        mode: 'plain',
        version: 0,
        settingsVersion: settings.version,
        signingKeyFingerprint: null,
        contentKeyFingerprint: null,
        updatedAt: 0,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    });
    const homeReads = new Map<string, unknown>([
        ['/v1/features', input.features],
        ['/v1/auth/ping', { ok: true }],
        [ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, currentness],
        ['/v2/account/settings', settings],
    ]);
    const grantRequests: unknown[] = [];
    const grantAuthorizationHeaders: Array<string | undefined> = [];
    const server = createServer(async (request, response) => {
        try {
            const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
            const homeRead = request.method === 'GET' ? homeReads.get(path) : undefined;
            if (homeRead !== undefined) {
                response.writeHead(200, { 'content-type': 'application/json' });
                response.end(JSON.stringify(homeRead));
                return;
            }
            if (request.method === 'POST' && path === '/v1/machines/read-batch') {
                const { machineIds } = MachineReadBatchRequestV1Schema.parse(await readRequestBody(request));
                const batch = MachineReadBatchResponseV1Schema.parse({
                    results: [...new Set(machineIds)].map((machineId) => machineId === input.machine.id
                        ? { machineId, status: 'found', machine: input.machine }
                        : { machineId, status: 'not_found' }),
                });
                response.writeHead(200, { 'content-type': 'application/json' });
                response.end(JSON.stringify(batch));
                return;
            }
            if (request.method !== 'POST' || request.url !== '/v1/machines/peer/mediation/route-grants') {
                response.writeHead(404).end();
                return;
            }
            const body = await readRequestBody(request);
            grantRequests.push(body);
            grantAuthorizationHeaders.push(request.headers.authorization);
            const invoked = await route.invoke({ userId: input.accountId, body });
            const routeResponse = invoked.response as Record<string, unknown>;
            if (routeResponse.ok !== true) {
                throw new Error(`Production grant route refused the fixture: ${String(routeResponse.reasonCode)}`);
            }
            const grant = SignedDirectRouteGrantV2Schema.parse(routeResponse.grant);
            const outbound = input.invalidateGrant ? {
                ...routeResponse,
                grant: {
                    ...grant,
                    signature: { ...grant.signature, valueBase64Url: Buffer.alloc(3309, 4).toString('base64url') },
                },
            } : routeResponse;
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(outbound));
        } catch (error) {
            response.writeHead(500, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        }
    });
    const port = await listen(server);
    return {
        serverUrl: `http://127.0.0.1:${port}`,
        signingKeyId: signing.keyId,
        signingPublicKeyBase64Url: signing.capability.publicKey,
        grantRequests,
        grantAuthorizationHeaders,
        close: async () => await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    };
}
