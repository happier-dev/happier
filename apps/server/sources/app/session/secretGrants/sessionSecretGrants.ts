import {
    MachineSessionSecretGrantV1Schema,
    type MachineSessionSecretGrantSubjectV1,
    type MachineSessionSecretGrantV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
    computeSessionSecretGrantRequestDigestV1,
    type SessionRefreshImportV1,
    type SessionSecretGrantRequestV1,
    type SessionSecretGrantResultV1,
} from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { verifyMachineInstallationProof } from '@happier-dev/protocol';

import { machineSecretGrantStorageKey } from '@/app/deployments/environmentSecretGrantRepository';
import type { Tx } from '@/storage/inTx';

type GrantRow = NonNullable<Awaited<ReturnType<Tx['machineSecretGrant']['findUnique']>>>;

function failure(error: Extract<SessionSecretGrantResultV1, { ok: false }>['error']): SessionSecretGrantResultV1 {
    return { ok: false, error };
}

function sessionGrantRow(grant: MachineSessionSecretGrantV1) {
    const { credential } = grant;
    return {
        subjectKey: machineSecretGrantStorageKey(grant), kind: 'session', machineId: grant.machineId,
        installationId: grant.installationId, sessionId: grant.sessionId, contentEnvelope: grant.sealedContent,
        resourceId: credential.kind === 'savedSecret' ? credential.resourceId : null,
        resourceRevision: credential.kind === 'savedSecret' ? credential.resourceRevision : null,
        providerPluginId: credential.kind === 'connectedService' ? credential.service.pluginId : null,
        providerLocalId: credential.kind === 'connectedService' ? credential.service.localId : null,
        connectedAccountId: credential.kind === 'connectedService' ? credential.accountId : null,
    };
}

function storedSessionGrant(row: GrantRow): MachineSessionSecretGrantV1 | null {
    const parsed = MachineSessionSecretGrantV1Schema.safeParse({
        v: 1, kind: row.kind, machineId: row.machineId, installationId: row.installationId, sessionId: row.sessionId,
        credential: row.connectedAccountId === null
            ? { kind: 'savedSecret', resourceId: row.resourceId, resourceRevision: row.resourceRevision }
            : { kind: 'connectedService', service: { pluginId: row.providerPluginId, localId: row.providerLocalId },
                accountId: row.connectedAccountId },
        sealedContent: row.contentEnvelope,
    });
    return parsed.success && machineSecretGrantStorageKey(parsed.data) === row.subjectKey ? parsed.data : null;
}

/**
 * The one Session grant owner. The issuer (the Session owner, from a device that
 * holds the Account key) writes grants for its Session's admitted installation;
 * only that installation, proving itself, reads them back, and only by exact
 * Session. Placement retirement is the archive/delete/revoke teardown below.
 */
