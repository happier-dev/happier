import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { DeploymentTargetCheckResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';

import { createBrokerTestAccount, createBrokerTestDatabase } from './privateBroker.testFixture';

function deferredSignal() {
    let resolve!: () => void;
    const promise = new Promise<void>(complete => { resolve = complete; });
    return { promise, resolve };
}

describe('isolated worker Vercel inspection', () => {
    it('authenticates the pinned Account and consumes one operation before the first provider request', async () => {
        const { createPrivateDeploymentBroker, registerPrivateBrokerCredential } = await import('./privateDeploymentBroker');
        const { sealPrivateBrokerCredentialV1 } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
        const proofLifetimeMs = 60_000;
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const keyId = 'broker-test-key';
        const binding = {
            brokerId: 'private-broker', homeId: `srv_${'a'.repeat(32)}`, accountId: 'account-a',
            tenantId: 'tenant', projectId: 'project', resourceId: 'broker:credential', resourceRevision: 1,
        };
        const target = {
            projectSourceId: 'source', sourceRevision: 1, providerAccountId: 'team_exact', providerProjectId: 'prj_exact',
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' },
            providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'feature/preview' } },
        } as const;
        let providerFailure: 'fetch' | 'body' | 'preview-body' | undefined;
        let hasProduction = true;
        const writes: string[] = [];
        const reachedProvider = deferredSignal();
        const releaseProvider = deferredSignal();
        const fetchProvider = vi.fn<typeof fetch>(async (url, init) => {
            reachedProvider.resolve();
            await releaseProvider.promise;
            const targetUrl = new URL(String(url));
            expect(targetUrl.origin).toBe('https://api.vercel.com');
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-provider-token');
            if (init?.method !== 'GET') {
                writes.push(targetUrl.pathname);
                return Response.json({ id: 'dpl_unreviewed', projectId: target.providerProjectId, readyState: 'QUEUED' });
            }
            if (providerFailure === 'fetch') throw new TypeError('fetch failed');
            if (providerFailure === 'body' || (providerFailure === 'preview-body' && targetUrl.pathname === '/v7/deployments')) return new Response(new ReadableStream({
                start(controller) { controller.error(new TypeError('body interrupted')); },
            }));
            if (targetUrl.pathname === '/v7/deployments') {
                return Response.json({ deployments: hasProduction ? [{ uid: 'dpl_production', target: 'production' }] : [] });
            }
            if (targetUrl.pathname.startsWith('/v1/integrations')) {
                return Response.json({ repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'backend' }] });
            }
            expect(targetUrl.pathname).toBe('/v9/projects/prj_exact');
            return Response.json({ id: 'prj_exact', accountId: 'team_exact', name: 'backend',
                link: { type: 'github', org: 'example', repo: 'backend', repoId: 123, productionBranch: 'main' } });
        });
        const account = await createBrokerTestAccount({ homeId: binding.homeId, accountId: binding.accountId });
        const impersonator = await createBrokerTestAccount({ homeId: binding.homeId, accountId: binding.accountId });
        const { sign, enrollment } = account;
        const storage = await createBrokerTestDatabase();
        const { database, url: databaseUrl } = storage;
        const submissionToken = randomBytes(32).toString('base64url');
        let closeBroker: (() => Promise<void>) | undefined;
        try {
            const envelope = await sealPrivateBrokerCredentialV1(
                { keyId, publicKey }, binding, 'synthetic-provider-token', randomBytes,
            );
            await expect(registerPrivateBrokerCredential(databaseUrl, {
                binding, target, accountRecoveryPublicKey: encodeBase64(randomBytes(32), 'base64url'), enrollment, proofLifetimeMs,
            })).rejects.toThrow('Invalid broker Account enrollment proof');
            await registerPrivateBrokerCredential(databaseUrl, {
                binding, target, accountRecoveryPublicKey: enrollment.binding.ed25519Pk, enrollment, proofLifetimeMs,
            });
            const broker = await createPrivateDeploymentBroker({
                databaseUrl, brokerId: binding.brokerId, submissionTokens: [{ homeId: binding.homeId, token: submissionToken }],
                key: { keyId, publicKey, privateKey }, fetchProvider,
            });
            closeBroker = broker.close;
            const submit = async (payload: unknown, path = '/v1/private/deployments/inspect') => broker.app.inject({
                method: 'POST', url: path,
                headers: { authorization: `Bearer ${submissionToken}`, 'content-type': 'application/json' }, payload: JSON.stringify(payload),
            });
            const issuedAt = Date.now();
            const expiresAt = issuedAt + proofLifetimeMs;
            const signedEnrollment = await sign({ ...binding, ...target, issuedAt, expiresAt, operation: 'enroll', envelope });
            const credentialPath = '/v1/private/deployments/credential';
            const enrolled = await submit(signedEnrollment, credentialPath);
            expect(enrolled.statusCode).toBe(200);

            const input = {
                ...binding, ...target, operation: 'vercel.inspect', operationId: randomUUID(), issuedAt, expiresAt,
            } as const;
            const proof = await sign(input);
            const forged = await impersonator.sign(input);
            expect((await submit(forged)).json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
            expect((await submit(await sign({ ...input, providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }))).json())
                .toMatchObject({ errorCode: 'broker_operation_unavailable' });
            expect((await submit({ ...proof, request: { ...input, providerProjectId: 'other' } })).json())
                .toMatchObject({ errorCode: 'broker_operation_unavailable' });
            expect((await submit(await sign({ ...input, accountId: 'account-b' }))).json())
                .toMatchObject({ errorCode: 'broker_signer_unavailable' });
            expect((await submit(await sign({ ...input, issuedAt: issuedAt - proofLifetimeMs, expiresAt: issuedAt }))).json())
                .toMatchObject({ errorCode: 'broker_operation_unavailable' });
            expect((await submit(await sign({ ...input, expiresAt: expiresAt + 1 }))).json())
                .toMatchObject({ errorCode: 'broker_operation_unavailable' });
            expect(fetchProvider).not.toHaveBeenCalled();

            const checking = submit(proof);
            try {
                await Promise.race([reachedProvider.promise, checking.then(response => {
                    throw new Error(`Inspection settled before reaching Vercel (${response.statusCode}): ${response.body}`);
                })]);
                expect((await submit(proof)).json()).toMatchObject({ errorCode: 'broker_operation_outcome_uncertain' });
                expect(fetchProvider).toHaveBeenCalledTimes(1);
            } finally {
                releaseProvider.resolve();
            }
            const checked = await checking;
            expect(checked.statusCode).toBe(200);
            expect(DeploymentTargetCheckResultV1Schema.parse(checked.json()).kind).toBe('ready');
            const callCount = fetchProvider.mock.calls.length;
            expect(callCount).toBe(3);
            await database.exec('ALTER TABLE broker_operation RENAME COLUMN result TO unavailable_result');
            const failedLookup = await submit(proof).finally(async () => {
                await database.exec('ALTER TABLE broker_operation RENAME COLUMN unavailable_result TO result');
            });
            expect(failedLookup.json()).toMatchObject({ errorCode: 'broker_operation_outcome_uncertain' });
            expect((await submit(proof)).json()).toEqual(checked.json());
            expect(fetchProvider).toHaveBeenCalledTimes(callCount);

            for (const [failure, expectedCalls] of [['fetch', 1], ['body', 1], ['preview-body', 2]] as const) {
                const priorCalls = fetchProvider.mock.calls.length;
                providerFailure = failure;
                const ambiguous = await sign({ ...input, operationId: randomUUID() });
                expect((await submit(ambiguous)).json()).toMatchObject({ errorCode: 'broker_operation_outcome_uncertain' });
                expect((await submit(ambiguous)).json()).toMatchObject({ errorCode: 'broker_operation_outcome_uncertain' });
                expect(fetchProvider).toHaveBeenCalledTimes(priorCalls + expectedCalls);
            }
            providerFailure = undefined;
            hasProduction = false;
            const effect = await account.signEffect({ ...input, operation: 'vercel.deploy', operationId: randomUUID(),
                environmentId: 'environment', targetLinkId: 'link', expectedTargetLinkRevision: 1, branch: 'feature/preview' });
            const changedDestination = await submit(effect, DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1);
            expect(writes).toEqual([]);
            expect(changedDestination.statusCode).toBe(409);
            expect(changedDestination.json()).toMatchObject({ errorCode: 'deployment_conflict' });
            const rotated = { ...binding, resourceRevision: 2 };
            const replacement = await sealPrivateBrokerCredentialV1({ keyId, publicKey }, rotated, 'synthetic-provider-token', randomBytes);
            expect((await submit(await sign({ ...rotated, ...target, issuedAt, expiresAt, operation: 'rotate', envelope: replacement }),
                credentialPath)).json()).toMatchObject({ ok: true, resourceRevision: 2 });
            expect((await submit(await sign({ ...input, operationId: randomUUID() }))).json())
                .toMatchObject({ errorCode: 'broker_operation_unavailable' });
            expect((await submit(await sign({ ...rotated, ...target, issuedAt, expiresAt, resourceRevision: 3, operation: 'withdraw' }),
                credentialPath)).json()).toMatchObject({ ok: true, resourceRevision: 3 });
            expect((await submit(await sign({ ...input, resourceRevision: 2, operationId: randomUUID() }))).json())
                .toMatchObject({ errorCode: 'broker_operation_unavailable' });
            await closeBroker();
            closeBroker = undefined;
            const records = await database.query('SELECT result FROM broker_operation');
            expect(records.rows).toHaveLength(5);
            await database.exec('CREATE ROLE home_api; SET ROLE home_api');
            try {
                await expect(database.query('SELECT envelope FROM broker_credential_binding')).rejects.toMatchObject({ code: '42501' });
                await expect(database.query('UPDATE broker_operation SET result = NULL')).rejects.toMatchObject({ code: '42501' });
            } finally {
                await database.exec('RESET ROLE');
            }

        } finally {
            await closeBroker?.();
            await storage.close();
        }
    });
});

