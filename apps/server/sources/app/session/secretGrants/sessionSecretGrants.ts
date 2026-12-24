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
    type SessionSecretGrantWithheldV1,
} from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { deriveRestrictedSpawnSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import { areSavedSecretRevisionsCurrentInTx } from '@/app/account/savedSecrets/savedSecretCurrentness';
import { readQualifiedConnectedAccountSourceIdentitiesInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { hasCurrentSessionScopedMachineAccessInTx, readCurrentAttachedRunMachineAdmissionInTx } from '@/app/api/socket/sessionScopedBinding';
import { machineSecretGrantStorageKey } from '@/app/deployments/environmentSecretGrantRepository';
import { readRestrictedTargetForAccountCustody, resolveEffectiveMachineAccessClassInTx } from '@/app/machines/machineAccess';
import { readMachineInstallationRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { acquireAccountAndSessionFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { auth } from '@/app/auth/auth';
import { verifyCurrentExternalActionPrincipalInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { eventRouter } from '@/app/events/eventRouter';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { validateSessionDirectTeamCredentialGrantInTx, writeSessionTeamCredentialBindingsInTx } from '@/app/teams/credentials/sessionBinding';
import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';

type GrantRow = NonNullable<Awaited<ReturnType<Tx['machineSecretGrant']['findUnique']>>>;

type GrantFailure = Extract<SessionSecretGrantResultV1, { ok: false }>;

function failure(error: GrantFailure['error'], reason?: GrantFailure['reason']): SessionSecretGrantResultV1 {
    return { ok: false, error, ...(reason ? { reason } : {}) };
}

function storedSessionGrant(row: GrantRow): MachineSessionSecretGrantV1 | null {
    const parsed = MachineSessionSecretGrantV1Schema.safeParse({
        v: 1, kind: row.kind, machineId: row.machineId, installationId: row.installationId, sessionId: row.sessionId,
        credential: row.teamCredentialResourceId !== null
            ? { kind: 'teamCredential', teamId: row.teamId, resourceId: row.teamCredentialResourceId, resourceRevision: row.resourceRevision }
            : row.connectedAccountId === null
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
    restrictedSpawnPublicationProof?: string;
    /**
     * A person at their Machine's own CLI Account sign-in, or the sign-in the Home made for their work on the target
     * Machine: it publishes only what its own signed start proves.
     */
    machineSignInId?: string;
    /** The issuer's own sign-in; a `pick` is admitted under it. */
    authentication?: SessionAccessAuthentication;
}>,
    request: SessionSecretGrantRequestV1,
): Promise<SessionSecretGrantResultV1> {
    const actorAccountId = actor.accountId;
    const issued = request.operation === 'set' ? request.grants : [];
    if (request.operation === 'set' || request.operation === 'pick') {
        if (!actor.presentUserIssuer && !(actor.machineSignInId && actor.restrictedSpawnPublicationProof)) {
            return failure('machine_unavailable');
        }
        await acquireAccountAndSessionFencesInTx(tx, {
            accountIds: [actorAccountId], sessionIds: [request.sessionId],
            // Saved Secret revision writes hold the serializing Account fence before retiring old grants.
            intent: issued.some(grant => grant.credential.kind === 'savedSecret') ? 'serializing' : 'content',
        });
    }
    const publicationProof = request.operation !== 'read' && request.operation !== 'refresh' ? actor.restrictedSpawnPublicationProof : undefined;
    const session = await tx.session.findUnique({ where: { id: request.sessionId }, select: { id: true, accountId: true, archivedAt: true,
        ...(publicationProof ? { tag: true, encryptionMode: true, runtimeMachineTarget: true } : {}) } });
    if (!session || session.accountId !== actorAccountId || session.archivedAt) return failure('session_unavailable');
    const target = { sessionId: request.sessionId, machineId: request.machineId, installationId: request.installationId };
    const exactTarget = (grant: MachineSessionSecretGrantV1) => grant.sessionId === target.sessionId
        && grant.machineId === target.machineId && grant.installationId === target.installationId;
    if (request.operation === 'set' || request.operation === 'pick') {
        const admission = await readCurrentAttachedRunMachineAdmissionInTx({ tx, accountId: actorAccountId,
            sessionId: target.sessionId, machineId: target.machineId, lockAuthority: true });
        if (admission?.installationId !== target.installationId) return failure('machine_unavailable');
        const { machineId } = target;
        const machine = await tx.machine.findUnique({ where: { id: machineId }, select: { accessClass: true } });
        const recipient = await readMachineInstallationRecipientInTx(tx, { machineId });
        if (recipient.status !== 'available'
            || recipient.recipient.installationId !== target.installationId
            || recipient.recipient.accountId !== admission.custodianAccountId) return failure('machine_unavailable');
        if (issued.some(grant => !exactTarget(grant))) return failure('grant_invalid');

        let signedPublication = false;
        let credentialGrants = admission.custodianAccountId === actorAccountId;
        if (publicationProof && admission.custodianAccountId !== actorAccountId && session.runtimeMachineTarget != null) {
            const placement = readStoredSessionMachineBinding(session);
            const claims = placement && await auth.verifyExternalActionExecutionAuthorizationClaims(publicationProof);
            const binding = claims?.binding;
            if (placement && binding && 'authentication' in binding
                && (binding.authentication.kind === 'account' && actor.presentUserIssuer
                    || actor.machineSignInId !== undefined && claims.requesterSignInId === actor.machineSignInId
                        // The Home signs this codec for a `terminal` sign-in only on the Machine it was made for.
                        && (readExternalActionBindingAuthority(binding) === 'present_user'
                            || binding.authentication.kind === 'terminal' && binding.restrictedSessionSpawnCodec === true))
                && (machine?.accessClass === 'restricted' || binding.restrictedTarget === true)
                && binding.actionId === 'session.spawn_new' && binding.accountId === actorAccountId
                && binding.custodianAccountId === admission.custodianAccountId && binding.serverIdentityId === placement.homeId
                && binding.target.kind === 'machine' && binding.target.machineId === target.machineId
                && binding.machineId === target.machineId && binding.installationId === target.installationId
                && placement.machineId === target.machineId && placement.installationId === target.installationId
                && !binding.sessionActionOrigin && !binding.sessionActionSource && !binding.workflowActionOrigin
                && !binding.managedContinuation && !binding.managedAdmission && !binding.handoffContinuation && !binding.nativeCredentialSpawnChild
                && binding.accountEncryptionMode === session.encryptionMode
                && session.tag === deriveRestrictedSpawnSessionCreationTagV1(binding)
                && await verifyCurrentExternalActionPrincipalInTx(tx, binding)) {
                const key = binding.accountEncryptionMode === 'e2ee' ? await tx.accessKey.findUnique({
                    where: { accountId_machineId_sessionId: { accountId: actorAccountId, machineId: target.machineId, sessionId: target.sessionId } },
                    select: { machineEnvelope: true },
                }) : null;
                signedPublication = binding.accountEncryptionMode === 'plain'
                    || Boolean(binding.restrictedSessionSpawnCodec && key?.machineEnvelope);
                credentialGrants = signedPublication && binding.sessionCredentialGrants === true;
            }
        }
        // On a Full Machine only the signed Session birth may receive grants, and a CLI sign-in never publishes without it.
        if ((machine?.accessClass !== 'restricted' || !actor.presentUserIssuer) && !signedPublication) return failure('machine_unavailable');
        // On another person's Machine only a start the Home signed as Full on both sides takes more than Saved Secrets.
        if (!credentialGrants && issued.some(grant => grant.credential.kind !== 'savedSecret')) return failure('grant_invalid');
        if (request.operation === 'pick') {
            // Another person's Machine sends the birth, so the member's own request records their direct Team picks.
            // It publishes nothing: the member's device opens each one for this Session, then `set` carries the grants.
            if (!credentialGrants || request.teamCredentialBindings.some(pick => pick.resourceId === null
                || pick.deliveryMode !== 'direct' || pick.teamId === undefined
            || pick.slot.kind !== 'connected_service_purpose')) return failure('grant_invalid');
            const picked = await writeSessionTeamCredentialBindingsInTx(tx, { sessionId: target.sessionId,
                accountId: actorAccountId, intents: request.teamCredentialBindings, authentication: actor.authentication });
            return picked.ok ? { ok: true, grants: [] } : failure('grant_invalid', picked.reason);
        }

        const credentials = issued.map(grant => grant.credential);
        const saved = credentials.filter(credential => credential.kind === 'savedSecret');
        if (!await areSavedSecretRevisionsCurrentInTx(tx, saved.map(credential => ({ ...credential, ownerAccountId: actorAccountId })))) {
            return failure('grant_invalid');
        }
        const connected = credentials.filter(credential => credential.kind === 'connectedService');
        const sources = await readQualifiedConnectedAccountSourceIdentitiesInTx(tx, connected.map(({ service, accountId }) => ({
            accountId: actorAccountId, ref: { service, accountId },
        })));
        if (sources.some(source => source?.status !== 'connected')) return failure('grant_invalid');
        for (const credential of credentials) {
            if (credential.kind !== 'teamCredential') continue;
            const retained = await validateSessionDirectTeamCredentialGrantInTx(tx, { sessionId: target.sessionId,
                accountId: actorAccountId, teamId: credential.teamId, resourceId: credential.resourceId,
                resourceRevision: credential.resourceRevision });
            if (!retained.ok) return failure('grant_invalid', retained.reason);
        }

        if (issued.length > 0) {
            // Last-write-wins per subjectKey matches sequential upsert while collapsing
            // fresh Session birth inserts into 1 key lookup + 1 batched createMany.
            const latestBySubjectKey = new Map<string, MachineSessionSecretGrantV1>();
            for (const grant of issued) {
                latestBySubjectKey.set(machineSecretGrantStorageKey(grant), grant);
            }
            const subjectKeys = [...latestBySubjectKey.keys()];
            const existingKeys = new Set<string>();
            for (const chunk of portableQueryChunks({ values: subjectKeys, bindingsPerValue: 1, fixedBindings: 0 })) {
                const existing = await tx.machineSecretGrant.findMany({
                    where: { subjectKey: { in: [...chunk] } },
                    select: { subjectKey: true },
                });
                for (const row of existing) existingKeys.add(row.subjectKey);
            }
            const toCreate: Array<{
                subjectKey: string;
                kind: string;
                sessionId: string;
                machineId: string;
                installationId: string;
                resourceId?: string;
                resourceRevision?: number;
                teamId?: string;
                teamCredentialResourceId?: string;
                providerPluginId?: string;
                providerLocalId?: string;
                connectedAccountId?: string;
                contentEnvelope: string;
            }> = [];
            const toUpdate: Array<Readonly<{ subjectKey: string; contentEnvelope: string }>> = [];
            for (const [subjectKey, grant] of latestBySubjectKey) {
                if (existingKeys.has(subjectKey)) {
                    toUpdate.push({ subjectKey, contentEnvelope: grant.sealedContent });
                } else {
                    const { credential } = grant;
                    // Exactly one locator per row: the Protocol arm decides which.
                    const locator = credential.kind === 'savedSecret'
                        ? { resourceId: credential.resourceId, resourceRevision: credential.resourceRevision }
                        : credential.kind === 'teamCredential'
                            ? { teamId: credential.teamId, teamCredentialResourceId: credential.resourceId,
                                resourceRevision: credential.resourceRevision }
                            : { providerPluginId: credential.service.pluginId, providerLocalId: credential.service.localId,
                                connectedAccountId: credential.accountId };
                    toCreate.push({
                        subjectKey, kind: 'session', ...target, ...locator, contentEnvelope: grant.sealedContent,
                    });
                }
            }
            if (toCreate.length > 0) {
                for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 13, fixedBindings: 0 })) {
                    await tx.machineSecretGrant.createMany({ data: [...chunk] });
                }
            }
            if (toUpdate.length > 1 && typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function') {
                const { sql, identifier } = storageSql();
                const table = identifier('MachineSecretGrant');
                const subjectKeyCol = identifier('subjectKey');
                const contentEnvelopeCol = identifier('contentEnvelope');
                const accountRefreshEnvelopeCol = identifier('accountRefreshEnvelope');
                for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 3, fixedBindings: 0 })) {
                    const contentCases = sql.join(
                        chunk.map(({ subjectKey, contentEnvelope }) => sql.sql`WHEN ${subjectKey} THEN ${contentEnvelope}`),
                        ' ',
                    );
                    const subjectKeyList = sql.join(chunk.map(({ subjectKey }) => sql.sql`${subjectKey}`));
                    await tx.$executeRaw(sql.sql`
                        UPDATE ${table}
                        SET ${contentEnvelopeCol} = CASE ${subjectKeyCol} ${contentCases} ELSE ${contentEnvelopeCol} END,
                            ${accountRefreshEnvelopeCol} = NULL
                        WHERE ${subjectKeyCol} IN (${subjectKeyList})
                    `);
                }
            } else {
                for (const item of toUpdate) {
                    await tx.machineSecretGrant.update({
                        where: { subjectKey: item.subjectKey },
                        data: { contentEnvelope: item.contentEnvelope, accountRefreshEnvelope: null },
                        select: { subjectKey: true },
                    });
                }
            }
        }
        if (signedPublication) {
            afterTx(tx, () => eventRouter.emitRestrictedSessionBirthPublished({ ...target, custodianAccountId: admission.custodianAccountId }));
        }
        return { ok: true, grants: issued };
    }
    // Home attributes the birth to the requester and authenticates the installed reader as its separate custodian.
    const installationAccountId = request.operation === 'read' ? actor.installedReaderAccountId ?? actorAccountId : actorAccountId;
    const machine = await tx.machine.findUnique({ where: { id: request.machineId }, select: {
        accountId: true, installationId: true, installationPublicKey: true, revokedAt: true, replacedByMachineId: true, accessClass: true } });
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
    // On another person's Machine, credentials go only while both sides are still Full; Saved Secrets stay.
    const credentialGrants = machine.accountId === actorAccountId || !readRestrictedTargetForAccountCustody(
        await resolveEffectiveMachineAccessClassInTx(tx, { machineId: request.machineId, actorAccountId }), machine.accessClass);

    if (request.operation === 'read') {
        const rows = await tx.machineSecretGrant.findMany({ where: { kind: 'session', ...target,
            ...(credentialGrants ? {} : { resourceId: { not: null } }) }, orderBy: { subjectKey: 'asc' } });
        const grants: MachineSessionSecretGrantV1[] = [];
        const withheld: SessionSecretGrantWithheldV1[] = [];
        for (const grant of rows.flatMap(row => storedSessionGrant(row) ?? [])) {
            if (grant.credential.kind === 'teamCredential') {
                // The Session owner's retained check, never the Machine reader's.
                const { teamId, resourceId, resourceRevision } = grant.credential;
                const current = await validateSessionDirectTeamCredentialGrantInTx(tx, { sessionId: target.sessionId,
                    accountId: actorAccountId, teamId, resourceId, resourceRevision });
                if (!current.ok) {
                    const { sealedContent: _sealed, ...subject } = grant;
                    withheld.push({ subject, reason: current.reason });
                    continue;
                }
            }
            grants.push(grant);
        }
        return { ok: true, grants, ...(withheld.length > 0 ? { withheld } : {}) };
    }

    const grant = MachineSessionSecretGrantV1Schema.safeParse(request.grant);
    if (!grant.success || !exactTarget(grant.data) || grant.data.credential.kind !== 'connectedService') return failure('grant_invalid');
    if (!credentialGrants) return failure('machine_unavailable');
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
