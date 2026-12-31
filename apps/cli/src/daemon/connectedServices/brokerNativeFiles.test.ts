import {
    BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID,
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
} from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { stubUndiciFetch } from '@/testkit/http/stubUndiciFetch';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from './qualifiedConnectedAccountEstablishedRuntimeOwner';

describe('Broker access-only native materialization', () => {
    it.each([
        { serviceId: 'claude-subscription', fileId: '.credentials.json' },
        { serviceId: 'openai-codex', fileId: 'auth.json' },
    ] as const)('uses the admitted requester’s Broker answer for $serviceId', async ({ serviceId, fileId }) => {
        const { service, authenticationModeByCredentialKind } =
            BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID[serviceId];
        const account = { service, accountId: 'selected-profile' };
        const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
            ref: account,
            authenticationModeId: authenticationModeByCredentialKind.oauth,
            credentialRevision: 'csr_abcdefghijklmnopqrstuv',
            revisionSemantics: 'revisioned',
            configurationRevision: null,
            content: { t: 'plain', v: { pointer: 'synthetic-home-pointer' } },
            metadata: { kind: 'oauth', secretLocation: 'broker' },
        });
        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [service.pluginId] } });
        try {
            const expiresAt = 1_940_000_000_000;
            const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
                reloadController: runtime.controller,
                credentials: { token: 'fixture-installed-home', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                async openBrokerCredential({ snapshot, delivery }) {
                    if (snapshot.credentialRevision !== credential.credentialRevision
                        || delivery?.requesterAccountId !== 'admitted-account'
                        || delivery.sessionId !== 'admitted-session') throw new Error('Delivery refused for another requester');
                    return { v: 1, values: {
                        accessToken: 'broker-delivered-access',
                        expiresAtMs: String(expiresAt), providerAccountId: 'broker-provider-account',
                    } };
                },
                getAccountEncryptionMode: async () => 'plain',
                readCredential: async () => credential,
                readConfiguration: async () => null,
                configuration: { read: async () => null, secrets: {
                    admit: async () => undefined,
                    has: async () => false,
                    read: async () => { throw new Error('Broker answers have no Home secret refs'); },
                } },
            });
            const receipt = await owner.invokeWithReceipt({
                account,
                operation: { kind: 'materialize', request: { kind: 'files', fileIds: [fileId] } },
                delivery: { requesterAccountId: 'admitted-account', sessionId: 'admitted-session' },
            });
            if (receipt.result.kind !== 'files') throw new Error('Expected native credential files');
            const authentication = JSON.parse(new TextDecoder().decode(receipt.result.files[fileId]));
            expect(receipt.basis.credentialRevision).toBe(credential.credentialRevision);
            if (serviceId === 'claude-subscription') {
                expect(authentication).toEqual({ claudeAiOauth: {
                    accessToken: 'broker-delivered-access', expiresAt, scopes: [],
                } });
            } else {
                expect(authentication).toMatchObject({
                    auth_mode: 'chatgptAuthTokens',
                    tokens: { access_token: 'broker-delivered-access', refresh_token: '', account_id: 'broker-provider-account' },
                });
            }
        } finally {
            await runtime.dispose();
        }
    });
});

it('shares one Broker delivery across installed Codex status and limits', async () => {
    const { service, authenticationModeByCredentialKind } =
        BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID['openai-codex'];
    const account = { service, accountId: 'selected-profile' };
    const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
    const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account,
        authenticationModeId: authenticationModeByCredentialKind.oauth,
        credentialRevision,
        revisionSemantics: 'revisioned',
        configurationRevision: null,
        content: { t: 'plain', v: { pointer: 'synthetic-home-pointer' } },
        metadata: { kind: 'oauth', secretLocation: 'broker' },
    });
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [service.pluginId] } });
    const request = stubUndiciFetch(async (url: string, init?: RequestInit) => {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer broker-usage-access');
        if (url === 'https://chatgpt.com/backend-api/subscriptions?account_id=broker-provider-account') {
            return new Response(null, { status: 404 });
        }
        expect(url).toBe('https://chatgpt.com/backend-api/wham/usage');
        return Response.json({
            plan_type: 'pro', rate_limit: {
                primary_window: { used_percent: 25, reset_at: 1_940_000_000, limit_window_seconds: 18_000 },
            },
        });
    });
    try {
        let deliveries = 0;
        const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
            reloadController: runtime.controller,
            credentials: { token: 'fixture-installed-home', encryption: null },
            async openBrokerCredential({ delivery }) {
                expect(delivery).toBeUndefined();
                deliveries++;
                return { v: 1, values: { accessToken: 'broker-usage-access',
                    expiresAtMs: '1940000000000', providerAccountId: 'broker-provider-account' } };
            },
            getAccountEncryptionMode: async () => 'plain',
            readCredential: async () => credential,
            readConfiguration: async () => null,
            configuration: { read: async () => null, secrets: {
                admit: async () => undefined, has: async () => false, read: async () => null,
            } },
        });
        await expect(owner.readQuotaSourceSnapshot({ account, credentialRevision,
            configurationRevision: null, accountMode: 'plain', operation: 'quotaFetch',
        })).resolves.toMatchObject({ credentialRevision: credential.credentialRevision });
        expect(deliveries).toBe(0);
        const receipts = await owner.invokeScheduledWithReceipts({ account, status: {}, quota: {} });
        expect(receipts.status).toMatchObject({ status: 'fulfilled', value: { result: { status: 'connected' } } });
        if (receipts.quota?.status === 'rejected') throw receipts.quota.reason;
        expect(receipts.quota).toMatchObject({ status: 'fulfilled', value: { result: {
            limits: expect.arrayContaining([expect.objectContaining({ utilizationPct: 25 })]),
        } } });
        expect(deliveries).toBe(1);
    } finally {
        expect(request).toHaveBeenCalled();
        await runtime.dispose();
    }
});
