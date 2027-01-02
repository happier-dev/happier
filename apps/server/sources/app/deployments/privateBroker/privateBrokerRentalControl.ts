import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod/mini';

import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { BROKER_SSH_CUSTODY_UNVERIFIED } from '@/app/workers/hostedServerSshKeys';
import { restartBrokerRentalGuest } from './privateBrokerRentalGuest';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { ACCOUNT_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { BrokerJobSuccessV1Schema, readBrokerOwnerV1, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_RENTAL_CLOSE_PREVIEW_PATH_V1, BrokerRentalClosePreviewRequestV1Schema, type BrokerRentalCloseSigningProjectionV1,
} from '@happier-dev/protocol/broker/brokerRentalCloseV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import {
    MANAGED_DELETE_ACTION_ID_V1, MANAGED_INSPECT_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1,
    MANAGED_RETENTION_UPDATE_ACTION_ID_V1,
} from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedBrokerRentalAnswerV1Schema, ManagedInventoryDeleteInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { AcquireResultV1Schema, MANAGED_NATIVE_NO_MATCH_V1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { resolveMachineRetentionNativeIntentV1, resolveMachineWakeNativeIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import {
    MachineProvisionerDestroyResultV1Schema, MachineProvisionerObservationV1Schema, MachineProvisionerPowerResultV1Schema,
    MachineProvisionerRenewResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { resolveHostedStoppedStorageRenewalAt } from '@/app/workers/hostedStoppedStorageRenewal';
import { openManagedMachineProviderEffectHost } from '@/app/workers/hostedMachineProviderEffectHost';

import { admitBrokerAccount, inBrokerTransaction, isBrokerAccountClosed } from './privateBrokerAccountStore';
import { admitBrokerPress } from './privateBrokerJobs';
import { admitPrivateBrokerRentalPerson } from './privateBrokerPermissions';
import {
    abandonBrokerRentalEntry, confirmBrokerRentalGone, confirmBrokerRentalNeverOrdered, deriveBrokerRentalAttemptId,
    listBrokerRentalEntryVersions, listStandingBrokerRentals, listUnconfirmedBrokerRentalEntry, readAccountBrokerRentals,
    readBrokerRentals, recordBrokerRentalNative, type BrokerRentalRow,
} from './privateBrokerRentalStore';
import {
    BROKER_RENTAL_HOME_PATH_V1, BrokerRentalInventoryReadV1Schema, BrokerRentalInventoryReadSuccessV1Schema,
    BrokerRentalInventoryDeleteV1Schema, BrokerRentalInventoryDeleteOutcomeV1Schema,
    BrokerRentalAbandonmentV1Schema, BrokerRentalCloseInputV1Schema, BrokerRentalControlV1Schema, BrokerRentalHomeControlV1Schema, BrokerRentalTermsV1Schema,
} from './privateBrokerRentalWire';
import type { BrokerRentalSettings, openRentalProvider } from './privateBrokerRentals';
import type { BrokerEntryRow, BrokerPinnedEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
type Control = ReturnType<typeof BrokerRentalControlV1Schema.parse>;
type SignedControl = Control | ReturnType<typeof BrokerRentalCloseInputV1Schema.parse>;
type HomeControl = Pick<ReturnType<typeof BrokerRentalHomeControlV1Schema.parse>, 'command' | 'lease' | 'start' | 'wake'> | { command: 'account-close' };
type Command = SignedControl | HomeControl;
const actionByCommand = {
    inspect: MANAGED_INSPECT_ACTION_ID_V1, lookup: MANAGED_INSPECT_ACTION_ID_V1, delete: MANAGED_DELETE_ACTION_ID_V1,
    repair: MACHINE_REPAIR_ACTION_IDS_V1.restart, close: ACCOUNT_DELETE_ACTION_ID_V1, wake: MANAGED_POWER_SET_ACTION_ID_V1, extend: MANAGED_RETENTION_UPDATE_ACTION_ID_V1,
} as const;

function rentalAbsence(endedAt: number | null) {
    return { availability: 'absent' as const, ...(endedAt === null ? {} : { pausedAt: endedAt }) };
}

function readConfirmedRentalWake(rental: BrokerRentalRow, lease: Extract<Control, { command: 'wake' }>['lease']): number | undefined {
    const confirmation = rental.wake_confirmation;
    if (!rental.abandoned && rental.lease_id === lease.id && Number(rental.ends_at) === lease.endsAt
        && confirmation && confirmation.fenceToken === lease.fenceToken && confirmation.startedAt < lease.endsAt) {
        return confirmation.startedAt;
    }
}

function currentRentalEntryDigest(entry: BrokerPinnedEntryRow): string {
    return entry.replaced_by_digest ?? entry.entry_digest;
}

function readRentalCloseDeadline(rental: Pick<BrokerRentalRow, 'retention' | 'paused_at' | 'ends_at'>, accountClosed = false): number {
    if (rental.retention.kind === 'run') return rental.retention.endsAt;
    const paidThrough = Number(rental.ends_at);
    const pausedAt = rental.paused_at === null ? paidThrough : Number(rental.paused_at);
    return (accountClosed ? Math.max(paidThrough, pausedAt) : pausedAt) + rental.retention.storageMs;
}

export function registerBrokerRentalClosePreview(app: FastifyInstance, store: Store,
    brokerId: string, authenticatedHome: (request: FastifyRequest) => string | undefined) {
    app.post(BROKER_RENTAL_CLOSE_PREVIEW_PATH_V1, async (request, reply) => {
        const parsed = BrokerRentalClosePreviewRequestV1Schema.safeParse(request.body);
        if (!parsed.success || parsed.data.homeId !== authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
        const { homeId, accountId } = parsed.data;
        const now = Date.now();
        const rentals = await readAccountBrokerRentals(store.pool, homeId, accountId);
        const pins: BrokerRentalCloseSigningProjectionV1['rentals'] = [];
        let expiresAt = Infinity;
        for (const rental of rentals) {
            const deadline = readRentalCloseDeadline(rental);
            if (deadline <= now) continue;
            pins.push({ managedId: rental.managed_id, entryDigest: rental.entry_digest });
            expiresAt = Math.min(expiresAt, deadline);
        }
        const rentalClose: BrokerRentalCloseSigningProjectionV1 | null = pins.length
            ? { kind: 'sign', brokerId, expiresAt, rentals: pins } : null;
        return reply.send({ ok: true, rentalClose });
    });
}

/** Asks the provider what became of a Start without a recorded computer. Undefined when it offers no such question. */
export async function reconcileBrokerRental(rental: BrokerRentalRow,
    { provisioner, invoke }: Pick<ReturnType<typeof openManagedMachineProviderEffectHost>, 'provisioner' | 'invoke'>) {
    const action = provisioner.reconciliation?.action;
    if (!action) return undefined;
    const native = rental.native_result;
    return AcquireResultV1Schema.parse(await invoke(action, native?.kind === 'pending'
        ? { nativeOperation: native.nativeOperationRef.value }
        : { correlation: { managedId: rental.managed_id, requestId: rental.start_operation_id,
            launch: rental.choices, deadlineAt: Number(rental.ends_at),
            ...(rental.retention.kind === 'run' ? { finiteRun: true } : {}) } }));
}

export function createBrokerRentalControl(store: Store, settings: BrokerRentalSettings, open: typeof openRentalProvider) {
    const mutating = new Set<string>();
    return { press, register, authorizeClose, withRentalMutation, async closeAccount(homeId: string, accountId: string, signal: AbortSignal) {
        const rentals = await readAccountBrokerRentals(store.pool, homeId, accountId);
        return homeControl(homeId, rentals.map(row => row.managed_id), { command: 'account-close' }, signal);
    } };

    function press(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply) {
        const input = BrokerRentalControlV1Schema.safeParse(job.input);
        if (input.success) return signedControl(input.data, job, request, reply);
        if (job.press.request.actionId !== DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1) return;
        const abandonment = BrokerRentalAbandonmentV1Schema.safeParse(job.input);
        if (abandonment.success) return abandon(abandonment.data, job, request, reply);
    }

    async function authorizeClose(job: BrokerJobV1, scope: { homeId: string; accountId: string }, signal: AbortSignal) {
        const input = BrokerRentalCloseInputV1Schema.safeParse(job.input);
        if (!input.success || job.press.request.requester.accountId !== scope.accountId
            || job.press.request.requester.sessionId !== null) return brokerUnavailable();
        const expired = job.press.request.expiresAt <= Date.now();
        const authorized = await authorize(input.data, job, scope.homeId, expired);
        if (!authorized.ok) return authorized;
        // An expired proof can acknowledge a prior deletion or use the rental's own due policy.
        const command = expired ? { command: 'account-close' as const } : input.data;
        return { ok: true as const, deleteNamed: () => runBatch(authorized.rentals,
            new Map(authorized.entries.map(row => [row.entry_digest, row])), command, signal) };
    }

    async function signedControl(input: Control, job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply) {
        const authorized = await authorize(input, job, settings.authenticatedHome(request));
        if (!authorized.ok) return reply.code(403).send(authorized);
        const result = await runSigned(input, job, authorized, createRequestAbortSignal(reply));
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function authorize(input: SignedControl, job: BrokerJobV1, authenticatedHome: string | undefined, expiredClose = false) {
        const { homeId, requester: { accountId } } = job.press.request;
        if (homeId !== authenticatedHome) return brokerUnavailable();
        const rentals = await readBrokerRentals(store.pool, homeId, input.managedIds);
        const signingColumn = input.command === 'delete' && input.authority === 'rental-withdrawal'
            ? 'withdrawal_public_key' : 'renter_signing_public_key';
        const key = rentals[0]?.[signingColumn];
        const rentalDigests = new Set(rentals.map(row => row.entry_digest));
        if (rentals.length !== input.managedIds.length || !key || !rentals.every(row =>
            row.account_id === accountId && row[signingColumn] === key)) {
            return brokerFailure('broker_signer_unavailable');
        }
        const allowWithdrawn = input.command === 'delete' || input.command === 'close';
        let closeUntil: number | undefined;
        let requiresClosedAccount = false;
        if (input.command === 'close') {
            closeUntil = rentals.reduce((deadline, rental) => Math.min(deadline, readRentalCloseDeadline(rental)), Infinity);
            if (job.press.request.expiresAt > closeUntil) {
                // A failed deletion can pause storage after the Account closes. Its signed press can still use the earlier signing ceiling.
                closeUntil = rentals.reduce((deadline, rental) => Math.min(deadline, readRentalCloseDeadline(rental, true)), Infinity);
                if (job.press.request.expiresAt > closeUntil) return brokerUnavailable();
                requiresClosedAccount = true;
            }
        }
        let rentalEntries: BrokerPinnedEntryRow[] = [];
        const admission = await admitBrokerPress({ job, settings, authenticatedHome, allowWithdrawn,
            store: { readEntries: async digests => {
                const signedDigests = new Set(digests);
                // Resolve both sets against one view of the entry versions.
                const rows = await store.readEntries([...new Set([...signedDigests, ...rentalDigests])], { standingRental: true });
                rentalEntries = rows.filter(row => rentalDigests.has(row.entry_digest));
                return rows.filter(row => signedDigests.has(row.pinned_digest));
            } },
            operation: { actionId: actionByCommand[input.command], allowsSessionRequester: true },
            resolveSigningKey: () => key, ...(closeUntil === undefined ? {} : { proofLifetimeMs: closeUntil - job.press.request.issuedAt }),
            ...(expiredClose ? { verificationTime: job.press.request.expiresAt - 1 } : {}) });
        if (!admission.ok) return admission;
        if (requiresClosedAccount && !await isBrokerAccountClosed(store.pool, { homeId, accountId })) return brokerUnavailable();
        const currentByRentalDigest = new Map(rentalEntries.map(entry => [entry.entry_digest, currentRentalEntryDigest(entry)]));
        const rentalCurrents = new Set(currentByRentalDigest.values());
        const signedCurrents = new Set(admission.entries.map(currentRentalEntryDigest));
        if (currentByRentalDigest.size !== rentalDigests.size || signedCurrents.size !== rentalCurrents.size
            || [...signedCurrents].some(digest => !rentalCurrents.has(digest))) {
            return brokerFailure('broker_signer_unavailable');
        }
        return { ...admission, entries: rentalEntries, signedEntries: admission.entries, currentByRentalDigest, digests: [...rentalDigests].sort(),
            rentals, allowWithdrawn, renterSigningPublicKey: key };
    }

    async function runSigned(input: SignedControl, job: BrokerJobV1,
        admission: Extract<Awaited<ReturnType<typeof authorize>>, { ok: true }>, signal: AbortSignal) {
        const { homeId, requester: { accountId }, operationId } = job.press.request;
        const { rentals, digests, allowWithdrawn } = admission;
        if (input.command === 'inspect' || input.command === 'lookup') {
            return runBatch(rentals, new Map(admission.entries.map(row => [row.entry_digest, row])), input, signal);
        }
        let permissionFailure: Exclude<Awaited<ReturnType<typeof admitPrivateBrokerRentalPerson>>, { ok: true }> | undefined;
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest: admission.digest, signal, success: BrokerJobSuccessV1Schema,
            consume: async () => {
                const consume = async (client: PoolClient) => {
                    if (input.command === 'wake') {
                        // Lock grants in the same digest order as the standing rental pins.
                        for (const entry of admission.signedEntries) {
                            const teamId = entry.scope.settings.rentalTeamId;
                            const owner = readBrokerOwnerV1(entry.scope);
                            if (typeof teamId !== 'string' || owner.kind !== 'account' || owner.accountId === accountId) continue;
                            const current = currentRentalEntryDigest(entry);
                            if (!rentals.some(rental => rental.funding.teamId === teamId
                                && admission.currentByRentalDigest.get(rental.entry_digest) === current)) continue;
                            const permission = await admitPrivateBrokerRentalPerson(client, settings, {
                                homeId, brokerId: settings.brokerId, teamId, ownerAccountId: owner.accountId, accountId,
                                signingPublicKey: admission.renterSigningPublicKey, entryDigest: entry.pinned_digest,
                            });
                            if (!permission.ok) {
                                permissionFailure = permission;
                                return undefined;
                            }
                        }
                    }
                    return store.consumeEntries(digests, operationId, admission.digest, { database: client, allowWithdrawn, standingRental: true });
                };
                return allowWithdrawn ? inBrokerTransaction(store.pool, consume)
                    : (await admitBrokerAccount(store.pool, { homeId, accountId }, consume)) ?? undefined;
            },
            readOutcome: () => store.readOutcome(operationId), preInvocationFailure: brokerUnavailable,
            run: entries => runBatch(rentals, new Map(entries.map(row => [row.entry_digest, row])), input, signal),
        });
        return permissionFailure && !result.ok && result.errorCode === 'broker_operation_unavailable' ? permissionFailure : result;
    }

    async function abandon(input: ReturnType<typeof BrokerRentalAbandonmentV1Schema.parse>, job: BrokerJobV1,
        request: FastifyRequest, reply: FastifyReply) {
        if (job.press.request.entries.length !== 1) return reply.code(403).send(brokerUnavailable());
        const admission = await admitBrokerPress({ job, store, settings, authenticatedHome: settings.authenticatedHome(request),
            allowWithdrawn: true, operation: { actionId: DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } });
        if (!admission.ok) return reply.code(403).send(admission);
        const [entry] = admission.entries;
        if (!entry?.withdrawn) return reply.code(409).send(brokerFailure('broker_rental_entry_active'));
        const { entry_digest: entryDigest, scope } = entry;
        if (!('accountId' in scope) || scope.accountId === undefined) return reply.code(403).send(brokerUnavailable());
        if (input.command === 'preview') {
            const versions = await listBrokerRentalEntryVersions(store.pool, scope);
            if (versions.some(version => !version.withdrawn)) return reply.code(409).send(brokerFailure('broker_rental_entry_active'));
            return { ok: true, result: { managedIds: await listUnconfirmedBrokerRentalEntry(store.pool, versions.map(version => version.entry_digest)) } };
        }
        if (!input.managedIds) return reply.code(403).send(brokerUnavailable());
        const { operationId } = job.press.request;
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest: admission.digest, signal: createRequestAbortSignal(reply), success: BrokerJobSuccessV1Schema,
            consume: () => store.consumeEntries([entryDigest], operationId, admission.digest, { allowWithdrawn: true }),
            readOutcome: () => store.readOutcome(operationId), preInvocationFailure: brokerUnavailable,
            run: () => inBrokerTransaction(store.pool, async client => {
                const versions = await listBrokerRentalEntryVersions(client, scope);
                if (versions.some(version => !version.withdrawn)) return brokerFailure('broker_rental_entry_active');
                if (versions[0]?.entry_digest !== entryDigest) return brokerFailure('broker_rental_entry_changed');
                const digests = versions.map(version => version.entry_digest);
                const unconfirmed = await listUnconfirmedBrokerRentalEntry(client, digests);
                if (unconfirmed.length !== input.managedIds?.length || unconfirmed.some((id, i) => id !== input.managedIds?.[i])) {
                    return brokerFailure('broker_rental_entry_changed');
                }
                await abandonBrokerRentalEntry(client, digests);
                return { ok: true, result: { entryDigest, managedIds: unconfirmed } };
            }),
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function openInventory(
        entry: BrokerPinnedEntryRow | undefined, scope: { homeId: string; providerId: string; teamId?: string }, signal: AbortSignal,
    ) {
        if (!entry || entry.withdrawn || entry.replaced_by_digest || entry.scope.homeId !== scope.homeId
            || entry.scope.brokerId !== settings.brokerId || entry.scope.entryId !== scope.providerId
            || entry.scope.settings.rentalTeamId !== scope.teamId) return null;
        const terms = BrokerRentalTermsV1Schema.safeParse(entry.scope.settings.rental);
        if (!terms.success || terms.data.provider.id !== scope.providerId
            || terms.data.authority !== (scope.teamId ? 'team' : 'operator')) return null;
        const provider = await open(settings, entry, terms.data.provider.provider);
        if (!provider?.openInventory) return null;
        const { context } = openManagedMachineProviderEffectHost({ ...provider, fetch: settings.fetchProvider ?? fetch, signal });
        return provider.openInventory(context);
    }

    async function filterStandingRentals<T extends { managedId: string }>(homeId: string, page: readonly T[]): Promise<T[]> {
        const ids = [...new Set(page.map(item => item.managedId).filter(id => z.uuid().safeParse(id).success))];
        if (!ids.length) return [...page];
        const rows = await readBrokerRentals(store.pool, homeId, ids);
        const standing = new Set(rows.filter(row => !row.gone && !row.abandoned).map(row => row.managed_id));
        return page.filter(item => !standing.has(item.managedId.toLowerCase()));
    }

    async function readInventory(input: z.output<typeof BrokerRentalInventoryReadV1Schema>, signal: AbortSignal) {
        try {
            const [entry] = await store.readEntries([input.entryDigest], { exactEntry: true });
            const client = await openInventory(entry, input, signal);
            if (!client) return brokerFailure('inventory_connection_unavailable');
            const pages: z.output<typeof BrokerRentalInventoryReadSuccessV1Schema>['pages'] = [];
            for await (const page of client.pages({ homeId: input.homeId, connectionId: input.providerId })) {
                signal.throwIfAborted();
                const unrecorded = await filterStandingRentals(input.homeId, page);
                if (unrecorded.length) pages.push(unrecorded.map(({ nativeId, managedId }) => ({ nativeId, managedId })));
            }
            const settled: z.output<typeof BrokerRentalInventoryReadSuccessV1Schema>['settled'] = [];
            for (const operation of input.pending ?? []) {
                signal.throwIfAborted();
                const outcome = BrokerRentalInventoryDeleteOutcomeV1Schema.safeParse((await store.readOutcome(operation))?.result);
                if (!outcome.success) continue;
                const { target, deletion } = outcome.data;
                if (deletion.kind !== 'pending' || target.homeId !== input.homeId
                    || target.providerInventory.providerId !== input.providerId || target.providerInventory.teamId !== input.teamId) continue;
                const observed = await client.reconcileDestroy?.(deletion.operation).catch(() => undefined);
                if (observed && observed.kind !== 'pending') settled.push({ operation, deletion: observed });
            }
            return BrokerRentalInventoryReadSuccessV1Schema.parse({ ok: true, pages, settled });
        } catch {
            return brokerFailure('provider_unavailable');
        }
    }

    async function deleteInventory(job: BrokerJobV1, authenticatedHome: string | undefined, signal: AbortSignal) {
        const input = ManagedInventoryDeleteInputV1Schema.safeParse(job.input);
        if (!input.success || input.data.homeId !== authenticatedHome || job.press.request.entries.length !== 1) return brokerUnavailable();
        const target = input.data;
        const { providerId, teamId, nativeId, managedId } = target.providerInventory;
        const admission = await admitBrokerPress({ job, settings, authenticatedHome,
            store: { readEntries: digests => store.readEntries(digests, { exactEntry: true }) },
            operation: { actionId: MANAGED_DELETE_ACTION_ID_V1 },
        });
        if (!admission.ok) return admission;
        const { homeId, operationId } = job.press.request;
        const { digest, digests } = admission;
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal, success: BrokerRentalInventoryDeleteOutcomeV1Schema,
            consume: () => store.consumeJobEntries(digests, operationId, digest, { exactEntry: true }),
            readOutcome: () => store.readOutcome(operationId),
            run: async ([entry]) => {
                const client = await openInventory(entry, { homeId, providerId, teamId }, signal);
                if (!client) return brokerFailure('inventory_connection_unavailable');
                const item = { nativeId, managedId };
                const native = await client.inspect({ homeId, connectionId: providerId }, item).catch(() => null);
                if (!native) return brokerFailure('provider_unavailable');
                if (native.kind === 'mismatch') return brokerFailure('inventory_ownership_mismatch');
                if (native.kind === 'missing') return brokerFailure('inventory_resource_missing');
                if (!(await filterStandingRentals(homeId, [item])).length) return brokerFailure('inventory_resource_recorded');
                signal.throwIfAborted();
                return { ok: true, target, deletion: await native.remove() };
            },
        });
        if (!result.ok) return result;
        return { ok: true as const, deletion: result.deletion.kind === 'pending'
            ? { kind: 'pending' as const, operation: operationId } : result.deletion };
    }

    function register(app: FastifyInstance) {
        app.post(BROKER_RENTAL_HOME_PATH_V1, async (request, reply) => {
            // Only the Home route that admitted the operator and checked its live records submits this command.
            const deletion = BrokerRentalInventoryDeleteV1Schema.safeParse(request.body);
            if (deletion.success) {
                const result = await deleteInventory(deletion.data.job, settings.authenticatedHome(request), createRequestAbortSignal(reply));
                return reply.code(result.ok ? 200 : 409).send(result);
            }
            const inventory = BrokerRentalInventoryReadV1Schema.safeParse(request.body);
            if (inventory.success) {
                if (inventory.data.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
                const result = await readInventory(inventory.data, createRequestAbortSignal(reply));
                return reply.code(result.ok ? 200 : 503).send(result);
            }
            const parsed = BrokerRentalHomeControlV1Schema.safeParse(request.body);
            if (!parsed.success || parsed.data.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
            const { homeId, managedIds, ...control } = parsed.data;
            if (managedIds.length === 0) {
                const standing = await listStandingBrokerRentals(store.pool, { homeId });
                return { ok: true, result: { standingManagedIds: standing.map(row => row.managed_id) } };
            }
            const result = await homeControl(homeId, managedIds, control, createRequestAbortSignal(reply));
            return reply.code(result.ok ? 200 : 409).send(result);
        });
    }

    async function homeControl(homeId: string, ids: readonly string[], control: HomeControl, signal: AbortSignal) {
        if (!ids.length) return { ok: true as const, result: { rentals: [] } };
        const rentals = await readBrokerRentals(store.pool, homeId, ids);
        const start = control.command === 'due' ? control.start : undefined;
        const readAnswer = async (operationId: string) => (await store.readOutcome(operationId))?.result;
        if (rentals.length !== ids.length) {
            if (start && Date.now() < start.expiresAt) {
                return { ok: true as const, result: { rentals: [{ managedId: ids[0]!, nextAt: start.expiresAt }] } };
            }
            if (start && ids.length === 1
                && await confirmBrokerRentalNeverOrdered(store.pool, homeId, ids[0]!, start)) {
                return { ok: true as const, result: { rentals: [{ managedId: ids[0]!, availability: 'absent' }] } };
            }
            return brokerUnavailable();
        }
        const rental = rentals[0];
        let startAnswer: ReturnType<typeof ManagedBrokerRentalAnswerV1Schema.parse> | undefined;
        if (start) {
            if (!rental || rental.account_id !== start.accountId || rental.press_operation_id !== start.operationId
                || rental.start_operation_id !== deriveBrokerRentalAttemptId(homeId, start.accountId, start.operationId, start.entryIndex)) {
                return brokerUnavailable();
            }
            const now = Date.now();
            const endsAt = rental.retention.kind === 'run' ? rental.retention.endsAt : null;
            const expiry = endsAt === null ? start.expiresAt : Math.min(start.expiresAt, Number(rental.ends_at), endsAt);
            if (!rental.gone && !rental.abandoned && (endsAt === null || (now < expiry && rental.paused_at === null))) {
                const outcome = BrokerJobSuccessV1Schema.safeParse(await readAnswer(rental.start_operation_id)).data;
                const answer = outcome && ManagedBrokerRentalAnswerV1Schema.safeParse(outcome.result).data;
                if (answer?.managedId === rental.managed_id && answer.endsAt === endsAt) startAnswer = answer;
            }
            if (now < expiry) {
                // A definite refusal still belongs to the Start trying its signed fallback.
                return { ok: true as const, result: { rentals: [{ managedId: rental.managed_id, nextAt: expiry }], startAnswer } };
            }
        }
        const entries = await store.readEntries([...new Set(rentals.map(row => row.entry_digest))], { standingRental: true });
        const result = await runBatch(rentals, new Map(entries.map(row => [row.entry_digest, row])), control, signal);
        return startAnswer && result.ok ? { ...result, result: { ...result.result, startAnswer } } : result;
    }

    async function runBatch(rentals: readonly BrokerRentalRow[], entries: ReadonlyMap<string, BrokerEntryRow>, input: Command, signal: AbortSignal) {
        const results = [];
        for (const rental of rentals) {
            const entry = entries.get(rental.entry_digest);
            try {
                const result = await runOnRental(rental, entry, input, signal);
                if (!result.ok && rentals.length === 1) return result;
                results.push({ managedId: rental.managed_id, ...('result' in result ? result.result : result) });
            } catch (error) {
                const failure = (error instanceof ManagedMachineNativeRefusal || error instanceof SystemTaskExecutionError || isPluginError(error)) && error.code !== 'outcome_unknown'
                    ? brokerFailure(error.code) : brokerUncertain();
                if (rentals.length === 1) return failure;
                results.push({ managedId: rental.managed_id, ...failure });
            }
        }
        return { ok: true as const, result: { rentals: results } };
    }

    function runOnRental(rental: BrokerRentalRow, entry: BrokerEntryRow | undefined, input: Command, signal: AbortSignal) {
        if (input.command === 'inspect' || input.command === 'lookup') return effect(rental, entry, input, signal);
        return mutateRental(rental, input, signal);
    }

    async function withRentalMutation<T>(managedId: string, run: () => Promise<T>): Promise<T | undefined> {
        if (mutating.has(managedId)) return;
        mutating.add(managedId);
        try {
            return await run();
        } finally {
            mutating.delete(managedId);
        }
    }

    async function mutateRental(rental: BrokerRentalRow, input: Command, signal: AbortSignal) {
        return await withRentalMutation(rental.managed_id, async () => {
            const [current] = await readBrokerRentals(store.pool, rental.home_id, [rental.managed_id]);
            if (!current) return brokerUnavailable();
            const [entry] = await store.readEntries([current.entry_digest], { standingRental: true });
            if ((input.command === 'wake' || input.command === 'extend' || input.command === 'repair')
                && current.renter_signing_public_key !== rental.renter_signing_public_key) return brokerFailure('broker_credential_withdrawn');
            return await effect(current, entry, input, signal);
        }) ?? brokerFailure('broker_rental_busy');
    }

    async function effect(rental: BrokerRentalRow, entry: BrokerEntryRow | undefined, input: Command, signal: AbortSignal) {
        const success = (result: Record<string, unknown>) => ({ ok: true as const, result });
        const { command } = input;
        const retentionCommand = command === 'due' || command === 'pause' || command === 'run-finished';
        if (entry?.withdrawn && !retentionCommand && command !== 'delete' && command !== 'close' && command !== 'account-close') {
            return brokerFailure('broker_credential_withdrawn');
        }
        if (command === 'repair') {
            if (!rental.installation || !rental.home_descriptor || !rental.press_operation_id || rental.native_result?.kind !== 'bound') {
                return brokerFailure(BROKER_SSH_CUSTODY_UNVERIFIED);
            }
            if (rental.gone || rental.abandoned || rental.paused_at !== null || Date.now() >= Number(rental.ends_at)) {
                return brokerFailure('target_unavailable');
            }
            if (!entry?.envelope) return brokerFailure('credential_unavailable');
            const provider = await open(settings, entry, rental.provider);
            if (!provider) return brokerFailure('credential_unavailable');
            return success(await restartBrokerRentalGuest(settings, provider, rental, signal));
        }
        const pausedAt = rental.paused_at === null ? null : Number(rental.paused_at);
        const wakeLookup = command === 'due' ? input.wake : undefined;
        const wakeLease = command === 'wake' ? input.lease : wakeLookup?.lease;
        const startedAt = wakeLease && readConfirmedRentalWake(rental, wakeLease);
        const wakeEvidence = startedAt === undefined ? {} : { startedAt };
        const absent = (endedAt = pausedAt) => command === 'wake'
            ? { ...brokerFailure('managed_not_found'), details: {
                definiteAbsence: true, ...(endedAt === null ? {} : { endedAt }), ...wakeEvidence,
            } }
            : success({ ...rentalAbsence(retentionCommand ? endedAt : null), ...wakeEvidence });
        if (rental.gone) return absent();
        if (rental.abandoned) return brokerFailure('credential_unavailable');
        const deleteAt = rental.retention.kind === 'run' ? rental.retention.endsAt
            : pausedAt === null ? null : pausedAt + rental.retention.storageMs;
        if (command === 'account-close' && pausedAt !== null) return effect(rental, entry, { command: 'due' }, signal);
        const now = Date.now();
        const paidThrough = Number(rental.ends_at);
        if (wakeLookup) {
            if (startedAt === undefined) {
                const { id, endsAt, fenceToken } = wakeLookup.lease;
                const differentRunningWake = pausedAt === null && rental.wake_confirmation
                    && (paidThrough > endsAt || (paidThrough === endsAt && rental.wake_confirmation.fenceToken !== fenceToken));
                if (rental.lease_id !== id) return success({});
                if (differentRunningWake) {
                    if (now < paidThrough) return success({ nextAt: paidThrough });
                    return effect(rental, entry, { command: 'pause' }, signal);
                }
                if (now < endsAt) return success({ nextAt: endsAt });
                return effect(rental, entry, { command: 'pause' }, signal);
            }
            if (pausedAt === null) return success({ availability: 'present', power: 'running', deleteAt, startedAt });
        }
        if (!entry?.envelope) return brokerFailure('credential_unavailable');
        const dueDelete = (retentionCommand && entry.withdrawn && !entry.account_close_withdrawal)
            || (command === 'due' && (rental.deletion_operation !== null || deleteAt !== null && now >= deleteAt));
        const lease = command === 'due' ? input.lease : undefined;
        if (lease && (lease.id !== rental.lease_id
            || rental.retention.kind === 'run' && lease.endsAt > rental.retention.endsAt)) return brokerFailure('lease_unavailable');
        // A funded extension can reach the Broker after its recorded end.
        const renewThrough = lease && !entry.withdrawn && pausedAt === null && lease.endsAt > Math.max(paidThrough, now)
            ? lease.endsAt : undefined;
        const dueStop = command === 'due' && pausedAt === null && renewThrough === undefined
            && (entry.account_close_withdrawal || now >= paidThrough);
        const deleting = command === 'delete' || command === 'close' || dueDelete;
        const checkingRetention = command === 'due' && !dueDelete && !dueStop;
        if (checkingRetention && pausedAt === null && renewThrough === undefined) return success({ deleteAt,
            nextAt: Math.min(paidThrough, deleteAt ?? Infinity) });
        if (command === 'extend') {
            if (rental.retention.kind !== 'computer' || input.storageMs < rental.retention.storageMs) {
                return brokerFailure('broker_rental_retention_unavailable');
            }
            const terms = BrokerRentalTermsV1Schema.safeParse(entry.scope.settings.rental);
            if (!terms.success) return brokerUnavailable();
            if (terms.data.maxStorageMs !== undefined && input.storageMs > terms.data.maxStorageMs) {
                return brokerFailure('home_compute_policy_excluded');
            }
            await store.pool.query('UPDATE broker_rental SET retention = $2 WHERE managed_id = $1',
                [rental.managed_id, { kind: 'computer', storageMs: input.storageMs }]);
            return success({ deleteAt: pausedAt === null ? null : pausedAt + input.storageMs });
        }
        if (command === 'wake' && (input.lease.id !== rental.lease_id || input.lease.endsAt <= Date.now()
            || (rental.retention.kind === 'run' && input.lease.endsAt > rental.retention.endsAt)
            || (deleteAt !== null && Date.now() >= deleteAt))) return brokerFailure('lease_unavailable');
        const provider = await open(settings, entry, rental.provider);
        if (!provider) return brokerFailure('credential_unavailable');
        const { provisioner, invoke } = openManagedMachineProviderEffectHost({ ...provider, fetch: settings.fetchProvider ?? fetch, signal });
        const intents = provisioner.retention?.supportedIntents ?? [];
        const stop = resolveMachineRetentionNativeIntentV1('stop', intents);
        const renewal = (recorded: number, ends: number) =>
            resolveHostedStoppedStorageRenewalAt(provisioner.retention?.deletionNotices, recorded, ends) ?? ends;
        const parked = (recorded: number, ends: number, refreshed: number) => success({
            availability: 'present', power: stop === 'suspend' ? 'suspended' : 'stopped',
            pausedAt: recorded, deleteAt: ends, nextAt: renewal(refreshed, ends), ...wakeEvidence,
        });
        if (checkingRetention && pausedAt !== null && deleteAt !== null) {
            const recorded = Number(rental.storage_refreshed_at ?? pausedAt);
            if (now < renewal(recorded, deleteAt)) return parked(pausedAt, deleteAt, recorded);
        }
        let native = rental.native_result;
        if (!native || native.kind === 'pending' || native.kind === 'unknown') {
            native = await reconcileBrokerRental(rental, { provisioner, invoke }) ?? native;
            if (command !== 'inspect' && command !== 'lookup' && native?.kind === 'bound') await recordBrokerRentalNative(store.pool, rental.managed_id, native);
        }
        const gone = async (confirmedEndAt?: number) => {
            if (deleting || command === 'due' || command === 'run-finished' || command === 'wake') {
                await confirmBrokerRentalGone(store.pool, rental, confirmedEndAt);
            }
            return absent(pausedAt ?? confirmedEndAt ?? null);
        };
        // The start stored this refusal as its result. One only just read can belong to a create still on its way.
        if (rental.native_result?.kind === 'rejected') return gone();
        if (native?.kind === 'rejected') return native.code === 'managed_not_found' && Date.now() >= Number(rental.ends_at)
            ? gone() : brokerFailure(native.code);
        if (native?.kind === 'unknown' && native.recovery.reason === MANAGED_NATIVE_NO_MATCH_V1 && Date.now() >= Number(rental.ends_at)) {
            return gone();
        }
        const inspect = provisioner.actions?.inspect;
        if (native?.kind !== 'bound' || !isJsonObject(native.resource.value) || !inspect) return brokerUncertain();
        const resource = native.resource.value;
        const observation = MachineProvisionerObservationV1Schema.parse(await invoke(inspect, { resource }));
        if (observation.availability === 'absent') return gone(Date.now());
        if (observation.availability !== 'present') return brokerUncertain();
        const { power } = observation;
        const stopped = power === 'stopped' || power === 'suspended';
        if (command === 'inspect' || command === 'lookup') return success({ availability: 'present', power, deleteAt });
        const powerSet = provisioner.actions.power;
        const setPower = async (intent: NonNullable<ReturnType<typeof resolveMachineWakeNativeIntentV1> | ReturnType<typeof resolveMachineRetentionNativeIntentV1>>, deadlineAt?: number) => {
            if (!powerSet) return brokerUnavailable();
            const result = MachineProvisionerPowerResultV1Schema.parse(await invoke(powerSet, {
                resource, intent, ...(deadlineAt === undefined ? {} : { deadlineAt }),
            }));
            return result.kind === 'confirmed' ? { ok: true as const }
                : result.kind === 'refused' ? brokerFailure(result.code) : brokerUncertain();
        };
        if (deleting) {
            if (dueDelete && !stopped) {
                if (!stop) return brokerUnavailable();
                const stoppedResult = await setPower(stop);
                if (!stoppedResult.ok) return stoppedResult;
                const current = MachineProvisionerObservationV1Schema.parse(await invoke(inspect, { resource }));
                if (current.availability === 'absent') return gone(Date.now());
                if (current.availability !== 'present' || (current.power !== 'stopped' && current.power !== 'suspended')) {
                    return brokerUncertain();
                }
            }
            if (!provisioner.actions.destroy) return brokerUnavailable();
            const destroy = provisioner.actions.destroy;
            let result = MachineProvisionerDestroyResultV1Schema.parse(await invoke(destroy, rental.deletion_operation
                ? { nativeOperation: rental.deletion_operation.value } : { resource }));
            if (result.kind === 'accepted') {
                const operation = result.nativeOperationRef;
                await store.pool.query('UPDATE broker_rental SET deletion_operation = $2 WHERE managed_id = $1', [rental.managed_id, operation]);
                result = MachineProvisionerDestroyResultV1Schema.parse(await invoke(destroy, { nativeOperation: operation.value }));
            }
            if (result.kind === 'confirmed') return gone(Date.now());
            if (result.kind === 'refused') return brokerFailure(result.code);
            if (result.kind === 'unknown') return brokerFailure(result.code ?? 'broker_operation_outcome_uncertain');
            return success({ availability: 'pending', deleteAt });
        }
        if (renewThrough !== undefined && !stopped) {
            const renew = provisioner.actions.renew;
            if (!renew || power !== 'running') return brokerUncertain();
            const result = MachineProvisionerRenewResultV1Schema.parse(await invoke(renew, { resource, deadlineAt: renewThrough }));
            if (result.kind !== 'renewed') return brokerUncertain();
            const confirmed = Math.min(renewThrough, Math.floor(result.nativeExpiry));
            if (confirmed <= paidThrough) return brokerUncertain();
            await store.pool.query('UPDATE broker_rental SET ends_at = $2 WHERE managed_id = $1 AND ends_at < $2',
                [rental.managed_id, confirmed]);
            return success({ availability: 'present', power, deleteAt, nextAt: confirmed,
                ...(result.renewAt === undefined || confirmed === renewThrough ? {} : { renewAt: Math.floor(result.renewAt) }) });
        }
        if (checkingRetention && pausedAt !== null && deleteAt !== null) {
            const wake = resolveMachineWakeNativeIntentV1(power, intents);
            if (!stop || (stopped && !wake)) return brokerUnavailable();
            // The previous refresh can have woken the machine before its answer was lost.
            const wakeResult = stopped && wake ? await setPower(wake, deleteAt).catch(brokerUncertain) : { ok: true as const };
            const stoppedResult = await setPower(stop).catch(brokerUncertain);
            if (!wakeResult.ok) return wakeResult;
            if (!stoppedResult.ok) return stoppedResult;
            const refreshedAt = Date.now();
            await store.pool.query('UPDATE broker_rental SET storage_refreshed_at = $2 WHERE managed_id = $1 AND NOT gone AND NOT abandoned',
                [rental.managed_id, refreshedAt]);
            return parked(pausedAt, deleteAt, refreshedAt);
        }
        const waking = command === 'wake';
        if (command === 'run-finished' && (rental.retention.kind !== 'run'
            || provisioner.billing?.stoppedBilling !== 'not-billed')) return success({ deleteAt, nextAt: deleteAt });
        // A running provider behind the recorded pause can be a Wake whose answer was lost.
        // Leave that interval unconfirmed and let the existing paid-end sweep park it.
        if (waking && power === 'running' && pausedAt !== null && startedAt === undefined) return brokerUncertain();
        const intent = waking ? resolveMachineWakeNativeIntentV1(power, intents) : stop;
        if ((waking && power !== 'running') || (!waking && !stopped)) {
            if (!intent) return brokerUnavailable();
            const result = await setPower(intent, waking ? input.lease.endsAt : undefined);
            if (!result.ok) return result;
        }
        if (waking) {
            const confirmedAt = startedAt ?? Date.now();
            const { endsAt, fenceToken } = input.lease;
            // Keep the first confirmation beside the paid end, even if the signed reply is lost.
            await store.pool.query(`UPDATE broker_rental SET paused_at = NULL, storage_refreshed_at = NULL, ends_at = $2,
                wake_confirmation = $3::jsonb WHERE managed_id = $1`,
                [rental.managed_id, endsAt, { fenceToken, startedAt: confirmedAt }]);
            return success({ availability: 'present', power: 'running', deleteAt: rental.retention.kind === 'run' ? deleteAt : null, startedAt: confirmedAt });
        }
        // The provider's absolute stopped-storage deadline is based on its own stop time.
        const deletionNotice = stopped ? observation.deletionNotices?.find(notice => notice.at !== undefined) : undefined;
        const observedStopAt = deletionNotice?.at === undefined ? undefined : deletionNotice.at - deletionNotice.rule.afterMs;
        const recorded = pausedAt ?? (observedStopAt !== undefined && observedStopAt > 0 ? observedStopAt : Date.now());
        await store.pool.query('UPDATE broker_rental SET paused_at = $2 WHERE managed_id = $1 AND paused_at IS NULL', [rental.managed_id, recorded]);
        const ends = rental.retention.kind === 'run' ? rental.retention.endsAt : recorded + rental.retention.storageMs;
        return parked(recorded, ends, Number(rental.storage_refreshed_at ?? recorded));
    }
}
