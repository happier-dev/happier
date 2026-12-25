import { MachineAccessRoleV1Schema, type MachineAdmission, type SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import {
    buildMachineAdmissionFactsSelect,
    readMachineAdmissionFactsInTx,
    resolveMachineAdmissionFromFactsInTx,
    type MachineAdmissionFacts,
} from "@/app/machines/machineAccess";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { isPrismaErrorCode } from "@/storage/db";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { readMachineInstallationRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { isWorkflowRunHeldByMachine } from '@/app/workflows/workflowRunHeldByMachine';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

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
    /** The Session data key sealed to this Machine's installation (`machineInstallationDataKeyV1`). */
    machineEnvelope: Uint8Array | null;
    createdAt: Date;
    updatedAt: Date;
}>;

export type SessionMachineBindingState = "available" | "missing" | "access_removed";

export type CreateSessionMachineAccessKeyResult =
    | Readonly<{ ok: true; created: boolean; accessKey: SessionMachineAccessKeyRow }>
    | Readonly<{ ok: false; reason: "binding-not-found" | "already-exists" | "machine-recipient-unavailable" }>;

export type SetSessionMachineEnvelopeResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; reason: "not-found" | "already-set" | "machine-recipient-unavailable" }>;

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
    denial?: Extract<MachineAdmission, { kind: 'denied' }>;
}>;

type SessionMachineOperationBinding = SessionMachineAccessKeyBinding & Readonly<{
    rpcMethod?: string;
    /** The caller isn't the Run's own computer, so an open Run's assignment doesn't answer for it. */
    currentAccessOnly?: boolean;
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
    binding: SessionMachineOperationBinding,
    retainedAccessKeyFacts?: SessionMachineBindingFacts,
): Promise<SessionMachineBindingAdmission> {
    if (retainedAccessKeyFacts !== undefined) {
        return resolveSessionMachineBindingAdmissionFromFactsInTx(tx, binding, retainedAccessKeyFacts, retainedAccessKeyFacts);
    }
    const session = await tx.session.findFirst({
        where: { id: binding.sessionId, accountId: binding.accountId },
        select: { accountId: true, originKind: true, originRunId: true },
    });
    if (!session) return { state: "missing" };
    const machine = await tx.machine.findUnique({
        where: { id: binding.machineId },
        select: withMachineContentSelect(buildMachineAdmissionFactsSelect(binding.accountId)),
    }).then(decodeMachineStoredContent);
    return resolveSessionMachineBindingAdmissionFromFactsInTx(tx, binding, { session, machine }, undefined);
}

