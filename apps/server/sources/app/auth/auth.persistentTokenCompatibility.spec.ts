import { afterEach, describe, expect, it, vi } from "vitest";
import * as crypto from "crypto";
import * as privacyKit from "privacy-kit";
import { decodeProtectedHeader } from 'jose';
import { createReleasedTokenGenerator } from '../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { auth } from "./auth";

import { applyEnvValues, restoreEnv, snapshotEnv } from "@/app/api/testkit/env";

vi.mock("crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("crypto")>();
    // Count OS KDF work while retaining real derivation, signing and verification.
    return { ...actual, pbkdf2: vi.fn(actual.pbkdf2) };
});

const verifySignature = vi.hoisted(() => vi.fn());
vi.mock("privacy-kit", async (importOriginal) => {
    const actual = await importOriginal<typeof import("privacy-kit")>();
    const { createPersistentToken, createReleasedPersistentTokenVerifier } = actual;
    return {
        ...actual,
        createPersistentToken: async (...args: Parameters<typeof createPersistentToken>) => {
            const tokens = await createPersistentToken(...args);
            return { ...tokens, verify: (...input: Parameters<typeof tokens.verify>) => {
                verifySignature();
                return tokens.verify(...input);
            } };
        },
        createReleasedPersistentTokenVerifier: async (...args: Parameters<typeof createReleasedPersistentTokenVerifier>) => {
            const verifier = await createReleasedPersistentTokenVerifier(...args);
            return { verify: (...input: Parameters<typeof verifier.verify>) => {
                verifySignature();
                return verifier.verify(...input);
            } };
        },
    };
});

const dbAccountFindUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/storage/db", async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import("@/app/api/testkit/dbMocks");
    // Only persistent database IO is replaced; auth and inTx retain their real logic.
    const boundary = {
        ...inTxPostgresControlStatementMock,
        account: {
            findUnique: (...args: unknown[]) => dbAccountFindUniqueMock(...args),
        },
    };
    const { wrapDb } = createDbTransactionMock(() => boundary);
    return { db: wrapDb(boundary) };
});

const MASTER_SECRET = "compat-probe-0";

// Generated from the immutable privacy-kit@0.0.25 npm artifact under Node 22,
// with time fixed to 2000-01-01. This is the original attempt-0 signing key.
const LEGACY_NODE_TOKEN =
    "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJsZWdhY3ktbm9kZS11c2VyIiwicHJvdmVuYW5jZSI6InByaXZhY3kta2l0LTAuMC4yNS1ub2RlIiwiaWF0Ijo5NDY2ODQ4MDAsIm5iZiI6OTQ2Njg0ODAwLCJpc3MiOiJoYW5keSIsImp0aSI6ImM5YjFiMTNjLTk5MjUtNDBmYy1iMDE5LWFlMzRiNDg2NzUxNyJ9.fxMFx-QExdVNDwOMMXIo34aVn_YoWk9gH5w_AfAcE0yh6xxR2dsVfizBJ1zix6ZygEPgQpv_RIFE-5h9xf-OCw";

// Generated from the same npm artifact under Bun 1.3.5 using Happier's
// historical retry loop. Bun rejected attempts 0-4 and signed with attempt 5.
const LEGACY_BUN_RETRY_TOKEN =
    "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJsZWdhY3ktYnVuLXVzZXIiLCJwcm92ZW5hbmNlIjoicHJpdmFjeS1raXQtMC4wLjI1LWJ1bi0xLjMuNSIsImlhdCI6OTQ2Njg0ODAwLCJuYmYiOjk0NjY4NDgwMCwiaXNzIjoiaGFuZHkiLCJqdGkiOiIzOGJkNGRhZS0yYjBhLTRiNzMtOTJkYy01NWJjZWNhNjdiZjMifQ.DN0v0CTRRGFOa8HYdpIruS90qDCbgaaLFaY0RGn7kzEh-J7_wlOf-QHaKFLf12xRc67Sn8IhIkg3zgfo7xM7CQ";

