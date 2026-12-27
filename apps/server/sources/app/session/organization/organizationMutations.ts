import { countAccountPinsInTx, readSessionPinLimitInTx } from "./sessionPinLimit";
import type { ResourceSpaceMembershipMutationV1 } from '@happier-dev/protocol/collections/spaces/resourceSpaceMembershipV1';
import { resolveArtifactAccessBatchInTx, resolveArtifactAccessInTx } from '@/app/artifacts/artifactAccessService';
import { getArtifactTeamResourceStoredKindsV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { SESSION_ORGANIZATION_MAX_FOLDERS, SESSION_ORGANIZATION_MAX_LABELS, SESSION_ORGANIZATION_MAX_TAGS } from '@happier-dev/protocol/sessions/organization/constants';
import { type SessionOrganizationFolderWriteRequest, type CreateOrUpdateSessionOrganizationTagRequest, type DeleteSessionOrganizationFolderRequest, type DeleteSessionOrganizationLabelRequest, type DeleteSessionOrganizationTagRequest, type ImportLegacySessionOrganizationRequest, type ImportLegacySessionOrganizationResponse, type MoveSessionFolderAssignmentsResponse, type ReorderSessionOrganizationRequest, type SetSessionPinRequest, type MutateSessionTagAssignmentsRequest, type UpsertSessionOrganizationLabelRequest } from '@happier-dev/protocol/sessions/organization/mutations';
import { normalizeLegacySessionFolderSortKeysV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { SESSION_ATTENTION_CHANGED, type SetSessionAttentionStandingRequest } from '@happier-dev/protocol/sessions/organization/standings';
import { SESSION_ORGANIZATION_MAX_SESSION_APPEARANCES } from '@happier-dev/protocol/sessions/organization/constants';
import type { SetSessionAppearanceRequest, SetSessionAppearanceResponse } from '@happier-dev/protocol/sessions/organization/appearances';
import type { SessionOrganizationBatchRequestV1, SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';

import type { Prisma } from "@prisma/client";
import { buildSessionAccessWhere } from "@/app/session/access/sessionAccessWhere";
import { scheduleAccountActivityBadgeRefresh } from "@/app/activity/refreshAccountActivityBadgePushes";
import { applyViewerMarkReadBatchInTx } from "@/app/session/personal/readState";
import { afterTx, inTx } from "@/storage/inTx";
import { isPresentUserAuthTokenKind } from "@/app/api/utils/requirePresentUser";
import { readPrismaUniqueConstraint } from "@/storage/prismaErrors";
import {
    areSessionOrganizationDisplayEnvelopesAllowedForAccount,
    isSessionOrganizationDisplayEnvelopeAllowedForAccount,
    serializeSessionOrganizationDisplayEnvelope,
} from "./contentEnvelope";
import {
    findActiveSessionOrganizationFoldersById,
    findActiveSessionOrganizationFoldersByKey,
    resolveActiveSessionOrganizationParentFolder,
    validateSessionOrganizationFolderParentChange,
} from "./folderIdentity";
import {
    acquireSessionOrganizationMutationAdmissionInTx,
    bumpSessionOrganizationCheckpoint,
    markBulkSessionFolderAssignmentsChanged,
    markSessionOrganizationFolderDeleteChanged,
    markSessionFolderAssignmentChanged,
    markSessionOrganizationChanged,
} from "./changes";
import { hashSessionOrganizationKey } from "./hashKeys";
import {
    mapSessionAttentionStanding,
    mapSessionAppearance,
    mapSessionOrganizationFolder,
    mapSessionOrganizationLabel,
    mapSessionOrganizationPin,
    mapSessionOrganizationTag,
} from "./organizationSnapshot";
import type { SessionFolderAssignmentRecord } from "./organizationQueries";
import {
    insertMissingSessionOrganizationOrderInTx,
    reorderSessionPinsInTx,
} from "./organizationOrdering";
import { validateSessionOrganizationSessionOrderItems } from "./organizationOrderValidation";
import { createVisibleUnarchivedOrganizationSessionWhere } from "./sessionVisibility";
import type { SessionOrganizationPinRecord, SessionOrganizationTx } from "./types";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";

type ImportLegacySessionOrganizationErrorCode =
    | "invalid-session-organization-import"
    | "session-pin-limit-exceeded"
    | "session-organization-folder-limit-exceeded"
    | "session-organization-tag-limit-exceeded"
    | "session-organization-label-limit-exceeded";

// Both write paths must finish rolling back before returning their existing typed refusal.
class SessionOrganizationFolderIdConflict extends Error {}

class SessionOrganizationImportKnownError extends Error {
    constructor(readonly code: ImportLegacySessionOrganizationErrorCode) {
        super(code);
    }
}

function failSessionOrganizationImport(code: ImportLegacySessionOrganizationErrorCode): never {
    throw new SessionOrganizationImportKnownError(code);
}

function appendGroupedImportOrderEntry(
    groups: Map<string, ReorderSessionOrganizationRequest>,
    entry: ImportLegacySessionOrganizationRequest["orderEntries"][number],
): void {
    const groupKey = `${entry.scopeKind}\u0000${entry.scopeKey}`;
    const group = groups.get(groupKey);
    if (group) {
        group.entries.push({
            itemKind: entry.itemKind,
            itemKey: entry.itemKey,
            sortKey: entry.sortKey,
        });
        return;
    }

    groups.set(groupKey, {
        scopeKind: entry.scopeKind,
        scopeKey: entry.scopeKey,
        entries: [{
            itemKind: entry.itemKind,
            itemKey: entry.itemKey,
            sortKey: entry.sortKey,
        }],
    });
}

/**
 * Session ids are bound beside the access predicate (plus Prisma's LIMIT/OFFSET pair), whose
 * own bindings grow with the viewer's Team and grant facts. Reserve them below the portable
 * SQL boundary. Fixed reserves elsewhere in this file count those two paging bindings too:
 * SQLite refused a 998-id `findMany` with one fixed filter at the 999-binding limit.
 */
const SESSION_ACCESS_PREDICATE_RESERVED_BINDINGS = 99;

/** The listed Sessions this viewer can read, in one set read per portable chunk. */
async function readAccessibleOrganizationSessionIdsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
}>): Promise<ReadonlySet<string>> {
    const accessWhere = await buildSessionAccessWhere({ tx, accountId: params.accountId, capability: 'readTranscript', mode: 'effective_access_v1', authentication: params.authentication });
    const accessible = new Set<string>();
    for (const chunk of portableQueryChunks({ values: params.sessionIds, bindingsPerValue: 1, fixedBindings: SESSION_ACCESS_PREDICATE_RESERVED_BINDINGS })) {
        const rows = await tx.session.findMany({ where: { AND: [{ id: { in: [...chunk] } }, accessWhere] }, select: { id: true } });
        for (const row of rows) accessible.add(row.id);
    }
    return accessible;
}

/** The listed visible, unarchived Sessions with the agent-state version a standing CAS compares. */
async function readVisibleUnarchivedOrganizationSessionsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
    /** The caller's already-resolved visible relation, when it reads that relation again in this transaction. */
    visibleSessionWhere?: Prisma.SessionWhereInput;
}>): Promise<ReadonlyMap<string, Readonly<{ agentStateVersion: number }>>> {
    const visibleWhere = params.visibleSessionWhere ?? await createVisibleUnarchivedOrganizationSessionWhere(tx, params.accountId, params.authentication);
    const visible = new Map<string, Readonly<{ agentStateVersion: number }>>();
    for (const chunk of portableQueryChunks({ values: params.sessionIds, bindingsPerValue: 1, fixedBindings: SESSION_ACCESS_PREDICATE_RESERVED_BINDINGS })) {
        const rows = await tx.session.findMany({ where: { AND: [{ id: { in: [...chunk] } }, visibleWhere] }, select: { id: true, agentStateVersion: true } });
        for (const row of rows) visible.set(row.id, { agentStateVersion: row.agentStateVersion });
    }
    return visible;
}

async function canAccessSyncedSessionForOrganizationInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
}>): Promise<boolean> {
    return (await readAccessibleOrganizationSessionIdsInTx(tx, { ...params, sessionIds: [params.sessionId] })).has(params.sessionId);
}

async function readVisibleUnarchivedSessionForOrganizationInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
    visibleSessionWhere?: Prisma.SessionWhereInput;
}>) {
    return (await readVisibleUnarchivedOrganizationSessionsInTx(tx, { ...params, sessionIds: [params.sessionId] })).get(params.sessionId) ?? null;
}

