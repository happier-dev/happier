import type { Socket } from "socket.io";

import type { ClientConnection } from "@/app/events/eventPayloadTypes";
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { observeSessionScopedBindingStage } from "@/app/monitoring/metrics/sessionBindingMetrics";
import { db } from "@/storage/db";
import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import type { Tx } from "@/storage/inTx";
import { readSessionMachineBindingAdmissionInTx, readSessionMachineBindingStateInTx, type SessionMachineBindingState } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { buildMachineAdmissionFactsSelect, projectActiveMachineAdmissionFromFacts } from '@/app/machines/machineAccess';
import { MACHINE_RESOURCE_FACTS_SELECT } from '@/app/machines/machineAccessFactsSelect';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { warn } from "@/utils/logging/log";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

/** One current exact tuple, with the facts its binding and Machine admission owners reuse. */
export async function readCurrentSessionScopedMachineAccessFactsInTx(params: Readonly<{
    tx: Tx; accountId: string; machineId: string; sessionId: string;
}>) {
    const access = await params.tx.accessKey.findUnique({
        where: { accountId_machineId_sessionId: {
            accountId: params.accountId, machineId: params.machineId, sessionId: params.sessionId,
        } },
        select: {
            machine: { select: withMachineContentSelect(buildMachineAdmissionFactsSelect(params.accountId)) },
            session: { select: { accountId: true, originKind: true, originRunId: true } },
        },
    });
    return access && { ...access, machine: decodeMachineStoredContent(access.machine) };
}

type CurrentSessionScopedMachineAccessFacts = Awaited<ReturnType<typeof readCurrentSessionScopedMachineAccessFactsInTx>>;

/** INIT admits current Use once. Continuations carry only the exact Session
 * binding; the receiver's TransferSessionStore owns the admitted operation.
 */
export async function readCurrentSessionScopedMachineAdmissionInTx(params: Readonly<{
    tx: Tx; accountId: string; machineId: string; sessionId: string;
    phase: 'init' | 'continuation';
}>): Promise<SocketRpcMachineAdmissionContextV1 | null> {
    if (params.phase === 'continuation') {
        const binding = await params.tx.accessKey.findUnique({
            where: { accountId_machineId_sessionId: {
                accountId: params.accountId, machineId: params.machineId, sessionId: params.sessionId,
            } },
            select: {
                session: { select: { accountId: true } },
                machine: { select: { accountId: true, installationId: true,
                    account: { select: { encryptionMode: true } } } },
            },
        });
        if (!binding || binding.session.accountId !== params.accountId || !binding.machine.installationId) return null;
        const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(binding.machine.account);
        if (mode.status !== 'ready') return null;
        // This role describes the held transfer; it grants no new Machine work.
        return { actorAccountId: params.accountId, custodianAccountId: binding.machine.accountId,
            machineId: params.machineId, installationId: binding.machine.installationId,
            role: binding.machine.accountId === params.accountId ? 'manage' : 'use', encryptionMode: mode.mode };
    }
    const facts = await readCurrentSessionScopedMachineAccessFactsInTx(params);
    if (!facts || facts.session.accountId !== params.accountId) return null;
    return projectActiveMachineAdmissionFromFacts(params.tx, facts.machine, params.accountId);
}


export type SessionScopedBindingProof = "owner-session" | "machine-access-key";

export type SessionScopedSocketBinding = Readonly<{
    sessionId: string;
    machineId: string | null;
    proof: SessionScopedBindingProof;
}>;

export type SessionScopedSocketBindingCacheWarmState = Readonly<{
    session: Readonly<{
        active: boolean;
    }>;
}>;

type SessionScopedBindingResolution =
    | Readonly<{ ok: true; binding: SessionScopedSocketBinding; cacheWarmState: SessionScopedSocketBindingCacheWarmState }>
    | Readonly<{ ok: false; statusCode: number; error: "invalid-session" | "invalid-session-access-key" }>;

/**
 * Proves at least one currently usable requester tuple without a nominated
 * Machine. Retained keys are not grants: the canonical binding owner rechecks
 * C41 for each foreign candidate. An unavailable first candidate cannot hide a
 * usable second Machine. The opaque key payload is never read.
 */
export async function hasCurrentMachineAccessForSessionInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sessionId: string;
}>): Promise<boolean> {
    const accessKeys = await params.tx.accessKey.findMany({
        where: {
            accountId: params.accountId,
            sessionId: params.sessionId,
            machine: { revokedAt: null, replacedByMachineId: null },
            session: { accountId: params.accountId },
        },
        select: {
            machineId: true,
            machine: { select: withMachineContentSelect(buildMachineAdmissionFactsSelect(params.accountId)) },
            session: { select: { accountId: true, originKind: true, originRunId: true } },
        },
    });
    for (const key of accessKeys) {
        if (key.session.accountId === params.accountId && await readSessionMachineBindingStateInTx(params.tx, {
            accountId: params.accountId, sessionId: params.sessionId, machineId: key.machineId,
        }, {
            session: key.session,
            machine: decodeMachineStoredContent(key.machine),
        }) === "available") return true;
    }
    return false;
}

type SessionScopedMachineBinding = Readonly<{
    tx: Tx;
    accountId: string;
    machineId: string;
    sessionId: string;
    rpcMethod?: string;
    /** See `readSessionMachineBindingAdmissionInTx`. */
    currentAccessOnly?: boolean;
    /** Prepared append already holds its Account/Session/resource parents. */
    lockAuthority?: boolean;
    currentFacts?: CurrentSessionScopedMachineAccessFacts;
}>;

export async function readCurrentSessionScopedMachineBindingInTx(params: SessionScopedMachineBinding): ReturnType<typeof readSessionMachineBindingAdmissionInTx> {
    if (params.lockAuthority && resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres') {
        const machines = await params.tx.$queryRawUnsafe<Array<{ id: string }>>('SELECT "id" FROM "Machine" WHERE "id" = $1 FOR SHARE', params.machineId);
        if (machines.length === 0) return { state: "missing" };
        const keys = await params.tx.$queryRawUnsafe<Array<{ accountId: string }>>(
            'SELECT "accountId" FROM "AccessKey" WHERE "accountId" = $1 AND "machineId" = $2 AND "sessionId" = $3 FOR SHARE',
            params.accountId, params.machineId, params.sessionId,
        );
        // An absent lookup does not lock a future tuple. Do not borrow a key
        // created after this authority read from the unlocked ordinary reread.
        if (keys.length === 0) return { state: "missing" };
    }
    const accessKey = !params.lockAuthority && params.currentFacts !== undefined
        ? params.currentFacts
        : await readCurrentSessionScopedMachineAccessFactsInTx(params);
    if (!accessKey || accessKey.session.accountId !== params.accountId
        || classifyMachineAvailabilityState(accessKey.machine) !== "available") return { state: "missing" };
    return readSessionMachineBindingAdmissionInTx(params.tx, params, accessKey);
}

async function readCurrentSessionScopedMachineAccessStateInTx(params: SessionScopedMachineBinding) {
    return (await readCurrentSessionScopedMachineBindingInTx(params)).state;
}

export async function readCurrentAttachedRunMachineAdmissionInTx(params: SessionScopedMachineBinding): Promise<SocketRpcMachineAdmissionContextV1 | null> {
    return (await readCurrentSessionScopedMachineBindingInTx(params)).receipt ?? null;
}

/** Revalidates the exact machine/session access relationship inside the caller's transaction. */
export async function hasCurrentSessionScopedMachineAccessInTx(params: SessionScopedMachineBinding): Promise<boolean> {
    return await readCurrentSessionScopedMachineAccessStateInTx(params) === "available";
}

type SessionActionRpcSourceBinding = Readonly<{
    accountId: string;
    machineId: string;
    installationId: string;
    sourceSessionId: string;
    targetSessionId?: string;
    /** Prepared publication already holds its Account/Session/resource parents. */
    lockAuthority?: boolean;
}>;

