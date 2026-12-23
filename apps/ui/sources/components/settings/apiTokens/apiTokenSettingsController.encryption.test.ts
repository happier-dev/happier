import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
import {
    parseAccountApiTokenCredentialV1,
    AccountApiTokenEncryptionAccessSchema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { openApiTokenEncryptionAccessV1, openApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { decodeBase64 } from '@/encryption/base64';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import {
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
    type ApiTokenSettingsControllerHarnessOptions,
} from './apiTokenSettingsControllerTestHarness';

// The real store and Action graph need a longer cold-transform budget on shared workers.
beforeAll(async () => {
    await import('@/sync/domains/state/storageStore');
    await import('@/sync/ops/actions/defaultActionExecutor');
}, 600_000);
afterEach(async () => {
    await disposeApiTokenSettingsControllerHarnesses();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

async function harness(options: ApiTokenSettingsControllerHarnessOptions = {}) {
    const created = await createApiTokenSettingsControllerHarness(options);
    created.controller.setCreateDraft({ label: 'Integration', expiryPreset: '90d', encryptionAccess: true });
    return created;
}

describe('trusted token UI encryption lifecycle', () => {
    it.each(['plain', 'e2ee'] as const)('opens a plain token-list label only for a persisted %s Account', async (mode) => {
        const row = {
            tokenId: '11111111-1111-4111-8111-111111111111',
            label: { content: { t: 'plain', v: 'Build runner' }, recipientEnvelope: null },
            displayPrefix: 'hap_v1_11111111', createdAt: '2026-09-06T00:00:00.000Z',
            expiresAt: null, lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        };
        const { controller } = await harness({ mode, rows: [row] });
        await controller.refresh();
        // An encrypted Account never shows a plain label's text; the connection stays listed, unnamed.
        expect(controller.getState()).toMatchObject({
            phase: 'ready', listError: null, tokens: [{ ...row, label: mode === 'plain' ? 'Build runner' : '' }],
        });
        expect(controller.getState().encryptionAvailability).toBe('unchecked');
        controller.retire();
    }, 180_000);

    it('keeps a connection whose encrypted label cannot be opened, unnamed, so the person can still withdraw it', async () => {
        const base = {
            displayPrefix: 'hap_v1_22222222', createdAt: '2026-09-06T00:00:00.000Z',
            expiresAt: null, lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        };
        const unreadable = {
            ...base, tokenId: '22222222-2222-4222-8222-222222222222',
            // Well-formed, but sealed to no key this device holds.
            label: {
                content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(7), 'base64') },
                recipientEnvelope: {
                    encryptedDataKey: encodeBase64(new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).fill(9), 'base64'),
                    recipientContentPublicKeyFingerprint: 'a'.repeat(64),
                },
            },
        };
        const { controller } = await harness({ mode: 'e2ee', rows: [unreadable] });
        await controller.refresh();
        expect(controller.getState()).toMatchObject({
            phase: 'ready', listError: null, tokens: [{ tokenId: unreadable.tokenId, label: '' }],
        });
        await expect(controller.revokeToken(unreadable.tokenId)).resolves.toBe(true);
        expect(controller.getState().tokens).toEqual([]);
        controller.retire();
    }, 180_000);

    it('keeps listed rows unnamed and carries the typed reason when the Account context cannot open labels', async () => {
        const row = {
            tokenId: '33333333-3333-4333-8333-333333333333',
            label: {
                content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(7), 'base64') },
                recipientEnvelope: {
                    encryptedDataKey: encodeBase64(new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).fill(9), 'base64'),
                    recipientContentPublicKeyFingerprint: 'a'.repeat(64),
                },
            },
            displayPrefix: 'hap_v1_33333333', createdAt: '2026-09-06T00:00:00.000Z',
            expiresAt: null, lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        };
        const { controller, withdrawCurrentness, setReadiness, requests } = await harness({ mode: 'e2ee', rows: [row] });
        // The Home withdraws the Account's currentness at the HTTP boundary.
        withdrawCurrentness();
        setReadiness('unavailable');
        await controller.refresh();
        const state = controller.getState();
        expect(state, JSON.stringify({ labelFailure: state.labelFailure, paths: requests.map(request => request.path) }))
            .toMatchObject({ phase: 'ready', listError: null, tokens: [{ tokenId: row.tokenId, label: '' }] });
        expect(state.labelFailure, JSON.stringify(requests.map(request => request.path))).toBeTruthy();
        expect(['cancelled', 'scope-retired']).not.toContain(state.labelFailure);
        controller.retire();
    }, 180_000);

    it('never probes encryption currentness during ordinary list refresh', async () => {
        const { controller, requests, withdrawCurrentness } = await harness();
        await controller.refresh();
        expect(requests.some((request) => request.path.endsWith('/currentness'))).toBe(false);
        withdrawCurrentness();
        await controller.refresh();
        expect(requests.some((request) => request.path.endsWith('/currentness'))).toBe(false);
        expect(controller.getState()).toMatchObject({ phase: 'ready' });
        controller.retire();
    }, 180_000);

    it('probes authoritative readiness lazily when encrypted creation is opened', async () => {
        const { controller, requests } = await harness();
        await controller.refreshEncryptionAvailability();
        expect(requests.filter((request) => request.path.endsWith('/currentness'))).toHaveLength(1);
        expect(controller.getState().encryptionAvailability).toBe('ready');
        controller.retire();
    }, 180_000);

    it('tells a plain Account (keyless creation) from an encrypted one whose material is not usable here', async () => {
        const plain = await harness({ mode: 'plain' });
        expect(plain.controller.getState().encryptionAvailability).toBe('unchecked');
        await plain.controller.refreshEncryptionAvailability();
        expect(plain.controller.getState().encryptionAvailability).toBe('plain');
        plain.controller.retire();

        const unavailable = await harness({ readiness: 'unavailable' });
        await unavailable.controller.refreshEncryptionAvailability();
        expect(unavailable.controller.getState().encryptionAvailability).toBe('unavailable');
        unavailable.controller.retire();
    }, 180_000);

    it('keeps Account encryption unreadable while a restored Home has no identity', async () => {
        const { controller, requests } = await harness({ mode: 'plain', omitHomeIdentity: true });
        await controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionAvailability).toBe('unreadable');
        expect(requests.some(entry => entry.path === '/v1/account/encryption/currentness')).toBe(false);
        controller.retire();
    }, 180_000);

    it('seals an Account token label for the current Account and opens only the returned reader projection', async () => {
        const { controller, requests, scope } = await harness({ mode: 'e2ee' });
        controller.setCreateDraft({ label: 'Private deployment', expiryPreset: '90d', encryptionAccess: false });

        await controller.createToken();

        const request = requests.find((entry) => entry.path === '/v1/auth/api-tokens/create');
        expect(request?.body.label).toMatchObject({
            content: { t: 'encrypted' },
            recipients: [expect.objectContaining({ accountId: scope.accountId })],
        });
        expect(JSON.stringify(request?.body.label)).not.toContain('Private deployment');
        expect(controller.getState().reveal?.apiToken.label).toBe('Private deployment');
        controller.retire();
    }, 180_000);

    it('withdraws stale encrypted readiness without blocking ordinary creation', async () => {
        const { controller, withdrawCurrentness } = await harness();
        await controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionAvailability).toBe('ready');
        withdrawCurrentness();
        const refresh = controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionAvailability).toBe('checking');
        await refresh;
        expect(controller.getState()).toMatchObject({
            encryptionAvailability: 'unreadable',
            createDraft: { encryptionAccess: false },
        });

        await controller.createToken();
        expect(controller.getState()).toMatchObject({
            createError: null,
            recoveryTokenId: null,
            reveal: { token: expect.stringMatching(/^hap_v1_/), apiToken: { hasEncryptionAccess: false } },
        });
        controller.retire();
    }, 180_000);

    it('admits ordinary creation while the optional availability read is still in flight', async () => {
        let finish!: () => void;
        const holdCurrentness = new Promise<void>((resolve) => { finish = resolve; });
        const { controller, requests } = await harness({ holdCurrentness });
        controller.setCreateDraft({ label: 'Integration', expiryPreset: '90d', encryptionAccess: false });
        const availability = controller.refreshEncryptionAvailability();
        try {
            await vi.waitFor(() => expect(requests.some((request) => request.path.endsWith('/currentness'))).toBe(true));

            // The optional read is not a mutation: pressing Create must not return
            // silently with no pending state, no error and no notice.
            await controller.createToken();
            expect(controller.getState()).toMatchObject({
                createError: null,
                reveal: { token: expect.stringMatching(/^hap_v1_/) },
            });
        } finally {
            finish();
            await availability;
            controller.retire();
        }
    }, 180_000);

    it('cancels local preparation before dispatch without creating a token', async () => {
        let finish!: () => void;
        const holdCurrentness = new Promise<void>((resolve) => { finish = resolve; });
        const { controller, requests } = await harness({ holdCurrentness });
        const create = controller.createToken();
        await vi.waitFor(() => expect(requests.some((request) => request.path.endsWith('/currentness'))).toBe(true));
        await expect(controller.requestRevealDismiss(async () => true, 'shared')).resolves.toBe(true);
        finish();
        await create;
        expect(requests.some((request) => request.path.endsWith('/create'))).toBe(false);
        expect(controller.getState()).toMatchObject({ reveal: null, recoveryTokenId: null, createPending: false });
        controller.retire();
    }, 180_000);

    it('retains the exact selector and reconciles the committed row after dismissal during dispatch', async () => {
        let finish!: () => void;
        const hold = new Promise<void>((resolve) => { finish = resolve; });
        const { controller, requests } = await harness({ hold });
        const create = controller.createToken();
        await vi.waitFor(() => expect(requests.some((request) => request.path === '/v1/auth/api-tokens/create')).toBe(true));
        await expect(controller.requestRevealDismiss(async () => true, 'shared')).resolves.toBe(true);
        finish();
        await create;
        const createRequest = requests.find((request) => request.path === '/v1/auth/api-tokens/create');
        expect(controller.getState()).toMatchObject({
            reveal: null,
            createPending: false,
            createError: 'outcome_unknown',
            recoveryTokenId: createRequest?.body.tokenId,
            tokens: [expect.objectContaining({ tokenId: createRequest?.body.tokenId })],
        });
        expect(requests.filter((request) => request.path.endsWith('/list'))).toHaveLength(1);
        controller.retire();
    }, 180_000);

    it('suppresses all late results after the captured Account retires', async () => {
        let finish!: () => void;
        const hold = new Promise<void>((resolve) => { finish = resolve; });
        const { controller, requests } = await harness({ hold });
        const create = controller.createToken();
        await vi.waitFor(() => expect(requests.some((request) => request.path === '/v1/auth/api-tokens/create')).toBe(true));
        const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        retireActiveServerAccountScopeLifetime();
        finish();
        await create;
        expect(controller.getState()).toMatchObject({ reveal: null, tokens: [], recoveryTokenId: null, createPending: false });
        controller.retire();
    }, 180_000);

    it('preserves ordinary token access after unsupported encrypted creation', async () => {
        const { controller, requests } = await harness({ failure: 'unsupported' });
        await controller.createToken();
        expect(controller.getState()).toMatchObject({ createError: 'unsupported', recoveryTokenId: null, reveal: null });
        expect(requests.filter((request) => request.path.endsWith('/create'))).toHaveLength(1);
        controller.retire();
    }, 180_000);

    it.each(['conflict', 'account-disabled'] as const)('keeps known %s refusal typed and recovery-free', async (failure) => {
        const { controller } = await harness({ failure });
        await controller.createToken();
        expect(controller.getState()).toMatchObject({
            createError: failure === 'conflict' ? 'api_token_id_conflict' : 'account-disabled',
            recoveryTokenId: null,
            reveal: null,
        });
        controller.retire();
    }, 180_000);

    it('uses a fresh UUID when the user explicitly retries a pre-effect collision', async () => {
        const { controller, requests } = await harness({ failure: 'conflict' });
        await controller.createToken();
        await controller.createToken();
        const createIds = requests
            .filter((request) => request.path === '/v1/auth/api-tokens/create')
            .map((request) => request.body.tokenId);
        expect(createIds).toHaveLength(2);
        expect(createIds[0]).not.toBe(createIds[1]);
        expect(controller.getState().recoveryTokenId).toBeNull();
        controller.retire();
    }, 180_000);

    it.each([undefined, 1])('reveals only a correctly bound compound credential (switch witness %s)', async (accountScopedWriteV2At) => {
        const { controller, requests, encryption } = await harness({ accountScopedWriteV2At });
        // The sheet's Encryption access copy follows the wrapper a full token will actually receive.
        await controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionIssuesContentRoot).toBe(accountScopedWriteV2At !== undefined);
        await controller.createToken();
        expect(controller.getState().createError, requests.map(({ path }) => path).join(', ')).toBeNull();
        const created = requests.find((request) => request.path === '/v1/auth/api-tokens/create');
        expect(created).toBeDefined();
        // The canonical create input carries the selector once, at the top level,
        // and the optional encryption arm is exactly `{ access }`.
        expect(typeof created!.body.tokenId).toBe('string');
        expect(Object.keys(created!.body.encryption as object)).toEqual(['access']);
        const reveal = controller.getState().reveal;
        expect(reveal?.token).toMatch(/^hapc_v1_/);
        const parsed = parseAccountApiTokenCredentialV1(reveal!.token);
        expect(parsed).not.toBeNull();
        expect(JSON.stringify(requests)).not.toContain(reveal!.token);
        expect(JSON.stringify(requests)).not.toContain(parsed!.wrappingSecret);
        const encryptionAccess = AccountApiTokenEncryptionAccessSchema.parse(Reflect.get(created!.body.encryption as object, 'access'));
        const context = { serverIdentityId: parsed!.serverIdentityId, accountId: parsed!.accountId,
            tokenId: String(created!.body.tokenId), contentPublicKey: parsed!.contentPublicKey };
        const wrappingSecret = decodeBase64(parsed!.wrappingSecret, 'base64url');
        expect(encryptionAccess.v).toBe(accountScopedWriteV2At === undefined ? 1 : 2);
        if (encryptionAccess.v === 2) {
            expect(parsed!.accountXWingPublicKey).toBe(encryptionAccess.accountXWingPublicKey);
            expect(await openApiTokenEncryptionAccessV2({
                context: { ...context, accountXWingPublicKey: parsed!.accountXWingPublicKey! }, wrappingSecret, encryptionAccess,
            })).toEqual({ contentPrivateKey: encryption!.getContentPrivateKey(), contentRoot: await encryption!.copyCurrentAccountContentRoot() });
        } else if (encryptionAccess.v === 1) {
            expect(parsed!.accountXWingPublicKey).toBeUndefined();
            expect(openApiTokenEncryptionAccessV1({ context, wrappingSecret, encryptionAccess })).toEqual(encryption!.getContentPrivateKey());
        }
        controller.clearReveal();
        expect(controller.getState().reveal).toBeNull();
        controller.retire();
    }, 180_000);

    it.each(['network', 'malformed'] as const)('preserves the requested UUID only after outcome-unknown %s settlement', async (failure) => {
        const { controller, requests } = await harness({ failure });
        await controller.createToken();
        const created = requests.find((request) => request.path === '/v1/auth/api-tokens/create');
        const tokenId = created?.body.tokenId;
        expect(controller.getState()).toMatchObject({ reveal: null, createPending: false, recoveryTokenId: tokenId });
        expect(controller.getState().recoveryTokenId).toBeTruthy();
        expect(requests.filter((request) => request.path.endsWith('/create'))).toHaveLength(1);
        await controller.refresh();
        await controller.revokeToken(controller.getState().recoveryTokenId!);
        expect(requests.find((request) => request.path.endsWith('/revoke'))?.body).toEqual({ tokenId });
        expect(controller.getState().recoveryTokenId).toBeNull();
        controller.retire();
    }, 180_000);

    it('clears recovery after a mismatched response is absent from the authoritative list', async () => {
        const { controller, requests } = await harness({ failure: 'mismatch' });
        await controller.createToken();
        const created = requests.find((request) => request.path === '/v1/auth/api-tokens/create');
        const requestedTokenId = created?.body.tokenId;
        expect(requestedTokenId).toBeTruthy();
        expect(controller.getState()).toMatchObject({
            createError: 'invalid_response',
            recoveryTokenId: null,
            reveal: null,
        });
        expect(requests.filter((request) => request.path.endsWith('/create'))).toHaveLength(1);
        expect(requests.filter((request) => request.path.endsWith('/list'))).toHaveLength(1);
        expect(requests.some((request) => request.path.endsWith('/revoke'))).toBe(false);
        controller.retire();
    }, 180_000);
});
