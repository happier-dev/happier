import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ManagedCredentialInstallInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { TeamCredentialExecutionRunCurrentnessResolver } from '@/app/teams/credentials/providerBrokerAdmission';
import { admitProviderBrokerConsumerInTx } from '@/app/providers/brokerConsumerAdmission';
import { resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { admitTeamCredentialOperationBindingInTx, hasCompetingSessionTeamCredentialNativeDelivery, validateSessionTeamCredentialNativeCensusInTx } from '@/app/teams/credentials/sessionBinding';
import { readSessionTeamCredentialNativeSelectionInTx,
    readSessionTeamCredentialNativeSelectionsForManagedMachineInTx } from '@/app/teams/credentials/nativeDeliveryRead';
import { computeTeamCredentialNativeBindingReadDigestV1, type TeamCredentialNativeBindingReadRequestV1,
    type TeamCredentialNativeBindingReadResponseV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { DaemonProviderModelProjectionRequestV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { stampSessionTeamCredentialNativeDeliveryInTx } from '@/app/teams/credentials/sessionBinding';
import type { Fastify } from '@/app/api/types';
import { MachineProvisionerCheckResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import { hasBoundManagedLifecycle, ManagedMachineError, readManagedController, readManagedEnrollmentAccountId, readManagedLaunchReadableByHome,
    readManagedProjectionFactsInTx, requireManagedControllerFromFacts,
    type ManagedControllerFacts, type ManagedProjectionFacts, type StoredManagedMachine } from './managedRows';

const MANAGED_NATIVE_TARGET_CONTROLLER_SELECT = {
    id: true, accountId: true, kind: true, installationId: true, installationMlDsa65PublicKey: true, active: true,
    revokedAt: true, replacedByMachineId: true, account: { select: { status: true } },
} as const;

export type ManagedNativeCredentialTargetLookupInput = Readonly<{
    accountId: string;
    executionMachineId: string;
    resourceCustodianAccountId: string;
    homeId?: string;
    /** Optional preloaded managed row for the exact target (`null` means already known absent). */
    managed?: StoredManagedMachine | null;
    /** Optional exact managed machine id constraint (used by anchored census lookups). */
    managedId?: string;
}>;

export type ResolvedManagedNativeCredentialTarget = Readonly<{
    machine: StoredManagedMachine;
    launch: NonNullable<ReturnType<typeof readManagedLaunchReadableByHome>>;
    controller: NonNullable<ReturnType<typeof readManagedController>>;
    declaration: NonNullable<ReturnType<ManagedProjectionFacts['declarationFor']>>;
    guest: Readonly<{ machineId: string; installationId: string }>;
}>;

/** Exact plural placement owner shared by scalar target reads and fleet census validation.
 * Checks controller custody/availability before reading launch snapshots or plugin projections.
 * The provisioner's demanded runtime check remains a separate required fact. */
export async function readManagedNativeCredentialTargetsInTx(
    tx: Tx,
    inputs: readonly ManagedNativeCredentialTargetLookupInput[],
): Promise<Map<number, ResolvedManagedNativeCredentialTarget>> {
    const resolved = new Map<number, ResolvedManagedNativeCredentialTarget>();
    if (inputs.length === 0) return resolved;

    const guestsById = new Map<string, Readonly<{
        id: string;
        accountId: string;
        installationId: string | null;
        revokedAt: Date | null;
        replacedByMachineId: string | null;
    }>>();
    const executionMachineIds = [...new Set(inputs.map(item => item.executionMachineId))];
    for (const chunk of portableQueryChunks({ values: executionMachineIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const guests = await tx.machine.findMany({
            where: { id: chunk.length === 1 ? chunk[0]! : { in: [...chunk] } },
            select: { id: true, accountId: true, installationId: true, revokedAt: true, replacedByMachineId: true },
        });
        for (const guest of guests) guestsById.set(guest.id, guest);
    }

    type GuestMatchedEntry = Readonly<{
        index: number;
        input: ManagedNativeCredentialTargetLookupInput;
        guest: Readonly<{ machineId: string; installationId: string }>;
    }>;
    const guestMatched: GuestMatchedEntry[] = [];
    for (let index = 0; index < inputs.length; index += 1) {
        const input = inputs[index]!;
        const guest = guestsById.get(input.executionMachineId);
        if (!guest || !guest.installationId || guest.accountId !== input.accountId
            || classifyMachineAvailabilityState(guest) !== 'available') {
            continue;
        }
        guestMatched.push({
            index,
            input,
            guest: { machineId: guest.id, installationId: guest.installationId },
        });
    }
    if (guestMatched.length === 0) return resolved;

    const loadedManagedByEnrolledId = new Map<string, StoredManagedMachine[]>();
    const unpreloadedGuestIds = [...new Set(
        guestMatched
            .filter(entry => entry.input.managed === undefined)
            .map(entry => entry.guest.machineId),
    )];
    for (const chunk of portableQueryChunks({ values: unpreloadedGuestIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const rows = await tx.managedMachine.findMany({
            where: {
                enrolledMachineId: chunk.length === 1 ? chunk[0]! : { in: [...chunk] },
                archivedAt: null,
                allocation: 'bound',
                creationState: 'active',
            },
        });
        for (const row of rows) {
            if (!row.enrolledMachineId) continue;
            const list = loadedManagedByEnrolledId.get(row.enrolledMachineId) ?? [];
            list.push(row);
            loadedManagedByEnrolledId.set(row.enrolledMachineId, list);
        }
    }

    type HomeCandidate = Readonly<{
        index: number;
        machine: StoredManagedMachine;
        launch: ResolvedManagedNativeCredentialTarget['launch'];
        controller: NonNullable<ReturnType<typeof readManagedController>>;
        guest: Readonly<{ machineId: string; installationId: string }>;
    }>;
    const homeCandidates: HomeCandidate[] = [];
    for (const entry of guestMatched) {
        const machine = entry.input.managed !== undefined
            ? entry.input.managed
            : (loadedManagedByEnrolledId.get(entry.guest.machineId) ?? []).find(row =>
                row.custodianAccountId === entry.input.resourceCustodianAccountId
                && (!entry.input.homeId || row.homeId === entry.input.homeId)
                && (!entry.input.managedId || row.id === entry.input.managedId),
            ) ?? null;
        if (!machine
            || (entry.input.managedId && machine.id !== entry.input.managedId)
            || machine.enrolledMachineId !== entry.guest.machineId
            || machine.custodianAccountId !== entry.input.resourceCustodianAccountId
            || (entry.input.homeId && machine.homeId !== entry.input.homeId)
            || machine.archivedAt !== null
            || machine.allocation !== 'bound'
            || machine.creationState !== 'active'
            || !hasBoundManagedLifecycle(machine)
            || machine.desired === 'delete') {
            continue;
        }
        const launch = readManagedLaunchReadableByHome(machine);
        if (!launch) continue;
        // Native credential apply is a controller daemon effect; an Account-controlled
        // row has no controller and therefore no native delivery target.
        const controller = readManagedController(machine);
        if (!controller) continue;
        try {
            if (readManagedEnrollmentAccountId(machine) !== entry.input.accountId) continue;
        } catch (error) {
            if (error instanceof ManagedMachineError) continue;
            throw error;
        }
        homeCandidates.push({
            index: entry.index,
            machine,
            launch,
            controller,
            guest: entry.guest,
        });
    }
    if (homeCandidates.length === 0) return resolved;

    const currentHomeId = await readCurrentServerIdentityId(process.env, tx);
    const sameHomeCandidates = homeCandidates.filter(candidate => candidate.machine.homeId === currentHomeId);
    if (sameHomeCandidates.length === 0) return resolved;

    // Validate controller custody/availability before reading launch snapshots or plugin projections.
    const controllersById = new Map<string, ManagedControllerFacts>();
    const controllerMachineIds = [...new Set(sameHomeCandidates.map(candidate => candidate.controller.machineId))];
    for (const chunk of portableQueryChunks({ values: controllerMachineIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.machine.findMany({
            where: { id: chunk.length === 1 ? chunk[0]! : { in: [...chunk] } },
            select: MANAGED_NATIVE_TARGET_CONTROLLER_SELECT,
        });
        for (const row of rows) controllersById.set(row.id, row);
    }

    const projectionCandidates: HomeCandidate[] = [];
    for (const candidate of sameHomeCandidates) {
        try {
            requireManagedControllerFromFacts(
                { custodianAccountId: candidate.machine.custodianAccountId, controller: candidate.controller },
                controllersById.get(candidate.controller.machineId),
            );
            projectionCandidates.push(candidate);
        } catch (error) {
            if (error instanceof ManagedMachineError) continue;
            throw error;
        }
    }
    if (projectionCandidates.length === 0) return resolved;

    const projection = await readManagedProjectionFactsInTx(
        tx,
        projectionCandidates.map(candidate => ({
            homeId: candidate.machine.homeId,
            custodianAccountId: candidate.machine.custodianAccountId,
            controller: candidate.controller,
            provider: candidate.launch.provider,
        })),
    );
    for (const candidate of projectionCandidates) {
        const declaration = projection.declarationFor({
            homeId: candidate.machine.homeId,
            custodianAccountId: candidate.machine.custodianAccountId,
            controller: candidate.controller,
            provider: candidate.launch.provider,
        });
        if (declaration?.nativeCredentialDelivery) {
            resolved.set(candidate.index, {
                machine: candidate.machine,
                launch: candidate.launch,
                controller: candidate.controller,
                declaration,
                guest: candidate.guest,
            });
        }
    }
    return resolved;
}

/** Exact placement facts shared by catalog qualification and install admission.
 * The provisioner's demanded runtime check remains a separate required fact. */
export async function readManagedNativeCredentialTargetInTx(tx: Tx, input: Readonly<{
    accountId: string;
    executionMachineId: string;
    resourceCustodianAccountId: string;
    homeId?: string;
}>): Promise<ResolvedManagedNativeCredentialTarget | null> {
    return (await readManagedNativeCredentialTargetsInTx(tx, [input])).get(0) ?? null;
}

type ManagedNativeCredentialQualification = 'supported' | 'unsupported' | 'unavailable';

/** Demanded once by the caller's exact-Machine catalog batch or fresh install.
 * A declaration or missing/newer check fact never implies tenant support. */
export async function readManagedNativeCredentialQualification(app: Pick<Fastify, 'forwardRpcForUser'>,
    target: NonNullable<Awaited<ReturnType<typeof readManagedNativeCredentialTargetInTx>>>): Promise<ManagedNativeCredentialQualification> {
    const { machine, controller, launch } = target;
    const input = ManagedMachineActionInputSchemasV1['machines.provisioners.check'].parse({
        homeId: machine.homeId, controller,
        contribution: launch.provider,
        ...(launch.credentials ? { credentials: launch.credentials } : {}),
    });
    try {
        const response = await app.forwardRpcForUser({ userId: machine.custodianAccountId,
            method: `${controller.machineId}:machines.provisioners.check`, params: input });
        if (!response.ok) return 'unavailable';
        const checked = MachineProvisionerCheckResultV1Schema.safeParse(response.result);
        if (!checked.success || !checked.data.available) return 'unavailable';
        return checked.data.nativeCredentialDelivery?.status === 'supported' ? 'supported' : 'unsupported';
    } catch { return 'unavailable'; }
}

/** Existing Run-owner evidence, resolved before the authority transaction. */
export type ManagedCredentialConsumerCurrentness = Extract<Awaited<ReturnType<TeamCredentialExecutionRunCurrentnessResolver>>, { ok: true }>
    & Readonly<{ accountId: string; workerMachineId: string; executionRunId: string }>;

export interface ManagedCredentialDeliveryAuthorityInput {
    actorAccountId: string;
    machineId: string;
    request: ManagedCredentialInstallInputV1;
    authentication: SessionAccessAuthentication;
    sessionActionOrigin?: ExternalActionExecutionAuthorizationBindingV1['sessionActionOrigin'];
    sessionActionSource?: ExternalActionExecutionAuthorizationBindingV1['sessionActionSource'];
    managedCredentialConsumer?: ManagedCredentialConsumerCurrentness;
    /** Only a verified incumbent Home execution binding supplies this identity. */
    continuingRequestId?: string;
}

/** Exact accepted authority applies even when the requester owns the controller. */
async function readManagedCredentialDeliveryAuthority(tx: Tx, input: ManagedCredentialDeliveryAuthorityInput, readiness: 'ready' | 'pending' | 'submitted') {
    const request = input.request;
    const stored = await readSessionTeamCredentialNativeSelectionInTx(tx, { sessionId: request.sessionId });
    if (!stored.ok || stored.binding.accountId !== input.actorAccountId || readiness !== 'pending' && !stored.binding.delivery) return null;
    const accepted = stored.binding;
    const binding = accepted.safeFacet;
    const executionMachineId = accepted.providerModelSelection.executionMachineId;
    if (!executionMachineId || binding.managedId !== request.managedId || binding.bindingKey !== request.bindingKey
        || binding.sourceRevision !== request.expectedSourceRevision || binding.providerTicket !== request.expectedProviderTicket
        || accepted.resourceRevision !== request.expectedResourceRevision) return null;
    const target = await readManagedNativeCredentialTargetInTx(tx, { accountId: input.actorAccountId,
        executionMachineId, resourceCustodianAccountId: accepted.custodianAccountId,
        homeId: request.homeId });
    if (!target || target.machine.id !== request.managedId || target.machine.controllerMachineId !== input.machineId
        || target.machine.controllerInstallationId !== binding.controllerInstallationId
        || target.guest.installationId !== binding.guestInstallationId) return null;
    if (input.sessionActionOrigin && (input.sessionActionOrigin.caller.sessionId !== request.sessionId
        || input.sessionActionSource?.machineId !== target.guest.machineId
        || input.sessionActionSource.installationId !== target.guest.installationId)) return null;
    // Attached Runs borrow their owning Session's rule; they never retire it.
    if (request.operation === 'release' && request.executionRunId) return null;
    // A terminal report can settle only its already-submitted exact operation.
    // It cannot read material, qualify a new use, or submit another mutation.
    if (readiness === 'submitted') return accepted.submission
        && accepted.submission.requestId === input.continuingRequestId
        && accepted.submission.operation === (request.operation ?? 'install')
        ? { ...target, binding: accepted, admission: null } : null;
    const census = await readSessionTeamCredentialNativeSelectionsForManagedMachineInTx(tx, { managedId: target.machine.id });
    if (!census.ok) return null;
    const operation = request.operation ?? 'install';
    if (hasCompetingSessionTeamCredentialNativeDelivery(census.bindings, operation,
        input.continuingRequestId ? { sessionId: request.sessionId, requestId: input.continuingRequestId, operation } : undefined)) return null;
    const eligible = await validateSessionTeamCredentialNativeCensusInTx(tx, {
        accountId: input.actorAccountId, request, censusBindings: census.bindings, authentication: input.authentication,
    }, target);
    if (!eligible.ok) return null;
    // Exact installed lifetime cleanup reduces authority. Revoked consumption,
    // an ended Session or a disabled source must not prevent removing its rule.
    if (request.operation === 'release') {
        if (!accepted.delivery || accepted.installation === 'prepared') return null;
        return { ...target, binding: accepted, admission: null };
    }
    const run = input.managedCredentialConsumer;
    if (request.executionRunId && (!run || run.executionRunId !== request.executionRunId
        || run.parentSessionId !== request.sessionId || run.accountId !== input.actorAccountId
        || run.workerMachineId !== target.guest.machineId
        || run.teamCredentialProviderModel && (run.teamCredentialProviderModel.resourceId !== accepted.resourceId
            || run.teamCredentialProviderModel.deliveryMode !== 'vendor-native'))) return null;
    const consumer = await admitProviderBrokerConsumerInTx(tx, { accountId: input.actorAccountId,
        initiatorMachineId: target.guest.machineId,
        consumer: request.executionRunId ? { kind: 'execution_run', executionRunId: request.executionRunId }
            : { kind: 'session', sessionId: request.sessionId },
        executionRun: request.executionRunId ? run ?? null : null });
    if (!consumer.ok) return null;
    const admission = await admitTeamCredentialOperationBindingInTx(tx, {
        consumer: request.executionRunId
            ? { kind: 'execution_run', parentSessionId: request.sessionId, resourceId: accepted.resourceId }
            : { kind: 'session', sessionId: request.sessionId },
        accountId: input.actorAccountId, slot: { kind: 'provider_model' }, deliveryMode: 'vendor-native',
        expectedResourceRevision: request.expectedResourceRevision, authentication: input.authentication,
    });
    if (!admission.ok || admission.binding.resourceId !== accepted.resourceId
        || admission.custodianAccountId !== target.machine.custodianAccountId) return null;
    return { ...target, binding: accepted, admission };
}

export function readManagedCredentialDeliveryAuthorityInTx(tx: Tx, input: ManagedCredentialDeliveryAuthorityInput) {
    return readManagedCredentialDeliveryAuthority(tx, input, 'ready');
}

/** Private result settlement only; callers must verify the original installed root. */
export function readManagedCredentialDeliverySubmittedAuthorityInTx(tx: Tx, input: ManagedCredentialDeliveryAuthorityInput) {
    return readManagedCredentialDeliveryAuthority(tx, input, 'submitted');
}

/** Initial source preparation consumes the same accepted authority, not Action echoes. */
export function readManagedCredentialDeliveryPendingAuthorityInTx(tx: Tx, input: ManagedCredentialDeliveryAuthorityInput) {
    return readManagedCredentialDeliveryAuthority(tx, input, 'pending');
}

/** Home prepares only an accepted selection, outside its authority transaction.
 * The canonical writer re-derives the selected model/source from this actual
 * authenticated custodian response before final Action admission rereads it. */
export async function prepareManagedCredentialDeliveryForAction(app: Pick<Fastify, 'forwardRpcForUser'>,
    input: ManagedCredentialDeliveryAuthorityInput): Promise<boolean> {
    if (input.request.operation === 'release') return await inReadSnapshot(tx => readManagedCredentialDeliveryAuthorityInTx(tx, input)) !== null;
    const accepted = await inReadSnapshot(tx => readManagedCredentialDeliveryPendingAuthorityInTx(tx, input));
    if (!accepted?.admission || await readManagedNativeCredentialQualification(app, accepted) !== 'supported') return false;
    const binding = accepted.binding;
    const source = accepted.admission.sourceBinding;
    const selection = binding.providerModelSelection;
    if (source.kind !== 'provider_connection' || !selection.application) return false;
    const request = DaemonProviderModelProjectionRequestV1Schema.safeParse({ machineId: accepted.machine.controllerMachineId,
        agentTargetKey: selection.agentTargetKey, application: selection.application, sourceCatalog: true,
        refreshPolicy: 'current_only', currentSelection: { agentTargetKey: selection.agentTargetKey,
            providerConnectionId: source.connectionId, modelId: selection.modelId },
        providerConnection: { connectionId: source.connectionId,
            expectedConnectionSecurityFingerprint: source.connectionSecurityFingerprint },
        nativeSource: { resourceId: binding.resourceId, expectedResourceRevision: binding.resourceRevision },
    });
    if (!request.success) return false;
    try {
        const response = await app.forwardRpcForUser({ userId: binding.custodianAccountId,
            method: `${accepted.machine.controllerMachineId}:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`, params: request.data });
        if (!response.ok) return false;
        const projection = DaemonProviderModelProjectionResponseV1Schema.safeParse(response.result);
        if (!projection.success || projection.data.status !== 'success') return false;
        const stamped = await inTx(tx => stampSessionTeamCredentialNativeDeliveryInTx(tx, {
            sessionId: binding.sessionId, accountId: input.actorAccountId,
            response: projection.data, authentication: input.authentication,
        }));
        return stamped.ok;
    } catch { return false; }
}

/** Native installation never grants controller Use/Manage to its Session owner. */
export async function resolveManagedCredentialDeliveryMachineAdmissionInTx(tx: Tx,
    input: ManagedCredentialDeliveryAuthorityInput & Readonly<{ requireOnline?: boolean;
        /** Private signed-child issuer preparation only, never effect admission. */
        nativeCredentialSpawnPreparation?: true;
    }>) {
    const denied = { kind: 'denied', code: 'access_denied' } as const;
    const current = input.nativeCredentialSpawnPreparation === true
        ? await readManagedCredentialDeliveryPendingAuthorityInTx(tx, input)
        : await readManagedCredentialDeliveryAuthorityInTx(tx, input);
    if (!current) return denied;
    const controller = await resolveMachineAdmissionInTx(tx, { actorAccountId: current.machine.custodianAccountId,
        callerAuthority: input.authentication.authority, machineId: input.machineId,
        actionId: 'machines.managed.credentials.install', requiredRole: 'manage',
        ...(input.requireOnline === undefined ? {} : { requireOnline: input.requireOnline }) });
    return controller.kind === 'admitted' && controller.installationId === current.machine.controllerInstallationId
        ? { ...controller, actorAccountId: input.actorAccountId } : denied;
}

/** Same-row private borrow; it never probes a controller or materializes a source. */
export async function readManagedNativeCredentialBindingForGuestInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; homeId: string; request: TeamCredentialNativeBindingReadRequestV1;
    authentication: SessionAccessAuthentication;
}>): Promise<TeamCredentialNativeBindingReadResponseV1> {
    const unavailable = { status: 'unavailable', reason: 'binding_unavailable' } as const;
    const { proof, ...request } = input.request;
    if (request.homeId !== input.homeId) return unavailable;
    const guest = await tx.machine.findUnique({
        where: { id: request.machineId },
        select: { accountId: true, installationId: true, installationMlDsa65PublicKey: true, revokedAt: true, replacedByMachineId: true },
    });
    if (!guest || guest.accountId !== input.actorAccountId || guest.installationId !== request.installationId
        || !guest.installationMlDsa65PublicKey || classifyMachineAvailabilityState(guest) !== 'available'
        || !verifyMachineInstallationProof({ payload: { version: 1, accountId: input.actorAccountId,
            machineId: request.machineId, installationId: request.installationId,
            nativeCredentialBindingRead: { requestBodyDigest: computeTeamCredentialNativeBindingReadDigestV1(request) } },
            proof, publicKey: guest.installationMlDsa65PublicKey })) return unavailable;
    const stored = await readSessionTeamCredentialNativeSelectionInTx(tx, { sessionId: request.sessionId });
    // The confirmed removal deletes the binding. The same end of a Session, sent again, then has nothing left to do.
    if (!stored.ok && await tx.session.findFirst({ where: { id: request.sessionId, accountId: input.actorAccountId,
        teamCredentialBindings: { none: { nativeManagedId: { not: null } } } }, select: { id: true } })) {
        return { status: 'unavailable', reason: 'binding_removed' };
    }
    if (!stored.ok || stored.binding.accountId !== input.actorAccountId
        || stored.binding.resourceId !== request.resourceId || stored.binding.resourceRevision !== request.expectedResourceRevision
        || stored.binding.providerModelSelection.executionMachineId !== request.machineId) return unavailable;
    const accepted = stored.binding;
    const facet = accepted.safeFacet;
    if (facet.managedId !== request.managedId || facet.bindingKey !== request.bindingKey
        || facet.guestInstallationId !== request.installationId || facet.sourceRevision !== request.expectedSourceRevision
        || facet.providerTicket !== request.expectedProviderTicket) return unavailable;
    const target = await readManagedNativeCredentialTargetInTx(tx, { accountId: input.actorAccountId,
        executionMachineId: request.machineId, resourceCustodianAccountId: accepted.custodianAccountId, homeId: input.homeId });
    if (!target || target.machine.id !== facet.managedId
        || target.machine.controllerInstallationId !== facet.controllerInstallationId) return unavailable;
    const resource = await tx.teamCredentialResource.findUnique({ where: { id: request.resourceId }, select: { teamId: true } });
    if (resource?.teamId !== request.teamId) return unavailable;
    if (accepted.submission || accepted.installation === 'unknown') {
        return { status: 'unavailable', reason: 'installation_unknown' };
    }
    // This exact owning guest may inspect a no-effect birth after USE ends;
    // material disclosure below still requires current Session and Team admission.
    if (accepted.installation === 'prepared') return { status: 'prepared', binding: facet };
    const consumer = await admitProviderBrokerConsumerInTx(tx, { accountId: input.actorAccountId,
        initiatorMachineId: request.machineId, consumer: { kind: 'session', sessionId: request.sessionId }, executionRun: null });
    if (!consumer.ok) return unavailable;
    const admission = await admitTeamCredentialOperationBindingInTx(tx, {
        consumer: { kind: 'session', sessionId: request.sessionId }, accountId: input.actorAccountId,
        slot: { kind: 'provider_model' }, deliveryMode: 'vendor-native',
        expectedResourceRevision: request.expectedResourceRevision, authentication: input.authentication,
    });
    if (!admission.ok || admission.binding.resourceId !== request.resourceId
        || admission.custodianAccountId !== accepted.custodianAccountId) return unavailable;
    if (!accepted.delivery) return unavailable;
    return { status: 'ready', binding: facet, model: accepted.delivery.model, endpoint: accepted.delivery.endpoint,
        credentialTransport: accepted.delivery.credentialTransport, placeholder: accepted.delivery.placeholder };
}
