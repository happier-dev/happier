import React from 'react';
import { expect } from 'vitest';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, EMBED_SESSION_BINDING_REQUIRED_ERROR } from '@happier-dev/protocol/auth/accountApiTokens';
import 'fake-indexeddb/auto';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { projectPrivateLabelForRecipientV1, PrivateLabelStoredV1Schema } from '@happier-dev/protocol/crypto/privateLabelV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { renderScreen } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';

/**
 * The real API-token settings controller on a real Home and Account scope, for controller and
 * screen tests alike. Persisted credential reads and HTTP are the only boundaries: the controller,
 * scope lifetime, Action admission, adapters and all crypto stay real. The fake Home echoes the
 * create request the way the server does, so a screen sees the row it would see live.
 */
export type ApiTokenSettingsControllerHarnessOptions = Readonly<{
    failure?: 'network' | 'mismatch' | 'unsupported' | 'malformed' | 'conflict' | 'account-disabled' | 'team-authentication-required';
    updateFailure?: 'network' | 'unsupported' | 'lost-response' | 'encryption-unavailable' | 'scope-denied';
    revokeFailure?: 'network' | 'not-revoked' | 'present-user-required';
    /** Holds the create response after the Home has durably accepted it. */
    hold?: Promise<void>;
    /** Holds the encryption currentness read. */
    holdCurrentness?: Promise<void>;
    mode?: 'plain' | 'e2ee';
    omitHomeIdentity?: true;
    accountScopedWriteV2At?: number;
    readiness?: 'available' | 'unavailable';
    /** Token rows the Home already holds, as its list returns them. */
    rows?: readonly Record<string, unknown>[];
    /** Observe or hold the list response at the Home HTTP boundary. */
    onListRequest?: (signal: AbortSignal | null | undefined) => void | Promise<void>;
}>;

export type ApiTokenSettingsControllerHarnessRequest = Readonly<{ path: string; body: Record<string, unknown> }>;

/** Wire projection used by API-token tests when seeding the Home's stored rows. */
export function apiTokenReadWireFixture<T extends Readonly<{ label: string }>>(token: T) {
    return {
        ...token,
        label: { content: { t: 'plain' as const, v: token.label }, recipientEnvelope: null },
    };
}

const authScreens: Awaited<ReturnType<typeof renderScreen>>[] = [];
const accounts: Awaited<ReturnType<typeof createSecretSettingsTestHarness>>[] = [];
let nextHome = 0;

/** Unmounts every harness auth provider; call from `afterEach`. */
export async function disposeApiTokenSettingsControllerHarnesses(): Promise<void> {
    for (const screen of authScreens.splice(0).reverse()) await screen.unmount();
    for (const account of accounts.splice(0).reverse()) await account.dispose();
}

