import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { z } from 'zod/mini';

import {
    readStoppedComputerFilesDeletionWarningAt, reportStoppedComputerFilesDeletionNotices, type StoppedComputerFilesDeletion,
} from '@/app/activity/managedComputerNoticeEpisodes';
import { readStoredManagedRetention } from '@/app/machines/managed/managedMachineProjection';
import { reportHostedPresetProviderAbsence, settleActiveHostedSandboxLeaseForMachineInTx } from '@/app/machines/managed/hostedMachineCleanup';
import { reportManagedStoppedObservationInTx, updateManagedHostedLifecycleInTx } from '@/app/machines/managed/managedMutations';
import { readManagedAdmissionState, readManagedBrokerRental, type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { reportRefusedComputeSpendingLimit } from '@/app/sandboxes/computeNotices';
import { BROKER_RENTAL_LEASE_KIND, readBrokerRentalLeaseResource } from '@/app/sandboxes/homeComputeProviderStorage';
import { beginHostedSandboxLeaseInTx, extendHostedSandboxLeaseInTx, sandboxReserveTx, SandboxCreditError } from '@/app/sandboxes/sandboxLedger';
import { resolvePresenceTimeoutConfig } from '@/app/presence/timeout';
import { decideHostedMachineLifecycle, observedRunningAt, readHostedMachineActivity } from '@/app/workers/hostedMachineLifecycleDecision';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { BROKER_RENTAL_HOME_PATH_V1, BrokerRentalRetentionV1Schema } from './privateBrokerRentalWire';
import { readPrivateDeploymentBrokerOrigin, submitPrivateBrokerRequest } from './submitPrivateBrokerOperation';

export const BROKER_COMPUTER_RENEWAL_LEAD_MS = 30 * 60_000;
type RunComputer = Pick<StoredManagedMachine, 'id' | 'admittedActionRequestId' | 'enrolledMachineId' | 'custodianAccountId'>;
const due = z.object({ ok: z.literal(true), result: z.object({ rentals: z.array(z.object({
    managedId: z.uuid(), nextAt: z.optional(z.nullable(z.int())), availability: z.optional(z.enum(['present', 'absent', 'pending'])),
    power: z.optional(z.string()), renewAt: z.optional(z.int()), deleteAt: z.optional(z.nullable(z.int())),
})) }) });

export async function recordHomeBrokerRentalLease(homeId: string, hold: Readonly<{
    id: string; fenceToken: string; managedMachineId: string;
}>, confirmed: boolean, wakeRequestId?: string) {
    await inTx(async tx => {
        const lease = await tx.hostedSandboxLease.findUnique({ where: { id: hold.id },
            select: { status: true, expiresAt: true, resource: true } });
        if (lease?.status !== 'reserved') return;
        const resource = readBrokerRentalLeaseResource(lease.resource) ?? { kind: BROKER_RENTAL_LEASE_KIND, homeId };
        const startedAt = new Date();
        if (confirmed && lease.expiresAt > startedAt) {
            await beginHostedSandboxLeaseInTx(tx, { leaseId: hold.id, fenceToken: hold.fenceToken,
                providerResourceId: hold.managedMachineId, resource, startedAt });
            if (wakeRequestId) {
                const row = await tx.managedMachine.findUnique({ where: { id: hold.managedMachineId } });
                const admission = row && readManagedAdmissionState(row.admittedInput).currentAdmission;
                if (row && admission?.kind === 'control' && admission.request.requestId === wakeRequestId) {
                    await updateManagedHostedLifecycleInTx(tx, row, { state: 'running', deleteAt: null }, {
                        observation: { observedAt: startedAt.getTime(), availability: 'present', power: 'running', storage: 'retained' },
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
    if (!readPrivateDeploymentBrokerOrigin()) return;
    const findLeases = (ids?: readonly string[]) => db.hostedSandboxLease.findMany({
        where: { status: { in: ['reserved', 'running', 'hibernated'] }, ...(ids ? { managedMachineId: { in: [...ids] } } : {}),
            AND: [{ resource: jsonPathEquals(['kind'], BROKER_RENTAL_LEASE_KIND) }, { resource: jsonPathEquals(['homeId'], input.homeId) }] },
        select: { id: true, accountId: true, teamId: true, managedMachineId: true, status: true, expiresAt: true, hibernatedAt: true, resource: true },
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
    const now = input.now.getTime();
    const presenceTimeoutMs = resolvePresenceTimeoutConfig().machineTimeoutMs;
    let nextAt: number | undefined;
    const consider = (at: number | undefined) => {
        if (at !== undefined && (nextAt === undefined || at < nextAt)) nextAt = at;
    };
    const stoppedFilesNotices: StoppedComputerFilesDeletion[] = [];
    await Promise.all(leases.map(async lease => {
        if (input.signal.aborted) return;
        if (lease.status === 'reserved' && lease.expiresAt > input.now
            && machines.get(lease.managedMachineId)?.desired !== 'delete') {
            consider(lease.expiresAt.getTime());
            return;
        }
        try {
            const machine = machines.get(lease.managedMachineId);
            const admitted = admissions.get(lease.managedMachineId);
            const latestEndAt = runCutoffs.get(lease.managedMachineId);
            const finished = runEnds.get(lease.managedMachineId) === 'finished';
            let heldUntil = lease.expiresAt.getTime();
            const resource = readBrokerRentalLeaseResource(lease.resource);
            const running = lease.status === 'running';
            const funded = running && heldUntil > now;
            const expiredWake = lease.status === 'reserved' && heldUntil <= now && lease.hibernatedAt !== null;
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
            const pauseNow = decision?.kind === 'stop'
                || machine?.desired === 'stop' && machine.desiredWhen === 'now' && running;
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
                            if (resource && latestEndAt === undefined
                                && (error.code === 'insufficient_credits' || error.code === 'spend_limit_reached')
                                && (resource.renewalRefusal?.code !== error.code || resource.renewalRefusal.heldUntil !== heldUntil)) {
                                await tx.hostedSandboxLease.updateMany({ where: { id: lease.id, status: 'running', expiresAt: lease.expiresAt },
                                    data: { resource: { ...resource, renewalRefusal: { code: error.code, heldUntil } } } });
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
            // An expired Wake needs the Broker's stopped observation to release its hold.
            const command = pauseNow || (expiredWake && machine?.desired !== 'delete') ? 'pause' : finishNow ? 'run-finished' : 'due';
            const start = command === 'due' && lease.status === 'reserved' && !expiredWake && heldUntil <= now
                ? resource?.start : undefined;
            const look = await submitPrivateBrokerRequest(BROKER_RENTAL_HOME_PATH_V1, {
                homeId: input.homeId, command, managedIds: [lease.managedMachineId],
                ...(command === 'due' && funded ? { lease: { id: lease.id, endsAt: heldUntil } } : {}),
                ...(start ? { expiredStart: { ...start, accountId: lease.accountId, expiresAt: heldUntil } } : {}),
            }, due, input.signal);
            if (!look.ok) throw new ManagedMachineNativeRefusal(look.errorCode);
            const [rental] = look.result.rentals;
            if (look.result.rentals.length !== 1 || rental?.managedId !== lease.managedMachineId || rental.availability === 'pending') {
                consider(input.now.getTime() + input.retryDelayMs);
                return;
            }
            const absent = rental.availability === 'absent';
            const stopped = rental.power === 'stopped' || rental.power === 'suspended';
            if (!absent) {
                consider(rental.nextAt ?? undefined);
                if (rental.renewAt !== undefined) consider(Math.max(now, rental.renewAt));
            }
            const rentalAdmission = admitted && (admitted.scheduledBrokerRental || readManagedBrokerRental(admitted));
            // Broker due replies can report the deletion date without another power observation.
            let parked = lease.status === 'hibernated' && machine?.desired === 'stop' && machine.archivedAt === null
                && admitted?.hostedLifecycle?.state === 'stopped' && (rental.power === undefined || stopped);
            if (absent || (stopped && (lease.status !== 'reserved' || expiredWake))) {
                if (absent && machine && rentalAdmission && !await reportHostedPresetProviderAbsence(machine, input.now)) {
                    consider(input.now.getTime() + input.retryDelayMs);
                    return;
                }
                const newlyParked = await inTx(async tx => {
                    let recorded = false;
                    if (stopped && rentalAdmission && running) {
                        const row = await tx.managedMachine.findUnique({ where: { id: lease.managedMachineId } });
                        if (row?.allocation === 'bound' && row.creationState === 'active' && row.archivedAt === null && row.desired !== 'delete') {
                            await reportManagedStoppedObservationInTx(tx, row, { observedAt: input.now.getTime() }, {
                                hostedRetentionStop: true, hostedLifecycle: { state: 'stopped', deleteAt: rental.deleteAt ?? null },
                                ...(decision?.kind === 'stop' && decision.reason === 'deadline' ? { suspendDeadline: decision.at } : {}),
                                fundingStop: !pauseNow && now >= heldUntil && resource?.renewalRefusal?.heldUntil === heldUntil
                                    ? resource.renewalRefusal.code : undefined,
                            });
                            recorded = true;
                        }
                    }
                    await settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                        managedMachineId: lease.managedMachineId, endedAt: input.now, activeStatus: absent ? 'settled' : 'hibernated',
                        confirmedAbsent: absent ? true : undefined,
                    });
                    return recorded;
                }, sandboxReserveTx);
                parked ||= newlyParked;
                if (rentalAdmission && lease.status !== 'hibernated') input.onSlotFreed();
            }
            const deleteAt = rental.deleteAt;
            if (lease.teamId && machine && rentalAdmission && parked && !absent && deleteAt != null && now < deleteAt) {
                const warnAt = readStoppedComputerFilesDeletionWarningAt(deleteAt);
                if (now < warnAt) consider(warnAt);
                else stoppedFilesNotices.push({
                    managedMachineId: machine.id, custodianAccountId: machine.custodianAccountId, teamId: lease.teamId, deleteAt,
                });
            }
        } catch (error) {
            input.onError(error);
            consider(input.now.getTime() + input.retryDelayMs);
        }
    }));
    if (stoppedFilesNotices.length > 0) await reportStoppedComputerFilesDeletionNotices(stoppedFilesNotices);
    return nextAt;
}