export async function importLegacySessionOrganization(params: Readonly<{
    accountId: string;
    request: ImportLegacySessionOrganizationRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<ImportLegacySessionOrganizationResponse | { error: ImportLegacySessionOrganizationErrorCode }> {
    try {
        return await inTx(async (tx) => {
            await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
            const displaysAllowed = await areSessionOrganizationDisplayEnvelopesAllowedForAccount({
                tx,
                accountId: params.accountId,
                displays: [
                    ...params.request.folders.map((folder) => folder.display),
                    ...params.request.tags.map((tag) => tag.display),
                    ...params.request.labels.map((label) => label.display),
                ],
            });
            if (!displaysAllowed) {
                failSessionOrganizationImport("invalid-session-organization-import");
            }

            const orderGroups = new Map<string, ReorderSessionOrganizationRequest>();
            for (const entry of params.request.orderEntries) {
                appendGroupedImportOrderEntry(orderGroups, entry);
            }

            for (const orderRequest of orderGroups.values()) {
                if (orderRequest.scopeKind !== "pinned") continue;
                const validPinnedOrder = await validateSessionOrganizationSessionOrderItems({
                    accountId: params.accountId,
                    entries: orderRequest.entries,
                    reader: tx,
                    authentication: params.authentication,
                });
                if (!validPinnedOrder) {
                    failSessionOrganizationImport("invalid-session-organization-import");
                }
            }

            let importedPins = 0;
            for (const pin of params.request.pins) {
                const visible = await readVisibleUnarchivedSessionForOrganizationInTx(tx, {
                    accountId: params.accountId,
                    sessionId: pin.sessionId,
                    authentication: params.authentication,
                });
                if (!visible) continue;

                const result = (await setSessionPinsInTx(tx, {
                    accountId: params.accountId,
                    sessionIds: [pin.sessionId],
                    request: { pinned: true, sortKey: pin.sortKey ?? null },
                    authentication: params.authentication,
                }))[0]!;
                if ("error" in result) {
                    failSessionOrganizationImport(result.error === "session-pin-limit-exceeded"
                        ? result.error
                        : "invalid-session-organization-import");
                }
                importedPins += 1;
            }

            let importedFolders = 0;
            for (const folder of normalizeLegacySessionFolderSortKeysV1(params.request.folders)) {
                const result = await upsertSessionOrganizationFolderInTx(tx, {
                    accountId: params.accountId,
                    request: folder,
                });
                if ("error" in result) {
                    failSessionOrganizationImport(result.error === "session-organization-folder-limit-exceeded"
                        ? result.error
                        : "invalid-session-organization-import");
                }
                importedFolders += 1;
            }

            let importedTags = 0;
            for (const tag of params.request.tags) {
                const result = await upsertSessionOrganizationTagInTx(tx, {
                    accountId: params.accountId,
                    request: tag,
                });
                if ("error" in result) {
                    failSessionOrganizationImport(result.error === "invalid-display-envelope"
                        ? "invalid-session-organization-import"
                        : result.error);
                }
                importedTags += 1;
            }

            for (const assignment of params.request.tagAssignments) {
                const visible = await canAccessSyncedSessionForOrganizationInTx(tx, {
                    accountId: params.accountId,
                    sessionId: assignment.sessionId,
                    authentication: params.authentication,
                });
                if (!visible) continue;
                const result = (await setSessionTagAssignmentsForSessionsInTx(tx, {
                    accountId: params.accountId,
                    sessionIds: [assignment.sessionId],
                    request: { tagIds: assignment.tagIds },
                    authentication: params.authentication,
                }))[0]!;
                if ("error" in result) {
                    failSessionOrganizationImport("invalid-session-organization-import");
                }
            }

            let importedOrderEntries = 0;
            for (const orderRequest of orderGroups.values()) {
                if (orderRequest.scopeKind === "pinned") {
                    const result = await reorderSessionPinsInTx(tx, {
                        accountId: params.accountId,
                        request: orderRequest,
                        authentication: params.authentication,
                    });
                    if ("error" in result) {
                        failSessionOrganizationImport("invalid-session-organization-import");
                    }
                    importedOrderEntries += result.orderEntries.length;
                } else {
                    const result = await insertMissingSessionOrganizationOrderInTx(tx, {
                        accountId: params.accountId,
                        request: orderRequest,
                        authentication: params.authentication,
                    });
                    if ("error" in result) {
                        failSessionOrganizationImport("invalid-session-organization-import");
                    }
                    importedOrderEntries += result.orderEntries.length;
                }
            }

            let importedLabels = 0;
            for (const label of params.request.labels) {
                const result = await upsertSessionOrganizationLabelInTx(tx, {
                    accountId: params.accountId,
                    request: label,
                });
                if ("error" in result) {
                    failSessionOrganizationImport(result.error === "invalid-display-envelope"
                        ? "invalid-session-organization-import"
                        : result.error);
                }
                importedLabels += 1;
            }

            return {
                imported: {
                    pins: importedPins,
                    folders: importedFolders,
                    tags: importedTags,
                    orderEntries: importedOrderEntries,
                    labels: importedLabels,
                },
            };
        }, { isolationLevel: "ReadCommitted" });
    } catch (error) {
        if (error instanceof SessionOrganizationImportKnownError) {
            return { error: error.code };
        }
        if (error instanceof SessionOrganizationFolderIdConflict) {
            return { error: "invalid-session-organization-import" };
        }
        throw error;
    }
}

type SetSessionPinResult = Readonly<{ pin: ReturnType<typeof mapSessionOrganizationPin> | null }>
    | { error: "session-pin-limit-exceeded"; limit: number }
    | { error: "session-not-found" };

const SESSION_PIN_SELECT = { sessionId: true, sortKey: true, pinnedAt: true, listPinned: true, railPinned: true } as const;

async function readSessionPinsInTx(tx: SessionOrganizationTx, accountId: string, sessionIds: readonly string[]) {
    const pins = new Map<string, SessionOrganizationPinRecord>();
    for (const chunk of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        const rows = await tx.sessionPin.findMany({ where: { accountId, sessionId: { in: [...chunk] } }, select: SESSION_PIN_SELECT });
        for (const row of rows) pins.set(row.sessionId, row);
    }
    return pins;
}

/**
 * Change only the requested personal membership of each listed Session, retaining shared pin
 * identity and order. Every Session gets its own result, in request order; a refused Session
 * never fails its siblings. One publication names every Session whose membership changed.
 */
export async function setSessionPinsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    request: SetSessionPinRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionPinResult[]> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    const surface = params.request.surface ?? "list";
    const flag = surface === "rail" ? "railPinned" : "listPinned";
    const membership = surface === "rail" ? { railPinned: params.request.pinned } : { listPinned: params.request.pinned };
    const inChunks = async (ids: readonly string[], write: (chunk: string[]) => Promise<unknown>) => {
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 3 })) await write([...chunk]);
    };
    if (!params.request.pinned) {
        const accessible = await readAccessibleOrganizationSessionIdsInTx(tx, params);
        const before = await readSessionPinsInTx(tx, params.accountId, params.sessionIds.filter(id => accessible.has(id)));
        // Update only this membership. The row write keeps the other surface intact, and
        // clearing a missing row must never recreate a saved choice.
        const cleared = [...before.values()].filter(row => row[flag]).map(row => row.sessionId);
        await inChunks(cleared, chunk => tx.sessionPin.updateMany({
            where: { accountId: params.accountId, sessionId: { in: chunk }, [flag]: true }, data: membership }));
        await inChunks(cleared, chunk => tx.sessionPin.deleteMany({
            where: { accountId: params.accountId, sessionId: { in: chunk }, listPinned: false, railPinned: false } }));
        const retained = cleared.length > 0 ? await readSessionPinsInTx(tx, params.accountId, cleared) : new Map<string, SessionOrganizationPinRecord>();
        const clearedIds = new Set(cleared);
        if (cleared.length > 0) {
            await markSessionOrganizationChanged(tx, { accountId: params.accountId, scope: "pins", sessionIds: cleared });
        }
        return params.sessionIds.map((sessionId): SetSessionPinResult => {
            if (!accessible.has(sessionId)) return { error: "session-not-found" };
            const row = clearedIds.has(sessionId) ? retained.get(sessionId) : before.get(sessionId);
            return { pin: row && (row.listPinned || row.railPinned) ? mapSessionOrganizationPin(row) : null };
        });
    }

    const visibleSessionWhere = await createVisibleUnarchivedOrganizationSessionWhere(tx, params.accountId, params.authentication);
    const visible = await readVisibleUnarchivedOrganizationSessionsInTx(tx, { ...params, visibleSessionWhere });
    const existing = await readSessionPinsInTx(tx, params.accountId, params.sessionIds.filter(id => visible.has(id)));
    let pinBudget: Readonly<{ pinnedCount: number; limit: number }> | undefined;
    const created: string[] = [];
    const updated: string[] = [];
    const outcomes = new Map<string, SetSessionPinResult>();
    for (const sessionId of params.sessionIds) {
        const row = existing.get(sessionId);
        if (!visible.has(sessionId)) outcomes.set(sessionId, { error: "session-not-found" });
        else if (row?.[flag]) outcomes.set(sessionId, { pin: mapSessionOrganizationPin(row) });
        else if (row) updated.push(sessionId);
        else {
            // Count retained pin rows plus new pins already admitted in this request.
            if (!pinBudget) {
                const pinnedCount = await countAccountPinsInTx(tx, params.accountId);
                const limit = await readSessionPinLimitInTx(tx, params.accountId);
                pinBudget = { pinnedCount, limit };
            }
            const budget: Readonly<{ pinnedCount: number; limit: number }> = pinBudget;
            if (budget.pinnedCount + created.length >= budget.limit) {
                outcomes.set(sessionId, { error: "session-pin-limit-exceeded", limit: budget.limit });
            } else created.push(sessionId);
        }
    }

    for (const chunk of portableQueryChunks({ values: created, bindingsPerValue: 9 })) {
        await tx.sessionPin.createMany({ data: chunk.map(sessionId => ({
            accountId: params.accountId,
            sessionId,
            sortKey: params.request.sortKey ?? null,
            listPinned: surface === "list",
            railPinned: surface === "rail",
        })) });
    }
    await inChunks(updated, chunk => tx.sessionPin.updateMany({ where: { accountId: params.accountId, sessionId: { in: chunk } }, data: membership }));
    const written = [...created, ...updated];
    if (written.length > 0) {
        const pins = await readSessionPinsInTx(tx, params.accountId, written);
        for (const sessionId of written) outcomes.set(sessionId, { pin: mapSessionOrganizationPin(pins.get(sessionId)!) });
        await markSessionOrganizationChanged(tx, { accountId: params.accountId, scope: "pins", sessionIds: written });
    }
    return params.sessionIds.map(sessionId => outcomes.get(sessionId)!);
}

