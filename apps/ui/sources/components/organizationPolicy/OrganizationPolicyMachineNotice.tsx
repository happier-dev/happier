import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { OrganizationPolicyMachineSummaryV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { t, type TranslationKey } from '@/text';

import { OrganizationPolicyManagedLine } from './OrganizationPolicyFieldNotice';

const MACHINE_POLICY_LOCK_LABEL_KEYS = {
    accountService: 'organizationPolicy.accountService',
    home: 'common.home',
    personalHome: 'organizationPolicy.personalHome',
    sessionDefaults: 'teams.settings.sessionDefaultsSection',
} as const satisfies Record<Extract<OrganizationPolicyMachineSummaryV1, { status: 'managed' }>['lockedFields'][number], TranslationKey>;

/**
 * A selected Machine's own published policy. The desktop startup policy is independent.
 * `section` (Machine Details) states every fact, including unknown and unmanaged. `composer` (above the New Session
 * composer) is the quiet one-line band and speaks only when an organization manages the Machine or its policy needs
 * attention: an unmanaged Machine is the healthy case and adds nothing on the way to a Session.
 */
export function OrganizationPolicyMachineNotice(props: Readonly<{
    summary?: OrganizationPolicyMachineSummaryV1;
    lastReported?: boolean;
    placement?: 'section' | 'composer';
}>) {
    const { summary } = props;
    if (props.placement === 'composer') {
        return summary?.status === 'managed' || summary?.status === 'invalid'
            ? <OrganizationPolicyComposerBand summary={summary} /> : null;
    }
    const lastReported = summary && props.lastReported ? t('organizationPolicy.machineLastReported') : undefined;
    const title = t('organizationPolicy.machineTitle');
    // Every state is a section of the page, on its own sheet like the managed one, never a loose row between sections.
    if (!summary) {
        return <ItemGroup><Item testID="machine-organization-policy-unknown" title={title}
            subtitle={t('organizationPolicy.machineUnknown')} mode="info" showChevron={false} /></ItemGroup>;
    }
    if (summary.status === 'invalid' || summary.status === 'unmanaged') {
        return <ItemGroup><Item testID={`machine-organization-policy-${summary.status}`}
            title={summary.status === 'invalid' ? t('organizationPolicy.invalidTitle') : title}
            subtitle={summary.status === 'invalid' ? t('organizationPolicy.machineInvalid') : t('organizationPolicy.machineUnmanaged')}
            subtitleLines={0} detail={lastReported} mode="info" showChevron={false} /></ItemGroup>;
    }

    const { organization, supportUrl, lockedFields, limits } = summary;
    const ceiling = limits?.permissionCeiling;
    const allowedAgents = limits?.allowedAgents;
    return <ItemGroup title={title} description={lastReported}
        testID={lastReported ? 'machine-organization-policy-last-reported' : undefined}>
        <Item testID="machine-organization-policy-managed"
            title={<OrganizationPolicyManagedLine display={{ organization, hasSupport: Boolean(supportUrl) }} supportUrl={supportUrl} />}
            mode="info" showChevron={false} />
        {lockedFields.length > 0 ? <Item title={t('organizationPolicy.machineLockedFields')}
            subtitle={lockedFields.map(field => t(MACHINE_POLICY_LOCK_LABEL_KEYS[field])).join(', ')}
            subtitleLines={0} mode="info" showChevron={false} /> : null}
        {ceiling ? <Item title={t('organizationPolicy.machinePermissionCeiling')} detail={getPermissionModeLabel(ceiling)}
            subtitle={t('organizationPolicy.machinePermissionCeilingDescription')} subtitleLines={0}
            mode="info" showChevron={false} /> : null}
        {allowedAgents ? <Item title={t('organizationPolicy.machineAllowedAgents')}
            subtitle={allowedAgents.length === 0 ? t('organizationPolicy.machineNoAgents')
                : allowedAgents.map(agentId => resolveAgentCatalogTitle(agentId)).join(', ')}
            subtitleLines={0} mode="info" showChevron={false} /> : null}
    </ItemGroup>;
}

function OrganizationPolicyComposerBand(props: Readonly<{
    summary: Extract<OrganizationPolicyMachineSummaryV1, { status: 'managed' | 'invalid' }>;
}>) {
    const { theme } = useUnistyles();
    const { summary } = props;
    return (
        <ComposerAuxiliaryFrame>
            <View testID={`machine-organization-policy-composer-${summary.status}`} style={styles.band}>
                <Icon name={summary.status === 'managed' ? 'lock' : 'warning-circle'} size={14}
                    color={summary.status === 'managed' ? theme.colors.text.secondary : theme.colors.state.warning.foreground} />
                <View style={styles.bandText}>
                    {summary.status === 'managed'
                        ? <OrganizationPolicyManagedLine display={{ organization: summary.organization, hasSupport: Boolean(summary.supportUrl) }}
                            supportUrl={summary.supportUrl} />
                        : <Text variant="meta" style={styles.bandInvalid}>{t('organizationPolicy.invalidTitle')}</Text>}
                </View>
            </View>
        </ComposerAuxiliaryFrame>
    );
}

const styles = StyleSheet.create((theme) => ({
    // One quiet line on the composer's own edge: the glyph sits in the composer's content column, no fill or border.
    band: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s4,
    },
    bandText: {
        flex: 1,
        minWidth: 0,
    },
    bandInvalid: {
        color: theme.colors.text.secondary,
    },
}));
