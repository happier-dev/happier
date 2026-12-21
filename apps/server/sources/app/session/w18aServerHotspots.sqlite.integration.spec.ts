import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { FeatureGatesSchema } from '@happier-dev/protocol/features/payload/featureGatesSchema';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { featuresSchema } from '@/app/features/types';
import { resolveFeaturesFromEnv } from '@/app/features/registry';
import {
    resolveServerFeatureGate,
    resolveServerFeaturePayload,
} from '@/app/features/catalog/resolveServerFeaturePayload';
import { serverFeatureRegistry } from '@/app/features/catalog/serverFeatureRegistry';
import { composeHomeConfigEnv } from '@/app/home/settings/homeConfigOverlay';
import {
    initializeSessionSystemRecordsProtocolV1Activation,
    resetSessionSystemRecordsProtocolV1ActivationForTests,
    SESSION_SYSTEM_RECORDS_CONTRACT_MIGRATION,
} from '@/app/session/systemRecords/sessionSystemRecordProtocolContract';
import {
    createAccountSignInInTx,
    readSignedAccountSignIn,
    revokeAccountSignInInTx,
} from '@/app/auth/accountSignIns';
import { auth } from '@/app/auth/auth';
import { verifyRequestPrincipal } from '@/app/api/utils/verifyRequestPrincipal';