export async function setSessionPin(params: Readonly<{
    accountId: string;
    sessionId: string;
    request: SetSessionPinRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionPinResult> {
    const [result] = await inTx(async (tx) => await setSessionPinsInTx(tx, { ...params, sessionIds: [params.sessionId] }),
        { isolationLevel: "ReadCommitted" });
    return result!;
}

async function markSessionAttentionStandingChangedInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    scope: "attentionStandings";
    sessionIds: readonly string[];
}>): Promise<void> {
    await markSessionOrganizationChanged(tx, params);
    afterTx(tx, () => scheduleAccountActivityBadgeRefresh({
        badgeAttentionChanged: true,
        accountIds: [params.accountId],
    }));
}

type SetSessionAttentionStandingResult = Readonly<{ standing: ReturnType<typeof mapSessionAttentionStanding> | null }>
    | { error: "session-not-found" | typeof SESSION_ATTENTION_CHANGED };

/**
 * Writes the account-scoped attention standing override for each listed Session, each with its
 * own result in request order; one Session's refusal never fails its siblings.
 *
 * Standing and reminder are independent mutations on one record. Scheduling snapshots the exact
 * prior standing override inside the row; removing the reminder restores it (or removes a
 * reminder-only row), so snoozing never changes the user's durable attention preference.
 *
 * Only a genuine change marks the organization scope and schedules the Account badge refresh.
 * Re-asserting the standing already stored, or clearing one that was never declared, returns the
 * current record without a write, so a repeated menu tap costs no checkpoint bump and no badge
 * push. The Sessions that did change share one publication and one badge refresh. The refresh
 * itself is `afterTx`-scheduled, so a rolled-back enclosing transaction never emits one.
 */
type StoredSessionAttentionStandingRow = Readonly<{
    sessionId: string;
    standing: boolean;
    remindAt: Date | null;
    standingBeforeReminder: boolean | null;
    updatedAt: Date;
}>;

const SESSION_ATTENTION_STANDING_SELECT = {
    sessionId: true,
    standing: true,
    remindAt: true,
    standingBeforeReminder: true,
    updatedAt: true,
} as const;

async function readSessionAttentionStandingsInTx(
    tx: SessionOrganizationTx,
    accountId: string,
    sessionIds: readonly string[],
): Promise<Map<string, StoredSessionAttentionStandingRow>> {
    const standings = new Map<string, StoredSessionAttentionStandingRow>();
    const uniqueIds = [...new Set(sessionIds)];
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        const rows = await tx.sessionAttentionStanding.findMany({
            where: { accountId, sessionId: { in: [...chunk] } },
            select: SESSION_ATTENTION_STANDING_SELECT,
        });
        for (const row of rows) standings.set(row.sessionId, row);
    }
    return standings;
}

export async function setSessionAttentionStandingsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    request: SetSessionAttentionStandingRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionAttentionStandingResult[]> {
    // Reminder read-state publication needs the full Session audience at entry.
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId, params.sessionIds);
    const inChunks = async (ids: readonly string[], write: (chunk: string[]) => Promise<unknown>) => {
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 5 })) {
            await write([...chunk]);
        }
    };
    const clears = params.request.standing === null || params.request.remindAt === null;
    if (clears) {
        const accessible = await readAccessibleOrganizationSessionIdsInTx(tx, params);
        const accessibleIds = [...new Set(params.sessionIds.filter((id) => accessible.has(id)))];
        const existing = await readSessionAttentionStandingsInTx(tx, params.accountId, accessibleIds);

        if (params.request.standing === null) {
            const toDelete = accessibleIds.filter((id) => existing.has(id));
            if (toDelete.length > 0) {
                await inChunks(toDelete, (chunk) => tx.sessionAttentionStanding.deleteMany({
                    where: { accountId: params.accountId, sessionId: { in: chunk } },
                }));
                await markSessionAttentionStandingChangedInTx(tx, {
                    accountId: params.accountId, scope: "attentionStandings", sessionIds: toDelete,
                });
            }
            return params.sessionIds.map((sessionId): SetSessionAttentionStandingResult => (
                accessible.has(sessionId) ? { standing: null } : { error: "session-not-found" }
            ));
        }

        // params.request.remindAt === null
        const toDelete: string[] = [];
        const toRestoreTrue: string[] = [];
        const toRestoreFalse: string[] = [];
        for (const sessionId of accessibleIds) {
            const row = existing.get(sessionId);
            if (!row || !row.remindAt) continue;
            if (row.standingBeforeReminder === null) toDelete.push(sessionId);
            else if (row.standingBeforeReminder) toRestoreTrue.push(sessionId);
            else toRestoreFalse.push(sessionId);
        }
        if (toDelete.length > 0) {
            await inChunks(toDelete, (chunk) => tx.sessionAttentionStanding.deleteMany({
                where: { accountId: params.accountId, sessionId: { in: chunk } },
            }));
        }
        if (toRestoreTrue.length > 0) {
            await inChunks(toRestoreTrue, (chunk) => tx.sessionAttentionStanding.updateMany({
                where: { accountId: params.accountId, sessionId: { in: chunk } },
                data: { standing: true, remindAt: null, standingBeforeReminder: null },
            }));
        }
        if (toRestoreFalse.length > 0) {
            await inChunks(toRestoreFalse, (chunk) => tx.sessionAttentionStanding.updateMany({
                where: { accountId: params.accountId, sessionId: { in: chunk } },
                data: { standing: false, remindAt: null, standingBeforeReminder: null },
            }));
        }
        const restoredIds = [...toRestoreTrue, ...toRestoreFalse];
        const restored = restoredIds.length > 0
            ? await readSessionAttentionStandingsInTx(tx, params.accountId, restoredIds)
            : new Map<string, StoredSessionAttentionStandingRow>();
        const deletedSet = new Set(toDelete);
        const changed = [...toDelete, ...restoredIds];
        if (changed.length > 0) {
            await markSessionAttentionStandingChangedInTx(tx, {
                accountId: params.accountId, scope: "attentionStandings", sessionIds: changed,
            });
        }
        return params.sessionIds.map((sessionId): SetSessionAttentionStandingResult => {
            if (!accessible.has(sessionId)) return { error: "session-not-found" };
            if (deletedSet.has(sessionId)) return { standing: null };
            const restoredRow = restored.get(sessionId);
            if (restoredRow) return { standing: mapSessionAttentionStanding(restoredRow) };
            const row = existing.get(sessionId);
            return { standing: row ? mapSessionAttentionStanding(row) : null };
        });
    }

    const visible = await readVisibleUnarchivedOrganizationSessionsInTx(tx, params);
    const eligibleIds: string[] = [];
    const seenEligible = new Set<string>();
    const errorOutcomes = new Map<string, SetSessionAttentionStandingResult>();
    for (const sessionId of params.sessionIds) {
        if (seenEligible.has(sessionId) || errorOutcomes.has(sessionId)) continue;
        const row = visible.get(sessionId);
        if (!row) {
            errorOutcomes.set(sessionId, { error: "session-not-found" });
            continue;
        }
        if (params.request.expectedAgentStateVersion !== undefined
            && row.agentStateVersion !== params.request.expectedAgentStateVersion) {
            errorOutcomes.set(sessionId, { error: SESSION_ATTENTION_CHANGED });
            continue;
        }
        seenEligible.add(sessionId);
        eligibleIds.push(sessionId);
    }

    const existing = eligibleIds.length > 0
        ? await readSessionAttentionStandingsInTx(tx, params.accountId, eligibleIds)
        : new Map<string, StoredSessionAttentionStandingRow>();

    if (typeof params.request.remindAt === "number") {
        const remindAtDate = new Date(params.request.remindAt);
        const toCreate: string[] = [];
        const toUpdateNull: string[] = [];
        const toUpdateTrue: string[] = [];
        const toUpdateFalse: string[] = [];
        const changed: string[] = [];
        const readOutcomes = await applyViewerMarkReadBatchInTx(tx, {
            accountId: params.accountId,
            sessionIds: eligibleIds,
            authentication: params.authentication,
        });
        for (const sessionId of eligibleIds) {
            // The read-state owner, rather than cursor-row existence, decides whether
            // this Account is currently tracked. An unfollowed collaborator may
            // retain an inert historical row; setting a reminder is still valid and
            // must not turn that row back into tracking.
            const read = readOutcomes.get(sessionId) ?? { ok: false as const, error: "forbidden" as const };
            if (!read.ok && read.error !== "session-not-tracked") {
                errorOutcomes.set(sessionId, { error: "session-not-found" });
                continue;
            }
            changed.push(sessionId);
            const row = existing.get(sessionId);
            if (!row) {
                toCreate.push(sessionId);
            } else {
                const nextBefore = row.remindAt ? row.standingBeforeReminder : row.standing;
                if (nextBefore === null) toUpdateNull.push(sessionId);
                else if (nextBefore) toUpdateTrue.push(sessionId);
                else toUpdateFalse.push(sessionId);
            }
        }
        for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 8 })) {
            await tx.sessionAttentionStanding.createMany({
                data: chunk.map((sessionId) => ({
                    accountId: params.accountId,
                    sessionId,
                    standing: false,
                    remindAt: remindAtDate,
                    standingBeforeReminder: null,
                })),
            });
        }
        if (toUpdateNull.length > 0) {
            await inChunks(toUpdateNull, (chunk) => tx.sessionAttentionStanding.updateMany({
                where: { accountId: params.accountId, sessionId: { in: chunk } },
                data: { remindAt: remindAtDate, standingBeforeReminder: null },
            }));
        }
        if (toUpdateTrue.length > 0) {
            await inChunks(toUpdateTrue, (chunk) => tx.sessionAttentionStanding.updateMany({
                where: { accountId: params.accountId, sessionId: { in: chunk } },
                data: { remindAt: remindAtDate, standingBeforeReminder: true },
            }));
        }
        if (toUpdateFalse.length > 0) {
            await inChunks(toUpdateFalse, (chunk) => tx.sessionAttentionStanding.updateMany({
                where: { accountId: params.accountId, sessionId: { in: chunk } },
                data: { remindAt: remindAtDate, standingBeforeReminder: false },
            }));
        }
        const written = changed.length > 0
            ? await readSessionAttentionStandingsInTx(tx, params.accountId, changed)
            : new Map<string, StoredSessionAttentionStandingRow>();
        if (changed.length > 0) {
            await markSessionAttentionStandingChangedInTx(tx, {
                accountId: params.accountId, scope: "attentionStandings", sessionIds: changed,
            });
        }
        return params.sessionIds.map((sessionId): SetSessionAttentionStandingResult => {
            const err = errorOutcomes.get(sessionId);
            if (err) return err;
            return { standing: mapSessionAttentionStanding(written.get(sessionId)!) };
        });
    }

    // typeof params.request.standing === "boolean"
    const targetStanding = params.request.standing!;
    const toCreate: string[] = [];
    const toUpdate: string[] = [];
    for (const sessionId of eligibleIds) {
        const row = existing.get(sessionId);
        if (row && row.remindAt === null && row.standing === targetStanding) continue;
        if (row) toUpdate.push(sessionId);
        else toCreate.push(sessionId);
    }
    for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 8 })) {
        await tx.sessionAttentionStanding.createMany({
            data: chunk.map((sessionId) => ({
                accountId: params.accountId,
                sessionId,
                standing: targetStanding,
                remindAt: null,
                standingBeforeReminder: null,
            })),
        });
    }
    if (toUpdate.length > 0) {
        await inChunks(toUpdate, (chunk) => tx.sessionAttentionStanding.updateMany({
            where: { accountId: params.accountId, sessionId: { in: chunk } },
            data: { standing: targetStanding, remindAt: null, standingBeforeReminder: null },
        }));
    }
    const changed = [...toCreate, ...toUpdate];
    const written = changed.length > 0
        ? await readSessionAttentionStandingsInTx(tx, params.accountId, changed)
        : new Map<string, StoredSessionAttentionStandingRow>();
    if (changed.length > 0) {
        await markSessionAttentionStandingChangedInTx(tx, {
            accountId: params.accountId, scope: "attentionStandings", sessionIds: changed,
        });
    }
    return params.sessionIds.map((sessionId): SetSessionAttentionStandingResult => {
        const err = errorOutcomes.get(sessionId);
        if (err) return err;
        const row = written.get(sessionId) ?? existing.get(sessionId)!;
        return { standing: mapSessionAttentionStanding(row) };
    });
}

