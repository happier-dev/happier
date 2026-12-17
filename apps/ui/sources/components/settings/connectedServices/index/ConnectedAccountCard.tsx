import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Typography } from '@/constants/Typography';

import { ConnectedServiceMark, formatAgentNames } from '../ConnectedServiceMark';
import { presentConnectedAccountAccessMode } from '../model/presentConnectedAccountAccessMode';
import { resolveConnectedAccountAccessMode } from '../model/resolveConnectedAccountAccessMode';
import {
    ConnectedAccountIndexActions,
    ConnectedAccountSignInAction,
    ConnectedAccountSignInReason,
    ConnectedAccountIndexStatusLines,
    ConnectedAccountIndexUsageBlock,
    resolveConnectedAccountUsageRefresh,
    type ConnectedAccountIndexEntry,
    type ConnectedAccountIndexFacts,
} from './ConnectedAccountIndexRow';
import { useConnectedAccountIndexUsage } from './ConnectedServicesSummaryLine';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { Collection, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { CARD_GRID } from '@/components/ui/cardGrid/cardGridMetrics';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { ConnectedAccountIdentityText } from '../ConnectedAccountIdentityText';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';

/** One account on the shared Collection card, with what mounts its live facts once around the card. */
export type ConnectedAccountCardItem = ConnectedAccountIndexEntry & Readonly<{
    legacyServiceMarkId: string | null;
    /** The agents that use this account: their marks stand in the card's right slot. */
    agentIds: readonly string[];
    /** Every agent that uses this account by name: the card's accessible name says them all, its marks only four. */
    agentNames: readonly string[];
    /** Mounts the account's live facts (`renderAccount`), once per card; every slot below reads them. */
    renderFacts: (render: (facts: ConnectedAccountIndexFacts, now?: number) => React.ReactElement) => React.ReactNode;
}>;

type ConnectedAccountCardLiveFacts = Readonly<{ facts: ConnectedAccountIndexFacts; now: number }>;
const ConnectedAccountCardFactsContext = React.createContext<ConnectedAccountCardLiveFacts | null>(null);

const ConnectedAccountCardFacts = React.memo(function ConnectedAccountCardFacts(props: ConnectedAccountCardLiveFacts & Readonly<{ children: React.ReactNode }>) {
    const facts = useConnectedAccountIndexUsage(props.facts);
    const value = React.useMemo(() => ({ facts, now: props.now }), [facts, props.now]);
    return <ConnectedAccountCardFactsContext.Provider value={value}>{props.children}</ConnectedAccountCardFactsContext.Provider>;
});

/** The line under the account: its name and plan, or on a phone's card its kind (Subscription, API key) and its number. */
function ConnectedAccountCardDescription(props: Readonly<{ item: ConnectedAccountCardItem; compact: boolean }>) {
    const live = React.useContext(ConnectedAccountCardFactsContext);
    const planLabel = live?.facts.planLabel ?? null;
    let text: string | null;
    if (props.compact) {
        const accessMode = props.item.accessMode ?? resolveConnectedAccountAccessMode(null, live?.facts.subscription ?? null);
        const kind = accessMode ? presentConnectedAccountAccessMode(accessMode, planLabel) : planLabel;
        // A half-width title is cut before the number that tells two accounts of one service apart: it ends this line.
        const number = props.item.nameNumber ?? null;
        text = number === null ? kind
            : kind ? `${kind} · ${number}` : t('connectedServicesCollection.accountNumbered', { number });
    } else {
        text = [props.item.identityLabel, planLabel].filter(Boolean).join(' · ');
    }
    return text ? <ConnectedAccountIdentityText value={text} style={styles.description} numberOfLines={2} /> : null;
}

/**
 * The card's one band: how fresh the numbers are over its limits, or why it needs a new sign-in. It is passive (the
 * shared card's body takes no press on native): its Sign in stands in the right slot and its retry is the ↻.
 */
function ConnectedAccountCardBand(props: Readonly<{ item: ConnectedAccountCardItem }>) {
    const live = React.useContext(ConnectedAccountCardFactsContext);
    if (!live) return null;
    const { facts, now } = live;
    const { item } = props;
    return (
        <View style={styles.band}>
            <ConnectedAccountIndexStatusLines testID={item.testID} facts={facts} now={now} passive />
            {item.signedOut ? <ConnectedAccountSignInReason reason={item.signedOut.reason} />
                : facts.usage.kind === 'none' ? null
                : <ConnectedAccountIndexUsageBlock testID={item.testID} usage={facts.usage} size="card" passive />}
        </View>
    );
}

/** ★ (default for an agent) and ↻ (read the usage again), ending the card's facts line. */
function ConnectedAccountCardControls(props: Readonly<{ item: ConnectedAccountCardItem }>) {
    const live = React.useContext(ConnectedAccountCardFactsContext);
    const refresh = live ? resolveConnectedAccountUsageRefresh(live.facts, props.item.signedOut) : null;
    if (!props.item.star && !refresh) return null;
    return <ConnectedAccountIndexActions testID={props.item.testID} star={props.item.star} refresh={refresh} refreshing={live?.facts.refreshing ?? false} />;
}

/** DESIGN "one card": the facts line holds the kind and one or two facts; the rest move to the detail. */
const CONNECTED_ACCOUNT_CARD_POOLS_SHOWN = 2;

/** The controls' line is as tall as their icon buttons (`ConnectedAccountIndexActions`). */
const CONNECTED_ACCOUNT_CARD_CONTROLS_HEIGHT_PX = 28;

const readConnectedAccountCardKey = (item: ConnectedAccountCardItem) => item.testID;

/**
 * A section's accounts as the one Collection card (DESIGN.md → "Happier has one card", owner 12-15 D1): the
 * service's mark, the account, its name and plan; the marks of the agents that use it in the right slot (at
 * most four, then "+N"), or its Sign in when it needs one; its usage as the card's one band; the pools it is in
 * on the facts line, ★ and ↻ at its end. Resets live one press away, on the account. A phone's two-per-row card
 * (R7, lab phone-system `p4-creds`) keeps the mark, the account, its kind and its agents' marks.
 */
export const ConnectedAccountCards = React.memo(function ConnectedAccountCards(props: Readonly<{
    testID: string;
    /** The section's title: the grid's accessible name. */
    accessibilityLabel: string;
    items: readonly ConnectedAccountCardItem[];
    /** A phone's compact card: no band, no facts line. */
    compact: boolean;
    /** The section's accounts report usage or can need a sign-in: their cards keep the band. */
    band: boolean;
    now: number;
}>) {
    const { items, compact, band, now } = props;
    const onOpenChange = useEventCallback((key: string | null) => {
        items.find((item) => item.testID === key)?.onOpen();
    });
    const model = useHappierCollection<ConnectedAccountCardItem>({ items, keyOf: readConnectedAccountCardKey, openKey: null, onOpenChange });
    const anatomy = React.useMemo((): CollectionAnatomy<ConnectedAccountCardItem> => ({
        glyph: (item) => <ConnectedServiceMark service={item.service} legacyServiceId={item.legacyServiceMarkId} pluginId={item.pluginId} size="column" />,
        title: (item) => item.title,
        accessibilityLabel: (item) => item.agentNames.length > 0
            ? `${item.title}. ${t('connectedServicesSettings.usedBy', { names: formatAgentNames(item.agentNames) })}` : item.title,
        testID: (item) => item.testID,
        columnTitles: { title: props.accessibilityLabel },
        // The account's live facts, mounted once around its card: a decorator, it draws nothing itself.
        wrapItem: (item, content) => item.renderFacts((facts, factsNow) => (
            <ConnectedAccountCardFacts facts={facts} now={factsNow ?? now}>{content}</ConnectedAccountCardFacts>
        )),
        card: {
            description: (item) => <ConnectedAccountCardDescription item={item} compact={compact} />,
            headerRight: (item) => item.signedOut ? <ConnectedAccountSignInAction testID={item.testID} signedOut={item.signedOut}
                onOpen={item.onOpen} prominence={item.fixProminence} /> : null,
            marks: (item) => item.agentIds.map((agentId) => ({
                key: agentId,
                node: <AgentIcon agentId={agentId} size={14} testID={`${item.testID}:agent:${agentId}`} />,
            })),
            ...(compact ? {} : {
                // Two pools, then how many more: the facts line never cuts a name (DESIGN "one card"); all are on the account.
                facts: (item: ConnectedAccountCardItem) => item.roles.length > 0
                    ? <Text style={styles.facts} numberOfLines={1}>{[...item.roles.slice(0, CONNECTED_ACCOUNT_CARD_POOLS_SHOWN).map((role) => role.label),
                        ...(item.roles.length > CONNECTED_ACCOUNT_CARD_POOLS_SHOWN ? [`+${item.roles.length - CONNECTED_ACCOUNT_CARD_POOLS_SHOWN}`] : [])].join(' · ')}</Text>
                    : null,
                footer: {
                    render: (item: ConnectedAccountCardItem) => <ConnectedAccountCardControls item={item} />,
                    heightAtNormalText: CONNECTED_ACCOUNT_CARD_CONTROLS_HEIGHT_PX,
                },
                ...(band ? { body: { render: (item: ConnectedAccountCardItem) => <ConnectedAccountCardBand item={item} /> } } : {}),
            }),
        },
    }), [band, compact, now, props.accessibilityLabel]);
    // The grid draws its own gutter inside the section's content: pull it back out so the cards stand on the page's edge.
    return (
        <View style={styles.cards}>
            <CoreCollectionScope renderPageScroller={passThroughScroller}>
                {/* Every card stays mounted: each holds its account's live facts, which "Refresh all" reads again. A
                    windowed grid would leave the accounts below the fold with their old usage. */}
                <PluginUiScrollActivityProvider tracker={null}>
                    <Collection<ConnectedAccountCardItem>
                        testID={props.testID}
                        model={model}
                        anatomy={anatomy}
                        accessibilityLabel={props.accessibilityLabel}
                        presentation="grid"
                        detail="none"
                        scroll="page"
                        minListWidth={CARD_GRID.minColumnWidthPx}
                        minDetailWidth={0}
                        preferredListRatio={1}
                        {...(compact ? { minCardWidth: CARD_GRID.compactMinColumnWidthPx } : {})}
                    />
                </PluginUiScrollActivityProvider>
            </CoreCollectionScope>
        </View>
    );
});

const passThroughScroller = (children: React.ReactNode) => children;

/**
 * A phone's Needs-you account (R7, lab phone-system `p4-creds` `cr cwide`): one card across the row, the
 * service mark, the account with why it needs you beneath it, and its Sign in at the trailing edge.
 */
export const ConnectedAccountNeedsYouCardView = React.memo(function ConnectedAccountNeedsYouCardView(props: ConnectedAccountIndexEntry & Readonly<{
    signedOut: NonNullable<ConnectedAccountIndexEntry['signedOut']>;
    legacyServiceMarkId: string | null;
}>) {
    return (
        <WidgetFrame
            testID={props.testID}
            accessibilityLabel={props.title}
            onOpen={props.onOpen}
            frameStyle="card"
            placement="home"
            bodyHeight="content"
            rows={0}
            mark={<ConnectedServiceMark service={props.service} legacyServiceId={props.legacyServiceMarkId} pluginId={props.pluginId} size="column" />}
            // The account and why it needs you are one text column beside the mark (lab `cwide`), not a second row.
            title={<View style={styles.needsYouText}>
                <ConnectedAccountIdentityText value={props.title} style={styles.title} numberOfLines={2} />
                <Text style={[styles.subtitle, styles.attention]} numberOfLines={2}>{props.signedOut.reason}</Text>
            </View>}
            menu={<ConnectedAccountSignInAction testID={props.testID} signedOut={props.signedOut}
                onOpen={props.onOpen} prominence={props.fixProminence} />}
        />
    );
});

const styles = StyleSheet.create((theme) => ({
    title: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    subtitle: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    description: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    facts: {
        ...Typography.variant('meta'),
        flexShrink: 1,
        color: theme.colors.text.tertiary,
    },
    band: {
        gap: theme.space.s12,
    },
    cards: {
        marginHorizontal: -HAPPIER_PAGE_METRICS.sheetInsetPx,
    },
    needsYouText: {
        flexShrink: 1,
        minWidth: 0,
    },
    // "Needs you" words take the warning text role, as the sign-in line on the account's other surfaces.
    attention: {
        color: theme.colors.state.warning.textForeground,
    },
}));
