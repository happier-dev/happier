import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { Icon } from '@/components/ui/icons/Icon';
import { resolveDeploymentCreationDefaultsV1 } from '@happier-dev/deployments';
import type { DeploymentCreationDefaultsV1 } from '@happier-dev/protocol/projects/deploymentCreationDefaultsV1';
import { useLocalSearchParams, useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { readProjectRouteStringParam } from '@/components/projects/detail/projectRouteState';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useAccountSettingsScope } from '@/sync/store/hooks';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useDeploymentAccountDefaults } from '@/components/projects/deployments/useDeploymentAccountDefaults';
import { renderDeploymentDefaultsEditorRows } from '@/components/projects/deployments/DeploymentExtraDefaultsRows';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import { presentSettingWriteFailure } from '@/components/settings/shell/writeFailure';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { showDeploymentAppSourcesSheet } from '@/components/projects/deployments/DeploymentAddReview';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { t } from '@/text';
import { DEPLOYMENTS_SETTINGS } from './deploymentsSettings';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { DeploySuggestionRunnerSetting } from './DeploySuggestionRunnerSetting';

export function DeploymentsSettingsView() {
    const params = useLocalSearchParams<{ serverId?: string | string[] }>();
    const activeScope = useAccountSettingsScope();
    const serverId = readProjectRouteStringParam(params.serverId) ?? activeScope?.serverId ?? null;
    const homeLabel = useHomeDisplayLabel(serverId ? getServerProfileById(serverId) : null);
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    return <DeploymentDefaultsEditor key={binding ? `${binding.scope.serverId}:${binding.scope.accountId}` : 'unbound'}
        binding={binding} resolution={resolution} serverId={serverId} homeLabel={homeLabel} />;
}

