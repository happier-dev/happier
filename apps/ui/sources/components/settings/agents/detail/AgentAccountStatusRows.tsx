import * as React from 'react';
import type { BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { hasConnectedAccountUsageReadsSwitch, resolveConnectedAccountUsageReadsEnabled, usesQualifiedAccountUsageReads } from '@happier-dev/protocol/connect/connectedAccountUsageReads';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import {
    useProjectedConnectedServicesRegistry,
    useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useConnectedAccountStatusConsentConfirm } from '@/components/settings/connectedServices/consent/useConnectedAccountStatusConsentConfirm';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { Switch } from '@/components/ui/forms/Switch';
import {
    getQualifiedConnectedServiceRegistryEntry,
    getConnectedAccountAuthentication,
    readConnectedAccountStatusConsent,
    readConnectedServiceDeclaredCapabilities,
} from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { AGENT_SETTINGS } from '../agentsSettings';

type UsageReadsService = Readonly<{ service: PluginContributionIdentityV1; serviceKey: string; accountId?: string; consentRequired: boolean }>;

const NO_SERVICES: readonly UsageReadsService[] = Object.freeze([]);
const TEST_ID = 'settings.agents.detail.accountStatus';

/**
 * "Read account usage": one switch per service the Agent's purposes draw on whose quota/usage
 * Happier reads (or whose declaration needs consent). On by default without a dialog; a
 * consent-declaring service starts off and asks, in that service's words, before it turns on.
 */
export const AgentAccountStatusRows = React.memo(function AgentAccountStatusRows(props: Readonly<{
    /** The Agent's declared connected-account purposes; only their services are read. */
    declarations: readonly Readonly<{ service: PluginContributionIdentityV1 }>[];
    accountSettingsAvailable: boolean;
    /** Injected by `ItemGroup`. */
    showDivider?: boolean;
}> & (
    | Readonly<{ agentTargetKey: string; compatibilityTargetKeys: readonly string[]; accountView?: never }>
    | Readonly<{
        /** A Connected Account view supplies its Home and the exact Agents that use its service. */
        accountView: Readonly<{ serverId?: string; agentTargets: readonly BackendTargetRefV2Input[]; testID: string; accountId: string }>;
        agentTargetKey?: never;
        compatibilityTargetKeys?: never;
    }>
)) {
    const registry = useProjectedConnectedServicesRegistry();
    const viewAccountId = props.accountView?.accountId;
    const services = React.useMemo(() => {
        const byKey = new Map<string, UsageReadsService>();
        for (const { service } of props.declarations) {
            const accountStatusConsent = readConnectedAccountStatusConsent(service, registry);
            const capabilities = readConnectedServiceDeclaredCapabilities(service, registry);
            if (!hasConnectedAccountUsageReadsSwitch({ capabilities, accountStatusConsent })) continue;
            const accountScoped = usesQualifiedAccountUsageReads(service, accountStatusConsent,
                getConnectedAccountAuthentication(service, registry)?.modes);
            if (accountScoped && viewAccountId === undefined) continue;
            const accountId = accountScoped ? viewAccountId : undefined;
            const serviceKey = accountId === undefined
                ? buildQualifiedPluginContributionKey(service)
                : buildQualifiedConnectedAccountLocalSubjectId({ service, accountId });
            byKey.set(serviceKey, { service, serviceKey, accountId, consentRequired: accountStatusConsent !== null });
        }
        return byKey.size > 0 ? [...byKey.values()] : NO_SERVICES;
    }, [props.declarations, registry, viewAccountId]);
    const usageReads = useSetting('connectedServicesAccountUsageReadsByServiceIdV1');
    const agentStatus = useSetting('connectedAccountStatusEnabledByTargetKey');
    const localize = useProjectedPluginLocalizedTextResolver();
    const { setSetting, isCurrent } = useSettingActionFeedback({ serverId: props.accountView?.serverId });
    const confirmAccountStatusConsent = useConnectedAccountStatusConsentConfirm(registry);
    if (services.length === 0) return null;

    const setting = AGENT_SETTINGS.settings.accountStatus;
    const disabled = !props.accountSettingsAvailable || (props.accountView?.serverId !== undefined && !isCurrent(setting));
    const agentTargets = props.accountView
        ? props.accountView.agentTargets
        : [props.agentTargetKey, ...props.compatibilityTargetKeys] as BackendTargetRefV2Input[];
    const baseTestID = props.accountView?.testID ?? TEST_ID;
    const accountSettings = {
        connectedServicesAccountUsageReadsByServiceIdV1: usageReads,
        connectedAccountStatusEnabledByTargetKey: agentStatus,
    };
    return (
        <>
            {services.map((entry, index) => {
                const enabled = resolveConnectedAccountUsageReadsEnabled({
                    service: entry.service, accountId: entry.accountId, consentRequired: entry.consentRequired, consentAgentTargets: agentTargets, accountSettings,
                });
                const setEnabled = async (next: boolean) => {
                    if (disabled) return;
                    if (next && entry.consentRequired && !(await confirmAccountStatusConsent([entry.service]))) return;
                    await setSetting(setting, { serviceKey: entry.serviceKey, value: next });
                };
                const line = entry.consentRequired
                    ? t('settingsAgents.accountStatus.subtitle')
                    : t('settingsAgents.accountStatus.subtitleDefaultOn');
                const title = services.length > 1 ? getQualifiedConnectedServiceRegistryEntry(entry.service)?.projectedTitle : undefined;
                const testID = services.length > 1 ? `${baseTestID}.${entry.serviceKey}` : baseTestID;
                return (
                    <SettingRow
                        key={entry.serviceKey}
                        setting={setting}
                        testID={testID}
                        showDivider={index < services.length - 1 || props.showDivider}
                        subtitle={title ? `${localize(entry.service.pluginId, title)} · ${line}` : line}
                        subtitleLines={0}
                        rightElement={(
                            <Switch
                                testID={`${testID}.switch`}
                                value={enabled}
                                disabled={disabled}
                                accessibilityLabel={t('settingsAgents.accountStatus.title')}
                                onValueChange={setEnabled}
                            />
                        )}
                        rightElementOutsidePressable
                        showChevron={false}
                        disabled={disabled}
                        onPress={() => { void setEnabled(!enabled); }}
                    />
                );
            })}
        </>
    );
});
