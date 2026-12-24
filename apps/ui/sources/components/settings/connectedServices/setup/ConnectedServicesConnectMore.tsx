import * as React from 'react';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { useHomeSetupDismissals } from '@/components/hub/layout/useHomeSetupDismissals';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SetupBlockGrid, type SetupBlockItem } from '@/components/ui/setupBlocks/SetupBlockGrid';
import { SetupBlockPaper } from '@/components/ui/setupBlocks/SetupBlockPaper';
import { SetupBlockTile } from '@/components/ui/setupBlocks/SetupBlockTile';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useConnectedAccountHomeFeatures } from '@/hooks/server/connectedServices/useConnectedAccountHomeFeatures';
import { useDeviceType } from '@/utils/platform/responsive';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { t } from '@/text';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getConnectedServiceSetupPresentation } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { presentConnectSheet } from './ConnectedServiceSetupModal';
import type { ConnectedAccountSetupFacts } from '../account/useConnectedAccountSetupCompletion';

import { homeConnectServiceStepId } from '../home/selectHomeConnectInvitations';
import { ConnectedServiceMark, formatAgentNames } from '../ConnectedServiceMark';
import type { ConnectedServicesIndexModel } from '../model/buildConnectedServicesIndexModel';
import { buildConnectedServiceSetupCatalog } from './buildConnectedServiceSetupCatalog';
import { ConnectedServiceCatalogBlock } from './ConnectedServiceCatalogBlock';
import {
    CONNECT_MORE_BROWSE_ID,
    selectConnectMoreOffer,
    signsInWithAnAccount,
} from './connectMoreBlocks';
import type { ConnectedServiceSetupPanelProps, ConnectedServiceSetupTarget } from './ConnectedServiceSetupPanel';

const CONNECTED_SERVICES_DOCS_URL = 'https://docs.happier.dev/accounts/connected-services';

export type ConnectedServicesConnectMoreProps = Readonly<{
    model: ConnectedServicesIndexModel;
    /** `section`: "Connect more" after the services. `firstRun` (P0): the promise, then the blocks. */
    layout: 'section' | 'firstRun';
    /** The rail's "+" (catalog), a service's "Add account" (its flow), a row's "Sign in again" (reconnect). */
    request: ConnectedServiceSetupTarget | null;
    onRequestHandled: () => void;
    /** The sheet has closed on a new or re-signed account: its row settles (A5). */
    onConnected: (account: QualifiedConnectedAccountRef, serviceKey: string, facts?: ConnectedAccountSetupFacts) => void;
    /** First run only: services are still arriving. */
    loading?: boolean;
    /** The machine a sign-in runs on, when the host already holds a selection (dev frames pass a fixture). */
    targetSelection?: ConnectedServiceSetupPanelProps['targetSelection'];
    testID?: string;
}>;

/**
 * Connect more (lab `csvc` A1–A4, P0): a row of set-up blocks for what the agents on your machines
 * accept, including services with connected accounts, and "More services" to browse everything. A block opens the
 * one Connect sheet (`presentConnectSheet`; coherence-map-r2-1203: one presentation everywhere, the tile only opens
 * it); when an account connects the sheet closes and its row settles (A5, `ConnectedAccountSettled`).
 * A `request` (the dev frames' "+", "Add account" and "Sign in again") opens the same sheet.
 * "Not now" is the Home set-up dismissal (`connect:<service>`), so the page and Home agree.
 */
