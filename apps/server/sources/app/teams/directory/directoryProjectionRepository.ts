import { acquireTeamMutationAccountAdmissionInTx, withTeamSessionAccessEffectsInTx, type TeamMutationAdmissionScope } from "../memberships/sessionAccessEffects";
import { publishTeamChangedInTx } from "../teamChanges";
import { acquireTeamMutationLockInTx } from "../actorContext";
import { inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import {
    acquireExternalSourceAccountAdmissionInTx,
    applyExternalGroupContributionInTx,
    applyExternalGroupContributionsBatchInTx,
    applyExternalManagedGroupInTx,
    applyExternalTeamMembershipInTx,
    directoryGroupContributorIdentityWhere,
    removeExternalGroupBindingInTx,
} from "../memberships/externalFacts";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { projectDirectorySyncFreshness } from "./directorySourceProjection";
import type { DirectoryGroup, DirectoryGroupMember, DirectoryPerson } from "./directorySourceEvidence";
import {
    isDirectorySourceAllowedInTx,
    isDirectorySourceCompletedEvidenceAllowedInTx,
    isDirectorySourceKindAllowedInTx,
} from "./directorySourcePolicy";
import type { ExpectedDirectorySourceCurrentness } from "./directorySourcePolicy";
import { publishDirectorySourceStatusTransitionInTx } from "./directorySourceService";

export type DirectoryProjectionWriteResult =
    | Readonly<{ applied: true }>
    | Readonly<{ applied: false; reason: "stale_run" }>;

type DirectoryProjectionPage = Readonly<{
    sourceId: string;
    reconcileRunId: string;
    people?: readonly DirectoryPerson[];
    groups?: readonly DirectoryGroup[];
    groupMembers?: readonly DirectoryGroupMember[];
}>;

export type InitializingWorkosProjectionEvent = DirectoryProjectionPage & Readonly<{
    expectedPosition:
        | Readonly<{ eventCursor: string }>
        | Readonly<{ eventCursor: null; eventRangeStart: Date }>;
    eventId: string;
    attemptId?: string;
    deletedPeople?: readonly DirectoryPerson[];
    deletedGroups?: readonly DirectoryGroup[];
    replaceGroupMembers?: readonly Readonly<{
        externalGroupId: string;
    }>[];
}>;

export type InitializingWorkosGroupMemberEventPage = Readonly<{
    sourceId: string;
    reconcileRunId: string;
    expectedPosition: InitializingWorkosProjectionEvent["expectedPosition"];
    eventId: string;
    attemptId: string;
    externalGroupId: string;
    people: readonly DirectoryPerson[];
}>;

function normalizeOptionalText(value: string | undefined): string | null {
    if (value === undefined) return null;
    const normalized = value.trim();
    return normalized.length > 0 ? normalized : null;
}

function normalizeOptionalEmail(value: string | undefined): string | null {
    return normalizeOptionalText(value)?.toLowerCase() ?? null;
}

function preserveOptionalOpaqueId(value: string | undefined): string | null {
    return value === undefined || value.length === 0 ? null : value;
}

async function applyPerson(
    tx: Tx,
    params: DirectoryProjectionPage,
    person: DirectoryPerson,
    activeStage?: Readonly<{ stateChanged: boolean }>,
): Promise<void> {
    const externalUpdatedAt = person.externalUpdatedAt ?? null;
    const observation = {
        externalSubjectId: preserveOptionalOpaqueId(person.externalSubjectId),
        normalizedEmail: normalizeOptionalEmail(person.email),
        displayName: normalizeOptionalText(person.displayName),
        externalLogin: normalizeOptionalText(person.login),
        state: person.active ? "active" as const : "suspended" as const,
        externalUpdatedAt,
    };
    await tx.teamProvisionedIdentity.upsert({
        where: {
            directorySourceId_externalUserId: {
                directorySourceId: params.sourceId,
                externalUserId: person.externalUserId,
            },
        },
        create: {
            // The source relation materializes both directorySourceId and its
            // Team discriminator, which keeps any later membership binding on
            // the same Team at the database boundary.
            source: { connect: { id: params.sourceId } },
            externalUserId: person.externalUserId,
            ...observation,
            lastSeenReconcileRunId: params.reconcileRunId,
        },
        update: activeStage ? {} : { lastSeenReconcileRunId: params.reconcileRunId },
    });
    await tx.teamProvisionedIdentity.updateMany({
        where: {
            directorySourceId: params.sourceId,
            externalUserId: person.externalUserId,
            ...(externalUpdatedAt === null
                ? { externalUpdatedAt: null }
                : { OR: [{ externalUpdatedAt: null }, { externalUpdatedAt: { lt: externalUpdatedAt } }] }),
        },
        data: {
            ...observation,
            ...(activeStage?.stateChanged ? { lastSeenReconcileRunId: params.reconcileRunId } : {}),
        },
    });
}

async function applyGroup(tx: Tx, params: DirectoryProjectionPage, group: DirectoryGroup): Promise<void> {
    const externalUpdatedAt = group.externalUpdatedAt ?? null;
    const observation = {
        externalDisplayName: group.displayName,
        state: "active" as const,
        externalUpdatedAt,
    };
    await tx.teamDirectoryGroup.upsert({
        where: {
            directorySourceId_externalGroupId: {
                directorySourceId: params.sourceId,
                externalGroupId: group.externalGroupId,
            },
        },
        create: {
            directorySourceId: params.sourceId,
            externalGroupId: group.externalGroupId,
            ...observation,
            lastSeenReconcileRunId: params.reconcileRunId,
        },
        update: { lastSeenReconcileRunId: params.reconcileRunId },
    });
    await tx.teamDirectoryGroup.updateMany({
        where: {
            directorySourceId: params.sourceId,
            externalGroupId: group.externalGroupId,
            ...(externalUpdatedAt === null
                ? { externalUpdatedAt: null }
                : { OR: [{ externalUpdatedAt: null }, { externalUpdatedAt: { lt: externalUpdatedAt } }] }),
        },
        data: observation,
    });
}

async function applyDeletedPerson(
    tx: Tx,
    params: DirectoryProjectionPage,
    person: DirectoryPerson,
): Promise<void> {
    await applyPerson(tx, params, person);
    const externalUpdatedAt = person.externalUpdatedAt ?? null;
    const deleted = await tx.teamProvisionedIdentity.updateMany({
        where: {
            directorySourceId: params.sourceId,
            externalUserId: person.externalUserId,
            ...(externalUpdatedAt === null
                ? {}
                : { OR: [{ externalUpdatedAt: null }, { externalUpdatedAt: { lte: externalUpdatedAt } }] }),
        },
        data: { state: "deleted", lastSeenReconcileRunId: params.reconcileRunId },
    });
    if (deleted.count === 1) {
        await tx.teamDirectoryGroupMember.deleteMany({
            where: {
                directorySourceId: params.sourceId,
                externalUserId: person.externalUserId,
            },
        });
    }
}

async function applyDeletedGroup(
    tx: Tx,
    params: DirectoryProjectionPage,
    group: DirectoryGroup,
): Promise<void> {
    await applyGroup(tx, params, group);
    const externalUpdatedAt = group.externalUpdatedAt ?? null;
    const deleted = await tx.teamDirectoryGroup.updateMany({
        where: {
            directorySourceId: params.sourceId,
            externalGroupId: group.externalGroupId,
            ...(externalUpdatedAt === null
                ? {}
                : { OR: [{ externalUpdatedAt: null }, { externalUpdatedAt: { lte: externalUpdatedAt } }] }),
        },
        data: { state: "deleted", lastSeenReconcileRunId: params.reconcileRunId },
    });
    if (deleted.count === 1) {
        await tx.teamDirectoryGroupMember.deleteMany({
            where: {
                directorySourceId: params.sourceId,
                externalGroupId: group.externalGroupId,
            },
        });
    }
}

function workosEventStageMarker(eventId: string, attemptId?: string): string {
    return `workos-event:${eventId}:${attemptId ?? "self-contained"}`;
}

function shouldUpdateExternalObservation(
    existingUpdatedAt: Date | null,
    incomingUpdatedAt: Date | null,
): boolean {
    if (incomingUpdatedAt === null) return existingUpdatedAt === null;
    return existingUpdatedAt === null || existingUpdatedAt.getTime() < incomingUpdatedAt.getTime();
}

async function resolveDirectorySourceTeamIdInTx(tx: Tx, sourceId: string): Promise<string> {
    const source = await tx.teamDirectorySource.findUnique({
        where: { id: sourceId },
        select: { teamId: true },
    });
    if (!source) throw new Error(`Directory source ${sourceId} not found`);
    return source.teamId;
}

async function applyPeopleBatchInTx(
    tx: Tx,
    params: Readonly<{
        sourceId: string;
        reconcileRunId: string;
        people: readonly DirectoryPerson[];
        teamId?: string;
        activeStage?: boolean;
    }>,
): Promise<void> {
    if (params.people.length === 0) return;
    const uniqueIds = [...new Set(params.people.map((person) => person.externalUserId))];
    const existingById = new Map<string, {
        externalSubjectId: string | null;
        normalizedEmail: string | null;
        displayName: string | null;
        externalLogin: string | null;
        externalUpdatedAt: Date | null;
        state: string;
        boundAccountId: string | null;
        lastSeenReconcileRunId: string | null;
    }>();
    for (const ids of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.teamProvisionedIdentity.findMany({
            where: { directorySourceId: params.sourceId, externalUserId: { in: [...ids] } },
            select: {
                externalUserId: true,
                externalSubjectId: true,
                normalizedEmail: true,
                displayName: true,
                externalLogin: true,
                externalUpdatedAt: true,
                state: true,
                boundAccountId: true,
                lastSeenReconcileRunId: true,
            },
        });
        for (const row of rows) {
            existingById.set(row.externalUserId, {
                externalSubjectId: row.externalSubjectId,
                normalizedEmail: row.normalizedEmail,
                displayName: row.displayName,
                externalLogin: row.externalLogin,
                externalUpdatedAt: row.externalUpdatedAt,
                state: row.state,
                boundAccountId: row.boundAccountId,
                lastSeenReconcileRunId: row.lastSeenReconcileRunId,
            });
        }
    }

    type PersonObservation = {
        externalSubjectId: string | null;
        normalizedEmail: string | null;
        displayName: string | null;
        externalLogin: string | null;
        state: "active" | "suspended";
        externalUpdatedAt: Date | null;
    };
    const toCreate = new Map<string, PersonObservation & { lastSeenReconcileRunId: string }>();
    const toUpdate = new Map<string, Partial<PersonObservation> & { lastSeenReconcileRunId?: string }>();
    const identityInitialEnumOrDate = new Map<string, Readonly<{ state: string; externalUpdatedAtMs: number | null }>>();
    for (const [externalUserId, row] of existingById) {
        identityInitialEnumOrDate.set(externalUserId, {
            state: row.state,
            externalUpdatedAtMs: row.externalUpdatedAt?.getTime() ?? null,
        });
    }
    const markerOnlyIds = new Set<string>();

    for (const person of params.people) {
        const externalUpdatedAt = person.externalUpdatedAt ?? null;
        const observation: PersonObservation = {
            externalSubjectId: preserveOptionalOpaqueId(person.externalSubjectId),
            normalizedEmail: normalizeOptionalEmail(person.email),
            displayName: normalizeOptionalText(person.displayName),
            externalLogin: normalizeOptionalText(person.login),
            state: person.active ? "active" : "suspended",
            externalUpdatedAt,
        };
        const existing = existingById.get(person.externalUserId);
        if (!existing) {
            const pendingCreate = toCreate.get(person.externalUserId);
            if (!pendingCreate) {
                toCreate.set(person.externalUserId, { ...observation, lastSeenReconcileRunId: params.reconcileRunId });
            } else {
                pendingCreate.lastSeenReconcileRunId = params.reconcileRunId;
                if (shouldUpdateExternalObservation(pendingCreate.externalUpdatedAt, externalUpdatedAt)) {
                    Object.assign(pendingCreate, observation);
                }
            }
            continue;
        }
        const boundState = params.activeStage && existing.boundAccountId !== null ? existing.state : undefined;
        const activeStageMeta = boundState === undefined ? undefined : { stateChanged: boundState !== observation.state };
        const advancesObservation = shouldUpdateExternalObservation(existing.externalUpdatedAt, externalUpdatedAt);
        const sameObservation = existing.externalSubjectId === observation.externalSubjectId
            && existing.normalizedEmail === observation.normalizedEmail
            && existing.displayName === observation.displayName
            && existing.externalLogin === observation.externalLogin
            && existing.state === observation.state
            && (existing.externalUpdatedAt?.getTime() ?? null) === (observation.externalUpdatedAt?.getTime() ?? null);
        if (advancesObservation && !sameObservation) {
            const prevUpdate = toUpdate.get(person.externalUserId) ?? {};
            const nextUpdate: Partial<PersonObservation> & { lastSeenReconcileRunId?: string } = {
                ...prevUpdate,
                ...observation,
                ...(!activeStageMeta || activeStageMeta.stateChanged
                    ? { lastSeenReconcileRunId: params.reconcileRunId }
                    : {}),
            };
            toUpdate.set(person.externalUserId, nextUpdate);
            markerOnlyIds.delete(person.externalUserId);
            existing.externalSubjectId = observation.externalSubjectId;
            existing.normalizedEmail = observation.normalizedEmail;
            existing.displayName = observation.displayName;
            existing.externalLogin = observation.externalLogin;
            existing.externalUpdatedAt = externalUpdatedAt;
            existing.state = observation.state;
            if (!activeStageMeta || activeStageMeta.stateChanged) {
                existing.lastSeenReconcileRunId = params.reconcileRunId;
            }
        } else if (!activeStageMeta) {
            const prevUpdate = toUpdate.get(person.externalUserId);
            if (prevUpdate) {
                prevUpdate.lastSeenReconcileRunId = params.reconcileRunId;
                existing.lastSeenReconcileRunId = params.reconcileRunId;
            } else if (existing.lastSeenReconcileRunId !== params.reconcileRunId) {
                markerOnlyIds.add(person.externalUserId);
                existing.lastSeenReconcileRunId = params.reconcileRunId;
            }
        }
    }

    if (toCreate.size > 0) {
        const teamId = params.teamId ?? await resolveDirectorySourceTeamIdInTx(tx, params.sourceId);
        const createRows = [...toCreate.entries()].map(([externalUserId, data]) => ({
            directorySourceId: params.sourceId,
            teamId,
            externalUserId,
            ...data,
        }));
        for (const chunk of portableQueryChunks({ values: createRows, bindingsPerValue: 10 })) {
            await tx.teamProvisionedIdentity.createMany({ data: [...chunk] });
        }
    }
    if (markerOnlyIds.size > 0) {
        for (const ids of portableQueryChunks({ values: [...markerOnlyIds], bindingsPerValue: 1, fixedBindings: 2 })) {
            await tx.teamProvisionedIdentity.updateMany({
                where: { directorySourceId: params.sourceId, externalUserId: { in: [...ids] } },
                data: { lastSeenReconcileRunId: params.reconcileRunId },
            });
        }
    }
    const scalarIdentityUpdates: Array<Readonly<{
        externalUserId: string;
        data: Partial<PersonObservation> & { lastSeenReconcileRunId?: string };
    }>> = [];
    const prismaIdentityUpdates: Array<Readonly<{
        externalUserId: string;
        data: Partial<PersonObservation> & { lastSeenReconcileRunId?: string };
    }>> = [];
    for (const [externalUserId, data] of toUpdate) {
        const initial = identityInitialEnumOrDate.get(externalUserId);
        const stateUnchanged = initial !== undefined && (data.state === undefined || data.state === initial.state);
        const dateUnchanged = initial !== undefined
            && (data.externalUpdatedAt === undefined || (data.externalUpdatedAt?.getTime() ?? null) === initial.externalUpdatedAtMs);
        if (stateUnchanged && dateUnchanged) {
            scalarIdentityUpdates.push({ externalUserId, data });
        } else {
            prismaIdentityUpdates.push({ externalUserId, data });
        }
    }
    if (scalarIdentityUpdates.length > 1 && typeof (tx as Partial<Pick<Tx, "$executeRaw">>).$executeRaw === "function") {
        const { sql, identifier } = storageSql();
        const table = identifier("TeamProvisionedIdentity");
        const sourceIdCol = identifier("directorySourceId");
        const externalUserIdCol = identifier("externalUserId");
        const updatedAtCol = identifier("updatedAt");
        const now = new Date();
        // Up to 5 string columns (2 binds/row each) + 1 IN bind/row = 11 binds/row.
        for (const chunk of portableQueryChunks({ values: scalarIdentityUpdates, bindingsPerValue: 11, fixedBindings: 3 })) {
            const setClauses = [sql.sql`${updatedAtCol} = ${now}`];
            const appendStringCol = (
                colName: string,
                pick: (d: Partial<PersonObservation> & { lastSeenReconcileRunId?: string }) => string | null | undefined,
            ) => {
                const present = chunk.filter((item) => pick(item.data) !== undefined);
                if (present.length === 0) return;
                const col = identifier(colName);
                const hasNonNull = present.some((item) => pick(item.data) !== null);
                if (!hasNonNull && present.length === chunk.length) {
                    setClauses.push(sql.sql`${col} = NULL`);
                    return;
                }
                const cases = sql.join(
                    present.map((item) => {
                        const value = pick(item.data)!;
                        return value === null
                            ? sql.sql`WHEN ${item.externalUserId} THEN NULL`
                            : sql.sql`WHEN ${item.externalUserId} THEN ${value}`;
                    }),
                    " ",
                );
                setClauses.push(sql.sql`${col} = CASE ${externalUserIdCol} ${cases} ELSE ${col} END`);
            };
            appendStringCol("externalSubjectId", (d) => d.externalSubjectId);
            appendStringCol("normalizedEmail", (d) => d.normalizedEmail);
            appendStringCol("displayName", (d) => d.displayName);
            appendStringCol("externalLogin", (d) => d.externalLogin);
            appendStringCol("lastSeenReconcileRunId", (d) => d.lastSeenReconcileRunId);
            const idList = sql.join(chunk.map((item) => sql.sql`${item.externalUserId}`));
            await tx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${sql.join(setClauses, ", ")}
                WHERE ${sourceIdCol} = ${params.sourceId}
                    AND ${externalUserIdCol} IN (${idList})
            `);
        }
    } else {
        prismaIdentityUpdates.push(...scalarIdentityUpdates);
    }
    for (const { externalUserId, data } of prismaIdentityUpdates) {
        await tx.teamProvisionedIdentity.update({
            where: {
                directorySourceId_externalUserId: {
                    directorySourceId: params.sourceId,
                    externalUserId,
                },
            },
            data,
            select: { id: true },
        });
    }
}

async function applyGroupsBatchInTx(
    tx: Tx,
    params: Readonly<{
        sourceId: string;
        reconcileRunId: string;
        groups: readonly DirectoryGroup[];
    }>,
): Promise<void> {
    if (params.groups.length === 0) return;
    const uniqueIds = [...new Set(params.groups.map((group) => group.externalGroupId))];
    const existingById = new Map<string, {
        externalDisplayName: string;
        state: string;
        externalUpdatedAt: Date | null;
        lastSeenReconcileRunId: string | null;
    }>();
    for (const ids of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.teamDirectoryGroup.findMany({
            where: { directorySourceId: params.sourceId, externalGroupId: { in: [...ids] } },
            select: {
                externalGroupId: true,
                externalDisplayName: true,
                state: true,
                externalUpdatedAt: true,
                lastSeenReconcileRunId: true,
            },
        });
        for (const row of rows) {
            existingById.set(row.externalGroupId, {
                externalDisplayName: row.externalDisplayName,
                state: row.state,
                externalUpdatedAt: row.externalUpdatedAt,
                lastSeenReconcileRunId: row.lastSeenReconcileRunId,
            });
        }
    }

    type GroupObservation = {
        externalDisplayName: string;
        state: "active";
        externalUpdatedAt: Date | null;
    };
    const toCreate = new Map<string, GroupObservation & { lastSeenReconcileRunId: string }>();
    const toUpdate = new Map<string, GroupObservation & { lastSeenReconcileRunId: string }>();
    const groupInitialEnumOrDate = new Map<string, Readonly<{ state: string; externalUpdatedAtMs: number | null }>>();
    for (const [externalGroupId, row] of existingById) {
        groupInitialEnumOrDate.set(externalGroupId, {
            state: row.state,
            externalUpdatedAtMs: row.externalUpdatedAt?.getTime() ?? null,
        });
    }
    const markerOnlyIds = new Set<string>();

    for (const group of params.groups) {
        const externalUpdatedAt = group.externalUpdatedAt ?? null;
        const observation: GroupObservation = {
            externalDisplayName: group.displayName,
            state: "active",
            externalUpdatedAt,
        };
        const existing = existingById.get(group.externalGroupId);
        if (!existing) {
            const pendingCreate = toCreate.get(group.externalGroupId);
            if (!pendingCreate) {
                toCreate.set(group.externalGroupId, { ...observation, lastSeenReconcileRunId: params.reconcileRunId });
            } else {
                pendingCreate.lastSeenReconcileRunId = params.reconcileRunId;
                if (shouldUpdateExternalObservation(pendingCreate.externalUpdatedAt, externalUpdatedAt)) {
                    Object.assign(pendingCreate, observation);
                }
            }
            continue;
        }
        const sameObservation = existing.externalDisplayName === observation.externalDisplayName
            && existing.state === observation.state
            && (existing.externalUpdatedAt?.getTime() ?? null) === (observation.externalUpdatedAt?.getTime() ?? null);
        if (shouldUpdateExternalObservation(existing.externalUpdatedAt, externalUpdatedAt) && !sameObservation) {
            toUpdate.set(group.externalGroupId, { ...observation, lastSeenReconcileRunId: params.reconcileRunId });
            markerOnlyIds.delete(group.externalGroupId);
            existing.externalDisplayName = observation.externalDisplayName;
            existing.state = observation.state;
            existing.externalUpdatedAt = externalUpdatedAt;
            existing.lastSeenReconcileRunId = params.reconcileRunId;
        } else if (!toUpdate.has(group.externalGroupId) && existing.lastSeenReconcileRunId !== params.reconcileRunId) {
            markerOnlyIds.add(group.externalGroupId);
            existing.lastSeenReconcileRunId = params.reconcileRunId;
        }
    }

    if (toCreate.size > 0) {
        const createRows = [...toCreate.entries()].map(([externalGroupId, data]) => ({
            directorySourceId: params.sourceId,
            externalGroupId,
            ...data,
        }));
        for (const chunk of portableQueryChunks({ values: createRows, bindingsPerValue: 6 })) {
            await tx.teamDirectoryGroup.createMany({ data: [...chunk] });
        }
    }
    if (markerOnlyIds.size > 0) {
        for (const ids of portableQueryChunks({ values: [...markerOnlyIds], bindingsPerValue: 1, fixedBindings: 2 })) {
            await tx.teamDirectoryGroup.updateMany({
                where: { directorySourceId: params.sourceId, externalGroupId: { in: [...ids] } },
                data: { lastSeenReconcileRunId: params.reconcileRunId },
            });
        }
    }
    const scalarGroupUpdates: Array<Readonly<{
        externalGroupId: string;
        data: GroupObservation & { lastSeenReconcileRunId: string };
    }>> = [];
    const prismaGroupUpdates: Array<Readonly<{
        externalGroupId: string;
        data: GroupObservation & { lastSeenReconcileRunId: string };
    }>> = [];
    for (const [externalGroupId, data] of toUpdate) {
        const initial = groupInitialEnumOrDate.get(externalGroupId);
        if (
            initial !== undefined
            && initial.state === data.state
            && initial.externalUpdatedAtMs === (data.externalUpdatedAt?.getTime() ?? null)
        ) {
            scalarGroupUpdates.push({ externalGroupId, data });
        } else {
            prismaGroupUpdates.push({ externalGroupId, data });
        }
    }
    if (scalarGroupUpdates.length > 1 && typeof (tx as Partial<Pick<Tx, "$executeRaw">>).$executeRaw === "function") {
        const { sql, identifier } = storageSql();
        const table = identifier("TeamDirectoryGroup");
        const sourceIdCol = identifier("directorySourceId");
        const externalGroupIdCol = identifier("externalGroupId");
        const externalDisplayNameCol = identifier("externalDisplayName");
        const lastSeenReconcileRunIdCol = identifier("lastSeenReconcileRunId");
        const updatedAtCol = identifier("updatedAt");
        const now = new Date();
        // 2 CASE string cols (2 binds/row each) + 1 IN bind/row = 5 binds/row.
        for (const chunk of portableQueryChunks({ values: scalarGroupUpdates, bindingsPerValue: 5, fixedBindings: 3 })) {
            const nameCases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.externalGroupId} THEN ${item.data.externalDisplayName}`),
                " ",
            );
            const runCases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.externalGroupId} THEN ${item.data.lastSeenReconcileRunId}`),
                " ",
            );
            const idList = sql.join(chunk.map((item) => sql.sql`${item.externalGroupId}`));
            await tx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${externalDisplayNameCol} = CASE ${externalGroupIdCol} ${nameCases} ELSE ${externalDisplayNameCol} END,
                    ${lastSeenReconcileRunIdCol} = CASE ${externalGroupIdCol} ${runCases} ELSE ${lastSeenReconcileRunIdCol} END,
                    ${updatedAtCol} = ${now}
                WHERE ${sourceIdCol} = ${params.sourceId}
                    AND ${externalGroupIdCol} IN (${idList})
            `);
        }
    } else {
        prismaGroupUpdates.push(...scalarGroupUpdates);
    }
    for (const { externalGroupId, data } of prismaGroupUpdates) {
        await tx.teamDirectoryGroup.update({
            where: {
                directorySourceId_externalGroupId: {
                    directorySourceId: params.sourceId,
                    externalGroupId,
                },
            },
            data,
            select: { id: true },
        });
    }
}

