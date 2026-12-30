import { encodeBase64 } from 'privacy-kit';
import { MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 } from '@happier-dev/protocol/changes';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { MachineAccessRecipientCensusResponseV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { TeamRoleV1 } from '@happier-dev/protocol/teams';
import { iterateResourceGrantPrincipalAccountIdsFromFacts, projectCurrentResourceRecipientEnvelope, projectResourceRecipientEnvelope,
    type ResourceGrantPrincipalFacts } from '@/app/teams/resourceGrantAccess';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/db';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { AccountStatus, TeamMembershipStatus } from '@/storage/enums.generated';
import { isEffectiveTeamMembership } from '@/app/teams/memberships/effectiveMembership';
import { isEffectiveTeamGroupMembership } from '@/app/teams/groups/effectiveGroupMembership';
import { createAccountRecipientEnvelopeReadinessReadScope,
    type AccountRecipientEnvelopeReadiness } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { projectRecipientContentKey, type RecipientReadinessRow } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { readCurrentAccountResourceRecipientsInTx, type CurrentAccountResourceRecipient } from '@/app/encryption/accountContentKeyAdmission';
import { inheritManagedControllerRole } from './managed/managedRole';

type Recipient = MachineAccessRecipientCensusResponseV1['recipients'][number] & Readonly<{ current: boolean }>;
type RecipientWork = { cursor: number; recipients: Recipient[] };
type AudienceRow = Readonly<{
    machineId: string; custodianAccountId: string;
    teamId: string | null;
    source: 'account' | 'team' | 'group' | null;
    membershipStatus: TeamMembershipStatus | null;
    membershipRole: TeamRoleV1 | null;
    teamArchivedAt: Date | number | bigint | null; groupArchivedAt: Date | number | bigint | null;
    id: string | null; status: AccountStatus | null;
    inherited: number | bigint | boolean | null; accessLevel: 'view' | 'admin' | null;
}>;
type RecipientRow = AudienceRow & Readonly<{
    cursor: number | bigint | null;
    publicKey: string | null; encryptionMode: string | null;
    contentPublicKey: Uint8Array | null; contentPublicKeySig: Uint8Array | null;
    encryptedDataKey: Uint8Array | null; machineOwnerEnvelopeFingerprint: string | null;
    recipientContentPublicKeyFingerprint: string | null;
}>;

/** One membership acquisition for structural and recipient-envelope projections. */
function machineAudienceQuery(ids: readonly string[], provider: ReturnType<typeof getDbProviderFromEnv>, custodianAccountId?: string) {
    const dialect = resolveDbSqlDialect(provider);
    const bind = (index: number) => dialect === 'postgres' ? `$${index}` : '?';
    // Keep the typed Team arm second: PostgreSQL resolves each UNION pair
    // before later arms, so two leading NULL membership columns become text.
    const absentArchive = dialect === 'postgres' ? 'CAST(NULL AS TIMESTAMP)' : 'NULL';
    const selection = custodianAccountId === undefined
        ? `SELECT "id", "accountId" FROM "Machine" WHERE "id" IN (${ids.map((_, index) => bind(index + 1)).join(',')})`
        : `SELECT ${bind(1)} AS "id", ${bind(2)} AS "accountId"`;
    const sql = `WITH RECURSIVE selected AS (
        ${selection}
    ), authority_sources AS (
        SELECT "id" AS "machineId", "id" AS "sourceMachineId" FROM selected
        UNION
        SELECT a."machineId", m."controllerMachineId"
        FROM authority_sources a JOIN "ManagedMachine" m ON m."enrolledMachineId" = a."sourceMachineId"
        JOIN "Machine" child ON child."id" = a."sourceMachineId" AND child."kind" = 'persistent'
        WHERE m."controllerMachineId" IS NOT NULL
    ), audience AS (
        SELECT s."machineId", g."accountId", 'account' AS "source", NULL AS "teamId", NULL AS "membershipStatus", NULL AS "membershipRole",
            ${absentArchive} AS "teamArchivedAt", ${absentArchive} AS "groupArchivedAt", g."accessLevel",
            CASE WHEN s."machineId" = s."sourceMachineId" THEN 0 ELSE 1 END AS "inherited"
        FROM "MachineGrant" g JOIN authority_sources s ON s."sourceMachineId" = g."machineId"
        WHERE g."principalKind" = 'account'
        UNION ALL
        SELECT s."machineId", tm."accountId", 'team', t."id", tm."status", tm."role", t."archivedAt", ${absentArchive}, g."accessLevel",
            CASE WHEN s."machineId" = s."sourceMachineId" THEN 0 ELSE 1 END
        FROM "MachineGrant" g JOIN authority_sources s ON s."sourceMachineId" = g."machineId"
        JOIN "Team" t ON t."id" = g."teamId" JOIN "TeamMembership" tm ON tm."teamId" = t."id"
        WHERE g."principalKind" = 'team'
        UNION ALL
        SELECT s."machineId", tm."accountId", 'group', t."id", tm."status", tm."role", t."archivedAt", tg."archivedAt", g."accessLevel",
            CASE WHEN s."machineId" = s."sourceMachineId" THEN 0 ELSE 1 END
        FROM "MachineGrant" g JOIN authority_sources s ON s."sourceMachineId" = g."machineId"
        JOIN "TeamGroup" tg ON tg."id" = g."teamGroupId" JOIN "Team" t ON t."id" = tg."teamId"
        JOIN "TeamGroupMembership" gm ON gm."teamGroupId" = tg."id"
        JOIN "TeamMembership" tm ON tm."id" = gm."teamMembershipId"
        WHERE g."principalKind" = 'group'
        UNION ALL
        SELECT s."machineId", m."accountId", 'account', NULL, NULL, NULL, ${absentArchive}, ${absentArchive}, 'admin',
            CASE WHEN s."machineId" = s."sourceMachineId" THEN 0 ELSE 1 END
        FROM authority_sources s JOIN "Machine" m ON m."id" = s."sourceMachineId"
    )`;
    return { sql, bind };
}

function isEffectiveAudienceRecipient<T extends AudienceRow>(row: T): row is T & { id: string; status: 'active' } {
    if (!row.id || row.id === row.custodianAccountId || row.status !== 'active') return false;
    if (row.inherited && inheritManagedControllerRole(row.accessLevel === 'admin' ? 'manage' : 'use', null) === null) return false;
    const lifetime = { accountStatus: row.status, membershipStatus: row.membershipStatus ?? 'active',
        teamArchivedAt: row.teamArchivedAt === null ? null : new Date(Number(row.teamArchivedAt)) };
    const principal: ResourceGrantPrincipalFacts = row.source === 'team'
        ? { kind: 'team', memberships: row.membershipRole === null ? [] : [{ accountId: row.id, role: row.membershipRole,
            effective: isEffectiveTeamMembership(lifetime) }] }
        : row.source === 'group'
        ? { kind: 'group', memberships: [{ accountId: row.id, effective: isEffectiveTeamGroupMembership({ ...lifetime,
            groupArchivedAt: row.groupArchivedAt === null ? null : new Date(Number(row.groupArchivedAt)) }) }] }
        : { kind: 'account', accountId: row.id, active: true };
    return !iterateResourceGrantPrincipalAccountIdsFromFacts(principal).next().done;
}

/** Notification/liveness reads need membership only, never content or wrapping material. */
export async function readMachineAudienceAccountIdsInTx(tx: Tx, machineId: string, custodianAccountId?: string): Promise<string[]> {
    return (await readMachineAudiencesInTx(tx, [machineId], custodianAccountId)).get(machineId) ?? [];
}

export async function readMachineAudienceAccountIdsForMachinesInTx(tx: Tx, machineIds: readonly string[]): Promise<ReadonlyMap<string, string[]>> {
    const result = new Map<string, string[]>();
    for (const ids of portableQueryChunks({ values: [...new Set(machineIds)], bindingsPerValue: 1 })) {
        for (const [id, audience] of await readMachineAudiencesInTx(tx, ids)) result.set(id, audience);
    }
    return result;
}

async function readMachineAudiencesInTx(tx: Tx, machineIds: readonly string[], custodianAccountId?: string): Promise<Map<string, string[]>> {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    // Presence renewal can supply the root custodian; controller ancestry and
    // current grant/membership recipients still come from the stored graph.
    const { sql: membership } = machineAudienceQuery(machineIds, provider, custodianAccountId);
    const sql = `${membership} SELECT s."id" AS "machineId", s."accountId" AS "custodianAccountId",
        r."source", r."teamId", r."membershipStatus", r."membershipRole", r."teamArchivedAt", r."groupArchivedAt", r."inherited", r."accessLevel", a."id", a."status"
        FROM selected s LEFT JOIN audience r ON r."machineId" = s."id"
        LEFT JOIN "Account" a ON a."id" = r."accountId"`;
    const rows = await tx.$queryRawUnsafe<AudienceRow[]>(provider === 'mysql' ? sql.replaceAll('"', '`') : sql,
        ...(custodianAccountId === undefined ? machineIds : [machineIds[0], custodianAccountId]));
    const audiences = new Map<string, Set<string>>();
    for (const row of rows) {
        const accountIds = audiences.get(row.machineId) ?? new Set<string>();
        // Custody is structural even while its Account cannot execute work.
        accountIds.add(row.custodianAccountId);
        if (isEffectiveAudienceRecipient(row)) accountIds.add(row.id);
        audiences.set(row.machineId, accountIds);
    }
    return new Map([...audiences].map(([id, audience]) => [id, [...audience].sort()]));
}

/** Whether an exact recipient projection still requires wrapping. */
export function isMachineRecipientWorkPending(recipient: Recipient): boolean {
    return !recipient.current;
}

type RecipientEnvelope = Readonly<{
    encryptedDataKey: Uint8Array | null;
    machineOwnerEnvelopeFingerprint: string | null;
    recipientContentPublicKeyFingerprint: string | null;
}>;

/** Machine copies belong to the current owner envelope. */
function selectBoundMachineRecipientEnvelope(envelope: RecipientEnvelope | null, ownerFingerprint: string | null) {
    if (!envelope?.encryptedDataKey || !envelope.recipientContentPublicKeyFingerprint
        || envelope.machineOwnerEnvelopeFingerprint !== ownerFingerprint) return null;
    return { encryptedDataKey: envelope.encryptedDataKey,
        recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint };
}

export function readMachineRecipientEnvelope(account: RecipientReadinessRow, envelope: RecipientEnvelope | null,
    ownerFingerprint: string | null, readiness: AccountRecipientEnvelopeReadiness | undefined,
    currentRecipient: CurrentAccountResourceRecipient | undefined): Uint8Array<ArrayBuffer> | null {
    const bound = selectBoundMachineRecipientEnvelope(envelope, ownerFingerprint);
    return bound ? projectResourceRecipientEnvelope(account, bound, readiness, currentRecipient) : null;
}

function readCurrentMachineRecipientEnvelope(account: RecipientReadinessRow, envelope: RecipientEnvelope | null,
    ownerFingerprint: string | null, currentRecipient: CurrentAccountResourceRecipient | undefined): Uint8Array<ArrayBuffer> | null {
    const bound = selectBoundMachineRecipientEnvelope(envelope, ownerFingerprint);
    return bound ? projectCurrentResourceRecipientEnvelope(account, bound, undefined, currentRecipient) : null;
}

/** One binding/envelope predicate for summary and paged recipient projections. */
function projectMachineRecipientWork(account: RecipientReadinessRow, envelope: RecipientEnvelope | null,
    ownerFingerprint: string | null, readiness: AccountRecipientEnvelopeReadiness,
    currentRecipient: CurrentAccountResourceRecipient | undefined): Recipient {
    const publicFingerprint = readiness.status === 'available' ? readiness.binding.contentPublicKeyFingerprint : null;
    const currentKey = readCurrentMachineRecipientEnvelope(account, envelope, ownerFingerprint, currentRecipient);
    const current = currentKey !== null;
    return { recipientAccountId: account.id, contentKey: projectRecipientContentKey(account, readiness),
        contentPublicKeyFingerprint: publicFingerprint, current,
        encryptedDataKey: currentKey ? encodeBase64(currentKey) : null,
        recipientContentPublicKeyFingerprint: current ? envelope?.recipientContentPublicKeyFingerprint ?? null : null };
}

type RecipientWorkInput = Readonly<{
    actorAccountId: string;
    ownerFingerprints: ReadonlyMap<string, string | null>;
}>;

function isEffectiveKeyAudienceRecipient(row: RecipientRow): row is RecipientRow & { id: string; status: 'active' } {
    return !row.inherited && isEffectiveAudienceRecipient(row);
}

async function readStoredOtherRecipientsInTx(tx: Tx, rows: readonly RecipientRow[]) {
    return readCurrentAccountResourceRecipientsInTx(tx, rows.flatMap(row =>
        row.encryptedDataKey && readEncryptedDataKeyEnvelopeV1Tag(row.encryptedDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG
            && isEffectiveKeyAudienceRecipient(row) ? [row.id] : []));
}

/** Read the audience and current envelope material once per portable bind chunk. */
async function* readMachineRecipientRowsInTx(tx: Tx, input: RecipientWorkInput) {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    // One binding per selected ID, plus Account and change-kind equalities.
    for (const ids of portableQueryChunks({ values: [...input.ownerFingerprints.keys()], bindingsPerValue: 1, fixedBindings: 2 })) {
        const { sql: membership, bind } = machineAudienceQuery(ids, provider);
        const sql = `${membership} SELECT s."id" AS "machineId", s."accountId" AS "custodianAccountId", c."cursor",
            r."source", r."teamId", r."membershipStatus", r."membershipRole", r."teamArchivedAt", r."groupArchivedAt", r."inherited", r."accessLevel",
            a."id", a."status", a."publicKey", a."encryptionMode", a."contentPublicKey", a."contentPublicKeySig",
            e."encryptedDataKey", e."machineOwnerEnvelopeFingerprint", e."recipientContentPublicKeyFingerprint"
        FROM selected s LEFT JOIN audience r ON r."machineId" = s."id"
        LEFT JOIN "Account" a ON a."id" = r."accountId"
        LEFT JOIN "MachineKeyEnvelope" e ON e."machineId" = s."id" AND e."recipientAccountId" = a."id"
        LEFT JOIN "AccountChange" c ON c."entityId" = s."id" AND c."accountId" = ${bind(ids.length + 1)} AND c."kind" = ${bind(ids.length + 2)}`;
        yield await tx.$queryRawUnsafe<RecipientRow[]>(provider === 'mysql' ? sql.replaceAll('"', '`') : sql,
            ...ids, input.actorAccountId, MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1);
    }
}

/** The access owner supplies only admitted Manage targets. One pending recipient answers the summary. */
export async function readMachineRecipientWorkSummariesInTx(tx: Tx, input: RecipientWorkInput) {
    const result = new Map<string, { cursor: number; pending: boolean }>();
    for await (const rows of readMachineRecipientRowsInTx(tx, input)) {
        const otherRecipients = await readStoredOtherRecipientsInTx(tx, rows);
        const currentByMachine = new Map<string, Set<string>>();
        for (const row of rows) {
            let summary = result.get(row.machineId);
            if (!summary) {
                summary = { cursor: Number(row.cursor ?? 0), pending: false };
                result.set(row.machineId, summary);
            }
            if (summary.pending || !isEffectiveKeyAudienceRecipient(row)) continue;
            const current = currentByMachine.get(row.machineId) ?? new Set<string>();
            if (current.has(row.id)) continue;
            summary.pending = readCurrentMachineRecipientEnvelope(row, row, input.ownerFingerprints.get(row.machineId) ?? null,
                otherRecipients.get(row.id)) === null;
            if (!summary.pending) {
                current.add(row.id);
                currentByMachine.set(row.machineId, current);
            }
        }
    }
    return result;
}

export async function readMachineRecipientWorkInTx(tx: Tx, input: RecipientWorkInput): Promise<ReadonlyMap<string, RecipientWork>> {
    const result = new Map<string, RecipientWork>();
    const readinessFor = createAccountRecipientEnvelopeReadinessReadScope();
    for await (const rows of readMachineRecipientRowsInTx(tx, input)) {
        const otherRecipients = await readStoredOtherRecipientsInTx(tx, rows);
        const seen = new Map<string, Map<string, Recipient>>();
        for (const row of rows) {
            let work = result.get(row.machineId);
            if (!work) {
                work = { cursor: row.cursor === null ? 0 : Number(row.cursor), recipients: [] };
                result.set(row.machineId, work);
            }
            if (!isEffectiveKeyAudienceRecipient(row)) continue;
            const recipients = seen.get(row.machineId) ?? new Map<string, Recipient>();
            const existing = recipients.get(row.id);
            const teamId = !row.inherited ? row.teamId : null;
            if (existing) {
                if (teamId) {
                    const teams = existing.teamIds ??= [];
                    if (!teams.includes(teamId)) teams.push(teamId);
                }
                continue;
            }
            const account = { ...row, id: row.id };
            const recipient = { ...projectMachineRecipientWork(account, row,
                input.ownerFingerprints.get(row.machineId) ?? null, readinessFor(account), otherRecipients.get(row.id)),
                ...(teamId ? { teamIds: [teamId] } : {}) };
            recipients.set(row.id, recipient);
            seen.set(row.machineId, recipients);
            work.recipients.push(recipient);
        }
    }
    for (const work of result.values()) work.recipients.sort((a, b) => a.recipientAccountId < b.recipientAccountId ? -1 : a.recipientAccountId > b.recipientAccountId ? 1 : 0);
    return result;
}
