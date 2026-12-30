import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { BrokerJobV1Schema, type BrokerJobV1, type BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { openVerifiedBrokerRentalReceiptV1 } from '@happier-dev/protocol/broker/brokerRentalReceiptV1';
import { BrokerRentalPresetLaunchV1Schema, BrokerRentalStartV1Schema, digestBrokerRentalPresetLaunchV1, sealBrokerRentalOperandV1, type BrokerRentalPresetLaunchV1, type BrokerRentalRetentionV1, type BrokerRentalStartV1, type BrokerRentalWorkflowStartV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { allowsBrokerRentalPresetLaunchV1, BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1, BrokerHomeComputeTermsV1Schema, CloudComputerOfferV1Schema,
    type CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { HOSTED_SANDBOX_DELETE_AFTER_MS } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';

import { requireTerminalRecoveryDeviceForRental } from '@/auth/terminal/resolveProvisioningMaterial';
import { readAccountResourceSealCurrentness } from '@/sync/api/account/readAccountResourceSealRecipient';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { observeAuthenticatedServerFeaturesFresh } from '@/sync/api/capabilities/serverFeaturesClient';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { signInstalledBrokerPress, verifySelectedBrokerEntry, withInstalledBrokerJobSigningSeed,
    type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

type Pin = Readonly<{
    homeId: string;
    brokerId: string;
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    proofLifetimeMs: number;
    rentalReceiptPublicKey: string;
}>;

type Funding = BrokerRentalStartV1['funding'];
type Providers = NonNullable<CloudComputerOfferV1['providers']>;

function rentalAnswerKey(seed: Uint8Array, homeId: string, brokerId: string, accountId: string, operationId: string) {
    return deriveKey(seed, 'Happier Broker Rental Answer v1', [homeId, brokerId, accountId, operationId]);
}

export async function prepareInstalledUiBrokerRentalStart(authority: InstalledBrokerJobAuthority, input: Readonly<{
    pin: Pin;
    home: HomeConnectionDescriptorV1;
    providers: Providers;
    operationId: string;
    funding: Funding;
    renterEncryptionPublicKey?: string;
    requesterSessionId?: BrokerPressV1['requester']['sessionId'];
    retention?: BrokerRentalRetentionV1;
    workflow?: BrokerRentalWorkflowStartV1;
    presetLaunch?: BrokerRentalPresetLaunchV1;
}>): Promise<BrokerJobV1 | null> {
    const { pin, home, providers, operationId, funding } = input;
    const plain = authority.encryptionMode === 'plain';
    if (home.homeServerIdentityId !== pin.homeId
        || (plain ? input.renterEncryptionPublicKey !== undefined || Boolean(input.workflow) || input.retention?.kind === 'run'
            : authority.encryptionMode !== 'e2ee' || !input.renterEncryptionPublicKey)) return null;
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, seed) => {
        if (homeId !== pin.homeId) return null;
        const { accountId } = authority;
        const { brokerId } = pin;
        const renterSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        const entries: BrokerRentalStartV1['entries'] = [];
        const launch = input.presetLaunch;
        const presetLaunchDigest = launch && digestBrokerRentalPresetLaunchV1(launch);
        const issuedAt = Date.now();
        const desired = input.retention ?? { kind: 'computer', storageMs: HOSTED_SANDBOX_DELETE_AFTER_MS };
        let duration = desired.kind === 'computer' ? desired.storageMs : Math.min(
            desired.endsAt - issuedAt, PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 * 1000);
        for (const { providerId, entryDigest, signedTerms } of providers) {
            if (!entryDigest || !signedTerms) break;
            const candidate = await verifySelectedBrokerEntry({ entryDigest, signedEntry: signedTerms },
                { homeId, brokerId, accountId: signedTerms.entry.accountId }, signedTerms.entry.ownerSigningPublicKey);
            const terms = BrokerHomeComputeTermsV1Schema.safeParse(candidate?.entry.settings.rental);
            if (!terms.success || terms.data.provider.id !== providerId) return null;
            const matchesPreset = launch && presetLaunchDigest && terms.data.provider.provider.pluginId === launch.provider.pluginId
                && terms.data.provider.provider.localId === launch.provider.localId
                && allowsBrokerRentalPresetLaunchV1(terms.data, funding.size, {
                    ownsEntry: signedTerms.entry.accountId === accountId && signedTerms.entry.ownerSigningPublicKey === renterSigningPublicKey,
                    digest: presetLaunchDigest,
                });
            if (launch && !matchesPreset) continue;
            const maximum = desired.kind === 'computer' ? terms.data.maxStorageMs : terms.data.maxRunMs;
            if (maximum !== undefined) duration = Math.min(duration, maximum);
            entries.push({ providerId, entryDigest, ...(matchesPreset ? { presetLaunchDigest } : {}) });
        }
        if (!entries.length || duration <= 0) return null;
        const answerKey = rentalAnswerKey(seed, homeId, brokerId, accountId, operationId);
        try {
            const sealedOperand = await sealBrokerRentalOperandV1({ wrappingKey: pin.wrappingKey, operandId: operationId,
                value: { answerKey: encodeBase64(answerKey, 'base64url'), ...(launch ? { presetLaunch: launch } : {}) }, randomBytes: getRandomBytes });
            const start = BrokerRentalStartV1Schema.safeParse({
                kind: 'rental-start', entries, renterSigningPublicKey,
                ...(input.renterEncryptionPublicKey ? { renterEncryptionPublicKey: input.renterEncryptionPublicKey } : {}),
                funding, home, sealedOperand, ...(input.workflow ? { workflow: input.workflow } : {}), retention: desired.kind === 'computer'
                    ? { kind: 'computer', storageMs: duration } : { kind: 'run', endsAt: issuedAt + duration },
            });
            if (!start.success) return null;
            return signInstalledBrokerPress(seed, { v: 1, brokerId, homeId, requester: { accountId, sessionId: input.requesterSessionId ?? null },
                operationId, actionId: MANAGED_ACQUIRE_ACTION_ID_V1, issuedAt, expiresAt: issuedAt + pin.proofLifetimeMs },
            start.data, entries.map(entry => entry.entryDigest));
        } finally {
            answerKey.fill(0);
        }
    });
}

/** Read the current candidate order for the selected Home and funding at the real App press. */
export async function prepareUiBrokerRentalStart({ account, funding, operationId, signal, requesterSessionId, retention, workflow,
    offer, home, renterEncryptionPublicKey, launch }: Readonly<{
        account: LazyActionAccountContext;
        funding: Funding;
        operationId: string;
        signal?: AbortSignal;
        requesterSessionId?: BrokerPressV1['requester']['sessionId'];
        retention?: BrokerRentalRetentionV1;
        workflow?: BrokerRentalWorkflowStartV1;
        offer?: CloudComputerOfferV1;
        renterEncryptionPublicKey?: string;
        home?: HomeConnectionDescriptorV1;
        launch?: Pick<BrokerRentalPresetLaunchV1, 'provider' | 'schemaVersion'> & { choices: unknown };
    }>): Promise<BrokerJobV1 | null> {
    const binding = bindUiBrokerAccount(account, signal);
    if (binding.kind !== 'bound') return null;
    const bound = binding.broker;
    const { rentalReceiptPublicKey } = bound.pin;
    if (!rentalReceiptPublicKey) return null;
    const selectedLaunch = launch ? BrokerRentalPresetLaunchV1Schema.parse({
        provider: launch.provider, schemaVersion: launch.schemaVersion, choices: launch.choices,
    }) : undefined;
    if (!offer) {
        const path = selectedLaunch ? BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1 + '&brokerPresetLaunches=1'
            : BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1;
        const response = await account.request(path, { method: 'GET', signal });
        account.assertCurrent();
        if (response.status === 404) return null;
        if (!response.ok) throw new ManagedMachineControllerError('managed_request_failed', response.status);
        offer = CloudComputerOfferV1Schema.parse(await response.json());
    }
    const source = offer.sources.find(source => source.team?.id === funding.teamId);
    const offeredProviders = offer.providers?.filter(({ signedTerms }) => {
        const team = signedTerms?.entry.settings.rentalTeamId;
        return team === undefined || !workflow && team === funding.teamId;
    });
    const offeredByTeam = offeredProviders?.some(({ signedTerms, sizes }) => funding.teamId !== undefined
        && signedTerms?.entry.settings.rentalTeamId === funding.teamId && sizes?.includes(funding.size));
    if (!workflow && !offeredByTeam && source?.directTeamProviderSizes?.includes(funding.size)) return null;
    const presetProviders = selectedLaunch && offeredProviders?.filter(({ signedTerms, presetSizes }) => {
        if (!presetSizes?.includes(funding.size)) return false;
        const terms = BrokerHomeComputeTermsV1Schema.safeParse(signedTerms?.entry.settings.rental);
        return terms.success && terms.data.provider.provider.pluginId === selectedLaunch.provider.pluginId
            && terms.data.provider.provider.localId === selectedLaunch.provider.localId;
    });
    const presetLaunch = presetProviders && presetProviders.length ? selectedLaunch : undefined;
    const sizedProviders = presetLaunch && presetProviders
        ? presetProviders.filter(provider => provider.sizes?.includes(funding.size))
        : offeredProviders?.filter(provider => provider.sizes?.includes(funding.size) && !provider.presetSizes?.includes(funding.size));
    const firstBroker = workflow || presetLaunch ? sizedProviders?.findIndex(provider => provider.entryDigest) ?? -1 : 0;
    const providers = firstBroker < 0 ? undefined : sizedProviders?.slice(firstBroker);
    if (!providers?.[0]?.entryDigest) {
        if (presetLaunch) throw new ManagedMachineControllerError('home_compute_policy_excluded');
        if (workflow) throw new ManagedMachineControllerError('provider_unavailable');
        return null;
    }
    if (!home) {
        const observation = await observeAuthenticatedServerFeaturesFresh({
            request: (path, init, options) => account.request(path, { ...init, signal }, options),
        });
        if (observation.status === 'ready') home = observation.features.homeConnectionDescriptor;
    }
    if (!home || home.homeServerIdentityId !== bound.pin.homeId
        || new URL(home.canonicalServerUrl).origin !== new URL(bound.pin.homeOrigin).origin) {
        throw new ManagedMachineControllerError('provider_unavailable');
    }
    const authority = await bound.authority();
    const encryptionPublicKey = authority.encryptionMode === 'plain' ? undefined
        : renterEncryptionPublicKey ?? (await requireTerminalRecoveryDeviceForRental({
        credentials: account.credentials, homeId: bound.pin.homeId,
        readCurrentness: () => readAccountResourceSealCurrentness({
            request: account.request, homeId: bound.pin.homeId, accountId: account.accountId, signal,
            assertCurrent: account.assertCurrent,
        }),
    })).xWingDraft11Pk;
    const job = await prepareInstalledUiBrokerRentalStart(authority, {
        pin: { ...bound.pin, rentalReceiptPublicKey }, home, providers, operationId, funding, renterEncryptionPublicKey: encryptionPublicKey, requesterSessionId, retention, workflow, presetLaunch,
    });
    if (job) return job;
    throw new ManagedMachineControllerError(presetLaunch ? 'home_compute_policy_excluded' : 'provider_unavailable');
}

export async function openInstalledUiBrokerRentalReceipt(authority: InstalledBrokerJobAuthority, input: Readonly<{
    pin: Parameters<typeof openVerifiedBrokerRentalReceiptV1>[0]['pin'];
    job: unknown;
    sealedAnswer: string;
    managedId: string;
}>) {
    const job = BrokerJobV1Schema.safeParse(input.job);
    if (!job.success) return null;
    const start = BrokerRentalStartV1Schema.safeParse(job.data.input);
    if (!start.success || (start.data.renterEncryptionPublicKey ? 'e2ee' : 'plain') !== authority.encryptionMode) return null;
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, seed) => {
        if (homeId !== input.pin.homeId) return null;
        const { accountId } = authority;
        const answerKey = rentalAnswerKey(seed, homeId, input.pin.brokerId, accountId, job.data.press.request.operationId);
        try {
            return await openVerifiedBrokerRentalReceiptV1({
                originalJob: job.data, sealedAnswer: input.sealedAnswer, managedId: input.managedId, answerKey,
                accountId, accountSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'), pin: input.pin,
            });
        } finally { answerKey.fill(0); }
    });
}
