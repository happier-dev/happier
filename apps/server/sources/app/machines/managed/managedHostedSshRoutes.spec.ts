import { describe, expect, it } from 'vitest';
import { MANAGED_HOSTED_SSH_PATH_V1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerManagedMachineRoutes } from './managedRoutes';

describe('hosted managed SSH admission', () => {
    const correlation = { homeId: `srv_${'a'.repeat(32)}`, managedId: 'managed-1', requestId: 'request-1', expectedIntentRevision: 1 };
    const request = { method: 'POST', url: MANAGED_HOSTED_SSH_PATH_V1 } as const;
    it('requires an authenticated present user before admitting a hosted bootstrap', async () => {
        const app = createAuthenticatedTestApp();
        registerManagedMachineRoutes(app);
        try {
            const payload = { phase: 'preflight', correlation };
            const signedOut = await app.inject({ ...request, payload });
            expect(signedOut.statusCode).toBe(401);
            const automation = await app.inject({ ...request, payload,
                headers: { 'x-test-user-id': 'automation', 'x-test-auth-token-kind': 'terminal' } });
            expect(automation.statusCode).toBe(403);
            expect(automation.json()).toMatchObject({ code: 'permission_denied' });
        } finally {
            await app.close();
        }
    });

    it('rejects a caller-supplied SSH destination before opening any provider credential', async () => {
        const app = createAuthenticatedTestApp();
        registerManagedMachineRoutes(app);
        try {
            const reply = await app.inject({ ...request,
                headers: { 'x-test-user-id': 'requester' },
                payload: { phase: 'preflight', correlation, address: '127.0.0.1' },
            });
            expect(reply.statusCode).toBe(400);
            expect(reply.json()).toMatchObject({ error: expect.any(String) });
        } finally {
            await app.close();
        }
    });
});