/** Current persisted half of the already-admitted publisher source proof. */
async function readCurrentSessionActionRpcSourceBindingInTx(tx: Tx, params: SessionActionRpcSourceBinding): Promise<SessionMachineBindingState> {
    let state: SessionMachineBindingState;
    if (params.lockAuthority) {
        const machine = await tx.machine.findUnique({ where: { id: params.machineId }, select: {
            installationId: true, kind: true, revokedAt: true, replacedByMachineId: true,
        } });
        if (classifyMachineAvailabilityState(machine) !== 'available'
            || machine?.kind === 'ephemeral_session_runner' || machine?.installationId !== params.installationId) return "missing";
        state = await readCurrentSessionScopedMachineAccessStateInTx({ tx, accountId: params.accountId,
            machineId: params.machineId, sessionId: params.sourceSessionId, lockAuthority: params.lockAuthority });
    } else {
        const currentFacts = await readCurrentSessionScopedMachineAccessFactsInTx({
            tx, accountId: params.accountId, machineId: params.machineId, sessionId: params.sourceSessionId,
        });
        if (!currentFacts || classifyMachineAvailabilityState(currentFacts.machine) !== 'available'
            || currentFacts.machine.kind === 'ephemeral_session_runner'
            || currentFacts.machine.installationId !== params.installationId) return "missing";
        state = await readCurrentSessionScopedMachineAccessStateInTx({ tx, accountId: params.accountId,
            machineId: params.machineId, sessionId: params.sourceSessionId, currentFacts });
    }
    if (state !== "available") return state;
    if (params.targetSessionId && params.targetSessionId !== params.sourceSessionId) {
        const target = await tx.session.findUnique({ where: { id: params.targetSessionId }, select: { accountId: true } });
        if (target?.accountId !== params.accountId) return "missing";
    }
    return "available";
}

export async function hasCurrentSessionActionRpcSourceBindingInTx(tx: Tx, params: SessionActionRpcSourceBinding): Promise<boolean> {
    return await readCurrentSessionActionRpcSourceBindingInTx(tx, params) === "available";
}

type InstalledSessionActionRpcSource = SessionActionRpcSourceBinding & Readonly<{
    resolveCurrentSessionMachine?: (input: Readonly<{ accountId: string; sessionId: string }>) => Promise<string | null>;
}>;

/** The installed daemon may attest original Session facts only while it hosts that Account's Session. */
export async function readCurrentSessionActionRpcSourceBinding(params: InstalledSessionActionRpcSource): Promise<SessionMachineBindingState> {
    if (!params.resolveCurrentSessionMachine) return "missing";
    const state = await readCurrentSessionActionRpcSourceBindingInTx(db, params);
    if (state !== "available") return state;
    try {
        return await params.resolveCurrentSessionMachine({ accountId: params.accountId, sessionId: params.sourceSessionId }) === params.machineId
            ? "available" : "missing";
    } catch { return "missing"; }
}

export async function hasCurrentSessionActionRpcSourceBinding(params: InstalledSessionActionRpcSource): Promise<boolean> {
    return await readCurrentSessionActionRpcSourceBinding(params) === "available";
}

function normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export async function resolveSessionScopedSocketBinding(params: Readonly<{
    userId: string;
    sessionId: string;
    machineId?: string | null;
}>): Promise<SessionScopedBindingResolution> {
    const sessionId = normalizeNonEmptyString(params.sessionId);
    const machineId = normalizeNonEmptyString(params.machineId);
    if (!sessionId) {
        return { ok: false, statusCode: 403, error: "invalid-session" };
    }

    if (!machineId) {
        const startedAt = Date.now();
        const session = await db.session.findUnique({
            where: { id: sessionId },
            select: { accountId: true, active: true },
        });
        if (!session || session.accountId !== params.userId) {
            observeSessionScopedBindingStage({
                stage: "owner_session_lookup",
                result: "error",
                durationMs: Date.now() - startedAt,
            });
            return { ok: false, statusCode: 403, error: "invalid-session" };
        }
        observeSessionScopedBindingStage({
            stage: "owner_session_lookup",
            result: "ok",
            durationMs: Date.now() - startedAt,
        });
        return {
            ok: true,
            binding: {
                sessionId,
                machineId: null,
                proof: "owner-session",
            },
            cacheWarmState: {
                session: {
                    active: session.active,
                },
            },
        };
    }

    const startedAt = Date.now();
    const rawAccessKey = await db.accessKey.findUnique({
            where: {
                accountId_machineId_sessionId: {
                    accountId: params.userId,
                    machineId,
                    sessionId,
                },
            },
            select: {
                machineId: true,
                session: {
                    select: {
                        active: true,
                        accountId: true,
                        originKind: true,
                        originRunId: true,
                    },
                },
                machine: {
                    select: withMachineContentSelect(buildMachineAdmissionFactsSelect(params.userId)),
                },
            },
        });
    const accessKey = rawAccessKey && { ...rawAccessKey, machine: decodeMachineStoredContent(rawAccessKey.machine) };
    const bindingFacts = accessKey && typeof accessKey.session?.accountId === "string"
        && Array.isArray((accessKey.machine as { grants?: unknown } | null)?.grants)
        ? accessKey
        : undefined;
    if (
        !accessKey
        || classifyMachineAvailabilityState(accessKey.machine) !== "available"
        || await readSessionMachineBindingStateInTx(db, { accountId: params.userId, sessionId, machineId }, bindingFacts) !== "available"
    ) {
        observeSessionScopedBindingStage({
            stage: "machine_access_key_lookup",
            result: "error",
            durationMs: Date.now() - startedAt,
        });
        return { ok: false, statusCode: 403, error: "invalid-session-access-key" };
    }
    observeSessionScopedBindingStage({
        stage: "machine_access_key_lookup",
        result: "ok",
        durationMs: Date.now() - startedAt,
    });

    return {
        ok: true,
        binding: {
            sessionId,
            machineId,
            proof: "machine-access-key",
        },
        cacheWarmState: {
            session: {
                active: accessKey.session.active,
            },
        },
    };
}

