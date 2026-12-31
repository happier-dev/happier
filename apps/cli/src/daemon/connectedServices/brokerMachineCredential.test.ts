import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import tweetnacl from 'tweetnacl';
import { expect, it } from 'vitest';

import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from '@happier-dev/protocol';
import { computeBrokerEntryDigestV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import { HOME_BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

it('opens the current Account pointer and replays a lost delivery with the same operation', async () => {
    const { createOwnMachineBrokerCredentialOpener } = await import('./brokerMachineCredential');
    const { BrokerMachineCredentialJobV1Schema, createBrokerMachineCredentialAnswerSigningInputV1, createBrokerMachineCredentialSealContextV1 } =
        await import('@happier-dev/protocol/broker/brokerMachineCredentialV1');
    const { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const signingSeed = randomBytes(32);
    const forgedSeed = randomBytes(32);
    const receiptPublicKey = Buffer.from(await deriveAccountMlDsa65PublicKey(signingSeed)).toString('base64url');
    const pair = tweetnacl.sign.keyPair();
    const destination = await machineSecretGrantTestKeys(pair.secretKey.subarray(0, 32));
    const kem = await loadXWingDraft11();
    const identity = {
        version: 1 as const, installationId: 'native-installation', createdAt: 1,
        publicKey: Buffer.from(pair.publicKey).toString('base64url'),
        privateKey: Buffer.from(pair.secretKey).toString('base64url'),
    };
    const installedAccountId = 'installed-account';
    const token = `header.${Buffer.from(JSON.stringify({ sub: installedAccountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
    const { resolveConnectedAccountCryptoMaterial } = await import('./accountScopedCryptoMaterial');
    const { service, authenticationModeByCredentialKind } =
        BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID['claude-subscription'];
    const ref = { service, accountId: 'selected-profile' };
    const digest = randomBytes(32).toString('base64url');
    const entry = {
        v: 1 as const, brokerId: 'broker-test', homeId: 'home-test', accountId: installedAccountId,
        entryId: randomUUID(), entryVersion: 1, ref, authenticationModeId: authenticationModeByCredentialKind.oauth,
        destination: null, settings: {}, ownerSigningPublicKey: identity.publicKey, sealedSecretDigest: digest,
    };
    const pointer = {
        v: 1, signedEntry: { entry, signature: 'fixture-signature' }, entryDigest: computeBrokerEntryDigestV1(entry),
        machinePermissions: [{ installationId: identity.installationId, receiptPublicKey, permission: { permissionId: randomUUID(), permissionDigest: digest } }],
    };
    const material = resolveConnectedAccountCryptoMaterial(credentials);
    if (!material) throw new Error('Missing test Account content material');
    const snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref, authenticationModeId: entry.authenticationModeId,
        credentialRevision: 'csr_abcdefghijklmnopqrstuv', revisionSemantics: 'revisioned', configurationRevision: null,
        metadata: { kind: 'oauth', secretLocation: 'broker' },
        content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee',
            payload: pointer, material, randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }),
    });
    if (snapshot.revisionSemantics !== 'revisioned') throw new Error('Missing test revision');
    const credential = { v: 1, values: { accessToken: 'broker-native-token', expiresAtMs: '1940000000000' } };
    const requests: Array<{ path: string | undefined; authorization: string | undefined;
        job: ReturnType<typeof BrokerMachineCredentialJobV1Schema.parse> }> = [];
    let homeMadeAnswer: 'missing' | 'wrong-key' | undefined;
    let installationSeedReads = 0;
    let alteredContext: 'entry' | 'installation' | undefined;
    let firstAnswer: string | undefined;
    let replayFirstAnswer = false;
    let pendingLostReply: 'socket' | 'home' | undefined = 'socket';
    const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const job = BrokerMachineCredentialJobV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        requests.push({ path: request.url, authorization: request.headers.authorization, job });
        const lostReply = pendingLostReply;
        pendingLostReply = undefined;
        if (lostReply === 'socket') {
            request.socket.destroy();
            return;
        }
        if (lostReply === 'home') {
            response.writeHead(409, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ ok: false, errorCode: 'broker_operation_outcome_uncertain', error: 'broker_operation_outcome_uncertain' }));
            return;
        }
        if (replayFirstAnswer) {
            if (!firstAnswer) throw new Error('No signed answer to replay');
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(firstAnswer);
            return;
        }
        const sealedDelivery = alteredContext === 'entry' ? { ...job.delivery, entryDigest: digest } : job.delivery;
        const sealedInstallationId = alteredContext === 'installation' ? 'other-installation' : identity.installationId;
        const context = createBrokerMachineCredentialSealContextV1(sealedDelivery, sealedInstallationId);
        const sealed = sealXWingBoxV1({
            plaintext: new TextEncoder().encode(JSON.stringify(homeMadeAnswer
                ? { ...credential, values: { ...credential.values, accessToken: 'forged-by-home' } }
                : credential)), recipientPublicKey: destination.xWingPublicKey,
            kem, randomBytes, purpose: 'team-credential', context,
        });
        const sealedCredential = Buffer.from(sealed).toString('base64url');
        const deliverySignature = homeMadeAnswer === 'missing' ? undefined : Buffer.from(await signAccountMlDsa65(
            createBrokerMachineCredentialAnswerSigningInputV1(context, sealedCredential),
            homeMadeAnswer === 'wrong-key' ? forgedSeed : signingSeed, randomBytes,
        )).toString('base64url');
        response.writeHead(200, { 'content-type': 'application/json' });
        const answer = JSON.stringify({ ok: true, result: { sealedCredential, deliverySignature } });
        firstAnswer ??= answer;
        response.end(answer);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing fixture address');
        const open = createOwnMachineBrokerCredentialOpener({ credentials,
            readServerHttpBaseUrl: () => `http://127.0.0.1:${address.port}`,
            readInstallation: async () => ({ machineId: 'native-machine', identity }),
            readInstallationSeed: async input => {
                installationSeedReads++;
                return readMachineSecretGrantTestSeedForIdentity(input);
            },
        });
        await expect(open({ snapshot, accountMode: 'e2ee', delivery: { requesterAccountId: 'other-account', sessionId: 'agent-session' } }))
            .rejects.toMatchObject({ code: 'broker_machine_credential_permission_denied' });
        await expect(open({ snapshot, accountMode: 'e2ee', delivery: { requesterAccountId: null } }))
            .rejects.toMatchObject({ code: 'broker_machine_credential_permission_denied' });
        expect(requests).toEqual([]);
        await expect(open({ snapshot, accountMode: 'e2ee' }))
            .resolves.toEqual(credential);
        expect(requests).toHaveLength(2);
        expect(requests[0]).toMatchObject({ path: HOME_BROKER_JOBS_PATH_V1, authorization: `Bearer ${token}`,
            job: { delivery: { entryDigest: pointer.entryDigest, permission: pointer.machinePermissions[0].permission },
                publisher: expect.any(String) } });
        expect(requests[1].job.delivery).toEqual(requests[0].job.delivery);

        pendingLostReply = 'home';
        await expect(open({ snapshot, accountMode: 'e2ee', delivery: { requesterAccountId: installedAccountId } }))
            .resolves.toEqual(credential);
        expect(requests).toHaveLength(4);
        expect(requests[3].job.delivery).toEqual(requests[2].job.delivery);
        expect(requests[2].job.delivery.operationId).not.toBe(requests[0].job.delivery.operationId);
        expect(JSON.stringify(requests)).not.toContain(credential.values.accessToken);
        for (const proof of ['missing', 'wrong-key'] as const) {
            homeMadeAnswer = proof;
            await expect(open({ snapshot, accountMode: 'e2ee', delivery: { requesterAccountId: installedAccountId } }))
                .rejects.toMatchObject({ code: 'connected_account_credential_secret_unavailable' });
        }
        expect(installationSeedReads).toBe(2);
        homeMadeAnswer = undefined;
        replayFirstAnswer = true;
        await expect(open({ snapshot, accountMode: 'e2ee', delivery: { requesterAccountId: installedAccountId } }))
            .rejects.toMatchObject({ code: 'connected_account_credential_secret_unavailable' });
        expect(requests.at(-1)?.job.delivery.operationId).not.toBe(requests[1].job.delivery.operationId);
        expect(installationSeedReads).toBe(2);

        replayFirstAnswer = false;
        for (const field of ['entry', 'installation'] as const) {
            alteredContext = field;
            await expect(open({ snapshot, accountMode: 'e2ee', delivery: { requesterAccountId: installedAccountId } }))
                .rejects.toMatchObject({ code: 'connected_account_credential_secret_unavailable' });
        }
    } finally {
        signingSeed.fill(0);
        forgedSeed.fill(0);
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});