export async function setSessionAttentionStandingInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionId: string;
    request: SetSessionAttentionStandingRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionAttentionStandingResult> {
    const [result] = await setSessionAttentionStandingsInTx(tx, { ...params, sessionIds: [params.sessionId] });
    return result!;
}

export async function setSessionAttentionStanding(params: Readonly<{
    accountId: string;
    sessionId: string;
    request: SetSessionAttentionStandingRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionAttentionStandingResult> {
    return await inTx(async (tx) => await setSessionAttentionStandingInTx(tx, params), { isolationLevel: "ReadCommitted" });
}

type SetSessionAppearanceResult = SetSessionAppearanceResponse | {
    error: "session-not-found" | "invalid-display-envelope" | "session-appearance-limit-exceeded";
};

/** Store a personal appearance through the existing Account aggregate admission and change owner. */
export async function setSessionAppearanceInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionId: string;
    request: SetSessionAppearanceRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionAppearanceResult> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    if (params.request.display === null) {
        if (!await canAccessSyncedSessionForOrganizationInTx(tx, params)) return { error: "session-not-found" };
        const deleted = await tx.sessionAppearance.deleteMany({ where: { accountId: params.accountId, sessionId: params.sessionId } });
        if (deleted.count === 0) return { appearance: null };
        await markSessionOrganizationChanged(tx, {
            accountId: params.accountId, scope: "sessionAppearances", sessionIds: [params.sessionId],
        });
        return { appearance: null };
    }
    // One access resolution serves both the target check and the appearance-limit count.
    const visibleSessionWhere = await createVisibleUnarchivedOrganizationSessionWhere(tx, params.accountId, params.authentication);
    if (!await readVisibleUnarchivedSessionForOrganizationInTx(tx, { ...params, visibleSessionWhere })) return { error: "session-not-found" };
    if (!await isSessionOrganizationDisplayEnvelopeAllowedForAccount({ tx, accountId: params.accountId, display: params.request.display })) {
        return { error: "invalid-display-envelope" };
    }
    const existing = await tx.sessionAppearance.findUnique({
        where: { accountId_sessionId: { accountId: params.accountId, sessionId: params.sessionId } },
        select: { sessionId: true, displayDbValue: true, updatedAt: true },
    });
    const displayDbValue = serializeSessionOrganizationDisplayEnvelope(params.request.display)!;
    if (existing?.displayDbValue === displayDbValue) return { appearance: mapSessionAppearance(existing) };
    if (!existing) {
        const count = await tx.sessionAppearance.count({
            where: {
                accountId: params.accountId,
                session: visibleSessionWhere,
            },
        });
        if (count >= SESSION_ORGANIZATION_MAX_SESSION_APPEARANCES) {
            return { error: "session-appearance-limit-exceeded" };
        }
    }
    const appearance = await tx.sessionAppearance.upsert({
        where: { accountId_sessionId: { accountId: params.accountId, sessionId: params.sessionId } },
        create: { accountId: params.accountId, sessionId: params.sessionId, displayDbValue },
        update: { displayDbValue },
        select: { sessionId: true, displayDbValue: true, updatedAt: true },
    });
    await markSessionOrganizationChanged(tx, {
        accountId: params.accountId, scope: "sessionAppearances", sessionIds: [params.sessionId],
    });
    return { appearance: mapSessionAppearance(appearance) };
}

export async function setSessionAppearance(params: Readonly<{
    accountId: string;
    sessionId: string;
    request: SetSessionAppearanceRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionAppearanceResult> {
    return await inTx(tx => setSessionAppearanceInTx(tx, params), { isolationLevel: "ReadCommitted" });
}

// Account organization admission keeps the verified Folder set stable through these writes.
async function updateSessionOrganizationFolderSortKeysInTx(
    tx: SessionOrganizationTx,
    accountId: string,
    repairs: NonNullable<SessionOrganizationFolderWriteRequest["sortKeyRepairs"]>,
    updatedAt: Date,
): Promise<void> {
    const { sql, identifier } = storageSql();
    const idCol = identifier("id");
    const sortKeyCol = identifier("sortKey");
    for (const chunk of portableQueryChunks({ values: repairs, bindingsPerValue: 3, fixedBindings: 2 })) {
        const cases = sql.join(chunk.map(({ folderId, sortKey }) => sql.sql`WHEN ${folderId} THEN ${sortKey}`), " ");
        const ids = sql.join(chunk.map(({ folderId }) => sql.sql`${folderId}`));
        await tx.$executeRaw(sql.sql`
            UPDATE ${identifier("SessionOrganizationFolder")}
            SET ${sortKeyCol} = CASE ${idCol} ${cases} ELSE ${sortKeyCol} END,
                ${identifier("updatedAt")} = ${updatedAt}
            WHERE ${identifier("accountId")} = ${accountId} AND ${idCol} IN (${ids})
        `);
    }
}

type UpsertSessionOrganizationFolderResult = Readonly<{ folder: ReturnType<typeof mapSessionOrganizationFolder> }>
    | { error: "invalid-parent-folder" | "invalid-display-envelope" | "invalid-session-organization-folder" | "session-organization-folder-limit-exceeded" };

export async function upsertSessionOrganizationFolderInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    request: SessionOrganizationFolderWriteRequest;
}>): Promise<UpsertSessionOrganizationFolderResult> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    if (!await isSessionOrganizationDisplayEnvelopeAllowedForAccount({
        tx,
        accountId: params.accountId,
        display: params.request.display,
    })) {
        return { error: "invalid-display-envelope" };
    }

    const parent = await resolveActiveSessionOrganizationParentFolder({
        tx,
        accountId: params.accountId,
        parentFolderId: params.request.parentFolderId,
        parentFolderKey: params.request.parentFolderKey,
    });
    if (parent && "error" in parent) {
        return parent;
    }

    const folderHash = hashSessionOrganizationKey(params.request.folderKey);
    const existingRows = await tx.sessionOrganizationFolder.findMany({
        where: { accountId: params.accountId, folderHash },
        select: { id: true, folderKey: true, parentKey: true, archivedAt: true },
    });
    for (const row of existingRows) {
        if (row.folderKey !== params.request.folderKey) {
            throw new Error("session organization folder hash collision");
        }
    }
    const existingFolder = existingRows.find((row) => row.archivedAt === null) ?? null;
    const validParentChange = await validateSessionOrganizationFolderParentChange({
        tx,
        accountId: params.accountId,
        folderKey: params.request.folderKey,
        parentFolderKey: params.request.parentFolderKey,
        existingFolder,
        parentFolder: parent,
    });
    if (!validParentChange) {
        return { error: "invalid-parent-folder" };
    }

    const repairs = params.request.sortKeyRepairs;
    const repairedFolderIds = repairs?.map(repair => repair.folderId) ?? [];
    if (repairs) {
        const siblings = await findActiveSessionOrganizationFoldersById({ tx, accountId: params.accountId, folderIds: repairedFolderIds });
        if (!existingFolder || existingFolder.id !== params.request.folderId || siblings.length !== repairedFolderIds.length) {
            return { error: "invalid-session-organization-folder" };
        }
        const otherParentKeys = [existingFolder, ...siblings]
            .map(folder => folder.parentKey)
            .filter(parentKey => parentKey !== params.request.parentFolderKey);
        // The folder tree projects a retained row with a missing parent at the root.
        if (otherParentKeys.length > 0 && (params.request.parentFolderKey !== null
            || (await findActiveSessionOrganizationFoldersByKey({
                tx,
                accountId: params.accountId,
                folderKeys: otherParentKeys.filter(parentKey => parentKey !== null),
            })).size > 0)) {
            return { error: "invalid-session-organization-folder" };
        }
    }

    const parentHash = params.request.parentFolderKey
        ? hashSessionOrganizationKey(params.request.parentFolderKey)
        : null;
    if (!existingRows.some((row) => row.archivedAt === null)) {
        const activeFolderCount = await tx.sessionOrganizationFolder.count({
            where: { accountId: params.accountId, archivedAt: null },
        });
        if (activeFolderCount >= SESSION_ORGANIZATION_MAX_FOLDERS) {
            return { error: "session-organization-folder-limit-exceeded" };
        }
    }

    const displayDbValue = serializeSessionOrganizationDisplayEnvelope(params.request.display);
    const createData = {
        ...(params.request.folderId ? { id: params.request.folderId } : {}),
        accountId: params.accountId,
        folderKey: params.request.folderKey,
        folderHash,
        parentKey: params.request.parentFolderKey,
        parentHash,
        sortKey: params.request.sortKey,
        displayDbValue,
    };
    const folder = await tx.sessionOrganizationFolder.upsert({
        where: { accountId_folderHash: { accountId: params.accountId, folderHash } },
        create: createData,
        update: {
            folderKey: params.request.folderKey,
            parentKey: params.request.parentFolderKey,
            parentHash,
            sortKey: params.request.sortKey,
            displayDbValue,
            archivedAt: null,
        },
        select: {
            id: true,
            folderKey: true,
            parentKey: true,
            sortKey: true,
            displayDbValue: true,
            archivedAt: true,
            createdAt: true,
            updatedAt: true,
        },
    }).catch((error: unknown) => {
        if (params.request.folderId) {
            const constraint = readPrismaUniqueConstraint(error);
            if (constraint && (constraint.index === "SessionOrganizationFolder_pkey"
                || constraint.index === "PRIMARY"
                || (constraint.fields?.length === 1 && constraint.fields[0] === "id"))) {
                throw new SessionOrganizationFolderIdConflict("Folder id is already in use");
            }
        }
        throw error;
    });

    if (repairs) await updateSessionOrganizationFolderSortKeysInTx(tx, params.accountId, repairs, folder.updatedAt);
    await markSessionOrganizationChanged(tx, {
        accountId: params.accountId,
        scope: "folders",
        folderIds: [folder.id, ...repairedFolderIds],
    });

    return { folder: mapSessionOrganizationFolder(folder, parent?.id ?? null) };
}

