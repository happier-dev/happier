import type { OutboundIdentityFetch } from '@/app/net/outboundIdentityFetch';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import {
    computeBrokerEntryDigestV1, computeBrokerSealedSecretDigestV1, createBrokerEntrySigningInputV1,
    readBrokerEntryHeaderV1, verifyBrokerOwnerSignatureV1, type BrokerEntryHeaderV1, type BrokerJobV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1 } from '@happier-dev/protocol/home/governance';
import { isJsonObject, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { readManagedProvisionerCredentialRootRoleV1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { BrokerHomeComputeSaveV1Schema, BrokerHomeComputeTermsV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { MANAGED_NATIVE_NO_MATCH_V1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { MachineProvisionerCheckResultV1Schema, MachineProvisionerObservationV1Schema, MachineProvisionerOptionsResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { openManagedMachineProviderEffectHost } from '@/app/workers/hostedMachineProviderEffectHost';

import { readBrokerEntryWrappingKey } from './privateBrokerEntrySecret';
import { admitBrokerAccount } from './privateBrokerAccountStore';
import { enrollPrivateBrokerPersonPermissions, TeamComputeOfferRefusal, teamComputePermissionsMatch } from './privateBrokerPermissions';
import { admitBrokerPress } from './privateBrokerJobs';
import { reconcileBrokerRental, type createBrokerRentalControl } from './privateBrokerRentalControl';
import { listBrokerRentalEntryVersions, listStandingBrokerRentals, type StandingRentalEntry } from './privateBrokerRentalStore';
import { openRentalProvider, type BrokerRentalSettings } from './privateBrokerRentals';
import { isRentalEntrySuccessor, type BrokerPinnedEntryRow, type connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

const providerRead = z.strictObject({ kind: z.literal('rental-entry-read'), selectors: z.optional(z.record(z.string(), StrictJsonValueSchema)) });
type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;

export function createBrokerRentalAdministration(store: Store, settings: BrokerRentalSettings,
    withRentalMutation: ReturnType<typeof createBrokerRentalControl>['withRentalMutation']) {
    return (job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) => {
        const { actionId } = job.press.request;
        const invocation = (): Invocation => ({
            job, reply, fetch: fetchProvider, signal: createRequestAbortSignal(reply), authenticatedHome: settings.authenticatedHome(request),
        });
        if (actionId === HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1 || actionId === HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1) {
            return save(invocation(), actionId);
        }
        const role = readManagedProvisionerCredentialRootRoleV1(actionId);
        if (role !== 'check' && role !== 'options') return;
        const parsed = providerRead.safeParse(job.input);
        if (parsed.success) return read(invocation(), role, parsed.data.selectors);
    };

    type Invocation = Readonly<{ job: BrokerJobV1; reply: FastifyReply; fetch: OutboundIdentityFetch['fetch']; signal: AbortSignal; authenticatedHome: string | undefined }>;
    async function save({ job, reply, fetch, signal, authenticatedHome }: Invocation,
        actionId: typeof HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1 | typeof HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1) {
        const parsed = BrokerHomeComputeSaveV1Schema.safeParse(job.input);
        if (!parsed.success) return reply.code(400).send(brokerUnavailable());
        const { enrollment: { entry, signature, sealedSecret }, previousEntryDigest, teamStartPermissions } = parsed.data;
        const terms = BrokerHomeComputeTermsV1Schema.safeParse(entry.settings.rental);
        const digest = computeBrokerEntryDigestV1(entry);
        const { request } = job.press;
        const teamId = entry.settings.rentalTeamId;
        if (!terms.success || (terms.data.authority === 'team' ? typeof teamId !== 'string' || !teamId : teamId !== undefined)
            || terms.data.provider.id !== entry.entryId || entry.completion
            || request.entries.length !== 1 || request.entries[0]!.entryDigest !== digest || entry.destination !== null
            || request.requester.accountId !== entry.accountId || entry.homeId !== authenticatedHome
            || (actionId === HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1 && previousEntryDigest)
            || !readBrokerEntryWrappingKey(settings, sealedSecret.keyId) || entry.sealedSecretDigest !== computeBrokerSealedSecretDigestV1(sealedSecret)) {
            return reply.code(403).send(brokerUnavailable());
        }
        if (!await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, signature, createBrokerEntrySigningInputV1(entry))) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const header = readBrokerEntryHeaderV1(entry);
        const candidate: BrokerPinnedEntryRow = { scope: header, entry_digest: digest, pinned_digest: digest, envelope: sealedSecret,
            storage_version: null, reauth_required: false, withdrawn: false };
        const admitted = await admitBrokerPress({ job, settings, authenticatedHome, operation: { actionId },
            store: { readEntries: async () => [candidate] } });
        if (!admitted.ok) return reply.code(403).send(admitted);

        const existing = await store.readEntries(previousEntryDigest ? [digest, previousEntryDigest] : [digest]);
        const replay = existing.find(row => row.entry_digest === digest && !row.withdrawn);
        if (replay) return { ok: true, result: { entryDigest: digest } };
        if (previousEntryDigest) {
            const previous = existing.find(row => row.entry_digest === previousEntryDigest);
            if (!previous || previous.withdrawn || previous.scope.accountId === undefined
                || !isRentalEntrySuccessor(previous.scope, header)) {
                return reply.code(409).send(brokerFailure('broker_credential_withdrawn'));
            }
        } else if (entry.entryVersion !== 1) {
            return reply.code(403).send(brokerUnavailable());
        }
        const opened = await openRentalProvider(settings, candidate, terms.data.provider.provider);
        if (!opened) return reply.code(403).send(brokerUnavailable());
        if (teamStartPermissions && (typeof teamId !== 'string'
            || !teamComputePermissionsMatch(teamStartPermissions, candidate, teamId, entry.entryId))) {
            return reply.code(403).send(brokerUnavailable());
        }
        const { context } = openManagedMachineProviderEffectHost({ ...opened, fetch, signal });
        const health = await opened.readHealth(context);
        if (health.status === 'reconnectRequired') return reply.code(403).send(brokerFailure('home_compute_key_refused'));
        if (health.status !== 'connected') return reply.code(503).send(brokerFailure('home_compute_provider_unavailable'));
        const moveEntryDigests = previousEntryDigest ? await proveRentalEntryGroups(header, candidate, fetch, signal) : [];
        if (!moveEntryDigests) return reply.code(503).send(brokerFailure('home_compute_provider_unavailable'));
        try {
            const stored = teamStartPermissions?.length && typeof teamId === 'string'
                ? await admitBrokerAccount(store.pool, header, async client => {
                    if (!await store.saveRentalEntry(header, sealedSecret, digest, previousEntryDigest, client, moveEntryDigests)) return false;
                    const scope = { homeId: entry.homeId, brokerId: entry.brokerId, accountId: entry.accountId };
                    const results = await enrollPrivateBrokerPersonPermissions(store, settings, teamStartPermissions, scope, teamId, { client, entry: candidate });
                    const refusal = results?.find(result => result.status === 403);
                    if (!results || refusal) throw new TeamComputeOfferRefusal(refusal?.body ?? brokerUnavailable());
                    return true;
                })
                : await store.saveRentalEntry(header, sealedSecret, digest, previousEntryDigest, undefined, moveEntryDigests);
            if (!stored) return reply.code(409).send(brokerFailure('broker_credential_withdrawn'));
        } catch (error) {
            if (!(error instanceof TeamComputeOfferRefusal)) throw error;
            return reply.code(403).send(error.refusal);
        }
        return { ok: true, result: { entryDigest: digest } };
    }

    async function proveRentalEntryGroups(header: BrokerEntryHeaderV1, candidate: BrokerPinnedEntryRow,
        fetch: Invocation['fetch'], signal: AbortSignal) {
        const versions = await listBrokerRentalEntryVersions(store.pool, header);
        // New terms apply to later Starts. A standing rental keeps its own recorded choices and needs the key that still reaches it.
        const rentals = await listStandingBrokerRentals(store.pool, { entryDigests: versions.map(row => row.entry_digest) });
        const proven = new Set<string>();
        const unanswered = new Set<string>();
        for (const rental of rentals) {
            const { entry_digest, managed_id, native_result } = rental;
            // A recorded refusal means the provider made nothing.
            if (proven.has(entry_digest) || native_result?.kind === 'rejected') continue;
            try {
                const look = () => lookWithCandidate(rental, candidate, fetch, signal);
                // A Start on its way holds its rental. Its computer can still appear after any answer given now.
                const availability = native_result?.kind === 'bound' ? await look() : await withRentalMutation(managed_id, look);
                if (availability === 'present') proven.add(entry_digest);
                else if (availability !== 'absent') unanswered.add(entry_digest);
            } catch {
                unanswered.add(entry_digest);
            }
        }
        for (const digest of unanswered) if (!proven.has(digest)) return undefined;
        return [...proven];
    }

    async function lookWithCandidate(rental: StandingRentalEntry, candidate: BrokerPinnedEntryRow,
        fetch: Invocation['fetch'], signal: AbortSignal): Promise<'present' | 'absent' | 'unavailable'> {
        let native = rental.native_result;
        // A Start that failed, or whose paid time is over, doesn't hold the replacement back unless its computer is found.
        const unproven = native?.kind !== 'bound' && (rental.start_result !== null || Date.now() >= Number(rental.ends_at))
            ? 'absent' : 'unavailable';
        const opened = await openRentalProvider(settings, candidate, rental.provider);
        if (!opened) return unproven;
        const host = openManagedMachineProviderEffectHost({ ...opened, fetch, signal });
        if (native?.kind !== 'bound') {
            native = await reconcileBrokerRental(rental, host) ?? null;
            if ((native?.kind === 'unknown' && native.recovery.reason === MANAGED_NATIVE_NO_MATCH_V1)
                || (native?.kind === 'rejected' && native.code === 'managed_not_found')) return 'absent';
            if (native?.kind !== 'bound') return unproven;
        }
        const inspect = host.provisioner.actions?.inspect;
        if (!inspect || !isJsonObject(native.resource.value)) return 'unavailable';
        return MachineProvisionerObservationV1Schema.parse(await host.invoke(inspect, { resource: native.resource.value })).availability;
    }

    async function read({ job, reply, fetch, signal, authenticatedHome }: Invocation, role: 'check' | 'options',
        selectors: z.output<typeof providerRead>['selectors']) {
        const { actionId, entries } = job.press.request;
        if (entries.length !== 1) return reply.code(403).send(brokerUnavailable());
        const admitted = await admitBrokerPress({ job, store, settings, authenticatedHome, operation: { actionId } });
        if (!admitted.ok) return reply.code(403).send(admitted);
        const [entry] = admitted.entries;
        const terms = BrokerHomeComputeTermsV1Schema.safeParse(entry!.scope.settings.rental);
        if (!terms.success) return reply.code(403).send(brokerUnavailable());
        const opened = await openRentalProvider(settings, entry!, terms.data.provider.provider);
        if (!opened) return reply.code(403).send(brokerUnavailable());
        const { provisioner, invoke } = openManagedMachineProviderEffectHost({ ...opened, fetch, signal });
        const leaf = provisioner.actions[role];
        if (!leaf) return reply.code(403).send(brokerUnavailable());
        const schema = role === 'check' ? MachineProvisionerCheckResultV1Schema : MachineProvisionerOptionsResultV1Schema;
        try {
            const result = schema.safeParse(await invoke(leaf, selectors ?? {}));
            return result.success ? { ok: true, result: result.data } : reply.code(503).send(brokerFailure('home_compute_provider_unavailable'));
        } catch (error) {
            if (isPluginError(error)) return reply.code(409).send(brokerFailure(error.code));
            throw error;
        }
    }
}
