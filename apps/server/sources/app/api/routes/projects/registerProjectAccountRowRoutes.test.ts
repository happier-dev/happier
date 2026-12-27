import { expect, it, vi } from 'vitest';
import * as transactions from '@/storage/inTx';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerProjectAccountRowRoutes } from './registerProjectAccountRowRoutes';

it('admits only the strict Account row request at its authenticated transport front door', async () => {
    await withAuthenticatedTestApp(registerProjectAccountRowRoutes, async app => {
        const response = await app.inject({ method: 'POST', url: '/v1/account/project-rows/list',
            headers: { 'x-test-user-id': 'account' }, payload: { unauthorizedField: true } });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: 'invalid-params' });
        const write = vi.spyOn(transactions, 'inTx');
        try {
            const mutation = await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate',
                headers: { 'x-test-user-id': 'account' }, payload: { unauthorizedField: true } });
            expect(mutation.statusCode).toBe(400);
            expect(mutation.json()).toEqual({ error: 'invalid-params' });
            expect(write).not.toHaveBeenCalled();
        } finally {
            write.mockRestore();
        }
    });
});
