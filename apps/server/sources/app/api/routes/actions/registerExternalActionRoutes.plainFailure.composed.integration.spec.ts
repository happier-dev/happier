import { describe, expect, it } from 'vitest';

import { executeApiTokenAction } from '../../../../../../ui/sources/sync/ops/actions/apiTokenActionTransport';
import { createAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const headers = {
    authorization: 'Bearer test-token',
    'x-test-user-id': 'account-1',
    'x-test-auth-token-kind': 'api_token',
    'x-test-api-token-account-id': 'account-1',
    'x-test-api-token-principal-id': 'principal-1',
    'x-test-api-token-credential-id': 'credential-1',
};
const startInput = {
    creationKey: '00000000-0000-4000-8000-000000000001',
    executionTarget: { serverId: 'home', machineId: 'machine' },
    directory: { kind: 'managed' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
};

describe('plain Action failure correlation', () => {
    it.each([
        { beforeDispatch: true, code: 'action_not_admitted' },
        { beforeDispatch: false, code: 'action_outcome_unknown' },
    ])('carries $code through the API-token transport and echoes a supplied Action ID', async ({ beforeDispatch, code }) => {
        const app = createAuthenticatedTestApp();
        const fail = async () => { throw new Error('test boundary failed'); };
        if (beforeDispatch) app.addHook('preHandler', fail);
        registerExternalActionRoutes(app, { dispatch: fail });
        try {
            const result = await executeApiTokenAction({
                request: async (url, init) => {
                    const requestBody = JSON.parse(String(init?.body));
                    expect(requestBody).not.toHaveProperty('requestId');
                    const response = await app.inject({ method: 'POST', url, headers, payload: requestBody });
                    expect(response.statusCode).toBe(500);
                    expect(response.json()).toMatchObject({ code });

                    const requestId = 'supplied-action-id';
                    const correlated = await app.inject({ method: 'POST', url, headers, payload: { ...requestBody, requestId } });
                    expect(correlated.statusCode).toBe(500);
                    expect(correlated.json()).toMatchObject({ code, requestId });

                    return Response.json(response.json(), { status: response.statusCode });
                },
            }, 'session.spawn_new', startInput);
            expect(result).toMatchObject({ ok: false, errorCode: code });
        } finally {
            await app.close();
        }
    });
});
