import { PGlite } from '@electric-sql/pglite';
import { randomBytes } from 'node:crypto';

import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createBrokerSignerChangeSigningInputV1, type BrokerSignerChangeRequestV1, type BrokerSignerChangeV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createBrokerOperationSigningInputV1, type PrivateBrokerOperationRequestV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createBrokerEffectSigningInputV1, type PrivateBrokerEffectRequestV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';

import { Pool } from 'pg';

import { FramedPgliteSocketServer } from '@/storage/pgliteFramedSocketServer.mjs';

// PGlite has one session: a pool's idle connection keeps every other reader out until it ends, ten seconds by default.
const connect = Pool.prototype.connect as (this: Pool, ...args: unknown[]) => unknown;
Pool.prototype.connect = function (this: Pool, ...args: unknown[]) {
    this.options.idleTimeoutMillis = 1;
    return connect.apply(this, args);
} as typeof Pool.prototype.connect;

export async function createBrokerTestDatabase(loadDataDir?: Blob) {
    const database = new PGlite({ loadDataDir });
    const listener = new FramedPgliteSocketServer({ db: database, host: '127.0.0.1', port: 0 });
    try {
        await database.waitReady;
        await listener.start();
    } catch (error) {
        await database.close();
        throw error;
    }
    return { database, url: `postgresql://postgres@${listener.getServerConn()}/postgres?sslmode=disable`, async close() {
        try { await listener.stop(); } finally { await database.close(); }
    } };
}

/** The entries request in which an Account's former key names its next one. */
export async function signBrokerSignerChange(
    { confirmed = [], ...change }: Omit<BrokerSignerChangeV1, 'v' | 'confirmed'> & Partial<Pick<BrokerSignerChangeV1, 'confirmed'>>,
    sign: (bytes: Uint8Array) => Promise<string>,
    confirmations: Extract<BrokerSignerChangeRequestV1, { signerChange: unknown }>['signerChange']['confirmations'] = [],
) {
    const statement: BrokerSignerChangeV1 = { v: 1, ...change, confirmed };
    return { signerChange: { statement, signature: await sign(createBrokerSignerChangeSigningInputV1(statement)), confirmations } };
}

export async function createBrokerTestAccount(scope: Readonly<{ homeId: string; accountId: string }>) {
    const recoverySecret = randomBytes(32);
    const locator = deriveEd25519KeyPair(recoverySecret);
    const accountRecipient = await createXWingDraft11Recipient(randomBytes(32));
    const binding = { ...scope, v: 1 as const, ed25519Pk: encodeBase64(locator.publicKey, 'base64url'),
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url'),
        xWingDraft11Pk: encodeBase64(accountRecipient.publicKey, 'base64url'), predecessorInstallations: [] };
    const sign = async <T>(request: T, message: Uint8Array) => ({ request, signature: encodeBase64(await signInitialAccountMlDsa65Proof(
        message, recoverySecret, randomBytes,
    ), 'base64url') });
    return {
        enrollment: { binding,
            incumbentSignature: encodeBase64(signEd25519Message(createAccountPqEnrollmentSigningInput(binding), locator.secretKey), 'base64url'),
            possessionSignature: encodeBase64(await signInitialAccountMlDsa65Proof(
                createAccountPqPossessionSigningInput(binding), recoverySecret, randomBytes,
            ), 'base64url'),
        },
        sign: (request: PrivateBrokerOperationRequestV1) => sign(request, createBrokerOperationSigningInputV1(request)),
        signEffect: (request: PrivateBrokerEffectRequestV1) => sign(request, createBrokerEffectSigningInputV1(request)),
    };
}
