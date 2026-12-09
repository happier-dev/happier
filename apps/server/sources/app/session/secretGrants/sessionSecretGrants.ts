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

import { readQualifiedConnectedAccountSourceIdentitiesInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { hasCurrentSessionScopedMachineAccessInTx, readCurrentAttachedRunMachineAdmissionInTx } from '@/app/api/socket/sessionScopedBinding';
import { machineSecretGrantStorageKey } from '@/app/deployments/environmentSecretGrantRepository';
import { readMachineInstallationRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { acquireAccountAndSessionFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

type GrantRow = NonNullable<Awaited<ReturnType<Tx['machineSecretGrant']['findUnique']>>>;

function failure(error: Extract<SessionSecretGrantResultV1, { ok: false }>['error']): SessionSecretGrantResultV1 {
    return { ok: false, error };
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

/** Proved installations can access grants only for their current Session binding. */
export async function accessSessionSecretGrantsInTx(tx: Tx, actor: Readonly<{
    accountId: string; presentUserIssuer: boolean; installedReaderAccountId?: string;
}>,
    request: SessionSecretGrantRequestV1,
): Promise<SessionSecretGrantResultV1> {
    const actorAccountId = actor.accountId;
    if (request.operation === 'set') {
        if (!actor.presentUserIssuer) return failure('machine_unavailable');
        await acquireAccountAndSessionFencesInTx(tx, {
            accountIds: [actorAccountId], sessionIds: [request.sessionId],
            // Saved Secret revision writes hold the serializing Account fence before retiring old grants.
            intent: request.grants.some(grant => grant.credential.kind === 'savedSecret') ? 'serializing' : 'content',
        });
    }
    const session = await tx.session.findUnique({ where: { id: request.sessionId }, select: { accountId: true, archivedAt: true } });
    if (!session || session.accountId !== actorAccountId || session.archivedAt) return failure('session_unavailable');
    const target = { sessionId: request.sessionId, machineId: request.machineId, installationId: request.installationId };
    const exactTarget = (grant: MachineSessionSecretGrantV1) => grant.sessionId === target.sessionId
        && grant.machineId === target.machineId && grant.installationId === target.installationId;
    if (request.operation === 'set') {
        const admission = await readCurrentAttachedRunMachineAdmissionInTx({ tx, accountId: actorAccountId,
            sessionId: target.sessionId, machineId: target.machineId, lockAuthority: true });
        if (admission?.installationId !== target.installationId) return failure('machine_unavailable');
        const machine = await tx.machine.findUnique({ where: { id: target.machineId }, select: { accessClass: true } });
        const recipient = await readMachineInstallationRecipientInTx(tx, { machineId: target.machineId });
        if (machine?.accessClass !== 'restricted' || recipient.status !== 'available'
            || recipient.recipient.installationId !== target.installationId
            || recipient.recipient.accountId !== admission.custodianAccountId) return failure('machine_unavailable');
        if (request.grants.some(grant => !exactTarget(grant))) return failure('grant_invalid');

        const credentials = request.grants.map(grant => grant.credential);
        const saved = credentials.filter(credential => credential.kind === 'savedSecret');
        const resourceIds = [...new Set(saved.map(credential => credential.resourceId))];
        const revisions = new Map<string, number>();
        for (const chunk of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const resources = await tx.savedSecretResource.findMany({
                where: { ownerAccountId: actorAccountId, id: { in: [...chunk] } },
                select: { id: true, revision: true },
            });
            for (const resource of resources) revisions.set(resource.id, resource.revision);
        }
        if (saved.some(credential => revisions.get(credential.resourceId) !== credential.resourceRevision)) return failure('grant_invalid');
        const connected = credentials.filter(credential => credential.kind === 'connectedService');
        const sources = await readQualifiedConnectedAccountSourceIdentitiesInTx(tx, connected.map(({ service, accountId }) => ({
            accountId: actorAccountId, ref: { service, accountId },
        })));
        if (sources.some(source => source?.status !== 'connected')) return failure('grant_invalid');

        for (const grant of request.grants) {
            const { credential } = grant;
            const subjectKey = machineSecretGrantStorageKey(grant);
            const locator = credential.kind === 'savedSecret'
                ? { resourceId: credential.resourceId, resourceRevision: credential.resourceRevision }
                : { providerPluginId: credential.service.pluginId, providerLocalId: credential.service.localId,
                    connectedAccountId: credential.accountId };
            await tx.machineSecretGrant.upsert({ where: { subjectKey }, create: {
                subjectKey, kind: 'session', ...target, ...locator, contentEnvelope: grant.sealedContent,
            }, update: { contentEnvelope: grant.sealedContent, accountRefreshEnvelope: null } });
        }
        return { ok: true, grants: request.grants };
    }
    const installationAccountId = request.operation === 'read' ? actor.installedReaderAccountId ?? actorAccountId : actorAccountId;
    const machine = await tx.machine.findUnique({ where: { id: request.machineId }, select: {
        accountId: true, installationId: true, installationPublicKey: true, revokedAt: true, replacedByMachineId: true } });
    if (!machine || machine.accountId !== installationAccountId || machine.revokedAt || machine.replacedByMachineId
        || machine.installationId !== request.installationId || !machine.installationPublicKey) return failure('machine_unavailable');

    const { proof, ...body } = request;
    if (!verifyMachineInstallationProof({ proof, publicKey: machine.installationPublicKey, payload: { version: 1,
        accountId: installationAccountId, machineId: request.machineId, installationId: request.installationId,
        sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } } })) {
        return failure('machine_unavailable');
    }
    if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, accountId: actorAccountId,
        sessionId: target.sessionId, machineId: target.machineId })) return failure('machine_unavailable');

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
