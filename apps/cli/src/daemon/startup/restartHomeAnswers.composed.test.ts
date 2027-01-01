import { once } from 'node:events';
import { createServer } from 'node:http';
import nacl from 'tweetnacl';
import { expect, it } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readOwnedPendingResetStartReceivers } from '@/api/session/pendingQueueV2Transport';
import { reportPendingSessionActivationFailure } from '@/api/session/pendingActivationTransport';
import { ManagedPolicyCensusInputV1Schema } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { PENDING_RESET_START_RECEIVERS_PATH_V1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readManagedMachinePolicyCensus } from './managedMachinePolicyRuntime';

it('reads pending reset receivers and managed policy wake offers with additive Home answers', async () => {
    const controller = { machineId: 'controller', installationId: 'installation' };
    const pending = { homeId: 'home', managedId: 'managed', controller, expectedIntentRevision: 1 };
    let additive = false;
    const pendingAnswer = () => ({ sessionIds: ['session-with-held-reset'], ...(additive ? { newerAnswer: true } : {}) });
    const censusAnswer = () => ({
        machines: [], targets: [],
        pendingAcquisitions: [additive ? { ...pending, newerWake: true } : pending],
        ...(additive ? { newerCensus: true } : {}),
    });
    const requests: unknown[] = [];
    const home = createServer(async (request, response) => {
        if (request.method === 'GET' && request.url === PENDING_RESET_START_RECEIVERS_PATH_V1) {
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(pendingAnswer()));
            return;
        }
        if (request.method === 'POST' && request.url === '/v1/machines/managed/controller/policies') {
            let body = '';
            for await (const chunk of request) body += chunk;
            requests.push(JSON.parse(body));
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(censusAnswer()));
            return;
        }
        if (request.method === 'POST' && request.url === '/v2/sessions/home/pending/activation/fail') {
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, didFail: true, newerAnswer: true }));
            return;
        }
        response.writeHead(404).end();
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    try {
        const address = home.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP');
        const serverUrl = `http://127.0.0.1:${address.port}`;
        const key = nacl.sign.keyPair().secretKey;
        const read = () => Promise.allSettled([
            runWithServerHttpBaseUrl(serverUrl, () => readOwnedPendingResetStartReceivers({ token: 'fixture' })),
            readManagedMachinePolicyCensus({
                homeId: 'home', controller, custodianAccountId: 'person', privateKey: key, token: 'fixture', serverUrl,
            }),
            runWithServerHttpBaseUrl(serverUrl, () => reportPendingSessionActivationFailure({
                token: 'fixture', sessionId: 'home', requestId: 'request', requestedAt: 1, failureCode: 'runtime_start_failed',
            })),
        ]);
        const expected = [
            { status: 'fulfilled', value: ['session-with-held-reset'] },
            { status: 'fulfilled', value: { machines: [], targets: [], pendingAcquisitions: [pending] } },
            { status: 'fulfilled', value: { didFail: true } },
        ];
        expect(await read()).toEqual(expected);
        additive = true;
        expect(await read()).toEqual(expected);
        expect(requests.map(request => ManagedPolicyCensusInputV1Schema.parse(request).controller)).toEqual([controller, controller]);
    } finally {
        home.closeAllConnections();
        await new Promise<void>(resolve => home.close(() => resolve()));
    }
});
