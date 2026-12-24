import * as React from 'react';
import { Pressable, View } from 'react-native';
import type { HappierPressableProps } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { readCollectionCardMarks } from '@happier-dev/plugin-ui/components';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { SetupBlockPaper } from '@/components/ui/setupBlocks/SetupBlockPaper';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { Modal } from '@/modal';
import type { PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { resolveProjectedLocalizedText } from '@/components/plugins/surfaces/resolvePluginDisplayString';

import { ConnectedServiceMark } from '../ConnectedServiceMark';
import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { startsConnectedAccountSignInOnHome } from '@/sync/domains/connectedServices/connectedAccountHomeOAuthClient';
import { getConnectedServiceSetupPresentation, readConnectedServiceDeclaredCapabilities } from '@/sync/domains/connectedServices/connectedServiceRegistry';

import type { ConnectedServiceSetupCatalogEntry } from './ConnectedServiceSetupPanel';

/** How a service signs in, in words: "Sign in with a browser or a code", "Paste a key". */
function describeSignInMethods(modes: readonly PluginConnectedAccountAuthenticationModeV2[]): string | null {
    if (modes.length === 0) return null;
    const kinds = new Set(modes.map((mode) => mode.kind));
    const browser = kinds.has('oauthAuthorizationCode');
    const code = kinds.has('oauthDeviceCode');
    const key = kinds.has('manual');
    if (browser && code) return t('connectedServicesSettings.catalogSignInBrowserOrCode');
    if (browser && key) return t('connectedServicesSettings.catalogSignInBrowserOrKey');
    if (browser) return t('connectedServicesSettings.catalogSignInBrowser');
    if (code) return t('connectedServicesSettings.catalogSignInCode');
    return t('connectedServicesSettings.catalogPasteKey');
}

/**
 * What a catalog entry offers on this Home: its declaration's words, else how it signs in. A method this Home can't
 * start is not named; a service left with none says so, as its sign-in does.
 */
export function describeConnectedServiceCatalogEntry(
    entry: ConnectedServiceSetupCatalogEntry,
    /** The Home's answered features, or null while it has not answered. */
    homeFeatures: FeaturesResponse | null,
    localizePluginText?: PluginLocalizedTextResolver,
): string | null {
    const modes = entry.entry?.authenticationModes ?? entry.entry?.projectedDescriptor?.authentication.modes ?? [];
    const capabilities = readConnectedServiceDeclaredCapabilities(entry.service, { entries: entry.entry ? [entry.entry] : [] });
    const startable = modes.filter((mode) => startsConnectedAccountSignInOnHome({
        service: entry.service, mode, capabilities, features: homeFeatures }));
    if (startable.length < modes.length) {
        return startable.length > 0 ? describeSignInMethods(startable)
            : t('connectedServicesSettings.setupHomeSignInUnavailable', { service: entry.entry?.shortName ?? entry.label });
    }
    const presentation = getConnectedServiceSetupPresentation(entry.service, entry.entry);
    return resolveProjectedLocalizedText(presentation?.catalogDescription,
        entry.service && localizePluginText
            ? (value) => localizePluginText(entry.service!.pluginId, value)
            : undefined) || describeSignInMethods(modes);
}

/**
 * One service in the catalog (lab `csvc` A1, P0, H2c), a choice on the action-tile paper (as "Add a
 * machine"'s ways to add one): its mark and how many accounts you have, its name, how it signs in, and
 * the marks of the agents that use it. Pressing it grows the block into the service's flow.
 */
export const ConnectedServiceCatalogBlock = React.memo(function ConnectedServiceCatalogBlock(props: Readonly<{
    entry: ConnectedServiceSetupCatalogEntry;
    layout: 'card' | 'row';
    /** "3 connected" (the page's catalog); Home's first accounts have none to count. */
    showCount: boolean;
    /** The Home's answered features (which sign-ins start here), or null while it has not answered. */
    homeFeatures: FeaturesResponse | null;
    localizePluginText?: PluginLocalizedTextResolver;
    onConnect: NonNullable<HappierPressableProps['onPress']>;
}>) {
    const { entry } = props;
    const card = props.layout === 'card';
    const signIn = describeConnectedServiceCatalogEntry(entry, props.homeFeatures, props.localizePluginText);
    const count = props.showCount && entry.connectedCount > 0
        ? t('connectedServicesSettings.setupConnectedCount', { count: entry.connectedCount })
        : null;
    // The shared card rule: at most four distinct marks, then "+N"; the accessible name still lists every agent.
    const agentMarks = readCollectionCardMarks(entry.usedByAgentIds.map((agentId) => ({ key: agentId })));
    const agents = agentMarks.shown.length > 0 ? (
        <View testID={`connected-service-setup:agents:${entry.serviceKey}`} style={styles.agents} accessibilityLabel={entry.usedBy.join(', ')}>
            {agentMarks.shown.map(({ key }) => (
                <AgentIcon key={key} agentId={key} size={14} testID={`connected-service-setup:agent:${key}`} />
            ))}
            {agentMarks.more > 0 ? <Text style={styles.count}>{`+${agentMarks.more}`}</Text> : null}
        </View>
    ) : null;
    const diagnostic = entry.statusLine ? <Text style={styles.body}>{entry.statusLine}</Text> : null;
    const supportDetails = entry.supportDetails ? (
        <RoundButton size="small" display="secondary" title={t('common.details')}
            onPress={(event) => { event?.stopPropagation?.(); void Modal.alert(t('common.details'), entry.supportDetails ?? ''); }} />
    ) : null;
    return (
        <Pressable
            testID={`connected-service-setup:tile:${entry.serviceKey}`}
            // The tile extends the pointer target; Connect owns keyboard and screen-reader activation.
            accessible={false}
            focusable={false}
            tabIndex={-1}
            onPress={entry.canAdd ? props.onConnect : undefined}
            style={styles.press}
        >
            {({ pressed, hovered }: Readonly<{ pressed: boolean; hovered?: boolean }>) => card ? (
                <SetupBlockPaper
                    testID={`connected-service-setup:block:${entry.serviceKey}`}
                    layout="card"
                    appearance="tile"
                    highlighted={entry.canAdd && (pressed || hovered === true)}
                >
                    <View style={styles.top}>
                        <ConnectedServiceMark legacyServiceId={entry.legacyServiceId} service={entry.service} size="card" />
                        {count ? <Text style={styles.count}>{count}</Text> : null}
                    </View>
                    <View>
                        <Text style={styles.title} numberOfLines={1}>{entry.label}</Text>
                        {signIn ? <Text style={styles.body}>{signIn}</Text> : null}
                        {diagnostic}
                    </View>
                    <View style={styles.foot}>
                        {agents}
                        {/* The tile's operations stay together at its trailing edge; when the marks leave them no room in
                            a narrow tile they move to their own line instead of running past the tile. */}
                        <View style={styles.footActions}>
                            {supportDetails}
                            <RoundButton testID={`connected-service-setup:connect:${entry.serviceKey}`}
                                size="small" display="secondary" title={t('connectedServicesSettings.connect')}
                                accessibilityLabel={t('connectedServicesSettings.setupServiceTitle', { service: entry.label })}
                                accessibilityHint={entry.usedBy.length > 0 ? entry.usedBy.join(', ') : undefined}
                                disabled={!entry.canAdd}
                                onPress={(event) => { event?.stopPropagation?.(); if (entry.canAdd) props.onConnect(event); }} />
                        </View>
                    </View>
                </SetupBlockPaper>
            ) : (
                <SetupBlockPaper
                    testID={`connected-service-setup:block:${entry.serviceKey}`}
                    layout="row"
                    appearance="tile"
                    highlighted={entry.canAdd && (pressed || hovered === true)}
                >
                    <View style={styles.rowIdentity}>
                        <ConnectedServiceMark legacyServiceId={entry.legacyServiceId} service={entry.service} size="card" />
                        {count ? <Text style={styles.count}>{count}</Text> : null}
                    </View>
                    <View style={styles.rowText}>
                        <Text style={styles.title} numberOfLines={1}>{entry.label}</Text>
                        {signIn ? <Text style={styles.body}>{signIn}</Text> : null}
                        {diagnostic}
                    </View>
                    <View style={styles.rowFoot}>
                    {agents}
                    {supportDetails}
                    <RoundButton testID={`connected-service-setup:connect:${entry.serviceKey}`}
                        size="small" display="secondary" title={t('connectedServicesSettings.connect')}
                        accessibilityLabel={t('connectedServicesSettings.setupServiceTitle', { service: entry.label })}
                        accessibilityHint={entry.usedBy.length > 0 ? entry.usedBy.join(', ') : undefined}
                        disabled={!entry.canAdd}
                        onPress={(event) => { event?.stopPropagation?.(); if (entry.canAdd) props.onConnect(event); }} />
                    </View>
                </SetupBlockPaper>
            )}
        </Pressable>
    );
});

const styles = StyleSheet.create((theme) => ({
    top: {
        height: 24,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    count: {
        ...Typography.variant('micro'),
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
    },
    rowText: {
        flex: 1,
        minWidth: 0,
    },
    rowIdentity: { alignItems: 'center', gap: theme.space.s4 },
    title: {
        ...Typography.default('semiBold'),
        ...happierPageTextMetrics('rowTitle'),
        color: theme.colors.text.primary,
    },
    body: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        marginTop: theme.space.s2,
        color: theme.colors.text.secondary,
    },
    // Fills the grid cell from the tile's own height: `flex: 1` (a zero native basis) collapsed every tile in the sheet.
    press: {
        flexGrow: 1,
    },
    foot: {
        marginTop: 'auto',
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s8,
    },
    footActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        marginLeft: 'auto',
    },
    agents: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    rowFoot: { alignItems: 'flex-end', gap: theme.space.s4 },
}));
