import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from '@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { ConnectedServiceAuthGroupIdSchema, ConnectedServiceIdSchema, type ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import { ConnectedAccountServiceIdentityV1Schema, QualifiedConnectedAccountIdSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { PluginUiOpenConnectedAccountsRequestV1 } from '@happier-dev/protocol/plugins/ui';
import { buildConnectedAccountPurposeSetupRoute, type ConnectedAccountPurposeSetupRequest } from './connectedAccountPurposeSetup';

import {
    getConnectedServiceRegistryIdentityFallback,
    getGeneratedLegacyConnectedServiceRegistryFallback,
    type ConnectedServiceRegistryEntry,
} from './connectedServiceRegistry';

export const CONNECTED_ACCOUNTS_SETTINGS_ROUTE =
    '/(app)/settings/connected-services' as const;
export const CONNECTED_ACCOUNT_SETTINGS_ROUTE =
    '/(app)/settings/connected-services/account' as const;

export type ConnectedAccountSettingsRouteFocus =
    | Readonly<{ kind: 'account'; accountId: string }>
    | Readonly<{ kind: 'group'; groupId: string }>
    /** A pool being drafted: not a pool yet, so it has no id (`?newPool=1`). */
    | Readonly<{ kind: 'newPool' }>;

export type ConnectedAccountSettingsRouteResolution = Readonly<{
    service: PluginContributionIdentityV1;
    entry: ConnectedServiceRegistryEntry;
    legacyServiceId: ConnectedServiceId | null;
    focus: ConnectedAccountSettingsRouteFocus | null;
}>;

/** The same authentication intent is presented inline or in the collection's detail. */
export type ConnectedServiceSetupTarget =
    | Readonly<{ kind: 'catalog' }>
    | Readonly<{ kind: 'service'; serviceKey: string; resumeAttemptId?: string }>
    | Readonly<{ kind: 'reconnect'; serviceKey: string; accountId: string; repair?: 'configuration'; modeId?: string; resumeAttemptId?: string }>;

export function buildConnectedServiceSetupRoute(target: ConnectedServiceSetupTarget) {
    return { pathname: '/(app)/settings/connected-services/connect' as const, params: {
        ...(target.kind !== 'catalog' ? { service: target.serviceKey } : {}),
        ...(target.kind === 'reconnect' ? { accountId: target.accountId } : {}),
        ...(target.kind !== 'catalog' && target.resumeAttemptId ? { resumeAttemptId: target.resumeAttemptId } : {}),
    } };
}

