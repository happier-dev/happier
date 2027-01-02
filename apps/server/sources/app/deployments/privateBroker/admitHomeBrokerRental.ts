import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { deriveHomeBrokerRentalManagedIdV1, type BrokerRentalStartV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { reportHostedPresetProviderAbsence } from '@/app/machines/managed/hostedMachineCleanup';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { reportRefusedComputeSpendingLimit } from '@/app/sandboxes/computeNotices';
import { BROKER_RENTAL_LEASE_KIND, matchesSignedBrokerRentalTerms, readBrokerRentalLeaseResource, readTeamComputeProviderSlotsInTx, readTerminalRentalRefusal } from '@/app/sandboxes/homeComputeProviderStorage';
import { loadHomeCompute, planHomeComputerStartInTx, reserveHomeComputerInTx } from '@/app/sandboxes/homeComputeProviders';
import { SandboxCreditError, sandboxReserveTx, settleLoadedHostedSandboxLeaseInTx } from '@/app/sandboxes/sandboxLedger';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { recordHomeBrokerRentalLease } from './homeBrokerRentalLifecycle';
import { BrokerRentalControlV1Schema, BrokerRentalHomeControlSuccessV1Schema, BrokerRentalWakeAbsenceV1Schema } from './privateBrokerRentalWire';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

/** Route admitted Home funding through the signed provider offer and its definite-refusal fallback. */
export async function routeHomeBrokerRentalHold(
    input: Pick<BrokerRentalStartV1, 'entries' | 'funding' | 'retention'> & {
        homeId: string; accountId: string; operationId: string;
    },
    signal: AbortSignal,
    callbacks: Readonly<{
        admitInTx(tx: Tx, managedId: string): Promise<void>;
        submit(routing: NonNullable<BrokerJobV1['rentalRouting']>): Promise<{ status: number; body: unknown }>;
        onDefiniteAbsenceInTx(tx: Tx, managedId: string, outcome: Readonly<{ tryNext: boolean }>): Promise<void>;
    }>,
) {
    const { homeId, accountId, operationId, entries, funding, retention } = input;
    const managedIds = entries.map((_, index) => deriveHomeBrokerRentalManagedIdV1(homeId, accountId, operationId, index));
    const teamId = funding.teamId;
    const home = await loadHomeCompute(undefined, teamId !== undefined);
    const teamEntries = teamId === undefined ? [] : await inReadSnapshot(async tx =>
        ((await readTeamComputeProviderSlotsInTx(tx, [teamId])).get(teamId) ?? [])
            .flatMap(({ entry }) => entry?.broker?.signedEntry.entry.settings.rentalTeamId === teamId ? [entry] : []));
    const allEntries = [...teamEntries, ...home.entries];
    const eligible = [...teamEntries, ...home.providers.map(({ entry }) => entry)];
    const offered = entries.map(pin => eligible.find(entry => entry.id === pin.providerId && entry.state === 'active'
        && matchesSignedBrokerRentalTerms(entry, pin.entryDigest)));
    const changed = entries.findIndex((pin, index) => !offered[index] && allEntries.some(entry =>
        entry.id === pin.providerId && entry.broker && !entry.broker.withdrawn
        && !matchesSignedBrokerRentalTerms(entry, pin.entryDigest)));
    if (signal.aborted) return { response: { status: 503, body: brokerUnavailable() }, hold: undefined, provider: undefined };
    const admitted = await inTx(async tx => {
        const previous = await readHolds(tx);
        const replay = lastHold(previous);
        if (replay) return { hold: replay, usedFallback: previous.length > 1 };
        if (changed >= 0) throw new ManagedMachineError('broker_rental_entry_changed');
        const start = await plan(tx, entries);
        if (start.kind !== 'ready') throw start.error;
        return { hold: await reserve(tx, start), usedFallback: false };
    }, sandboxReserveTx).catch(reportAdmissionRefusal);

    const first = await submit(admitted.hold, !admitted.usedFallback);
    if (!first.next || signal.aborted) return first.result;
    return (await submit(first.next, false)).result;

    function readHolds(tx: Tx) {
        return tx.hostedSandboxLease.findMany({ where: { accountId, managedMachineId: { in: managedIds } } });
    }

    type Hold = Awaited<ReturnType<typeof readHolds>>[number];
    function lastHold(previous: Hold[]) {
        const id = managedIds.findLast(managedId => previous.some(lease => lease.managedMachineId === managedId));
        return previous.find(lease => lease.managedMachineId === id);
    }

    async function submit(hold: Hold, allowFallback: boolean) {
        const index = managedIds.indexOf(hold.managedMachineId);
        const provider = entries[index];
        if (!provider || hold.provider !== provider.providerId) throw new ManagedMachineError('broker_operation_unavailable');
        const retainedRefusal = readTerminalRentalRefusal(hold.resource);
        if (retainedRefusal) return { result: { response: { status: 409, body: retainedRefusal }, hold, provider } };

        const response = await callbacks.submit({
            entryDigest: provider.entryDigest, managedId: hold.managedMachineId, holdId: hold.fenceToken,
            lease: { id: hold.id, endsAt: hold.expiresAt.getTime() },
        });
        const result = { response, hold, provider };
        const failure = ActionExecuteFailureSchema.safeParse(response.body).data;
        const details = failure?.details;
        if (response.status !== 409 || !failure || !details || typeof details !== 'object') return { result };
        const canTryNext = 'canTryNextEntry' in details && details.canTryNextEntry === true;
        const updateRequired = failure.errorCode === 'remote_cli_update_required'
            && 'definiteAbsence' in details && details.definiteAbsence === true;
        if (!canTryNext && !updateRequired) return { result };

        const next = await inTx(async tx => {
            const previous = await readHolds(tx);
            const latest = lastHold(previous);
            if (latest && latest.id !== hold.id) return latest;
            const current = previous.find(lease => lease.id === hold.id);
            if (!current || readTerminalRentalRefusal(current.resource)) return;
            if (current.status !== 'failed') {
                await settleLoadedHostedSandboxLeaseInTx(tx, current, { fenceToken: hold.fenceToken,
                    status: 'failed', endedAt: new Date(), confirmedAbsent: true }, { skipReadback: true });
            }
            const later = entries.slice(index + 1);
            const successor = allowFallback && !updateRequired && !signal.aborted && later.length
                ? await plan(tx, later) : undefined;
            if (successor?.kind === 'ready') {
                await callbacks.onDefiniteAbsenceInTx(tx, hold.managedMachineId, { tryNext: true });
                return reserve(tx, successor);
            }
            await tx.hostedSandboxLease.update({ where: { id: hold.id },
                data: { resource: { terminalRefusal: StrictJsonValueSchema.parse(failure) } } });
            await callbacks.onDefiniteAbsenceInTx(tx, hold.managedMachineId, { tryNext: false });
        }, sandboxReserveTx).catch(reportAdmissionRefusal);
        return { result, next };
    }

    async function plan(tx: Tx, candidates: typeof entries) {
        const now = new Date();
        const maxSeconds = retention.kind === 'run' ? Math.min(PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1,
            Math.floor((retention.endsAt - now.getTime()) / 1000)) : PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1;
        if (maxSeconds <= 0) return { kind: 'refused' as const, error: new SandboxCreditError('lease_unavailable') };
        return planHomeComputerStartInTx(tx, home, { ...funding, maxSeconds, encryptedStart: true,
            accountId, mode: 'privateBroker', now,
            rentalEntryDigests: new Map(candidates.map(({ providerId, entryDigest }) => [providerId, entryDigest])),
            presetLaunchDigests: new Map(candidates.flatMap(pin => pin.presetLaunchDigest === undefined ? [] : [[pin.providerId, pin.presetLaunchDigest]])) });
    }

    async function reserve(tx: Tx, start: Extract<Awaited<ReturnType<typeof plan>>, { kind: 'ready' }>) {
        const selected = entries.findIndex(pin => pin.providerId === start.provider.id);
        const managedId = managedIds[selected]!;
        await callbacks.admitInTx(tx, managedId);
        const hold = await reserveHomeComputerInTx(tx, managedId, start);
        return tx.hostedSandboxLease.update({ where: { id: hold.id },
            data: { resource: { kind: BROKER_RENTAL_LEASE_KIND, homeId, entryDigest: entries[selected]!.entryDigest,
                start: { operationId, entryIndex: selected } } } });
    }

    function reportAdmissionRefusal(error: unknown): never {
        reportRefusedComputeSpendingLimit(homeId, error);
        throw error;
    }
}

/** A wake relays a fresh lease already admitted by the Home. */
export async function admitHomeBrokerRental(job: BrokerJobV1) {
    const control = BrokerRentalControlV1Schema.safeParse(job.input);
    if (!control.success || control.data.command !== 'wake') return;
    const { lease, managedIds } = control.data;
    if (managedIds.length !== 1) return brokerUnavailable();
    const hold = await db.hostedSandboxLease.findFirst({
        where: { id: lease.id, managedMachineId: managedIds[0], accountId: job.press.request.requester.accountId,
            fenceToken: lease.fenceToken, status: { in: ['reserved', 'running'] }, expiresAt: { equals: new Date(lease.endsAt), gt: new Date() } },
        select: { resource: true },
    });
    const retained = readBrokerRentalLeaseResource(hold?.resource);
    if (!retained || retained.homeId !== job.press.request.homeId
        || retained.entryDigest !== job.press.request.entries[0]?.entryDigest) return brokerFailure('lease_unavailable');
}

export async function projectHomeBrokerRentalControl(job: BrokerJobV1, response: { status: number; body: unknown }) {
    const control = BrokerRentalControlV1Schema.safeParse(job.input).data;
    if (!control || (control.command !== 'delete' && control.command !== 'wake') || control.managedIds.length !== 1) return response;
    if (control.command === 'wake') {
        const { homeId, operationId, requester: { accountId } } = job.press.request;
        const managedMachineId = control.managedIds[0]!;
        const refusal = ActionExecuteFailureSchema.safeParse(response.body).data;
        const absence = response.status === 409 && refusal?.errorCode === 'managed_not_found'
            ? BrokerRentalWakeAbsenceV1Schema.safeParse(refusal.details).data : undefined;
        const rental = BrokerRentalHomeControlSuccessV1Schema.safeParse(response.body).data?.result.rentals[0];
        const running = rental && rental.managedId === managedMachineId && 'power' in rental && rental.power === 'running';
        const startedAt = running ? rental.startedAt : absence?.startedAt;
        try {
            if (startedAt !== undefined) {
                const hold = await db.hostedSandboxLease.findFirst({ where: {
                    id: control.lease.id, fenceToken: control.lease.fenceToken, managedMachineId, accountId,
                    status: 'reserved', expiresAt: new Date(control.lease.endsAt),
                }, select: { id: true, fenceToken: true, managedMachineId: true } });
                if (hold) await recordHomeBrokerRentalLease(homeId, hold, true, running ? operationId : undefined, new Date(startedAt));
            }
            if (absence) {
                const machine = await db.managedMachine.findFirst({ where: { id: managedMachineId, homeId, archivedAt: null } });
                const now = new Date();
                if (machine && !await reportHostedPresetProviderAbsence(machine, now,
                    absence.endedAt === undefined ? now : new Date(absence.endedAt))) {
                    warn({ module: 'home-broker-rental' }, 'Could not record the Broker-confirmed rental absence');
                }
            }
        } catch {
            warn({ module: 'home-broker-rental' }, 'Could not record the Broker-confirmed rental Wake or absence');
        }
    }
    emitHostedPresetWake({ kind: 'lifecycle' });
    return response;
}