export async function createApiTokenSettingsControllerHarness(options: ApiTokenSettingsControllerHarnessOptions = {}) {
    installDisconnectedServerSocketBoundary();
    await loadSyncSingletonForTests();
    const requests: ApiTokenSettingsControllerHarnessRequest[] = [];
    const rows: Record<string, unknown>[] = [...(options.rows ?? [])];
    let listAvailable = true;
    let updateFailure = options.updateFailure;
    const homeId = `srv_${String(++nextHome).padStart(32, '0')}`;
    const account = await createSecretSettingsTestHarness({
        mode: options.mode ?? 'e2ee', sharedEnabled: false, serverIdentityId: options.omitHomeIdentity ? null : homeId,
        accountScopedWriteV2At: options.accountScopedWriteV2At,
        // A fresh Home has no legacy Settings catalogs to upgrade before opening the sheet.
        rawSettings: {},
        async handleRequest(path, init) {
            if (path !== ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) return null;
            requests.push({ path, body: init?.body ? JSON.parse(String(init.body)) : {} });
            await options.onListRequest?.(init?.signal);
            if (!listAvailable) throw new Error('Home unavailable');
            return Response.json({ tokens: rows });
        },
    });
    accounts.push(account);
    const { credentials, encryption } = account;
    const signedRecipient = 'secret' in credentials && typeof credentials.secret === 'string'
        ? (await makeSignedAccountResourceRecipient({
            homeId, accountId: account.scope.accountId, recoverySecret: decodeBase64(credentials.secret, 'base64url'),
        })).projection
        : null;
    // Complete the mounted client's real credential projection before observing
    // controller traffic or holding one of its optional currentness reads.
    const { InjectedAuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
    authScreens.push(await renderScreen(React.createElement(InjectedAuthProvider, {
        credentials, children: React.createElement(React.Fragment),
    })));
    expect(getCurrentAuth()?.credentialAuthorityKind).toBe('account');
    let holdNextCurrentness = options.holdCurrentness;
    let failNextCurrentness = false;
    let failure = options.failure;
    let revokeFailure = options.revokeFailure;
    let readiness = options.readiness ?? 'available';
    const requestAccount = account.request.getMockImplementation();
    if (!requestAccount) throw new Error('API token fixture requires its real Account HTTP boundary');
    account.request.mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) return requestAccount(input, init);
        const tokenRequest = url.pathname.startsWith('/v1/auth/api-tokens/');
        const privateLabelCensusRequest = url.pathname === '/v1/account/private-labels/recipient-census';
        if (!tokenRequest && !privateLabelCensusRequest && url.pathname !== '/v1/account/encryption/currentness') return requestAccount(input, init);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        requests.push({ path: url.pathname, body });
        let response: unknown = { ok: true };
        if (url.pathname === '/v1/account/encryption/currentness') {
            const hold = holdNextCurrentness;
            holdNextCurrentness = undefined;
            await hold;
            if (failNextCurrentness) {
                failNextCurrentness = false;
                return new Response(null, { status: 503 });
            }
            const currentness = AccountEncryptionCurrentnessResponseSchema.parse(await (await requestAccount(input, init)).json());
            response = currentness.mode === 'e2ee' && readiness === 'unavailable'
                ? { ...currentness, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }
                : currentness;
        }
        if (privateLabelCensusRequest) {
            response = options.mode === 'plain' ? {
                contentEncryptionMode: 'plain', recipients: [],
            } : {
                contentEncryptionMode: 'e2ee',
                recipients: [{
                    account: {
                        kind: 'account', accountId: account.scope.accountId,
                        firstName: 'Test', lastName: null, username: 'test', avatarUrl: null,
                    },
                    readiness: {
                        status: 'available',
                        contentPublicKey: encodeBase64(encryption!.contentDataKey, 'base64'),
                        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption!.contentDataKey),
                    },
                    ...signedRecipient,
                    envelopeStatus: 'missing',
                }],
            };
        }
        if (url.pathname === '/v1/auth/api-tokens/create') {
            if (failure === 'unsupported') return new Response('{}', { status: 404 });
            if (failure === 'conflict') {
                return new Response(JSON.stringify({ error: 'api_token_id_conflict' }), { status: 409 });
            }
            if (failure === 'account-disabled') {
                return new Response(JSON.stringify({ error: 'account-disabled' }), { status: 403 });
            }
            if (failure === 'team-authentication-required' && body.authorizeUnattendedTeamAccess !== true) {
                return new Response(JSON.stringify({ error: 'team_authentication_required' }), { status: 403 });
            }
            const encryptionArm = body.encryption as { access?: unknown } | undefined;
            const tokenId = failure === 'mismatch'
                ? '22222222-2222-4222-8222-222222222222'
                : String(body.tokenId);
            const storedLabel = PrivateLabelStoredV1Schema.safeParse(body.label);
            const row = {
                tokenId,
                label: storedLabel.success
                    ? projectPrivateLabelForRecipientV1({ stored: storedLabel.data, recipientAccountId: account.scope.accountId })
                    : body.label,
                displayPrefix: `hap_v1_${String(tokenId).slice(0, 8)}`,
                createdAt: '2026-09-06T00:00:00.000Z',
                expiresAt: body.expiresAt,
                lastUsedAt: null,
                hasEncryptionAccess: encryptionArm !== undefined,
                hasUnattendedTeamAccess: body.authorizeUnattendedTeamAccess === true,
                grant: body.grant ?? API_TOKEN_FULL_GRANT_V1,
                parentTokenId: null,
                activeChildCount: 0,
                // The Home stores and returns the embed configuration it was given.
                embedConfig: body.embedConfig ?? null,
            };
            rows.push(row);
            // The Home has durably accepted this exact selector before the
            // response is held. Dismissal now aborts the real request signal,
            // so the adapter must settle from its issued witness rather than a
            // late-success-only test double.
            await options.hold;
            if (init?.signal?.aborted) {
                const error = new Error('response aborted after commit');
                error.name = 'AbortError';
                throw error;
            }
            if (failure === 'network') throw new Error('response lost');
            response = { token: `hap_v1_${tokenId}_${'A'.repeat(43)}`, apiToken: row };
            if (failure === 'malformed') response = { token: 'malformed', apiToken: row };
        }
        if (url.pathname === '/v1/auth/api-tokens/reapply-profile') {
            const proofs = body.proofs as { tokenId: string; oauthEncryptedContentProof?: string }[] | undefined;
            response = { updatedCount: rows.filter(row => proofs?.some(proof => proof.tokenId === row.tokenId
                && proof.oauthEncryptedContentProof)).length };
        }
        if (url.pathname === '/v1/auth/api-tokens/update') {
            if (updateFailure === 'network') throw new Error('update failed');
            if (updateFailure === 'unsupported') return new Response(null, { status: 501 });
            if (updateFailure === 'scope-denied') {
                return Response.json({ error: 'credential_scope_denied' }, { status: 403 });
            }
            if (updateFailure === 'encryption-unavailable') {
                return Response.json({ error: 'api_token_encryption_unavailable' }, { status: 409 });
            }
            const tokenId = typeof body.tokenId === 'string' ? body.tokenId : '';
            const rowIndex = rows.findIndex((row) => row.tokenId === tokenId);
            if (rowIndex < 0) {
                response = { apiToken: { ...body, tokenId } };
            } else {
                const current = rows[rowIndex]!;
                const storedLabel = PrivateLabelStoredV1Schema.safeParse(body.label);
                const { oauthEncryptedContent, oauthEncryptedContentProof, embedSessionRecipientBinding, ...summaryFields } = body;
                const grant = ApiTokenGrantV1Schema.parse(current.grant);
                const recipient = current.embedSessionRecipient as { publicKey: string } | undefined;
                // The Home keeps a limited token's signed rules and asks for new ones when the rules change.
                if (recipient && embedSessionRecipientBinding === undefined && summaryFields.grant
                    && JSON.stringify(summaryFields.grant) !== JSON.stringify(current.grant)) {
                    return Response.json({ error: EMBED_SESSION_BINDING_REQUIRED_ERROR }, { status: 409 });
                }
                let updatedGrant = grant;
                if (grant.oauth && oauthEncryptedContent !== undefined) {
                    const { encryptedContent: _consent, encryptedContentProof: _proof, ...oauth } = grant.oauth;
                    updatedGrant = { ...grant, oauth: typeof oauthEncryptedContentProof === 'string'
                        ? { ...oauth, encryptedContent: 'via_home', encryptedContentProof: oauthEncryptedContentProof }
                        : oauth };
                }
                rows[rowIndex] = {
                    ...current,
                    ...summaryFields,
                    grant: summaryFields.grant ?? updatedGrant,
                    ...(recipient && embedSessionRecipientBinding !== undefined ? { embedSessionRecipient: { ...recipient,
                        ...(embedSessionRecipientBinding === null ? {} : { binding: embedSessionRecipientBinding }) } } : {}),
                    ...(storedLabel.success
                        ? { label: projectPrivateLabelForRecipientV1({ stored: storedLabel.data, recipientAccountId: account.scope.accountId }) }
                        : {}),
                };
                response = { apiToken: rows[rowIndex] };
            }
            if (updateFailure === 'lost-response') throw new Error('update response lost after commit');
        }
        if (url.pathname.endsWith('/revoke')) {
            if (revokeFailure === 'network') throw new Error('revoke failed');
            const tokenId = typeof body.tokenId === 'string' ? body.tokenId : '';
            const rowIndex = rows.findIndex((row) => row.tokenId === tokenId);
            const revoked = revokeFailure === 'not-revoked' ? false : rowIndex >= 0;
            response = { revoked };
            if (revoked) rows.splice(rowIndex, 1);
        }
        if (url.pathname === '/v1/auth/api-tokens/revoke-all') {
            if (revokeFailure === 'present-user-required') return Response.json({ error: 'present_user_required' }, { status: 403 });
            const revokedCount = rows.length;
            rows.splice(0, rows.length);
            response = { revokedCount };
        }
        return new Response(JSON.stringify(response), { status: 200 });
    });
    const { createApiTokenSettingsController } = await import('./apiTokenSettingsController');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('API token fixture requires an active Account scope');
    const controller = createApiTokenSettingsController({
        execute: (() => {
            const executor = createDefaultActionExecutor();
            return Object.assign(executor.execute, { confirmed: executor.executeConfirmed });
        })(),
        captureActiveAccountScopeLifetime: captureActiveServerAccountScopeLifetime,
        now: Date.now,
    });
    expect(lifetime.isCurrent()).toBe(true);
    return {
        controller,
        requests,
        encryption,
        scope: account.scope,
        artifacts: account.artifacts,
        lifetime,
        setFailure: (next: ApiTokenSettingsControllerHarnessOptions['failure']) => { failure = next; },
        setRevokeFailure: (next: ApiTokenSettingsControllerHarnessOptions['revokeFailure']) => { revokeFailure = next; },
        /** Adds a row to the Home, or replaces the one with the same id. */
        putRow: (row: Readonly<Record<string, unknown>>) => {
            const rowIndex = rows.findIndex((existing) => existing.tokenId === row.tokenId);
            rows.splice(rowIndex < 0 ? rows.length : rowIndex, 1, { ...row });
        },
        readRow: (tokenId: string) => rows.find((row) => row.tokenId === tokenId),
        removeRow: (tokenId: string) => {
            const rowIndex = rows.findIndex((row) => row.tokenId === tokenId);
            if (rowIndex >= 0) rows.splice(rowIndex, 1);
        },
        withdrawCurrentness: () => { failNextCurrentness = true; },
        /** Whether the Home answers the token list from the next read on. */
        setListAvailable: (next: boolean) => { listAvailable = next; },
        setUpdateFailure: (failure: typeof updateFailure) => { updateFailure = failure; },
        /** The Account's recipient-envelope readiness the Home reports from the next read on. */
        setReadiness: (next: 'available' | 'unavailable') => { readiness = next; },
    };
}