export function ConnectedServicesConnectMore(props: ConnectedServicesConnectMoreProps) {
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const phone = useDeviceType() === 'phone';
    const scope = useActiveServerAccountScope();
    const { features: homeFeatures } = useConnectedAccountHomeFeatures(scope?.serverId, props.layout === 'firstRun');
    const { hidden, dismiss } = useHomeSetupDismissals();
    const catalog = React.useMemo(() => buildConnectedServiceSetupCatalog(props.model), [props.model]);
    const addable = catalog.filter((entry) => entry.canAdd);
    const tools = addable.filter((entry) => entry.section === 'tools');
    const { offered, browse: hasBrowse } = selectConnectMoreOffer({ layout: props.layout, catalog, hidden });

    const { onRequestHandled, onConnected, request } = props;

    const openSheet = React.useCallback((target: ConnectedServiceSetupTarget) => {
        const service = target.kind === 'catalog' ? undefined : parseQualifiedPluginContributionKey(target.serviceKey) ?? undefined;
        fireAndForget(presentConnectSheet({ scope, service, intent: 'add', ...(props.targetSelection ? { targetSelection: props.targetSelection } : {}), ...(target.kind === 'reconnect' && service
            ? { intent: 'reconnect', account: { service, accountId: target.accountId } } : {}) }).then(result => {
            if (result.kind !== 'dismissed') onConnected(result.account, buildQualifiedPluginContributionKey(result.account.service), result);
        }), { tag: 'ConnectedServicesConnectMore.connect' });
    }, [onConnected, props.targetSelection, scope]);

    React.useEffect(() => {
        if (!request) return;
        openSheet(request);
        onRequestHandled();
    }, [onRequestHandled, openSheet, request]);

    const items: SetupBlockItem[] = offered.map((entry) => ({
        id: entry.serviceKey,
        renderTile: () => {
            const start = () => openSheet({ kind: 'service', serviceKey: entry.serviceKey });
            if (props.layout === 'firstRun') {
                return <ConnectedServiceCatalogBlock entry={entry} homeFeatures={homeFeatures} localizePluginText={localizePluginText} layout={phone ? 'row' : 'card'} showCount={false} onConnect={start} />;
            }
            const agents = formatAgentNames(entry.usedBy);
            // A service you already use stays here for another account (owner #29): its count, and Add account.
            const connected = entry.connectedCount > 0;
            return (
                <SetupBlockTile
                    testID={`connected-services-connect-more:${entry.serviceKey}`}
                    layout={phone ? 'row' : 'wide'}
                    glyph={<ConnectedServiceMark legacyServiceId={entry.legacyServiceId} service={entry.service} size="inline" />}
                    title={entry.label}
                    subtitle={connected
                        ? [agents, t('connectedServicesSettings.setupConnectedCount', { count: entry.connectedCount })].filter(Boolean).join(' · ')
                        : signsInWithAnAccount(entry)
                            ? t('connectedServicesSetup.serviceSignInInstead', { agents })
                            : t('connectedServicesSetup.serviceCanUse', { agents })}
                    action={{
                        label: connected ? t('connectedServicesSettings.addAccount') : t('connectedServicesSettings.connect'),
                        testID: `connected-services-connect-more:${entry.serviceKey}.action`,
                        onPress: start,
                    }}
                    dismiss={{
                        label: t('connectedServicesSetup.notNow', { service: entry.label }),
                        tooltip: t('connectedServicesSetup.notNowTooltip'),
                        onPress: () => dismiss(homeConnectServiceStepId(entry.serviceKey)),
                    }}
                />
            );
        },
    }));
    if (hasBrowse) {
        const rest = addable.filter((entry) => !offered.includes(entry));
        const marked = (props.layout === 'firstRun' ? rest : tools.length > 0 ? tools : rest).slice(0, 3);
        const browse = () => openSheet({ kind: 'catalog' });
        items.push(props.layout === 'firstRun' ? {
            id: CONNECT_MORE_BROWSE_ID,
            span: 'row',
            renderTile: () => (
                <Pressable
                    testID="connected-services-connect-more:browse.action"
                    accessibilityRole="button"
                    onPress={browse}
                >
                    {({ pressed }) => (
                        <SetupBlockPaper testID="connected-services-connect-more:browse" layout="wide">
                            <Text style={styles.moreTitle}>{t('connectedServicesSetup.firstRunMore')}</Text>
                            <View style={styles.marks}>
                                {marked.map((entry) => (
                                    <ConnectedServiceMark key={entry.serviceKey} legacyServiceId={entry.legacyServiceId} service={entry.service} size="inline" />
                                ))}
                            </View>
                            <View style={styles.grow} />
                            <View style={pressed ? styles.pressed : null}>
                                <BrowseCaret />
                            </View>
                        </SetupBlockPaper>
                    )}
                </Pressable>
            ),
        } : {
            id: CONNECT_MORE_BROWSE_ID,
            renderTile: () => (
                <SetupBlockTile
                    testID="connected-services-connect-more:browse"
                    layout={phone ? 'row' : 'wide'}
                    glyph={(
                        <View style={styles.marks}>
                            {marked.map((entry) => (
                                <ConnectedServiceMark key={entry.serviceKey} legacyServiceId={entry.legacyServiceId} service={entry.service} size="inline" />
                            ))}
                        </View>
                    )}
                    title={t('connectedServicesSetup.moreServicesTitle')}
                    subtitle={tools.length > 0
                        ? t('connectedServicesSetup.moreServicesTools', { names: formatAgentNames(tools.slice(0, 3).map((entry) => entry.label)) })
                        : t('connectedServicesSetup.moreServicesAll')}
                    action={{
                        label: t('connectedServicesSetup.browse'),
                        testID: 'connected-services-connect-more:browse.action',
                        onPress: browse,
                    }}
                />
            ),
        });
    }

    const grid = items.length > 0 ? (
        <SetupBlockGrid
            testID={`${props.testID ?? 'connected-services-connect-more'}.grid`}
            // Beside the other sections, Connect more is one list of rows like theirs (lab crHome-a); only the
            // first run, which owns the page, lays its blocks out as cards.
            columns={phone || props.layout === 'section' ? 1 : 3}
            items={items}
        />
    ) : null;

    if (props.layout === 'firstRun') {
        return (
            <View testID={props.testID ?? 'connected-services-connect-more'} style={styles.firstRun}>
                <SurfaceStateCard
                    testID="connected-services-first-run"
                    kind="empty"
                    // The first run owns the page: its hero takes the page state's size (lab csvc P0), not a pane's.
                    size={phone ? 'phone' : 'page'}
                    icon={(
                        <View style={styles.firstRunMarks}>
                            {catalog.filter(entry => getConnectedServiceSetupPresentation(entry.service, entry.entry)?.firstRun === true).slice(0, 3).map((entry) => (
                                <ConnectedServiceMark key={entry.serviceKey} legacyServiceId={entry.legacyServiceId} service={entry.service} size="page" />
                            ))}
                        </View>
                    )}
                    title={t('connectedServicesSettings.firstRunTitle')}
                    reason={t('connectedServicesSettings.firstRunPromise')}
                    live={props.loading ? { text: t('connectedServicesSettings.loadingServices'), busy: true } : undefined}
                    note={t('connectedServicesSettings.firstRunMeanwhile')}
                    learnMore={{
                        label: t('surfaceState.howItWorks'),
                        onPress: () => void openExternalUrl(CONNECTED_SERVICES_DOCS_URL),
                    }}
                />
                {grid}
            </View>
        );
    }
    if (!grid) return null;
    return (
        <View testID={props.testID ?? 'connected-services-connect-more'}>
            <ItemGroup
                surface="none"
                title={t('connectedServicesSetup.connectMoreTitle')}
                description={offered.length > 0
                    ? t('connectedServicesSetup.connectMoreDescription')
                    : t('connectedServicesSetup.connectMoreNothingNew')}
            >
                {grid}
            </ItemGroup>
        </View>
    );
}

function BrowseCaret() {
    const { theme } = useUnistyles();
    return <Icon name="caret-down" size={14} color={theme.colors.text.tertiary} />;
}

const styles = StyleSheet.create((theme) => ({
    firstRun: {
        gap: 22,
    },
    firstRunMarks: {
        flexDirection: 'row',
        gap: theme.space.s10,
    },
    marks: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    grow: {
        flex: 1,
    },
    moreTitle: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    pressed: {
        opacity: 0.6,
    },
}));