async function resolveSessionMachineBindingAdmissionFromFactsInTx(
    tx: Tx,
    binding: Parameters<typeof readSessionMachineBindingAdmissionInTx>[1],
    facts: SessionMachineBindingFacts,
    retainedAccessKeyFacts?: SessionMachineBindingFacts,
): Promise<SessionMachineBindingAdmission> {
    if (facts.session?.accountId !== binding.accountId) return { state: "missing" };
    // Finite Workflow work keeps its admitted assignment. The Run owner settles
    // that authority; ordinary Sessions still use current Machine admission.
    if (!binding.rpcMethod && !binding.currentAccessOnly && facts.session.originKind === 'run_step' && facts.session.originRunId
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
    binding: SessionMachineOperationBinding,
    machine: MachineAdmissionFacts | null,
    hasRetainedAccessKey: boolean,
): Promise<SessionMachineBindingAdmission> {
    if (!binding.rpcMethod && machine?.accountId === binding.accountId && machine.installationId === null) {
        return { state: classifyMachineAvailabilityState(machine) === "available" ? "available" : "missing" };
    }
    const admission = await resolveMachineAdmissionFromFactsInTx(tx, machine, {
        actorAccountId: binding.accountId, machineId: binding.machineId, rpcMethod: binding.rpcMethod,
    });
    if (admission.kind === "admitted") {
        const { kind: _kind, disconnectedDiagnostic: _diagnostic, ...receipt } = admission;
        return { state: "available", receipt };
    }
    return { state: projectSessionMachineAccessWithdrawal(admission, hasRetainedAccessKey && machine !== null) ?? "missing",
        ...(binding.rpcMethod ? { denial: admission } : {}) };
}

export async function readSessionMachineEnvelopeInTx(
    tx: Tx,
    binding: SessionMachineAccessKeyBinding,
): Promise<Uint8Array | null> {
    const row = await tx.accessKey.findUnique({
        where: { accountId_machineId_sessionId: binding },
        select: { machineEnvelope: true },
    });
    return row?.machineEnvelope ?? null;
}

/** A denied current grant only proves withdrawal alongside an exact retained binding to a known Machine. */
export function projectSessionMachineAccessWithdrawal(
    admission: MachineAdmission,
    hasRetainedBindingToMachine: boolean,
): 'access_removed' | undefined {
    if (hasRetainedBindingToMachine && admission.kind === 'denied' && admission.code === 'access_denied') return 'access_removed';
    return undefined;
}

const accessKeyRowSelect = {
    data: true,
    dataVersion: true,
    machineEnvelope: true,
    createdAt: true,
    updatedAt: true,
} as const;

/**
 * An installation envelope is admitted only as an X-Wing OTHER envelope for a
 * Machine the recipient owner currently admits. Home cannot open it; the
 * opening Machine checks the exact binding through the envelope context.
 */
async function admitMachineEnvelopeInTx(tx: Tx, { accountId, machineId, sessionId }: SessionMachineAccessKeyBinding, machineEnvelope: Uint8Array): Promise<boolean> {
    if (readEncryptedDataKeyEnvelopeV1Tag(machineEnvelope) !== ENCRYPTED_DATA_KEY_OTHER_TAG) return false;
    if ((await readMachineInstallationRecipientInTx(tx, { machineId })).status === "available") return true;
    // A cold computer was enrolled by the arm for one Run. It receives the key of that Run's step Sessions and no other.
    const step = await tx.session.findFirst({ where: { id: sessionId, accountId, originKind: 'run_step' }, select: { originRunId: true } });
    return !!step?.originRunId && await isWorkflowRunHeldByMachine({ accountId, runId: step.originRunId, machineId }, tx)
        && (await readMachineInstallationRecipientInTx(tx, { machineId, enrolledForRun: true })).status === "available";
}

export async function readSessionMachineAccessKeyInTx(
    tx: Tx,
    binding: SessionMachineAccessKeyBinding,
): Promise<SessionMachineAccessKeyRow | null> {
    return tx.accessKey.findUnique({
        where: { accountId_machineId_sessionId: { ...binding } },
        select: accessKeyRowSelect,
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

type CreateSessionMachineAccessKeyParams = Readonly<{ data: string }> & (
    | (SessionMachineAccessKeyBinding & Readonly<{
        newbornSession?: never;
        /** Already-admitted finite work retains its captured Machine grant. */
        admittedMachineInstallationId?: string;
        machineEnvelope?: Uint8Array;
    }>)
    | Readonly<{
        machineId: string;
        /** The row returned by the Session INSERT in this transaction. */
        newbornSession: NonNullable<SessionMachineBindingFacts["session"]> & Readonly<{ id: string }>;
        admittedMachineInstallationId?: never;
        machineEnvelope?: never;
    }>
);

export async function createSessionMachineAccessKeyInTx(
    tx: Tx,
    params: CreateSessionMachineAccessKeyParams,
): Promise<CreateSessionMachineAccessKeyResult> {
    const binding: SessionMachineAccessKeyBinding = params.newbornSession ? {
        accountId: params.newbornSession.accountId,
        machineId: params.machineId,
        sessionId: params.newbornSession.id,
    } : {
        accountId: params.accountId,
        machineId: params.machineId,
        sessionId: params.sessionId,
    };

    await acquireBindingMutationAccountsInTx(tx, binding);

    let available: boolean;
    if (params.newbornSession) {
        const machine = await readMachineAdmissionFactsInTx(tx, {
            actorAccountId: binding.accountId,
            machineId: binding.machineId,
        });
        const admission = await resolveSessionMachineBindingAdmissionFromFactsInTx(tx, binding, {
            session: params.newbornSession,
            machine,
        });
        available = admission.state === 'available';
    } else if (params.admittedMachineInstallationId === undefined) {
        available = await readSessionMachineBindingStateInTx(tx, binding) === 'available';
    } else {
        const session = await tx.session.findFirst({
            where: { id: binding.sessionId, accountId: binding.accountId },
            select: { id: true },
        });
        if (!session) {
            available = false;
        } else {
            const machine = await tx.machine.findUnique({
                where: { id: binding.machineId },
                select: { installationId: true, revokedAt: true, replacedByMachineId: true },
            });
            available = machine?.installationId === params.admittedMachineInstallationId
                && classifyMachineAvailabilityState(machine) === 'available';
        }
    }
    if (!available) {
        return { ok: false, reason: "binding-not-found" };
    }

    const existing = await tx.accessKey.findUnique({
        where: { accountId_machineId_sessionId: { ...binding } },
        select: { dataVersion: true },
    });
    if (existing) {
        return { ok: false, reason: "already-exists" };
    }
    if (params.machineEnvelope && !await admitMachineEnvelopeInTx(tx, binding, params.machineEnvelope)) {
        return { ok: false, reason: "machine-recipient-unavailable" };
    }

    try {
        const accessKey = await tx.accessKey.create({
            data: { ...binding, data: params.data, dataVersion: 1,
                ...(params.machineEnvelope ? { machineEnvelope: new Uint8Array(params.machineEnvelope) } : {}) },
            select: accessKeyRowSelect,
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

/**
 * Re-delivers a Session key to a Machine installation: handoff, resume on
 * another Machine, or after the installation was replaced (which clears the
 * envelope). Set once per installation, so a credential cannot replace a
 * working envelope with one that does not open.
 */
export async function setSessionMachineEnvelopeInTx(
    tx: Tx,
    params: SessionMachineAccessKeyBinding & Readonly<{ machineEnvelope: Uint8Array }>,
): Promise<SetSessionMachineEnvelopeResult> {
    const binding: SessionMachineAccessKeyBinding = {
        accountId: params.accountId,
        machineId: params.machineId,
        sessionId: params.sessionId,
    };
    await acquireBindingMutationAccountsInTx(tx, binding);
    if (await readSessionMachineBindingStateInTx(tx, binding) !== "available") return { ok: false, reason: "not-found" };
    if (!await admitMachineEnvelopeInTx(tx, binding, params.machineEnvelope)) {
        return { ok: false, reason: "machine-recipient-unavailable" };
    }
    const { count } = await tx.accessKey.updateMany({
        where: { ...binding, machineEnvelope: null },
        data: { machineEnvelope: new Uint8Array(params.machineEnvelope) },
    });
    if (count === 1) return { ok: true };
    return await readSessionMachineAccessKeyInTx(tx, binding) ? { ok: false, reason: "already-set" } : { ok: false, reason: "not-found" };
}