export async function upsertSessionOrganizationFolder(params: Readonly<{
    accountId: string;
    request: SessionOrganizationFolderWriteRequest;
}>): Promise<UpsertSessionOrganizationFolderResult> {
    try {
        return await inTx(tx => upsertSessionOrganizationFolderInTx(tx, params), { isolationLevel: "ReadCommitted" });
    } catch (error) {
        if (error instanceof SessionOrganizationFolderIdConflict) {
            return { error: "invalid-session-organization-folder" };
        }
        throw error;
    }
}

/** Archive one folder, moving its direct children and own assignments to its parent. */
export async function deleteSessionOrganizationFolder(params: Readonly<{
    accountId: string;
    request: DeleteSessionOrganizationFolderRequest;
}>) {
    return await inTx(async (tx) => {
        // Exclude admitted births before reading the folder and its assignments.
        // Birth placement can then use current reads without certifying cursor writes.
        await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
        const folders = await tx.sessionOrganizationFolder.findMany({
            where: { accountId: params.accountId, id: params.request.folderId, archivedAt: null },
            select: { id: true, folderKey: true, parentKey: true },
        });
        const folder = folders.find((candidate) => candidate.id === params.request.folderId) ?? null;
        if (!folder) {
            return {
                deletedFolderIds: [],
                assignmentTargetFolderId: null,
                affectedAssignmentCount: 0,
            };
        }

        const relatedFolders = await tx.sessionOrganizationFolder.findMany({
            where: { accountId: params.accountId, archivedAt: null, OR: [
                { parentHash: hashSessionOrganizationKey(folder.folderKey) },
                ...(folder.parentKey === null ? [] : [{ folderHash: hashSessionOrganizationKey(folder.parentKey) }]),
            ] },
            select: { id: true, folderKey: true, parentKey: true },
        });
        const parent = folder.parentKey === null ? null
            : relatedFolders.find((candidate) => candidate.folderKey === folder.parentKey) ?? null;
        const children = relatedFolders.filter((candidate) => candidate.parentKey === folder.folderKey);
        const deletedFolderIds = [folder.id];
        const archivedAt = new Date();
        await tx.sessionOrganizationFolder.updateMany({
            where: { accountId: params.accountId, id: folder.id },
            data: { archivedAt },
        });
        if (children.length > 0) {
            await tx.sessionOrganizationFolder.updateMany({
                where: { accountId: params.accountId, archivedAt: null, parentHash: hashSessionOrganizationKey(folder.folderKey) },
                data: { parentKey: parent?.folderKey ?? null, parentHash: parent ? hashSessionOrganizationKey(parent.folderKey) : null },
            });
        }

        const assignmentTargetFolderId = parent?.id ?? null;
        const writeResult = assignmentTargetFolderId === null
            ? await tx.sessionFolderAssignment.deleteMany({
                where: { accountId: params.accountId, folderId: folder.id },
            })
            : await tx.sessionFolderAssignment.updateMany({
                where: { accountId: params.accountId, folderId: folder.id },
                data: { folderId: assignmentTargetFolderId },
            });
        const entityAssignmentWhere = { accountId: params.accountId, folderId: folder.id };
        const entityWrites = assignmentTargetFolderId === null
            ? await tx.organizationFolderAssignment.deleteMany({ where: entityAssignmentWhere })
            : await tx.organizationFolderAssignment.updateMany({ where: entityAssignmentWhere, data: { folderId: assignmentTargetFolderId } });

        await markSessionOrganizationFolderDeleteChanged(tx, {
            accountId: params.accountId,
            folderIds: [folder.id, ...children.map(child => child.id)],
            deletedFolderIds,
            ...(writeResult.count > 0 ? { movedAssignmentsTo: assignmentTargetFolderId } : {}),
        });

        return {
            deletedFolderIds,
            assignmentTargetFolderId,
            affectedAssignmentCount: writeResult.count + entityWrites.count,
        };
    }, { isolationLevel: "ReadCommitted" });
}

type SetSessionFolderAssignmentResult = Readonly<{ sessionId: string; folderId: string | null }>
    | { error: "invalid-folder" | "session-not-found" };

/** Place each listed Session in one active folder (or none), each with its own result in request order. */
export async function setSessionFolderAssignmentsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    folderId: string | null;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionFolderAssignmentResult[]> {
    const { accountId, folderId } = params;
    await acquireSessionOrganizationMutationAdmissionInTx(tx, accountId, params.sessionIds);
    const accessible = await readAccessibleOrganizationSessionIdsInTx(tx, params);
    const folderValid = folderId === null || (await findActiveSessionOrganizationFoldersById({
        tx,
        accountId,
        folderIds: [folderId],
    })).length === 1;
    const assigned = folderValid ? params.sessionIds.filter(id => accessible.has(id)) : [];
    const chunks = (values: readonly string[]) => portableQueryChunks({ values, bindingsPerValue: 1, fixedBindings: 4 });
    const existing = new Map<string, string>();
    for (const chunk of chunks(assigned)) {
        const rows = await tx.sessionFolderAssignment.findMany({
            where: { accountId, sessionId: { in: [...chunk] } }, select: { sessionId: true, folderId: true },
        });
        for (const row of rows) existing.set(row.sessionId, row.folderId);
    }
    const changed = assigned.filter(sessionId => (existing.get(sessionId) ?? null) !== folderId);

    if (folderId === null) {
        for (const chunk of chunks(changed)) {
            await tx.sessionFolderAssignment.deleteMany({ where: { accountId, sessionId: { in: [...chunk] } } });
        }
    } else {
        for (const chunk of chunks(changed.filter(id => existing.has(id)))) {
            await tx.sessionFolderAssignment.updateMany({
                where: { accountId, sessionId: { in: [...chunk] } }, data: { folderId },
            });
        }
        for (const chunk of portableQueryChunks({ values: changed.filter(id => !existing.has(id)), bindingsPerValue: 6 })) {
            await tx.sessionFolderAssignment.createMany({ data: chunk.map(sessionId => ({ accountId, sessionId, folderId })) });
        }
    }

    await markSessionFolderAssignmentChanged(tx, { accountId, sessionIds: changed, folderId });

    return params.sessionIds.map((sessionId): SetSessionFolderAssignmentResult => {
        if (!accessible.has(sessionId)) return { error: "session-not-found" };
        if (!folderValid) return { error: "invalid-folder" };
        return { sessionId, folderId };
    });
}

