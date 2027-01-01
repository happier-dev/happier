import { applyManagedCreationScopeEndInTx } from './managedCreationBirth';
import { resolveManagedMachineRoles, type ManagedMachineRoles } from './managedRole';
import { doesHomeDeleteManagedMachine, hasStoredOpaquePresetEnvelope, isStoredOpaquePresetMachine, managedMachineProjectionSelect, NEVER_REPORTED_MACHINE, projectManagedMachineFull, projectManagedMachineOpaque, readAdmittedOpaquePresetLaunch } from './managedMachineProjection';
import type { output } from 'zod/mini';
import { type ManagedGetOutputV1Schema, type ManagedGetBatchInputV1, type ManagedGetBatchOutputV1, type ManagedMachineActionInputV1, type ManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { isManagedOpaquePresetResourceDependencyV1, isManagedOpaquePresetResourceDispositionV1, ManagedResourceDependencyV1Schema, type ManagedResourceDependencyV1, type ManagedResourceDispositionV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import { SharedSavedSecretRefV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { isManagedOpaquePresetMachineV1, redactManagedMachineCredentialReferences, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { projectAdmittedManagedMachinePresetForRecipientV1, projectManagedMachinePresetForRecipientV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { Prisma } from '@prisma/client';
import type { ManagedTargetRequesterV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { afterTx, inReadSnapshot, type Tx } from "@/storage/inTx";
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { isExternalActionRequestVersionAllowedForAccountModeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { listMachineCandidatesInTx, resolveEffectiveMachineAccessForMachinesInTx } from "@/app/machines/machineAccess";
import {
    MANAGED_CONTROLLER_ACCESS_SELECT, ManagedMachineError, readManagedMachineInTx, projectManagedMachine,
    invalidateManagedMachineInTx, readManagedLaunchSnapshot, sameManagedInput, type StoredManagedMachine, type ManagedPairingBinding,
    inManagedMachinePublicationTx, lockManagedCreationResourceInTx,
    projectManagedControllerAccess,
    readHeldRunStart, readManagedAdmissionState, readManagedBrokerRental,
    readManagedEnrollmentAccountId,
    hasPossibleManagedNativeResource, readStoredOpaquePresetLaunch,
    resolveManagedMachineRoleInTx, resolveManagedMachineRolesInTx, resolveManagedMachineRole, resolveManagedRowDeclarationInTx,
    withoutHostedTeardownCopyDataKey,
} from "./managedRows";
import { hasUniqueManagedNativeResourceInTx, readManagedNativeResourceCommitmentStatusInTx } from './nativeResourceIdentity';
import { clearHostedForegroundPairingInTx, projectHostedForegroundPairing } from './hostedForegroundPairing';
import { readTerminalRentalRefusal } from '@/app/sandboxes/homeComputeProviderStorage';
import { consumeUnclaimedTerminalAuthRequestInTx } from '@/app/api/routes/auth/terminalAuthRequestLifecycle';

/** Pairing approval retains one tuple for claim, registration and lifecycle revocation. */
export function readManagedPairingBinding(admittedInput: unknown): ManagedPairingBinding | null {
    return readManagedAdmissionState(admittedInput).managedPairingBinding ?? null;
}

/** Callers hold the registration Account lock; installed Machine credentials survive pending cleanup. */
export async function revokeUnboundManagedPairingSignInInTx(tx: Tx, input: Readonly<{ accountId: string; signInId: string }>): Promise<void> {
    if (await tx.machine.findUnique({ where: { signInId: input.signInId }, select: { id: true } })) return;
    await tx.accountSignIn.deleteMany({ where: { id: input.signInId, accountId: input.accountId } });
}

/** Retiring creation withdraws its unconsumed pairing, never the installed guest's sign-in. */
export async function revokePendingManagedPairingInTx(tx: Tx,
    row: Pick<StoredManagedMachine, 'admittedInput' | 'custodianAccountId' | 'enrolledMachineId'>): Promise<void> {
    if (row.enrolledMachineId) return;
    const binding = readManagedPairingBinding(row.admittedInput);
    if (!binding) return;
    if ('kind' in binding) {
        await consumeUnclaimedTerminalAuthRequestInTx(tx, binding.terminalAuthRequestId, 'replace');
        await clearHostedForegroundPairingInTx(tx, binding.terminalAuthRequestId);
    }
    await revokeUnboundManagedPairingSignInInTx(tx, {
        accountId: readManagedEnrollmentAccountId(row), signInId: binding.terminalAuthRequestId,
    });
}

type ManagedResourceDependencyTarget =
    | Readonly<{ kind: "account"; accountId: string; hostedIdsHandledByErasure?: ReadonlySet<string> }>
    | Readonly<{ kind: "plugin"; accountId: string; pluginId: string;
        controller?: Readonly<{ machineId: string; installationId: string }> }>
    | Readonly<{ kind: "connected-account"; accountId: string; ref: QualifiedConnectedAccountRef }>
    | Readonly<{ kind: "saved-secret"; resourceId: string }>;

/** Reads real retained custody, including archived and unavailable resources, without requiring a serving plugin. */
export async function readManagedResourceDependenciesInTx(tx: Tx, target: ManagedResourceDependencyTarget): Promise<ManagedResourceDependencyV1[]> {
    const machines = target.kind === "account"
        ? await tx.machine.findMany({ where: { accountId: target.accountId }, select: { id: true } }) : [];
    const secrets = target.kind === "account"
        ? await tx.savedSecretResource.findMany({ where: { ownerAccountId: target.accountId }, select: { id: true } }) : [];
    const machineIds = new Set(machines.map(machine => machine.id));
    // A computer the Home made from a Preset names the Saved Secret that links the Connected Account, never the account itself.
    const secretIds = new Set(target.kind === "connected-account"
        ? await (await import('@/app/account/savedSecrets/savedSecretResourceService')).listSavedSecretIdsLinkingConnectedAccountInTx(tx,
            { ownerAccountId: target.accountId, ref: target.ref })
        : secrets.map(secret => secret.id));
    const owned = target.kind === 'account' ? { custodianAccountId: target.accountId } : {};
    const read = (where: Prisma.ManagedMachineWhereInput) => tx.managedMachine.findMany({
        where: { allocation: { in: ["may-exist", "bound"] }, ...where,
            ...(target.kind === "plugin" ? { custodianAccountId: target.accountId } : {}),
            ...(target.kind === "plugin" && target.controller ? {
                controllerMachineId: target.controller.machineId, controllerInstallationId: target.controller.installationId,
            } : {}),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { ...managedMachineProjectionSelect, createdAt: true },
    });
    const rows = await read(target.kind === 'account' ? owned
        : target.kind === 'saved-secret'
            ? { bootstrapCredentialRef: jsonPathEquals(['resourceId'], target.resourceId) }
            : { presetId: null, ...(target.kind === 'connected-account' ? { custodianAccountId: target.accountId } : {}) });
    if (target.kind === 'account' || target.kind === 'connected-account') {
        // Keep the controller query's existing SQLite allowance for allocation,
        // custody exclusion, and compiler overhead near the portable bind limit.
        const fixedBindings = 6;
        // Custodian and controller selections are disjoint.
        for (const ids of portableQueryChunks({ values: [...machineIds], bindingsPerValue: 1, fixedBindings })) {
            rows.push(...await read({ controllerMachineId: { in: [...ids] }, NOT: owned }));
        }
        // Bootstrap references are selected by the owned secrets, never by
        // secret-owner Account on the retained allocation (shared references cross Accounts).
        // Each JSON equality binds path/value for comparison and type qualification.
        for (const ids of portableQueryChunks({ values: [...secretIds], bindingsPerValue: 4, fixedBindings })) {
            rows.push(...await read({ OR: ids.map(id => ({ bootstrapCredentialRef: jsonPathEquals(['resourceId'], id) })),
                NOT: target.kind === 'account' ? owned : { presetId: null } }));
        }
        rows.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id));
    }
    const dependencies: ManagedResourceDependencyV1[] = [];
    // A controller-owned allocation can also carry a matching bootstrap
    // reference; project it once after the bounded independent selections.
    const selectedRows = target.kind === 'account' ? new Map(rows.map(row => [row.id, row])).values() : rows;
    for (const row of selectedRows) {
        if (target.kind === "account" && target.hostedIdsHandledByErasure?.has(row.id)) continue;
        let matches: boolean;
        if (target.kind === 'account' || target.kind === 'saved-secret') {
            const bootstrap = SharedSavedSecretRefV1Schema.safeParse(row.bootstrapCredentialRef);
            matches = target.kind === 'account'
                ? row.custodianAccountId === target.accountId
                    || (row.controllerMachineId !== null && machineIds.has(row.controllerMachineId))
                    || (bootstrap.success && secretIds.has(bootstrap.data.resourceId))
                : bootstrap.success && bootstrap.data.resourceId === target.resourceId;
        } else if (row.presetId !== null) {
            // The read above selected it by the Saved Secret.
            matches = true;
        } else {
            const launch = readManagedLaunchSnapshot(row.launch);
            const credentials = launch?.credentials?.flatMap(credential => 'account' in credential ? [credential.account] : []) ?? [];
            matches = target.kind === 'plugin'
                ? launch?.provider.pluginId === target.pluginId || credentials.some(credential => credential.service.pluginId === target.pluginId)
                : credentials.some(credential => sameQualifiedConnectedAccountRef(credential, target.ref));
        }
        if (!matches) continue;
        // Preset Setup dependencies belong to the keyholding reference census.
        // Home reviews structural custody, including the separately stored bootstrap key.
        if (isStoredOpaquePresetMachine(row)) {
            const machine = projectManagedMachineOpaque(row);
            dependencies.push(ManagedResourceDependencyV1Schema.parse({
                managedId: machine.id, homeId: machine.homeId, custodianAccountId: machine.custodianAccountId,
                intentRevision: machine.intentRevision, controller: machine.controller,
                allocation: machine.allocation, observation: machine.observation, cleanup: machine.cleanup,
                opaquePreset: true,
            }));
            continue;
        }
        const machine = projectManagedMachineFull(row);
        dependencies.push(ManagedResourceDependencyV1Schema.parse({
            managedId: machine.id, homeId: machine.homeId, custodianAccountId: machine.custodianAccountId,
            intentRevision: machine.intentRevision, controller: machine.controller, provider: machine.launch.provider,
            allocation: machine.allocation, resource: machine.resource, nativeOperationRef: machine.nativeOperationRef,
            recovery: machine.recovery, observation: machine.observation, cleanup: machine.cleanup,
        }));
    }
    return dependencies;
}

export function acceptsManagedResourceDispositions(resources: readonly ManagedResourceDependencyV1[], dispositions: readonly ManagedResourceDispositionV1[] = []): boolean {
    if (resources.length !== dispositions.length) return false;
    const reviewed = new Map(dispositions.map(disposition => [disposition.managedId, disposition]));
    return reviewed.size === resources.length && resources.every(resource => {
        const disposition = reviewed.get(resource.managedId);
        if (isManagedOpaquePresetResourceDependencyV1(resource)) {
            return disposition !== undefined && isManagedOpaquePresetResourceDispositionV1(disposition)
                && disposition.responsibility === 'manual'
                && disposition.expectedIntentRevision === resource.intentRevision
                && disposition.expectedAllocation === resource.allocation;
        }
        return disposition !== undefined && !isManagedOpaquePresetResourceDispositionV1(disposition)
            && disposition.responsibility === "manual" && disposition.expectedIntentRevision === resource.intentRevision
            && disposition.expectedAllocation === resource.allocation
            && sameManagedInput(disposition.expectedResource, resource.resource)
            && sameManagedInput(disposition.expectedNativeOperationRef, resource.nativeOperationRef)
            && sameManagedInput(disposition.expectedRecovery, resource.recovery);
    });
}

async function requireHome(tx: Tx, homeId: string) {
    if (await readCurrentServerIdentityId(process.env, tx) !== homeId) throw new ManagedMachineError("permission_denied");
}
export async function requireManagedMachineAccessInTx(tx: Tx,
    row: Pick<StoredManagedMachine, 'admittedInput' | 'custodianAccountId' | 'controllerMachineId' | 'enrolledMachineId'>,
    actorAccountId: string, manage: boolean) {
    if (!manage && isManagedMachineCreator(row, actorAccountId)) return;
    const role = await resolveManagedMachineRoleInTx(tx, row, actorAccountId);
    if (!role || (manage && role !== "manage")) throw new ManagedMachineError("permission_denied");
}
/** Only explicit admitted requester identity grants creation-scoped access. */
export function isManagedMachineCreator(row: Pick<StoredManagedMachine, 'admittedInput'>, actorAccountId: string): boolean {
    const admission = readManagedAdmissionState(row.admittedInput);
    return admission.enrollmentAccountId === actorAccountId && !admission.resourceBoundSessionEnded;
}
/** Current Home fact consumed by target checkout and the finite locality probe. */
export async function hasManagedRequesterRepositoryCacheInTx(tx: Tx, row: StoredManagedMachine,
    requesterAccountId: string): Promise<boolean> {
    const admission = readManagedAdmissionState(row.admittedInput);
    if (row.archivedAt || row.creationState !== 'active' || row.allocation !== 'bound'
        || row.retention === null || typeof row.retention !== 'object' || !('kind' in row.retention)
        || row.retention.kind !== 'until-delete' || row.desired !== 'start'
        || admission.acquisitionMode !== 'resource-bound' || admission.enrollmentAccountId !== requesterAccountId) return false;
    if (isStoredOpaquePresetMachine(row)) {
        return admission.resourceIdentityCommitment !== undefined
            && await readManagedNativeResourceCommitmentStatusInTx(tx, row, admission.resourceIdentityCommitment) === 'unique';
    }
    if (row.resource === null) return false;
    const declaration = await resolveManagedRowDeclarationInTx(tx, row);
    const identityPath = declaration?.provisioner.resourceIdentityPath;
    if (!identityPath) return false;
    // Opaque preset rows keep native identity sealed; an older peer may refer to this resource.
    const opaquePeer = await tx.managedMachine.findFirst({ where: {
        id: { not: row.id }, homeId: row.homeId, custodianAccountId: row.custodianAccountId,
        controllerMachineId: row.controllerMachineId, controllerInstallationId: row.controllerInstallationId,
        presetId: { not: null }, allocation: 'bound', creationState: 'active', archivedAt: null,
        admittedInput: jsonPathEquals(['acquisitionMode'], 'resource-bound'),
    }, select: { id: true } });
    if (opaquePeer) return false;
    const resource = projectManagedMachine(row).resource;
    return resource !== undefined && await hasUniqueManagedNativeResourceInTx(tx, row, resource, identityPath);
}
/** The retained target decides admission at the boundary of native work. */
export async function admitsManagedTargetInTx(tx: Tx, row: StoredManagedMachine,
    target: ManagedTargetRequesterV1, purpose?: 'exec'): Promise<boolean> {
    if (row.archivedAt || row.creationState !== 'active') return false;
    const { requesterAccountId, committedSessionId, committedRunId } = target;
    if (target.repositoryPresence) {
        return hasManagedRequesterRepositoryCacheInTx(tx, row, requesterAccountId);
    }
    const roles = await resolveManagedMachineRolesInTx(tx, row, requesterAccountId);
    if (purpose === 'exec') return roles.guestActivityRole === 'manage';
    if (!committedRunId && roles.resourceRole === 'manage') return true;
    const admission = readManagedAdmissionState(row.admittedInput);
    if (committedRunId && admission.acquisitionMode !== 'resource-bound') return false;
    if (admission.acquisitionMode === 'resource-bound') {
        if (!(committedSessionId || committedRunId) || !isManagedMachineCreator(row, requesterAccountId)) return false;
        if (admission.reuseIdle && !await hasManagedRequesterRepositoryCacheInTx(tx, row, requesterAccountId)) return false;
        if (committedRunId) {
            return Boolean(await tx.automationRun.findFirst({ where: { id: committedRunId, accountId: requesterAccountId,
                managedCreationId: row.id, finishedAt: null, workflowAcceptedSnapshotEnvelope: { not: null },
            }, select: { id: true } }));
        }
        if (!committedSessionId) return false;
        return Boolean(await tx.session.findFirst({ where: { id: committedSessionId, accountId: requesterAccountId,
            managedCreationId: row.id, archivedAt: null }, select: { id: true } }));
    }
    return roles.resourceRole !== null;
}
/** Creation recovery/cancellation does not grant native power or controller management. */
export async function requireManagedCreationAccessInTx(tx: Tx,
    row: Parameters<typeof requireManagedMachineAccessInTx>[1], actorAccountId: string): Promise<'creator' | 'manage'> {
    if (isManagedMachineCreator(row, actorAccountId)) return 'creator';
    await requireManagedMachineAccessInTx(tx, row, actorAccountId, true);
    return 'manage';
}
type ManagedMachineActorFacts = Readonly<{ roles: ManagedMachineRoles; creator: boolean }>;

async function readManagedMachineActorFactsInTx(tx: Tx, row: StoredManagedMachine, actorAccountId: string): Promise<ManagedMachineActorFacts> {
    return { roles: await resolveManagedMachineRolesInTx(tx, row, actorAccountId), creator: isManagedMachineCreator(row, actorAccountId) };
}

function canReadManagedMachine({ roles, creator }: ManagedMachineActorFacts): boolean {
    return roles.resourceRole !== null || creator;
}

export async function getManagedMachine(params: Readonly<{ actorAccountId: string; input: ManagedMachineActionInputV1<"machines.managed.get">;
    enrolledMachineId?: string; includeForegroundPairing?: boolean; includeBrokerRental?: boolean }>): Promise<output<typeof ManagedGetOutputV1Schema>> {
    const { input, actorAccountId } = params;
    return await inReadSnapshot(async tx => {
        await requireHome(tx, input.homeId);
        if ('creationRequestId' in input) {
            if (params.enrolledMachineId !== undefined) throw new ManagedMachineError('managed_not_found');
            const row = await tx.managedMachine.findUnique({ where: { homeId_admittedActionRequestId: {
                homeId: input.homeId, admittedActionRequestId: input.creationRequestId,
            } } });
            if (!row) throw new ManagedMachineError('managed_not_found');
            const root = readManagedAdmissionState(row.admittedInput).continuation?.workflowRoot;
            const facts = await readManagedMachineActorFactsInTx(tx, row, actorAccountId);
            // Reservation custody and replay of the original Workflow request have distinct authority.
            let retainedWorkflowRoot: typeof root;
            if (root?.binding.accountId === actorAccountId && root.binding.serverIdentityId === input.homeId && canReadManagedMachine(facts)) {
                const account = await tx.account.findUnique({ where: { id: actorAccountId }, select: { encryptionMode: true } });
                const mode = account && resolveEffectiveAccountEncryptionModeFromAccountRow(account);
                if (mode?.status === 'ready' && isExternalActionRequestVersionAllowedForAccountModeV1({
                    accountEncryptionMode: mode.mode, envelopeVersion: root.envelope.v,
                })) retainedWorkflowRoot = root;
            }
            if (facts.roles.resourceRole !== 'manage' && !retainedWorkflowRoot && (root || !facts.creator)) {
                throw new ManagedMachineError('managed_not_found');
            }
            const read = await projectManagedMachineReadWithActorFactsInTx(tx, row, facts, actorAccountId);
            const retained = { ...withEnrollmentRecovery(read, row),
                ...(retainedWorkflowRoot ? { retainedWorkflowRoot } : {}) };
            if ('machine' in retained && row.creationState === 'canceled' && params.includeBrokerRental
                && facts.creator && readManagedBrokerRental(readManagedAdmissionState(row.admittedInput))) {
                const hold = await tx.hostedSandboxLease.findUnique({
                    where: { managedMachineId: row.id, accountId: actorAccountId, status: 'failed' },
                    select: { resource: true },
                });
                const refusal = readTerminalRentalRefusal(hold?.resource);
                if (refusal) return { ...retained, machine: { ...retained.machine, startRefusal: refusal.errorCode } };
            }
            return retained;
        }
        const row = await readManagedMachineInTx(tx, input);
        const read = await readExactManagedMachineForActorInTx(tx, row, actorAccountId, params.enrolledMachineId);
        return withEnrollmentRecovery(read, row);
    });

    function withEnrollmentRecovery(read: ManagedMachineReadV1, row: StoredManagedMachine): output<typeof ManagedGetOutputV1Schema> {
        if (!('machine' in read)) return read;
        const foregroundPairing = params.includeForegroundPairing ? projectHostedForegroundPairing(row, actorAccountId) : undefined;
        if (foregroundPairing) return { ...read, foregroundPairing };
        if (!params.includeBrokerRental || readManagedEnrollmentAccountId(row) !== actorAccountId) return read;
        const admitted = readManagedAdmissionState(row.admittedInput);
        const job = readManagedBrokerRental(admitted);
        return job && admitted.brokerRentalAnswer ? { ...read, brokerRental: { job, answer: admitted.brokerRentalAnswer } } : read;
    }
}

async function projectManagedMachineReadWithActorFactsInTx(tx: Tx, row: StoredManagedMachine, facts: ManagedMachineActorFacts, actorAccountId: string) {
    return projectManagedMachineReadForActor(row, await projectManagedMachineWithActorFactsInTx(tx, row, facts, actorAccountId), actorAccountId);
}

async function readExactManagedMachineForActorInTx(tx: Tx, row: StoredManagedMachine | undefined, actorAccountId: string, enrolledMachineId?: string) {
    if (!row || (enrolledMachineId !== undefined && row.enrolledMachineId !== enrolledMachineId)) {
        throw new ManagedMachineError('managed_not_found');
    }
    const facts = await readManagedMachineActorFactsInTx(tx, row, actorAccountId);
    if (!canReadManagedMachine(facts)) throw new ManagedMachineError('permission_denied');
    return projectManagedMachineReadWithActorFactsInTx(tx, row, facts, actorAccountId);
}

type ManagedControllerAccessRow = Parameters<typeof projectManagedControllerAccess>[0];

function isRetainedBrokerRentalStart(row: StoredManagedMachine, admitted: ReturnType<typeof readManagedAdmissionState>): boolean {
    return row.controllerMachineId === null && row.creationState === 'active' && row.archivedAt === null
        && row.desired === 'start' && Boolean(readManagedBrokerRental(admitted));
}

async function readNeverReportedBrokerRentalMachinesInTx(tx: Tx, rows: readonly StoredManagedMachine[], actorAccountId: string): Promise<Set<string>> {
    const enrolledIds = rows.flatMap(row =>
        row.enrolledMachineId && isManagedMachineCreator(row, actorAccountId)
            && isRetainedBrokerRentalStart(row, readManagedAdmissionState(row.admittedInput)) ? [row.enrolledMachineId] : [],
    );
    const neverReported = new Set<string>();
    for (const ids of portableQueryChunks({ values: enrolledIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const machines = await tx.machine.findMany({
            where: { id: { in: [...ids] }, ...NEVER_REPORTED_MACHINE }, select: { id: true },
        });
        for (const machine of machines) neverReported.add(machine.id);
    }
    return neverReported;
}

/** A computer the Home makes names the request, and the Run, it is made for, to the person who made that request and nobody else.
 * The list leaves it out of a computer made without a preset: no Run makes one. */
function withCreationRequest<Machine extends ManagedMachineV1>(row: StoredManagedMachine, machine: Machine, creator: boolean,
    neverReported: ReadonlySet<string>): Machine {
    if (!creator) return machine;
    if (row.controllerMachineId !== null) return { ...machine, creationRequestId: row.admittedActionRequestId };
    const admitted = readManagedAdmissionState(row.admittedInput);
    const brokerRentalPending = isRetainedBrokerRentalStart(row, admitted)
        && (row.enrolledMachineId === null || neverReported.has(row.enrolledMachineId));
    const runStart = readHeldRunStart(admitted.homeCreation?.agentStart);
    const source = runStart?.workflowRun.source;
    const title = runStart?.workflowRun.metadata?.title;
    const workflow = source?.kind === 'saved' ? source.definitionId : source?.kind === 'catalog' || source?.kind === 'repo' ? source.workflow
        : source?.kind === 'inline' ? source.sourceArtifactId : undefined;
    return { ...machine, creationRequestId: row.admittedActionRequestId, ...(brokerRentalPending ? { brokerRentalPending: true as const } : {}),
        ...(runStart && machine.homeCreation ? { homeCreation: { ...machine.homeCreation,
        run: { runId: runStart.workflowRun.runId, ...(title ? { title } : {}), ...(workflow ? { workflow } : {}) } } } : {}) };
}

/** Who may send the managing computer a request about this one: a request is sealed for that computer. */
function mayReachManagedController(row: StoredManagedMachine, { roles, creator }: ManagedMachineActorFacts): boolean {
    return creator || roles.guestActivityRole === 'manage' || roles.guestActivityRole === 'use' && row.wakeOnAcceptedMessage;
}

function projectManagedMachineWithController(row: StoredManagedMachine, facts: ManagedMachineActorFacts,
    controller: ManagedControllerAccessRow, neverReported: ReadonlySet<string>, admittedRole?: 'manage'): ManagedMachineV1 {
    const machine = projectManagedMachine(row);
    const { roles, creator } = facts;
    const role = roles.guestActivityRole;
    const viewerMachine = (admittedRole ?? roles.resourceRole) === 'manage'
        ? machine : redactManagedMachineCredentialReferences(machine);
    const projected = withCreationRequest(row, role ? { ...viewerMachine, guestActivityRole: role } : viewerMachine, creator, neverReported);
    if (!mayReachManagedController(row, facts) || !row.controllerMachineId || !row.controllerInstallationId) return projected;
    const controllerAccess = projectManagedControllerAccess(controller, { installationId: row.controllerInstallationId });
    return { ...projected, ...(controllerAccess ? { controllerAccess } : {}) };
}

export async function getManagedMachineBatch({ actorAccountId, input }: Readonly<{
    actorAccountId: string; input: ManagedGetBatchInputV1;
}>): Promise<ManagedGetBatchOutputV1> {
    return inReadSnapshot(async tx => {
        await requireHome(tx, input.homeId);
        const managedIds = [...new Set(input.managedIds)];
        const rowsById = new Map<string, StoredManagedMachine>();
        for (const ids of portableQueryChunks({ values: managedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.managedMachine.findMany({ where: { homeId: input.homeId, id: { in: [...ids] } } });
            for (const row of rows) rowsById.set(row.id, row);
        }
        const loadedRows = [...rowsById.values()];
        const access = await resolveEffectiveMachineAccessForMachinesInTx(tx, {
            machineIds: loadedRows.flatMap(row => row.custodianAccountId === actorAccountId ? []
                : [row.controllerMachineId, row.enrolledMachineId].filter((id): id is string => id !== null)),
            accountIds: [actorAccountId],
        });
        const factsById = new Map<string, ManagedMachineActorFacts>();
        const controllerIds: string[] = [];
        for (const row of loadedRows) {
            const roles = resolveManagedMachineRoles(row, actorAccountId,
                row.controllerMachineId ? access.get(row.controllerMachineId)?.get(actorAccountId) ?? null : null,
                row.enrolledMachineId ? access.get(row.enrolledMachineId)?.get(actorAccountId) ?? null : null);
            const facts: ManagedMachineActorFacts = { roles, creator: isManagedMachineCreator(row, actorAccountId) };
            factsById.set(row.id, facts);
            if (canReadManagedMachine(facts) && mayReachManagedController(row, facts)
                && row.controllerMachineId && row.controllerInstallationId) {
                controllerIds.push(row.controllerMachineId);
            }
        }
        const controllersById = new Map<string, ManagedControllerAccessRow>();
        for (const ids of portableQueryChunks({ values: [...new Set(controllerIds)], bindingsPerValue: 1, fixedBindings: 0 })) {
            const controllers = await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: {
                id: true, ...MANAGED_CONTROLLER_ACCESS_SELECT,
            } });
            for (const controller of controllers) controllersById.set(controller.id, controller);
        }
        const neverReported = await readNeverReportedBrokerRentalMachinesInTx(tx, loadedRows, actorAccountId);
        return { items: managedIds.map(managedId => {
            const row = rowsById.get(managedId);
            if (!row) return { managedId, code: 'managed_not_found' as const };
            const facts = factsById.get(row.id)!;
            if (!canReadManagedMachine(facts)) return { managedId, code: 'permission_denied' as const };
            const controller = row.controllerMachineId ? controllersById.get(row.controllerMachineId) ?? null : null;
            return { managedId, read: projectManagedMachineReadForActor(row, projectManagedMachineWithController(row, facts, controller, neverReported), actorAccountId) };
        }) };
    });
}
/** Private native custody and public creator results share one actor-aware projection. */
export async function projectManagedMachineForActorInTx(tx: Tx, row: StoredManagedMachine, actorAccountId: string, admittedRole?: 'manage'): Promise<ManagedMachineV1> {
    return projectManagedMachineWithActorFactsInTx(tx, row, await readManagedMachineActorFactsInTx(tx, row, actorAccountId), actorAccountId, admittedRole);
}

async function projectManagedMachineWithActorFactsInTx(tx: Tx, row: StoredManagedMachine,
    facts: ManagedMachineActorFacts, actorAccountId: string, admittedRole?: 'manage'): Promise<ManagedMachineV1> {
    const needsController = mayReachManagedController(row, facts) && row.controllerMachineId && row.controllerInstallationId;
    const controller = needsController
        ? await tx.machine.findUnique({ where: { id: row.controllerMachineId! }, select: MANAGED_CONTROLLER_ACCESS_SELECT })
        : null;
    const neverReported = await readNeverReportedBrokerRentalMachinesInTx(tx, [row], actorAccountId);
    return projectManagedMachineWithController(row, facts, controller, neverReported, admittedRole);
}
/**
 * Account reads of an opaque preset never disclose the audience.  The stored
 * carrier is exact for this allocation revision, while the recipient envelope
 * is projected by the protocol owner for just the authenticated reader.
 */
export function projectManagedMachineReadForActor(
    row: Pick<StoredManagedMachine, 'presetId' | 'launch'>,
    machine: ManagedMachineV1,
    actorAccountId: string,
): ManagedMachineReadV1 {
    if (!isManagedOpaquePresetMachineV1(machine)) return machine;
    const { content, recipients } = readStoredOpaquePresetLaunch(row.launch);
    return {
        machine,
        presetContent: projectManagedMachinePresetForRecipientV1({ content, recipients, recipientAccountId: actorAccountId }),
    };
}
export async function projectManagedMachineReadForActorInTx(tx: Tx, row: StoredManagedMachine, actorAccountId: string, admittedRole?: 'manage'): Promise<ManagedMachineReadV1> {
    return projectManagedMachineReadForActor(row, await projectManagedMachineForActorInTx(tx, row, actorAccountId, admittedRole), actorAccountId);
}
export async function listManagedMachines(params: Readonly<{ actorAccountId: string; input: ManagedMachineActionInputV1<"machines.managed.list"> }>) {
    const { input } = params;
    return await inReadSnapshot(async tx => {
        await requireHome(tx, input.homeId);
        // Retiring a controller must not conceal the custodian's retained managed
        // resources, including archived history and outstanding native cleanup.
        const { sandboxController } = input;
        const candidates = input.enrolledMachineId || sandboxController ? undefined
            : await listMachineCandidatesInTx(tx, params.actorAccountId, { includeRevokedOwned: true });
        // Home, creator JSON path/value and Prisma pagination accompany each ID set.
        const selections = candidates ? portableQueryChunks({ values: candidates, bindingsPerValue: 2,
            fixedBindings: 6 + (input.presetId ? 1 : 0) }) : [];
        const rowsById = new Map<string, StoredManagedMachine>();
        for (const [index, ids] of (selections.length ? selections : [undefined]).entries()) {
            const selected = await tx.managedMachine.findMany({ where: { homeId: input.homeId,
            ...(input.presetId ? { presetId: input.presetId } : {}),
            ...(input.enrolledMachineId ? { enrolledMachineId: input.enrolledMachineId } : {}),
            ...(sandboxController ? {
                controllerMachineId: sandboxController.machineId,
                controllerInstallationId: sandboxController.installationId,
                admittedInput: jsonPathEquals(['acquisitionMode'], 'resource-bound'),
            } : {}),
            ...(candidates ? { OR: [
                ...(ids ? [{ controllerMachineId: { in: [...ids] } }, { enrolledMachineId: { in: [...ids] } }] : []),
                ...(index === 0 ? [{ admittedInput: jsonPathEquals(['enrollmentAccountId'], params.actorAccountId) },
                    { custodianAccountId: params.actorAccountId, controllerMachineId: null }] : []),
            ] } : {}),
            ...(sandboxController ? { archivedAt: null }
                : input.archived === 'all' ? {} : { archivedAt: input.archived ? { not: null } : null }),
            }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
            for (const row of selected) rowsById.set(row.id, row);
        }
        const rows = [...rowsById.values()].sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime()
            || left.id.localeCompare(right.id));
        const access = await resolveEffectiveMachineAccessForMachinesInTx(tx, {
            machineIds: rows.flatMap(row => row.custodianAccountId === params.actorAccountId ? []
                : [row.controllerMachineId, row.enrolledMachineId].filter((id): id is string => id !== null)),
            accountIds: [params.actorAccountId],
        });
        const role = (row: StoredManagedMachine) => resolveManagedMachineRole(row, params.actorAccountId,
            row.controllerMachineId ? access.get(row.controllerMachineId)?.get(params.actorAccountId) ?? null : null,
            row.enrolledMachineId ? access.get(row.enrolledMachineId)?.get(params.actorAccountId) ?? null : null);
        const accessible = rows.filter(row => isManagedMachineCreator(row, params.actorAccountId)
            || role(row));
        const neverReported = await readNeverReportedBrokerRentalMachinesInTx(tx, accessible, params.actorAccountId);
        return { machines: accessible.map(row => {
            // The owning Account can consume current snapshots written at managed admission.
            // Shared rows use the checked stored reader.
            if (row.custodianAccountId === params.actorAccountId) {
                if (row.presetId === null && !hasStoredOpaquePresetEnvelope(row.launch)) return projectManagedMachineFull(row, 'owned-inventory');
                if (row.presetRevision !== null && isStoredOpaquePresetMachine(row)) {
                    const launch = readAdmittedOpaquePresetLaunch(row.launch);
                    return {
                        machine: withCreationRequest(row, projectManagedMachineOpaque(row, launch), isManagedMachineCreator(row, params.actorAccountId), neverReported),
                        presetContent: projectAdmittedManagedMachinePresetForRecipientV1({ ...launch, recipientAccountId: params.actorAccountId }),
                    };
                }
            }
            const machine = projectManagedMachine(row);
            const projected = role(row) === 'manage' ? machine : redactManagedMachineCredentialReferences(machine);
            return projectManagedMachineReadForActor(row, withCreationRequest(row, projected, isManagedMachineCreator(row, params.actorAccountId), neverReported), params.actorAccountId);
        }) };
    });
}
/** Cancellation retires creation; only the existing intent owner can perform native cleanup. */
export async function cancelManagedCreation(params: Readonly<{ actorAccountId: string; input: ManagedMachineActionInputV1<"machines.managed.cancel"> }>,
    options: Readonly<{ onlyIfUnsubmitted?: boolean; admittedCreationRecovery?: true }> = {}) {
    const { input } = params;
    return await inManagedMachinePublicationTx(input, async tx => {
        const row = await readManagedMachineInTx(tx, input);
        await requireHome(tx, input.homeId);
        if (!options.admittedCreationRecovery) await requireManagedCreationAccessInTx(tx, row, params.actorAccountId);
        return { machine: await cancelManagedCreationInTx(tx, row, params.actorAccountId, input.expectedIntentRevision, options) };
    });
}

export async function cancelManagedCreationInTx(tx: Tx, row: StoredManagedMachine, actorAccountId: string, expectedIntentRevision: number,
    options: Readonly<{ onlyIfUnsubmitted?: boolean; admittedCreationRecovery?: true }>,
    stoppedAdmission?: ReturnType<typeof readManagedAdmissionState>): Promise<ManagedMachineV1> {
    // A refused dispatch can retire only work which never crossed submit.
    // The allocation predicate below shares that boundary with native admission.
    if (options.onlyIfUnsubmitted && (row.allocation !== 'unsubmitted'
        || row.creationState !== 'active' || row.intentRevision !== expectedIntentRevision)) {
        return projectManagedMachineForActorInTx(tx, row, actorAccountId);
    }
    const admitted = stoppedAdmission ?? readManagedAdmissionState(row.admittedInput);
    if (admitted.workspaceAttachment) throw new ManagedMachineError('native_intent_unsupported');
    if (row.intentRevision !== expectedIntentRevision) throw new ManagedMachineError("intent_changed");
    if (row.creationState !== "active") return projectManagedMachineForActorInTx(tx, row, actorAccountId);
    if (row.enrolledMachineId) throw new ManagedMachineError("intent_changed");
    const possibleResource = hasPossibleManagedNativeResource(row);
    const changed = await tx.managedMachine.updateMany({ where: { id: row.id, intentRevision: expectedIntentRevision, creationState: "active", enrolledMachineId: null,
        ...(options.onlyIfUnsubmitted ? { allocation: 'unsubmitted' } : {}),
    }, data: {
        creationState: "canceled", intentRevision: { increment: 1 }, desired: "delete", desiredWhen: "now", desiredAfterMs: null,
        ...(stoppedAdmission ? { admittedInput: stoppedAdmission } : {}),
        ...(!possibleResource
            ? {
                allocation: "confirmed-absent",
                ...(admitted.hostedTeardownCopyDataKeySealed !== undefined
                    ? { admittedInput: withoutHostedTeardownCopyDataKey(admitted) } : {}),
            }
            : { cleanup: { disposition: "pending", reason: "creation_canceled" } }),
    } });
    if (changed.count !== 1 && !options.onlyIfUnsubmitted) throw new ManagedMachineError("intent_changed");
    if (changed.count === 1) await revokePendingManagedPairingInTx(tx, row);
    // Home's hosted worker owns cleanup of a funded row: its possible allocation, and the hours held for it.
    // Its own cleanup (admittedCreationRecovery) is already that work: waking it would race a second cleanup.
    if (changed.count === 1 && !options.admittedCreationRecovery && doesHomeDeleteManagedMachine(row)) {
        afterTx(tx, () => emitHostedPresetWake({ kind: 'lifecycle' }));
    }
    const current = await tx.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
    await invalidateManagedMachineInTx(tx, current);
    return projectManagedMachineForActorInTx(tx, current, actorAccountId);
}

/** Withdraw this exact retained press, or hand Stop over to its already admitted Run. */
export async function cancelManagedWaitingRun(actorAccountId: string, input: Readonly<{ homeId: string; managedId: string; runId: string }>) {
    return inManagedMachinePublicationTx(input, async tx => {
        await requireHome(tx, input.homeId);
        await lockManagedCreationResourceInTx(tx, input.managedId);
        const row = await readManagedMachineInTx(tx, input);
        if (row.controllerMachineId !== null || row.custodianAccountId !== actorAccountId || !isManagedMachineCreator(row, actorAccountId)) {
            throw new ManagedMachineError('permission_denied');
        }
        const admitted = readManagedAdmissionState(row.admittedInput);
        const { homeCreation } = admitted;
        if (readHeldRunStart(homeCreation?.agentStart)?.workflowRun.runId === input.runId) {
            if (homeCreation?.errorCode === 'creation_canceled') {
                return { machine: await projectManagedMachineForActorInTx(tx, row, actorAccountId) };
            }
            const stoppedAdmission = { ...admitted, homeCreation: { errorCode: 'creation_canceled', agentStart: homeCreation?.agentStart } };
            if (!row.enrolledMachineId && row.creationState === 'active') {
                return { machine: await cancelManagedCreationInTx(tx, row, actorAccountId, row.intentRevision, {}, stoppedAdmission) };
            }
            const current = await tx.managedMachine.update({ where: { id: row.id }, data: { admittedInput: stoppedAdmission } });
            if (admitted.workflowRunId === input.runId) {
                await applyManagedCreationScopeEndInTx(tx, {
                    managedId: row.id, accountId: actorAccountId, endedAt: Date.now(),
                    source: { kind: 'run', source: { kind: 'workflow_run', runId: input.runId } }, cancelled: true,
                });
                const ended = await readManagedMachineInTx(tx, input);
                return { machine: await projectManagedMachineForActorInTx(tx, ended, actorAccountId) };
            }
            await invalidateManagedMachineInTx(tx, current);
            return { machine: await projectManagedMachineForActorInTx(tx, current, actorAccountId) };
        }
        const run = await tx.automationRun.findFirst({ where: { id: input.runId, accountId: actorAccountId, originKind: 'direct',
            OR: [{ managedCreationId: row.id }, ...(row.enrolledMachineId ? [{ assignments: { some: { machineId: row.enrolledMachineId } } }] : [])],
        }, select: { revision: true, state: true } });
        if (!run) throw new ManagedMachineError('intent_changed');
        const machine = await projectManagedMachineForActorInTx(tx, row, actorAccountId);
        return run.state === 'cancelled' ? { machine } : { machine, runRevision: run.revision };
    });
}