function DeploymentDefaultsEditor({ binding, resolution, serverId, homeLabel }: Readonly<{
    resolution: ReturnType<typeof useServerCredentialAccountScopeBinding>['resolution'];
    binding: ReturnType<typeof useServerCredentialAccountScopeBinding>['binding'];
    serverId: string | null;
    homeLabel: string;
}>) {
    const { theme } = useUnistyles();
    const defaults = useDeploymentAccountDefaults(binding ?? null);
    const execution = useMountedActionExecution(binding?.scope);
    const router = useRouter();
    const openAccountSettings = (href: Href) => openAccountSettingsRoute(serverId, () => router.push(href));
    const [draft, setDraft] = React.useState<DeploymentCreationDefaultsV1 | null>(null);
    const saving = React.useRef<{ preferences: DeploymentCreationDefaultsV1 } | null>(null);
    // An opened editor keeps the callback of an earlier render; it still edits what the page shows now.
    const shown = React.useRef(defaults.preferences);
    shown.current = defaults.preferences;
    const save = async (edit: React.SetStateAction<DeploymentCreationDefaultsV1>) => {
        const previous = saving.current?.preferences ?? shown.current;
        if (!previous) return;
        const preferences = typeof edit === 'function' ? edit(previous) : edit;
        if (retainIfEqual(previous, preferences) === previous) return;
        setDraft(preferences);
        if (saving.current) { saving.current.preferences = preferences; return; }
        const pending = { preferences };
        saving.current = pending;
        try {
            while (true) {
                const sent = pending.preferences;
                const result = await execution.execute('settings.set', { anchor: DEPLOYMENTS_SETTINGS.settings.creationDefaults.anchor, value: sent });
                if (!result.ok) { presentSettingWriteFailure(result); break; }
                defaults.accept(sent);
                shown.current = sent;
                if (!execution.isCurrent() || retainIfEqual(sent, pending.preferences) === sent) break;
            }
        } catch (error) { presentSettingWriteFailure(error); }
        finally { saving.current = null; setDraft(null); }
    };
    const preferences = draft ?? defaults.preferences;
    const resolved = binding && preferences ? resolveDeploymentCreationDefaultsV1({
        projectOwner: { kind: 'account', accountId: binding.scope.accountId },
        account: { accountId: binding.scope.accountId, defaults: preferences }, target: { kind: 'ownServer', machines: [] },
    }) : null;
    return <ItemList testID="settings-deployments" style={{ paddingTop: 0 }}>
        <SettingsPageHeader title={t('projects.deployments.title')} description={t('projects.deployments.defaultsEditor.accountDescription')}
            meta={serverId ? [{ key: 'home', text: homeLabel }] : []} />
        {execution.approval.approvalPending ? <ActionApprovalPendingNotice message={t('approvals.waitingForYou')}
            summary={execution.approval.approvalSummary} onOpenApproval={execution.approval.openApproval} /> : null}
        {resolved && preferences && serverId ? <SettingAnchor setting={DEPLOYMENTS_SETTINGS.settings.creationDefaults}>
            {renderDeploymentDefaultsEditorRows({ serverId, preferences, resolved,
                inheritLabel: t('projects.deployments.defaultsEditor.useBuiltin'),
                resetLabel: t('projects.deployments.defaultsEditor.resetBuiltin'), disabled: !execution.ready,
                onChange: next => { void save(next); } })}
        </SettingAnchor> : serverId && resolution.kind !== 'bound' && resolution.kind !== 'resolving'
            ? <UnboundSessionHomeScopeCard resolution={resolution} serverId={serverId} homeLabel={homeLabel}
                testIDPrefix="settings-deployments" />
            : <SurfaceStateCard kind={defaults.error ? 'error' : 'loading'} title={t('projects.deployments.creationDefaults')}
            {...(defaults.error ? { action: { label: t('common.retry'), onPress: defaults.retry } } : {})} />}
        {serverId && binding ? <SettingAnchor setting={DEPLOYMENTS_SETTINGS.settings.suggestionAgent}>
            <DeploySuggestionRunnerSetting serverId={serverId} execution={execution} testIDPrefix="settings.deployments.suggestionAgent" />
        </SettingAnchor> : null}
        {/* Where deployments' Account-wide pieces live (P60 §3.5): each row opens that thing's own page. */}
        <ItemGroup title={t('projects.deployments.defaultsEditor.linksTitle')}
            description={t('projects.deployments.defaultsEditor.linksDescription')}>
            <Item testID="deployment-defaults.connectedAccounts" title={t('projects.deployments.defaultsEditor.linkConnectedAccounts')}
                icon={<Icon name="plug" size={18} color={theme.colors.text.secondary} />}
                onPress={() => openAccountSettings(SETTINGS_ROUTES.connectedServices)} />
            <Item testID="deployment-defaults.savedSecrets" title={t('projects.deployments.defaultsEditor.linkSavedSecrets')}
                icon={<Icon name="key" size={18} color={theme.colors.text.secondary} />}
                onPress={() => openAccountSettings(SETTINGS_ROUTES.secrets)} />
            {binding ? <Item testID="deployment-defaults.catalogSources" title={t('projects.deployments.defaultsEditor.linkCatalogSources')}
                icon={<Icon name="package" size={18} color={theme.colors.text.secondary} />}
                onPress={() => showDeploymentAppSourcesSheet(null, binding)} /> : null}
            <Item testID="deployment-defaults.backupStorage" title={t('projects.deployments.defaultsEditor.linkBackupStorage')}
                icon={<Icon name="database" size={18} color={theme.colors.text.secondary} />}
                onPress={() => openAccountSettings(buildPluginsHomeRoute('app', { view: 'search', query: 'backup' }))} />
            <Item testID="deployment-defaults.notifications" title={t('projects.deployments.defaultsEditor.alertChannels')}
                icon={<Icon name="bell" size={18} color={theme.colors.text.secondary} />}
                onPress={() => openAccountSettings(SETTINGS_ROUTES.notifications)} />
        </ItemGroup>
    </ItemList>;
}