/**
 * The resource identity a connected socket's rooms and connection record are keyed by. A
 * Session-scoped socket uses the identity its handshake admitted, so Session-delete and
 * Machine revoke/replacement evictions (`getMachineBoundSessionSocketRoom`) reach it.
 */
export function resolveSocketResourceIdentity(data: unknown): Readonly<{ sessionId?: string; machineId?: string }> {
    const raw = (data ?? {}) as { sessionId?: unknown; machineId?: unknown };
    const binding = readSessionScopedSocketBinding({ data: raw });
    const sessionId = binding?.sessionId ?? (typeof raw.sessionId === "string" ? raw.sessionId : undefined);
    const machineId = binding ? binding.machineId ?? undefined
        : typeof raw.machineId === "string" ? raw.machineId : undefined;
    return { ...(sessionId !== undefined ? { sessionId } : {}), ...(machineId !== undefined ? { machineId } : {}) };
}

export function readSessionScopedSocketBinding(socket: Pick<Socket, 'data'>): SessionScopedSocketBinding | null {
    const binding = (socket.data as { sessionScopedBinding?: unknown } | undefined)?.sessionScopedBinding;
    if (!binding || typeof binding !== "object") return null;
    const candidate = binding as Record<string, unknown>;
    const sessionId = normalizeNonEmptyString(candidate.sessionId);
    const proof = candidate.proof === "machine-access-key" || candidate.proof === "owner-session"
        ? candidate.proof
        : null;
    const machineId = normalizeNonEmptyString(candidate.machineId);
    if (!sessionId || !proof) return null;
    if (proof === "machine-access-key" && !machineId) return null;
    return {
        sessionId,
        machineId,
        proof,
    };
}

function readSessionScopedRpcMethodSessionId(method: string): string | null {
    const lastColon = method.lastIndexOf(":");
    if (lastColon <= 0) {
        return null;
    }
    return normalizeNonEmptyString(method.slice(0, lastColon));
}

async function canUseSessionScopedRpcMethodWithMachineAccessKey(params: Readonly<{
    socket: Socket;
    accountId: string;
    method: string;
}>): Promise<boolean> {
    const binding = readSessionScopedSocketBinding(params.socket);
    if (!binding || binding.proof !== "machine-access-key") {
        return false;
    }

    const methodSessionId = readSessionScopedRpcMethodSessionId(params.method);
    if (methodSessionId !== binding.sessionId) {
        return false;
    }

    if (!binding.machineId) {
        return false;
    }

    // Connect admitted this Machine access for the socket's own Account; the access owner pushes
    // its withdrawal.
    return (params.socket.data as { userId?: unknown } | undefined)?.userId === params.accountId
        && !withdrawnSessionScopedMachineAccess.has(params.socket);
}

/**
 * Session-scoped sockets whose Machine access the access owner withdrew after connect admission.
 * Withdrawal arrives as `receiveMachineAccessLoss` (grant removal through `machineAccessEffects`,
 * Machine revoke, replacement or installation change; local and cluster). Machine revoke and
 * Session deletion also disconnect the bound socket. The admitted publisher keeps finishing its
 * work (ruling 2026-10-29); new RPC registration and calls are refused from the withdrawal on.
 */
