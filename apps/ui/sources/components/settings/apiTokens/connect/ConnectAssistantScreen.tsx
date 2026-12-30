import * as React from 'react';
import { Platform, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { resolveHomeSentenceLabel, useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { homeAdministrationReachPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CopyValueField } from '@/components/ui/copy/CopyValueField';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { usePageContentBackgroundColor } from '@/components/ui/lists/usePageContentBackgroundColor';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import { useHomeGovernanceViewerAccess } from '@/hooks/home/useHomeGovernanceSnapshot';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { homeMcpEndpointRead } from '@/sync/engine/home/governance/homeMcpEndpointRead';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useApiTokenOperations } from '../useApiTokenOperations';
import { useApiTokenSettingsControllerSelector } from '../useApiTokenSettingsControllerState';
import { API_TOKENS_COLLECTION_ROOT } from '../collection/apiTokensCollection';
import { useApiTokenSettingsScopeController } from '../collection/ApiTokenSettingsScope';
import { AssistantRecipeRow } from './AssistantRecipeRow';
import { ASSISTANT_RECIPES, isOutOfReachForHostedAssistants, resolveAssistantReach, type AssistantReach } from './assistantRecipes';

const selectHasTokens = (state: Readonly<{ tokens: readonly unknown[] }>) => state.tokens.length > 0;

/** The Home's label inside a sentence and at its start; both follow the Home's published name. */
type HomeLabels = Readonly<{ home: string; homeFirst: string }>;

function useHomeLabels(serverId: string | null): HomeLabels {
    const profile = React.useMemo(() => (serverId ? getServerProfileById(serverId) : null), [serverId]);
    const homeFirst = useHomeDisplayLabel(profile);
    const home = resolveHomeSentenceLabel(profile, serverId ?? '');
    return React.useMemo(() => ({ home, homeFirst }), [home, homeFirst]);
}

function problemCopy(failure: HomeActionFailure, labels: HomeLabels): Readonly<{ title: string; body: string }> {
    switch (failure.kind) {
        case 'unsupported':
            return { title: t('connectAssistant.problem.unsupportedTitle', labels), body: t('connectAssistant.problem.unsupportedBody') };
        case 'unreachable':
            return { title: t('connectAssistant.problem.unreachableTitle', labels), body: t('connectAssistant.problem.unreachableBody') };
        default:
            return { title: t('connectAssistant.problem.failedTitle', labels), body: t('connectAssistant.problem.failedBody') };
    }
}

function reachCopy(reach: Exclude<AssistantReach, 'public'>): Readonly<{ title: string; body: string }> {
    switch (reach) {
        case 'network':
            return { title: t('connectAssistant.reach.networkTitle'), body: t('connectAssistant.reach.networkBody') };
        case 'insecure':
            return { title: t('connectAssistant.reach.insecureTitle'), body: t('connectAssistant.reach.insecureBody') };
        case 'tailscale':
            return { title: t('connectAssistant.reach.tailscaleTitle'), body: t('connectAssistant.reach.tailscaleBody') };
    }
}

/**
 * Settings → API tokens → Connect an assistant: this Home's address, kept in view while the page scrolls, then how each
 * assistant uses it. It explains; a connection that exists is a token in the collection beside it.
 */
export const ConnectAssistantScreen = React.memo(function ConnectAssistantScreen() {
    const scope = useActiveServerAccountScope();
    const router = useRouter();
    const controller = useApiTokenSettingsScopeController();
    const hasTokens = useApiTokenSettingsControllerSelector(controller, selectHasTokens);
    const { create } = useApiTokenOperations(controller);
    const { snapshot, refresh } = useHomeAdministrationRead(homeMcpEndpointRead, scope);
    const viewer = useHomeGovernanceViewerAccess(scope);
    const labels = useHomeLabels(scope?.serverId ?? null);
    const address = snapshot?.data ?? null;
    const failure = address === null && !snapshot?.loading ? snapshot?.failure ?? null : null;
    const reach = address === null ? null : resolveAssistantReach(address);
    const outOfReach = reach !== null && isOutOfReachForHostedAssistants(reach);
    const pin = usePinnedBand();

    const go = React.useCallback((navigate: Parameters<typeof runGuardedNavigation>[0]) => {
        const result = runGuardedNavigation(navigate);
        if (result !== true) fireAndForget(result, { tag: 'ConnectAssistantScreen.navigate' });
    }, []);
    const managesHome = viewer?.access.capabilities.manageHomeSettings === true;
    const reachNotice = reach === null || reach === 'public' ? null : reachCopy(reach);

    return (
        <ItemList style={styles.list} onScroll={pin.onScroll} scrollEventThrottle={16}>
            <SettingsPageHeader description={t('connectAssistant.description', labels)} />

            {failure ? (
                <AttentionBanner
                    testID="connect-assistant.problem"
                    tone="danger"
                    title={problemCopy(failure, labels).title}
                    description={problemCopy(failure, labels).body}
                    action={{ label: t('common.retry'), testID: 'connect-assistant.retry', onPress: refresh }}
                />
            ) : (
                <PinnedBand pinned={pin.pinned} onLayout={pin.onLayout}>
                    <AddressField labels={labels} address={address} noticeFollows={reachNotice !== null} />
                </PinnedBand>
            )}

            {reachNotice ? (
                <AttentionBanner
                    testID={`connect-assistant.reach:${reach}`}
                    tone="warning"
                    title={reachNotice.title}
                    description={managesHome ? reachNotice.body : `${reachNotice.body} ${t('connectAssistant.reach.askAdministrator', labels)}`}
                    action={managesHome && scope ? {
                        label: t('connectAssistant.reach.open'),
                        testID: 'connect-assistant.open-reach',
                        onPress: () => router.push(homeAdministrationReachPath(scope.serverId)),
                    } : null}
                />
            ) : null}

            <ItemGroup accessibilityLabel={t('connectAssistant.title')}>
                {ASSISTANT_RECIPES.map((recipe) => (
                    <AssistantRecipeRow
                        key={recipe.id}
                        recipe={recipe}
                        scope={scope}
                        address={address}
                        outOfReach={recipe.hosted && outOfReach}
                        unavailable={failure !== null}
                        onCreateToken={create}
                    />
                ))}
            </ItemGroup>

            <ItemGroup surface="none" header="none">
                <View style={styles.footnote}>
                    <Text style={styles.footnoteText}>{t('connectAssistant.footnote')}</Text>
                    {hasTokens ? (
                        <TextLinkButton
                            testID="connect-assistant.manage"
                            presentation="inline"
                            label={t('connectAssistant.manage')}
                            onPress={() => go(() => router.dismissTo(API_TOKENS_COLLECTION_ROOT))}
                        />
                    ) : null}
                </View>
            </ItemGroup>
        </ItemList>
    );
});

const AddressField = React.memo(function AddressField(props: Readonly<{
    labels: HomeLabels;
    address: string | null;
    /** Who can't use the address is said right under it, in place of the hint to paste it anywhere. */
    noticeFollows: boolean;
}>) {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    return (
        <HappierField
            theme={fieldTheme}
            testID="connect-assistant.address"
            label={t('connectAssistant.address')}
            hint={props.address === null
                ? t('connectAssistant.addressReading', props.labels)
                : props.noticeFollows ? undefined : t('connectAssistant.addressHint', props.labels)}
        >
            <CopyValueField
                testID="connect-assistant.address.field"
                copyTestID="connect-assistant.address.copy"
                accessibilityLabel={t('connectAssistant.address')}
                value={props.address ?? ''}
                pending={props.address === null}
            />
        </HappierField>
    );
});

/** Whether the band has reached the page's top edge; it changes once per crossing, never per scroll event. */
function usePinnedBand() {
    const [pinned, setPinned] = React.useState(false);
    const restTopRef = React.useRef<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        // The band's resting place. Web reports layout at rest; a sticky shift never re-fires it.
        restTopRef.current = event.nativeEvent.layout.y;
    }, []);
    const onScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        const restTop = restTopRef.current;
        if (restTop !== null) setPinned(event.nativeEvent.contentOffset.y > restTop);
    }, []);
    return { pinned, onLayout, onScroll };
}

