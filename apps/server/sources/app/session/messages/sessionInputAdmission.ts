import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import { HomeSessionLifecycleReasonSchema } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { SESSION_ACCESS_SESSION_BATCH_SIZE, type EffectiveSessionAccess } from "@/app/session/access/sessionAccess";
import type { EmbedVisitorSender } from "@/app/session/access/sessionAccessAuthentication";
import { SessionInputAdmissionReceiptV1Schema, type SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { SessionInputMachineTargetV1Schema, type SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { CallerInputConstraintsV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { NON_BYPASSING_SESSION_PERMISSION_MODES } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { Tx } from '@/storage/inTx';
import type { Prisma } from '@prisma/client';
import { projectSessionMachineAccessWithdrawal } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { resolveMachineAdmissionInTx, resolveMachineTargetAdmissionsInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import type { MachineAdmission } from '@happier-dev/protocol/machines/machineAccessV1';
import { getResolvedLazyDefinitionValue, lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/db';
import { resolveDbSqlDialect } from '@/config/databaseProvider';

let resolvedReceiptSchema: typeof SessionInputAdmissionReceiptV1Schema | null = null;
function getReceiptSchema(): typeof SessionInputAdmissionReceiptV1Schema {
    if (resolvedReceiptSchema === null) {
        void SessionInputAdmissionReceiptV1Schema._zod;
        resolvedReceiptSchema = getResolvedLazyDefinitionValue(
            SessionInputAdmissionReceiptV1Schema,
        ) as typeof SessionInputAdmissionReceiptV1Schema;
    }
    return resolvedReceiptSchema;
}

let resolvedStoredReceiptSchema: typeof SessionInputAdmissionReceiptV1Schema | null = null;
function getStoredReceiptSchema(): typeof SessionInputAdmissionReceiptV1Schema {
    if (resolvedStoredReceiptSchema === null) {
        const stored = createStoredReadSchema(SessionInputAdmissionReceiptV1Schema);
        void stored._zod;
        resolvedStoredReceiptSchema = getResolvedLazyDefinitionValue(
            stored,
        ) as typeof SessionInputAdmissionReceiptV1Schema;
    }
    return resolvedStoredReceiptSchema;
}

let resolvedMachineTargetSchema: typeof SessionInputMachineTargetV1Schema | null = null;
function getMachineTargetSchema(): typeof SessionInputMachineTargetV1Schema {
    if (resolvedMachineTargetSchema === null) {
        void SessionInputMachineTargetV1Schema._zod;
        resolvedMachineTargetSchema = getResolvedLazyDefinitionValue(
            SessionInputMachineTargetV1Schema,
        ) as typeof SessionInputMachineTargetV1Schema;
    }
    return resolvedMachineTargetSchema;
}

let resolvedStoredMachineTargetSchema: typeof SessionInputMachineTargetV1Schema | null = null;
function getStoredMachineTargetSchema(): typeof SessionInputMachineTargetV1Schema {
    if (resolvedStoredMachineTargetSchema === null) {
        const stored = createStoredReadSchema(SessionInputMachineTargetV1Schema);
        void stored._zod;
        resolvedStoredMachineTargetSchema = getResolvedLazyDefinitionValue(
            stored,
        ) as typeof SessionInputMachineTargetV1Schema;
    }
    return resolvedStoredMachineTargetSchema;
}

let resolvedLifecycleReasonSchema: typeof HomeSessionLifecycleReasonSchema | null = null;
function getLifecycleReasonSchema(): typeof HomeSessionLifecycleReasonSchema {
    if (resolvedLifecycleReasonSchema === null) {
        void HomeSessionLifecycleReasonSchema._zod;
        resolvedLifecycleReasonSchema = getResolvedLazyDefinitionValue(
            HomeSessionLifecycleReasonSchema,
        ) as typeof HomeSessionLifecycleReasonSchema;
    }
    return resolvedLifecycleReasonSchema;
}

/** A Machine admission the caller already decided in this request for one exact actor and Machine. */
type AdmittedMachine = Extract<MachineAdmission, { kind: 'admitted' }>;

type PlacementOptions = Readonly<{ admittedWork: true }> | Readonly<{ admitted: AdmittedMachine }>;
type PlacementTuple = Readonly<{ accountId: string; sessionId: string; machineId: string }>;
type PlacementResolutionOptions = PlacementOptions | Readonly<{ discloseToSessionOwner: true }>;
type PlacementResolution = SessionInputMachineTargetV1 | 'access_removed' | undefined;
type SessionPlacementRow = Readonly<{ id: string; accountId: string; runtimeMachineTarget: unknown }>;
type UnarchivedSessionPlacementRow = SessionPlacementRow & Readonly<{ archivedAt: Date | null }>;

const StoredHomeSessionRuntimePlacementSchema = createStoredReadSchema(lazyZodSchema(() => z.strictObject({
    kind: z.literal('home'),
    homeId: SessionInputMachineTargetV1Schema.shape.homeId,
    accountId: SessionInputMachineTargetV1Schema.shape.accountId,
    sessionId: SessionInputMachineTargetV1Schema.shape.sessionId,
})));

export type HomeSessionRuntimePlacement = z.infer<typeof StoredHomeSessionRuntimePlacementSchema>;
export type SessionRuntimePlacement = SessionInputMachineTargetV1 | HomeSessionRuntimePlacement;


/** Record an admitted placement with the row update that establishes it. */
export async function writeSessionRuntimeMachineTargetInTx(
    tx: Tx,
    where: Readonly<{ id: string }> & Pick<Prisma.SessionWhereInput, 'lastActiveAt' | 'publisherGeneration' | 'AND'>,
    target: SessionRuntimePlacement | undefined,
    publisher?: Pick<Prisma.SessionUpdateManyMutationInput,
        'active' | 'lastActiveAt' | 'publisherGeneration' | 'publisherGenerationLastActiveAt'>,
): Promise<boolean> {
    const updated = await tx.session.updateMany({
        where: { ...where, ...(target ? { accountId: target.accountId } : {}), archivedAt: null },
        data: { ...publisher, runtimeMachineTarget: target ?? getActivePrismaRuntime().DbNull },
    });
    return updated.count === 1;
}

/** Exact placement uses the requester tuple; new work also passes current C41 admission. */
export async function readCurrentSessionInputMachineTargetInTx(tx: Tx, input: PlacementTuple,
    options?: PlacementOptions): Promise<SessionInputMachineTargetV1 | undefined> {
    const result = await resolveSessionInputMachineTargetInTx(tx, input, options);
    return result === 'access_removed' ? undefined : result;
}

async function resolveSessionInputMachineTargetInTx(tx: Tx, input: PlacementTuple, options?: PlacementOptions,
    discloseForSessionOwner?: SessionInputMachineTargetV1): Promise<PlacementResolution> {
    const admittedWork = options !== undefined && 'admittedWork' in options;
    const binding = { accountId: input.accountId, sessionId: input.sessionId, machineId: input.machineId };
    const key = await tx.accessKey.findUnique({ where: { accountId_machineId_sessionId: binding },
        select: { session: { select: { accountId: true } },
            machine: admittedWork ? { select: { installationId: true, revokedAt: true, replacedByMachineId: true } } : false } });
    if (!key || key.session.accountId !== input.accountId) return undefined;
    let installationId: string;
    if (admittedWork) {
        // The root already admitted the grant; only the retained tuple and
        // installed resource remain structural requirements at this effect.
        if (!key.machine.installationId || classifyMachineAvailabilityState(key.machine) !== 'available') return undefined;
        installationId = key.machine.installationId;
    } else {
        // Reuse this request's decision only for its exact actor and Machine.
        const supplied = options !== undefined && 'admitted' in options && options.admitted.actorAccountId === input.accountId
            && options.admitted.machineId === input.machineId ? options.admitted : null;
        const admission = supplied ?? await resolveMachineAdmissionInTx(tx, { actorAccountId: input.accountId, machineId: input.machineId });
        if (admission.kind !== 'admitted') {
            if (!discloseForSessionOwner || admission.code !== 'access_denied') return undefined;
            const machine = await tx.machine.findUnique({ where: { id: input.machineId },
                select: { installationId: true, revokedAt: true, replacedByMachineId: true } });
            return projectSessionMachineAccessWithdrawal(admission,
                machine !== null && machine.installationId === discloseForSessionOwner.installationId
                && classifyMachineAvailabilityState(machine) === 'available');
        }
        installationId = admission.installationId;
    }
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    if (!homeId) return undefined;
    return getMachineTargetSchema().parse({ ...binding, homeId, installationId });
}

/** Retained placement cannot follow a replacement installation or another Home. */
export async function isCurrentSessionInputMachineTargetInTx(tx: Tx, target: SessionInputMachineTargetV1,
    options?: Readonly<{ admittedWork?: true }>): Promise<boolean> {
    return (await areCurrentSessionInputMachineTargetsInTx(tx, [target], options))[0] ?? false;
}

/** One coherent set of placement facts; results correspond to the supplied targets. */
export async function areCurrentSessionInputMachineTargetsInTx(tx: Tx, targets: readonly SessionInputMachineTargetV1[],
    options?: Readonly<{
        admittedWork?: true;
        /** Complete placement columns for the target Sessions, already read in this transaction. */
        loadedSessions?: ReadonlyMap<string, SessionPlacementRow>;
    }>): Promise<readonly boolean[]> {
    if (targets.length === 0) return [];
    const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (provider !== 'postgres' && targets.length > SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const currentness: boolean[] = [];
        for (let offset = 0; offset < targets.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
            currentness.push(...await areCurrentSessionInputMachineTargetsInTx(tx, targets.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE), options));
        }
        return currentness;
    }
    const sessionIds = [...new Set(targets.map(target => target.sessionId))];
    const bySession = options?.loadedSessions ?? new Map((provider === 'postgres'
        ? await tx.$queryRawUnsafe<SessionPlacementRow[]>(
            'SELECT "id", "accountId", "runtimeMachineTarget" FROM "Session" WHERE "id" = ANY($1::text[])', sessionIds)
        : await tx.session.findMany({ where: { id: { in: sessionIds } },
            select: { id: true, accountId: true, runtimeMachineTarget: true } }))
        .map(session => [session.id, session]));
    const keys = options?.admittedWork ? [] : provider === 'postgres'
        ? await tx.$queryRawUnsafe<Array<{ accountId: string; sessionId: string; machineId: string }>>(
            `SELECT k."accountId", k."sessionId", k."machineId" FROM "AccessKey" k
             JOIN jsonb_to_recordset($1::jsonb) AS requested("accountId" text, "sessionId" text, "machineId" text)
             ON k."accountId" = requested."accountId" AND k."sessionId" = requested."sessionId" AND k."machineId" = requested."machineId"`,
            JSON.stringify(targets.map(({ accountId, sessionId, machineId }) => ({ accountId, sessionId, machineId }))))
        : await tx.accessKey.findMany({ where: { OR: targets.map(({ accountId, sessionId, machineId }) => ({ accountId, sessionId, machineId })) },
            select: { accountId: true, sessionId: true, machineId: true } });
    const bindingKey = (value: Readonly<{ accountId: string; sessionId: string; machineId: string }>) => JSON.stringify([value.accountId, value.sessionId, value.machineId]);
    const bindings = new Set(keys.map(bindingKey));
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const machines = options?.admittedWork ? await tx.machine.findMany({
        where: { id: { in: [...new Set(targets.map(target => target.machineId))] } },
        select: { id: true, installationId: true, replacedByMachineId: true },
    }) : [];
    const byMachine = new Map(machines.map(machine => [machine.id, machine]));
    const admissions = options?.admittedWork ? [] : await resolveMachineTargetAdmissionsInTx(tx,
        targets.map(target => ({ actorAccountId: target.accountId, machineId: target.machineId })));
    return targets.map((target, index) => {
        const session = bySession.get(target.sessionId);
        const admission = admissions[index];
        const machine = byMachine.get(target.machineId);
        if (!session || session.accountId !== target.accountId || !homeId || homeId !== target.homeId) return false;
        if (options?.admittedWork
            ? !machine || machine.replacedByMachineId !== null || machine.installationId !== target.installationId
            : !bindings.has(bindingKey(target)) || admission?.kind !== 'admitted' || admission.installationId !== target.installationId) return false;
        if (session.runtimeMachineTarget == null) return true;
        const committed = readRetainedSessionMachineBinding(session);
        return committed !== undefined && sameMachineTarget(committed, target);
    });
}

export function sameMachineTarget(left: SessionInputMachineTargetV1, right: SessionInputMachineTargetV1): boolean {
    return left.homeId === right.homeId && left.accountId === right.accountId && left.sessionId === right.sessionId
        && left.machineId === right.machineId && left.installationId === right.installationId;
}

/** Parsing placement is shared by point reads and publication set reads. */
export function readRetainedCommittedSessionInputMachineTarget(
    session: SessionPlacementRow,
): SessionRuntimePlacement | null | undefined {
    const raw = session.runtimeMachineTarget;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    // A discriminator commits this row to hosted placement. An invalid hosted
    // row returns null so callers cannot fall back to a legacy Machine.
    const hosted = 'kind' in raw;
    if (hosted && ('machineId' in raw || 'installationId' in raw)) return null;
    const parsed = hosted ? StoredHomeSessionRuntimePlacementSchema.safeParse(raw)
        : getStoredMachineTargetSchema().safeParse(raw);
    if (parsed.success && parsed.data.sessionId === session.id && parsed.data.accountId === session.accountId) return parsed.data;
    return hosted ? null : undefined;
}

export function readRetainedSessionMachineBinding(session: SessionPlacementRow): SessionInputMachineTargetV1 | undefined {
    const target = readRetainedCommittedSessionInputMachineTarget(session);
    return target && 'machineId' in target ? target : undefined;
}

export function readSessionPlacementLifecycleReason(session: SessionPlacementRow) {
    const stored = session.runtimeMachineTarget;
    if (!stored || typeof stored !== 'object' || !('lifecycleStateReason' in stored)) return undefined;
    const reason = getLifecycleReasonSchema().safeParse(stored.lifecycleStateReason);
    return reason.success && readRetainedSessionMachineBinding(session) ? reason.data : undefined;
}

export function readStoredCommittedSessionInputMachineTarget(
    session: UnarchivedSessionPlacementRow,
): SessionRuntimePlacement | null | undefined {
    const target = readRetainedCommittedSessionInputMachineTarget(session);
    if (session.archivedAt === null || !target) return target;
    return 'kind' in target ? null : undefined;
}

export function readStoredSessionMachineBinding(session: UnarchivedSessionPlacementRow): SessionInputMachineTargetV1 | undefined {
    return session.archivedAt !== null ? undefined : readRetainedSessionMachineBinding(session);
}

/** Read the placement committed by native Restricted birth or publisher registration. Keys alone never select it. */
export async function readCurrentCommittedSessionInputMachineTargetInTx(tx: Tx, sessionId: string,
    options?: Readonly<{ admittedWork: true }> | Readonly<{ admitted: AdmittedMachine }>): Promise<SessionInputMachineTargetV1 | undefined> {
    const session = await tx.session.findUnique({ where: { id: sessionId },
        select: { accountId: true, archivedAt: true, runtimeMachineTarget: true } });
    return session ? await readCurrentCommittedSessionInputMachineTargetForSessionInTx(tx, { ...session, id: sessionId }, options) : undefined;
}

/** The same decision for a caller that already read the Session's placement columns in this transaction. */
export async function readCurrentCommittedSessionInputMachineTargetForSessionInTx(tx: Tx,
    session: Parameters<typeof readStoredCommittedSessionInputMachineTarget>[0],
    options?: Readonly<{ admittedWork: true }> | Readonly<{ admitted: AdmittedMachine }>): Promise<SessionInputMachineTargetV1 | undefined> {
    const result = await resolveCommittedSessionInputMachineTargetInTx(tx, session, options);
    return result === 'access_removed' ? undefined : result;
}

/** Pending account admission may present withdrawal to the already-authenticated Session owner. */
export async function resolveCommittedSessionInputMachineTargetInTx(tx: Tx,
    session: Parameters<typeof readStoredCommittedSessionInputMachineTarget>[0],
    options?: PlacementResolutionOptions): Promise<PlacementResolution> {
    const stored = readStoredSessionMachineBinding(session);
    if (!stored) return undefined;
    const current = options && 'discloseToSessionOwner' in options
        ? await resolveSessionInputMachineTargetInTx(tx, stored, undefined, stored)
        : await resolveSessionInputMachineTargetInTx(tx, stored, options);
    if (current === 'access_removed') return current;
    return current && sameMachineTarget(current, stored) ? stored : undefined;
}

function isCanonicalAsciiAccountId(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const len = value.length;
    if (len === 0 || len > 191) return false;
    let hasNonSpace = false;
    for (let i = 0; i < len; i += 1) {
        const code = value.charCodeAt(i);
        // Printable ASCII (0x20..0x7e) is always 1 UTF-8 byte per code unit and NFC-normalized.
        if (code < 0x20 || code > 0x7e) return false;
        if (code !== 0x20) hasNonSpace = true;
    }
    return hasNonSpace;
}

function tryParseCanonicalStoredReceiptFast(value: unknown): SessionInputAdmissionReceiptV1 | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return undefined;
    const record = value as Record<string, unknown>;
    if (record.v !== 1) return undefined;
    if (record.issuer === 'authenticatedAccount') {
        const relationship = record.sessionRelationship;
        if (relationship !== 'owner' && relationship !== 'sharedEditor' && relationship !== 'sharedAdmin') {
            return undefined;
        }
        const actorAccountId = record.actorAccountId;
        if (!isCanonicalAsciiAccountId(actorAccountId)) return undefined;
        let keyCount = 0;
        for (const key in record) {
            if (key !== 'v' && key !== 'issuer' && key !== 'actorAccountId' && key !== 'sessionRelationship') {
                return undefined;
            }
            keyCount += 1;
        }
        if (keyCount !== 4) return undefined;
        return {
            v: 1,
            issuer: 'authenticatedAccount',
            actorAccountId,
            sessionRelationship: relationship,
        };
    }
    if (record.issuer === 'authenticatedMachine') {
        let keyCount = 0;
        for (const key in record) {
            if (key !== 'v' && key !== 'issuer') return undefined;
            keyCount += 1;
        }
        if (keyCount !== 2) return undefined;
        return { v: 1, issuer: 'authenticatedMachine' };
    }
    return undefined;
}

export function readStoredSessionInputAdmissionReceipt(value: unknown): SessionInputAdmissionReceiptV1 | undefined {
    if (value === null || value === undefined) return undefined;
    const fast = tryParseCanonicalStoredReceiptFast(value);
    if (fast !== undefined) return fast;
    const parsed = getStoredReceiptSchema().safeParse(value);
    return parsed.success ? parsed.data : undefined;
}

/** A Machine receipt identifies a person only after Home verified the sender. */
export function readVerifiedSessionInputActorAccountId(receipt: SessionInputAdmissionReceiptV1 | null | undefined): string | null {
    if (receipt?.issuer === 'authenticatedAccount' || receipt?.verifiedPresentUser) return receipt.actorAccountId ?? null;
    return null;
}

/** Provider effects use the receipt's selected tuple, not another usable Session publisher. */
export async function isSessionInputTargetCurrentForPublisherInTx(tx: Tx, value: unknown, publisher:
    | HomeSessionRuntimePlacement
    | Readonly<{ accountId: string; sessionId: string; machineId: string }>,
): Promise<boolean> {
    const receipt = readStoredSessionInputAdmissionReceipt(value);
    if (value != null && !receipt) return false;
    const target = receipt?.admittedTarget;
    // The effect has already fenced this Session's retained Home placement.
    // Its ordinary Pending rows must have an authenticated Account admission.
    if ('kind' in publisher) return receipt?.issuer === 'authenticatedAccount' && !target;
    if (!target) {
        // Released target-less input only predates foreign Machine placement.
        // Never infer a foreign target from another usable AccessKey tuple.
        const machine = await tx.machine.findUnique({ where: { id: publisher.machineId }, select: { accountId: true, replacedByMachineId: true } });
        return machine !== null && machine.accountId === publisher.accountId && machine.replacedByMachineId === null;
    }
    return target.accountId === publisher.accountId && target.sessionId === publisher.sessionId
        && target.machineId === publisher.machineId && await isCurrentSessionInputMachineTargetInTx(tx, target, { admittedWork: true });
}

export class SessionInputPermissionModesDisjointError extends Error {
    readonly code = 'permission_mode_not_granted' as const;
}

/** The sole server receipt builder; callers supply transaction-final admission. */
export function buildSessionInputAdmissionReceipt(input: (
    | Readonly<{ issuer: "authenticatedAccount"; access: EffectiveSessionAccess; verifiedPresentUser?: true; callerInputConstraints?: CallerInputConstraintsV1; admittedTarget?: SessionInputMachineTargetV1 }>
    | Readonly<{ issuer: "authenticatedMachine"; callerInputConstraints?: CallerInputConstraintsV1; admittedTarget?: SessionInputMachineTargetV1 }>
    ) & Readonly<{ nextTurnNote?: SessionInputAdmissionReceiptV1['nextTurnNote']; sentByEmbedVisitor?: EmbedVisitorSender }>,
): SessionInputAdmissionReceiptV1 {
    const models = input.callerInputConstraints?.models ?? null;
    let permissionModes = input.callerInputConstraints?.permissionModes ?? null;
    if (input.issuer === "authenticatedAccount" && input.access.level !== "owner"
        && !input.access.capabilities.approveRuntimePermissions) {
        permissionModes = permissionModes === null
            ? NON_BYPASSING_SESSION_PERMISSION_MODES
            : permissionModes.filter(mode => NON_BYPASSING_SESSION_PERMISSION_MODES.includes(mode));
        if (permissionModes.length === 0) throw new SessionInputPermissionModesDisjointError('permission_mode_not_granted');
    }
    const constraints = models !== null || permissionModes !== null
        ? { callerInputConstraints: { models, permissionModes } } : {};
    const sender = input.sentByEmbedVisitor ?? {};
    if (input.issuer === "authenticatedMachine") {
        return getReceiptSchema().parse({ v: 1, issuer: input.issuer, ...constraints, ...sender,
            ...(input.nextTurnNote ? { nextTurnNote: input.nextTurnNote } : {}),
            ...(input.admittedTarget ? { admittedTarget: input.admittedTarget } : {}) });
    }
    if (!input.access.capabilities.submitAgentInput || input.access.level === "view") {
        throw new TypeError("Session input admission requires current input capability");
    }
    return getReceiptSchema().parse({
        v: 1,
        issuer: input.issuer,
        actorAccountId: input.access.accountId,
        sessionRelationship: input.access.level === "owner" ? "owner"
            : input.access.level === "admin" ? "sharedAdmin" : "sharedEditor",
        ...(input.verifiedPresentUser ? { verifiedPresentUser: true } : {}),
        ...constraints,
        ...sender,
        ...(input.nextTurnNote ? { nextTurnNote: input.nextTurnNote } : {}),
        ...(input.admittedTarget ? { admittedTarget: input.admittedTarget } : {}),
    });
}

/** Who wrote the input, as far as starting a computer depends on it. */
export type InputStartSender = Pick<SessionInputAdmissionReceiptV1, 'sentByEmbedVisitor' | 'embedVisitorMayStartComputer'>;

/**
 * Accepted input starts a stopped cloud computer by itself, except an Embed visitor's: theirs starts only a computer of the
 * Embed owner's own that the Embed allows them, or the one the chat's owner asked for.
 */
export function mayInputStartComputer(sender: InputStartSender | undefined, computer: Readonly<{ actorAccountId: string; custodianAccountId: string }>): boolean {
    return !sender?.sentByEmbedVisitor || sender.embedVisitorMayStartComputer === 'any'
        || sender.embedVisitorMayStartComputer === 'own' && computer.custodianAccountId === computer.actorAccountId;
}

/** Shared transcript readers receive attribution, never the native-only private rule proof. */
export function projectSessionInputAdmissionReceipt(
    value: unknown,
    options?: Readonly<{ nativeAdmission: true }>,
): Readonly<{ inputAdmissionReceipt?: SessionInputAdmissionReceiptV1 }> {
    if (value === null || value === undefined) return {};
    const fast = tryParseCanonicalStoredReceiptFast(value);
    if (fast !== undefined) return { inputAdmissionReceipt: fast };
    let publicReceipt: unknown = value;
    if (typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if ('followSources' in record || 'followRelations' in record || 'verifiedPresentUser' in record
            || 'embedVisitorMayStartComputer' in record || 'startAskedByOwner' in record) {
            // Only the current publisher receives the sender fact. Follow custody and
            // who may start a computer for an input remain private to Home even in that reply.
            const { followSources: _privateFollowSources, followRelations: _privateFollowRelations,
                embedVisitorMayStartComputer: _privateEmbedChoice, startAskedByOwner: _privateStartAsk, verifiedPresentUser, ...attribution } = record;
            if (options?.nativeAdmission && 'verifiedPresentUser' in record) {
                publicReceipt = { ...attribution, verifiedPresentUser };
            } else if (record.issuer === 'authenticatedMachine' && 'verifiedPresentUser' in record) {
                const { actorAccountId: _actor, sessionRelationship: _relationship, ...machineAttribution } = attribution;
                publicReceipt = machineAttribution;
            } else {
                publicReceipt = attribution;
            }
        }
    }
    return { inputAdmissionReceipt: getStoredReceiptSchema().parse(publicReceipt) };
}

/**
 * Whether two stored receipts carry the same input admission. A waiting input can follow its Session to another
 * computer, and the person asking to start it can change. Publisher authority is checked against the current placement.
 */
export function isSameSessionInputAdmission(existing: SessionInputAdmissionReceiptV1 | null, current: SessionInputAdmissionReceiptV1 | null): boolean {
    const admitted = (receipt: SessionInputAdmissionReceiptV1 | null) => {
        if (!receipt) return null;
        const { admittedTarget, ...admission } = receipt;
        return {
            ...admission,
            startAskedByOwner: undefined,
            embedVisitorMayStartComputer: undefined,
            admittedTarget: admittedTarget && {
                homeId: admittedTarget.homeId,
                accountId: admittedTarget.accountId,
                sessionId: admittedTarget.sessionId,
            },
        };
    };
    return isDeepStrictEqual(admitted(existing), admitted(current));
}

/** Relationship changes never change the identity of an already admitted input. */
export function isSameSessionInputAdmissionIssuer(
    existing: SessionInputAdmissionReceiptV1,
    current: SessionInputAdmissionReceiptV1,
): boolean {
    return existing.issuer === current.issuer
        && existing.nextTurnNote === current.nextTurnNote
        && (existing.issuer === "authenticatedMachine"
            || current.issuer === "authenticatedAccount" && existing.actorAccountId === current.actorAccountId
                && existing.sentByEmbedVisitor === current.sentByEmbedVisitor)
        && (existing.admittedTarget === undefined ? current.admittedTarget === undefined
            : current.admittedTarget !== undefined
                && existing.admittedTarget.homeId === current.admittedTarget.homeId
                && existing.admittedTarget.accountId === current.admittedTarget.accountId
                && existing.admittedTarget.sessionId === current.admittedTarget.sessionId
                && existing.admittedTarget.machineId === current.admittedTarget.machineId
                && existing.admittedTarget.installationId === current.admittedTarget.installationId);
}