export async function accessSessionSecretGrantsInTx(tx: Tx, actorAccountId: string,
    request: SessionSecretGrantRequestV1,
): Promise<SessionSecretGrantResultV1> {
    const session = await tx.session.findUnique({ where: { id: request.sessionId }, select: { accountId: true, archivedAt: true } });
    if (!session || session.accountId !== actorAccountId || session.archivedAt) return failure('session_unavailable');
    const machine = await tx.machine.findUnique({ where: { id: request.machineId }, select: {
        accountId: true, installationId: true, installationPublicKey: true, revokedAt: true, replacedByMachineId: true } });
    if (!machine || machine.accountId !== actorAccountId || machine.revokedAt || machine.replacedByMachineId
        || machine.installationId !== request.installationId || !machine.installationPublicKey) return failure('machine_unavailable');
    const target = { sessionId: request.sessionId, machineId: request.machineId, installationId: request.installationId };
    const exactTarget = (grant: MachineSessionSecretGrantV1) => grant.sessionId === target.sessionId
        && grant.machineId === target.machineId && grant.installationId === target.installationId;

    if (request.operation === 'set') {
        const grants = request.grants.map(grant => MachineSessionSecretGrantV1Schema.safeParse(grant));
        if (grants.some(parsed => !parsed.success || !exactTarget(parsed.data))) return failure('grant_invalid');
        const admitted = grants.flatMap(parsed => parsed.success ? [parsed.data] : []);
        // A Saved Secret grant names the issuer's own resource at its current revision.
        for (const { credential } of admitted) {
            if (credential.kind !== 'savedSecret') continue;
            const resource = await tx.savedSecretResource.findUnique({ where: { id: credential.resourceId },
                select: { ownerAccountId: true, revision: true } });
            if (resource?.ownerAccountId !== actorAccountId || resource.revision !== credential.resourceRevision) return failure('grant_invalid');
        }
        for (const grant of admitted) {
            const row = sessionGrantRow(grant);
            await tx.machineSecretGrant.upsert({ where: { subjectKey: row.subjectKey }, create: row,
                update: { contentEnvelope: row.contentEnvelope } });
        }
        return { ok: true, grants: admitted };
    }

    const { proof, ...body } = request;
    if (!verifyMachineInstallationProof({ proof, publicKey: machine.installationPublicKey, payload: { version: 1,
        accountId: actorAccountId, machineId: request.machineId, installationId: request.installationId,
        sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } } })) {
        return failure('machine_unavailable');
    }
    if (request.operation === 'read') {
        const rows = await tx.machineSecretGrant.findMany({ where: { kind: 'session', ...target }, orderBy: { subjectKey: 'asc' } });
        return { ok: true, grants: rows.flatMap(row => storedSessionGrant(row) ?? []) };
    }

    const grant = MachineSessionSecretGrantV1Schema.safeParse(request.grant);
    if (!grant.success || !exactTarget(grant.data) || grant.data.credential.kind !== 'connectedService') return failure('grant_invalid');
    // Refresh write-back (R6): the Machine replaces only its own Session grant and leaves
    // the Account copy to the trusted-device importer; it never writes Account storage.
    const updated = await tx.machineSecretGrant.updateMany({ where: { subjectKey: machineSecretGrantStorageKey(grant.data), ...target },
        data: { contentEnvelope: grant.data.sealedContent, accountRefreshEnvelope: request.accountRefreshEnvelope } });
    return updated.count === 1 ? { ok: true, grants: [grant.data] } : failure('grant_missing');
}

/** Pending refreshed credentials of this Account's Sessions, for the trusted-device importer only. */
export async function listSessionRefreshImportsInTx(tx: Tx, accountId: string): Promise<SessionRefreshImportV1[]> {
    const rows = await tx.machineSecretGrant.findMany({ where: { kind: 'session', accountRefreshEnvelope: { not: null },
        session: { accountId } }, orderBy: { subjectKey: 'asc' } });
    return rows.flatMap(row => {
        const grant = storedSessionGrant(row);
        if (!grant || row.accountRefreshEnvelope === null) return [];
        const { sealedContent: _sealed, ...subject } = grant;
        return [{ subject, accountRefreshEnvelope: row.accountRefreshEnvelope }];
    });
}

/** Compare-and-clear after import, so a newer refresh is never dropped by an older import. */
export async function settleSessionRefreshImportInTx(tx: Tx, accountId: string, imported: SessionRefreshImportV1): Promise<boolean> {
    const subject: MachineSessionSecretGrantSubjectV1 = imported.subject;
    const cleared = await tx.machineSecretGrant.updateMany({ where: { subjectKey: machineSecretGrantStorageKey(subject),
        accountRefreshEnvelope: imported.accountRefreshEnvelope, session: { accountId } }, data: { accountRefreshEnvelope: null } });
    return cleared.count === 1;
}

/** Archive or delete retires the Session's placement; idle and runtime exit do not (R5). */
export async function deleteSessionSecretGrantsInTx(tx: Tx, sessionId: string): Promise<void> {
    await tx.machineSecretGrant.deleteMany({ where: { kind: 'session', sessionId } });
}

/** Machine revoke retires every Session grant sealed to it; deployment grants keep their own lifecycle. */
export async function deleteMachineSessionSecretGrantsInTx(tx: Tx, machineId: string): Promise<void> {
    await tx.machineSecretGrant.deleteMany({ where: { kind: 'session', machineId } });
}
