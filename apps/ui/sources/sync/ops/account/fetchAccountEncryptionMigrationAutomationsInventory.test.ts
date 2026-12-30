import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/text';
import { fetchAccountEncryptionMigrationAutomationsInventory } from './fetchAccountEncryptionMigrationAutomationsInventory';

describe('complete Automation encryption migration inventory', () => {
    afterEach(() => vi.unstubAllGlobals());
    it('reads the complete current inventory without an older-server capability probe', async () => {
        // The captured request is the network boundary; no separate server probe may send credentials.
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        const request = vi.fn(async () => Response.json({ templates: [], runs: [] }));
        await expect(fetchAccountEncryptionMigrationAutomationsInventory({ request })).resolves.toEqual({ templates: [], runs: [] });
        expect(request).toHaveBeenCalledWith('/v1/account/encryption/migrate/automations/inventory', { method: 'GET' }, { includeAuth: true, retry: 'none' });
        expect(fetch).not.toHaveBeenCalled();
    });
    it('passes the captured destination mode and opaque before-Run cursor to the Home', async () => {
        const response = { templates: [], runs: [], finishedRuns: { total: 3, items: [], nextBeforeRunId: 'older' } };
        const request = vi.fn(async () => Response.json(response));
        await expect(fetchAccountEncryptionMigrationAutomationsInventory({
            request, toMode: 'plain', beforeRunId: 'a/b ?',
        })).resolves.toEqual(response);
        expect(request).toHaveBeenCalledWith(
            '/v1/account/encryption/migrate/automations/inventory?toMode=plain&beforeRunId=a%2Fb+%3F',
            { method: 'GET' }, { includeAuth: true, retry: 'none' },
        );
    });
    it('requests film receipts on each page when the captured Home advertised support', async () => {
        const request = vi.fn(async () => Response.json({ templates: [], runs: [] }));
        await fetchAccountEncryptionMigrationAutomationsInventory({
            request, toMode: 'plain', beforeRunId: 'earlier', includeRunFilms: true,
        });
        expect(request).toHaveBeenCalledWith(
            '/v1/account/encryption/migrate/automations/inventory?toMode=plain&beforeRunId=earlier&runFilms=1',
            { method: 'GET' }, { includeAuth: true, retry: 'none' },
        );
    });
    it.each([404, 403])('refuses a failed inventory operation (%s) without claiming an empty census', async (status) => {
        const request = async () => Response.json({ error: 'refused' }, { status, headers: { 'x-request-id': 'inventory-request' } });
        await expect(fetchAccountEncryptionMigrationAutomationsInventory({ request })).rejects.toMatchObject({ status, requestId: 'inventory-request' });
    });
    it.each([
        { status: 400, body: { error: 'invalid-params', reason: 'migration_inventory_changed' }, code: 'migration_inventory_changed' },
        { status: 400, body: { error: 'invalid-params', reason: 'workflow_admission_approval_pending' }, code: 'workflow_admission_approval_pending' },
        { status: 500, body: { error: 'internal' }, code: 'internal' },
        { status: 413, body: { error: 'migration_too_large', reason: 'transaction_deadline' }, code: 'migration_too_large' },
    ])('carries the Home refusal $code and request ID through the inventory read', async ({ status, body, code }) => {
        const request = async () => Response.json(body, { status, headers: { 'x-request-id': 'inventory-request' } });
        await expect(fetchAccountEncryptionMigrationAutomationsInventory({ request })).rejects.toMatchObject({
            status, code, requestId: 'inventory-request',
            ...('reason' in body && status === 413 ? { details: { reason: body.reason } } : {}),
        });
    });
    it('shows the same too-large error as the switch when the inventory expires', async () => {
        const request = async () => Response.json({ error: 'migration_too_large' }, { status: 413 });
        await expect(fetchAccountEncryptionMigrationAutomationsInventory({ request })).rejects.toMatchObject({
            message: t('settingsAccount.encryptionRequestTooLarge'),
            status: 413,
            code: 'migration_too_large',
            canTryAgain: false,
        });
    });
    it('refuses an incomplete census rather than fabricating absent runs', async () => {
        const request = async () => Response.json({ templates: [] });
        await expect(fetchAccountEncryptionMigrationAutomationsInventory({ request })).rejects.toThrow();
    });
});