describe('W18-A server hotspot contracts (unit + SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w18a-hotspots-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        resetSessionSystemRecordsProtocolV1ActivationForTests();
        await harness?.close();
    });

    afterEach(() => {
        vi.useRealTimers();
        resetSessionSystemRecordsProtocolV1ActivationForTests();
    });

    it('Item 2: memoizes resolveFeaturesFromEnv across fresh HomeConfigOverlay proxies and invalidates immediately on env, system-records, or signing-key expiry changes', async () => {
        const parseSpy = vi.spyOn(featuresSchema, 'safeParse');
        try {
            const baseEnv: NodeJS.ProcessEnv = {
                HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            };
            const makeOverlay = (settingsValues: Record<string, unknown> = {}) => composeHomeConfigEnv(
                { base: baseEnv, settingsValues, policyValues: {}, openedSecrets: {} },
                { snapshot: true },
            );

            // Warm call + 4 repeated calls on distinct overlay proxy instances with identical effective values.
            const first = resolveFeaturesFromEnv(makeOverlay());
            const callsAfterFirst = parseSpy.mock.calls.length;
            expect(callsAfterFirst).toBe(1);

            for (let i = 0; i < 4; i++) {
                const repeated = resolveFeaturesFromEnv(makeOverlay());
                expect(repeated).toEqual(first);
                // Mutating the returned object must never corrupt cached entries.
                repeated.features.teams.enabled = false;
                repeated.capabilities.auth.misconfig.push({
                    code: 'mutated_by_caller',
                    message: 'test',
                    kind: 'test',
                    envVars: [],
                });
            }
            expect(parseSpy.mock.calls.length).toBe(1);

            const afterMutation = resolveFeaturesFromEnv(makeOverlay());
            expect(afterMutation.features.teams.enabled).toBe(true);
            expect(afterMutation.capabilities.auth.misconfig).toEqual(first.capabilities.auth.misconfig);
            expect(parseSpy.mock.calls.length).toBe(1);

            // Mutating a tracked env key invalidates immediately.
            baseEnv.HAPPIER_FEATURE_TEAMS__ENABLED = '0';
            const disabled = resolveFeaturesFromEnv(makeOverlay());
            expect(disabled.features.teams.enabled).toBe(false);
            expect(parseSpy.mock.calls.length).toBe(2);

            // Returning to the first effective config reuses the bounded LRU entry (still 2 parses).
            const overlayEnabled = resolveFeaturesFromEnv({
                ...baseEnv,
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            });
            expect(overlayEnabled.features.teams.enabled).toBe(true);
            expect(parseSpy.mock.calls.length).toBe(2);

            // A novel config value misses the cache and invalidates immediately (3rd parse).
            const novelConfig = resolveFeaturesFromEnv({
                ...baseEnv,
                HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '0',
            });
            expect(novelConfig.features.deployments.enabled).toBe(false);
            expect(parseSpy.mock.calls.length).toBe(3);

            // System records protocol activation state flip invalidates immediately.
            expect(resolveFeaturesFromEnv(makeOverlay()).capabilities.session.systemRecords).toBeUndefined();
            await initializeSessionSystemRecordsProtocolV1Activation({
                $queryRawUnsafe: async () => [{ migration_name: SESSION_SYSTEM_RECORDS_CONTRACT_MIGRATION }],
                sessionSystemRecord: { findMany: async () => [] },
            } as never);
            const withSystemRecords = resolveFeaturesFromEnv(makeOverlay());
            expect(withSystemRecords.capabilities.session.systemRecords).toEqual({ protocolVersions: [1] });
            expect(withSystemRecords.features.sessions.board.enabled).toBe(true);

            // Signing key expiry invalidates immediately once clock passes expiresAt.
            vi.useFakeTimers();
            vi.setSystemTime(new Date(1_800_000_000_000));
            const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
            const signingEnv: NodeJS.ProcessEnv = {
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: 'k1',
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: Buffer.from(keyPair.secretKey).toString('base64url'),
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY: Buffer.from(keyPair.publicKey).toString('base64url'),
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT: String(1_800_000_010_000),
            };
            const beforeExpiry = resolveFeaturesFromEnv(signingEnv);
            expect(beforeExpiry.features.machines.peerMediation.enabled).toBe(true);
            vi.setSystemTime(new Date(1_800_000_020_000));
            const afterExpiry = resolveFeaturesFromEnv(signingEnv);
            expect(afterExpiry.features.machines.peerMediation.enabled).toBe(false);

            // Custom resolver arrays are never memoized across calls.
            let customCalls = 0;
            const customResolver = () => {
                customCalls += 1;
                return { features: { teams: { enabled: customCalls % 2 === 1 } } };
            };
            expect(resolveServerFeaturePayload({}, [customResolver]).features.teams.enabled).toBe(true);
            expect(resolveServerFeaturePayload({}, [customResolver]).features.teams.enabled).toBe(false);
            expect(customCalls).toBe(2);
        } finally {
            parseSpy.mockRestore();
        }
    });

    it('Item 2: memoizes resolveServerFeatureGate by tracked env keys and invalidates on env or system-records change', async () => {
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const gateParseSpy = vi.spyOn(FeatureGatesSchema, 'safeParse');
        try {
            const env: NodeJS.ProcessEnv = { HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1' };
            expect(resolveServerFeatureGate(env, serverFeatureRegistry, 'deployments')).toBe(true);
            stringifySpy.mockClear();
            gateParseSpy.mockClear();

            for (let i = 0; i < 5; i++) {
                expect(resolveServerFeatureGate({ ...env }, serverFeatureRegistry, 'deployments')).toBe(true);
            }
            // Cache hit must not serialize merged features or re-parse FeatureGatesSchema.
            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(gateParseSpy).toHaveBeenCalledTimes(0);

            env.HAPPIER_FEATURE_DEPLOYMENTS__ENABLED = '0';
            expect(resolveServerFeatureGate(env, serverFeatureRegistry, 'deployments')).toBe(false);

            // System records state flip must invalidate sessions.board gate immediately.
            expect(resolveServerFeatureGate({}, serverFeatureRegistry, 'sessions.board')).toBe(false);
            await initializeSessionSystemRecordsProtocolV1Activation({
                $queryRawUnsafe: async () => [{ migration_name: SESSION_SYSTEM_RECORDS_CONTRACT_MIGRATION }],
                sessionSystemRecord: { findMany: async () => [] },
            } as never);
            expect(resolveServerFeatureGate({}, serverFeatureRegistry, 'sessions.board')).toBe(true);
        } finally {
            stringifySpy.mockRestore();
            gateParseSpy.mockRestore();
        }
    });

    it('Item 3: readSignedAccountSignIn preserves SQLite parity and instant revocation on revoke, tokenEpoch bump, and account disable', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const signInId = await inTx(tx => createAccountSignInInTx(tx, {
            accountId: account.id,
            kind: 'account',
            method: 'key_challenge',
        }));

        try {
            const read1 = await readSignedAccountSignIn(db, account.id, signInId);
            expect(read1).toEqual({
                signIn: { id: signInId, label: null, lastSeenAt: null, machineId: null },
                account: { tokenEpoch: 0, status: 'active', encryptionMode: 'plain', settingsVersion: 0 },
            });

            // Token epoch increment must be observed immediately.
            await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } });
            const read2 = await readSignedAccountSignIn(db, account.id, signInId);
            expect(read2?.account.tokenEpoch).toBe(1);

            // Account suspension must be observed immediately.
            await db.account.update({ where: { id: account.id }, data: { status: 'suspended' } });
            const read3 = await readSignedAccountSignIn(db, account.id, signInId);
            expect(read3?.account.status).toBe('suspended');

            // Sign-in revocation must return null immediately.
            const revoked = await inTx(tx => revokeAccountSignInInTx(tx, account.id, signInId));
            expect(revoked).toBe(true);
            expect(await readSignedAccountSignIn(db, account.id, signInId)).toBeNull();
        } finally {
            await db.accountSignIn.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('Item 3: verifyRequestPrincipal validates provenance and authority strictly fail-closed on V1, V2, and malformed credentials', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined, {
            kind: 'account',
            authority: 'present_user',
            signIn: 'new',
            authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
        });

        try {
            const verified = await verifyRequestPrincipal({
                authorizationHeader: `Bearer ${token}`,
                allowLegacyHomeToken: false,
                readEnv: async () => process.env,
            });
            expect(verified.status).toBe('verified');
            if (verified.status === 'verified') {
                expect(verified.principal.accountId).toBe(account.id);
                expect(verified.principal.kind).toBe('account');
                expect(verified.principal.authority).toBe('present_user');
                expect(verified.principal.authenticationEvidence).toEqual([
                    { kind: 'home_method', methodId: 'key_challenge' },
                ]);
            }

            // Fail-closed on malformed authority / non-canonical kind-authority / duplicate evidence.
            const spy = vi.spyOn(auth, 'verifyTokenDisposition');
            try {
                spy.mockResolvedValueOnce({
                    status: 'verified',
                    credential: {
                        userId: account.id,
                        tokenEpoch: 0,
                        authTokenKind: 'account',
                        authTokenMintedAuthority: 'account_automation',
                        authority: 'account_automation',
                        legacy: false,
                    } as never,
                });
                expect(await verifyRequestPrincipal({
                    authorizationHeader: 'Bearer fake-bad-authority',
                    allowLegacyHomeToken: false,
                    readEnv: async () => process.env,
                })).toEqual({ status: 'invalid' });

                spy.mockResolvedValueOnce({
                    status: 'verified',
                    credential: {
                        userId: account.id,
                        tokenEpoch: 0,
                        authTokenKind: 'account',
                        authTokenMintedAuthority: 'present_user',
                        authority: 'present_user',
                        legacy: false,
                        authenticationEvidence: [
                            { kind: 'home_method', methodId: 'key_challenge' },
                            { kind: 'home_method', methodId: 'KEY_CHALLENGE' },
                        ],
                    } as never,
                });
                expect(await verifyRequestPrincipal({
                    authorizationHeader: 'Bearer fake-dup-evidence',
                    allowLegacyHomeToken: false,
                    readEnv: async () => process.env,
                })).toEqual({ status: 'invalid' });

                spy.mockResolvedValueOnce({
                    status: 'verified',
                    credential: {
                        userId: account.id,
                        tokenEpoch: 0,
                        authTokenKind: 'account',
                        authTokenMintedAuthority: 'present_user',
                        authority: 'present_user',
                        legacy: false,
                        authenticationEvidence: [
                            { kind: 'home_method', methodId: 'key_challenge', extra: 'disallowed' },
                        ],
                    } as never,
                });
                expect(await verifyRequestPrincipal({
                    authorizationHeader: 'Bearer fake-extra-key',
                    allowLegacyHomeToken: false,
                    readEnv: async () => process.env,
                })).toEqual({ status: 'invalid' });
            } finally {
                spy.mockRestore();
            }
        } finally {
            await db.accountSignIn.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });
});