export async function setSessionFolderAssignment(params: Readonly<{
    accountId: string;
    sessionId: string;
    folderId: string | null;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionFolderAssignmentResult> {
    const [result] = await inTx(async (tx) =>
        await setSessionFolderAssignmentsInTx(tx, { ...params, sessionIds: [params.sessionId] }),
        { isolationLevel: "ReadCommitted" });
    return result!;
}

/**
 * Who may file a saved Workflow in their Folder tree. A Workflow is no Session, so a scoped
 * credential's Session or Machine grant cannot admit it: the person's own Account or CLI
 * credential, or a signed Action admission acting for its requester (ORCH-RUNTIME 12-20 #3).
 * The batch route and the Plain Action executor both consume this one decision.
 */
export function isWorkflowFolderFilingAdmitted(request: Readonly<{
    authTokenKind?: unknown;
    externalActionExecutionAuthorized?: unknown;
}>): boolean {
    return request.externalActionExecutionAuthorized === true || isPresentUserAuthTokenKind(request.authTokenKind);
}

type SetWorkflowFolderAssignmentResult = Readonly<{ entityKind: 'workflow'; entityId: string; folderId: string | null; previousFolderId: string | null }>
    | Readonly<{ error: 'workflow-not-found' | 'invalid-folder' }>;

/**
 * Move each listed readable saved Workflow in the viewer's existing Account folder hierarchy.
 * Each Workflow keeps its own change row, so a later Session-only edit never replaces it.
 */
export async function setWorkflowFolderAssignmentsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    entityIds: readonly string[];
    folderId: string | null;
}>): Promise<SetWorkflowFolderAssignmentResult[]> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    const folderValid = params.folderId === null || (await findActiveSessionOrganizationFoldersById({
        tx, accountId: params.accountId, folderIds: [params.folderId],
    })).length === 1;
    const workflows = new Set<string>();
    for (const chunk of portableQueryChunks({ values: params.entityIds, bindingsPerValue: 1,
        fixedBindings: getArtifactTeamResourceStoredKindsV1().workflows.length + 2 })) {
        const rows = await tx.artifact.findMany({
            where: { id: { in: [...chunk] }, kind: { in: getArtifactTeamResourceStoredKindsV1().workflows } },
            select: { id: true },
        });
        for (const row of rows) workflows.add(row.id);
    }
    const readableWorkflows = workflows.size > 0
        ? await resolveArtifactAccessBatchInTx(tx, { actorAccountId: params.accountId, artifactIds: [...workflows] })
        : new Map();
    const readableIds = folderValid
        ? [...new Set(params.entityIds.filter((entityId) => readableWorkflows.has(entityId)))]
        : [];
    const existingFolderByEntityId = new Map<string, string>();
    for (const chunk of portableQueryChunks({ values: readableIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const rows = await tx.organizationFolderAssignment.findMany({
            where: { accountId: params.accountId, entityKind: 'workflow', entityId: { in: [...chunk] } },
            select: { entityId: true, folderId: true },
        });
        for (const row of rows) existingFolderByEntityId.set(row.entityId, row.folderId);
    }

    const toDelete: string[] = [];
    const toUpdate: string[] = [];
    const toCreate: string[] = [];
    const changedIds: string[] = [];
    const effectiveFolderByEntityId = new Map<string, string | null>(existingFolderByEntityId);
    const results: SetWorkflowFolderAssignmentResult[] = [];
    for (const entityId of params.entityIds) {
        if (!readableWorkflows.has(entityId)) {
            results.push({ error: 'workflow-not-found' });
            continue;
        }
        if (!folderValid) {
            results.push({ error: 'invalid-folder' });
            continue;
        }
        const previousFolderId = effectiveFolderByEntityId.get(entityId) ?? null;
        if (previousFolderId !== params.folderId) {
            if (params.folderId === null) {
                toDelete.push(entityId);
            } else if (previousFolderId !== null) {
                toUpdate.push(entityId);
            } else {
                toCreate.push(entityId);
            }
            changedIds.push(entityId);
            effectiveFolderByEntityId.set(entityId, params.folderId);
        }
        results.push({ entityKind: 'workflow', entityId, folderId: params.folderId, previousFolderId });
    }

    if (toDelete.length > 0) {
        for (const chunk of portableQueryChunks({ values: toDelete, bindingsPerValue: 1, fixedBindings: 4 })) {
            await tx.organizationFolderAssignment.deleteMany({
                where: { accountId: params.accountId, entityKind: 'workflow', entityId: { in: [...chunk] } },
            });
        }
    }
    if (toUpdate.length > 0 && params.folderId !== null) {
        for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 1, fixedBindings: 5 })) {
            await tx.organizationFolderAssignment.updateMany({
                where: { accountId: params.accountId, entityKind: 'workflow', entityId: { in: [...chunk] } },
                data: { folderId: params.folderId },
            });
        }
    }
    if (toCreate.length > 0 && params.folderId !== null) {
        for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 4 })) {
            await tx.organizationFolderAssignment.createMany({
                data: chunk.map((entityId) => ({
                    accountId: params.accountId,
                    entityKind: 'workflow',
                    entityId,
                    folderId: params.folderId!,
                })),
            });
        }
    }
    if (changedIds.length > 0) {
        await bumpSessionOrganizationCheckpoint(tx, params.accountId);
        for (const entityId of changedIds) {
            await markSessionOrganizationChanged(tx, {
                accountId: params.accountId,
                scope: 'folderAssignments',
                resourceIds: [entityId],
                skipCheckpointBump: true,
            });
        }
    }
    return results;
}

/** Move one readable saved Workflow in the viewer's existing Account folder hierarchy. */
export async function setWorkflowFolderAssignment(params: Readonly<{
    accountId: string;
    entityId: string;
    folderId: string | null;
}>): Promise<SetWorkflowFolderAssignmentResult> {
    const [result] = await inTx(async tx => await setWorkflowFolderAssignmentsInTx(tx, { ...params, entityIds: [params.entityId] }),
        { isolationLevel: 'ReadCommitted' });
    return result!;
}

/** The named tags that are this Account's and not archived. */
async function readActiveSessionOrganizationTagIdsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    tagIds: readonly string[];
}>): Promise<ReadonlySet<string>> {
    const active = new Set<string>();
    for (const chunk of portableQueryChunks({ values: [...new Set(params.tagIds)], bindingsPerValue: 1, fixedBindings: 4 })) {
        const rows = await tx.sessionOrganizationTag.findMany({
            where: { accountId: params.accountId, id: { in: [...chunk] }, archivedAt: null }, select: { id: true } });
        for (const row of rows) active.add(row.id);
    }
    return active;
}

async function validateSessionOrganizationTagIdsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    tagIds: readonly string[];
}>): Promise<string[] | null> {
    const uniqueTagIds = Array.from(new Set(params.tagIds));
    const active = uniqueTagIds.length > 0 ? await readActiveSessionOrganizationTagIdsInTx(tx, params) : new Set<string>();
    return uniqueTagIds.every(tagId => active.has(tagId)) ? uniqueTagIds : null;
}

/**
 * Applies initial placement for a Session the caller just inserted for this
 * Account in the same transaction. The new row has no prior assignments.
 * Callers must turn a placement error into a rollback of the Session birth.
 */
export async function applySessionCreationPlacementInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionId: string;
    folderId: string | null;
    tagIds: readonly string[];
}>): Promise<Readonly<{ folderId: string | null; tagIds: string[] }> | {
    error: "invalid-folder" | "invalid-session-tags";
}> {
    if (params.folderId !== null) {
        const targetFolder = await findActiveSessionOrganizationFoldersById({
            tx,
            accountId: params.accountId,
            folderIds: [params.folderId],
        });
        if (targetFolder.length !== 1) {
            return { error: "invalid-folder" };
        }
    }
    if (!await validateSessionOrganizationTagIdsInTx(tx, {
        accountId: params.accountId,
        tagIds: params.tagIds,
    })) {
        return { error: "invalid-session-tags" };
    }

    if (params.folderId !== null) {
        await tx.sessionFolderAssignment.create({
            data: { accountId: params.accountId, sessionId: params.sessionId, folderId: params.folderId },
        });
        await markSessionFolderAssignmentChanged(tx, {
            accountId: params.accountId,
            sessionIds: [params.sessionId],
            folderId: params.folderId,
        });
    }
    if (params.tagIds.length > 0) {
        const assignmentRows = params.tagIds.map((tagId) => ({
            accountId: params.accountId,
            sessionId: params.sessionId,
            tagId,
        }));
        for (const batch of portableQueryChunks({ values: assignmentRows, bindingsPerValue: 6, fixedBindings: 1 })) {
            await tx.sessionTagAssignment.createMany({ data: [...batch] });
        }
        await markSessionOrganizationChanged(tx, {
            accountId: params.accountId,
            scope: "tagAssignments",
            sessionIds: [params.sessionId],
            tagIds: [...params.tagIds],
            skipCheckpointBump: params.folderId !== null,
        });
    }
    return { folderId: params.folderId, tagIds: [...params.tagIds] };
}

/**
 * Returns the queryable organization projection for a Session create/load
 * response. It is deliberately a snapshot, not creation correspondence:
 * later ordinary organization edits remain visible and are never reverted by
 * a create-key retry.
 */
export async function readSessionOrganizationPlacementInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionId: string;
}>): Promise<Readonly<{ folderId: string | null; tagIds: string[] }>> {
    const folder = await tx.sessionFolderAssignment.findUnique({
        where: {
            accountId_sessionId: {
                accountId: params.accountId,
                sessionId: params.sessionId,
            },
        },
        select: { folderId: true },
    });
    const tags = await tx.sessionTagAssignment.findMany({
        where: {
            accountId: params.accountId,
            sessionId: params.sessionId,
        },
        select: { tagId: true },
        orderBy: { tagId: "asc" },
    });
    return {
        folderId: folder?.folderId ?? null,
        tagIds: tags.map((tag) => tag.tagId),
    };
}