const withdrawnSessionScopedMachineAccess = new WeakSet<object>();

type MachineAccessLossSubscription = (
    listener: (input: Readonly<{ accountId: string; machineId: string }>) => void,
) => () => void;

/** Subscribe before `confirmSessionScopedMachineAccess`; release on disconnect. */
export function watchSessionScopedMachineAccess(params: Readonly<{
    socket: Pick<Socket, 'data' | 'connected'>;
    accountId: string;
    onMachineAccessLoss: MachineAccessLossSubscription;
}>): () => void {
    const binding = readSessionScopedSocketBinding(params.socket);
    const machineId = binding?.proof === "machine-access-key" ? binding.machineId : null;
    if (!params.socket.connected || !machineId) return () => {};
    return params.onMachineAccessLoss(input => {
        if (input.accountId === params.accountId && input.machineId === machineId) {
            withdrawnSessionScopedMachineAccess.add(params.socket);
        }
    });
}

/**
 * One access read after the watch is registered closes the connect window: a withdrawal that
 * committed between the handshake admission read and the subscription is observed here.
 */
export async function confirmSessionScopedMachineAccess(params: Readonly<{
    socket: Pick<Socket, 'data'>;
    accountId: string;
}>): Promise<void> {
    const binding = readSessionScopedSocketBinding(params.socket);
    if (binding?.proof !== "machine-access-key" || !binding.machineId) return;
    if (!await hasCurrentSessionScopedMachineAccessInTx({
        tx: db, accountId: params.accountId, sessionId: binding.sessionId, machineId: binding.machineId,
    })) withdrawnSessionScopedMachineAccess.add(params.socket);
}

/**
 * Cluster backstop for the access-loss push: another node's withdrawal reaches this node as an
 * at-most-once Redis Pub/Sub `serverSideEmit`. When this node's adapter subscriber is ready again
 * (`onSocketClusterAdapterResubscribed`), re-read the access once for each local Session-scoped
 * socket that is still admitted, and withdraw any that lost it. Nothing runs on the RPC path.
 */
