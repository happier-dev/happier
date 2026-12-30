import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodeBase64,
    encodePlainMachineStoredContent,
    signMachineInstallationProof,
} from '@happier-dev/protocol';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { RunnerActivationBindingV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import { signRunnerConsentV1 } from '@happier-dev/protocol/ephemeralRunner/consent';
import { signRunnerClaimV1, signRunnerEndpointFactsV1 } from '@happier-dev/protocol/ephemeralRunner/endpoint';
import { signRunnerEndpointProjectionProofV1 } from '@happier-dev/protocol/ephemeralRunner/endpointProjection';
import { signRunnerReadinessV1 } from '@happier-dev/protocol/ephemeralRunner/readiness';
import { signRunnerBrokerReadinessRequestV1 } from '@happier-dev/protocol/teams';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { auth } from '@/app/auth/auth';
import { applyLightDefaultEnv, ensureHandyMasterSecret } from '@/flavors/light/env';
import { initEncrypt } from '@/modules/encrypt';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import { claimEphemeralRunnerActivation } from './activationClaim';
import { storeRunnerEndpointFacts } from './activationFacts';
import {
    storeRunnerActivationConsent,
    storeRunnerActivationReadiness,
    storeRunnerActivationReview,
} from './activationProgress';
import { readEphemeralRunnerActivation } from './activationService';
import { declineEphemeralRunnerActivationByEndpoint } from './endpointDecline';
import { readEphemeralRunnerEndpointProjection } from './endpointProjection';
import { materializeEphemeralRunner } from './materializeEphemeralRunner';
import { readVerifiedRunnerBrokerReadinessInTx } from './runnerBrokerReadinessVerification';

const runnerXWingPublicKey = encodeBase64(new Uint8Array(1216).fill(69), 'base64url');

const HOME_SERVER_IDENTITY_ID = 'srv_toast_select_pglite';
const AGENT_TARGET_KEY = 'agent:happier.agent.codex/codex';

type ExplainPlanNode = {
    'Node Type': string;
    'Shared Hit Blocks'?: number;
    'Shared Read Blocks'?: number;
    Plans?: ExplainPlanNode[];
};

/** Deterministic incompressible base64 so PostgreSQL cannot compress below the 2 KiB TOAST threshold. */
function makeIncompressibleBase64(targetBytes: number, seed: string): string {
    const rawLength = Math.ceil((targetBytes * 3) / 4);
    const out = Buffer.allocUnsafe(rawLength);
    let offset = 0;
    let block = 0;
    while (offset < rawLength) {
        const digest = createHash('sha256').update(`${seed}:${block}`).digest();
        digest.copy(out, offset, 0, Math.min(digest.length, rawLength - offset));
        offset += digest.length;
        block += 1;
    }
    return out.toString('base64').slice(0, targetBytes);
}

function extractSelectClause(sql: string): string {
    const match = sql.match(/^\s*SELECT\b([\s\S]*?)\bFROM\b/i);
    return match ? match[1]! : '';
}

function isActivationReadStatement(stmt: DriverStatement): boolean {
    if (!/^\s*SELECT\b[\s\S]*\bFROM\b[\s\S]*?"EphemeralRunnerActivation"/i.test(stmt.query)) {
        return false;
    }
    const sel = extractSelectClause(stmt.query);
    // Exclude tiny 1-column pre-lock lookups (`SELECT id` or `SELECT creatorAccountId`).
    const selectedColumnCount = sel.split(',').filter((part) => part.trim().length > 0).length;
    return selectedColumnCount > 2;
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

describe('EphemeralRunnerActivation PostgreSQL TOAST detoast avoidance & envelope consumer parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-runner-toast-pglite-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
            HAPPY_SERVER_LIGHT_DATA_DIR: root,
            HAPPIER_SERVER_IDENTITY_ID: HOME_SERVER_IDENTITY_ID,
            HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        });
        applyLightDefaultEnv(process.env);
        await ensureHandyMasterSecret(process.env);
        session = await openPgliteMigrationSession(process.env, { purpose: 'ephemeral-runner-toast-select' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_SERVER_IDENTITY_ID: HOME_SERVER_IDENTITY_ID,
            HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
        await auth.init();
        await initEncrypt();
    }, 600_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    async function captureStatements<T>(fn: () => Promise<T>): Promise<{ result: T; statements: DriverStatement[] }> {
        captured.length = 0;
        captureActive = true;
        try {
            const result = await fn();
            return { result, statements: [...captured] };
        } finally {
            captureActive = false;
        }
    }

    async function measureDetoastSql(stmt: DriverStatement): Promise<{ shippedBytes: number; sharedBlocks: number }> {
        const cleanSql = stmt.query.replace(/;\s*$/, '');
        const rows = await db.$queryRawUnsafe<Array<{ shippedBytes: number }>>(
            `SELECT octet_length(row_to_json(q)::text)::int AS "shippedBytes" FROM (${cleanSql}) AS q`,
            ...stmt.params,
        );
        const shippedBytes = rows[0]!.shippedBytes;
        const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: ExplainPlanNode }> }>>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT octet_length(row_to_json(q)::text)::int FROM (${cleanSql}) AS q`,
            ...stmt.params,
        );
        const rootPlan = explained[0]!['QUERY PLAN'][0]!.Plan;
        const sharedBlocks = (rootPlan['Shared Hit Blocks'] ?? 0) + (rootPlan['Shared Read Blocks'] ?? 0);
        return { shippedBytes, sharedBlocks };
    }

    async function seedCryptographicActivation(input: Readonly<{
        state: 'pending' | 'claimed' | 'consented' | 'materialized';
        sealedBootstrapBytes?: number;
        sealedManifestBytes?: number;
        includeAuthenticationEvidence?: boolean;
        includeClaim?: boolean;
        includeEndpointFacts?: boolean;
        includeReview?: boolean;
        includeConsent?: boolean;
        includeReadiness?: boolean;
    }>) {
        const owner = await db.account.create({
            data: {
                encryptionMode: 'plain',
                name: 'Toast Runner Owner',
                username: `toast-owner-${randomUUID().slice(0, 8)}`,
            },
        });
        const activationId = randomUUID();
        const sessionId = `runner-sess-${randomUUID()}`;
        const machineId = `runner-mach-${randomUUID()}`;
        const draftId = randomUUID();
        const activationKey = tweetnacl.sign.keyPair();
        const installationKey = tweetnacl.sign.keyPair();
        const installationId = randomUUID();
        const authoringCommitment = encodeBase64(new Uint8Array(32).fill(51), 'base64url');
        const launchManifestCommitment = encodeBase64(new Uint8Array(32).fill(61), 'base64url');
        const artifact = {
            product: 'happier-runner' as const,
            version: '0.3.0',
            target: 'linux-x64' as const,
            sha256: 'a'.repeat(64),
        };
        const endpointFactsRecipient = { mode: 'plain' as const, creatorAccountId: owner.id };
        const binding: RunnerActivationBindingV1 = {
            activationId,
            homeServerIdentityId: HOME_SERVER_IDENTITY_ID,
            creatorAccountId: owner.id,
            creatorTokenEpoch: owner.tokenEpoch,
            activationExpiresAt: null,
            workspace: { kind: 'choose_on_endpoint' },
            sessionId,
            machineId,
            activationSigningPublicKey: encodeBase64(activationKey.publicKey, 'base64url'),
            authoringCommitment,
            artifact,
            endpointFactsRecipient,
        };
        const claim = signRunnerClaimV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.claim',
                binding,
                protocolEpoch: 1,
                installation: {
                    installationId,
                    publicKey: encodeBase64(installationKey.publicKey, 'base64url'),
                    installationXWingPublicKey: runnerXWingPublicKey,
                    proof: signMachineInstallationProof({
                        payload: { version: 1, installationXWingPublicKey: runnerXWingPublicKey, installationId, machineId, accountId: owner.id },
                        privateKey: installationKey.secretKey,
                    }),
                },
            },
            activationSecretKey: activationKey.secretKey,
        });
        const endpointFacts = signRunnerEndpointFactsV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.endpoint-facts',
                claim: claim.payload,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        directory: '/work/runner-toast-test',
                        machine: {
                            host: 'runner-toast.example.test',
                            platform: 'linux',
                            happyCliVersion: '0.3.0',
                            happyHomeDir: '/runner/home',
                            homeDir: '/runner/home',
                        },
                    },
                },
            },
            activationSecretKey: activationKey.secretKey,
            installationSecretKey: installationKey.secretKey,
        });

        const resourceId = `res-${randomUUID().slice(0, 8)}`;
        const brokerMachineId = `broker-${randomUUID().slice(0, 8)}`;
        const teamId = `team-${randomUUID().slice(0, 8)}`;
        const application = {
            agentTargetKey: AGENT_TARGET_KEY,
            implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
            endpointTemplateId: 'responses',
            protocol: 'openai-responses' as const,
        };
        const credentialSelectionBinding = {
            v: 1 as const,
            resourceId,
            brokerMachineId,
            revision: 1,
            application,
            sourceRevision: 'source-revision-1',
        };
        const credentialSelection = {
            v: 1 as const,
            request: {
                v: 1 as const,
                selection: {
                    kind: 'team_credential_provider_model' as const,
                    resourceId,
                    teamId,
                    expectedResourceRevision: 1,
                    agentTargetKey: AGENT_TARGET_KEY,
                    modelId: 'gpt-5',
                    deliveryMode: 'brokered' as const,
                },
                application,
                sourceRevision: 'source-revision-1',
                plannedSession: { primaryTeamId: null, teamVisibilityTeamIds: [] },
            },
            binding: credentialSelectionBinding,
        };
        const sealedLaunchManifest = input.sealedManifestBytes
            ? makeIncompressibleBase64(input.sealedManifestBytes, `manifest-${activationId}`)
            : 'sealed-launch-manifest-v1';
        const review = {
            sealedLaunchManifest,
            authoringCommitment,
            launchManifestCommitment,
            endpointFactsProof: {
                activationSignature: endpointFacts.activationSignature,
                installationSignature: endpointFacts.installationSignature,
            },
            agentTargetKey: AGENT_TARGET_KEY,
            machineContentKeyBinding: null,
            credentialSelectionBinding,
            displayFacts: {
                v: 1 as const,
                homeId: HOME_SERVER_IDENTITY_ID,
                homeName: 'Happier Home',
                requesterId: owner.id,
                requesterName: 'Toast Runner Owner',
                credentialScope: { kind: 'team' as const, teamId, teamName: 'Toast Team' },
            },
        };
        const consent = signRunnerConsentV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.consent',
                allow: true,
                claim: claim.payload,
                launchManifestCommitment,
            },
            activationSecretKey: activationKey.secretKey,
            installationSecretKey: installationKey.secretKey,
        });
        const brokerReadinessRequest = signRunnerBrokerReadinessRequestV1({
            facts: {
                v: 1,
                kind: 'provider_broker_readiness',
                homeServerIdentityId: HOME_SERVER_IDENTITY_ID,
                activationId,
                launchManifestCommitment,
                resourceId,
                agentTargetKey: AGENT_TARGET_KEY,
                modelId: 'gpt-5',
                protocol: 'openai-responses',
                initiator: {
                    installationId,
                    endpointId: 'a'.repeat(64),
                },
                target: {
                    machineId: brokerMachineId,
                    endpointId: 'b'.repeat(64),
                },
            },
            claim,
            activationSecretKey: activationKey.secretKey,
            installationSecretKey: installationKey.secretKey,
        });
        const readiness = signRunnerReadinessV1({
            payload: {
                v: 1,
                purpose: 'happier.ephemeral-session-runner.readiness',
                claim: claim.payload,
                launchManifestCommitment,
                credentialSelectionBinding,
                installation: {
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    agentRuntimeId: 'codex',
                    executablePath: '/managed/codex',
                    authoritativeVersion: '1.0.0',
                },
                brokerReadinessRequest,
            },
            activationSecretKey: activationKey.secretKey,
            installationSecretKey: installationKey.secretKey,
        });

        const largeSealedBootstrap = input.sealedBootstrapBytes
            ? makeIncompressibleBase64(input.sealedBootstrapBytes, `bootstrap-${activationId}`)
            : null;
        const accessKeyData = 'sealed-runner-access-key';
        const materializationRequest = largeSealedBootstrap === null ? null : {
            v: 1 as const,
            activationId,
            launchManifestCommitment,
            consent,
            readiness,
            sealedBootstrap: largeSealedBootstrap,
            session: {
                tag: `runner-${activationId}`,
                metadata: JSON.stringify({ v: 1 }),
                ownerMetadata: { t: 'plain' as const, v: { v: 1 } },
                agentState: null,
                dataEncryptionKey: null,
                requestedEncryptionMode: 'plain' as const,
            },
            machine: {
                metadata: encodePlainMachineStoredContent({ v: 1 }),
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                runnerContentKeyBinding: null,
            },
            accessKeyData,
        };
        const storedBootstrap = materializationRequest === null ? null : {
            v: 1 as const,
            content: materializationRequest.sealedBootstrap,
            requestDigest: computeCanonicalDomainSeparatedDigest(
                'happier.ephemeral-session-runner.materialization-request.v1',
                [createCanonicalJsonSigningInput(materializationRequest)],
            ),
        };
        const authenticationEvidence = input.includeAuthenticationEvidence
            ? { v: 1 as const, evidence: [{ kind: 'home_method' as const, methodId: 'key_challenge' }] }
            : null;

        await db.ephemeralRunnerActivation.create({
            data: {
                id: activationId,
                homeServerIdentityId: HOME_SERVER_IDENTITY_ID,
                creatorAccountId: owner.id,
                creatorTokenEpoch: owner.tokenEpoch,
                draftId,
                sessionId,
                machineId,
                workspacePolicy: 'choose_on_endpoint',
                state: input.state,
                activationSigningPublicKey: binding.activationSigningPublicKey,
                authoringCommitment,
                artifact: toPrismaJson(artifact),
                endpointFactsRecipient: toPrismaJson(endpointFactsRecipient),
                ...(authenticationEvidence ? { authenticationEvidence: toPrismaJson(authenticationEvidence) } : {}),
                ...(input.includeClaim ? { claim: toPrismaJson(claim) } : {}),
                ...(input.includeEndpointFacts ? { endpointFacts: toPrismaJson(endpointFacts) } : {}),
                ...(input.includeReview ? { credentialSelection: toPrismaJson(credentialSelection), review: toPrismaJson(review) } : {}),
                ...(input.includeConsent ? { consent: toPrismaJson(consent) } : {}),
                ...(input.includeReadiness ? { readiness: toPrismaJson(readiness) } : {}),
                ...(storedBootstrap ? { sealedBootstrap: toPrismaJson(storedBootstrap) } : {}),
                activationExpiresAt: null,
            },
        });

        if (input.state === 'materialized') {
            await db.session.create({
                data: {
                    id: sessionId,
                    accountId: owner.id,
                    tag: `runner-${activationId}`,
                    metadata: JSON.stringify({ v: 1 }),
                    encryptionMode: 'plain',
                    metadataLayoutVersion: 1,
                },
            });
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: owner.id,
                    kind: 'ephemeral_session_runner',
                    metadata: encodePlainMachineStoredContent({ v: 1 }),
                    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                    installationId,
                    installationPublicKey: Buffer.from(installationKey.publicKey),
                },
            });
            await db.accessKey.create({
                data: {
                    accountId: owner.id,
                    sessionId,
                    machineId,
                    data: accessKeyData,
                },
            });
        }

        const createEndpointProjectionProof = (commitment: string | null = launchManifestCommitment) =>
            signRunnerEndpointProjectionProofV1({
                payload: {
                    v: 1,
                    purpose: 'happier.ephemeral-session-runner.endpoint-projection',
                    activationId,
                    sessionId,
                    machineId,
                    launchManifestCommitment: commitment,
                    creatorTokenEpoch: owner.tokenEpoch,
                },
                activationSecretKey: activationKey.secretKey,
                installationSecretKey: installationKey.secretKey,
            });

        return {
            owner,
            activationId,
            sessionId,
            machineId,
            binding,
            claim,
            endpointFacts,
            review,
            consent,
            readiness,
            brokerReadinessRequest,
            largeSealedBootstrap,
            materializationRequest,
            createEndpointProjectionProof,
        };
    }

    it('avoids PostgreSQL TOAST detoast buffers and shipped bytes on lean EphemeralRunnerActivation reads while keeping both sealedBootstrap consumers intact', async () => {
        const sealedBootstrapBytes = 32 * 1024;
        const materialized = await seedCryptographicActivation({
            state: 'materialized',
            sealedBootstrapBytes,
            includeClaim: true,
            includeEndpointFacts: true,
            includeReview: true,
            includeConsent: true,
            includeReadiness: true,
        });

        // 1. Prove PostgreSQL actually stored sealedBootstrap out-of-line in pg_toast.
        const [toastFacts] = await db.$queryRawUnsafe<Array<{
            sealedBootstrapStoredBytes: number;
            sealedBootstrapTextBytes: number;
            toastHeapBytes: number;
        }>>(
            `SELECT
                pg_column_size("sealedBootstrap")::int AS "sealedBootstrapStoredBytes",
                octet_length("sealedBootstrap"::text)::int AS "sealedBootstrapTextBytes",
                COALESCE(pg_relation_size(NULLIF(c.reltoastrelid, 0)), 0)::int AS "toastHeapBytes"
             FROM "EphemeralRunnerActivation" AS a
             CROSS JOIN pg_class AS c
             WHERE a."id" = $1
               AND c.relname = 'EphemeralRunnerActivation'
               AND c.relnamespace = 'public'::regnamespace`,
            materialized.activationId,
        );
        expect(toastFacts).toBeDefined();
        expect(toastFacts!.sealedBootstrapStoredBytes).toBeGreaterThan(24_000);
        expect(toastFacts!.sealedBootstrapTextBytes).toBeGreaterThanOrEqual(sealedBootstrapBytes);
        expect(toastFacts!.toastHeapBytes).toBeGreaterThanOrEqual(32_768);

        // Measure baseline full-row SELECT * on the exact same row (forces TOAST detoast).
        const baseline = await measureDetoastSql({
            query: `SELECT * FROM "EphemeralRunnerActivation" WHERE "id" = $1`,
            params: [materialized.activationId],
        });
        expect(baseline.shippedBytes).toBeGreaterThanOrEqual(sealedBootstrapBytes);

        // 2. Creator poll (`readEphemeralRunnerActivation`): omits sealedBootstrap & authenticationEvidence.
        const creatorRead = await captureStatements(() =>
            readEphemeralRunnerActivation({
                creatorAccountId: materialized.owner.id,
                activationId: materialized.activationId,
            }),
        );
        expect(creatorRead.result).toMatchObject({
            activationId: materialized.activationId,
            state: 'materialized',
            materialization: { sessionId: materialized.sessionId, machineId: materialized.machineId },
        });
        const creatorSelects = creatorRead.statements.filter(isActivationReadStatement);
        expect(creatorSelects.length).toBeGreaterThanOrEqual(1);
        for (const stmt of creatorSelects) {
            const sel = extractSelectClause(stmt.query);
            expect(sel).not.toMatch(/\bsealedBootstrap\b/i);
            expect(sel).not.toMatch(/\bauthenticationEvidence\b/i);
            expect(sel).not.toMatch(/\bcredentialSelection\b/i);
            const measured = await measureDetoastSql(stmt);
            expect(baseline.shippedBytes - measured.shippedBytes).toBeGreaterThanOrEqual(30_000);
            expect(measured.sharedBlocks).toBeLessThan(baseline.sharedBlocks);
            expect(baseline.sharedBlocks - measured.sharedBlocks).toBeGreaterThanOrEqual(4);
        }

        // 3. `storeRunnerActivationConsent` preflight: omits sealedBootstrap, authenticationEvidence, endpointFacts, credentialSelection, consent, readiness.
        const consentPreflight = await captureStatements(() =>
            storeRunnerActivationConsent({
                activationId: materialized.activationId,
                consent: { invalid: true },
            }),
        );
        expect(consentPreflight.result.status).toBe('invalid_proof');
        const consentSelects = consentPreflight.statements.filter(isActivationReadStatement);
        expect(consentSelects.length).toBe(1);
        const consentSel = extractSelectClause(consentSelects[0]!.query);
        expect(consentSel).not.toMatch(/\bsealedBootstrap\b/i);
        expect(consentSel).not.toMatch(/\bauthenticationEvidence\b/i);
        expect(consentSel).not.toMatch(/\bendpointFacts\b/i);
        expect(consentSel).not.toMatch(/\bcredentialSelection\b/i);
        expect(consentSel).not.toMatch(/\bconsent\b/i);
        expect(consentSel).not.toMatch(/\breadiness\b/i);
        const consentMeasured = await measureDetoastSql(consentSelects[0]!);
        expect(baseline.shippedBytes - consentMeasured.shippedBytes).toBeGreaterThanOrEqual(30_000);
        expect(baseline.sharedBlocks - consentMeasured.sharedBlocks).toBeGreaterThanOrEqual(4);

        // 4. `storeRunnerActivationReadiness` (both preflight AND transactional idempotent replay on materialized row): omits sealedBootstrap & authenticationEvidence.
        const readinessReplay = await captureStatements(() =>
            storeRunnerActivationReadiness({
                activationId: materialized.activationId,
                readiness: materialized.readiness,
            }),
        );
        expect(readinessReplay.result).toEqual({ status: 'stored', value: materialized.readiness });
        const readinessSelects = readinessReplay.statements.filter(isActivationReadStatement);
        expect(readinessSelects.length).toBe(2);
        const readinessPreflightSel = extractSelectClause(readinessSelects[0]!.query);
        expect(readinessPreflightSel).not.toMatch(/\bsealedBootstrap\b/i);
        expect(readinessPreflightSel).not.toMatch(/\bauthenticationEvidence\b/i);
        expect(readinessPreflightSel).not.toMatch(/\bendpointFacts\b/i);
        expect(readinessPreflightSel).not.toMatch(/\breadiness\b/i);
        for (const stmt of readinessSelects) {
            const sel = extractSelectClause(stmt.query);
            expect(sel).not.toMatch(/\bsealedBootstrap\b/i);
            expect(sel).not.toMatch(/\bauthenticationEvidence\b/i);
            const measured = await measureDetoastSql(stmt);
            expect(baseline.shippedBytes - measured.shippedBytes).toBeGreaterThanOrEqual(30_000);
            expect(baseline.sharedBlocks - measured.sharedBlocks).toBeGreaterThanOrEqual(4);
        }

        // 5. CONSUMER #1 (`readEphemeralRunnerEndpointProjection`): STILL returns exact intact 32 KiB sealedBootstrap envelope.
        const endpointProjection = await readEphemeralRunnerEndpointProjection({
            activationId: materialized.activationId,
            request: materialized.createEndpointProjectionProof(),
        });
        expect(endpointProjection.status).toBe('materialized');
        if (endpointProjection.status !== 'materialized') throw new Error('Expected materialized projection');
        expect(endpointProjection.sealedBootstrap).toBe(materialized.largeSealedBootstrap);
        expect(endpointProjection.sealedBootstrap.length).toBe(sealedBootstrapBytes);
        expect(endpointProjection.runtimeToken.length).toBeGreaterThan(0);
        expect(endpointProjection.activation.state).toBe('materialized');

        // Bad endpoint proof remains rejected.
        const badProjection = await readEphemeralRunnerEndpointProjection({
            activationId: materialized.activationId,
            request: { invalid: true },
        });
        expect(badProjection).toEqual({ status: 'conflict', reason: 'proof_mismatch' });

        // 6. CONSUMER #2 (`materializeEphemeralRunner`): STILL reads & validates exact 32 KiB sealedBootstrap on idempotent replay and rejects a 1-byte mutation.
        const presentUserAuthentication = {
            env: process.env,
            authority: 'present_user' as const,
            authenticationEvidence: undefined,
        };
        const exactReplay = await materializeEphemeralRunner({
            creatorAccountId: materialized.owner.id,
            request: materialized.materializationRequest!,
            authentication: presentUserAuthentication,
            env: process.env,
        });
        expect(exactReplay).toEqual({
            status: 'materialized',
            result: {
                v: 1,
                activationId: materialized.activationId,
                sessionId: materialized.sessionId,
                machineId: materialized.machineId,
            },
        });

        const mutatedBootstrap = `${materialized.largeSealedBootstrap!.slice(0, -1)}${materialized.largeSealedBootstrap!.endsWith('A') ? 'B' : 'A'}`;
        const mismatchedReplay = await materializeEphemeralRunner({
            creatorAccountId: materialized.owner.id,
            request: {
                ...materialized.materializationRequest!,
                sealedBootstrap: mutatedBootstrap,
            },
            authentication: presentUserAuthentication,
            env: process.env,
        });
        expect(mismatchedReplay).toEqual({ status: 'conflict', reason: 'binding_mismatch' });
    });

    it('narrows claim, facts, review, decline, and broker-readiness reads while preserving authenticationEvidence and lifecycle semantics', async () => {
        // 1. Pending -> claimed -> endpointFacts (claim + facts narrow SELECTs omit unused JSON blobs).
        const pending = await seedCryptographicActivation({
            state: 'pending',
            includeAuthenticationEvidence: true,
        });
        const claimRun = await captureStatements(() =>
            claimEphemeralRunnerActivation(
                { activationId: pending.activationId, claim: pending.claim },
                { homeServerIdentityId: HOME_SERVER_IDENTITY_ID },
            ),
        );
        expect(claimRun.result).toEqual({ status: 'claimed', claim: pending.claim });
        const claimSelects = claimRun.statements.filter(isActivationReadStatement);
        expect(claimSelects.length).toBeGreaterThanOrEqual(2);
        for (const stmt of claimSelects) {
            const sel = extractSelectClause(stmt.query);
            expect(sel).not.toMatch(/\bsealedBootstrap\b/i);
            expect(sel).not.toMatch(/\bauthenticationEvidence\b/i);
            expect(sel).not.toMatch(/\bendpointFacts\b/i);
            expect(sel).not.toMatch(/\bcredentialSelection\b/i);
            expect(sel).not.toMatch(/\breview\b/i);
            expect(sel).not.toMatch(/\bconsent\b/i);
            expect(sel).not.toMatch(/\breadiness\b/i);
        }

        const factsRun = await captureStatements(() =>
            storeRunnerEndpointFacts(
                { activationId: pending.activationId, endpointFacts: pending.endpointFacts },
                { homeServerIdentityId: HOME_SERVER_IDENTITY_ID },
            ),
        );
        expect(factsRun.result).toEqual({ status: 'stored', endpointFacts: pending.endpointFacts });
        const factsSelects = factsRun.statements.filter(isActivationReadStatement);
        expect(factsSelects.length).toBeGreaterThanOrEqual(2);
        for (const stmt of factsSelects) {
            const sel = extractSelectClause(stmt.query);
            expect(sel).not.toMatch(/\bsealedBootstrap\b/i);
            expect(sel).not.toMatch(/\bauthenticationEvidence\b/i);
            expect(sel).not.toMatch(/\bcredentialSelection\b/i);
            expect(sel).not.toMatch(/\bconsent\b/i);
            expect(sel).not.toMatch(/\breadiness\b/i);
        }

        // 2. `storeRunnerActivationReview` (`withCurrentClaimedActivation`): omits sealedBootstrap & authenticationEvidence.
        const reviewRun = await captureStatements(() =>
            storeRunnerActivationReview({
                creatorAccountId: pending.owner.id,
                activationId: pending.activationId,
                review: {
                    ...pending.review,
                    authoringCommitment: encodeBase64(new Uint8Array(32).fill(99), 'base64url'),
                },
            }),
        );
        expect(reviewRun.result).toEqual({ status: 'invalid_proof' });
        const reviewSelects = reviewRun.statements.filter(isActivationReadStatement);
        expect(reviewSelects.length).toBe(1);
        const reviewSel = extractSelectClause(reviewSelects[0]!.query);
        expect(reviewSel).not.toMatch(/\bsealedBootstrap\b/i);
        expect(reviewSel).not.toMatch(/\bauthenticationEvidence\b/i);
        expect(reviewSel).not.toMatch(/\bdraftId\b/i);

        // 3. `readVerifiedRunnerBrokerReadinessInTx`: omits sealedBootstrap, endpointFacts, readiness while preserving authenticationEvidence.
        const consented = await seedCryptographicActivation({
            state: 'consented',
            includeAuthenticationEvidence: true,
            includeClaim: true,
            includeEndpointFacts: true,
            includeReview: true,
            includeConsent: true,
            includeReadiness: true,
        });
        const brokerRead = await captureStatements(() =>
            inReadSnapshot((tx) => readVerifiedRunnerBrokerReadinessInTx(tx, consented.brokerReadinessRequest)),
        );
        expect(brokerRead.result).not.toBeNull();
        expect(brokerRead.result?.creatorAccountId).toBe(consented.owner.id);
        expect(brokerRead.result?.authenticationEvidence).toEqual([
            { kind: 'home_method', methodId: 'key_challenge' },
        ]);
        const brokerSelects = brokerRead.statements.filter(isActivationReadStatement);
        expect(brokerSelects.length).toBe(1);
        const brokerSel = extractSelectClause(brokerSelects[0]!.query);
        expect(brokerSel).toMatch(/\bauthenticationEvidence\b/i);
        expect(brokerSel).not.toMatch(/\bsealedBootstrap\b/i);
        expect(brokerSel).not.toMatch(/\bendpointFacts\b/i);
        expect(brokerSel).not.toMatch(/\breadiness\b/i);

        // 4. `declineEphemeralRunnerActivationByEndpoint`: omits artifact, sealedBootstrap, endpointFacts, credentialSelection, readiness, authenticationEvidence.
        const declineRun = await captureStatements(() =>
            declineEphemeralRunnerActivationByEndpoint({
                activationId: consented.activationId,
                request: consented.createEndpointProjectionProof(),
            }),
        );
        expect(declineRun.result).toEqual({ status: 'declined' });
        const declineSelects = declineRun.statements.filter(isActivationReadStatement);
        expect(declineSelects.length).toBe(2);
        for (const stmt of declineSelects) {
            const sel = extractSelectClause(stmt.query);
            expect(sel).not.toMatch(/\bartifact\b/i);
            expect(sel).not.toMatch(/\bsealedBootstrap\b/i);
            expect(sel).not.toMatch(/\bendpointFacts\b/i);
            expect(sel).not.toMatch(/\bcredentialSelection\b/i);
            expect(sel).not.toMatch(/\breadiness\b/i);
            expect(sel).not.toMatch(/\bauthenticationEvidence\b/i);
        }
    });
});
