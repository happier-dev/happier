import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

import {
    readStoppedComputerFilesDeletionWarningAt, reportStoppedComputerFilesDeletionNotices, type StoppedComputerFilesDeletion,
} from '@/app/activity/managedComputerNoticeEpisodes';
import { readStoredManagedRetention } from '@/app/machines/managed/managedMachineProjection';
import { reportHostedPresetProviderAbsence, settleActiveHostedSandboxLeaseForMachineInTx } from '@/app/machines/managed/hostedMachineCleanup';
import { reportManagedStoppedObservationInTx, updateManagedHostedLifecycleInTx } from '@/app/machines/managed/managedMutations';
import { cancelManagedCreation } from '@/app/machines/managed/managedRead';
import { readManagedAdmissionState, readManagedBrokerRental, recordManagedBrokerRentalAnswer, type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { reportRefusedComputeSpendingLimit } from '@/app/sandboxes/computeNotices';
import { BROKER_RENTAL_LEASE_KIND, HostedComputeRenewalRefusalSchema, readBrokerRentalLeaseResource } from '@/app/sandboxes/homeComputeProviderStorage';
import { beginHostedSandboxLeaseInTx, extendHostedSandboxLeaseInTx, sandboxReserveTx, SandboxCreditError } from '@/app/sandboxes/sandboxLedger';
import { resolvePresenceTimeoutConfig } from '@/app/presence/timeout';
import { decideHostedMachineLifecycle, observedRunningAt, readHostedMachineActivity } from '@/app/workers/hostedMachineLifecycleDecision';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import {
    BROKER_RENTAL_HOME_PATH_V1, BrokerRentalHomeControlSuccessV1Schema, BrokerRentalRetentionV1Schema, BrokerRentalStandingSuccessV1Schema,
    type BrokerRentalHomeControlV1Schema,
} from './privateBrokerRentalWire';
import { readPrivateDeploymentBrokerOrigin, submitPrivateBrokerRequest } from './submitPrivateBrokerOperation';

export const BROKER_COMPUTER_RENEWAL_LEAD_MS = 30 * 60_000;
type RunComputer = Pick<StoredManagedMachine, 'id' | 'admittedActionRequestId' | 'enrolledMachineId' | 'custodianAccountId'>;

export async function recordHomeBrokerRentalLease(homeId: string, hold: Readonly<{
    id: string; fenceToken: string; managedMachineId: string;
}>, confirmed: boolean, wakeRequestId?: string, startedAt = new Date()) {
    await inTx(async tx => {
        const lease = await tx.hostedSandboxLease.findUnique({ where: { id: hold.id },
            select: { fenceToken: true, status: true, expiresAt: true, resource: true } });
        if (lease?.status !== 'reserved' || lease.fenceToken !== hold.fenceToken) return;
        const resource = readBrokerRentalLeaseResource(lease.resource) ?? { kind: BROKER_RENTAL_LEASE_KIND, homeId };
        if (confirmed && lease.expiresAt > startedAt) {
            await beginHostedSandboxLeaseInTx(tx, { leaseId: hold.id, fenceToken: hold.fenceToken,
                providerResourceId: hold.managedMachineId, resource, startedAt });
            if (wakeRequestId) {
                const row = await tx.managedMachine.findUnique({ where: { id: hold.managedMachineId } });
                const admission = row && readManagedAdmissionState(row.admittedInput).currentAdmission;
                const observedAt = new Date();
                // The paid start can be settled even when its answer arrives too late to report running.
                if (row && observedAt < lease.expiresAt && admission?.kind === 'control' && admission.request.requestId === wakeRequestId) {
                    await updateManagedHostedLifecycleInTx(tx, row, { state: 'running', deleteAt: null }, {
                        observation: { observedAt: observedAt.getTime(), availability: 'present', power: 'running', storage: 'retained' },
                    });
                }
            }
        } else {
            await tx.hostedSandboxLease.updateMany({ where: { id: hold.id, fenceToken: hold.fenceToken, status: 'reserved' },
                data: { resource } });
        }
    }, sandboxReserveTx);
}

export async function sweepHomeBrokerRentalLeases(input: Readonly<{
    homeId: string; signal: AbortSignal; now: Date; hearingSince: number; retryDelayMs: number; onSlotFreed(): void; onError(error: unknown): void;
    scope?: { runIds: readonly string[]; machineIds: readonly string[] };
    readRunEnds(rows: readonly RunComputer[]): Promise<ReadonlyMap<string, 'answering' | 'finished'>>;
}>): Promise<number | undefined> {
    if (input.signal.aborted || !readPrivateDeploymentBrokerOrigin()) return;
    const now = input.now.getTime();
    const retryAt = now + input.retryDelayMs;
    let nextAt: number | undefined;
    const consider = (at: number | undefined) => {
        if (at !== undefined && (nextAt === undefined || at < nextAt)) nextAt = at;
    };
    const reportRetry = (error: unknown) => {
        input.onError(error);
        consider(retryAt);
    };

    const visitRental = async (managedId: string,
        control: Omit<ReturnType<typeof BrokerRentalHomeControlV1Schema.parse>, 'homeId' | 'managedIds'>) => {
        const look = await submitPrivateBrokerRequest(BROKER_RENTAL_HOME_PATH_V1, {
            homeId: input.homeId, managedIds: [managedId], ...control,
        }, BrokerRentalHomeControlSuccessV1Schema, input.signal);
        if (!look.ok) throw new ManagedMachineNativeRefusal(look.errorCode);
        const [rental] = look.result.rentals;
        if (look.result.rentals.length !== 1 || rental?.managedId !== managedId || rental.availability === 'pending') {
            consider(retryAt);
            return;
        }
        return { rental, answer: 'startAnswer' in look.result ? look.result.startAnswer : undefined };
    };

    let standingManagedIds: readonly string[] = [];
    if (!input.scope) {
        try {
            // Home reserves funding before the Broker can order a computer.
            // Read the Broker's list first so a concurrent Start keeps its lease.
            const standing = await submitPrivateBrokerRequest(BROKER_RENTAL_HOME_PATH_V1, {
                homeId: input.homeId, command: 'due', managedIds: [],
            }, BrokerRentalStandingSuccessV1Schema, input.signal);
            if (!standing.ok) throw new ManagedMachineNativeRefusal(standing.errorCode);
            standingManagedIds = standing.result.standingManagedIds;
        } catch (error) {
            reportRetry(error);
        }
    }

    const findLeases = (ids?: readonly string[]) => db.hostedSandboxLease.findMany({
        where: { status: { in: ['reserved', 'running', 'hibernated'] }, ...(ids ? { managedMachineId: { in: [...ids] } } : {}),
            AND: [{ resource: jsonPathEquals(['kind'], BROKER_RENTAL_LEASE_KIND) }, { resource: jsonPathEquals(['homeId'], input.homeId) }] },
        select: { id: true, fenceToken: true, accountId: true, teamId: true, managedMachineId: true, status: true, expiresAt: true, hibernatedAt: true, resource: true },
    });
    const chunks = (ids: Iterable<string>) => portableQueryChunks({ values: [...new Set(ids)], bindingsPerValue: 1, fixedBindings: 9 });
    const scope = input.scope;
    const scopedIds = new Set<string>();
    if (scope) {
        const collect = async (field: 'admittedActionRequestId' | 'enrolledMachineId', ids: readonly string[]) => {
            for (const page of chunks(ids)) {
                const rows = await db.managedMachine.findMany({ where: { homeId: input.homeId, [field]: { in: [...page] } },
                    select: { id: true } });
                for (const row of rows) scopedIds.add(row.id);
            }
        };
        await Promise.all([collect('admittedActionRequestId', scope.runIds), collect('enrolledMachineId', scope.machineIds)]);
    }
    const leases = scope ? (await Promise.all([...chunks(scopedIds)].map(ids => findLeases(ids)))).flat() : await findLeases();
    const machines = new Map((await Promise.all([...chunks(leases.map(lease => lease.managedMachineId))]
        .map(ids => db.managedMachine.findMany({ where: { id: { in: [...ids] } }, include: { enrolledMachine: { select: {
            active: true, lastActiveAt: true, managedActivityKind: true, managedActivityIdleSince: true,
            automationClaimedRuns: { where: { replyHandoffState: 'ready' }, select: { replyHandoffState: true } },
        } } } })))).flat().map(machine => [machine.id, machine]));
    const admissions = new Map([...machines.values()].map(machine => [machine.id, readManagedAdmissionState(machine.admittedInput)]));
    const runCutoffs = new Map<string, number>();
    for (const [id, admitted] of admissions) {
        const retention = BrokerRentalRetentionV1Schema.safeParse(readManagedBrokerRental(admitted)?.input.retention).data;
        const cutoff = admitted.scheduledBrokerRental?.endsAt ?? (retention?.kind === 'run' ? retention.endsAt : undefined);
        if (cutoff !== undefined) runCutoffs.set(id, cutoff);
    }
    const runEnds = await input.readRunEnds([...machines.values()].filter(machine => machine.enrolledMachineId && runCutoffs.has(machine.id)));
    const presenceTimeoutMs = resolvePresenceTimeoutConfig().machineTimeoutMs;
    const stoppedFilesNotices: StoppedComputerFilesDeletion[] = [];
    await Promise.all(leases.map(async lease => {
        if (input.signal.aborted) return;
        try {
            const machine = machines.get(lease.managedMachineId);
            const admitted = admissions.get(lease.managedMachineId);
            const latestEndAt = runCutoffs.get(lease.managedMachineId);
            const resource = readBrokerRentalLeaseResource(lease.resource);
            const firstStart = lease.status === 'reserved' && lease.hibernatedAt === null ? resource?.start : undefined;
            const recoveringStart = (latestEndAt === undefined || (lease.expiresAt > input.now && now < latestEndAt))
                && machine?.desired === 'start' && !admitted?.brokerRentalAnswer ? firstStart : undefined;
            const current = admitted?.currentAdmission;
            const currentWakeRequestId = machine?.desired === 'start' && current?.kind === 'control'
                && current.request.action === MANAGED_POWER_SET_ACTION_ID_V1
                && (current.request.input.intent === 'start' || current.request.input.intent === 'resume')
                ? current.request.requestId : undefined;
            const recoveringWake = lease.status === 'reserved' && lease.hibernatedAt !== null;
            const requestedStop = machine?.desired === 'stop' && machine.desiredWhen === 'now';
            if (lease.status === 'reserved' && lease.expiresAt > input.now && machine?.desired !== 'delete') {
                consider(lease.expiresAt.getTime());
                if (!recoveringStart && !recoveringWake) return;
            }
            const finished = runEnds.get(lease.managedMachineId) === 'finished'
                || admitted?.creationScopeRetention?.endedAt !== undefined && Boolean(readManagedBrokerRental(admitted)?.input.workflow);
            let heldUntil = lease.expiresAt.getTime();
            const running = lease.status === 'running';
            const funded = running && heldUntil > now;
            const expiredWake = recoveringWake && heldUntil <= now;
            const finishNow = funded && finished && latestEndAt !== undefined && now < latestEndAt;
            const enrolled = machine?.enrolledMachine;
            const retention = running && latestEndAt === undefined && machine?.desired === 'start'
                ? readStoredManagedRetention(machine.retention) : undefined;
            // Delete remains a signed rental control. The Home can park an ordinary computer at its chosen stop or idle cutoff.
            const decision = machine && retention && retention.kind !== 'until-delete' && retention.effect === 'stop'
                ? decideHostedMachineLifecycle({ now, startedAt: Math.max(machine.createdAt.getTime(), observedRunningAt(machine)),
                    active: enrolled?.active ?? false, lastActiveAt: enrolled?.lastActiveAt?.getTime() ?? null,
                    activity: enrolled ? readHostedMachineActivity(enrolled) : null,
                    retention, hearingSince: input.hearingSince, presenceTimeoutMs, automationRuns: enrolled?.automationClaimedRuns })
                : undefined;
            if (decision?.kind === 'retain') consider(decision.nextAt);
            const pauseNow = decision?.kind === 'stop' || requestedStop && running;
            const canRenew = () => latestEndAt === undefined || heldUntil + 1000 <= latestEndAt;
            if (funded && !finishNow && !pauseNow && machine?.desired !== 'delete' && canRenew()) {
                if (heldUntil - now <= BROKER_COMPUTER_RENEWAL_LEAD_MS) {
                    const extension = await inTx(async tx => {
                        try {
                            return await extendHostedSandboxLeaseInTx(tx, {
                                managedMachineId: lease.managedMachineId, now: input.now, latestEndAt, ifExpiresAt: lease.expiresAt,
                            });
                        } catch (error) {
                            if (!(error instanceof SandboxCreditError)) throw error;
                            const refusalCode = HostedComputeRenewalRefusalSchema.shape.code.safeParse(error.code).data;
                            if (resource && refusalCode
                                && (resource.renewalRefusal?.code !== refusalCode || resource.renewalRefusal.heldUntil !== heldUntil)) {
                                await tx.hostedSandboxLease.updateMany({ where: { id: lease.id, status: 'running', expiresAt: lease.expiresAt },
                                    data: { resource: { ...resource, renewalRefusal: { code: refusalCode, heldUntil } } } });
                            }
                            return error;
                        }
                    }, sandboxReserveTx);
                    if (extension instanceof SandboxCreditError) reportRefusedComputeSpendingLimit(input.homeId, extension);
                    else heldUntil = extension.expiresAt.getTime();
                }
                if (canRenew() && heldUntil - now > BROKER_COMPUTER_RENEWAL_LEAD_MS) {
                    consider(heldUntil - BROKER_COMPUTER_RENEWAL_LEAD_MS);
                }
            }
            const command = pauseNow ? 'pause' : finishNow ? 'run-finished' : 'due';
            const start = command === 'due' && (recoveringStart || heldUntil <= now || machine?.desired === 'delete')
                ? firstStart : undefined;
            const currentRental = await visitRental(lease.managedMachineId, {
                command,
                ...(command === 'due' && funded ? { lease: { id: lease.id, endsAt: heldUntil } } : {}),
                ...(start ? { start: { ...start, accountId: lease.accountId, expiresAt: heldUntil } } : {}),
                ...(recoveringWake ? { wake: { lease: { id: lease.id, endsAt: heldUntil, fenceToken: lease.fenceToken } } } : {}),
            });
            if (!currentRental) return;
            const { rental, answer } = currentRental;
            const recoveredAnswer = recoveringStart && answer?.managedId === lease.managedMachineId
                && answer.endsAt === (latestEndAt ?? null)
                ? answer : undefined;
            if (recoveringStart && recoveredAnswer) {
                await recordManagedBrokerRentalAnswer({ homeId: input.homeId, requestId: recoveringStart.operationId,
                    accountId: lease.accountId, answer: recoveredAnswer });
            }
            const absent = rental.availability === 'absent';
            const wakeStartedAt = recoveringWake && 'startedAt' in rental ? rental.startedAt : undefined;
            if (wakeStartedAt !== undefined) {
                const woke = 'power' in rental && rental.power === 'running';
                await recordHomeBrokerRentalLease(input.homeId, lease, true, woke ? currentWakeRequestId : undefined, new Date(wakeStartedAt));
                if (woke) {
                    consider(requestedStop ? now : Math.max(now, heldUntil - BROKER_COMPUTER_RENEWAL_LEAD_MS));
                    return;
                }
            }
            const expiredFirstStart = Boolean(firstStart && heldUntil <= now);
            const pausedAt = 'pausedAt' in rental ? rental.pausedAt : undefined;
            const stopped = !absent && pausedAt !== undefined;
            if (!absent) {
                consider(rental.nextAt ?? undefined);
                if ('renewAt' in rental && rental.renewAt !== undefined) consider(Math.max(now, rental.renewAt));
            }
            const rentalAdmission = recoveredAnswer ?? (admitted && (admitted.scheduledBrokerRental || readManagedBrokerRental(admitted)));
            let parked = stopped && lease.status === 'hibernated' && machine?.desired === 'stop' && machine.archivedAt === null
                && admitted?.hostedLifecycle?.state === 'stopped';
            if (absent || (stopped && (running || wakeStartedAt !== undefined || expiredWake || expiredFirstStart))) {
                const endedAt = new Date(pausedAt ?? now);
                const confirmedStart = recoveredAnswer ?? admitted?.brokerRentalAnswer;
                const confirmedResource = firstStart && confirmedStart?.managedId === lease.managedMachineId
                    && confirmedStart.endsAt === (latestEndAt ?? null) ? resource : undefined;
                if (absent && machine && rentalAdmission
                    && !await reportHostedPresetProviderAbsence(machine, input.now, endedAt, confirmedResource)) {
                    consider(retryAt);
                    return;
                }
                if (stopped && expiredFirstStart && machine?.allocation === 'unsubmitted') {
                    await cancelManagedCreation({ actorAccountId: lease.accountId,
                        input: { homeId: input.homeId, managedId: machine.id, expectedIntentRevision: machine.intentRevision },
                    }, { admittedCreationRecovery: true, onlyIfUnsubmitted: true });
                }
                const newlyParked = await inTx(async tx => {
                    const current = stopped ? await tx.hostedSandboxLease.findUnique({ where: { id: lease.id } }) : undefined;
                    if (stopped && (current?.fenceToken !== lease.fenceToken || current.status !== (wakeStartedAt === undefined ? lease.status : 'running'))) return;
                    let recorded = false;
                    if (stopped && rentalAdmission) {
                        const row = await tx.managedMachine.findUnique({ where: { id: lease.managedMachineId } });
                        if (row?.allocation === 'bound' && row.creationState === 'active' && row.archivedAt === null && row.desired !== 'delete') {
                            await reportManagedStoppedObservationInTx(tx, row, { observedAt: input.now.getTime() }, {
                                hostedRetentionStop: true, hostedLifecycle: { state: 'stopped', deleteAt: rental.deleteAt ?? null },
                                ...(decision?.kind === 'stop' && decision.reason === 'deadline' ? { suspendDeadline: decision.at } : {}),
                                hostedLeaseEnd: { lease: current ?? null, endedAt },
                            });
                            recorded = true;
                        }
                    }
                    await settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                        managedMachineId: lease.managedMachineId, endedAt, activeStatus: absent ? 'settled' : 'hibernated',
                        confirmedAbsent: absent ? true : undefined,
                        confirmedProviderResource: pausedAt !== undefined && expiredFirstStart ? resource : undefined,
                    }, current);
                    return recorded;
                }, sandboxReserveTx);
                if (newlyParked === undefined) return;
                parked ||= newlyParked;
                if (rentalAdmission && lease.status !== 'hibernated') input.onSlotFreed();
            }
            const deleteAt = rental.deleteAt;
            if (machine && rentalAdmission && parked && !absent && deleteAt != null && now < deleteAt) {
                const warnAt = readStoppedComputerFilesDeletionWarningAt(deleteAt);
                if (now < warnAt) consider(warnAt);
                else stoppedFilesNotices.push({
                    managedMachineId: machine.id, custodianAccountId: machine.custodianAccountId, teamId: lease.teamId, deleteAt,
                });
            }
        } catch (error) {
            reportRetry(error);
        }
    }));
    const leased = new Set(leases.map(lease => lease.managedMachineId));
    await Promise.all(standingManagedIds.filter(id => !leased.has(id)).map(async managedId => {
        if (input.signal.aborted) return;
        try {
            const currentRental = await visitRental(managedId, { command: 'due' });
            consider(currentRental?.rental.nextAt ?? undefined);
        } catch (error) {
            reportRetry(error);
        }
    }));
    if (stoppedFilesNotices.length > 0 && !await reportStoppedComputerFilesDeletionNotices(stoppedFilesNotices)
        && stoppedFilesNotices.some(({ deleteAt }) => retryAt < deleteAt)) consider(retryAt);
    return nextAt;
}
