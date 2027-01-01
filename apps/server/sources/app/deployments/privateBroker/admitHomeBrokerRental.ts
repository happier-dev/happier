import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { deriveHomeBrokerRentalManagedIdV1, type BrokerRentalStartV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { reportHostedPresetProviderAbsence } from '@/app/machines/managed/hostedMachineCleanup';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { reportRefusedComputeSpendingLimit } from '@/app/sandboxes/computeNotices';
import { BROKER_RENTAL_LEASE_KIND, matchesSignedBrokerRentalTerms, readBrokerRentalLeaseResource, readTeamComputeProviderSlotsInTx } from '@/app/sandboxes/homeComputeProviderStorage';
import { loadHomeCompute, requireHomeComputerStartInTx, reserveHomeComputerInTx } from '@/app/sandboxes/homeComputeProviders';
import { SandboxCreditError, sandboxReserveTx, settleLoadedHostedSandboxLeaseInTx } from '@/app/sandboxes/sandboxLedger';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { recordHomeBrokerRentalLease } from './homeBrokerRentalLifecycle';
import { BrokerRentalControlV1Schema, BrokerRentalHomeControlSuccessV1Schema } from './privateBrokerRentalWire';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

function readTerminalRentalRefusal(resource: unknown) {
    if (!resource || typeof resource !== 'object' || !('terminalRefusal' in resource)) return;
    return ActionExecuteFailureSchema.safeParse(resource.terminalRefusal).data;
}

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
    let nextIndex: number | undefined;
    while (!signal.aborted) {
        const hold = await admitRoute(nextIndex);
        const index = managedIds.indexOf(hold.managedMachineId);
        const provider = entries[index];
        if (!provider || hold.provider !== provider.providerId) throw new ManagedMachineError('broker_operation_unavailable');
        const retainedRefusal = readTerminalRentalRefusal(hold.resource);
        if (retainedRefusal) return { response: { status: 409, body: retainedRefusal }, hold, provider };
        const response = await callbacks.submit({
            entryDigest: provider.entryDigest, managedId: hold.managedMachineId, holdId: hold.fenceToken,
            lease: { id: hold.id, endsAt: hold.expiresAt.getTime() },
        });
        const failure = ActionExecuteFailureSchema.safeParse(response.body).data;
        const details = failure?.details;
        if (response.status !== 409 || !failure || !details || typeof details !== 'object') return { response, hold, provider };
        const canTryNext = 'canTryNextEntry' in details && details.canTryNextEntry === true;
        const terminal = failure.errorCode === 'remote_cli_update_required'
            && 'definiteAbsence' in details && details.definiteAbsence === true;
        if (!canTryNext && !terminal) return { response, hold, provider };
        const tryNext = !terminal && offered[index + 1] !== undefined;
        await inTx(async tx => {
            const current = await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: hold.id } });
            if (readTerminalRentalRefusal(current.resource)) return;
            await settleLoadedHostedSandboxLeaseInTx(tx, current, { fenceToken: hold.fenceToken,
                status: 'failed', endedAt: new Date(), confirmedAbsent: true }, { skipReadback: true });
            if (terminal) {
                await tx.hostedSandboxLease.update({ where: { id: hold.id },
                    data: { resource: { terminalRefusal: StrictJsonValueSchema.parse(failure) } } });
            }
            if (terminal || tryNext) await callbacks.onDefiniteAbsenceInTx(tx, hold.managedMachineId, { tryNext });
        }, sandboxReserveTx);
        if (!tryNext) return { response, hold, provider };
        nextIndex = index + 1;
    }
    return { response: { status: 503, body: brokerUnavailable() } };

    function admitRoute(index: number | undefined) {
        return inTx(async tx => {
            const previous = await tx.hostedSandboxLease.findMany({ where: { accountId, managedMachineId: { in: managedIds } } });
            const recorded = index === undefined ? managedIds.findLast(id => previous.some(lease => lease.managedMachineId === id)) : managedIds[index];
            const replay = previous.find(lease => lease.managedMachineId === recorded);
            const resumeIndex = replay?.status === 'failed' && !readTerminalRentalRefusal(replay.resource)
                && offered[managedIds.indexOf(replay.managedMachineId) + 1] ? managedIds.indexOf(replay.managedMachineId) + 1 : undefined;
            if (replay && resumeIndex === undefined) return replay;
            const next = index ?? resumeIndex;
            if (changed >= 0 && (next === undefined || next === changed)) throw new ManagedMachineError('broker_rental_entry_changed');
            const candidates = (next === undefined ? entries : entries.slice(next, next + 1));
            const homeProviders = candidates.flatMap(({ providerId }) => home.providers.filter(({ entry }) => entry.id === providerId));
            const now = new Date();
            const maxSeconds = retention.kind === 'run' ? Math.min(PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1,
                Math.floor((retention.endsAt - now.getTime()) / 1000)) : PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1;
            if (maxSeconds <= 0) throw new SandboxCreditError('lease_unavailable');
            const start = await requireHomeComputerStartInTx(tx, { ...home, providers: homeProviders,
                order: homeProviders.map(({ entry }) => entry.id) }, { ...funding, maxSeconds, encryptedStart: true,
                accountId, mode: 'privateBroker', now,
                rentalEntryDigests: new Map(candidates.map(({ providerId, entryDigest }) => [providerId, entryDigest])),
                presetLaunchDigests: new Map(candidates.flatMap(pin => pin.presetLaunchDigest === undefined ? [] : [[pin.providerId, pin.presetLaunchDigest]])) });
            const selected = entries.findIndex(pin => pin.providerId === start.provider.id);
            const managedId = managedIds[selected]!;
            await callbacks.admitInTx(tx, managedId);
            const hold = await reserveHomeComputerInTx(tx, managedId, start);
            return await tx.hostedSandboxLease.update({ where: { id: hold.id },
                data: { resource: { kind: BROKER_RENTAL_LEASE_KIND, homeId, entryDigest: entries[selected]!.entryDigest,
                    start: { operationId, entryIndex: selected } } } });
        }, sandboxReserveTx).catch((error: unknown) => {
            reportRefusedComputeSpendingLimit(homeId, error);
            throw error;
        });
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
            status: { in: ['reserved', 'running'] }, expiresAt: { equals: new Date(lease.endsAt), gt: new Date() } },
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
        const refusal = ActionExecuteFailureSchema.safeParse(response.body).data;
        const details = refusal?.details;
        if (response.status === 409 && refusal?.errorCode === 'managed_not_found'
            && details && typeof details === 'object' && 'definiteAbsence' in details && details.definiteAbsence === true) {
            try {
                const machine = await db.managedMachine.findFirst({ where: {
                    id: control.managedIds[0], homeId: job.press.request.homeId, archivedAt: null,
                } });
                if (machine && !await reportHostedPresetProviderAbsence(machine, new Date())) {
                    warn({ module: 'home-broker-rental' }, 'Could not record the Broker-confirmed rental absence');
                }
            } catch {
                warn({ module: 'home-broker-rental' }, 'Could not record the Broker-confirmed rental absence');
            }
        }
    }
    if (control.command === 'wake') {
        const rental = BrokerRentalHomeControlSuccessV1Schema.safeParse(response.body).data?.result.rentals[0];
        if (rental && rental.managedId === control.managedIds[0] && 'power' in rental && rental.power === 'running') {
            try {
                const hold = await db.hostedSandboxLease.findFirst({ where: { id: control.lease.id,
                    managedMachineId: control.managedIds[0], accountId: job.press.request.requester.accountId,
                    status: 'reserved', expiresAt: new Date(control.lease.endsAt) },
                select: { id: true, fenceToken: true, managedMachineId: true } });
                if (hold) await recordHomeBrokerRentalLease(job.press.request.homeId, hold, true, job.press.request.operationId,
                    rental.startedAt === undefined ? undefined : new Date(rental.startedAt));
            } catch {
                warn({ module: 'home-broker-rental' }, 'Could not record the Broker-confirmed rental Wake');
            }
        }
    }
    emitHostedPresetWake({ kind: 'lifecycle' });
    return response;
}
