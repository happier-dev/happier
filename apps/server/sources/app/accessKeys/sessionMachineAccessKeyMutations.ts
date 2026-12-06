import { MachineAccessRoleV1Schema, type MachineAdmission, type SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { buildMachineAdmissionFactsSelect, resolveMachineAdmissionFromFactsInTx, type MachineAdmissionFacts } from "@/app/machines/machineAccess";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { isPrismaErrorCode } from "@/storage/db";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';

async function acquireBindingMutationAccountsInTx(tx: Tx, binding: SessionMachineAccessKeyBinding): Promise<void> {
    const machine = await tx.machine.findUnique({ where: { id: binding.machineId }, select: { accountId: true } });
    await acquireAccountChangePublicationLocksInTx(tx, [binding.accountId, ...(machine ? [machine.accountId] : [])], { includeSingleAccount: true });
}

/**
 * Canonical `AccessKey(accountId, machineId, sessionId)` writer.
 *
 * `AccessKey` is the exact Account–Machine–Session correspondence consumed by
 * Session-scoped socket admission, so every writer goes through this service:
 * route handlers authenticate and parse, then call it, and transaction callers
 * compose it with their other writes. It never mints a Session/Machine binding
 * of its own — the tuple must already exist and the Machine must be available.
 *
 * Standalone callers open `inTx`; the same transaction owns admission and the tuple write.
 * Admission is decided once; the unique tuple and version CAS protect the writes
 * without Serializable predicate conflicts between unrelated Session bindings.
 */

export type SessionMachineAccessKeyBinding = Readonly<{
    accountId: string;
    machineId: string;
    sessionId: string;
}>;

export type SessionMachineAccessKeyRow = Readonly<{
    data: string;
    dataVersion: number;
    createdAt: Date;
    updatedAt: Date;
}>;

export type SessionMachineBindingState = "available" | "missing" | "access_removed";

export type CreateSessionMachineAccessKeyResult =
    | Readonly<{ ok: true; created: boolean; accessKey: SessionMachineAccessKeyRow }>
    | Readonly<{ ok: false; reason: "binding-not-found" | "already-exists" }>;

export type UpdateSessionMachineAccessKeyResult =
    | Readonly<{ ok: true; version: number }>
    | Readonly<{ ok: false; reason: "not-found" }>
    | Readonly<{
        ok: false;
        reason: "version-mismatch";
        currentVersion: number;
        currentData: string;
    }>;

export interface SessionMachineBindingFacts {
    readonly session: Readonly<{ accountId: string; originKind: string; originRunId: string | null }> | null;
    readonly machine: MachineAdmissionFacts | null;
}

type SessionMachineBindingAdmission = Readonly<{
    state: SessionMachineBindingState;
    receipt?: SocketRpcMachineAdmissionContextV1;
}>;

/** The Session must belong to the Account and the Machine must be available. */
export async function readSessionMachineBindingStateInTx(
    tx: Tx,
    binding: SessionMachineAccessKeyBinding,
    retainedAccessKeyFacts?: SessionMachineBindingFacts,
): Promise<SessionMachineBindingState> {
    return (await readSessionMachineBindingAdmissionInTx(tx, binding, retainedAccessKeyFacts)).state;
}

export async function readSessionMachineBindingAdmissionInTx(
    tx: Tx,
    binding: SessionMachineAccessKeyBinding,
    retainedAccessKeyFacts?: SessionMachineBindingFacts,
): Promise<SessionMachineBindingAdmission> {
    const facts = retainedAccessKeyFacts ?? await (async () => {
        const [session, machine] = await Promise.all([
            tx.session.findFirst({
                where: { id: binding.sessionId, accountId: binding.accountId },
                select: { accountId: true, originKind: true, originRunId: true },
            }),
            tx.machine.findUnique({
                where: { id: binding.machineId },
                select: withMachineContentSelect(buildMachineAdmissionFactsSelect(binding.accountId)),
            }).then(decodeMachineStoredContent),
        ]);
        return { session, machine };
    })();
    if (facts.session?.accountId !== binding.accountId) return { state: "missing" };
    // Finite Workflow work keeps its admitted assignment. The Run owner settles
    // that authority; ordinary Sessions still use current Machine admission.
    if (facts.session.originKind === 'run_step' && facts.session.originRunId
        && facts.machine?.installationId && classifyMachineAvailabilityState(facts.machine) === 'available') {
        const activeAssignment = await tx.automationRunAssignment.findFirst({ where: {
            runId: facts.session.originRunId, machineId: binding.machineId,
            admittedMachineInstallationId: facts.machine.installationId,
            run: { accountId: binding.accountId, workflowCustodyState: 'pending' },
        }, select: { admittedMachineRole: true } });
        if (activeAssignment) {
            const role = MachineAccessRoleV1Schema.safeParse(activeAssignment.admittedMachineRole);
            const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(facts.machine.account);
            return { state: 'available', ...(role.success && mode.status === 'ready' ? {
                receipt: { actorAccountId: binding.accountId, custodianAccountId: facts.machine.accountId,
                    machineId: binding.machineId, installationId: facts.machine.installationId,
                    role: role.data, encryptionMode: mode.mode },
            } : {}) };
        }
    }
    return readRequesterMachineAvailabilityInTx(tx, binding, facts.machine, retainedAccessKeyFacts !== undefined);
}

/** Only the uninstalled owned predecessor tuple predates C41 installation admission. */
async function readRequesterMachineAvailabilityInTx(
    tx: Tx,
    binding: SessionMachineAccessKeyBinding,
    machine: MachineAdmissionFacts | null,
    hasRetainedAccessKey: boolean,
): Promise<SessionMachineBindingAdmission> {
    if (machine?.accountId === binding.accountId && machine.installationId === null) {
        return { state: classifyMachineAvailabilityState(machine) === "available" ? "available" : "missing" };
    }
    const admission = await resolveMachineAdmissionFromFactsInTx(tx, machine, {
        actorAccountId: binding.accountId, machineId: binding.machineId,
    });
    if (admission.kind === "admitted") {
        const { kind: _kind, disconnectedDiagnostic: _diagnostic, ...receipt } = admission;
        return { state: "available", receipt };
    }
    return { state: projectSessionMachineAccessWithdrawal(admission, hasRetainedAccessKey && machine !== null) ?? "missing" };
}

/** A denied current grant only proves withdrawal alongside an exact retained binding to a known Machine. */
export function projectSessionMachineAccessWithdrawal(
    admission: MachineAdmission,
    hasRetainedBindingToMachine: boolean,
): 'access_removed' | undefined {
    if (hasRetainedBindingToMachine && admission.kind === 'denied' && admission.code === 'access_denied') return 'access_removed';
    return undefined;
}

export async function readSessionMachineAccessKeyInTx(
    tx: Tx,
    binding: SessionMachineAccessKeyBinding,
): Promise<SessionMachineAccessKeyRow | null> {
    return tx.accessKey.findUnique({
        where: { accountId_machineId_sessionId: { ...binding } },
        select: {
            data: true,
            dataVersion: true,
            createdAt: true,
            updatedAt: true,
        },
    });
}

/**
 * Returns the exact Session rooms whose socket admission depends on one
 * Machine's AccessKey tuples. Machine revoke/replacement uses this projection
 * before invalidating the Machine so the existing socket-room owner can evict
 * both established profiles after commit, including across server replicas.
 * The input Account is the Machine custodian; each returned Account is the
 * requester owning that Session's exact AccessKey tuple.
 */
export async function readMachineAccessKeySessionBindingsInTx(
    tx: Tx,
    binding: Readonly<{ accountId: string; machineId: string }>,
    options?: Readonly<{ activeSessionsOnly: true }>,
): Promise<Readonly<{ accountId: string; sessionId: string }>[]> {
    const bindings = await readMachineAccessKeySessionBindingsByMachineInTx(tx, {
        accountId: binding.accountId, machineIds: [binding.machineId],
    }, options);
    return bindings.get(binding.machineId) ?? [];
}

export async function readMachineAccessKeySessionBindingsByMachineInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; machineIds: readonly string[] }>,
    options?: Readonly<{ activeSessionsOnly: true }>,
): Promise<ReadonlyMap<string, Readonly<{ accountId: string; sessionId: string }>[]>> {
    const bindings = new Map<string, Readonly<{ accountId: string; sessionId: string }>[]>();
    for (const machineIds of portableQueryChunks({ values: [...new Set(input.machineIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.accessKey.findMany({
            where: { machineId: { in: [...machineIds] }, machine: { accountId: input.accountId },
                ...(options?.activeSessionsOnly ? { session: { active: true, archivedAt: null } } : {}) },
            select: { machineId: true, accountId: true, sessionId: true },
        });
        for (const { machineId, ...binding } of rows) {
            const machineBindings = bindings.get(machineId);
            if (machineBindings) machineBindings.push(binding);
            else bindings.set(machineId, [binding]);
        }
    }
    return bindings;
}

export async function createSessionMachineAccessKeyInTx(
    tx: Tx,
    params: SessionMachineAccessKeyBinding & Readonly<{
        data: string;
        /** Already-admitted finite work retains its captured Machine grant. */
        admittedMachineInstallationId?: string;
    }>,
): Promise<CreateSessionMachineAccessKeyResult> {
    const binding: SessionMachineAccessKeyBinding = {
        accountId: params.accountId,
        machineId: params.machineId,
        sessionId: params.sessionId,
    };

    await acquireBindingMutationAccountsInTx(tx, binding);

    const available = params.admittedMachineInstallationId === undefined
        ? await readSessionMachineBindingStateInTx(tx, binding) === 'available'
        : await (async () => {
            const [session, machine] = await Promise.all([
                tx.session.findFirst({ where: { id: binding.sessionId, accountId: binding.accountId }, select: { id: true } }),
                tx.machine.findUnique({ where: { id: binding.machineId }, select: { installationId: true, revokedAt: true, replacedByMachineId: true } }),
            ]);
            return session !== null && machine?.installationId === params.admittedMachineInstallationId
                && classifyMachineAvailabilityState(machine) === 'available';
        })();
    if (!available) {
        return { ok: false, reason: "binding-not-found" };
    }

    if (await readSessionMachineAccessKeyInTx(tx, binding)) {
        return { ok: false, reason: "already-exists" };
    }

    try {
        const accessKey = await tx.accessKey.create({
            data: { ...binding, data: params.data, dataVersion: 1 },
            select: {
                data: true,
                dataVersion: true,
                createdAt: true,
                updatedAt: true,
            },
        });
        return { ok: true, created: true, accessKey };
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2002")) throw error;

        // PostgreSQL aborts the transaction after a unique violation. Re-enter
        // through its existing replay owner before reading the winning tuple.
        throw new TransactionReplayRequiredError("session-machine-access-key-conflict");
    }
}

export async function updateSessionMachineAccessKeyDataInTx(
    tx: Tx,
    params: SessionMachineAccessKeyBinding & Readonly<{
        data: string;
        expectedVersion: number;
    }>,
): Promise<UpdateSessionMachineAccessKeyResult> {
    const binding: SessionMachineAccessKeyBinding = {
        accountId: params.accountId,
        machineId: params.machineId,
        sessionId: params.sessionId,
    };

    await acquireBindingMutationAccountsInTx(tx, binding);

    // The tuple already proves Session correspondence, so currentness here is
    // the Machine's availability.
    const machineState = await readSessionMachineBindingStateInTx(tx, binding);
    if (machineState !== "available") {
        return { ok: false, reason: "not-found" };
    }

    const current = await readSessionMachineAccessKeyInTx(tx, binding);
    if (!current) return { ok: false, reason: "not-found" };
    if (current.dataVersion !== params.expectedVersion) {
        return {
            ok: false,
            reason: "version-mismatch",
            currentVersion: current.dataVersion,
            currentData: current.data,
        };
    }

    const { count } = await tx.accessKey.updateMany({
        where: { ...binding, dataVersion: params.expectedVersion },
        data: {
            data: params.data,
            dataVersion: params.expectedVersion + 1,
            updatedAt: new Date(),
        },
    });

    if (count === 0) {
        const winner = await readSessionMachineAccessKeyInTx(tx, binding);
        if (!winner) return { ok: false, reason: "not-found" };
        return {
            ok: false,
            reason: "version-mismatch",
            currentVersion: winner.dataVersion,
            currentData: winner.data,
        };
    }

    return { ok: true, version: params.expectedVersion + 1 };
}
