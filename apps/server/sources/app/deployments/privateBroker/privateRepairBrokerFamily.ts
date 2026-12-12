import { readFile } from 'node:fs/promises';

import type { Pool } from 'pg';

import { readManagedBootstrapSshPublicKey } from '@happier-dev/cli-common/machines/managed';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import {
    MACHINE_REPAIR_BROKER_LIVE_RELAY_HTTP_PATH_V1,
    MachineRepairBrokerLiveRelayResultV1Schema,
    MachineRepairBrokerOperatorPinV1Schema,
    verifyMachineRepairBrokerPublicEnrollmentV1,
    type MachineRepairBrokerLiveRelayRequestV1,
    type MachineRepairBrokerLiveRelayResultV1,
    type MachineRepairBrokerPublicEnrollmentV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { connectPrivateRepairBrokerStore } from './privateRepairBrokerStore';
import { registerPrivateRepairBrokerRoutes, type PrivateRepairBrokerDispatchKey } from './privateRepairBrokerRoutes';

type PrivateRepairBrokerConfiguration = Readonly<{
    key: PrivateRepairBrokerDispatchKey;
    relayHomeId: string;
    relayOrigin: string;
    relayToken: string;
}>;

function readCanonicalBase64Url32(value: string, name: string): Uint8Array {
    let decoded: Uint8Array;
    try {
        decoded = decodeBase64(value, 'base64url');
    } catch {
        throw new Error(`${name} must be canonical base64url`);
    }
    if (decoded.length !== 32 || encodeBase64(decoded, 'base64url') !== value) {
        decoded.fill(0);
        throw new Error(`${name} must be a canonical 32-byte base64url value`);
    }
    return decoded;
}

function readHttpsOrigin(raw: string): string {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error('Private repair broker relay origin must be an HTTPS origin');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/'
        || url.search || url.hash || raw !== url.origin && raw !== `${url.origin}/`) {
        throw new Error('Private repair broker relay origin must be an HTTPS origin');
    }
    return url.origin;
}

async function readPrivateRepairBrokerConfiguration(env: NodeJS.ProcessEnv): Promise<PrivateRepairBrokerConfiguration | null> {
    const signingKeyFile = env.HAPPIER_PRIVATE_REPAIR_BROKER_SIGNING_KEY_FILE?.trim();
    if (!signingKeyFile) return null;
    const relayHomeId = env.HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_HOME_ID?.trim();
    const relayOriginRaw = env.HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_ORIGIN?.trim();
    const relayToken = env.HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN?.trim();
    if (!relayHomeId || !relayOriginRaw || !relayToken) {
        throw new Error('Private repair broker configuration is incomplete');
    }
    const relayOrigin = readHttpsOrigin(relayOriginRaw);
    const relayTokenBytes = readCanonicalBase64Url32(relayToken, 'Private repair broker relay token');
    relayTokenBytes.fill(0);
    const seed = readCanonicalBase64Url32((await readFile(signingKeyFile, 'utf8')).trim(), 'Private repair broker signing key file');
    try {
        const { publicKey, secretKey } = deriveEd25519KeyPair(seed);
        return { key: { publicKey, privateKey: secretKey }, relayHomeId, relayOrigin, relayToken };
    } finally {
        seed.fill(0);
    }
}

function relayHomeId(request: MachineRepairBrokerLiveRelayRequestV1): string {
    return request.kind === 'probe' ? request.probe.homeId : request.dispatch.dispatch.request.homeId;
}

function createLiveRelay(config: PrivateRepairBrokerConfiguration) {
    return async (request: MachineRepairBrokerLiveRelayRequestV1, signal: AbortSignal): Promise<MachineRepairBrokerLiveRelayResultV1> => {
        if (relayHomeId(request) !== config.relayHomeId || signal.aborted) return { kind: 'outcome_uncertain' };
        try {
            const response = await fetch(`${config.relayOrigin}${MACHINE_REPAIR_BROKER_LIVE_RELAY_HTTP_PATH_V1}`, {
                method: 'POST',
                headers: { authorization: `Bearer ${config.relayToken}`, 'content-type': 'application/json' },
                body: JSON.stringify(request),
                redirect: 'error',
                signal,
            });
            if (!response.ok) return { kind: 'outcome_uncertain' };
            const parsed = MachineRepairBrokerLiveRelayResultV1Schema.safeParse(await response.json());
            return parsed.success ? parsed.data : { kind: 'outcome_uncertain' };
        } catch {
            return { kind: 'outcome_uncertain' };
        }
    };
}

/**
 * Adds the optional repair family to the existing isolated broker transport.
 * It shares the broker-owned pool and authentication callback; it owns no
 * second server, pool, or Home-facing authority.
 */
export async function installPrivateRepairBrokerFamily(app: FastifyInstance, input: Readonly<{
    pool: Pool;
    brokerId: string;
    env: NodeJS.ProcessEnv;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
}>): Promise<boolean> {
    const config = await readPrivateRepairBrokerConfiguration(input.env);
    if (!config) return false;
    try {
        const store = await connectPrivateRepairBrokerStore(input.pool);
        registerPrivateRepairBrokerRoutes(app, {
            brokerId: input.brokerId,
            key: config.key,
            store,
            authenticatedHome: input.authenticatedHome,
            relay: createLiveRelay(config),
        });
        app.addHook('onClose', async () => {
            config.key.privateKey.fill(0);
        });
        return true;
    } catch (error) {
        config.key.privateKey.fill(0);
        throw error;
    }
}

/**
 * Pins independently supplied broker/installation/Account facts. The output
 * is deliberately only the signed enrollment that an installer may receive.
 */
export async function pinPrivateRepairBrokerFromOperator(pool: Pool, input: Readonly<{
    brokerId: string;
    env: NodeJS.ProcessEnv;
    instructions: unknown;
}>): Promise<MachineRepairBrokerPublicEnrollmentV1> {
    const config = await readPrivateRepairBrokerConfiguration(input.env);
    if (!config) throw new Error('Private repair broker signing key is not configured');
    try {
        const pin = MachineRepairBrokerOperatorPinV1Schema.parse(input.instructions);
        const publicKey = encodeBase64(config.key.publicKey, 'base64url');
        const enrollment = pin.enrollment;
        if (enrollment.brokerId !== input.brokerId || enrollment.homeId !== config.relayHomeId
            || pin.operatorBrokerPublicKey !== publicKey || enrollment.brokerDispatchPublicKey !== publicKey
            || !verifyMachineRepairBrokerPublicEnrollmentV1({ signed: enrollment, operatorBrokerPublicKey: config.key.publicKey })
            || readManagedBootstrapSshPublicKey(pin.repairPrivateKey) !== enrollment.repairPublicKey) {
            throw new Error('Private repair broker operator pin is invalid');
        }
        const store = await connectPrivateRepairBrokerStore(pool);
        const outcome = await store.enroll({
            bindingId: enrollment.bindingId,
            brokerId: enrollment.brokerId,
            homeId: enrollment.homeId,
            accountId: enrollment.accountId,
            machineId: enrollment.machineId,
            installationId: enrollment.installationId,
            credentialRevision: enrollment.credentialRevision,
            accountSigningPublicKey: pin.accountSigningPublicKey,
            installationPublicKey: pin.installationPublicKey,
            repairPrivateKey: pin.repairPrivateKey,
            enrollment,
            target: pin.repairTarget,
        });
        if (outcome === 'conflict') throw new Error('Private repair broker pin conflicts with existing binding');
        return enrollment;
    } finally {
        config.key.privateKey.fill(0);
    }
}
