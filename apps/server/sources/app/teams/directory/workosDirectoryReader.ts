import { z } from "zod/mini";
import { randomUUID } from "node:crypto";
import { readAccountNameFromLegacyProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type {
    DirectoryProjectionCatchUp,
    DirectoryProjectionCatchUpResult,
    DirectoryProjectionScan,
    DirectoryProjectionScanFailureCode,
    DirectoryProjectionScanResult,
} from "./directoryReconciler";
import {
    isWorkosDirectoryMember,
    WORKOS_DIRECTORY_EVENT_TYPES,
    WORKOS_DIRECTORY_PAGE_SIZE,
    WorkosDirectorySchema,
    WorkosEventEnvelopeSchema,
    WorkosGroupMembershipEventDataSchema,
    WorkosGroupSchema,
    WorkosPageMetadataSchema,
    WorkosUserSchema,
    type WorkosDirectoryEventName,
} from "@/app/integrations/workos/workosDirectoryDocuments";
import type { ActiveWorkosDirectorySource, ClaimedDirectorySource } from "./directorySourceService";
import type { DirectoryGroup, DirectoryPerson } from "./directorySourceEvidence";
import { mapWorkosDirectoryRequestError } from "@/app/integrations/workos/workosDirectoryReadOutcome";

const GROUP_MEMBER_FETCH_CONCURRENCY = 8;

type WorkosDirectoryPageOptions = Readonly<{
    directory?: string;
    group?: string;
    after?: string | null;
    limit?: number;
}>;
type WorkosEventsOptions = Readonly<{
    events: WorkosDirectoryEventName[];
    organizationId: string;
    order: "asc";
    limit: number;
    after?: string;
    rangeStart?: string;
}>;

export type WorkosDirectoryReadContext = Readonly<{
    organizationId: string;
    directoryId: string;
    listUsers: (
        options: WorkosDirectoryPageOptions,
        requestOptions?: Readonly<{ signal?: AbortSignal }>,
    ) => Promise<unknown>;
    listGroups: (options: WorkosDirectoryPageOptions) => Promise<unknown>;
    listEvents: (options: WorkosEventsOptions) => Promise<unknown>;
}>;

function parseDate(value: string): Date | null {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizeUser(
    value: unknown,
    context: WorkosDirectoryReadContext,
): DirectoryPerson | null {
    const parsed = WorkosUserSchema.safeParse(value);
    if (
        !parsed.success
        || !isWorkosDirectoryMember(parsed.data, context)
    ) return null;
    const externalUpdatedAt = parseDate(parsed.data.updatedAt);
    if (!externalUpdatedAt) return null;
    const displayName = readAccountNameFromLegacyProfileV1(parsed.data) ?? "";
    if (displayName.length > 256) return null;
    const idpId = parsed.data.idpId;
    return {
        externalUserId: parsed.data.id,
        ...(idpId.length > 0 ? { externalSubjectId: idpId } : {}),
        ...(parsed.data.email === null ? {} : { email: parsed.data.email }),
        ...(displayName.length === 0 ? {} : { displayName }),
        active: parsed.data.state === "active",
        externalUpdatedAt,
    };
}

function normalizeGroup(
    value: unknown,
    context: WorkosDirectoryReadContext,
): DirectoryGroup | null {
    const parsed = WorkosGroupSchema.safeParse(value);
    if (
        !parsed.success
        || !isWorkosDirectoryMember(parsed.data, context)
    ) return null;
    const externalUpdatedAt = parseDate(parsed.data.updatedAt);
    if (!externalUpdatedAt) return null;
    return {
        externalGroupId: parsed.data.id,
        displayName: parsed.data.name,
        externalUpdatedAt,
    };
}

function parsePage(value: unknown): Readonly<{
    data: readonly unknown[];
    nextCursor: string | null;
}> | null {
    if (typeof value !== "object" || value === null || !("data" in value) || !("listMetadata" in value)) {
        return null;
    }
    if (!Array.isArray(value.data)) return null;
    const metadata = WorkosPageMetadataSchema.safeParse(value.listMetadata);
    if (!metadata.success) return null;
    return { data: value.data, nextCursor: metadata.data.after ?? null };
}

function mapWorkosReadFailure(
    error: unknown,
    signal: AbortSignal | undefined,
    scope: "directory" | "group" | "events",
) {
    return signal?.aborted ? { ok: false, code: "stale_run" } as const : mapWorkosDirectoryRequestError(error, scope);
}

function createLinkedAbortController(parent?: AbortSignal): Readonly<{
    controller: AbortController;
    cleanup: () => void;
}> {
    const controller = new AbortController();
    if (!parent) return { controller, cleanup: () => {} };
    if (parent.aborted) {
        controller.abort(parent.reason);
        return { controller, cleanup: () => {} };
    }
    const onAbort = () => controller.abort(parent.reason);
    parent.addEventListener("abort", onAbort, { once: true });
    return {
        controller,
        cleanup: () => parent.removeEventListener("abort", onAbort),
    };
}

type ReadUsersPageResult =
    | Readonly<{ ok: true; people: readonly DirectoryPerson[]; nextCursor: string | null }>
    | Readonly<{ ok: true; sourceDeleted: true }>
    | Extract<DirectoryProjectionScanResult, { ok: false }>;

async function readUsersPage(params: Readonly<{
    context: WorkosDirectoryReadContext;
    signal?: AbortSignal;
    groupId?: string;
    cursor: string | null;
    visitedCursors: Set<string>;
}>): Promise<ReadUsersPageResult> {
    if (params.signal?.aborted) return { ok: false, code: "stale_run" };
    let raw: unknown;
    try {
        const pageOptions: WorkosDirectoryPageOptions = {
            ...(params.groupId ? { group: params.groupId } : { directory: params.context.directoryId }),
            after: params.cursor,
            limit: WORKOS_DIRECTORY_PAGE_SIZE,
        };
        raw = params.signal
            ? await params.context.listUsers(pageOptions, { signal: params.signal })
            : await params.context.listUsers(pageOptions);
    } catch (error) {
        return mapWorkosReadFailure(
            error,
            params.signal,
            params.groupId ? "group" : "directory",
        );
    }
    const page = parsePage(raw);
    if (!page) return { ok: false, code: "directory_snapshot_incomplete" };
    if (page.nextCursor !== null && params.visitedCursors.has(page.nextCursor)) {
        return { ok: false, code: "directory_snapshot_incomplete" };
    }
    if (page.nextCursor !== null) params.visitedCursors.add(page.nextCursor);
    const people = page.data.map((item) => normalizeUser(item, params.context));
    if (people.some((person) => person === null)) {
        return { ok: false, code: "directory_source_identity_mismatch" };
    }
    return {
        ok: true,
        people: people as readonly DirectoryPerson[],
        nextCursor: page.nextCursor,
    };
}

async function readUsers(params: Readonly<{
    context: WorkosDirectoryReadContext;
    signal?: AbortSignal;
    groupId?: string;
    initialCursor?: string | null;
    visitedCursors?: Set<string>;
    consume: (people: readonly DirectoryPerson[]) => Promise<boolean>;
}>): Promise<DirectoryProjectionScanResult> {
    let cursor: string | null = params.initialCursor ?? null;
    const visitedCursors = params.visitedCursors ?? new Set<string>();
    do {
        const page = await readUsersPage({
            context: params.context,
            signal: params.signal,
            groupId: params.groupId,
            cursor,
            visitedCursors,
        });
        if (!page.ok || "sourceDeleted" in page) return page;
        if (!await params.consume(page.people)) {
            return { ok: false, code: "stale_run" };
        }
        cursor = page.nextCursor;
    } while (cursor !== null);
    return { ok: true };
}

export async function scanWorkosDirectorySnapshot(params: Readonly<{
    context: WorkosDirectoryReadContext;
    signal?: AbortSignal;
    writePeoplePage: Parameters<DirectoryProjectionScan>[0]["writePeoplePage"];
    writeGroupsPage: Parameters<DirectoryProjectionScan>[0]["writeGroupsPage"];
    writeGroupMembersPage: Parameters<DirectoryProjectionScan>[0]["writeGroupMembersPage"];
}>): Promise<DirectoryProjectionScanResult> {
    const people = await readUsers({
        context: params.context,
        signal: params.signal,
        consume: params.writePeoplePage,
    });
    if (!people.ok || people.sourceDeleted) return people;

    let cursor: string | null = null;
    const visitedCursors = new Set<string>();
    do {
        if (params.signal?.aborted) return { ok: false, code: "stale_run" };
        let raw: unknown;
        try {
            raw = await params.context.listGroups({
                directory: params.context.directoryId,
                after: cursor,
                limit: WORKOS_DIRECTORY_PAGE_SIZE,
            });
        } catch (error) {
            return mapWorkosReadFailure(error, params.signal, "directory");
        }
        const page = parsePage(raw);
        if (!page) return { ok: false, code: "directory_snapshot_incomplete" };
        if (page.nextCursor !== null && visitedCursors.has(page.nextCursor)) {
            return { ok: false, code: "directory_snapshot_incomplete" };
        }
        if (page.nextCursor !== null) visitedCursors.add(page.nextCursor);
        const groups = page.data.map((item) => normalizeGroup(item, params.context));
        if (groups.some((group) => group === null)) {
            return { ok: false, code: "directory_source_identity_mismatch" };
        }
        const normalizedGroups = groups as readonly DirectoryGroup[];
        if (!await params.writeGroupsPage(normalizedGroups)) return { ok: false, code: "stale_run" };

        const { controller: batchController, cleanup: cleanupBatchAbort } = createLinkedAbortController(params.signal);
        const batchSignal = batchController.signal;
        let batchCompleted = false;
        try {
            for (let batchStart = 0; batchStart < normalizedGroups.length; batchStart += GROUP_MEMBER_FETCH_CONCURRENCY) {
                if (batchSignal.aborted) return { ok: false, code: "stale_run" };
                const batchGroups = normalizedGroups.slice(batchStart, batchStart + GROUP_MEMBER_FETCH_CONCURRENCY);
                const firstPagePromises = batchGroups.map((group) => readUsersPage({
                    context: params.context,
                    signal: batchSignal,
                    groupId: group.externalGroupId,
                    cursor: null,
                    visitedCursors: new Set<string>(),
                }));

                for (let i = 0; i < batchGroups.length; i += 1) {
                    if (batchSignal.aborted) {
                        return { ok: false, code: "stale_run" };
                    }
                    const group = batchGroups[i]!;
                    const firstPage = await firstPagePromises[i]!;
                    if (batchSignal.aborted) {
                        return { ok: false, code: "stale_run" };
                    }
                    if (!firstPage.ok || "sourceDeleted" in firstPage) {
                        return firstPage;
                    }
                    if (!await params.writePeoplePage(firstPage.people)) {
                        return { ok: false, code: "stale_run" };
                    }
                    if (!await params.writeGroupMembersPage(firstPage.people.map((person) => ({
                        externalGroupId: group.externalGroupId,
                        externalUserId: person.externalUserId,
                    })))) {
                        return { ok: false, code: "stale_run" };
                    }
                    if (firstPage.nextCursor !== null) {
                        const rest = await readUsers({
                            context: params.context,
                            signal: batchSignal,
                            groupId: group.externalGroupId,
                            initialCursor: firstPage.nextCursor,
                            visitedCursors: new Set<string>([firstPage.nextCursor]),
                            consume: async (groupPeople) => {
                                if (!await params.writePeoplePage(groupPeople)) return false;
                                return await params.writeGroupMembersPage(groupPeople.map((person) => ({
                                    externalGroupId: group.externalGroupId,
                                    externalUserId: person.externalUserId,
                                })));
                            },
                        });
                        if (!rest.ok || rest.sourceDeleted) {
                            return rest;
                        }
                    }
                }
            }
            batchCompleted = true;
        } finally {
            if (!batchCompleted) batchController.abort();
            cleanupBatchAbort();
        }

        cursor = page.nextCursor;
    } while (cursor !== null);
    return { ok: true };
}

type PreparedEvent =
    | Readonly<{ status: "advance"; delta: Parameters<Parameters<DirectoryProjectionCatchUp>[0]["writeWorkosEvent"]>[0] }>
    | Readonly<{ status: "source_deleted" }>
    | Readonly<{
        status: "invalid";
        code: DirectoryProjectionScanFailureCode;
        reconcileRunId?: string;
        retryAfterMs?: number;
    }>;

async function prepareEvent(params: Readonly<{
    envelope: z.infer<typeof WorkosEventEnvelopeSchema>;
    context: WorkosDirectoryReadContext;
    signal?: AbortSignal;
    expectedPosition: Parameters<Parameters<DirectoryProjectionCatchUp>[0]["writeWorkosEvent"]>[0]["expectedPosition"];
    stageWorkosGroupMembersEventPage: Parameters<DirectoryProjectionCatchUp>[0]["stageWorkosGroupMembersEventPage"];
}>): Promise<PreparedEvent> {
    const base = { expectedPosition: params.expectedPosition, eventId: params.envelope.id } as const;
    switch (params.envelope.event) {
        case "dsync.activated": {
            const directory = WorkosDirectorySchema.safeParse(params.envelope.data);
            if (!directory.success) return { status: "invalid", code: "directory_snapshot_incomplete" };
            return { status: "advance", delta: base };
        }
        case "dsync.deleted": {
            const directory = WorkosDirectorySchema.safeParse(params.envelope.data);
            if (!directory.success) return { status: "invalid", code: "directory_snapshot_incomplete" };
            if (
                directory.data.id !== params.context.directoryId
                || directory.data.organizationId !== params.context.organizationId
            ) return { status: "advance", delta: base };
            return { status: "source_deleted" };
        }
        case "dsync.user.created":
        case "dsync.user.updated":
        case "dsync.user.deleted": {
            const user = WorkosUserSchema.safeParse(params.envelope.data);
            if (!user.success) return { status: "invalid", code: "directory_snapshot_incomplete" };
            if (!isWorkosDirectoryMember(user.data, params.context)) return { status: "advance", delta: base };
            const person = normalizeUser(user.data, params.context);
            if (!person) return { status: "invalid", code: "directory_source_identity_mismatch" };
            return params.envelope.event === "dsync.user.deleted"
                ? { status: "advance", delta: { ...base, deletedPeople: [person] } }
                : { status: "advance", delta: { ...base, people: [person] } };
        }
        case "dsync.group.created":
        case "dsync.group.updated":
        case "dsync.group.deleted": {
            const group = WorkosGroupSchema.safeParse(params.envelope.data);
            if (!group.success) return { status: "invalid", code: "directory_snapshot_incomplete" };
            if (!isWorkosDirectoryMember(group.data, params.context)) return { status: "advance", delta: base };
            const normalized = normalizeGroup(group.data, params.context);
            if (!normalized) return { status: "invalid", code: "directory_source_identity_mismatch" };
            return params.envelope.event === "dsync.group.deleted"
                ? { status: "advance", delta: { ...base, deletedGroups: [normalized] } }
                : { status: "advance", delta: { ...base, groups: [normalized] } };
        }
        case "dsync.group.user_added":
        case "dsync.group.user_removed": {
            const attemptId = randomUUID();
            const membership = WorkosGroupMembershipEventDataSchema.safeParse(params.envelope.data);
            if (!membership.success) return { status: "invalid", code: "directory_snapshot_incomplete" };
            if (
                membership.data.directoryId !== params.context.directoryId
                || !isWorkosDirectoryMember(membership.data.user, params.context)
                || !isWorkosDirectoryMember(membership.data.group, params.context)
            ) return { status: "advance", delta: base };

            // Claim the fresh attempt before the first external roster page.
            // The active-source repository uses this empty stage to install
            // activeReconcileRunId, so a provider failure before page one can
            // still be recorded against the exact attempt and cannot leave the
            // source looking authoritative. Full-run catch-up already owns the
            // outer fence; the same call remains a harmless currentness check.
            if (!await params.stageWorkosGroupMembersEventPage({
                expectedPosition: params.expectedPosition,
                eventId: params.envelope.id,
                attemptId,
                externalGroupId: membership.data.group.id,
                people: [],
            })) return { status: "invalid", code: "stale_run", reconcileRunId: attemptId };

            const current = await readUsers({
                context: params.context,
                signal: params.signal,
                groupId: membership.data.group.id,
                consume: async (people) => {
                    return await params.stageWorkosGroupMembersEventPage({
                        expectedPosition: params.expectedPosition,
                        eventId: params.envelope.id,
                        attemptId,
                        externalGroupId: membership.data.group.id,
                        people,
                    });
                },
            });
            if (!current.ok) {
                return {
                    status: "invalid",
                    code: current.code,
                    reconcileRunId: attemptId,
                    // The roster read's provider Retry-After (child 05 §9).
                    ...(current.retryAfterMs === undefined ? {} : { retryAfterMs: current.retryAfterMs }),
                };
            }
            return {
                status: "advance",
                delta: {
                    ...base,
                    attemptId,
                    replaceGroupMembers: [{
                        externalGroupId: membership.data.group.id,
                    }],
                },
            };
        }
        default:
            return { status: "advance", delta: base };
    }
}

export async function consumeWorkosDirectoryEvents(params: Readonly<{
    source: ClaimedDirectorySource | ActiveWorkosDirectorySource;
    context: WorkosDirectoryReadContext;
    signal?: AbortSignal;
    writeWorkosEvent: Parameters<DirectoryProjectionCatchUp>[0]["writeWorkosEvent"];
    stageWorkosGroupMembersEventPage: Parameters<DirectoryProjectionCatchUp>[0]["stageWorkosGroupMembersEventPage"];
}>): Promise<DirectoryProjectionCatchUpResult> {
    if (params.source.kind !== "workos_directory") {
        return { ok: false, code: "directory_source_identity_mismatch" };
    }
    let expectedPosition: Parameters<Parameters<DirectoryProjectionCatchUp>[0]["writeWorkosEvent"]>[0]["expectedPosition"];
    let after: string | undefined;
    let rangeStart: string | undefined;
    if (params.source.eventCursor !== null) {
        expectedPosition = { eventCursor: params.source.eventCursor };
        after = params.source.eventCursor;
    } else if (params.source.eventRangeStart !== null) {
        expectedPosition = { eventCursor: null, eventRangeStart: params.source.eventRangeStart };
        rangeStart = params.source.eventRangeStart.toISOString();
    } else {
        return { ok: false, code: "directory_snapshot_incomplete" };
    }
    const visitedCursors = new Set<string>(after === undefined ? [] : [after]);
    for (;;) {
        if (params.signal?.aborted) return { ok: false, code: "stale_run" };
        let raw: unknown;
        try {
            raw = await params.context.listEvents({
                events: [...WORKOS_DIRECTORY_EVENT_TYPES],
                organizationId: params.context.organizationId,
                order: "asc",
                limit: WORKOS_DIRECTORY_PAGE_SIZE,
                ...(after ? { after } : {}),
                ...(rangeStart ? { rangeStart } : {}),
            });
        } catch (error) {
            return mapWorkosReadFailure(error, params.signal, "events");
        }
        const page = parsePage(raw);
        if (!page) return { ok: false, code: "directory_snapshot_incomplete" };
        if (page.data.length === 0) {
            return page.nextCursor === null
                ? { ok: true }
                : { ok: false, code: "directory_snapshot_incomplete" };
        }

        const envelopes: z.infer<typeof WorkosEventEnvelopeSchema>[] = [];
        const pageEventIds = new Set<string>();
        for (const value of page.data) {
            const envelope = WorkosEventEnvelopeSchema.safeParse(value);
            if (!envelope.success) return { ok: false, code: "directory_snapshot_incomplete" };
            if (
                envelope.data.id === after
                || pageEventIds.has(envelope.data.id)
            ) return { ok: false, code: "directory_snapshot_incomplete" };
            pageEventIds.add(envelope.data.id);
            envelopes.push(envelope.data);
        }
        const lastEventId = envelopes[envelopes.length - 1]?.id;
        if (lastEventId === undefined || (page.nextCursor !== null && page.nextCursor !== lastEventId)) {
            return { ok: false, code: "directory_snapshot_incomplete" };
        }
        if (visitedCursors.has(lastEventId)) {
            return { ok: false, code: "directory_snapshot_incomplete" };
        }
        visitedCursors.add(lastEventId);

        for (const envelope of envelopes) {
            const prepared = await prepareEvent({
                envelope,
                context: params.context,
                signal: params.signal,
                expectedPosition,
                stageWorkosGroupMembersEventPage: params.stageWorkosGroupMembersEventPage,
            });
            if (prepared.status === "source_deleted") {
                return { ok: true, sourceDeleted: true };
            }
            if (prepared.status === "invalid") return {
                ok: false,
                code: prepared.code,
                ...(prepared.reconcileRunId === undefined ? {} : { reconcileRunId: prepared.reconcileRunId }),
                ...(prepared.retryAfterMs === undefined ? {} : { retryAfterMs: prepared.retryAfterMs }),
            };
            if (!await params.writeWorkosEvent(prepared.delta)) return { ok: false, code: "stale_run" };
            expectedPosition = { eventCursor: envelope.id };
            after = envelope.id;
            rangeStart = undefined;
        }
    }
}