it('retains a settled deployment when its acknowledgement is lost during a compatible Broker drain', async () => {
    const { createPrivateDeploymentBroker, registerPrivateBrokerCredential } = await import('./privateDeploymentBroker');
    const { sealPrivateBrokerCredentialV1 } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'broker-drain-test-key', publicKey, privateKey };
    const submissionToken = randomBytes(32).toString('base64url');
    const binding = {
        brokerId: 'private-broker', homeId: `srv_${randomBytes(16).toString('hex')}`, accountId: randomUUID(),
        tenantId: 'tenant', projectId: 'project', resourceId: 'broker:drain-credential', resourceRevision: 1,
    };
    const target = {
        projectSourceId: 'source', sourceRevision: 1, providerAccountId: 'team_exact', providerProjectId: 'prj_exact',
        repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' },
        providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'feature/preview' } },
    } as const;
    const account = await createBrokerTestAccount({ homeId: binding.homeId, accountId: binding.accountId });
    const storage = await createBrokerTestDatabase();
    const reachedDeploy = deferredSignal();
    const releaseDeploy = deferredSignal();
    const closeStarted = deferredSignal();
    const responseDropped = deferredSignal();
    const writes: string[] = [];
    const fetchProvider: typeof fetch = async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (init?.method === 'POST') {
            const id = `dpl_${writes.length + 1}`;
            writes.push(id);
            if (writes.length === 1) {
                reachedDeploy.resolve();
                await releaseDeploy.promise;
            }
            return Response.json({ id, projectId: target.providerProjectId, readyState: 'QUEUED' });
        }
        if (path === '/v7/deployments') return Response.json({ deployments: [{ uid: 'dpl_production', target: 'production' }] });
        if (path.startsWith('/v1/integrations')) {
            return Response.json({ repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'backend' }] });
        }
        expect(path).toBe('/v9/projects/prj_exact');
        return Response.json({ id: 'prj_exact', accountId: 'team_exact', name: 'backend',
            link: { type: 'github', org: 'example', repo: 'backend', repoId: 123, productionBranch: 'main' } });
    };
    const settings = { databaseUrl: storage.url, brokerId: binding.brokerId, submissionTokens: [{ homeId: binding.homeId,
        token: submissionToken }], key, fetchProvider };
    const headers = { authorization: `Bearer ${submissionToken}`, 'content-type': 'application/json' };
    let closePrimary: (() => Promise<void>) | undefined;
    let closeReplacement: (() => Promise<void>) | undefined;
    try {
        const proofLifetimeMs = 60_000;
        await registerPrivateBrokerCredential(storage.url, {
            binding, target, enrollment: account.enrollment, accountRecoveryPublicKey: account.enrollment.binding.ed25519Pk, proofLifetimeMs,
        });
        const primary = await createPrivateDeploymentBroker(settings);
        closePrimary = primary.close;
        primary.app.addHook('preClose', async () => { closeStarted.resolve(); });
        primary.app.addHook('onSend', async (request, reply, payload) => {
            if (request.url === DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1 && reply.statusCode === 200) {
                // Let the real handler settle before simulating a lost HTTP response at the transport boundary.
                reply.hijack();
                reply.raw.destroy();
                responseDropped.resolve();
            }
            return payload;
        });
        const firstAddress = await primary.app.listen({ host: '127.0.0.1', port: 0 });
        const issuedAt = Date.now();
        const signedScope = { ...binding, ...target, issuedAt, expiresAt: issuedAt + proofLifetimeMs };
        const envelope = await sealPrivateBrokerCredentialV1(key, binding, 'synthetic-provider-token', randomBytes);
        const credential = await account.sign({ ...signedScope, operation: 'enroll', envelope });
        const enrollment = await fetch(firstAddress + '/v1/private/deployments/credential',
            { method: 'POST', headers, body: JSON.stringify(credential) });
        expect(enrollment.status).toBe(200);
        await enrollment.arrayBuffer();

        const effect = { ...signedScope, operation: 'vercel.deploy', operationId: randomUUID(),
            environmentId: 'environment', targetLinkId: 'link', expectedTargetLinkRevision: 1, branch: 'feature/preview' } as const;
        const proof = await account.signEffect(effect);
        const submit = (address: string, input: typeof proof) => fetch(address + DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1,
            { method: 'POST', headers, body: JSON.stringify(input) });
        const first = submit(firstAddress, proof).then(
            async response => ({ kind: 'received' as const, status: response.status, body: await response.json() }),
            (error: unknown) => ({ kind: 'lost' as const, error }),
        );
        try {
            await Promise.race([reachedDeploy.promise, first.then(outcome => {
                if (outcome.kind === 'lost') throw outcome.error;
                throw new Error(`Deployment settled before Vercel (${outcome.status}): ${JSON.stringify(outcome.body)}`);
            })]);
            const drained = primary.close();
            closePrimary = () => drained;
            await closeStarted.promise;
            releaseDeploy.resolve();
            expect(await first).toMatchObject({ kind: 'lost', error: expect.any(TypeError) });
            await responseDropped.promise;
            await drained;
            closePrimary = undefined;
        } finally {
            releaseDeploy.resolve();
        }

        const replacement = await createPrivateDeploymentBroker(settings);
        closeReplacement = replacement.close;
        const secondAddress = await replacement.app.listen({ host: '127.0.0.1', port: 0 });
        const replay = await submit(secondAddress, proof);
        expect(replay.status).toBe(200);
        const retained = await replay.json();
        expect(retained).toMatchObject({ ok: true, result: { providerDeploymentId: 'dpl_1' } });
        expect(writes).toEqual(['dpl_1']);

        const newEffect = { ...effect, operationId: randomUUID() };
        const fresh = await submit(secondAddress, await account.signEffect(newEffect));
        expect(fresh.status).toBe(200);
        expect(await fresh.json()).toMatchObject({ ok: true, result: { providerDeploymentId: 'dpl_2' } });
        expect(writes).toEqual(['dpl_1', 'dpl_2']);
        await replacement.close();
        closeReplacement = undefined;
        const settled = await storage.database.query('SELECT result FROM broker_operation WHERE operation_id = $1', [effect.operationId]);
        expect(settled.rows).toEqual([{ result: retained }]);
    } finally {
        await closeReplacement?.();
        await closePrimary?.();
        await storage.close();
    }
});