function readSingleRouteParam(value: unknown): string | null {
    if (Array.isArray(value)) {
        return value.length === 1 ? readSingleRouteParam(value[0]) : null;
    }
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function findExactEntry(
    entries: readonly ConnectedServiceRegistryEntry[],
    service: PluginContributionIdentityV1,
): ConnectedServiceRegistryEntry | null {
    const qualifiedKey = buildQualifiedPluginContributionKey(service);
    return entries.find((entry) => {
        if (!entry.service) return false;
        const parsed = ConnectedAccountServiceIdentityV1Schema.safeParse(entry.service);
        return parsed.success
            && buildQualifiedPluginContributionKey(parsed.data) === qualifiedKey;
    }) ?? null;
}

function resolvePublishedServiceEntry(
    entries: readonly ConnectedServiceRegistryEntry[],
    service: PluginContributionIdentityV1,
    focus: ConnectedAccountSettingsRouteFocus | null,
    intent?: 'nativeSetup',
): ConnectedServiceRegistryEntry | null {
    const projectedEntry = findExactEntry(entries, service);
    if (projectedEntry) {
        return projectedEntry;
    }
    // A native setup describes this exact qualified identity on its selected
    // Machine. Passive UI renderer coverage is not admission for that read;
    // identity metadata does not admit native execution or supply its form.
    if (focus?.kind === 'account' || focus?.kind === 'group' || intent === 'nativeSetup' && focus === null) {
        return getConnectedServiceRegistryIdentityFallback(service);
    }
    return getGeneratedLegacyConnectedServiceRegistryFallback(service);
}

function resolveMatchingLegacyServiceId(
    entry: ConnectedServiceRegistryEntry,
    service: PluginContributionIdentityV1,
): ConnectedServiceId | null {
    const legacyServiceId = ConnectedServiceIdSchema.safeParse(entry.legacyServiceId);
    if (!legacyServiceId.success) return null;
    const expected =
        BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID[
            legacyServiceId.data
        ].service;
    return expected.pluginId === service.pluginId
        && expected.localId === service.localId
        ? legacyServiceId.data
        : null;
}

function resolveRouteFocus(params: Readonly<{
    accountId?: unknown;
    groupId?: unknown;
    newPool?: unknown;
}>): Readonly<{
    valid: boolean;
    focus: ConnectedAccountSettingsRouteFocus | null;
}> {
    const accountPresent = params.accountId !== undefined;
    const groupPresent = params.groupId !== undefined;
    const newPoolPresent = params.newPool !== undefined;
    if (Number(accountPresent) + Number(groupPresent) + Number(newPoolPresent) > 1) {
        return { valid: false, focus: null };
    }
    if (newPoolPresent) {
        return readSingleRouteParam(params.newPool) === '1'
            ? { valid: true, focus: { kind: 'newPool' } }
            : { valid: false, focus: null };
    }
    if (accountPresent) {
        const rawAccountId = readSingleRouteParam(params.accountId);
        const accountId = QualifiedConnectedAccountIdSchema.safeParse(rawAccountId);
        return accountId.success
            ? { valid: true, focus: { kind: 'account', accountId: accountId.data } }
            : { valid: false, focus: null };
    }
    if (groupPresent) {
        const rawGroupId = readSingleRouteParam(params.groupId);
        const groupId = ConnectedServiceAuthGroupIdSchema.safeParse(rawGroupId);
        return groupId.success
            ? { valid: true, focus: { kind: 'group', groupId: groupId.data } }
            : { valid: false, focus: null };
    }
    return { valid: true, focus: null };
}

/** Released ingress flag translated to the collection's setup request. */
const CONNECTED_ACCOUNT_ADD_PARAM = 'add';
const CONNECTED_ACCOUNT_CONFIGURE_PARAM = 'configure';

export function readConnectedAccountConfigureRequest(params: Readonly<Record<string, unknown>>): boolean {
    return readSingleRouteParam(params[CONNECTED_ACCOUNT_CONFIGURE_PARAM]) === '1';
}

/** Whether a service page was opened to add an account (`?add=1`). */
export function readConnectedAccountAddRequest(params: Readonly<Record<string, unknown>>): boolean {
    return readSingleRouteParam(params[CONNECTED_ACCOUNT_ADD_PARAM]) === '1';
}

/** Query flag of a new-pool draft focus (lab `csvc` rail Pools "+"). */
const CONNECTED_ACCOUNT_NEW_POOL_PARAM = 'newPool';

/**
 * Where "New pool" goes: the service's page focused on a draft pool (name + members), which becomes a
 * real pool only when it is created. The Connected services rail's Pools "+" and the pool list use it.
 */
export function buildNewConnectedAccountPoolRoute(service: PluginContributionIdentityV1) {
    return buildConnectedAccountSettingsRoute(service, { kind: 'newPool' });
}

/** Invalid navigation input has no route; valid host and plugin identities share this owner. */
export function buildConnectedAccountSettingsRoute(
    service: PluginContributionIdentityV1,
    focus: ConnectedAccountSettingsRouteFocus | null = null,
    options: Readonly<{ add?: boolean; configure?: boolean }> = {},
) {
    const parsed = ConnectedAccountServiceIdentityV1Schema.safeParse(service);
    if (!parsed.success) return null;
    if (focus === null) {
        if (options.add) return buildConnectedServiceSetupRoute({ kind: 'service', serviceKey: buildQualifiedPluginContributionKey(parsed.data) });
        return {
            pathname: CONNECTED_ACCOUNTS_SETTINGS_ROUTE,
            params: {},
        } as const;
    }
    const resolvedFocus = focus.kind === 'account' ? resolveRouteFocus({ accountId: focus.accountId })
        : focus.kind === 'group' ? resolveRouteFocus({ groupId: focus.groupId })
            : focus.kind === 'newPool' ? resolveRouteFocus({ newPool: '1' }) : null;
    if (!resolvedFocus?.valid || !resolvedFocus.focus) return null;
    const parsedFocus = resolvedFocus.focus;
    return {
        pathname: CONNECTED_ACCOUNT_SETTINGS_ROUTE,
        params: {
            pluginId: parsed.data.pluginId,
            localId: parsed.data.localId,
            ...(parsedFocus.kind === 'account'
                ? { accountId: parsedFocus.accountId, ...(options.configure ? { [CONNECTED_ACCOUNT_CONFIGURE_PARAM]: '1' } : {}) }
                : {}),
            ...(parsedFocus.kind === 'group'
                ? { groupId: parsedFocus.groupId }
                : {}),
            ...(parsedFocus.kind === 'newPool'
                ? { [CONNECTED_ACCOUNT_NEW_POOL_PARAM]: '1' }
                : {}),
        },
    } as const;
}

/**
 * Canonical semantic Host API request -> app route mapping.
 *
 * Plugin code can name only a service/account identity. This owner is the sole
 * place that knows which internal Happier route renders Connected Accounts.
 */
export function buildConnectedAccountsSettingsRoute(
    request: PluginUiOpenConnectedAccountsRequestV1,
    context?: Omit<ConnectedAccountPurposeSetupRequest, 'purpose'>,
) {
    if ('purpose' in request && request.purpose) {
        if (!context) throw new Error('connected_account_purpose_unavailable');
        return buildConnectedAccountPurposeSetupRoute({ ...context, purpose: request.purpose });
    }
    return !('service' in request)
        ? CONNECTED_ACCOUNTS_SETTINGS_ROUTE
        : buildConnectedAccountSettingsRoute(
            request.service,
            request.accountId === undefined
                ? null
                : { kind: 'account', accountId: request.accountId },
        );
}

export function resolveQualifiedConnectedAccountSettingsRoute(
    params: Readonly<{
        pluginId?: unknown;
        localId?: unknown;
        serviceId?: unknown;
        accountId?: unknown;
        profileId?: unknown;
        groupId?: unknown;
        newPool?: unknown;
        serverId?: unknown;
        machineId?: unknown;
    }>,
    entries: readonly ConnectedServiceRegistryEntry[],
    intent?: 'nativeSetup',
): ConnectedAccountSettingsRouteResolution | null {
    const pluginId = readSingleRouteParam(params.pluginId);
    const localId = readSingleRouteParam(params.localId);
    const focus = resolveRouteFocus({
        accountId: params.accountId,
        groupId: params.groupId,
        newPool: params.newPool,
    });
    if (
        pluginId === null
        || localId === null
        || params.serviceId !== undefined
        || params.profileId !== undefined
        || !focus.valid
        || params.serverId !== undefined
        || params.machineId !== undefined
    ) {
        return null;
    }
    const parsed = ConnectedAccountServiceIdentityV1Schema.safeParse({
        pluginId,
        localId,
    });
    if (!parsed.success) return null;
    const entry = resolvePublishedServiceEntry(entries, parsed.data, focus.focus, intent);
    if (!entry) return null;
    return {
        service: parsed.data,
        entry,
        legacyServiceId: resolveMatchingLegacyServiceId(entry, parsed.data),
        focus: focus.focus,
    };
}

/**
 * Reads the canonical qualified route, with one compatibility ingress for old
 * built-in `/connected-services/[serviceId]` links. The legacy scalar is
 * translated to the daemon-projected qualified owner before any account
 * operation; it never becomes authority for an external service.
 */
export function resolveConnectedAccountSettingsRoute(
    params: Readonly<{
        pluginId?: unknown;
        localId?: unknown;
        serviceId?: unknown;
        accountId?: unknown;
        profileId?: unknown;
        groupId?: unknown;
        newPool?: unknown;
        serverId?: unknown;
        machineId?: unknown;
    }>,
    entries: readonly ConnectedServiceRegistryEntry[],
): ConnectedAccountSettingsRouteResolution | null {
    const rawLegacyServiceId = readSingleRouteParam(params.serviceId);

    if (params.pluginId !== undefined || params.localId !== undefined) {
        return resolveQualifiedConnectedAccountSettingsRoute(params, entries);
    }

    // Canonical current shape first: a qualified Connected Account service key
    // delegates to the exact qualified owner. `profileId` is the legacy-ingress
    // spelling of the qualified `accountId` focus, so recovery callers keep one
    // contract across both service-key shapes; mixing the two focus spellings
    // still fails closed.
    const qualifiedService = rawLegacyServiceId === null
        ? null
        : parseQualifiedPluginContributionKey(rawLegacyServiceId);
    if (qualifiedService) {
        if (params.accountId !== undefined && params.profileId !== undefined) return null;
        return resolveQualifiedConnectedAccountSettingsRoute({
            pluginId: qualifiedService.pluginId,
            localId: qualifiedService.localId,
            accountId: params.accountId ?? params.profileId,
            groupId: params.groupId,
            newPool: params.newPool,
            serverId: params.serverId,
            machineId: params.machineId,
        }, entries);
    }

    const legacyServiceId = ConnectedServiceIdSchema.safeParse(rawLegacyServiceId);
    const focus = resolveRouteFocus({
        accountId: params.profileId,
        groupId: params.groupId,
    });
    if (
        !legacyServiceId.success
        || params.accountId !== undefined
        || params.serverId !== undefined
        || params.machineId !== undefined
        || !focus.valid
    ) return null;
    const compatibility =
        BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID[
            legacyServiceId.data
        ];
    const service = ConnectedAccountServiceIdentityV1Schema.safeParse(
        compatibility.service,
    );
    if (!service.success) return null;
    const entry = resolvePublishedServiceEntry(entries, service.data, focus.focus);
    if (
        !entry
        || entry.legacyServiceId !== legacyServiceId.data
    ) {
        return null;
    }
    return {
        service: service.data,
        entry,
        legacyServiceId: legacyServiceId.data,
        focus: focus.focus,
    };
}
