import { describe, expect, it } from 'vitest';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';

describe('Machines route registration', () => {
    it('mounts the real Machine grant registrar and validates writes at the HTTP boundary', async () => {
        const { machinesRoutes } = await import('./machinesRoutes');
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({
                method: 'PUT',
                url: '/v1/machines/machine/access',
                headers: { 'x-test-user-id': 'account' },
                payload: { principal: { kind: 'team', teamId: 'team' } },
            });
            expect(response.statusCode).toBe(400);
        });
    });
});
