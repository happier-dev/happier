import { readAccountSettingValueForBackendTarget } from '../account/settings/accountSettings.js';
import type { BackendTargetRefV2Input } from '../backends/targets/backendTargetRefV2.js';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { readBuiltInLegacyConnectedServiceIdForQualifiedService } from './connectedServiceBindings.js';
import { buildQualifiedConnectedAccountLocalSubjectId, QualifiedConnectedAccountRefSchema } from './qualifiedConnectedAccountPersistence.js';
import type { PluginConnectedAccountAuthenticationModeV2 } from './pluginConnectedAccountAuthenticationV2.js';
import { isOwnedQualifiedConnectedAccountGroupMemberV4, type QualifiedConnectedAccountGroupMemberV4 } from './qualifiedConnectedAccountProjectionsV4.js';

export function readConnectedAccountUsageConsentPoolMembers(members: readonly QualifiedConnectedAccountGroupMemberV4[]): string[] {
    return members.flatMap(member =>
        member.enabled && isOwnedQualifiedConnectedAccountGroupMemberV4(member) ? [member.connectedAccountId] : []);
}

/** The descriptor capability of a service whose quota/usage Happier reads itself. */
export const CONNECTED_ACCOUNT_USAGE_CAPABILITY = 'usage';

/** Account setting holding each service's "Read account usage" switch (shared with 0.2's released-alias keys). */
export const CONNECTED_ACCOUNT_USAGE_READS_SETTING_KEY = 'connectedServicesAccountUsageReadsByServiceIdV1';

/** A service gets the switch when it has a usage reader or declares account-status consent. */
export function hasConnectedAccountUsageReadsSwitch(descriptor: Readonly<{
    capabilities?: readonly string[] | null;
    accountStatusConsent?: unknown;
}> | null | undefined): boolean {
    return Boolean(descriptor?.accountStatusConsent) || descriptor?.capabilities?.includes(CONNECTED_ACCOUNT_USAGE_CAPABILITY) === true;
}

function serviceKeys(service: PluginContributionIdentityV1): readonly string[] {
    const legacy = readBuiltInLegacyConnectedServiceIdForQualifiedService(service);
    return legacy ? [buildQualifiedPluginContributionKey(service), legacy] : [buildQualifiedPluginContributionKey(service)];
}

export function usesQualifiedAccountUsageReads(
    service: PluginContributionIdentityV1,
    declaredConsent: unknown,
    modes: readonly PluginConnectedAccountAuthenticationModeV2[] | undefined,
): boolean {
    return Boolean(declaredConsent)
        && readBuiltInLegacyConnectedServiceIdForQualifiedService(service) === null
        && modes?.some(mode => 'configuration' in mode && mode.configuration?.scope === 'account') === true;
}

function usageReadsKeys(key: string): readonly string[] | null {
    const service = parseQualifiedPluginContributionKey(key);
    if (service) return serviceKeys(service);
    try {
        const parts: unknown = JSON.parse(key);
        if (!Array.isArray(parts) || parts.length !== 3) return null;
        const account = QualifiedConnectedAccountRefSchema.safeParse({
            service: { pluginId: parts[0], localId: parts[1] }, accountId: parts[2],
        });
        return account.success && buildQualifiedConnectedAccountLocalSubjectId(account.data) === key ? [key] : null;
    } catch {
        return null;
    }
}

export function isConnectedAccountUsageReadsKey(key: string): boolean {
    return usageReadsKeys(key) !== null;
}

function readRecord(settingsLike: unknown): Readonly<Record<string, unknown>> {
    const record = settingsLike && typeof settingsLike === 'object' && !Array.isArray(settingsLike)
        ? (settingsLike as Record<string, unknown>)[CONNECTED_ACCOUNT_USAGE_READS_SETTING_KEY]
        : null;
    return record && typeof record === 'object' && !Array.isArray(record) ? record as Record<string, unknown> : {};
}

/**
 * An independently configured account requires its own opt-in. Other services use the per-service setting
 * (qualified key, then its released built-in alias), else, for a consent-declaring service, any
 * using Agent's earlier account-status value, else the default (on unless the service declares
 * consent). Pool membership is not part of the switch; the host adds it for consent services.
 */
export function resolveConnectedAccountUsageReadsEnabled(input: Readonly<{
    service: PluginContributionIdentityV1;
    accountId?: string;
    consentRequired: boolean;
    /** Backend targets of the Agents that use the service: their earlier per-Agent values still answer. */
    consentAgentTargets: readonly BackendTargetRefV2Input[];
    accountSettings: unknown;
}>): boolean {
    const record = readRecord(input.accountSettings);
    if (input.accountId !== undefined) {
        return record[buildQualifiedConnectedAccountLocalSubjectId({ service: input.service, accountId: input.accountId })] === true;
    }
    for (const key of serviceKeys(input.service)) {
        const value = record[key];
        if (typeof value === 'boolean') return value;
    }
    if (!input.consentRequired) return true;
    return input.consentAgentTargets.some((target) => readAccountSettingValueForBackendTarget(
        input.accountSettings, 'connectedAccountStatusEnabledByTargetKey', target) === true);
}

/** One admission rule for the usage switch and the retained pool-membership consent. */
export function isConnectedAccountUsageReadConsented(input: Readonly<{
    service: PluginContributionIdentityV1;
    accountScoped: boolean;
    accountId?: string;
    consentRequired: boolean;
    poolMember: boolean;
    consentAgentTargets: readonly BackendTargetRefV2Input[];
    accountSettings: unknown;
}>): boolean {
    if (input.accountScoped && input.accountId === undefined) return false;
    if (!input.accountScoped && input.consentRequired && input.poolMember) return true;
    return resolveConnectedAccountUsageReadsEnabled({
        ...input, accountId: input.accountScoped ? input.accountId : undefined,
    });
}

/** Writes a qualified service or account key. A service write drops its released alias. */
export function updateConnectedAccountUsageReads(input: Readonly<{
    valuesByServiceKey: Readonly<Record<string, boolean | undefined>>;
    serviceKey: string;
    value: boolean | null;
}>): Record<string, boolean> | null {
    const keys = usageReadsKeys(input.serviceKey);
    if (!keys) return null;
    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(input.valuesByServiceKey)) if (typeof value === 'boolean') next[key] = value;
    for (const key of keys) delete next[key];
    if (input.value !== null) next[input.serviceKey] = input.value;
    return next;
}
