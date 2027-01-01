import type { PluginAccountSettingsRecordAdapter } from './invocation/services/settings';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { ScopedSettingsService, SettingsService } from '@happier-dev/plugin-sdk/settings';
import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ResolvedSettingsContribution } from '@/plugins/projection/registry/types';
import type { ResolvedExecutablePluginRuntimeRegistry } from './resolveExecutablePluginRuntimeRegistry';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { AdmittedAgentAccountSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { readReleasedFlatPluginSettingValue } from '@happier-dev/protocol/account/settings/releasedFlatPluginSettings';
import { readPluginSettingsValuesWithDefaults } from './invocation/services/settings';

/** Read custody for an explicitly admitted Account; no host-global settings fallback. */
export type AgentPluginAccountSettingsSource = Readonly<{
    recordAdapter: PluginAccountSettingsRecordAdapter;
    readReleasedAccountSettings(): Readonly<Record<string, unknown>> | null;
}>;

/** Apply the retained result at the normal Account service read boundary. */
export function withAdmittedAgentAccountSettings(
    service: ScopedSettingsService,
    identity: PluginContributionIdentityV1,
    admission: AdmittedAgentAccountSettingsV1 | undefined,
): ScopedSettingsService {
    if (!admission || buildQualifiedPluginContributionKey(admission.agent) !== buildQualifiedPluginContributionKey(identity)) return service;
    return {
        ...service,
        async get<T extends JsonValue = JsonValue>(id: string, options?: { signal?: AbortSignal }): Promise<T | null> {
            options?.signal?.throwIfAborted();
            if (Object.hasOwn(admission.decisions, id)) return structuredClone(admission.decisions[id]!.value) as T | null;
            return await service.get<T>(id, options);
        },
        async snapshot(options) {
            const snapshot = await service.snapshot(options);
            const values = Object.fromEntries(Object.entries(admission.decisions).map(([id, entry]) => [id, structuredClone(entry.value)]));
            return { ...snapshot, values: { ...snapshot.values, ...values } };
        },
    };
}

/** The same read boundary for a whole Settings service: only its Account scope carries admitted choices. */
export function withAdmittedAgentSettings(
    settings: SettingsService,
    identity: PluginContributionIdentityV1,
    admission: AdmittedAgentAccountSettingsV1 | undefined,
): SettingsService {
    if (!admission) return settings;
    return { ...settings, forScope(scope) {
        const service = settings.forScope(scope);
        return scope.kind === 'account' ? withAdmittedAgentAccountSettings(service, identity, admission) : service;
    } };
}

/** Own Agent declarations and a custody-bound Settings service are the sole read authority. */
export async function resolveAgentPluginSettingsFromService(params: Readonly<{
    pluginId: string;
    localAgentId: string;
    declarations: readonly Pick<ResolvedSettingsContribution, 'pluginId' | 'definition'>[];
    resolveSettingsService(): Pick<SettingsService, 'forScope'> | null;
    includeDefaults?: boolean;
    withholdAccount?: boolean;
    requireReadableAccountRecord?: boolean;
    releasedAccountSettings?: NonNullable<Parameters<typeof readPluginSettingsValuesWithDefaults>[1]>['releasedAccountSettings'];
    signal?: AbortSignal;
}>): Promise<AgentCliSessionCommandPluginSettingsV1 | null> {
    params.signal?.throwIfAborted();
    // An Agent may consume only its own declarations. Account and daemon
    // remain distinct records; no key merge or precedence rule exists.
    const scopes = new Set<'account' | 'daemon'>();
    for (const entry of params.declarations) {
        if (entry.pluginId !== params.pluginId || entry.definition.target.kind !== 'agent') continue;
        const target = qualifyPluginContributionReferenceV1(entry.definition.target.agent, params.pluginId);
        const matches = buildQualifiedPluginContributionKey(target)
            === buildQualifiedPluginContributionKey({ pluginId: params.pluginId, localId: params.localAgentId });
        if (matches && !(params.withholdAccount && entry.definition.scope === 'account')) scopes.add(entry.definition.scope);
    }
    if (scopes.size === 0) return null;
    const service = params.resolveSettingsService();
    if (!service) return null;
    const snapshot: { -readonly [Scope in keyof AgentCliSessionCommandPluginSettingsV1]: AgentCliSessionCommandPluginSettingsV1[Scope] } = {};
    for (const scope of scopes) {
        try {
            const scoped = service.forScope({ kind: scope });
            snapshot[scope] = params.includeDefaults !== false
                ? await readPluginSettingsValuesWithDefaults(scoped, { signal: params.signal,
                    ...(scope === 'account' && params.releasedAccountSettings ? { releasedAccountSettings: params.releasedAccountSettings } : {}),
                })
                : (await scoped.snapshot({ signal: params.signal })).values;
        } catch (error) {
            const readRequired = params.includeDefaults === false || (scope === 'account' && params.requireReadableAccountRecord);
            if (readRequired && (!(error instanceof PluginError) || error.code !== 'plugin_settings_scope_unavailable')) throw error;
            // One unavailable scope cannot be substituted with or merged
            // into the other. The exact available record remains useful.
        }
        params.signal?.throwIfAborted();
    }
    return snapshot.account || snapshot.daemon ? Object.freeze(snapshot) : null;
}

/** Resolve the Agent's Account setting record under explicit or ambient custody. */
export async function resolveAgentAccountSettingsApplicationContext(params: Readonly<{
    registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'createPluginSettingsService'>;
    identity: Readonly<{ pluginId: string; localId: string }>;
    releasedAccountKeys?: readonly string[];
    includeDefaults?: boolean;
    requireReadableAccountRecord?: boolean;
    signal?: AbortSignal;
}> & (
    | Readonly<{ mode: 'ambient'; withholdAccount?: boolean; readReleasedAccountSettings?(): Readonly<Record<string, unknown>> | null }>
    | Readonly<{ mode?: 'requester'; source?: AgentPluginAccountSettingsSource; allowNativeAccountState: boolean }>
)): Promise<Readonly<{
    pluginSettings: AgentCliSessionCommandPluginSettingsV1 | null;
    releasedAccountValues?: Readonly<Record<string, unknown>>;
}> | undefined> {
    const source = params.mode === 'ambient' ? undefined : params.source;
    if (params.mode !== 'ambient' && !source) return params.allowNativeAccountState ? undefined : { pluginSettings: null };
    const { ACCOUNT_SETTING_ARTIFACTS } = await import('@happier-dev/protocol/account/settings/accountSettings');
    const withholdAccount = params.mode === 'ambient' && params.withholdAccount === true;
    const settings = withholdAccount ? null : params.mode === 'ambient'
        ? params.readReleasedAccountSettings
            ? params.readReleasedAccountSettings()
            : (await import('@/settings/accountSettings/activeAccountSettingsSnapshot')).getActiveAccountSettingsSnapshot()?.rawSettings ?? null
        : source?.readReleasedAccountSettings() ?? null;
    const releasedAccountSettings = { settings, hostDefaults: ACCOUNT_SETTING_ARTIFACTS.defaults };
    const pluginSettings = await resolveAgentPluginSettingsFromService({
        pluginId: params.identity.pluginId, localAgentId: params.identity.localId,
        declarations: params.registry.contributes.settings ?? [],
        includeDefaults: params.includeDefaults,
        withholdAccount,
        requireReadableAccountRecord: params.requireReadableAccountRecord,
        signal: params.signal,
        releasedAccountSettings,
        resolveSettingsService: () => ({ forScope: scope => {
            const service = params.registry.createPluginSettingsService?.({
                pluginId: params.identity.pluginId, scope, accountSettingsRecordAdapter: source?.recordAdapter,
                signal: params.signal,
            });
            if (!service) throw new PluginError({
                code: 'plugin_settings_scope_unavailable',
                message: 'Agent settings scope is unavailable',
                details: { scope: scope.kind },
            });
            return service;
        } }),
    });
    if (withholdAccount || pluginSettings?.account || !params.releasedAccountKeys?.length) return { pluginSettings };
    // A retained flat value is usable only from the same Account's released snapshot.
    const releasedAccountValues = Object.fromEntries(params.releasedAccountKeys.flatMap(localId => {
        const value = readReleasedFlatPluginSettingValue({ localId, ...releasedAccountSettings });
        return value === undefined ? [] : [[localId, value]];
    }));
    return { pluginSettings, releasedAccountValues };
}
