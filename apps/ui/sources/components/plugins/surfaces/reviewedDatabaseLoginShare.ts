import { hexToBytes } from '@noble/hashes/utils.js';
import {
    DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1 as loginShare,
    DatabaseConnectionSharedLoginInputV1Schema,
    databaseConnectionSharedLoginDigestV1, databaseConnectionSharedLoginResourceIdV1,
} from '@happier-dev/database-protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { makeOwnedSavedSecretIdV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SavedSecretResourceActionErrorCodeV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { executeItemShareActionV1 } from '@happier-dev/protocol/actions/executor/itemShares';
import { sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';

import { readSavedSecretCatalogInContext, readSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { createHomeDomainActionExecutorForScope, homeDomainFailureCode, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createSavedSecretResource,
    needsSavedSecretRecipientEnvelope, readSavedSecretResourceRecipientReadiness, setSavedSecretResourceGrants, type SavedSecretAdmittedMutationExecute } from '@/sync/ops/settings/savedSecretResourceOperations';
import { openItemShareRecord } from '@/sync/ops/teams/shareRecordTransport';

type Share = NonNullable<SecretsService['databaseLoginShare']>;
type SavedSecretFailure = Exclude<Awaited<ReturnType<typeof setSavedSecretResourceGrants>>, { ok: true }>;
export type ReviewedDatabaseSecret = Readonly<{ resourceId: string; revision: number; encryptionMode: 'plain' | 'e2ee'; teams: readonly string[]; groups: readonly string[]; audience: readonly PrincipalRefV1[] }>;

export type ReviewedDatabaseLoginShare = Readonly<{ ownerAccountId: string; connectionId: string; teams: readonly string[] }>;

const teamsInOrder = (teams: readonly string[]) => [...new Set(teams)].sort();

export function readReviewedDatabaseLoginShare(
    identity: Readonly<{ pluginId: string; localId: string }>, reviewed: unknown, input: unknown, accountId: string,
): ReviewedDatabaseLoginShare | undefined {
    if (identity.pluginId !== loginShare.pluginId || identity.localId !== loginShare.localId
        || !sameStrictJsonValue(reviewed, { action: identity, input })) return undefined;
    const parsed = DatabaseConnectionSharedLoginInputV1Schema.safeParse(input);
    if (!parsed.success || parsed.data.target.ownerAccountId !== accountId) return undefined;
    return { ...parsed.data.target, teams: teamsInOrder(parsed.data.audience.teamGrants) };
}

function refuse(code = 'plugin_secret_custody_unavailable'): never {
    throw new PluginError({ code });
}

export function failReviewedDatabaseSecretMutation(result: Pick<SavedSecretFailure, 'failure'> & { reason: string }): never {
    const failure = result.failure?.actionFailure;
    const details = StrictJsonValueSchema.safeParse(failure?.details);
    throw new PluginError({
        code: result.failure?.code ?? (result.reason === 'outcome_unknown' ? 'plugin_secret_outcome_unknown' : 'plugin_secret_custody_unavailable'),
        ...(details.success ? { details: details.data } : {}),
        ...(failure?.failureCause ? { failureCause: failure.failureCause } : {}),
        ...(failure?.effectAttempted !== undefined ? { effectAttempted: failure.effectAttempted } : {}),
    });
}

export function executeReviewedDatabaseSecretMutation(account: LazyActionAccountContext, signal: AbortSignal,
    allowed: 'secrets.shared.create' | 'secrets.shared.delete' | 'secrets.shared.grants.set',
): SavedSecretAdmittedMutationExecute {
    const home = createHomeDomainActionExecutorForScope(account.accountLifetime.scope, SavedSecretResourceActionErrorCodeV1Schema, () => {
        account.assertCurrent();
        signal.throwIfAborted();
        return true;
    }, account);
    return async mutation => {
        const { actionId, input } = mutation;
        if (actionId !== allowed) return refuse('plugin_secret_save_not_admitted');
        const output = await executeItemShareActionV1({ actionId, input,
            openRecord: kind => openItemShareRecord(account, kind, signal),
            callHome: () => home({ actionId, input, context: { surface: 'ui', authority: 'present_user' }, signal }),
        });
        const failure = ActionExecuteFailureSchema.safeParse(output);
        return failure.success
            ? { kind: 'failed', failure: homeDomainFailureFromActionFailure(failure.data) }
            : { kind: 'succeeded', value: mutation.parse(output) };
    };
}

/** The parent review permits publication only to Teams whose connection grants have settled. */
export function readReviewedDatabasePublicationAudience(teams: readonly string[], reviewed: readonly string[]): readonly string[] {
    if (!teams.length || teams.some(team => !reviewed.includes(team))) return refuse('plugin_secret_save_not_admitted');
    return teamsInOrder(teams);
}

type DatabaseSecretAddress = Readonly<{ legacyId: string; digest: string }>;

export function databaseSharedLoginAddress(ownerAccountId: string, connectionId: string): DatabaseSecretAddress {
    return {
        legacyId: databaseConnectionSharedLoginResourceIdV1(ownerAccountId, connectionId),
        digest: databaseConnectionSharedLoginDigestV1(ownerAccountId, connectionId),
    };
}

/** Resolve the same address for each of the Account's keys, in recovery order. */
async function readDatabaseSecretIds(account: LazyActionAccountContext, address: DatabaseSecretAddress, signal: AbortSignal) {
    const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
    if (accountMode === 'plain') return [address.legacyId];
    const keys = await encryption?.readSavedSecretOwnerKeys(signal);
    try {
        account.assertCurrent();
        if (!keys?.length) return refuse();
        const seed = hexToBytes(address.digest.slice(0, 16));
        return [...new Set(keys.map(key => makeOwnedSavedSecretIdV1(key, () => seed)))];
    } finally { keys?.forEach(key => key.fill(0)); }
}

export async function matchesReviewedDatabaseSecret(account: LazyActionAccountContext, address: DatabaseSecretAddress,
    ref: string, signal: AbortSignal): Promise<boolean> {
    const parsed = parseSavedSecretRefV1(ref);
    return parsed.kind === 'shared_resource' && (await readDatabaseSecretIds(account, address, signal)).includes(parsed.resourceId);
}

/** Match a linked row or find the private row from a previous attempt before choosing an ID for a write. */
export async function findReviewedDatabaseSecret(account: LazyActionAccountContext, address: DatabaseSecretAddress, signal: AbortSignal, allowGroups = false) {
    const ids = await readDatabaseSecretIds(account, address, signal);
    for (const resourceId of ids) {
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const saved = await readReviewedDatabaseSecret(account, ref, signal, { allowGroups });
        if (saved) return { resourceId, ref, saved };
    }
    const resourceId = ids[0]!;
    return { resourceId, ref: formatSharedSavedSecretRefV1(resourceId), saved: null };
}

/** Read one catalog entry without opening the login. */
export async function readReviewedDatabaseSecret(account: LazyActionAccountContext, ref: string,
    signal: AbortSignal, options: Readonly<{ allowGroups?: boolean; allowAccounts?: boolean; forWithdrawal?: boolean }> = {}): Promise<ReviewedDatabaseSecret | null> {
    const parsed = parseSavedSecretRefV1(ref);
    if (parsed.kind !== 'shared_resource') return refuse('plugin_secret_save_not_admitted');
    const { resourceId } = parsed;
    const found = await readSavedSecretCatalogInContext(account, signal, { resourceId });
    if (!found.ok) {
        const code = homeDomainFailureCode(found.failure);
        if (code === 'resource_not_found') return null;
        return refuse(code);
    }
    // A row that can't be read has no resource ID. The read asked for this one row, so it is the damaged one.
    const resource = found.resources.find(candidate => !('resourceId' in candidate) || candidate.entry.ref === ref);
    if (!resource) return null;
    if (!('resourceId' in resource)) return refuse('resource_corrupt');
    const { entry } = resource;
    const mode = await account.resolveAccountMode(signal);
    if (entry.relationship !== 'owner' || !entry.capabilities.manageAccess
        || (entry.owner?.accountId ?? entry.ownerAccountId) !== account.accountId
        || entry.encryptionMode !== mode || entry.revision === null
        || (!options.allowAccounts && entry.audience?.accounts.length) || (!options.allowGroups && entry.audience?.groups.length)) return refuse();
    if (!options.forWithdrawal && entry.materialStatus !== 'ready') return refuse(entry.materialStatus);
    return { resourceId, revision: entry.revision, encryptionMode: mode,
        teams: teamsInOrder(entry.audience?.teams.map(row => row.teamId) ?? []),
        groups: teamsInOrder(entry.audience?.groups.map(row => row.groupId) ?? []),
        audience: [
            ...(entry.audience?.accounts.map(({ accountId }) => ({ kind: 'account' as const, accountId })) ?? []),
            ...(entry.audience?.teams.map(({ teamId }) => ({ kind: 'team' as const, teamId })) ?? []),
            ...(entry.audience?.groups.map(({ teamId, groupId }) => ({ kind: 'group' as const, teamId, groupId })) ?? []),
        ] };
}

/** The linked resource's published audience and envelope preparation, without opening the login. */
export async function readDatabaseLoginPublication(account: LazyActionAccountContext, ref: string, signal: AbortSignal) {
    if (parseSavedSecretRefV1(ref).kind !== 'shared_resource') return { audience: [], pending: false };
    const saved = await readReviewedDatabaseSecret(account, ref, signal, { allowGroups: true, allowAccounts: true });
    if (!saved) return { audience: [], pending: false };
    if (saved.encryptionMode === 'plain' || saved.audience.length === 0) return { audience: saved.audience, pending: false };
    const census = await readSavedSecretResourceRecipientReadiness({ scope: account.accountLifetime.scope, resourceId: saved.resourceId, signal });
    if (!census.ok) return refuse('code' in census ? census.code : homeDomainFailureCode(census.failure));
    if (census.revision !== saved.revision) return refuse('resource_changed');
    return { audience: saved.audience, pending: census.recipients.some(recipient => recipient.account.accountId !== account.accountId
        && needsSavedSecretRecipientEnvelope(recipient)) };
}

export async function openReviewedDatabaseSecretValue(account: LazyActionAccountContext, ref: string, revision: number,
    signal: AbortSignal): Promise<string> {
    const opened = await readSavedSecretContentsInContext(account, [ref], signal, { expectedRevision: revision, requireManage: true });
    if (!opened.ok) return refuse(opened.failure ? homeDomainFailureCode(opened.failure)
        : opened.diagnosticCode ?? (opened.reason === 'changed' ? 'resource_changed' : undefined));
    const content = opened.contents.get(ref)?.content;
    return content?.v === 1 && content.value ? content.value : refuse();
}

export function bindReviewedDatabaseLoginShare(review: ReviewedDatabaseLoginShare) {
    const address = databaseSharedLoginAddress(review.ownerAccountId, review.connectionId);
    return {
        async prepare(account: LazyActionAccountContext, input: Parameters<Share['prepare']>[0],
            readSource: (ref: string) => Promise<string>, signal: AbortSignal) {
            const { ref, resourceId, saved } = await findReviewedDatabaseSecret(account, address, signal);
            if (input.sourceRef !== ref && input.sourceRef === formatSharedSavedSecretRefV1(address.legacyId)) return refuse();
            if (saved && input.sourceRef === ref) {
                await openReviewedDatabaseSecretValue(account, ref, saved.revision, signal);
                return { ref };
            }
            const value = await readSource(input.sourceRef);
            if (saved) {
                if (saved.teams.length) return refuse('resource_changed');
                const stored = await openReviewedDatabaseSecretValue(account, ref, saved.revision, signal);
                if (stored !== value) return refuse('resource_changed');
                return { ref };
            }
            const created = await createSavedSecretResource({
                scope: account.accountLifetime.scope, name: input.label, kind: 'other', value, reviewedResourceId: resourceId,
                accountGrants: [], teamGrants: [], groupGrants: [], signal,
                executeAdmittedMutation: executeReviewedDatabaseSecretMutation(account, signal, 'secrets.shared.create'),
            });
            if (!created.ok) return failReviewedDatabaseSecretMutation(created);
            return { ref };
        },
        async share(account: LazyActionAccountContext, input: Parameters<Share['share']>[0], signal: AbortSignal) {
            const { ref } = input;
            if (!await matchesReviewedDatabaseSecret(account, address, ref, signal)) return refuse('plugin_secret_save_not_admitted');
            const teamGrants = readReviewedDatabasePublicationAudience(input.teamGrants, review.teams);
            const saved = await readReviewedDatabaseSecret(account, ref, signal);
            if (!saved) return refuse('resource_not_found');
            const result = await setSavedSecretResourceGrants({
                scope: account.accountLifetime.scope, resourceId: saved.resourceId, expectedRevision: saved.revision, encryptionMode: saved.encryptionMode,
                accountGrants: [], teamGrants, groupGrants: [], signal,
                executeAdmittedMutation: executeReviewedDatabaseSecretMutation(account, signal, 'secrets.shared.grants.set'),
            });
            if (!result.ok) return failReviewedDatabaseSecretMutation(result);
            if (result.preparation) return refuse('saved_secret_recipient_preparation_pending');
        },
    };
}