/** Web pins the address under the page's top edge; native scrolls it with the page, as the app's other sticky regions do. */
const STICKY: ViewStyle = Platform.OS === 'web' ? { position: 'sticky' as 'relative', top: 0, zIndex: 2 } : {};

function PinnedBand(props: Readonly<{ pinned: boolean; onLayout: (event: LayoutChangeEvent) => void; children: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const ground = usePageContentBackgroundColor(theme.colors.surface.base);
    const showsEdge = props.pinned && Platform.OS === 'web';
    return (
        <View
            testID="connect-assistant.pinned"
            onLayout={props.onLayout}
            style={[styles.band, STICKY, {
                backgroundColor: ground,
            }]}
        >
            <ItemGroup surface="none" header="none">
                <View style={[styles.bandContent, { borderBottomColor: showsEdge ? theme.colors.border.default : 'transparent' }]}>
                    {props.children}
                </View>
            </ItemGroup>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    list: {
        paddingTop: 0,
    },
    // At rest the band starts one section gap below the header, part of it its own padding, so pinned it keeps a margin.
    band: {
        marginTop: PAGE_LIST_METRICS.sectionGapPx - theme.space.s12,
        paddingTop: theme.space.s12,
        marginBottom: -theme.space.s12,
    },
    bandContent: {
        // The label and field stand on the page title's own text edge.
        paddingHorizontal: theme.space.s4,
        paddingBottom: theme.space.s12,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    footnote: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s4,
        paddingHorizontal: theme.space.s4,
    },
    footnoteText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
}));
