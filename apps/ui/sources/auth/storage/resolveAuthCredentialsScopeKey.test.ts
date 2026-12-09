import { describe, expect, it, vi } from 'vitest';

// Counting seam over the real hash: the output stays the real digest, only the work done is observed.
const hashCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('@noble/hashes/sha2.js', async (importOriginal) => {
    const original = await importOriginal<typeof import('@noble/hashes/sha2.js')>();
    return { ...original, sha256: Object.assign((message: Uint8Array) => { hashCalls.count += 1; return original.sha256(message); }, original.sha256) };
});

import { resolveAuthCredentialsScopeKey } from './resolveAuthCredentialsScopeKey';

describe('resolveAuthCredentialsScopeKey', () => {
    it('scopes token-only credentials without requiring or embedding encryption material', () => {
        const credentials = {
            token: 'RAW_TOKEN_ONLY_VALUE_THAT_MUST_NOT_APPEAR',
        } as const;

        const scopeKey = resolveAuthCredentialsScopeKey(credentials);

        expect(scopeKey).toContain('token-only');
        expect(scopeKey).not.toContain(credentials.token);
        expect(resolveAuthCredentialsScopeKey({ ...credentials })).toBe(scopeKey);
        expect(resolveAuthCredentialsScopeKey({ token: `${credentials.token}_changed` })).not.toBe(scopeKey);
    });

    it('does not embed raw legacy credential material', () => {
        const credentials = {
            token: 'RAW_TOKEN_VALUE_THAT_MUST_NOT_APPEAR_IN_SCOPE_KEY',
            secret: 'RAW_SECRET_VALUE_THAT_MUST_NOT_APPEAR_IN_SCOPE_KEY',
        } as const;

        const scopeKey = resolveAuthCredentialsScopeKey(credentials);

        expect(scopeKey).toContain('legacy');
        expect(scopeKey).not.toContain(credentials.token);
        expect(scopeKey).not.toContain(credentials.secret);
        expect(resolveAuthCredentialsScopeKey({ ...credentials })).toBe(scopeKey);
        expect(resolveAuthCredentialsScopeKey({ ...credentials, secret: `${credentials.secret}_changed` })).not.toBe(scopeKey);
    });

    it('does not embed raw data-key credential material', () => {
        const credentials = {
            token: 'RAW_DATA_KEY_TOKEN_VALUE_THAT_MUST_NOT_APPEAR',
            encryption: {
                publicKey: 'RAW_PUBLIC_KEY_VALUE_THAT_MUST_NOT_APPEAR',
                machineKey: 'RAW_MACHINE_KEY_VALUE_THAT_MUST_NOT_APPEAR',
            },
        } as const;

        const scopeKey = resolveAuthCredentialsScopeKey(credentials);

        expect(scopeKey).toContain('data-key');
        expect(scopeKey).not.toContain(credentials.token);
        expect(scopeKey).not.toContain(credentials.encryption.publicKey);
        expect(scopeKey).not.toContain(credentials.encryption.machineKey);
        expect(resolveAuthCredentialsScopeKey({ ...credentials })).toBe(scopeKey);
        expect(resolveAuthCredentialsScopeKey({
            ...credentials,
            encryption: {
                ...credentials.encryption,
                machineKey: `${credentials.encryption.machineKey}_changed`,
            },
        })).not.toBe(scopeKey);
    });

    it('holds a data-key scope through bootstrap and rotation of the same sign-in', () => {
        const token = (sub: string, sid: string, jti: string) => `e30.${Buffer.from(JSON.stringify({
            sub, sid, jti, tokenEpoch: 0,
            provenance: { v: 1, kind: 'account', authority: 'present_user' },
        })).toString('base64url')}.signature`;
        const original = {
            token: token('account-a', 'sign-in-a', 'before-bootstrap'),
            encryption: { publicKey: 'public', machineKey: 'machine', contentRoot: 'root' },
        };
        const bootstrapped = { ...original, token: token('account-a', 'sign-in-a', 'after-bootstrap'), refreshCredential: 'first-refresh' };
        const renewed = { ...bootstrapped, token: token('account-a', 'sign-in-a', 'after-renewal'), refreshCredential: 'next-refresh' };
        const scope = resolveAuthCredentialsScopeKey(original);
        expect(resolveAuthCredentialsScopeKey(bootstrapped)).toBe(scope);
        expect(resolveAuthCredentialsScopeKey(renewed)).toBe(scope);
        expect(resolveAuthCredentialsScopeKey({ ...renewed, token: token('account-a', 'sign-in-b', 'new-sign-in') })).not.toBe(scope);
        expect(resolveAuthCredentialsScopeKey({ ...renewed, token: token('account-b', 'sign-in-a', 'new-account') })).not.toBe(scope);
        expect(resolveAuthCredentialsScopeKey({ ...renewed,
            encryption: { ...renewed.encryption, contentRoot: 'replacement-root' } })).not.toBe(scope);
    });

    it('fingerprints one credentials object once however many requests resolve its scope', () => {
        const credentials = { token: 'HOT_PATH_TOKEN', encryption: { publicKey: 'HOT_PATH_PUBLIC', machineKey: 'HOT_PATH_MACHINE' } } as const;
        const before = hashCalls.count;
        const first = resolveAuthCredentialsScopeKey(credentials);
        const afterFirst = hashCalls.count;
        for (let request = 0; request < 50; request += 1) expect(resolveAuthCredentialsScopeKey(credentials)).toBe(first);
        expect(hashCalls.count).toBe(afterFirst);
        expect(afterFirst - before).toBeGreaterThan(0);
        // A different credentials object (rotated material) is fingerprinted afresh.
        expect(resolveAuthCredentialsScopeKey({ ...credentials, token: 'HOT_PATH_TOKEN_ROTATED' })).not.toBe(first);
        expect(hashCalls.count).toBeGreaterThan(afterFirst);
    });
});
