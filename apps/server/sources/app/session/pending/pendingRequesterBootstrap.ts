import type { Prisma } from '@prisma/client';
import { SessionPendingStartupCustodyV1Schema, type SessionPendingRequesterBootstrapRequestV1,
    type SessionPendingRequesterBootstrapResponseV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readOwnSessionContentRootTargetInTx } from '@/app/session/create/readOwnSessionContentRootTargetInTx';
import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getActivePrismaRuntime } from '@/storage/prisma';

/** Only the admitted installation can recover opaque birth custody, then acknowledge its local persistence. */
export async function accessPendingRequesterBootstrap(input: Readonly<{
    custodianAccountId: string;
    machineId: string;
    installationId: string;
    request: Extract<SessionPendingRequesterBootstrapRequestV1, { operation: 'list' | 'consume' }>;
}>): Promise<SessionPendingRequesterBootstrapResponseV1> {
    const capture = input.request.operation === 'consume' ? inTx : inReadSnapshot;
    return capture<SessionPendingRequesterBootstrapResponseV1>(async tx => {
        const machine = await tx.machine.findFirst({ where: { id: input.machineId, accountId: input.custodianAccountId,
            installationId: input.installationId }, select: { id: true } });
        if (!machine) return { v: 1, ok: false };

        // Read this Machine's bound Session IDs directly via `AccessKey_machineId_idx`
        // (and chunk through `portableQueryChunks`) so Prisma never lowers
        // `session.accessKeys.some` into a full `Session` table scan across all tenants.
        let boundSessionIds: string[];
        if (input.request.sessionId) {
            const accessKey = await tx.accessKey.findFirst({
                where: { machineId: input.machineId, sessionId: input.request.sessionId },
                select: { sessionId: true },
            });
            if (!accessKey) {
                return input.request.operation === 'consume'
                    ? { v: 1, ok: false }
                    : { v: 1, ok: true, bootstraps: [] };
            }
            boundSessionIds = [accessKey.sessionId];
        } else {
            const accessKeys = await tx.accessKey.findMany({
                where: { machineId: input.machineId },
                select: { sessionId: true },
            });
            boundSessionIds = [...new Set(accessKeys.map(row => row.sessionId))];
            if (boundSessionIds.length === 0) {
                return { v: 1, ok: true, bootstraps: [] };
            }
        }

        const pendingSelect = {
            id: true, sessionId: true, localId: true, inputAdmissionReceipt: true, requesterBootstrap: true,
            session: { select: { accountId: true } },
        } as const;
        type PendingBootstrapRow = Prisma.SessionPendingMessageGetPayload<{ select: typeof pendingSelect }>;
        const rows: PendingBootstrapRow[] = [];
        for (const chunk of portableQueryChunks({ values: boundSessionIds, bindingsPerValue: 1, fixedBindings: 6 })) {
            const batch = await tx.sessionPendingMessage.findMany({
                where: {
                    sessionId: chunk.length === 1 ? chunk[0]! : { in: [...chunk] },
                    ...(input.request.operation === 'consume' ? { localId: input.request.requestId } : {}),
                    status: 'queued', targetExecutionRunId: null, providerAction: null,
                    requesterBootstrap: { not: getActivePrismaRuntime().DbNull },
                    OR: [{ deliveryState: null }, { deliveryState: 'blocked' }],
                },
                select: pendingSelect,
            });
            rows.push(...batch);
        }
        const bootstraps: Extract<SessionPendingRequesterBootstrapResponseV1, { bootstraps: unknown }>['bootstraps'] = [];
        const startupRows = rows.map(row => ({ ...row, bootstrap: SessionPendingStartupCustodyV1Schema.safeParse(row.requesterBootstrap) }));
        const ownSessionIds = startupRows.flatMap(row =>
            row.session.accountId === input.custodianAccountId && row.bootstrap.success
            && row.bootstrap.data.kind === 'own_content_root_v1' && row.bootstrap.data.installationId === input.installationId
                ? [row.sessionId] : []);
        const distinctOwnSessionIds = [...new Set(ownSessionIds)];
        const ownSessionKeys: Array<Readonly<{ sessionId: string; encryptedDataKey: Uint8Array }>> = [];
        if (distinctOwnSessionIds.length > 0 && await readOwnSessionContentRootTargetInTx(tx, {
            accountId: input.custodianAccountId, machineId: input.machineId, installationId: input.installationId,
        }) === 'ready') {
            for (const chunk of portableQueryChunks({ values: distinctOwnSessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                const rowsChunk = await tx.sessionDataKeyEnvelope.findMany({ where: {
                    sessionId: { in: [...chunk] }, recipientAccountId: input.custodianAccountId,
                }, select: { sessionId: true, encryptedDataKey: true } });
                ownSessionKeys.push(...rowsChunk);
            }
        }
        const ownSelfSessions = new Set(ownSessionKeys.filter(row =>
            readEncryptedDataKeyEnvelopeV1Tag(row.encryptedDataKey) === ENCRYPTED_DATA_KEY_SELF_TAG).map(row => row.sessionId));
        for (const row of startupRows) {
            const target = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.admittedTarget;
            if (!target || target.machineId !== input.machineId || target.installationId !== input.installationId
                || target.sessionId !== row.sessionId || target.accountId !== row.session.accountId) continue;
            const { bootstrap } = row;
            if (bootstrap.success && bootstrap.data.kind === 'own_content_root_v1'
                && (bootstrap.data.installationId !== target.installationId || target.accountId !== input.custodianAccountId
                    || !ownSelfSessions.has(target.sessionId))) continue;
            if (input.request.operation === 'consume') {
                await tx.sessionPendingMessage.update({ where: { id: row.id },
                    data: { requesterBootstrap: getActivePrismaRuntime().DbNull }, select: { id: true } });
                return { v: 1, ok: true };
            }
            if (bootstrap.success && bootstrap.data.installationId === target.installationId) {
                bootstraps.push({ target, requestId: row.localId, requesterBootstrap: bootstrap.data });
            }
        }
        return input.request.operation === 'consume' ? { v: 1, ok: false } : { v: 1, ok: true, bootstraps };
    });
}