export async function moveSessionFolderAssignments(params: Readonly<{
    accountId: string;
    fromFolderIds: readonly string[];
    toFolderId: string | null;
    authentication: SessionAccessAuthentication;
}>): Promise<MoveSessionFolderAssignmentsResponse | { error: "invalid-folder" }> {
    return await inTx(async (tx) => {
        await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
        if (params.toFolderId !== null) {
            const targetFolder = await findActiveSessionOrganizationFoldersById({
                tx,
                accountId: params.accountId,
                folderIds: [params.toFolderId],
            });
            if (targetFolder.length !== 1) {
                return { error: "invalid-folder" };
            }
        }

        const where = {
            accountId: params.accountId,
            folderId: { in: [...params.fromFolderIds] },
            session: await buildSessionAccessWhere({
                tx,
                accountId: params.accountId,
                capability: "readTranscript",
                mode: "effective_access_v1",
                authentication: params.authentication,
            }),
        };
        const assignments = await tx.sessionFolderAssignment.findMany({
            where,
            orderBy: [{ folderId: "asc" }, { sessionId: "asc" }],
            select: {
                sessionId: true,
                folderId: true,
            },
        }) as SessionFolderAssignmentRecord[];

        const writeResult = params.toFolderId === null
            ? await tx.sessionFolderAssignment.deleteMany({ where })
            : await tx.sessionFolderAssignment.updateMany({
                where,
                data: { folderId: params.toFolderId },
            });

        await markBulkSessionFolderAssignmentsChanged(tx, {
            accountId: params.accountId,
            folderIds: params.fromFolderIds,
            toFolderId: params.toFolderId,
        });

        return {
            assignments,
            affectedCount: writeResult.count,
            toFolderId: params.toFolderId,
        };
    }, { isolationLevel: "ReadCommitted" });
}

export async function upsertSessionOrganizationTagInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    request: CreateOrUpdateSessionOrganizationTagRequest;
}>): Promise<Readonly<{ tag: ReturnType<typeof mapSessionOrganizationTag> }> | { error: "invalid-display-envelope" | "session-organization-tag-limit-exceeded" }> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    if (!await isSessionOrganizationDisplayEnvelopeAllowedForAccount({
        tx,
        accountId: params.accountId,
        display: params.request.display,
    })) {
        return { error: "invalid-display-envelope" };
    }

    const tagHash = hashSessionOrganizationKey(params.request.tagKey);
    const existingRows = await tx.sessionOrganizationTag.findMany({
        where: { accountId: params.accountId, tagHash },
        select: { id: true, tagKey: true, archivedAt: true },
    });
    for (const row of existingRows) {
        if (row.tagKey !== params.request.tagKey) {
            throw new Error("session organization tag hash collision");
        }
    }
    if (!existingRows.some((row) => row.archivedAt === null)) {
        const activeTagCount = await tx.sessionOrganizationTag.count({
            where: { accountId: params.accountId, archivedAt: null },
        });
        if (activeTagCount >= SESSION_ORGANIZATION_MAX_TAGS) {
            return { error: "session-organization-tag-limit-exceeded" };
        }
    }

    const displayDbValue = serializeSessionOrganizationDisplayEnvelope(params.request.display);
    const tag = await tx.sessionOrganizationTag.upsert({
        where: { accountId_tagHash: { accountId: params.accountId, tagHash } },
        create: {
            ...(params.request.tagId ? { id: params.request.tagId } : {}),
            accountId: params.accountId,
            tagKey: params.request.tagKey,
            tagHash,
            sortKey: params.request.sortKey,
            displayDbValue,
        },
        update: {
            tagKey: params.request.tagKey,
            sortKey: params.request.sortKey,
            displayDbValue,
            archivedAt: null,
        },
        select: {
            id: true,
            tagKey: true,
            sortKey: true,
            displayDbValue: true,
            archivedAt: true,
            createdAt: true,
            updatedAt: true,
        },
    });

    await markSessionOrganizationChanged(tx, {
        accountId: params.accountId,
        scope: "tags",
        tagIds: [tag.id],
    });

    return { tag: mapSessionOrganizationTag(tag) };
}

export async function upsertSessionOrganizationTag(params: Readonly<{
    accountId: string;
    request: CreateOrUpdateSessionOrganizationTagRequest;
}>): Promise<Readonly<{ tag: ReturnType<typeof mapSessionOrganizationTag> }> | { error: "invalid-display-envelope" | "session-organization-tag-limit-exceeded" }> {
    return await inTx(async (tx) => await upsertSessionOrganizationTagInTx(tx, params), { isolationLevel: "ReadCommitted" });
}

export async function deleteSessionOrganizationTag(params: Readonly<{
    accountId: string;
    request: DeleteSessionOrganizationTagRequest;
}>) {
    return await inTx(async (tx) => {
        // The same admission as Folder deletion covers birth's active-tag check
        // through assignment commit, including assignments absent at delete entry.
        await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
        const removedAssignments = await tx.sessionTagAssignment.deleteMany({
            where: { accountId: params.accountId, tagId: params.request.tagId },
        });
        await tx.sessionOrganizationTag.updateMany({
            where: { accountId: params.accountId, id: params.request.tagId },
            data: { archivedAt: new Date() },
        });

        await markSessionOrganizationChanged(tx, {
            accountId: params.accountId,
            scope: "tags",
            tagIds: [params.request.tagId],
            deletedTagIds: [params.request.tagId],
        });
        if (removedAssignments.count > 0) {
            await markSessionOrganizationChanged(tx, {
                accountId: params.accountId,
                scope: "tagAssignments",
                tagIds: [params.request.tagId],
            });
        }

        return {
            tagId: params.request.tagId,
            removedAssignmentCount: removedAssignments.count,
        };
    }, { isolationLevel: "ReadCommitted" });
}

type SetSessionTagAssignmentsResult = Readonly<{ sessionId: string; tagIds: string[] }> | { error: "invalid-session-tags" | "session-not-found" };

export async function setSessionTagAssignments(params: Readonly<{
    accountId: string;
    sessionId: string;
    request: MutateSessionTagAssignmentsRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionTagAssignmentsResult> {
    const [result] = await inTx(async (tx) => await setSessionTagAssignmentsForSessionsInTx(tx, { ...params, sessionIds: [params.sessionId] }),
        { isolationLevel: "ReadCommitted" });
    return result!;
}

/**
 * Replace or patch the tag set of each listed Session, each with its own result in request
 * order. A patch applies to that Session's own current tags, so one Session's archived tag
 * refuses only that Session. One publication names every rewritten Session.
 */
export async function setSessionTagAssignmentsForSessionsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    request: MutateSessionTagAssignmentsRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<SetSessionTagAssignmentsResult[]> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    const accessible = await readAccessibleOrganizationSessionIdsInTx(tx, params);
    const request = params.request;
    const candidates = params.sessionIds.filter(id => accessible.has(id));
    const chunks = (values: readonly string[]) => portableQueryChunks({ values, bindingsPerValue: 1, fixedBindings: 3 });
    // The existing Account mutation admission serializes this read/modify/write with other tag writes.
    const current = new Map<string, string[]>();
    if (!('tagIds' in request)) {
        for (const chunk of chunks(candidates)) {
            const rows = await tx.sessionTagAssignment.findMany({
                where: { accountId: params.accountId, sessionId: { in: [...chunk] } }, select: { sessionId: true, tagId: true } });
            for (const row of rows) {
                let list = current.get(row.sessionId);
                if (!list) {
                    list = [];
                    current.set(row.sessionId, list);
                }
                list.push(row.tagId);
            }
        }
    }
    const removeTagIdSet = 'tagIds' in request ? null : new Set(request.removeTagIds);
    const nextIdsFor = (sessionId: string) => 'tagIds' in request ? request.tagIds : [
        ...(current.get(sessionId) ?? []).filter(id => !removeTagIdSet!.has(id)), ...request.addTagIds,
    ];
    const checkedIdsFor = (sessionId: string) => 'tagIds' in request ? nextIdsFor(sessionId) : [...nextIdsFor(sessionId), ...request.removeTagIds];
    const activeTagIds = await readActiveSessionOrganizationTagIdsInTx(tx, {
        accountId: params.accountId, tagIds: candidates.flatMap(checkedIdsFor),
    });
    const written = candidates.filter(sessionId => checkedIdsFor(sessionId).every(tagId => activeTagIds.has(tagId)));
    const writtenTagIds = new Map(written.map(sessionId => [
        sessionId,
        [...new Set(nextIdsFor(sessionId))].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
    ] as const));

    for (const chunk of chunks(written)) {
        await tx.sessionTagAssignment.deleteMany({ where: { accountId: params.accountId, sessionId: { in: [...chunk] } } });
    }
    const rows = written.flatMap(sessionId => writtenTagIds.get(sessionId)!.map(tagId => ({ accountId: params.accountId, sessionId, tagId })));
    for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 5 })) {
        await tx.sessionTagAssignment.createMany({ data: [...chunk] });
    }
    const assignments = writtenTagIds;

    if (written.length > 0) {
        await markSessionOrganizationChanged(tx, {
            accountId: params.accountId,
            scope: "tagAssignments",
            sessionIds: written,
            tagIds: [...new Set([...writtenTagIds.values()].flat())],
        });
    }

    const writtenIds = new Set(written);
    return params.sessionIds.map((sessionId): SetSessionTagAssignmentsResult => {
        if (!accessible.has(sessionId)) return { error: "session-not-found" };
        if (!writtenIds.has(sessionId)) return { error: "invalid-session-tags" };
        return { sessionId, tagIds: assignments.get(sessionId) ?? [] };
    });
}

export async function upsertSessionOrganizationLabelInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    request: UpsertSessionOrganizationLabelRequest;
}>): Promise<Readonly<{ label: ReturnType<typeof mapSessionOrganizationLabel> }> | { error: "invalid-display-envelope" | "session-organization-label-limit-exceeded" }> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    if (!await isSessionOrganizationDisplayEnvelopeAllowedForAccount({
        tx,
        accountId: params.accountId,
        display: params.request.display,
    })) {
        return { error: "invalid-display-envelope" };
    }

    const scopeHash = hashSessionOrganizationKey(params.request.scopeKey);
    const existingRows = await tx.sessionOrganizationLabel.findMany({
        where: {
            accountId: params.accountId,
            labelKind: params.request.labelKind,
            scopeHash,
        },
        select: {
            scopeKey: true,
            archivedAt: true,
        },
    });
    for (const row of existingRows) {
        if (row.scopeKey !== params.request.scopeKey) {
            throw new Error("session organization label hash collision");
        }
    }
    if (!existingRows.some((row) => row.archivedAt === null)) {
        const activeLabelCount = await tx.sessionOrganizationLabel.count({
            where: { accountId: params.accountId, archivedAt: null },
        });
        if (activeLabelCount >= SESSION_ORGANIZATION_MAX_LABELS) {
            return { error: "session-organization-label-limit-exceeded" };
        }
    }

    const displayDbValue = serializeSessionOrganizationDisplayEnvelope(params.request.display);
    const label = await tx.sessionOrganizationLabel.upsert({
        where: {
            accountId_labelKind_scopeHash: {
                accountId: params.accountId,
                labelKind: params.request.labelKind,
                scopeHash,
            },
        },
        create: {
            accountId: params.accountId,
            labelKind: params.request.labelKind,
            scopeKey: params.request.scopeKey,
            scopeHash,
            displayDbValue,
        },
        update: {
            scopeKey: params.request.scopeKey,
            displayDbValue,
            archivedAt: null,
        },
        select: {
            labelKind: true,
            scopeKey: true,
            displayDbValue: true,
            archivedAt: true,
            createdAt: true,
            updatedAt: true,
        },
    });

    await markSessionOrganizationChanged(tx, {
        accountId: params.accountId,
        scope: "labels",
        scopeKeys: [params.request.scopeKey],
    });

    return { label: mapSessionOrganizationLabel(label) };
}

export async function upsertSessionOrganizationLabel(params: Readonly<{
    accountId: string;
    request: UpsertSessionOrganizationLabelRequest;
}>): Promise<Readonly<{ label: ReturnType<typeof mapSessionOrganizationLabel> }> | { error: "invalid-display-envelope" | "session-organization-label-limit-exceeded" }> {
    return await inTx(async (tx) => await upsertSessionOrganizationLabelInTx(tx, params), { isolationLevel: "ReadCommitted" });
}

export async function deleteSessionOrganizationLabel(params: Readonly<{
    accountId: string;
    request: DeleteSessionOrganizationLabelRequest;
}>) {
    return await inTx(async (tx) => {
        await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
        const scopeHash = hashSessionOrganizationKey(params.request.scopeKey);
        await tx.sessionOrganizationLabel.updateMany({
            where: {
                accountId: params.accountId,
                labelKind: params.request.labelKind,
                scopeHash,
                scopeKey: params.request.scopeKey,
                archivedAt: null,
            },
            data: { archivedAt: new Date() },
        });

        await markSessionOrganizationChanged(tx, {
            accountId: params.accountId,
            scope: "labels",
            scopeKeys: [params.request.scopeKey],
        });

        return {
            labelKind: params.request.labelKind,
            scopeKey: params.request.scopeKey,
            archived: true,
        };
    }, { isolationLevel: "ReadCommitted" });
}

/** Personal membership does not mutate the resource or confer a resource grant. */
export async function mutateResourceSpaceMembership(params: Readonly<{
    accountId: string;
    input: ResourceSpaceMembershipMutationV1;
}>): Promise<Readonly<{ changed: boolean }> | Readonly<{ error: 'not-found' }>> {
    return await inTx(async tx => {
        await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
        const input = params.input;
        if (input.operation !== 'delete_space') {
            const access = await resolveArtifactAccessInTx(tx, { actorAccountId: params.accountId, artifactId: input.resourceId });
            if (!access) return { error: 'not-found' } as const;
        }
        const where: Prisma.ResourceSpaceMembershipWhereInput = {
            accountId: params.accountId, resourceKind: input.resourceKind,
            ...(input.operation === 'delete_space' ? { spaceId: input.spaceId } : {
                resourceId: input.resourceId,
                ...(input.operation === 'reset' ? {} : { spaceId: input.operation === 'move'
                    ? { in: [input.spaceId, input.sourceSpaceId] } : input.spaceId }),
            }),
        };
        const existing = await tx.resourceSpaceMembership.findMany({ where, select: { spaceId: true, resourceId: true } });
        const add = (input.operation === 'add' || input.operation === 'move')
            && !existing.some(row => row.spaceId === input.spaceId);
        const removed = input.operation === 'add' ? [] : existing.filter(row => input.operation !== 'move'
            || input.sourceSpaceId !== input.spaceId && row.spaceId === input.sourceSpaceId);
        if (!add && removed.length === 0) return { changed: false };
        if (removed.length) await tx.resourceSpaceMembership.deleteMany({ where: {
            ...where, ...(input.operation === 'move' ? { spaceId: input.sourceSpaceId } : {}),
        } });
        if (add && (input.operation === 'add' || input.operation === 'move')) {
            await tx.resourceSpaceMembership.create({ data: { accountId: params.accountId,
                spaceId: input.spaceId, resourceKind: input.resourceKind, resourceId: input.resourceId } });
        }
        await markSessionOrganizationChanged(tx, {
            accountId: params.accountId, scope: 'resourceSpaceMemberships',
            spaceIds: [...new Set([...removed.map(row => row.spaceId), ...(add && 'spaceId' in input ? [input.spaceId] : [])])],
            resourceIds: input.operation === 'delete_space' ? [...new Set(removed.map(row => row.resourceId))] : [input.resourceId],
        });
        return { changed: true };
    }, { isolationLevel: 'ReadCommitted' });
}

/**
 * Sessions committed per transaction by `applySessionOrganizationBatch`.
 *
 * Measured 2026-12-07, one transaction (median of 3, fresh Account, SQL-bind chunking inside):
 *   SQLite  pin 149: 33 ms   tags 149: 26 ms   pin 1,000: 205 ms   tags 1,000: 126 ms
 *   PG17    pin 149: 59 ms   tags 149: 39 ms   pin 1,000: 237 ms   tags 1,000: 188 ms
 * The cost is the time this chunk holds the Account organization admission (and, for standing
 * and folder ops, the listed Sessions' cursor locks) against concurrent Session writers. A whole
 * 1,000-Session selection, the pin ceiling (`SESSION_ORGANIZATION_MAX_PINNED_SESSIONS`), holds it
 * for about a quarter second on both engines, comparable to one ordinary contended write and
 * shorter than the writer queue 1,000 separate transactions would occupy. Splitting a selection
 * instead publishes several hints that coalesce on one change row, so a selection up to this size
 * commits whole; larger requests chunk at the same evidence-backed size. Re-measure if a
 * per-entity op starts doing more than set reads plus one write per Session.
 */
export const SESSION_ORGANIZATION_BATCH_SESSIONS_PER_TRANSACTION = 1_000;

type SessionOrganizationBatchResult = SessionOrganizationBatchResponseV1['results'][number];

function toSessionOrganizationBatchResult(sessionId: string, outcome: object): SessionOrganizationBatchResult {
    if (!('error' in outcome)) return { sessionId, ok: true, result: outcome as Extract<SessionOrganizationBatchResult, { ok: true }>['result'] };
    const error = outcome.error;
    if (error === 'session-pin-limit-exceeded' && 'limit' in outcome && typeof outcome.limit === 'number') {
        return { sessionId, ok: false, error, limit: outcome.limit };
    }
    return { sessionId, ok: false, error: error === 'session-not-found' || error === 'workflow-not-found' || error === SESSION_ATTENTION_CHANGED
        ? error : 'invalid-request' };
}

/**
 * Apply one organization op to every listed Session (or Workflow, for a Workflow folder op).
 * Each chunk commits in its own transaction through the op's single per-entity owner, which
 * publishes once for the whole chunk. Results keep request order, and a refused entity never
 * fails its siblings. A failed chunk leaves earlier chunks committed; every op is idempotent,
 * so the caller retries the request.
 */
export async function applySessionOrganizationBatch(params: Readonly<{
    accountId: string;
    request: SessionOrganizationBatchRequestV1;
    authentication: SessionAccessAuthentication;
}>): Promise<SessionOrganizationBatchResult[]> {
    const { op, sessionIds } = params.request;
    const results: SessionOrganizationBatchResult[] = [];
    for (let index = 0; index < sessionIds.length; index += SESSION_ORGANIZATION_BATCH_SESSIONS_PER_TRANSACTION) {
        const chunk = sessionIds.slice(index, index + SESSION_ORGANIZATION_BATCH_SESSIONS_PER_TRANSACTION);
        const outcomes: readonly object[] = await inTx(async (tx) => {
            const entity = { accountId: params.accountId, sessionIds: chunk, authentication: params.authentication };
            switch (op.kind) {
                case 'pin': return await setSessionPinsInTx(tx, { ...entity, request: op.request });
                case 'attentionStanding': return await setSessionAttentionStandingsInTx(tx, { ...entity, request: op.request });
                case 'tags': return await setSessionTagAssignmentsForSessionsInTx(tx, { ...entity, request: op.request });
                case 'folder': return op.request.entityKind === 'workflow'
                    ? await setWorkflowFolderAssignmentsInTx(tx, { accountId: params.accountId, entityIds: chunk, folderId: op.request.folderId })
                    : await setSessionFolderAssignmentsInTx(tx, { ...entity, folderId: op.request.folderId });
            }
        }, { isolationLevel: "ReadCommitted" });
        chunk.forEach((sessionId, position) => results.push(toSessionOrganizationBatchResult(sessionId, outcomes[position]!)));
    }
    return results;
}
