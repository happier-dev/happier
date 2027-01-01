import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import {
    BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1, BROKER_MACHINE_REPAIR_SETUP_PATH_V1, BROKER_MACHINE_REPAIR_RESTART_PATH_V1,
    BrokerMachineRepairSetupOperandV1Schema, BrokerMachineRepairSetupV1Schema,
    brokerMachineRepairOperandContextV1, brokerMachineRepairSetupSigningInputV1,
    BrokerMachineRepairRestartV1Schema, BrokerMachineRepairRestartSuccessV1Schema, brokerMachineRepairRestartSigningInputV1,
} from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import { hasValidBrokerPressTime, verifyBrokerOwnerSignatureV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { derivePrivateBrokerOccurrenceIdV1 } from '@happier-dev/protocol/deployments/privateBrokerOccurrenceIdV1';
import { evaluateMaintenanceWindowV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { BrokerRepairJobInputV1Schema, type BrokerScheduledJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { computeSshHostKeyFingerprint } from '@happier-dev/protocol/ssh/hostTrust';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { normalizeManagedRepairAddress, runManagedRepairSsh } from '@/app/machines/managed/runManagedRepairSsh';

import { admitBrokerAccount } from './privateBrokerAccountStore';
import { openBrokerEntrySecret, readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { consumeBrokerMachineRepairPress, pinBrokerMachineRepairSigner, readBrokerMachineRepairSigner } from './privateBrokerMachineRepairStore';
import { admitPrivateBrokerRepairJob, recordPrivateBrokerRepairTarget } from './privateBrokerPermissions';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { deriveBrokerSshKey } from './privateBrokerSshKey';
import { brokerFailure, brokerUnavailable, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
type Settings = BrokerEntryKeyring & Readonly<{
    brokerId: string;
    proofLifetimeMs: number;
    restoredAt?: number;
    rentalReceiptSeed?: Uint8Array;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
}>;

export async function runBrokerAutomaticMachineRepair(
    store: Store, settings: Settings, job: BrokerScheduledJobV1, signal: AbortSignal,
) {
    const parsed = BrokerRepairJobInputV1Schema.safeParse(job.input);
    if (!parsed.success || job.rentalRouting || job.runtime !== undefined || signal.aborted) return brokerUnavailable();
    const admitted = await admitPrivateBrokerRepairJob(store, settings, job.occurrence, parsed.data);
    if (!admitted.ok) return admitted;
    const { permission, permissionResourceId, revision } = admitted;
    const { subject, homeId, ownerAccountId, permissionId } = permission;
    if (!subject.window) return brokerUnavailable();
    const due = evaluateMaintenanceWindowV1(subject.window, Date.now());
    if (!due.inWindow) return brokerUnavailable();
    const operationId = derivePrivateBrokerOccurrenceIdV1(
        'happier:broker:machine-repair:v1', homeId, ownerAccountId, permissionId, Date.parse(due.occurrenceStartDate),
    );
    const key = deriveBrokerSshKey(settings, { homeId, accountId: ownerAccountId, machineId: subject.machineId }, 'enrolment-login');
    if (!key || key.publicKey !== subject.target.publicKey) return brokerFailure('target_mismatch');
    const digest = job.occurrence.permission.permissionDigest;
    return runConsumedPrivateBrokerOperation<
        typeof key, ReturnType<typeof BrokerMachineRepairRestartSuccessV1Schema.parse>
    >({
        store, operationId, digest, signal, success: BrokerMachineRepairRestartSuccessV1Schema,
        consume: async () => await store.consume({
            resourceId: permissionResourceId, resourceRevision: revision, operationId,
        }, digest) ? key : undefined,
        readOutcome: () => store.readOutcome(operationId),
        run: async ({ privateKey }) => ({
            ok: true, result: await runManagedRepairSsh({
                address: subject.target.address, port: subject.target.port, hostKey: subject.target.hostKey,
                privateKey, command: 'restart', publicAddressRequired: true, signal,
            }),
        }),
    });
}

export function registerBrokerMachineRepair(app: FastifyInstance, store: Store, settings: Settings): void {
    app.post(BROKER_MACHINE_REPAIR_SETUP_PATH_V1, async (request, reply) => {
        const parsed = BrokerMachineRepairSetupV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(403).send(brokerUnavailable());
        const { signature, ...input } = parsed.data;
        const { homeId, accountId, machineId, operationId, signingPublicKey, sealedOperand } = input;
        if (homeId !== settings.authenticatedHome(request) || input.brokerId !== settings.brokerId
            || !hasValidBrokerPressTime(input, Date.now(), settings)
            || !await verifyBrokerOwnerSignatureV1(signingPublicKey, signature, brokerMachineRepairSetupSigningInputV1(input))) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const key = readBrokerEntryWrappingKey(settings, sealedOperand.keyId);
        const operand = key && await openBrokerEntrySecret(key, brokerMachineRepairOperandContextV1(input, key.keyId),
            sealedOperand, BrokerMachineRepairSetupOperandV1Schema);
        if (!operand) return reply.code(403).send(brokerUnavailable());
        const scope = { homeId, accountId, machineId };
        const pair = deriveBrokerSshKey(settings, scope, 'enrolment-login');
        if (!pair) return reply.code(503).send(brokerUnavailable());
        if (!await admitBrokerAccount(store.pool, scope, client => pinBrokerMachineRepairSigner(client, parsed.data))) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const answerKey = decodeBase64(operand.answerKey, 'base64url');
        try {
            const { publicKey } = pair;
            const sealedAnswer = sealBrokerAnswerV1(answerKey, operationId, BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1,
                { ...scope, publicKey }, randomBytes);
            return { ok: true, publicKey, sealedAnswer };
        } finally {
            answerKey.fill(0);
        }
    });
    app.post(BROKER_MACHINE_REPAIR_RESTART_PATH_V1, async (request, reply) => {
        const parsed = BrokerMachineRepairRestartV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(403).send(brokerUnavailable());
        const { signature, ...input } = parsed.data;
        if (input.homeId !== settings.authenticatedHome(request) || input.brokerId !== settings.brokerId
            || !hasValidBrokerPressTime(input, Date.now(), settings)) return reply.code(403).send(brokerUnavailable());

        const signal = createRequestAbortSignal(reply);
        if (signal.aborted) return reply.code(409).send(brokerUnavailable());
        const { operationId, target } = input;
        const { address, port, hostKey, fingerprint } = target;
        if (normalizeManagedRepairAddress(address) !== address || computeSshHostKeyFingerprint(hostKey.split(' ')[1]!) !== fingerprint) {
            return reply.code(403).send(brokerFailure('target_mismatch'));
        }
        const signed = brokerMachineRepairRestartSigningInputV1(input);
        const digest = computeCanonicalDomainSeparatedDigest('happier:broker:machine-repair-press:v1', [signed]);
        const admission = await admitBrokerAccount(store.pool, input, async client => {
            const signer = await readBrokerMachineRepairSigner(client, input);
            if (!signer || !await verifyBrokerOwnerSignatureV1(signer, signature, signed)) return null;
            const key = deriveBrokerSshKey(settings, input, 'enrolment-login');
            if (!key || key.publicKey !== target.publicKey) return null;
            const consumed = await consumeBrokerMachineRepairPress(client, parsed.data, digest);
            return { key, consumed };
        });
        if (!admission) return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        const result = await runConsumedPrivateBrokerOperation<
            typeof admission.key, ReturnType<typeof BrokerMachineRepairRestartSuccessV1Schema.parse>
        >({
            store, operationId, digest, signal, success: BrokerMachineRepairRestartSuccessV1Schema,
            consume: async () => admission.consumed ? admission.key : undefined,
            readOutcome: () => store.readOutcome(operationId),
            run: async key => {
                const result = await runManagedRepairSsh({
                    address, port, hostKey, privateKey: key.privateKey, command: 'restart', publicAddressRequired: true, signal,
                });
                if (result.outcome === 'service_active' || result.outcome === 'service_failed' || result.outcome === 'service_inactive') {
                    const remembered = await recordPrivateBrokerRepairTarget(store, input).catch(() => false);
                    if (!remembered) return { ok: true, result: { ...result, cleanupWarning: true } };
                }
                return { ok: true, result };
            },
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    });

}
