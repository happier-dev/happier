import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerTermsAcceptanceRoutes } from './termsAcceptanceRoutes';

describe('Happier Cloud first-use Terms acceptance', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-legal-acceptance-', initAuth: false,
            initEncrypt: false, initFiles: false });
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    it('records an authenticated Account, version, time and distinct first-use context', async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const other = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const app = createAuthenticatedTestApp();
        registerTermsAcceptanceRoutes(app, { ...process.env, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' });
        try {
            const path = '/v1/account/legal/terms-acceptance';
            const headers = { 'x-test-user-id': account.id };
            expect((await app.inject({ method: 'GET', url: `${path}?context=team_creation`, headers })).json()).toEqual({ accepted: false });
            const accepted = await app.inject({ method: 'POST', url: path, headers,
                payload: { context: 'team_creation', termsAcceptance: { version: '2026-12-06' } } });
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toEqual({ accepted: true });
            expect((await app.inject({ method: 'GET', url: `${path}?context=team_creation`, headers })).json()).toEqual({ accepted: true });
            expect((await app.inject({ method: 'GET', url: `${path}?context=cloud_machine`, headers })).json()).toEqual({ accepted: false });
            expect((await app.inject({ method: 'GET', url: `${path}?context=team_creation`, headers: { 'x-test-user-id': other.id } })).json()).toEqual({ accepted: false });
            expect(await db.accountLegalAcceptance.findMany({ where: { accountId: account.id } })).toEqual([
                expect.objectContaining({ accountId: account.id, termsVersion: '2026-12-06', context: 'team_creation', acceptedAt: expect.any(Date) }),
            ]);
            expect((await app.inject({ method: 'POST', url: path, headers,
                payload: { context: 'team_creation', termsAcceptance: { version: '2026-12-06' } } })).statusCode).toBe(200);
            expect(await db.accountLegalAcceptance.count({ where: { accountId: account.id } })).toBe(1);
        } finally { await app.close(); }
    });
    it('requires Vault consent to be recorded by the Vault effect', async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const app = createAuthenticatedTestApp();
        registerTermsAcceptanceRoutes(app, { ...process.env, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/legal/terms-acceptance',
                headers: { 'x-test-user-id': account.id },
                payload: { context: 'backup_vault', termsAcceptance: { version: '2026-12-06' } } });
            expect(response.statusCode).toBe(403);
            expect(response.json()).toEqual({ error: 'terms_acceptance_required' });
            expect(await db.accountLegalAcceptance.count({ where: { accountId: account.id } })).toBe(0);
        } finally { await app.close(); }
    });
    it('does not impose the hosted opt-in on a self-hosted Home', async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'e2ee' }, select: { id: true } });
        const app = createAuthenticatedTestApp();
        registerTermsAcceptanceRoutes(app, { ...process.env, HAPPIER_CANONICAL_SERVER_URL: 'https://self-hosted.example' });
        try {
            const path = '/v1/account/legal/terms-acceptance';
            const headers = { 'x-test-user-id': account.id };
            expect((await app.inject({ method: 'GET', url: `${path}?context=backup_vault`, headers })).json()).toEqual({ accepted: true });
            const response = await app.inject({ method: 'POST', url: path, headers,
                payload: { context: 'backup_vault', termsAcceptance: { version: '2026-12-06' } } });
            expect(response.statusCode).toBe(200);
            expect(await db.accountLegalAcceptance.count({ where: { accountId: account.id } })).toBe(0);
        } finally { await app.close(); }
    });
    it('refuses a scoped token claiming a new human assent', async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const app = createAuthenticatedTestApp();
        registerTermsAcceptanceRoutes(app, { ...process.env, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' });
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/legal/terms-acceptance',
                headers: { 'x-test-user-id': account.id, 'x-test-auth-token-kind': 'api_token' },
                payload: { context: 'backup_vault', termsAcceptance: { version: '2026-12-06' } } });
            expect(response.statusCode).toBe(403);
            expect(await db.accountLegalAcceptance.count({ where: { accountId: account.id } })).toBe(0);
        } finally { await app.close(); }
    });
});