export async function reconfirmSessionScopedMachineAccess(sockets: Iterable<Pick<Socket, 'data'>>): Promise<void> {
    const candidatesByAccount = new Map<string, Array<{
        socket: Pick<Socket, 'data'>;
        binding: Readonly<{ sessionId: string; machineId: string }>;
    }>>();
    for (const socket of [...sockets]) {
        if (withdrawnSessionScopedMachineAccess.has(socket)) continue;
        const accountId = (socket.data as { userId?: unknown } | undefined)?.userId;
        if (typeof accountId !== "string") continue;
        const binding = readSessionScopedSocketBinding(socket);
        if (binding?.proof !== "machine-access-key" || !binding.machineId) continue;
        const list = candidatesByAccount.get(accountId);
        const entry = { socket, binding: { sessionId: binding.sessionId, machineId: binding.machineId } };
        if (list) list.push(entry);
        else candidatesByAccount.set(accountId, [entry]);
    }

    const tupleKey = (accountId: string, machineId: string, sessionId: string) =>
        `${accountId}\u0000${machineId}\u0000${sessionId}`;
    const factsByTuple = new Map<string, NonNullable<CurrentSessionScopedMachineAccessFacts>>();
    let crossAccountLoaded = false;
    const failedAccounts = new Set<string>();

    if (candidatesByAccount.size > 1) {
        const uniqueTuples = new Map<string, Readonly<{ accountId: string; machineId: string; sessionId: string }>>();
        for (const [accountId, entries] of candidatesByAccount) {
            for (const entry of entries) {
                const key = tupleKey(accountId, entry.binding.machineId, entry.binding.sessionId);
                if (!uniqueTuples.has(key)) {
                    uniqueTuples.set(key, {
                        accountId,
                        machineId: entry.binding.machineId,
                        sessionId: entry.binding.sessionId,
                    });
                }
            }
        }
        const foreignByAccount = new Map<string, Array<Readonly<{ machineId: string; sessionId: string }>>>();
        try {
            for (const tupleChunk of portableQueryChunks({
                values: [...uniqueTuples.values()],
                bindingsPerValue: 3,
                fixedBindings: 16,
            })) {
                const rows = await db.accessKey.findMany({
                    where: {
                        OR: tupleChunk.map(({ accountId, machineId, sessionId }) => ({
                            accountId,
                            machineId,
                            sessionId,
                        })),
                    },
                    select: {
                        accountId: true,
                        machineId: true,
                        sessionId: true,
                        machine: { select: withMachineContentSelect(MACHINE_RESOURCE_FACTS_SELECT) },
                        session: { select: { accountId: true, originKind: true, originRunId: true } },
                    },
                });
                for (const row of rows) {
                    if (row.machine.accountId === row.accountId) {
                        // Own-machine grants are always empty (`machine: { accountId: { not: actorAccountId } }`).
                        factsByTuple.set(tupleKey(row.accountId, row.machineId, row.sessionId), {
                            session: row.session,
                            machine: { ...decodeMachineStoredContent(row.machine), grants: [] },
                        });
                    } else {
                        let list = foreignByAccount.get(row.accountId);
                        if (!list) {
                            list = [];
                            foreignByAccount.set(row.accountId, list);
                        }
                        list.push({ machineId: row.machineId, sessionId: row.sessionId });
                    }
                }
            }
            for (const [accountId, pairs] of foreignByAccount) {
                try {
                    for (const pairChunk of portableQueryChunks({ values: pairs, bindingsPerValue: 2, fixedBindings: 16 })) {
                        const rows = await db.accessKey.findMany({
                            where: {
                                accountId,
                                OR: pairChunk.map(({ machineId, sessionId }) => ({ machineId, sessionId })),
                            },
                            select: {
                                machineId: true,
                                sessionId: true,
                                machine: { select: withMachineContentSelect(buildMachineAdmissionFactsSelect(accountId)) },
                                session: { select: { accountId: true, originKind: true, originRunId: true } },
                            },
                        });
                        for (const row of rows) {
                            factsByTuple.set(tupleKey(accountId, row.machineId, row.sessionId), {
                                session: row.session,
                                machine: decodeMachineStoredContent(row.machine),
                            });
                        }
                    }
                } catch {
                    failedAccounts.add(accountId);
                }
            }
            crossAccountLoaded = true;
        } catch {
            crossAccountLoaded = false;
        }
    }

    for (const [accountId, entries] of candidatesByAccount) {
        let batchLoaded = crossAccountLoaded && !failedAccounts.has(accountId);
        if (!batchLoaded) {
            const machineIds = [...new Set(entries.map(entry => entry.binding.machineId))];
            const sessionIds = [...new Set(entries.map(entry => entry.binding.sessionId))];
            batchLoaded = true;
            try {
                for (const machineChunk of portableQueryChunks({ values: machineIds, bindingsPerValue: 1, fixedBindings: 16 })) {
                    for (const sessionChunk of portableQueryChunks({
                        values: sessionIds,
                        bindingsPerValue: 1,
                        fixedBindings: machineChunk.length + 16,
                    })) {
                        const rows = await db.accessKey.findMany({
                            where: {
                                accountId,
                                machineId: { in: [...machineChunk] },
                                sessionId: { in: [...sessionChunk] },
                            },
                            select: {
                                machineId: true,
                                sessionId: true,
                                machine: { select: withMachineContentSelect(buildMachineAdmissionFactsSelect(accountId)) },
                                session: { select: { accountId: true, originKind: true, originRunId: true } },
                            },
                        });
                        for (const row of rows) {
                            factsByTuple.set(tupleKey(accountId, row.machineId, row.sessionId), {
                                session: row.session,
                                machine: decodeMachineStoredContent(row.machine),
                            });
                        }
                    }
                }
            } catch {
                batchLoaded = false;
            }
        }

        for (const { socket, binding } of entries) {
            if (withdrawnSessionScopedMachineAccess.has(socket)) continue;
            try {
                if (batchLoaded) {
                    const currentFacts = factsByTuple.get(tupleKey(accountId, binding.machineId, binding.sessionId)) ?? null;
                    if (!await hasCurrentSessionScopedMachineAccessInTx({
                        tx: db,
                        accountId,
                        sessionId: binding.sessionId,
                        machineId: binding.machineId,
                        currentFacts,
                    })) {
                        withdrawnSessionScopedMachineAccess.add(socket);
                    }
                } else {
                    await confirmSessionScopedMachineAccess({ socket, accountId });
                }
            } catch (error) {
                warn({ module: "session-scoped-binding", event: "access_reconfirm_failed", error },
                    "Session-scoped Machine access re-check after Redis resubscription failed; the access stays admitted");
            }
        }
    }
}

