import type { AgentCore, AgentId, ConnectedServiceId } from '../types.js';
import { AGENTS_CORE } from '../manifest.js';

/**
 * A connected service whose quota/usage Happier reads itself (polling and probes), declared by the
 * agent that owns the reader in `connectedServices.accountUsageReads`.
 */
export type ConnectedServiceAccountUsageReadsDeclaration = Readonly<{
    serviceId: ConnectedServiceId;
    /** The "Read account usage" switch value when the person never set it. Off also makes pool membership a consent. */
    defaultEnabled: boolean;
    /** Turning the switch on (or creating a pool of the service) first asks in a confirm dialog. */
    confirmBeforeEnabling: boolean;
    consentNoticeKind?: 'native_cli_token';
    /** Provider page the confirm dialog links to, when the provider declares one. */
    learnMoreUrl: string | null;
}>;

/** The account settings that hold the switch: per service, plus the released per-agent values. */
export type ConnectedServiceAccountUsageReadSettings = Readonly<{
    byServiceId?: Readonly<Record<string, boolean>> | null;
    /** `connectedServicesAccountStatusByAgentIdV1`, written by 0.2.23 for the Google services. */
    legacyByAgentId?: Readonly<Record<string, boolean>> | null;
}>;

export type ConnectedServicePoolConsentPolicy = Readonly<{
    /** Provider-account features run only for accounts that are members of a pool of this service. */
    required: boolean;
    consentNoticeKind?: ConnectedServiceAccountUsageReadsDeclaration['consentNoticeKind'];
    /** Provider page the one-time pool notice links to, when the provider declares one. */
    learnMoreUrl: string | null;
}>;

const NOT_REQUIRED: ConnectedServicePoolConsentPolicy = Object.freeze({ required: false, learnMoreUrl: null });

function normalizeDeclaration(
    entry: NonNullable<NonNullable<AgentCore['connectedServices']>['accountUsageReads']>[number],
): ConnectedServiceAccountUsageReadsDeclaration {
    return {
        serviceId: entry.serviceId,
        defaultEnabled: entry.defaultEnabled,
        confirmBeforeEnabling: entry.confirmBeforeEnabling,
        learnMoreUrl: entry.learnMoreUrl ?? null,
        ...(entry.consentNoticeKind ? { consentNoticeKind: entry.consentNoticeKind } : {}),
    };
}

/** Agents whose manifest entry declares account-usage reads for the service (the legacy per-agent keys). */
function listDeclaringAgentIds(serviceId: ConnectedServiceId): AgentId[] {
    return (Object.keys(AGENTS_CORE) as AgentId[]).filter((agentId) =>
        (AGENTS_CORE[agentId] as AgentCore | undefined)?.connectedServices?.accountUsageReads
            ?.some((entry) => entry.serviceId === serviceId) === true);
}

/**
 * The single owner of the account-usage read rule. Every connected service whose quota or usage
 * Happier reads declares it once, with its default and whether turning it on asks first.
 */
export function resolveConnectedServiceAccountUsageReads(serviceId: ConnectedServiceId): ConnectedServiceAccountUsageReadsDeclaration | null {
    for (const agentCore of Object.values(AGENTS_CORE) as AgentCore[]) {
        const declared = agentCore.connectedServices?.accountUsageReads?.find((entry) => entry.serviceId === serviceId);
        if (declared) return normalizeDeclaration(declared);
    }
    return null;
}

/**
 * Services whose reads are off by default keep provider-account features (quota reads,
 * onboarding, verification lookups, automatic account switching) off until consent; creating a
 * pool is the consent that enables them for that pool's members.
 */
export function resolveConnectedServicePoolConsentPolicy(serviceId: ConnectedServiceId): ConnectedServicePoolConsentPolicy {
    const declared = resolveConnectedServiceAccountUsageReads(serviceId);
    if (!declared || declared.defaultEnabled) return NOT_REQUIRED;
    return {
        required: true,
        learnMoreUrl: declared.learnMoreUrl,
        ...(declared.consentNoticeKind ? { consentNoticeKind: declared.consentNoticeKind } : {}),
    };
}

/** The account-usage switches an agent's settings show: the services its manifest declares. */
export function resolveAgentAccountUsageReadServices(agentId: AgentId): ReadonlyArray<ConnectedServiceAccountUsageReadsDeclaration> {
    const agentCore: AgentCore | undefined = AGENTS_CORE[agentId];
    return (agentCore?.connectedServices?.accountUsageReads ?? []).map(normalizeDeclaration);
}

/**
 * The "Read account usage" switch value for a service: the per-service setting, else a released
 * per-agent value of an agent declaring the service, else the declared default. Services without
 * a declaration have no switch and are reported on.
 */
export function isConnectedServiceAccountUsageReadsEnabled(input: Readonly<{
    serviceId: ConnectedServiceId;
    settings?: ConnectedServiceAccountUsageReadSettings | null;
}>): boolean {
    const declared = resolveConnectedServiceAccountUsageReads(input.serviceId);
    if (!declared) return true;
    const explicit = input.settings?.byServiceId?.[input.serviceId];
    if (typeof explicit === 'boolean') return explicit;
    const legacy = input.settings?.legacyByAgentId ?? {};
    const legacyValues = listDeclaringAgentIds(input.serviceId)
        .map((agentId) => legacy[agentId])
        .filter((value): value is boolean => typeof value === 'boolean');
    if (legacyValues.length > 0) return legacyValues.includes(true);
    return declared.defaultEnabled;
}

/**
 * Whether Happier may read provider account status (usage, verification) for one account: the
 * service's switch is on, or, for a service whose reads are off by default, the account is a
 * member of one of its pools. For a default-on service, off stops reads for pool members too;
 * runtime evidence and classified failures still drive rotation.
 */
export function isConnectedServiceProviderAccountAccessAllowed(input: Readonly<{
    serviceId: ConnectedServiceId;
    poolMember: boolean;
    settings?: ConnectedServiceAccountUsageReadSettings | null;
}>): boolean {
    if (input.poolMember && resolveConnectedServicePoolConsentPolicy(input.serviceId).required) return true;
    return isConnectedServiceAccountUsageReadsEnabled({ serviceId: input.serviceId, settings: input.settings });
}