describe("auth persistent token compatibility", () => {
    const envBackup = snapshotEnv();

    afterEach(() => {
        restoreEnv(envBackup);
        dbAccountFindUniqueMock.mockReset();
        vi.clearAllMocks();
        vi.resetModules();
    });

    it("defers legacy derivation until a primary miss and preserves historical signers", async () => {
        applyEnvValues({
            HANDY_MASTER_SECRET: MASTER_SECRET,
            AUTH_TOKEN_CACHE_MAX_ENTRIES: "0",
            // This retired setting must not be able to disable the read path.
            HAPPIER_AUTH_SEED_COMPAT_ATTEMPTS: "1",
        });
        dbAccountFindUniqueMock.mockResolvedValue({ tokenEpoch: 0, status: "active" });

        const derivations = vi.mocked(crypto.pbkdf2);
        const startedAt = performance.now();
        await auth.init();
        console.info("auth startup KDF measurement", {
            derivations: derivations.mock.calls.length,
            elapsedMs: Math.round(performance.now() - startedAt),
        });
        // One key each for sign-ins, admitted Actions and OAuth state.
        expect(derivations).toHaveBeenCalledTimes(3);

        await expect(auth.verifyLegacyHomeToken(LEGACY_NODE_TOKEN)).resolves.toEqual({
            userId: "legacy-node-user",
            extras: { provenance: "privacy-kit-0.0.25-node" },
            authTokenKind: "account",
            authority: "present_user",
            authTokenMintedAuthority: "present_user",
            tokenEpoch: 0,
            legacy: true,
            legacySignIn: true,
        });
        expect(derivations).toHaveBeenCalledTimes(4);

        const legacyStartedAt = performance.now();
        const concurrentLegacy = auth.verifyLegacyHomeToken(LEGACY_BUN_RETRY_TOKEN);
        await expect(auth.verifyLegacyHomeToken(LEGACY_BUN_RETRY_TOKEN)).resolves.toEqual({
            userId: "legacy-bun-user",
            extras: { provenance: "privacy-kit-0.0.25-bun-1.3.5" },
            authTokenKind: "account",
            authority: "present_user",
            authTokenMintedAuthority: "present_user",
            tokenEpoch: 0,
            legacy: true,
            legacySignIn: true,
        });
        await expect(concurrentLegacy).resolves.toMatchObject({ userId: "legacy-bun-user" });
        console.info("auth first legacy KDF measurement", {
            derivations: derivations.mock.calls.length - 4,
            elapsedMs: Math.round(performance.now() - legacyStartedAt),
        });
        // The pinned Bun fixture rejected attempts 0-4 and signed with attempt 5.
        expect(derivations).toHaveBeenCalledTimes(10);
        await expect(auth.verifyLegacyHomeToken(LEGACY_BUN_RETRY_TOKEN)).resolves.toMatchObject({
            userId: "legacy-bun-user",
        });
        await expect(auth.verifyLegacyHomeToken("malformed")).resolves.toBeNull();
        expect(derivations).toHaveBeenCalledTimes(10);

        verifySignature.mockClear();
        await expect(auth.verifyTokenForRoute(LEGACY_NODE_TOKEN)).resolves.toMatchObject({
            userId: "legacy-node-user", legacy: true,
        });
        expect(verifySignature).toHaveBeenCalledTimes(1);
        await expect(auth.verifyToken(LEGACY_NODE_TOKEN)).resolves.toBeNull();

        // A token of an unreleased 0.3 build has 0.2's signature but names its origin.
        const released = await createReleasedTokenGenerator({ service: "handy", seed: MASTER_SECRET });
        const unreleased = await released.new({ user: "new-user", extras: {
            tokenEpoch: 0, provenance: { v: 1, kind: "account", authority: "present_user" },
        } });
        await expect(auth.verifyTokenForRoute(unreleased)).resolves.toBeNull();

        const issued = await auth.createToken(
            "new-user",
            { source: "canonical" },
            { signIn: { none: "readiness" }, kind: "account", authority: "present_user" },
        );
        expect(decodeProtectedHeader(issued)).toEqual({ alg: "HS256" });
        verifySignature.mockClear();
        await expect(auth.verifyToken(issued)).resolves.toMatchObject({
            userId: "new-user", extras: { source: "canonical" },
        });
        expect(verifySignature).toHaveBeenCalledTimes(1);
        // The header selects the checker. Another algorithm or a released form with a key ID reaches none.
        const [, claims, signature] = issued.split(".");
        for (const header of [{ alg: "HS512" }, { alg: "none" }, { alg: "EdDSA", kid: "active" }]) {
            const relabelled = Buffer.from(JSON.stringify(header)).toString("base64url");
            await expect(auth.verifyTokenForRoute(`${relabelled}.${claims}.${signature}`)).resolves.toBeNull();
        }
        expect(verifySignature).toHaveBeenCalledTimes(1);
    }, 60_000);

    it('signs with the independent active key ID and verifies the previous key after rotation', async () => {
        const keyA = { id: 'auth-a', secret: 'independent-auth-key-a' };
        const keyB = { id: 'auth-b', secret: 'independent-auth-key-b' };
        applyEnvValues({
            HANDY_MASTER_SECRET: MASTER_SECRET,
            HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: keyA, previous: [] }),
            AUTH_TOKEN_CACHE_MAX_ENTRIES: '0',
        });
        dbAccountFindUniqueMock.mockResolvedValue({ tokenEpoch: 0, status: 'active' });
        const { auth: initialAuth } = await import('./auth');
        await initialAuth.init();
        const oldToken = await initialAuth.createToken('account-1', undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        expect(decodeProtectedHeader(oldToken).kid).toBe('auth-a');
        const unknownKeyId = await privacyKit.createPersistentToken({
            service: 'handy', seed: keyA.secret, keyId: 'unknown',
        });
        await expect(initialAuth.verifyToken(await unknownKeyId.new({ user: 'account-1' }))).resolves.toBeNull();

        applyEnvValues({ HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: keyB, previous: [keyA] }) });
        vi.resetModules();
        const { auth: rotatedAuth } = await import('./auth');
        await rotatedAuth.init();
        const newToken = await rotatedAuth.createToken('account-1', undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        expect(decodeProtectedHeader(newToken).kid).toBe('auth-b');
        await expect(rotatedAuth.verifyToken(oldToken)).resolves.toMatchObject({ userId: 'account-1' });
        await expect(rotatedAuth.verifyToken(newToken)).resolves.toMatchObject({ userId: 'account-1' });
        const swapped = await privacyKit.createPersistentToken({ service: 'handy', seed: keyA.secret, keyId: 'auth-b' });
        await expect(rotatedAuth.verifyTokenForRoute(await swapped.new({ user: 'account-1' }))).resolves.toBeNull();

        applyEnvValues({ HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: keyB, previous: [] }) });
        vi.resetModules();
        const { auth: retiredAuth } = await import('./auth');
        await retiredAuth.init();
        await expect(retiredAuth.verifyToken(oldToken)).resolves.toBeNull();
        await expect(retiredAuth.verifyLegacyHomeToken(LEGACY_NODE_TOKEN)).resolves.toMatchObject({ userId: 'legacy-node-user' });
    }, 60_000);

    it('retires only kid-less Account tokens after explicit opt-in', async () => {
        const testKey = () => crypto.randomBytes(32).toString('hex');
        const oldSecret = testKey();
        const previous = { id: 'previous', secret: testKey() };
        const active = { id: 'active', secret: testKey() };
        const accountId = 'retained-account';
        const scope = { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' } as const;
        dbAccountFindUniqueMock.mockResolvedValue({ tokenEpoch: 0, status: 'active' });

        async function startAuth(keyring?: string, retire?: string) {
            applyEnvValues({
                HANDY_MASTER_SECRET: oldSecret,
                HAPPIER_SERVER_AUTH_KEYRING: keyring,
                HAPPIER_SERVER_STORAGE_KEYRING: undefined,
                HAPPIER_SERVER_AUTH_RETIRE_LEGACY_TOKENS: retire,
            });
            vi.resetModules();
            const { auth: startedAuth } = await import('./auth');
            await startedAuth.init();
            return startedAuth;
        }

        const initial = await startAuth();
        const kidless = await initial.createToken(accountId, undefined, scope);
        const prior = await startAuth(JSON.stringify({ active: previous }));
        const previousToken = await prior.createToken(accountId, undefined, scope);
        const rotatedKeyring = JSON.stringify({ active, previous: [previous] });
        const compatible = await startAuth(rotatedKeyring);
        const currentToken = await compatible.createToken(accountId, undefined, scope);
        await expect(compatible.verifyTokenForRoute(kidless)).resolves.toMatchObject({ userId: accountId });
        const stored = await (await createReleasedTokenGenerator({ service: 'handy', seed: oldSecret })).new({ user: accountId });
        await expect(compatible.verifyTokenForRoute(stored)).resolves.toMatchObject({ userId: accountId, legacy: true });

        const retired = await startAuth(rotatedKeyring, '1');
        await expect(retired.verifyTokenForRoute(kidless)).resolves.toBeNull();
        await expect(retired.verifyTokenForRoute(stored)).resolves.toBeNull();
        await expect(retired.verifyTokenForRoute(previousToken)).resolves.toMatchObject({ userId: accountId });
        await expect(retired.verifyTokenForRoute(currentToken)).resolves.toMatchObject({ userId: accountId });
        await expect(startAuth(undefined, '1')).rejects.toThrow('HAPPIER_SERVER_AUTH_KEYRING');
    }, 60_000);

    it('refuses to reuse a storage secret as the active signing key', async () => {
        applyEnvValues({
            HANDY_MASTER_SECRET: MASTER_SECRET,
            HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: { id: 'auth', secret: 'shared-secret' }, previous: [] }),
            HAPPIER_SERVER_STORAGE_KEYRING: JSON.stringify({ active: { id: 'storage', secret: 'shared-secret' }, previous: [] }),
        });
        vi.resetModules();
        const { auth: isolatedAuth } = await import('./auth');
        await expect(isolatedAuth.init()).rejects.toThrow('Auth signing key must differ from storage sealing keys');
    });

});
