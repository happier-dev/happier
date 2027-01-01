import { isHappierCloudHomeOrigin } from '@happier-dev/cli-common/happierCloud';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HOME_BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1,
    type HomeComputeProviderConnectInputV1, type HomeComputeProviderKeyReplaceInputV1, type HomeComputeProviderRemoveInputV1, type HomeComputeReadV1,
} from '@happier-dev/protocol/home/governance';
import { MANAGED_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedInventoryDeleteInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { BrokerHomeComputeTermsV1Schema, HomeComputeProviderV1Schema, type HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { z } from 'zod/mini';

import { randomUUID } from '@/platform/randomUUID';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { prepareInstalledBrokerEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal, publishInstalledPlainBrokerSigner, verifySelectedBrokerEntry,
    withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import { bindUiBrokerAccount, brokerJobAnswer } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { offerTeamComputeStartPermissions, prepareTeamComputeStartPermissions } from '@/sync/ops/teams/teamComputeBrokerPermissions';
import { classifyHomeGovernanceRefusal, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';

import type { HomeActionFailure } from './homeActionOutcome';

type Provider = HomeComputeProviderV1['provider'];
type BrokerEntry = NonNullable<HomeComputeProviderV1['broker']>;
type ComputeProviderTerms = Pick<HomeComputeProviderV1, 'machinesAtOnce' | 'allowedSizes' | 'monthlySpendUsd' | 'standardHourUsd'>;
export type HomeComputeBrokerRemoval =
    | Readonly<{ kind: 'withdrawal' }>
    | Readonly<{ kind: 'abandonment'; managedIds: readonly string[] }>
    | Readonly<{ kind: 'homeOnly' }>;

export function homeComputeRequiresBroker(scope: ServerAccountScope, read: Pick<HomeComputeReadV1, 'brokerRequired'>): boolean {
    const profile = getServerProfileById(scope.serverId);
    return read.brokerRequired === true || !!profile && isHappierCloudHomeOrigin(profile.canonicalServerUrl ?? profile.serverUrl);
}

export const brokerComputeUnavailable = {
    kind: 'failed', failure: { kind: 'forbidden', retryable: false, code: 'broker_signer_unavailable' },
} as const;

async function bindAccount(scope: ServerAccountScope) {
    try {
        const binding = bindUiBrokerAccount(await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope));
        return binding.kind === 'bound' ? binding.broker : null;
    } catch {
        return null;
    }
}

async function readFormerTerms(authority: Readonly<{ homeId: string; accountId: string }>, brokerId: string,
    row: Readonly<{ id: string; provider: Provider; service: Provider; teamId?: string; broker: BrokerEntry }>) {
    const { homeId, accountId } = authority;
    const entry = (await verifySelectedBrokerEntry(row.broker, { brokerId, homeId, accountId }))?.entry;
    const terms = BrokerHomeComputeTermsV1Schema.safeParse(entry?.settings.rental);
    const service = entry && 'service' in entry.ref ? entry.ref.service : undefined;
    const isSame = (former: Provider | undefined, shown: Provider) =>
        former?.pluginId === shown.pluginId && former.localId === shown.localId;
    return entry && terms.success && entry.entryId === row.id && terms.data.provider.id === row.id
        && entry.settings.rentalTeamId === row.teamId && terms.data.authority === (row.teamId ? 'team' : 'operator')
        && isSame(terms.data.provider.provider, row.provider) && isSame(service, row.service) ? terms.data : null;
}

async function prepareHomeComputeBrokerSave(input: Readonly<{
    scope: ServerAccountScope; provider: Provider; service: Provider; key: string;
    configuration?: Record<string, string>; previous?: HomeComputeProviderV1; reviewed?: ComputeProviderTerms; teamId?: string;
}>) {
    const bound = await bindAccount(input.scope);
    if (!bound) return null;
    const { brokerId, wrappingKey, proofLifetimeMs } = bound.pin;
    const authority = await bound.authority();
    const provider: HomeComputeProviderV1 = input.previous ?? { id: randomUUID(), provider: input.provider, state: 'active' };
    const { broker: previous, ...current } = HomeComputeProviderV1Schema.parse(provider);
    // A renewal signs only what the former entry says and the terms that the person just reviewed, never the Home's own row.
    const former = previous ? await readFormerTerms(authority, brokerId, { ...input, id: current.id, broker: previous }) : undefined;
    if (former === null) return null;
    const terms = former ? { ...former.provider, ...input.reviewed } : { ...current, ...input.reviewed };
    const signedTerms = Object.fromEntries(Object.entries(terms).filter(([, value]) => value !== undefined));
    const prepared = await prepareInstalledBrokerEntry(authority, {
        brokerId, wrappingKey,
        entry: { entryId: terms.id, entryVersion: (previous?.signedEntry.entry.entryVersion ?? 0) + 1,
            ref: { service: input.service, accountId: terms.id }, authenticationModeId: 'token', destination: null,
            settings: { ...(input.teamId ? { rentalTeamId: input.teamId } : {}),
                rental: { ...former, authority: input.teamId ? 'team' : 'operator', provider: signedTerms } } },
        secret: { credentialValues: { token: input.key }, configurationValues: input.configuration ?? {} },
    });
    if (!prepared) return null;
    if (input.teamId && !previous && authority.encryptionMode === 'plain') {
        await publishInstalledPlainBrokerSigner(bound.account, authority);
    }
    const teamStartPermissions = input.teamId
        ? await prepareTeamComputeStartPermissions(bound, authority, { teamId: input.teamId, entry: prepared, newEntry: true })
        : undefined;
    if (teamStartPermissions === null) return null;
    return prepareInstalledBrokerPress(authority, {
        brokerId, proofLifetimeMs, entries: [prepared],
        actionId: input.previous ? HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1 : HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1,
        input: { kind: 'rental-entry-save', enrollment: prepared.enrollment,
            ...(previous ? { previousEntryDigest: previous.entryDigest } : {}),
            ...(teamStartPermissions ? { teamStartPermissions } : {}) },
    });
}

export async function offerInstalledTeamComputeStart(scope: ServerAccountScope, teamId: string, entry: HomeComputeProviderV1,
    { replaceChangedMemberKeys }: Readonly<{ replaceChangedMemberKeys: boolean }>,
) {
    try {
        const bound = await bindAccount(scope);
        if (!bound) return brokerComputeUnavailable;
        const offered = await offerTeamComputeStartPermissions(bound, await bound.authority(), { teamId, entry, replaceChangedMemberKeys });
        if (offered) return null;
    } catch (error) {
        return computePreparationFailure(error);
    }
    return brokerComputeUnavailable;
}

type ComputeWriteTarget = Readonly<{
    scope: ServerAccountScope;
    read: Pick<HomeComputeReadV1, 'revision' | 'choices' | 'providers' | 'brokerRequired'>;
    teamId?: string;
}>;
type ComputePreparationFailure = Readonly<{ kind: 'failed'; failure: HomeActionFailure }>;

function computePreparationFailure(error: unknown): ComputePreparationFailure {
    const refusal = parseActionExecuteFailure(error);
    return refusal ? { kind: 'failed', failure: homeDomainFailureFromActionFailure(refusal) } : brokerComputeUnavailable;
}
type DirectConnect = Omit<Extract<HomeComputeProviderConnectInputV1, { key: string }>, 'expectedRevision'>;
type DirectReplace = Omit<Extract<HomeComputeProviderKeyReplaceInputV1, { key: string }>, 'expectedRevision'>;

export async function prepareComputeProviderConnect({ scope, read, teamId }: ComputeWriteTarget, input: DirectConnect): Promise<HomeComputeProviderConnectInputV1 | ComputePreparationFailure> {
    const request = { expectedRevision: read.revision, provider: input.provider };
    if (!homeComputeRequiresBroker(scope, read)) return { ...input, ...request };
    const { pluginId, localId } = input.provider;
    const service = read.choices.find(choice => choice.provider.pluginId === pluginId && choice.provider.localId === localId)?.service;
    try {
        const brokerJob = service ? await prepareHomeComputeBrokerSave({ ...input, scope, service, teamId }) : null;
        return brokerJob ? { ...request, includeProviderPolicy: true as const, brokerJob } : brokerComputeUnavailable;
    } catch (error) {
        return computePreparationFailure(error);
    }
}

export async function prepareComputeProviderReplace({ scope, read, teamId }: ComputeWriteTarget, input: DirectReplace & Readonly<{
    review?: { revision: number; terms: ComputeProviderTerms };
}>): Promise<HomeComputeProviderKeyReplaceInputV1 | ComputePreparationFailure> {
    const { review, ...key } = input;
    const request = { expectedRevision: read.revision, providerId: input.providerId };
    const row = read.providers.find(({ entry }) => entry.id === input.providerId);
    if (review && (!row?.entry.broker || review.revision !== read.revision)) {
        return { kind: 'failed' as const, failure: classifyHomeGovernanceRefusal('home_settings_revision_conflict') };
    }
    if (!row?.entry.broker && !homeComputeRequiresBroker(scope, read)) return { ...key, ...request };
    try {
        const brokerJob = row?.service ? await prepareHomeComputeBrokerSave({ ...key, scope, teamId,
            provider: row.entry.provider, service: row.service, previous: row.entry, reviewed: review?.terms }) : null;
        return brokerJob ? { ...request, includeProviderPolicy: true as const, brokerJob } : brokerComputeUnavailable;
    } catch (error) {
        return computePreparationFailure(error);
    }
}

export async function prepareComputeInventoryDelete(scope: ServerAccountScope, entry: BrokerEntry, input: ManagedInventoryDeleteInputV1) {
    try {
        const bound = await bindAccount(scope);
        if (!bound) return brokerComputeUnavailable;
        const { brokerId, proofLifetimeMs } = bound.pin;
        const job = await prepareInstalledBrokerPress(await bound.authority(), {
            brokerId, proofLifetimeMs, entries: [entry], actionId: MANAGED_DELETE_ACTION_ID_V1, input,
        });
        return job ?? brokerComputeUnavailable;
    } catch (error) {
        return computePreparationFailure(error);
    }
}

async function prepareHomeComputeBrokerWithdrawal(scope: ServerAccountScope, entry: BrokerEntry) {
    const bound = await bindAccount(scope);
    if (!bound) return null;
    const { brokerId, proofLifetimeMs, wrappingKey } = bound.pin;
    return prepareInstalledBrokerWithdrawal(await bound.authority(), { brokerId, proofLifetimeMs, wrappingKey, entry });
}

async function prepareAbandonment(bound: NonNullable<Awaited<ReturnType<typeof bindAccount>>>, authority: InstalledBrokerJobAuthority,
    entry: BrokerEntry, managedIds?: readonly string[]) {
    const { brokerId, proofLifetimeMs } = bound.pin;
    return prepareInstalledBrokerPress(authority, {
        brokerId, proofLifetimeMs, entries: [entry], actionId: DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1,
        input: managedIds ? { kind: 'rental-entry-abandon', command: 'remove', managedIds: [...managedIds] }
            : { kind: 'rental-entry-abandon', command: 'preview' },
    });
}

const brokerOperationUnavailable = {
    kind: 'failed', failure: { kind: 'unreachable', retryable: true, code: 'broker_operation_unavailable' },
} as const;

export async function previewHomeComputeBrokerRemoval(scope: ServerAccountScope, entry: BrokerEntry,
    options?: Readonly<{ allowAbandonment: false }>) {
    const succeed = (value: HomeComputeBrokerRemoval) => ({ kind: 'succeeded' as const, value });
    // Team removal keeps the provider row while it still owns any standing leases.
    if (entry.withdrawn && options?.allowAbandonment === false) return succeed({ kind: 'homeOnly' });
    const bound = await bindAccount(scope);
    if (!bound) return brokerOperationUnavailable;
    try {
        const authority = await bound.authority();
        const { accountId, homeId } = entry.signedEntry.entry;
        const { brokerId } = bound.pin;
        const ownerKey = entry.signedEntry.entry.ownerSigningPublicKey;
        if (homeId !== authority.homeId || !await verifySelectedBrokerEntry(entry, { brokerId, homeId, accountId })) {
            return brokerOperationUnavailable;
        }
        const signingKey = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) =>
            encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'));
        if (!authority.isCurrent()) return brokerOperationUnavailable;
        if (accountId !== authority.accountId || !signingKey) return succeed({ kind: 'homeOnly' });
        if (!entry.withdrawn && signingKey === ownerKey) return succeed({ kind: 'withdrawal' });
        // This device's key may have taken over from the one that signed the entry. The Broker knows.
        const job = await prepareAbandonment(bound, authority, entry);
        if (!job) return brokerComputeUnavailable;
        const response = brokerJobAnswer.safeParse(await bound.post(HOME_BROKER_JOBS_PATH_V1, job));
        const preview = z.object({ managedIds: z.array(z.uuid()) }).safeParse(response.success ? response.data.result : undefined);
        if (preview.success) return succeed({ kind: 'abandonment', managedIds: preview.data.managedIds });
    } catch (error) {
        const refusal = parseActionExecuteFailure(error);
        if (!entry.withdrawn && refusal?.errorCode === 'broker_rental_entry_active') return succeed({ kind: 'withdrawal' });
        if (refusal?.errorCode === 'broker_signer_unavailable') return succeed({ kind: 'homeOnly' });
        if (refusal) return { kind: 'failed' as const, failure: homeDomainFailureFromActionFailure(refusal) };
    }
    return brokerOperationUnavailable;
}

export async function prepareComputeProviderRemoval(scope: ServerAccountScope, read: Pick<HomeComputeReadV1, 'revision' | 'providers'>,
    providerId: string, confirmation?: Readonly<{ revision: number; removal: HomeComputeBrokerRemoval }>,
): Promise<HomeComputeProviderRemoveInputV1 | typeof brokerComputeUnavailable> {
    const request = { expectedRevision: confirmation?.revision ?? read.revision, providerId };
    const entry = read.providers.find(({ entry }) => entry.id === providerId)?.entry.broker;
    if (!confirmation && !entry) return request;
    if (!entry || !confirmation) return brokerComputeUnavailable;

    const brokerRequest = { ...request, includeProviderPolicy: true } as const;
    const { removal } = confirmation;
    if (removal.kind === 'homeOnly') return { ...brokerRequest, removeWithoutBrokerWithdrawal: true };
    try {
        if (removal.kind === 'withdrawal') {
            const withdrawal = await prepareHomeComputeBrokerWithdrawal(scope, entry);
            if (withdrawal) return { ...brokerRequest, withdrawal };
        } else {
            const bound = await bindAccount(scope);
            const abandonment = bound ? await prepareAbandonment(bound, await bound.authority(), entry, removal.managedIds) : null;
            if (abandonment) return { ...brokerRequest, abandonment };
        }
    } catch {
        return brokerComputeUnavailable;
    }
    return brokerComputeUnavailable;
}