async function upsertGroupMembersBatchInTx(
    tx: Tx,
    params: Readonly<{
        sourceId: string;
        members: readonly DirectoryGroupMember[];
        reconcileRunId: string;
    }>,
): Promise<void> {
    if (params.members.length === 0) return;
    const deduped = new Map<string, DirectoryGroupMember>();
    for (const member of params.members) {
        deduped.set(`${member.externalGroupId}\u0000${member.externalUserId}`, member);
    }
    const members = [...deduped.values()];
    const existingByKey = new Map<string, string | null>();
    const byGroup = new Map<string, string[]>();
    for (const member of members) {
        const users = byGroup.get(member.externalGroupId);
        if (users) users.push(member.externalUserId);
        else byGroup.set(member.externalGroupId, [member.externalUserId]);
    }
    if (byGroup.size === 1) {
        const [[externalGroupId, userIds]] = byGroup.entries();
        for (const ids of portableQueryChunks({ values: userIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            const rows = await tx.teamDirectoryGroupMember.findMany({
                where: { directorySourceId: params.sourceId, externalGroupId, externalUserId: { in: [...ids] } },
                select: { externalGroupId: true, externalUserId: true, lastSeenReconcileRunId: true },
            });
            for (const row of rows) {
                existingByKey.set(`${row.externalGroupId}\u0000${row.externalUserId}`, row.lastSeenReconcileRunId);
            }
        }
    } else {
        for (const chunk of portableQueryChunks({ values: members, bindingsPerValue: 2, fixedBindings: 1 })) {
            const rows = await tx.teamDirectoryGroupMember.findMany({
                where: {
                    directorySourceId: params.sourceId,
                    OR: chunk.map((member) => ({
                        externalGroupId: member.externalGroupId,
                        externalUserId: member.externalUserId,
                    })),
                },
                select: { externalGroupId: true, externalUserId: true, lastSeenReconcileRunId: true },
            });
            for (const row of rows) {
                existingByKey.set(`${row.externalGroupId}\u0000${row.externalUserId}`, row.lastSeenReconcileRunId);
            }
        }
    }

    const toCreate: Array<{
        directorySourceId: string;
        externalGroupId: string;
        externalUserId: string;
        lastSeenReconcileRunId: string;
    }> = [];
    const toUpdateByGroup = new Map<string, string[]>();
    for (const member of members) {
        const key = `${member.externalGroupId}\u0000${member.externalUserId}`;
        if (!existingByKey.has(key)) {
            toCreate.push({
                directorySourceId: params.sourceId,
                externalGroupId: member.externalGroupId,
                externalUserId: member.externalUserId,
                lastSeenReconcileRunId: params.reconcileRunId,
            });
        } else if (existingByKey.get(key) !== params.reconcileRunId) {
            const list = toUpdateByGroup.get(member.externalGroupId);
            if (list) list.push(member.externalUserId);
            else toUpdateByGroup.set(member.externalGroupId, [member.externalUserId]);
        }
    }

    if (toCreate.length > 0) {
        for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 4 })) {
            await tx.teamDirectoryGroupMember.createMany({ data: [...chunk] });
        }
    }
    if (toUpdateByGroup.size === 1) {
        const [[externalGroupId, userIds]] = toUpdateByGroup.entries();
        for (const ids of portableQueryChunks({ values: userIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            await tx.teamDirectoryGroupMember.updateMany({
                where: {
                    directorySourceId: params.sourceId,
                    externalGroupId,
                    externalUserId: { in: [...ids] },
                },
                data: { lastSeenReconcileRunId: params.reconcileRunId },
            });
        }
    } else if (toUpdateByGroup.size > 1) {
        const groupArms: Array<Readonly<{ externalGroupId: string; userIds: readonly string[] }>> = [];
        for (const [externalGroupId, userIds] of toUpdateByGroup) {
            for (const ids of portableQueryChunks({ values: userIds, bindingsPerValue: 1, fixedBindings: 6 })) {
                groupArms.push({ externalGroupId, userIds: ids });
            }
        }
        for (const chunk of portableQueryChunks({
            values: groupArms,
            bindingsPerValue: (arm) => 1 + arm.userIds.length,
            fixedBindings: 4,
        })) {
            await tx.teamDirectoryGroupMember.updateMany({
                where: {
                    directorySourceId: params.sourceId,
                    OR: chunk.map((arm) => ({
                        externalGroupId: arm.externalGroupId,
                        externalUserId: { in: [...arm.userIds] },
                    })),
                },
                data: { lastSeenReconcileRunId: params.reconcileRunId },
            });
        }
    }
}

async function stageKnownGroupMembers(
    tx: Tx,
    params: Readonly<{
        sourceId: string;
        externalGroupId: string;
        people: readonly DirectoryPerson[];
        marker: string;
        personReconcileRunId: string;
        activeStage?: boolean;
        teamId?: string;
    }>,
): Promise<void> {
    await applyPeopleBatchInTx(tx, {
        sourceId: params.sourceId,
        reconcileRunId: params.personReconcileRunId,
        people: params.people,
        teamId: params.teamId,
        activeStage: params.activeStage,
    });
    await upsertGroupMembersBatchInTx(tx, {
        sourceId: params.sourceId,
        members: params.people.map((person) => ({
            externalGroupId: params.externalGroupId,
            externalUserId: person.externalUserId,
        })),
        reconcileRunId: params.marker,
    });
}

async function replaceGroupMembers(
    tx: Tx,
    params: DirectoryProjectionPage & Readonly<{ attemptId?: string }>,
    replacement: Readonly<{ externalGroupId: string }>,
    eventId: string,
): Promise<void> {
    const marker = workosEventStageMarker(eventId, params.attemptId);
    await tx.teamDirectoryGroupMember.deleteMany({
        where: {
            directorySourceId: params.sourceId,
            externalGroupId: replacement.externalGroupId,
            OR: [{ lastSeenReconcileRunId: null }, { lastSeenReconcileRunId: { not: marker } }],
        },
    });
    await tx.teamDirectoryGroupMember.updateMany({
        where: {
            directorySourceId: params.sourceId,
            externalGroupId: replacement.externalGroupId,
            lastSeenReconcileRunId: marker,
        },
        data: { lastSeenReconcileRunId: params.reconcileRunId },
    });
}

async function applyProjectionPageInTx(tx: Tx, params: DirectoryProjectionPage, teamId?: string): Promise<void> {
    if (params.people?.length) {
        await applyPeopleBatchInTx(tx, {
            sourceId: params.sourceId,
            reconcileRunId: params.reconcileRunId,
            people: params.people,
            teamId,
        });
    }
    if (params.groups?.length) {
        await applyGroupsBatchInTx(tx, {
            sourceId: params.sourceId,
            reconcileRunId: params.reconcileRunId,
            groups: params.groups,
        });
    }
    if (params.groupMembers?.length) {
        await upsertGroupMembersBatchInTx(tx, {
            sourceId: params.sourceId,
            members: params.groupMembers,
            reconcileRunId: params.reconcileRunId,
        });
    }
}

async function applyWorkosProjectionEventInTx(
    tx: Tx,
    params: InitializingWorkosProjectionEvent,
    eventId: string,
): Promise<void> {
    await applyProjectionPageInTx(tx, params);
    for (const person of params.deletedPeople ?? []) await applyDeletedPerson(tx, params, person);
    for (const group of params.deletedGroups ?? []) await applyDeletedGroup(tx, params, group);
    for (const replacement of params.replaceGroupMembers ?? []) {
        await replaceGroupMembers(tx, params, replacement, eventId);
    }
}

export async function commitInitializingWorkosProjectionEvent(
    _params: InitializingWorkosProjectionEvent,
): Promise<DirectoryProjectionWriteResult> {
    const params = _params;
    const eventId = params.eventId.trim();
    if (eventId.length === 0) throw new TypeError("WorkOS event ID must be non-empty");
    return await inTx(async (tx): Promise<DirectoryProjectionWriteResult> => {
        if (!await isDirectorySourceKindAllowedInTx(tx, "workos_directory")) {
            return { applied: false, reason: "stale_run" };
        }
        const position = params.expectedPosition.eventCursor === null
            ? { eventCursor: null, eventRangeStart: params.expectedPosition.eventRangeStart }
            : { eventCursor: params.expectedPosition.eventCursor };
        const sourceWhere = {
            id: params.sourceId,
            kind: "workos_directory" as const,
            state: "initializing" as const,
            activeReconcileRunId: params.reconcileRunId,
            ...position,
        };
        const current = await tx.teamDirectorySource.findFirst({
            where: sourceWhere,
            select: { id: true },
        });
        if (!current) return { applied: false, reason: "stale_run" };

        await applyWorkosProjectionEventInTx(tx, params, eventId);
        const advanced = await tx.teamDirectorySource.updateMany({
            where: sourceWhere,
            data: { eventCursor: eventId, eventRangeStart: null },
        });
        if (advanced.count !== 1) {
            // A concurrent replacement must roll back the projection writes from
            // this event rather than committing them without its opaque cursor.
            throw new StaleProjectionRunError();
        }
        return { applied: true };
    }, { isolationLevel: "ReadCommitted" /* The final full source/run/position CAS rolls back every child write when stale. */ }).catch((error: unknown) => {
        if (error instanceof StaleProjectionRunError) return { applied: false, reason: "stale_run" };
        throw error;
    });
}

/**
 * Stage one bounded current-membership page without advancing the WorkOS
 * cursor. The final event transaction removes rows not stamped by this event,
 * restores the reconcile-run stamp, and advances the cursor atomically.
 */
export async function stageInitializingWorkosGroupMemberEventPage(
    params: InitializingWorkosGroupMemberEventPage,
): Promise<DirectoryProjectionWriteResult> {
    const eventId = params.eventId.trim();
    if (eventId.length === 0) throw new TypeError("WorkOS event ID must be non-empty");
    return await inTx(async (tx): Promise<DirectoryProjectionWriteResult> => {
        if (!await isDirectorySourceKindAllowedInTx(tx, "workos_directory")) {
            return { applied: false, reason: "stale_run" };
        }
        const position = params.expectedPosition.eventCursor === null
            ? { eventCursor: null, eventRangeStart: params.expectedPosition.eventRangeStart }
            : { eventCursor: params.expectedPosition.eventCursor };
        const current = await tx.teamDirectorySource.findFirst({
            where: {
                id: params.sourceId,
                kind: "workos_directory",
                state: "initializing",
                activeReconcileRunId: params.reconcileRunId,
                ...position,
            },
            select: { id: true },
        });
        if (!current) return { applied: false, reason: "stale_run" };

        await stageKnownGroupMembers(tx, {
            sourceId: params.sourceId,
            externalGroupId: params.externalGroupId,
            people: params.people,
            marker: workosEventStageMarker(eventId, params.attemptId),
            personReconcileRunId: params.reconcileRunId,
        });
        return { applied: true };
    }, { isolationLevel: "Serializable" /* A source/run read must remain current throughout staged child projection writes. */ });
}

export async function stageActiveWorkosGroupMemberEventPage(
    params: Omit<InitializingWorkosGroupMemberEventPage, "reconcileRunId">,
): Promise<DirectoryProjectionWriteResult> {
    const eventId = params.eventId.trim();
    if (eventId.length === 0) throw new TypeError("WorkOS event ID must be non-empty");
    return await inTx(async (tx): Promise<DirectoryProjectionWriteResult> => {
        if (!await isDirectorySourceKindAllowedInTx(tx, "workos_directory")) {
            return { applied: false, reason: "stale_run" };
        }
        const position = params.expectedPosition.eventCursor === null
            ? { eventCursor: null, eventRangeStart: params.expectedPosition.eventRangeStart }
            : { eventCursor: params.expectedPosition.eventCursor };
        await tx.teamDirectorySource.updateMany({
            where: {
                id: params.sourceId,
                kind: "workos_directory",
                state: "active",
                activeReconcileRunId: null,
                manualSyncRequestedAt: null,
                ...position,
            },
            data: {
                activeReconcileRunId: params.attemptId,
                activeReconcileStartedAt: new Date(),
            },
        });
        const current = await tx.teamDirectorySource.findFirst({
            where: {
                id: params.sourceId,
                kind: "workos_directory",
                state: "active",
                activeReconcileRunId: params.attemptId,
                manualSyncRequestedAt: null,
                ...position,
            },
            select: { id: true },
        });
        if (!current) return { applied: false, reason: "stale_run" };

        await stageKnownGroupMembers(tx, {
            sourceId: params.sourceId,
            externalGroupId: params.externalGroupId,
            people: params.people,
            marker: workosEventStageMarker(eventId, params.attemptId),
            personReconcileRunId: workosEventStageMarker(eventId, params.attemptId),
            activeStage: true,
        });
        return { applied: true };
    }, { isolationLevel: "Serializable" /* Later staged pages must remain in the same active source/run as their child writes. */ });
}

class StaleProjectionRunError extends Error {}
/**
 * A projection write found its own ownership model broken — a bound identity
 * that lost its source, a Group binding that disappeared mid-reconcile. Retrying
 * the same provider read cannot repair any of these, so the worker classifies it
 * as a non-retryable source refusal rather than an upstream outage.
 */
export class DirectoryProjectionInvariantError extends Error {}

async function readCurrentProjectionRunInTx(tx: Tx, params: Pick<DirectoryProjectionPage, "sourceId" | "reconcileRunId">) {
    const source = await tx.teamDirectorySource.findFirst({
        where: {
            id: params.sourceId,
            state: "initializing",
            activeReconcileRunId: params.reconcileRunId,
        },
        select: { kind: true, teamId: true },
    });
    if (source === null || !await isDirectorySourceKindAllowedInTx(tx, source.kind)) return null;
    return source;
}

async function hasCurrentProjectionRun(tx: Tx, params: Pick<DirectoryProjectionPage, "sourceId" | "reconcileRunId">) {
    return (await readCurrentProjectionRunInTx(tx, params)) !== null;
}

export async function commitDirectoryProjectionPage(params: DirectoryProjectionPage): Promise<DirectoryProjectionWriteResult> {
    return await inTx(async (tx): Promise<DirectoryProjectionWriteResult> => {
        const currentRun = await readCurrentProjectionRunInTx(tx, params);
        if (!currentRun) return { applied: false, reason: "stale_run" };
        await applyProjectionPageInTx(tx, params, currentRun.teamId);
        return { applied: true };
    }, { isolationLevel: "Serializable" /* A source/run read must remain current throughout child projection writes. */ });
}

export async function finalizeDirectoryProjection(params: Readonly<{
    sourceId: string;
    reconcileRunId: string;
}>): Promise<DirectoryProjectionWriteResult> {
    return await inTx(async (tx) => {
        if (!await hasCurrentProjectionRun(tx, params)) return { applied: false, reason: "stale_run" };
        await tx.teamDirectoryGroupMember.deleteMany({
            where: {
                directorySourceId: params.sourceId,
                OR: [
                    { lastSeenReconcileRunId: null },
                    { lastSeenReconcileRunId: { not: params.reconcileRunId } },
                ],
            },
        });
        await tx.teamProvisionedIdentity.updateMany({
            where: {
                directorySourceId: params.sourceId,
                OR: [
                    { lastSeenReconcileRunId: null },
                    { lastSeenReconcileRunId: { not: params.reconcileRunId } },
                ],
            },
            data: { state: "deleted" },
        });
        await tx.teamDirectoryGroup.updateMany({
            where: {
                directorySourceId: params.sourceId,
                OR: [
                    { lastSeenReconcileRunId: null },
                    { lastSeenReconcileRunId: { not: params.reconcileRunId } },
                ],
            },
            data: { state: "deleted" },
        });
        return { applied: true };
    }, { isolationLevel: "Serializable" /* Finalization removes stale child rows only for the observed current source/run. */ });
}

type NativeDirectoryProjectionContext = Readonly<{
    teamId: string;
    team: Readonly<{ defaultSessionHistoryAccess: import("@/storage/enums.generated").SessionHistoryAccess }>;
}>;

/**
 * Applying one source's facts for named Accounts only. Sign-in binding uses it
 * so admitting one person never rewrites a whole directory inside an
 * interactive transaction; Group metadata stays with the reconciler, which is
 * the only owner of a complete observation.
 */
type NativeDirectoryProjectionScope = Readonly<{ accountIds: readonly string[] }>;
type WorkosNativeTargets = NativeDirectoryProjectionScope & Readonly<{
    userIds: ReadonlySet<string>;
    /** null represents the complete target of a Group metadata or lifecycle observation. */
    groups: ReadonlyMap<string, ReadonlySet<string> | null>;
    metadataGroupIds: ReadonlySet<string>;
    membershipChange?: TeamMutationAdmissionScope["membershipChange"];
}>;

/** Resolve the native access targets before publishing any part of an incremental observation. */
async function readWorkosNativeTargetsInTx(
    tx: Tx,
    teamId: string,
    params: InitializingWorkosProjectionEvent,
): Promise<WorkosNativeTargets> {
    const directorySourceId = params.sourceId;
    const userIds = new Set([...(params.people ?? []), ...(params.deletedPeople ?? [])].map(person => person.externalUserId));
    const metadataGroupIds = new Set([...(params.groups ?? []), ...(params.deletedGroups ?? [])].map(group => group.externalGroupId));
    const memberEdges = params.groupMembers ?? [];
    const replacements = params.replaceGroupMembers ?? [];
    const groups = new Map<string, Set<string> | null>();
    const accountIds = new Set<string>();
    const includeEdge = (groupId: string, accountId: string) => {
        if (groups.get(groupId) === null) return;
        const accounts = groups.get(groupId) ?? new Set<string>();
        accounts.add(accountId);
        groups.set(groupId, accounts);
        accountIds.add(accountId);
    };

    // A group-member event stages the provider's whole current roster. Only
    // people whose identity state changed during staging need a lifetime
    // reapply. Roster additions and withdrawals are compared per binding.
    const replacementGroupIds = [...new Set(replacements.map((replacement) => replacement.externalGroupId))];
    if (replacementGroupIds.length > 0) {
        const existingContributionsByGroup = new Map<string, Set<string>>();
        for (const ids of portableQueryChunks({ values: replacementGroupIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            const changedPeople = await tx.teamDirectoryGroupMember.findMany({
                where: {
                    directorySourceId,
                    externalGroupId: { in: [...ids] },
                    lastSeenReconcileRunId: params.reconcileRunId,
                    identity: { lastSeenReconcileRunId: params.reconcileRunId, boundAccountId: { not: null } },
                },
                select: { externalUserId: true },
            });
            const bindings = await tx.teamExternalGroupBinding.findMany({
                where: { directorySourceId, externalGroupId: { in: [...ids] } },
                select: {
                    externalGroupId: true,
                    contributions: { select: { membership: { select: { teamMembership: { select: { accountId: true } } } } } },
                },
            });
            for (const person of changedPeople) userIds.add(person.externalUserId);
            for (const binding of bindings) {
                existingContributionsByGroup.set(
                    binding.externalGroupId,
                    new Set(binding.contributions.map(({ membership }) => membership.teamMembership.accountId)),
                );
            }
        }
        const boundReplacementGroupIds = [...existingContributionsByGroup.keys()];
        if (boundReplacementGroupIds.length > 0) {
            const desiredByGroup = new Map<string, Set<string>>();
            for (const ids of portableQueryChunks({ values: boundReplacementGroupIds, bindingsPerValue: 1, fixedBindings: 5 })) {
                const expected = await tx.teamDirectoryGroupMember.findMany({
                    where: {
                        directorySourceId,
                        externalGroupId: { in: [...ids] },
                        lastSeenReconcileRunId: params.reconcileRunId,
                        identity: directoryGroupContributorIdentityWhere(),
                        group: { state: "active" },
                    },
                    select: { externalGroupId: true, identity: { select: { boundAccountId: true } } },
                });
                for (const row of expected) {
                    if (!row.identity.boundAccountId) continue;
                    let set = desiredByGroup.get(row.externalGroupId);
                    if (!set) {
                        set = new Set<string>();
                        desiredByGroup.set(row.externalGroupId, set);
                    }
                    set.add(row.identity.boundAccountId);
                }
            }
            for (const [externalGroupId, existing] of existingContributionsByGroup) {
                const desired = desiredByGroup.get(externalGroupId) ?? new Set<string>();
                for (const accountId of desired) if (!existing.has(accountId)) includeEdge(externalGroupId, accountId);
                for (const accountId of existing) if (!desired.has(accountId)) includeEdge(externalGroupId, accountId);
            }
        }
    }

    const accountByUser = new Map<string, string>();
    const requestedUsers = [...new Set([...userIds, ...memberEdges.map(member => member.externalUserId)])];
    for (const ids of portableQueryChunks({ values: requestedUsers, bindingsPerValue: 1, fixedBindings: 2 })) {
        const identities = await tx.teamProvisionedIdentity.findMany({
            where: { directorySourceId, externalUserId: { in: [...ids] }, boundAccountId: { not: null } },
            select: { externalUserId: true, boundAccountId: true },
        });
        for (const identity of identities) {
            if (identity.boundAccountId) accountByUser.set(identity.externalUserId, identity.boundAccountId);
        }
    }
    for (const member of memberEdges) {
        const accountId = accountByUser.get(member.externalUserId);
        if (accountId) includeEdge(member.externalGroupId, accountId);
    }
    const lifetimeAccountIds = new Set([...userIds].flatMap(userId => accountByUser.get(userId) ?? []));
    for (const accountId of lifetimeAccountIds) accountIds.add(accountId);
    for (const ids of portableQueryChunks({ values: [...lifetimeAccountIds], bindingsPerValue: 1, fixedBindings: 3 })) {
        const projected = await tx.teamDirectoryGroupMember.findMany({
            where: { directorySourceId, identity: { boundAccountId: { in: [...ids] } } },
            select: { externalGroupId: true, identity: { select: { boundAccountId: true } } },
        });
        const native = await tx.teamGroupMembershipExternalContribution.findMany({
            where: {
                binding: { directorySourceId },
                membership: { teamMembership: { teamId, accountId: { in: [...ids] } } },
            },
            select: {
                binding: { select: { externalGroupId: true } },
                membership: { select: { teamMembership: { select: { accountId: true } } } },
            },
        });
        for (const member of projected) {
            if (member.identity.boundAccountId) includeEdge(member.externalGroupId, member.identity.boundAccountId);
        }
        for (const contribution of native) {
            includeEdge(contribution.binding.externalGroupId, contribution.membership.teamMembership.accountId);
        }
    }

    for (const externalGroupId of metadataGroupIds) groups.set(externalGroupId, null);
    const teamGroupIds: string[] = [];
    for (const ids of portableQueryChunks({ values: [...groups.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
        const bindings = await tx.teamExternalGroupBinding.findMany({
            where: { directorySourceId, externalGroupId: { in: [...ids] } },
            select: { externalGroupId: true, teamGroupId: true },
        });
        for (const binding of bindings) teamGroupIds.push(binding.teamGroupId);
    }
    for (const ids of portableQueryChunks({ values: [...metadataGroupIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        const bindings = await tx.teamExternalGroupBinding.findMany({
            where: { directorySourceId, externalGroupId: { in: [...ids] } },
            select: { group: { select: { memberships: { select: { teamMembership: { select: { accountId: true } } } } } } },
        });
        for (const binding of bindings) {
            for (const membership of binding.group.memberships) accountIds.add(membership.teamMembership.accountId);
        }
        const members = await tx.teamDirectoryGroupMember.findMany({
            where: { directorySourceId, externalGroupId: { in: [...ids] }, identity: { boundAccountId: { not: null } } },
            select: { identity: { select: { boundAccountId: true } } },
        });
        for (const member of members) if (member.identity.boundAccountId) accountIds.add(member.identity.boundAccountId);
    }

    const membershipChange = lifetimeAccountIds.size > 0
        ? { kind: "teamMembership" as const, teamId }
        : teamGroupIds.length > 0
            ? { kind: "teamGroupMembership" as const, teamId, teamGroupIds }
            : undefined;
    return { userIds, groups, metadataGroupIds, accountIds: [...accountIds], membershipChange };
}

function assertWorkosNativeTargetsAdmitted(before: WorkosNativeTargets, after: WorkosNativeTargets): void {
    const admittedAccounts = new Set(before.accountIds);
    const admitted = before.membershipChange;
    const change = after.membershipChange;
    if (after.accountIds.some(id => !admittedAccounts.has(id)) ||
        (change?.kind === "teamMembership" && admitted?.kind !== "teamMembership") ||
        (change?.kind === "teamGroupMembership" && admitted?.kind !== "teamMembership"
            && (admitted?.kind !== "teamGroupMembership"
                || change.teamGroupIds.some(id => !admitted.teamGroupIds.includes(id))))) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
}

/** Reports publication and any pending seat for the account-scoped admission caller. */
async function applyNativeDirectoryFactsInTx(
    tx: Tx,
    current: NativeDirectoryProjectionContext,
    sourceId: string,
    scope?: NativeDirectoryProjectionScope | WorkosNativeTargets,
): Promise<Readonly<{ published: boolean; pendingSeatRequestId: string | null }>> {
    let pendingSeatRequestId: string | null = null;
    const event = scope && "userIds" in scope ? scope : undefined;
    const userBatches = event
        ? portableQueryChunks({ values: [...event.userIds], bindingsPerValue: 1, fixedBindings: 2 })
        : [null];
    const identities: Array<{
        externalUserId: string;
        boundAccountId: string | null;
        state: import("@/storage/enums.generated").TeamProvisionedIdentityState;
        teamMembershipId: string | null;
    }> = [];
    for (const userIds of userBatches) {
        const batch = await tx.teamProvisionedIdentity.findMany({
            where: {
                directorySourceId: sourceId,
                boundAccountId: scope && !event ? { in: [...scope.accountIds] } : { not: null },
                ...(userIds === null ? {} : { externalUserId: { in: [...userIds] } }),
            },
            select: { externalUserId: true, boundAccountId: true, state: true, teamMembershipId: true },
        });
        identities.push(...batch);
    }
    const groupBatches = event
        ? portableQueryChunks({ values: [...event.groups.keys()], bindingsPerValue: 1, fixedBindings: 1 })
        : [null];
    const bindingSelect = { id: true, teamGroupId: true, externalGroupId: true, bindingMode: true } as const;
    const bindings: Array<{
        id: string;
        teamGroupId: string;
        externalGroupId: string;
        bindingMode: string;
        group: {
            archivedAt: Date | null;
            memberships: Array<{ teamMembership: { accountId: string } }> | null;
        };
    }> = [];
    for (const groupIds of groupBatches) {
        const where = {
            directorySourceId: sourceId,
            ...(groupIds === null ? {} : { externalGroupId: { in: [...groupIds] } }),
        };
        if (scope) {
            const selected = await tx.teamExternalGroupBinding.findMany({
                where,
                select: {
                    ...bindingSelect,
                    group: { select: { archivedAt: true } },
                },
            });
            for (const binding of selected) {
                bindings.push({
                    ...binding,
                    group: { archivedAt: binding.group.archivedAt, memberships: null },
                });
            }
        } else {
            const selected = await tx.teamExternalGroupBinding.findMany({
                where,
                select: {
                    ...bindingSelect,
                    group: {
                        select: {
                            archivedAt: true,
                            memberships: { select: { teamMembership: { select: { accountId: true } } } },
                        },
                    },
                },
            });
            bindings.push(...selected);
        }
    }
    if (identities.length === 0 && bindings.length === 0) {
        return { published: false, pendingSeatRequestId: null };
    }
    const existingMembershipByAccountId = new Map<string, Readonly<{
        id: string;
        status: string;
        hasIdentityConnectionManagement: boolean;
    }>>();
    const identityAccountIds = [...new Set(identities.flatMap(identity => identity.boundAccountId ?? []))];
    for (const ids of portableQueryChunks({ values: identityAccountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.teamMembership.findMany({
            where: { teamId: current.teamId, accountId: { in: [...ids] } },
            select: {
                id: true,
                accountId: true,
                status: true,
                identityConnectionManagement: { select: { teamIdentityConnectionId: true } },
            },
        });
        for (const row of rows) {
            existingMembershipByAccountId.set(row.accountId, {
                id: row.id,
                status: row.status,
                hasIdentityConnectionManagement: row.identityConnectionManagement !== null,
            });
        }
    }
    const identitiesToApply = identities.filter((identity) => {
        if (!identity.boundAccountId) return false;
        const existing = existingMembershipByAccountId.get(identity.boundAccountId);
        if (!existing) return true;
        if (identity.teamMembershipId === null) {
            // Owned natively or by another source: applyExternalTeamMembershipInTx returns
            // `managed_elsewhere` / `unchanged` with no writes.
            return false;
        }
        const steadyStateOwned = identity.teamMembershipId === existing.id
            && !existing.hasIdentityConnectionManagement
            && ((identity.state === "active" && existing.status === "active")
                || (identity.state === "suspended" && existing.status === "suspended"));
        return !steadyStateOwned;
    });

    const projectedGroupByExternalId = new Map<string, Readonly<{ state: string; externalDisplayName: string }>>();
    const bindingExternalGroupIds = [...new Set(bindings.map(binding => binding.externalGroupId))];
    for (const externalGroupIds of portableQueryChunks({ values: bindingExternalGroupIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const projectedGroups = await tx.teamDirectoryGroup.findMany({
            where: {
                directorySourceId: sourceId,
                externalGroupId: { in: [...externalGroupIds] },
            },
            select: { externalGroupId: true, state: true, externalDisplayName: true },
        });
        for (const group of projectedGroups) {
            projectedGroupByExternalId.set(group.externalGroupId, {
                state: group.state,
                externalDisplayName: group.externalDisplayName,
            });
        }
    }

    const accountIds = scope?.accountIds ?? [
        ...identities.flatMap(identity => identity.boundAccountId ?? []),
        ...bindings.flatMap(binding => binding.group.memberships?.map(member => member.teamMembership.accountId) ?? []),
    ];
    // The whole delta is one Team change. Every leaf below is told not to
    // publish, the affected Accounts are accumulated, and the audience is
    // woken exactly once at the end instead of once per materialized row.
    const changedAccountIds = new Set<string>();
    let teamChanged = false;

    const loadBindingMemberSetsInTx = async (
        targetBindings: readonly (typeof bindings)[number][],
    ): Promise<Map<string, Readonly<{ desiredAccountIds: Set<string>; existingAccountIds: Set<string> }>>> => {
        const result = new Map<string, Readonly<{ desiredAccountIds: Set<string>; existingAccountIds: Set<string> }>>();
        if (targetBindings.length === 0) return result;
        for (const binding of targetBindings) {
            result.set(binding.id, { desiredAccountIds: new Set<string>(), existingAccountIds: new Set<string>() });
        }
        const unscopedBindings: (typeof bindings)[number][] = [];
        const scopedBindings: Array<Readonly<{ binding: (typeof bindings)[number]; accounts: ReadonlySet<string> }>> = [];
        const scopeAccountSet = scope && !event ? new Set(scope.accountIds) : null;
        for (const binding of targetBindings) {
            const selectedAccounts = !scope
                ? null
                : event
                    ? event.groups.get(binding.externalGroupId) ?? null
                    : scopeAccountSet;
            if (!selectedAccounts) {
                unscopedBindings.push(binding);
            } else if (selectedAccounts.size > 0) {
                scopedBindings.push({ binding, accounts: selectedAccounts });
            }
        }

        if (unscopedBindings.length > 0) {
            const byExternalGroupId = new Map<string, string[]>();
            for (const binding of unscopedBindings) {
                const list = byExternalGroupId.get(binding.externalGroupId) ?? [];
                list.push(binding.id);
                byExternalGroupId.set(binding.externalGroupId, list);
            }
            const extGroupIds = [...byExternalGroupId.keys()];
            for (const groupChunk of portableQueryChunks({ values: extGroupIds, bindingsPerValue: 1, fixedBindings: 4 })) {
                const projectedMembers = await tx.teamDirectoryGroupMember.findMany({
                    where: {
                        directorySourceId: sourceId,
                        externalGroupId: { in: [...groupChunk] },
                        identity: directoryGroupContributorIdentityWhere(),
                    },
                    select: { externalGroupId: true, identity: { select: { boundAccountId: true } } },
                });
                for (const row of projectedMembers) {
                    if (!row.identity.boundAccountId) continue;
                    for (const bindingId of byExternalGroupId.get(row.externalGroupId) ?? []) {
                        result.get(bindingId)!.desiredAccountIds.add(row.identity.boundAccountId);
                    }
                }
            }
            const bindingIds = unscopedBindings.map(binding => binding.id);
            for (const bindingChunk of portableQueryChunks({ values: bindingIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                const currentContributions = await tx.teamGroupMembershipExternalContribution.findMany({
                    where: { externalGroupBindingId: { in: [...bindingChunk] } },
                    select: {
                        externalGroupBindingId: true,
                        membership: { select: { teamMembership: { select: { accountId: true } } } },
                    },
                });
                for (const row of currentContributions) {
                    result.get(row.externalGroupBindingId)?.existingAccountIds.add(row.membership.teamMembership.accountId);
                }
            }
        }

        if (scopedBindings.length > 0) {
            const allowedByBindingId = new Map<string, ReadonlySet<string>>();
            const byExternalGroupId = new Map<string, string[]>();
            const unionAccounts = new Set<string>();
            for (const { binding, accounts } of scopedBindings) {
                allowedByBindingId.set(binding.id, accounts);
                const list = byExternalGroupId.get(binding.externalGroupId) ?? [];
                list.push(binding.id);
                byExternalGroupId.set(binding.externalGroupId, list);
                for (const accountId of accounts) unionAccounts.add(accountId);
            }
            const scopedExtGroupIds = [...byExternalGroupId.keys()];
            const scopedAccountIds = [...unionAccounts];
            // Reserve half the portable bind budget for the outer IN clause so the inner
            // account IN clause always fits cleanly within the portable SQL bind ceiling.
            for (const groupChunk of portableQueryChunks({ values: scopedExtGroupIds, bindingsPerValue: 2, fixedBindings: 4 })) {
                for (const accountChunk of portableQueryChunks({
                    values: scopedAccountIds,
                    bindingsPerValue: 1,
                    fixedBindings: 4 + groupChunk.length,
                })) {
                    const projectedMembers = await tx.teamDirectoryGroupMember.findMany({
                        where: {
                            directorySourceId: sourceId,
                            externalGroupId: { in: [...groupChunk] },
                            identity: {
                                ...directoryGroupContributorIdentityWhere(),
                                boundAccountId: { in: [...accountChunk] },
                            },
                        },
                        select: { externalGroupId: true, identity: { select: { boundAccountId: true } } },
                    });
                    for (const row of projectedMembers) {
                        const accountId = row.identity.boundAccountId;
                        if (!accountId) continue;
                        for (const bindingId of byExternalGroupId.get(row.externalGroupId) ?? []) {
                            if (allowedByBindingId.get(bindingId)?.has(accountId)) {
                                result.get(bindingId)!.desiredAccountIds.add(accountId);
                            }
                        }
                    }
                }
            }
            const scopedBindingIds = scopedBindings.map(({ binding }) => binding.id);
            for (const bindingChunk of portableQueryChunks({ values: scopedBindingIds, bindingsPerValue: 2, fixedBindings: 2 })) {
                for (const accountChunk of portableQueryChunks({
                    values: scopedAccountIds,
                    bindingsPerValue: 1,
                    fixedBindings: 2 + bindingChunk.length,
                })) {
                    const currentContributions = await tx.teamGroupMembershipExternalContribution.findMany({
                        where: {
                            externalGroupBindingId: { in: [...bindingChunk] },
                            membership: { teamMembership: { accountId: { in: [...accountChunk] } } },
                        },
                        select: {
                            externalGroupBindingId: true,
                            membership: { select: { teamMembership: { select: { accountId: true } } } },
                        },
                    });
                    for (const row of currentContributions) {
                        const accountId = row.membership.teamMembership.accountId;
                        if (allowedByBindingId.get(row.externalGroupBindingId)?.has(accountId)) {
                            result.get(row.externalGroupBindingId)?.existingAccountIds.add(accountId);
                        }
                    }
                }
            }
        }
        return result;
    };

    if (identitiesToApply.length === 0) {
        const activeBindings: (typeof bindings)[number][] = [];
        let requiresFullAudienceEffects = false;
        const metadataBindings: (typeof bindings)[number][] = [];
        const removalBindings: (typeof bindings)[number][] = [];

        for (const binding of bindings) {
            const projectedGroup = projectedGroupByExternalId.get(binding.externalGroupId) ?? null;
            const wantsMetadata = event ? event.metadataGroupIds.has(binding.externalGroupId) : !scope;
            if (wantsMetadata) {
                if (!projectedGroup || projectedGroup.state !== "active") {
                    removalBindings.push(binding);
                    requiresFullAudienceEffects = true;
                    continue;
                }
                if (binding.bindingMode === "directory_created") {
                    metadataBindings.push(binding);
                    if (binding.group.archivedAt !== null) requiresFullAudienceEffects = true;
                }
            } else if (projectedGroup?.state !== "active") {
                continue;
            }
            activeBindings.push(binding);
        }

        const memberSets = await loadBindingMemberSetsInTx(activeBindings);
        const mutatedAccountIds = new Set<string>();
        const pendingAddsByBinding = new Map<string, string[]>();
        const pendingRemovesByBinding = new Map<string, string[]>();
        for (const binding of activeBindings) {
            const sets = memberSets.get(binding.id)!;
            const adds: string[] = [];
            const removes: string[] = [];
            for (const accountId of sets.desiredAccountIds) {
                if (!sets.existingAccountIds.has(accountId)) {
                    adds.push(accountId);
                    mutatedAccountIds.add(accountId);
                }
            }
            for (const accountId of sets.existingAccountIds) {
                if (!sets.desiredAccountIds.has(accountId)) {
                    removes.push(accountId);
                    mutatedAccountIds.add(accountId);
                }
            }
            if (adds.length > 0) pendingAddsByBinding.set(binding.id, adds);
            if (removes.length > 0) pendingRemovesByBinding.set(binding.id, removes);
        }

        const applyMetadataAndBindings = async (sessionAccessImpacts?: Parameters<typeof applyExternalGroupContributionInTx>[1]["sessionAccessImpacts"]) => {
            for (const binding of removalBindings) {
                const removed = await removeExternalGroupBindingInTx(tx, {
                    teamId: current.teamId,
                    bindingId: binding.id,
                    sessionAccessImpacts,
                    publishChange: false,
                });
                if (removed.status === "already_absent") {
                    throw new DirectoryProjectionInvariantError("directory Group binding disappeared during reconciliation");
                }
                teamChanged = true;
                for (const accountId of removed.affectedAccountIds) changedAccountIds.add(accountId);
            }
            for (const binding of metadataBindings) {
                const projectedGroup = projectedGroupByExternalId.get(binding.externalGroupId)!;
                const metadata = await applyExternalManagedGroupInTx(tx, {
                    teamId: current.teamId,
                    externalGroupBindingId: binding.id,
                    desired: "active",
                    sessionAccessImpacts,
                    sourceDisplayName: projectedGroup.externalDisplayName,
                    publishChange: false,
                });
                if (metadata.status === "binding_not_found") {
                    throw new DirectoryProjectionInvariantError("directory Group binding lost its target");
                }
                if (metadata.status === "applied") teamChanged = true;
            }
            const pendingContributions: Array<{
                groupId: string;
                accountId: string;
                externalGroupBindingId: string;
                desired: "present" | "absent";
            }> = [];
            for (const binding of activeBindings) {
                for (const accountId of pendingAddsByBinding.get(binding.id) ?? []) {
                    pendingContributions.push({
                        groupId: binding.teamGroupId,
                        accountId,
                        externalGroupBindingId: binding.id,
                        desired: "present",
                    });
                }
                for (const accountId of pendingRemovesByBinding.get(binding.id) ?? []) {
                    pendingContributions.push({
                        groupId: binding.teamGroupId,
                        accountId,
                        externalGroupBindingId: binding.id,
                        desired: "absent",
                    });
                }
            }
            if (pendingContributions.length > 0) {
                const appliedContributions = await applyExternalGroupContributionsBatchInTx(tx, {
                    teamId: current.teamId,
                    items: pendingContributions,
                    historyAccess: current.team.defaultSessionHistoryAccess,
                    sessionAccessImpacts,
                    publishChange: false,
                });
                for (let i = 0; i < pendingContributions.length; i++) {
                    const entry = pendingContributions[i]!;
                    const contribution = appliedContributions[i]!;
                    if (entry.desired === "present") {
                        if (contribution.status === "group_archived") continue;
                        if (contribution.status === "not_team_member") continue;
                        if (contribution.status !== "ok") {
                            throw new DirectoryProjectionInvariantError("directory Group contribution lost its binding or Team membership");
                        }
                    } else if (contribution.status !== "ok") {
                        throw new DirectoryProjectionInvariantError("existing directory Group contribution became invalid");
                    }
                    if (contribution.outcome !== "unchanged") {
                        teamChanged = true;
                        changedAccountIds.add(entry.accountId);
                    }
                }
            }
        };

        if (requiresFullAudienceEffects || mutatedAccountIds.size > 0) {
            const effectAccountIds = requiresFullAudienceEffects ? accountIds : [...mutatedAccountIds];
            await withTeamSessionAccessEffectsInTx(tx, {
                teamId: current.teamId, accountIds: effectAccountIds, change: event?.membershipChange,
            }, async (sessionAccessImpacts) => {
                await applyMetadataAndBindings(sessionAccessImpacts);
            });
        } else {
            await applyMetadataAndBindings(undefined);
        }
        if (!teamChanged) return { published: false, pendingSeatRequestId };
        await publishTeamChangedInTx(tx, {
            teamId: current.teamId,
            additionalAccountIds: [...changedAccountIds],
        });
        return { published: true, pendingSeatRequestId };
    }

    await withTeamSessionAccessEffectsInTx(tx, {
        teamId: current.teamId, accountIds, change: event?.membershipChange,
    }, async (sessionAccessImpacts) => {
        for (const identity of identitiesToApply) {
            if (!identity.boundAccountId) continue;
            const applied = await applyExternalTeamMembershipInTx(tx, {
                teamId: current.teamId,
                accountId: identity.boundAccountId,
                source: {
                    kind: "directory_source",
                    directorySourceId: sourceId,
                    externalUserId: identity.externalUserId,
                },
                desired: identity.state === "deleted" ? "absent" : identity.state,
                historyAccess: current.team.defaultSessionHistoryAccess,
                sessionAccessImpacts,
                publishChange: false,
            });
            if (applied.status === "source_not_found") {
                throw new DirectoryProjectionInvariantError("bound identity lost its directory source");
            }
            // Only a corrupt binding — an identity whose manager pointer names
            // somebody else's membership — is an invariant here. A membership
            // native administration or another directory owns answers
            // `managed_elsewhere`: no lifetime change, and this source's own
            // Group rosters are still materialized against it below.
            if (applied.status === "management_conflict") {
                throw new DirectoryProjectionInvariantError("bound identity disagrees with its Team membership owner");
            }
            // An archived Team deliberately suppresses new admission while
            // retained removals in the same complete observation still apply.
            if (applied.status === "team_archived") continue;
            if (applied.status === "applied" || applied.status === "seat_pending") {
                teamChanged = true;
                changedAccountIds.add(applied.accountId);
                if (applied.status === "seat_pending") pendingSeatRequestId = applied.requestId;
            }
        }

        const activeBindings: (typeof bindings)[number][] = [];
        for (const binding of bindings) {
            const projectedGroup = projectedGroupByExternalId.get(binding.externalGroupId) ?? null;
            if (event ? event.metadataGroupIds.has(binding.externalGroupId) : !scope) {
                if (!projectedGroup || projectedGroup.state !== "active") {
                    const removed = await removeExternalGroupBindingInTx(tx, {
                        teamId: current.teamId,
                        bindingId: binding.id,
                        sessionAccessImpacts,
                        publishChange: false,
                    });
                    if (removed.status === "already_absent") {
                        throw new DirectoryProjectionInvariantError("directory Group binding disappeared during reconciliation");
                    }
                    teamChanged = true;
                    for (const accountId of removed.affectedAccountIds) changedAccountIds.add(accountId);
                    continue;
                }
                if (binding.bindingMode === "directory_created") {
                    const metadata = await applyExternalManagedGroupInTx(tx, {
                        teamId: current.teamId,
                        externalGroupBindingId: binding.id,
                        desired: "active",
                        sessionAccessImpacts,
                        sourceDisplayName: projectedGroup.externalDisplayName,
                        publishChange: false,
                    });
                    if (metadata.status === "binding_not_found") {
                        throw new DirectoryProjectionInvariantError("directory Group binding lost its target");
                    }
                    if (metadata.status === "applied") teamChanged = true;
                }
            } else if (projectedGroup?.state !== "active") {
                // A Group the last complete observation did not confirm cannot
                // contribute a roster member during sign-in.
                continue;
            }
            activeBindings.push(binding);
        }

        const memberSets = await loadBindingMemberSetsInTx(activeBindings);
        const batchContributions: Array<{
            groupId: string;
            accountId: string;
            externalGroupBindingId: string;
            desired: "present" | "absent";
        }> = [];
        for (const binding of activeBindings) {
            const { desiredAccountIds, existingAccountIds } = memberSets.get(binding.id)!;
            for (const accountId of desiredAccountIds) {
                if (existingAccountIds.has(accountId)) continue;
                batchContributions.push({
                    groupId: binding.teamGroupId,
                    accountId,
                    externalGroupBindingId: binding.id,
                    desired: "present",
                });
            }
            for (const accountId of existingAccountIds) {
                if (desiredAccountIds.has(accountId)) continue;
                batchContributions.push({
                    groupId: binding.teamGroupId,
                    accountId,
                    externalGroupBindingId: binding.id,
                    desired: "absent",
                });
            }
        }
        if (batchContributions.length > 0) {
            const appliedContributions = await applyExternalGroupContributionsBatchInTx(tx, {
                teamId: current.teamId,
                items: batchContributions,
                historyAccess: current.team.defaultSessionHistoryAccess,
                sessionAccessImpacts,
                publishChange: false,
            });
            for (let i = 0; i < batchContributions.length; i++) {
                const entry = batchContributions[i]!;
                const contribution = appliedContributions[i]!;
                if (entry.desired === "present") {
                    // An archived native target retains no dormant new member. Its
                    // projection stays current and a later active reconciliation
                    // may materialize the relationship after explicit restore.
                    if (contribution.status === "group_archived") continue;
                    // A projected person whose Team lifetime nobody has created —
                    // or whose owning source has just offboarded them — contributes
                    // nothing. Group rosters hang on the membership; they never
                    // invent one.
                    if (contribution.status === "not_team_member") continue;
                    if (contribution.status !== "ok") {
                        throw new DirectoryProjectionInvariantError("directory Group contribution lost its binding or Team membership");
                    }
                } else if (contribution.status !== "ok") {
                    throw new DirectoryProjectionInvariantError("existing directory Group contribution became invalid");
                }
                if (contribution.outcome !== "unchanged") {
                    teamChanged = true;
                    changedAccountIds.add(entry.accountId);
                }
            }
        }
    });
    if (!teamChanged) return { published: false, pendingSeatRequestId };
    await publishTeamChangedInTx(tx, {
        teamId: current.teamId,
        additionalAccountIds: [...changedAccountIds],
    });
    return { published: true, pendingSeatRequestId };
}

/**
 * Materialize one Account's share of a directory source's committed evidence.
 *
 * Readiness is the gate: only a source that is `active` with no outstanding
 * full-run token has a complete validated projection, so an interrupted import
 * or repair can never turn a staged observation into access — not through
 * sign-in, and not through a later binding edit. The write itself goes through
 * the same canonical external-fact owners the reconciler uses.
 */
export async function applyReadyDirectorySourceFactsForAccountInTx(
    tx: Tx,
    params: Readonly<{ sourceId: string; teamId: string; accountId: string }>,
): Promise<Readonly<{ applied: boolean; pendingSeatRequestId: string | null }>> {
    await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: params.teamId, accountIds: [params.accountId], affectedAccountIds: [params.accountId], membershipChange: { kind: "teamMembership", teamId: params.teamId } });
    const current = await tx.teamDirectorySource.findFirst({
        where: {
            id: params.sourceId,
            teamId: params.teamId,
        },
        select: {
            id: true,
            teamId: true,
            kind: true,
            state: true,
            activeReconcileRunId: true,
            team: { select: { defaultSessionHistoryAccess: true } },
        },
    });
    if (!current) return { applied: false, pendingSeatRequestId: null };
    if (!await isDirectorySourceCompletedEvidenceAllowedInTx(tx, current)) return { applied: false, pendingSeatRequestId: null };
    const result = await applyNativeDirectoryFactsInTx(tx, current, params.sourceId, { accountIds: [params.accountId] });
    return { applied: true, pendingSeatRequestId: result.pendingSeatRequestId };
}

export async function commitActiveWorkosProjectionEvent(
    params: Omit<InitializingWorkosProjectionEvent, "reconcileRunId"> & Readonly<{
        completedAt?: Date;
        expectedCurrentness?: ExpectedDirectorySourceCurrentness;
        env?: NodeJS.ProcessEnv;
    }>,
): Promise<DirectoryProjectionWriteResult> {
    const eventId = params.eventId.trim();
    if (eventId.length === 0) throw new TypeError("WorkOS event ID must be non-empty");
    const completedAt = params.completedAt ?? new Date();
    return await inTx(async (tx): Promise<DirectoryProjectionWriteResult> => {
        const position = params.expectedPosition.eventCursor === null
            ? { eventCursor: null, eventRangeStart: params.expectedPosition.eventRangeStart }
            : { eventCursor: params.expectedPosition.eventCursor };
        const sourceWhere = {
            id: params.sourceId,
            kind: "workos_directory" as const,
            state: "active" as const,
            activeReconcileRunId: params.attemptId ?? null,
            manualSyncRequestedAt: null,
            ...position,
        };
        const source = await tx.teamDirectorySource.findFirst({ where: sourceWhere, select: { teamId: true } });
        if (!source) return { applied: false, reason: "stale_run" };
        const event = { ...params, reconcileRunId: workosEventStageMarker(eventId, params.attemptId) };
        const targetsBeforeLock = await readWorkosNativeTargetsInTx(tx, source.teamId, event);
        const admission = await acquireExternalSourceAccountAdmissionInTx(tx, {
            owner: { kind: "directory_source", directorySourceId: params.sourceId },
            scope: targetsBeforeLock,
        });
        if (!admission) return { applied: false, reason: "stale_run" };
        await acquireTeamMutationLockInTx(tx, admission.teamId);
        await admission.recheck();
        if (!await isDirectorySourceAllowedInTx(tx, { id: params.sourceId, kind: "workos_directory" }, params.expectedCurrentness, params.env)) {
            return { applied: false, reason: "stale_run" };
        }
        const current = await tx.teamDirectorySource.findFirst({
            where: sourceWhere,
            select: {
                id: true,
                teamId: true,
                state: true,
                lastErrorCode: true,
                team: { select: { defaultSessionHistoryAccess: true } },
            },
        });
        if (!current) return { applied: false, reason: "stale_run" };

        const targets = await readWorkosNativeTargetsInTx(tx, current.teamId, event);
        assertWorkosNativeTargetsAdmitted(targetsBeforeLock, targets);
        await applyWorkosProjectionEventInTx(tx, event, eventId);
        const { published } = await applyNativeDirectoryFactsInTx(tx, current, params.sourceId, targets);
        const advanced = await tx.teamDirectorySource.updateMany({
            where: sourceWhere,
            data: {
                eventCursor: eventId,
                eventRangeStart: null,
                activeReconcileRunId: null,
                activeReconcileStartedAt: null,
                lastSuccessAt: completedAt,
                lastErrorCode: null,
                consecutiveFailureCount: 0,
                retryNotBefore: null,
            },
        });
        if (advanced.count !== 1) throw new StaleProjectionRunError();
        // An applied event is an upstream person, Group or roster change the
        // directory People/Groups lists show even when it changes no native
        // fact (an unbound person, an unmapped Group). It is driven by upstream
        // change, not a timer, so wake the Team once for it.
        if (!published) await publishTeamChangedInTx(tx, { teamId: current.teamId });
        return { applied: true };
    }, { isolationLevel: "ReadCommitted" /* The outer Team guard owns the roster/binding union; the final source CAS rejects stale event positions. */ }).catch((error: unknown) => {
        if (error instanceof StaleProjectionRunError) return { applied: false, reason: "stale_run" };
        throw error;
    });
}

export async function completeActiveWorkosEmptyPoll(params: Readonly<{
    sourceId: string;
    expectedPosition: InitializingWorkosProjectionEvent["expectedPosition"];
    completedAt?: Date;
    expectedCurrentness?: ExpectedDirectorySourceCurrentness;
    env?: NodeJS.ProcessEnv;
}>): Promise<DirectoryProjectionWriteResult> {
    const completedAt = params.completedAt ?? new Date();
    const position = params.expectedPosition.eventCursor === null
        ? { eventCursor: null, eventRangeStart: params.expectedPosition.eventRangeStart }
        : { eventCursor: params.expectedPosition.eventCursor };
    return await inTx(async (tx) => {
        if (!await isDirectorySourceAllowedInTx(tx, { id: params.sourceId, kind: "workos_directory" }, params.expectedCurrentness, params.env)) {
            return { applied: false, reason: "stale_run" };
        }
        const where = {
            id: params.sourceId,
            kind: "workos_directory" as const,
            state: "active" as const,
            activeReconcileRunId: null,
            manualSyncRequestedAt: null,
            ...position,
        };
        const before = await tx.teamDirectorySource.findFirst({
            where,
            select: { teamId: true, kind: true, state: true, lastErrorCode: true, lastSuccessAt: true },
        });
        if (!before) return { applied: false, reason: "stale_run" };
        const updated = await tx.teamDirectorySource.updateMany({
            where,
            data: {
                lastSuccessAt: completedAt,
                lastErrorCode: null,
                consecutiveFailureCount: 0,
                retryNotBefore: null,
            },
        });
        if (updated.count !== 1) return { applied: false, reason: "stale_run" };
        // A poll on an already-fresh source only moves the success horizon on
        // a timer, and waking every Team reader for that is pure fanout. A poll
        // that makes a stale or never-synced source fresh changes the shown
        // freshness, and clearing a recorded failure is the recovery an
        // administrator is watching for.
        if (projectDirectorySyncFreshness(before, completedAt) !== "fresh") {
            await publishTeamChangedInTx(tx, { teamId: before.teamId });
        } else {
            await publishDirectorySourceStatusTransitionInTx(tx, {
                teamId: before.teamId,
                before,
                after: { state: before.state, lastErrorCode: null },
            });
        }
        return { applied: true };
    }, { isolationLevel: "ReadCommitted" /* The full state/run/manual-request/position CAS admits this source-only completion. */ });
}

/**
 * Atomically activate one complete projection and its native effects.
 *
 * Projection rows remain evidence. Account bindings and Group bindings are the
 * only bridges into native authorization, and every mutation crosses the
 * canonical external-fact adapters before the source's success cursor becomes
 * visible. A failed transaction therefore publishes neither partial access nor
 * a success marker for access that was not applied.
 */
export async function completeDirectoryProjection(params: Readonly<{
    sourceId: string;
    reconcileRunId: string;
    observedManualSyncRequestedAt: Date | null;
    completedAt?: Date;
    expectedCurrentness?: ExpectedDirectorySourceCurrentness;
    env?: NodeJS.ProcessEnv;
}>): Promise<DirectoryProjectionWriteResult> {
    const completedAt = params.completedAt ?? new Date();
    return await inTx(async (tx): Promise<DirectoryProjectionWriteResult> => {
        const admission = await acquireExternalSourceAccountAdmissionInTx(tx, { owner: { kind: "directory_source", directorySourceId: params.sourceId } });
        if (!admission) return { applied: false, reason: "stale_run" };
        await acquireTeamMutationLockInTx(tx, admission.teamId);
        await admission.recheck();
        const current = await tx.teamDirectorySource.findFirst({
            where: {
                id: params.sourceId,
                state: "initializing",
                activeReconcileRunId: params.reconcileRunId,
            },
            select: {
                id: true,
                teamId: true,
                kind: true,
                state: true,
                lastErrorCode: true,
                manualSyncRequestedAt: true,
                team: { select: { defaultSessionHistoryAccess: true } },
            },
        });
        if (!current) return { applied: false, reason: "stale_run" };
        if (!await isDirectorySourceAllowedInTx(tx, current, params.expectedCurrentness, params.env)) {
            return { applied: false, reason: "stale_run" };
        }

        await tx.teamDirectoryGroupMember.deleteMany({
            where: {
                directorySourceId: params.sourceId,
                OR: [
                    { lastSeenReconcileRunId: null },
                    { lastSeenReconcileRunId: { not: params.reconcileRunId } },
                ],
            },
        });
        await tx.teamProvisionedIdentity.updateMany({
            where: {
                directorySourceId: params.sourceId,
                OR: [
                    { lastSeenReconcileRunId: null },
                    { lastSeenReconcileRunId: { not: params.reconcileRunId } },
                ],
            },
            data: { state: "deleted" },
        });
        await tx.teamDirectoryGroup.updateMany({
            where: {
                directorySourceId: params.sourceId,
                OR: [
                    { lastSeenReconcileRunId: null },
                    { lastSeenReconcileRunId: { not: params.reconcileRunId } },
                ],
            },
            data: { state: "deleted" },
        });

        const { published } = await applyNativeDirectoryFactsInTx(tx, current, params.sourceId);

        const clearObservedManualRequest = params.observedManualSyncRequestedAt !== null
            && current.manualSyncRequestedAt !== null
            && current.manualSyncRequestedAt.getTime() <= params.observedManualSyncRequestedAt.getTime();
        const completed = await tx.teamDirectorySource.updateMany({
            where: {
                id: params.sourceId,
                state: "initializing",
                activeReconcileRunId: params.reconcileRunId,
            },
            data: {
                state: "active",
                activeReconcileRunId: null,
                activeReconcileStartedAt: null,
                lastSuccessAt: completedAt,
                lastFullReconcileAt: completedAt,
                lastErrorCode: null,
                consecutiveFailureCount: 0,
                retryNotBefore: null,
                ...(clearObservedManualRequest ? { manualSyncRequestedAt: null } : {}),
            },
        });
        if (completed.count !== 1) throw new StaleProjectionRunError();
        // `initializing -> active` is always a status transition, so a complete
        // reconciliation wakes the Team's readers even when the observation
        // changed no native fact.
        if (!published) {
            await publishDirectorySourceStatusTransitionInTx(tx, {
                teamId: current.teamId,
                before: current,
                after: { state: "active", lastErrorCode: null },
            });
        }
        return { applied: true };
    }, { isolationLevel: "ReadCommitted" /* The outer Team guard owns contribution effects; the final run CAS rejects pause/reset while preserving newer requests. */ }).catch((error: unknown) => {
        if (error instanceof StaleProjectionRunError) return { applied: false, reason: "stale_run" };
        throw error;
    });
}
