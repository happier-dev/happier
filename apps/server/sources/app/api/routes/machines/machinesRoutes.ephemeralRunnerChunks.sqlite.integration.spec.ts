import { signRunnerClaimV1 } from '@happier-dev/protocol/ephemeralRunner/runnerStatements';
import { runnerActivationKeyFixture } from '../../../../../../../packages/protocol/src/ephemeralRunner/runnerActivationKey.testkit';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionMachineBootstrapV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { machinesRoutes } from './machinesRoutes';

const runnerXWingPublicKey = encodeBase64(new Uint8Array(1216).fill(69), 'base64url');

describe('GET /v1/machines ephemeralRunnerActivation chunking (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machines-runner-chunks-',
            initAuth: true,
            initEncrypt: false,
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('returns signed claims on both sides of the portable activation lookup boundary', async () => {
        const userId = `runner-chunk-owner-${randomUUID().slice(0, 8)}`;
        await db.account.create({ data: { id: userId, publicKey: null, encryptionMode: 'plain' } });

        const chunkSize = portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 2 });
        const runnerIds = Array.from({ length: chunkSize + 1 }, (_, i) => `runner-${i}`);
        await db.machine.createMany({
            data: runnerIds.map((id, index) => ({
                id,
                accountId: userId,
                metadata: '{}',
                kind: 'ephemeral_session_runner',
                lastActiveAt: new Date(runnerIds.length - index),
            })),
        });
        const activationSigning = runnerActivationKeyFixture();
        const installationSigning = installationKeyPairFixture();
        const claims = new Map<string, ReturnType<typeof signRunnerClaimV1>>();
        for (const machineId of [runnerIds[0]!, runnerIds[chunkSize]!]) {
            const activationId = randomUUID();
            const installationId = `installation-${machineId}`;
            const sessionId = `session-${machineId}`;
            const binding = {
                activationId, homeServerIdentityId: 'srv_home_1', creatorAccountId: userId,
                creatorTokenEpoch: 0, activationExpiresAt: null, workspace: { kind: 'choose_on_endpoint' },
                sessionId, machineId,
                activationSigningPublicKey: encodeBase64(activationSigning.publicKey, 'base64url'),
                authoringCommitment: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
                artifact: { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: 'c'.repeat(64) },
                endpointFactsRecipient: { mode: 'plain', creatorAccountId: userId },
            } as const;
            const claim = signRunnerClaimV1({
                activationSecretKey: activationSigning.secretKey,
                payload: {
                    v: 1, purpose: 'happier.ephemeral-session-runner.claim', binding, protocolEpoch: 1,
                    installation: { installationId, publicKey: encodeBase64(installationSigning.ed25519PublicKey, 'base64url'), mlDsa65PublicKey: encodeBase64(installationSigning.publicKey, 'base64url'), installationXWingPublicKey: runnerXWingPublicKey,
                        proof: signMachineInstallationProof({ payload: { version: 1, installationXWingPublicKey: runnerXWingPublicKey, installationId, machineId, accountId: userId },
                            privateKey: installationSigning.secretKey }) },
                },
            });
            await db.machine.update({ where: { id: machineId }, data: { installationId } });
            await db.ephemeralRunnerActivation.create({ data: {
                id: activationId, creatorAccountId: userId, creatorTokenEpoch: 0, draftId: `draft-${machineId}`,
                sessionId, machineId, state: 'materialized', workspacePolicy: binding.workspace.kind,
                homeServerIdentityId: binding.homeServerIdentityId, activationSigningPublicKey: binding.activationSigningPublicKey,
                authoringCommitment: binding.authoringCommitment, artifact: binding.artifact,
                endpointFactsRecipient: binding.endpointFactsRecipient, claim,
            } });
            claims.set(machineId, claim);
        }
        const tokenId = randomUUID();
        const pat = await auth.createApiToken({
            accountId: userId, tokenId, label: await preparePlainAccountApiTokenLabel(userId, 'Runner discovery'),
        });
        const batches: string[][] = [];
        const activationTransactions: Array<string | undefined> = [];
        const discoveryTransactions = new Set<string>();
        const stopObserving = observeSqliteRequests({ before: ({ model, args, transactionId }) => {
            if (model === 'Machine' && transactionId) discoveryTransactions.add(transactionId);
            if (model === 'EphemeralRunnerActivation') {
                batches.push((args as { where: { machineId: { in: string[] } } }).where.machineId.in);
                activationTransactions.push(transactionId);
            }
        } });
        try {
            await withAuthenticatedTestApp(machinesRoutes, async app => {
                const response = await app.inject({
                    method: 'GET', url: '/v1/machines', headers: { authorization: `Bearer ${pat.token}` },
                });
                expect(response.statusCode).toBe(200);
                const rows = response.json<unknown[]>().map(row => ExternalActionMachineBootstrapV1Schema.parse(row));
                expect(rows.map(row => row.id)).toEqual(runnerIds);
                for (const row of rows) expect(row.runnerClaim).toEqual(claims.get(row.id) ?? null);
            }, { authentication: 'real' });
            expect(batches).toEqual([runnerIds.slice(0, chunkSize), runnerIds.slice(chunkSize)]);
            expect(discoveryTransactions.size).toBe(1);
            expect(activationTransactions).toEqual([...discoveryTransactions, ...discoveryTransactions]);
        } finally {
            stopObserving();
        }
    });
});
