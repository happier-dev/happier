import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { AgentUiSettingReferenceV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import type { PluginLocalizedStringV2 } from '@happier-dev/protocol/plugins/contributions/public-types';
import { buildPluginSettingsFieldQualifiedId } from '@happier-dev/protocol/plugins/contributions/ui';
import type { ReadAgentAccountSettingChoicesV1, resolveAdmittedAgentAccountSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';

import type { DaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import {
    resolvePluginProjectionEditableSettingsGroup,
    type PluginProjectionEditableSettingField,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

type AgentAccountLevelField = Parameters<typeof resolveAdmittedAgentAccountSettingsV1>[0]['fields'][number];

/** An in-process observation from the selected Agent's existing Account settings subscription. */
export type MountedAgentAccountSettingsSource = Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    agent: PluginContributionIdentityV1;
    fields: readonly AgentAccountLevelField[];
    readMember: ReadAgentAccountSettingChoicesV1;
}>;

export const readUnavailableAgentAccountMember: ReadAgentAccountSettingChoicesV1 = async () => ({
    failure: { ok: false, errorCode: 'target_unavailable', error: 'plugin_settings_persistence_unavailable', effectAttempted: false },
});

export type AgentScopedPluginSettingsDeclaration = Readonly<{
    pluginId: string;
    scope: Readonly<{ kind: 'account' | 'daemon' }>;
    fields: readonly PluginProjectionEditableSettingField[];
    sourceLifetimeIdentity: string;
    agent: PluginContributionIdentityV1;
    leveledFields: readonly AgentAccountLevelField[];
}>;

export type AgentScopedPluginSettingsDeclarations = Readonly<{
    account: AgentScopedPluginSettingsDeclaration | null;
    daemon: AgentScopedPluginSettingsDeclaration | null;
}>;

const EMPTY_DECLARATIONS: AgentScopedPluginSettingsDeclarations = Object.freeze({
    account: null,
    daemon: null,
});

export type AgentScopedPluginSettingPresentation = Readonly<{
    title: string;
    options: readonly Readonly<{
        value: unknown;
        title: string;
        description?: string;
    }>[];
}>;

/**
 * Reads one exact Agent-owned setting through the same qualified declaration
 * and localization owners used by the Agent Settings screen. This is a
 * read-only catalog projection: it neither reads nor writes the setting value.
 */
export function resolveAgentScopedPluginSettingPresentation(params: Readonly<{
    agentId: string | null | undefined;
    setting: AgentUiSettingReferenceV1;
    projectionInputs: DaemonMergedProjectionInputs | null | undefined;
    localize: (pluginId: string, value: PluginLocalizedStringV2) => string;
}>): AgentScopedPluginSettingPresentation | null {
    const declarations = resolveAgentScopedPluginSettingsDeclarations(params);
    const declaration = params.setting.scope === 'account'
        ? declarations.account
        : params.setting.scope === 'daemon'
            ? declarations.daemon
            : null;
    if (!declaration) return null;

    const group = params.projectionInputs?.pluginProjectionById[declaration.pluginId]
        ?.editableSettingsGroups.find((candidate) => (
            candidate.scope.kind === params.setting.scope
            && candidate.target.kind === 'agent'
            && candidate.fields.some((field) => field.key === params.setting.localId)
        ));
    if (!group) return null;
    const field = resolvePluginProjectionEditableSettingsGroup(group, params.localize)
        .fields.find((candidate) => candidate.key === params.setting.localId);
    const options = field?.presentation?.options;
    if (!field || !options) return null;
    return Object.freeze({
        title: field.title,
        options: Object.freeze(options.map((option) => Object.freeze({
            value: option.value,
            title: option.title,
            ...(option.description === undefined ? {} : { description: option.description }),
        }))),
    });
}

/** The projection sections `resolveAgentScopedPluginSettingsDeclarations` reads. */
export const AGENT_SCOPED_PLUGIN_SETTINGS_SECTIONS = ['agentsById', 'settingsById'] as const;

/** Select the exact Settings declarations owned by one qualified Agent entry. */
export function resolveAgentScopedPluginSettingsDeclarations(params: Readonly<{
    agentId: string | null | undefined;
    projectionInputs: DaemonMergedProjectionInputs | null | undefined;
    /** When supplied, select only these Account fields. */
    accountFieldIds?: readonly string[];
}>): AgentScopedPluginSettingsDeclarations {
    const runtimeAgentId = String(params.agentId ?? '').trim();
    const projectionInputs = params.projectionInputs;
    if (!runtimeAgentId || !projectionInputs) return EMPTY_DECLARATIONS;

    const projectedAgent = projectionInputs.pluginProjectionV2?.agentsById[runtimeAgentId];
    const identity = projectedAgent?.identity ?? parseQualifiedPluginContributionKey(runtimeAgentId);
    if (!identity) return EMPTY_DECLARATIONS;
    const entry = projectionInputs.pluginProjectionById?.[identity.pluginId];
    if (!entry) return EMPTY_DECLARATIONS;

    const agentKey = buildQualifiedPluginContributionKey(identity);
    const agentGroups = entry.editableSettingsGroups.filter((group) => (
        group.target.kind === 'agent' && buildQualifiedPluginContributionKey(group.target.agent) === agentKey
    ));
    const occurrenceId = entry.occurrenceId ?? 'unavailable';

    const buildDeclaration = (
        scope: 'account' | 'daemon',
    ): AgentScopedPluginSettingsDeclaration | null => {
        if (scope === 'daemon' && params.accountFieldIds !== undefined) return null;
        const fieldsByKey = new Map<string, PluginProjectionEditableSettingField>();
        const leveledFields: AgentAccountLevelField[] = [];
        for (const group of agentGroups) {
            if (group.scope.kind !== scope) continue;
            for (const field of group.fields) {
                if (field.secretCustody !== null || fieldsByKey.has(field.key)) continue;
                if (params.accountFieldIds && !params.accountFieldIds.includes(field.key)) continue;
                fieldsByKey.set(field.key, field);
                if (scope === 'account' && field.levels?.scope === 'agent') {
                    leveledFields.push({ id: field.key,
                        qualifiedId: buildPluginSettingsFieldQualifiedId({ pluginId: identity.pluginId, scope, contributionId: group.id, fieldId: field.key }),
                        descriptor: { levels: field.levels, schema: field.valueSchema, default: field.defaultValue },
                    });
                }
            }
        }
        const fields = [...fieldsByKey.values()];
        if (fields.length === 0) return null;
        return Object.freeze({
            pluginId: identity.pluginId,
            agent: identity,
            leveledFields: Object.freeze(leveledFields),
            scope: Object.freeze({ kind: scope }),
            fields: Object.freeze(fields),
            sourceLifetimeIdentity: `agent-settings:${identity.pluginId}/${identity.localId}:${scope}:${occurrenceId}`,
        });
    };

    return Object.freeze({
        account: buildDeclaration('account'),
        daemon: buildDeclaration('daemon'),
    });
}