export async function canRegisterSessionScopedRpcMethod(params: Readonly<{
    socket: Socket;
    accountId: string;
    method: string;
}>): Promise<boolean> {
    const clientType = (params.socket.data as { clientType?: unknown } | undefined)?.clientType;
    if (clientType !== "session-scoped") {
        return true;
    }

    return canUseSessionScopedRpcMethodWithMachineAccessKey(params);
}

export async function canCallSessionScopedRpcMethod(params: Readonly<{
    socket: Socket;
    accountId: string;
    method: string;
}>): Promise<boolean> {
    const clientType = (params.socket.data as { clientType?: unknown } | undefined)?.clientType;
    if (clientType !== "session-scoped") {
        return true;
    }

    return canUseSessionScopedRpcMethodWithMachineAccessKey(params);
}

function readSessionScopedConnectionSessionId(connection: ClientConnection): string | null {
    if (connection.connectionType !== "session-scoped") return null;
    return normalizeNonEmptyString(connection.sessionId);
}

export function canTargetSessionFromSocket(params: Readonly<{
    socket: Socket;
    connection: ClientConnection;
    sessionId: string;
}>): boolean {
    const sessionId = normalizeNonEmptyString(params.sessionId);
    if (!sessionId) return false;
    if (params.connection.connectionType !== "session-scoped") {
        return true;
    }

    const bindingSessionId = readSessionScopedSocketBinding(params.socket)?.sessionId ?? null;
    const connectionSessionId = readSessionScopedConnectionSessionId(params.connection);
    const scopedSessionIds = [bindingSessionId, connectionSessionId].filter((value): value is string => value !== null);
    if (scopedSessionIds.length === 0) return false;
    return scopedSessionIds.every((scopedSessionId) => scopedSessionId === sessionId);
}

/**
 * Whether a socket may read a Session's Machine access key (`access-key-get`).
 *
 * Unlike RPC admission (`canUseSessionScopedRpcMethodWithMachineAccessKey`), which holds the connect-time
 * fact and reads no access per call, a Machine-bound Session-scoped socket re-reads its Machine access
 * here. This is deliberate: the request releases key material, it is one request (not a publisher
 * event), and its handler opens a read for the key anyway, so the live read costs one row on a path
 * that already reads. It also closes the one window the held fact leaves open, an access loss whose
 * cross-node push this node missed (until `reconfirmSessionScopedMachineAccess`), at the point where
 * a stale admission would hand out a secret. A withdrawal commits before it is pushed, so this read
 * refuses whenever the held fact would; the two differ only in that this one also sees a missed push.
 */
export async function canReadAccessKeyFromSessionScopedSocket(params: Readonly<{
    socket: Socket;
    connection: ClientConnection;
    sessionId: string;
    machineId: string;
}>): Promise<boolean> {
    const machineId = normalizeNonEmptyString(params.machineId);
    if (!machineId) {
        return false;
    }
    if (!canTargetSessionFromSocket(params)) {
        return false;
    }
    if (params.connection.connectionType !== "session-scoped") {
        return true;
    }

    const binding = readSessionScopedSocketBinding(params.socket);
    if (!binding || binding.proof !== "machine-access-key") {
        return true;
    }
    if (binding.machineId !== machineId) {
        return false;
    }

    return hasCurrentSessionScopedMachineAccessInTx({
        tx: db,
        accountId: params.connection.userId,
        machineId,
        sessionId: binding.sessionId,
    });
}

/** The connect-admitted Machine-bound publisher of exactly this Session. */
export function isMachineBoundPublisherSocketForSession(params: Readonly<{
    socket: Socket;
    connection: ClientConnection;
    sessionId: string;
}>): boolean {
    if (params.connection.connectionType !== "session-scoped" || !canTargetSessionFromSocket(params)) return false;
    const binding = readSessionScopedSocketBinding(params.socket);
    return binding?.proof === "machine-access-key" && binding.machineId !== null;
}
