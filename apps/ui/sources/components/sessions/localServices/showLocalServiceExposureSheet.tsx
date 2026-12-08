import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { DaemonLocalServicePublicPreviewCreateRequestV1, LocalServicePublicExposureModeV1 } from '@happier-dev/protocol/local/services/public/v1';

import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import type { TranslationKey } from '@/text/i18n';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { t } from '@/text';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { LocalServiceTemporaryAddressOffer } from '@/sync/domains/local/services/publicPreview/store';
import {
    temporaryAddressAudienceLabel,
    temporaryAddressProviderLabel,
    temporaryAddressReach,
    temporaryAddressUnavailableSubtitle,
} from '@/sync/domains/local/services/publicPreview/presentation';

import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';

import { LocalServicePreviewAudienceEditor } from './LocalServicePreviewAudienceEditor';

export type LocalServiceExposureDecision = Readonly<Pick<DaemonLocalServicePublicPreviewCreateRequestV1,
    'mode' | 'ttlMs' | 'audience' | 'temporaryProvider'>>;

export type LocalServiceExposureModeChoice = Readonly<{
    mode: LocalServicePublicExposureModeV1;
    label: string;
}>;

export type LocalServiceExposureTtlChoice = Readonly<{
    ttlMs: number;
    label: string;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s4,
        paddingBottom: 14,
        gap: 18,
    },
    consequences: {
        gap: theme.space.s12,
    },
    consequence: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s10,
    },
    /**
     * A fixed leading slot so the three sentences share one text edge. The glyph is nudged down
     * a hair because a 16px icon centred on a 20px line box reads high against the first line.
     */
    consequenceIcon: {
        width: 20,
        alignItems: 'center',
        paddingTop: 1,
    },
    consequenceText: {
        flex: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 19,
        color: theme.colors.text.primary,
    },
    choice: {
        gap: theme.space.s6,
    },
    /** Sentence-case, above its control: no uppercase group labels (DESIGN "Configuration surfaces"). */
    choiceLabel: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.secondary,
    },
    /** One allowed lifetime is a fact, read on one line: label left, value right. */
    fixedChoice: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s12,
    },
    fixedChoiceLabel: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    fixedChoiceValue: {
        ...Typography.tabular(),
        fontSize: 13,
        color: theme.colors.text.secondary,
    },
}));

function Consequence(props: Readonly<{
    iconName: IconName;
    text: string;
    testID: string;
}>): React.ReactElement {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    return (
        <View style={styles.consequence} testID={props.testID}>
            <View style={styles.consequenceIcon}>
                <Icon name={props.iconName} size={16} color={theme.colors.text.secondary} />
            </View>
            <Text style={styles.consequenceText}>{props.text}</Text>
        </View>
    );
}

/**
 * Who can open the link, per link type — the one consequence that differs between them. The server
 * decides it (`public/runtime.ts`): a secret link opens for anyone holding it; a people share only
 * for a signed-in person in the audience chosen below.
 */
const REACH_BY_MODE: Readonly<Record<LocalServicePublicExposureModeV1, TranslationKey>> = {
    secret_link: 'localServices.publicPreview.consequenceReach',
    public: 'localServices.publicPreview.consequenceReach',
    people: 'localServices.publicPreview.consequenceReachPeople',
};

type ExposureSheetProps = CustomModalInjectedProps & Readonly<{
    modeChoices: readonly LocalServiceExposureModeChoice[];
    ttlChoices: readonly LocalServiceExposureTtlChoice[];
    temporaryOffers?: readonly LocalServiceTemporaryAddressOffer[];
    homeUnavailableSubtitle?: string | null;
    testIDPrefix: string;
    /** The Home whose people directory a people share picks from. */
    serverId?: string;
    onResolve: (decision: LocalServiceExposureDecision | null) => void;
}>;

/**
 * The consequence sheet for spending public-exposure trust (tunnels audit §9.1).
 *
 * It replaces THREE sequential dialogs — a two-string `Modal.confirm`, then a mode picker, then a
 * lifetime picker — with one moment. The three dialogs were not a smaller design: they asked the
 * user to commit before telling them the two facts that decide the answer (who can open the link;
 * the link expires on its own), and then made them answer two more questions afterwards, by which
 * point the decision was already made. Who can open it depends on the link type, so that sentence
 * follows the choice; a lifetime the server does not let them choose is still stated. `DESIGN.md` asks for privacy and cost consequences to be
 * explained *before* commitment and for choices to be described in terms of outcomes.
 *
 * Every control here is a primitive the corridor already owns: the card chrome is `@/modal`'s, the
 * two choices are the canonical `SegmentedTabBar` (which owns the sliding thumb, roving focus and
 * the tablist semantics), and the commit is `RoundButton`. This is not a second consent gate — it
 * IS the gate, and the daemon still rejects any create that does not carry the acknowledgement.
 */
/** The order link types read in, and the first is the default (lab K): the secret link leads whatever order the server lists. */
const LINK_TYPE_ORDER: readonly LocalServicePublicExposureModeV1[] = ['secret_link', 'people', 'public'];
type ExposureRouteChoice = 'home' | LocalServiceTemporaryAddressOffer['provider'];

const LocalServiceExposureSheet: React.FC<ExposureSheetProps> = (props) => {
    const styles = stylesheet;
    const { onResolve, onClose } = props;
    const modeChoices = React.useMemo(() => [...props.modeChoices]
        .sort((a, b) => LINK_TYPE_ORDER.indexOf(a.mode) - LINK_TYPE_ORDER.indexOf(b.mode)), [props.modeChoices]);
    const [mode, setMode] = React.useState<LocalServicePublicExposureModeV1>(
        () => modeChoices[0]?.mode ?? 'secret_link',
    );
    const [route, setRoute] = React.useState<ExposureRouteChoice | null>(() => modeChoices.length ? 'home' : null);
    const [ttlMs, setTtlMs] = React.useState<number>(() => props.ttlChoices[0]?.ttlMs ?? 0);
    const [audience, setAudience] = React.useState<NonNullable<LocalServiceExposureDecision['audience']>>([]);
    const scope = useActiveServerAccountScope(props.serverId);
    const homeRoute = route === 'home';
    const temporaryRoute = props.temporaryOffers?.find((offer) => offer.provider === route);
    const canCommit = homeRoute ? mode !== 'people' || audience.length > 0 : temporaryRoute?.availability === 'available';
    const reach = homeRoute ? t(REACH_BY_MODE[mode]) : temporaryRoute ? temporaryAddressReach(temporaryRoute) : null;
    const routeChoices = props.temporaryOffers?.length ? [{
        id: 'home',
        title: t('localServices.publicPreview.temporary.home'),
        subtitle: props.homeUnavailableSubtitle ?? undefined,
        disabled: modeChoices.length === 0,
    } satisfies SelectionTile<ExposureRouteChoice>, ...props.temporaryOffers.map((offer): SelectionTile<ExposureRouteChoice> => ({
        id: offer.provider,
        title: temporaryAddressProviderLabel(offer.provider),
        subtitle: offer.availability === 'available'
            ? temporaryAddressAudienceLabel(offer)
            : `${temporaryAddressAudienceLabel(offer)}\n${temporaryAddressUnavailableSubtitle(offer)}`,
        disabled: offer.availability === 'unavailable',
    }))] : null;

    const modeTabs = React.useMemo(
        () => modeChoices.map((choice) => ({ id: choice.mode, label: choice.label })),
        [modeChoices],
    );
    const ttlTabs = React.useMemo(
        () => props.ttlChoices.map((choice) => ({ id: String(choice.ttlMs), label: choice.label })),
        [props.ttlChoices],
    );

    const fixedTtlLabel = props.ttlChoices.length === 1 ? props.ttlChoices[0]?.label ?? null : null;

    const commit = React.useCallback(() => {
        if (!canCommit) return;
        if (temporaryRoute) {
            onResolve({ mode: 'public', ttlMs, temporaryProvider: temporaryRoute.provider });
        } else {
            onResolve(mode === 'people' ? { mode, ttlMs, audience } : { mode, ttlMs });
        }
        onClose();
    }, [audience, canCommit, mode, onClose, onResolve, temporaryRoute, ttlMs]);

    const cancel = React.useCallback(() => {
        onResolve(null);
        onClose();
    }, [onClose, onResolve]);

    const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: cancel, testID: `${props.testIDPrefix}-cancel` }}>
        <RoundButton testID={`${props.testIDPrefix}-commit`} title={t('localServices.publicPreview.confirmCta')}
            disabled={!canCommit} onPress={commit} />
    </ModalCardFooterActions>, [cancel, canCommit, commit, props.testIDPrefix]);
    useModalCardChrome(props.setChrome, {
        kind: 'card', title: t('localServices.publicPreview.confirmTitle'),
        phonePresentation: 'sheet', bodyScroll: 'auto', footer,
    });

    return (
        <View style={styles.body}>
            {routeChoices ? (
                <SelectionTiles
                    options={routeChoices}
                    value={route}
                    onChange={setRoute}
                    accessibilityLabel={t('localServices.publicPreview.temporary.chooseAddress')}
                    testIdPrefix={`${props.testIDPrefix}-route`}
                    density="compact"
                    maximumColumns={1}
                />
            ) : null}
            <View style={styles.consequences}>
                {reach ? <Consequence
                    iconName="globe"
                    text={reach}
                    testID={`${props.testIDPrefix}-consequence-reach`}
                /> : null}
                <Consequence
                    iconName="clock"
                    text={t('localServices.publicPreview.consequenceExpiry')}
                    testID={`${props.testIDPrefix}-consequence-expiry`}
                />
                <Consequence
                    iconName="shield-check"
                    text={t('localServices.publicPreview.consequenceRevoke')}
                    testID={`${props.testIDPrefix}-consequence-revoke`}
                />
            </View>

            {/* One allowed mode is not a decision: the bar appears only when the server offers a choice. */}
            {homeRoute && modeTabs.length > 1 ? (
                <View style={styles.choice}>
                    <Text style={styles.choiceLabel}>{t('localServices.publicPreview.linkTypeLabel')}</Text>
                    <SegmentedTabBar
                        role="radiogroup"
                        tabs={modeTabs}
                        activeTabId={mode}
                        onSelectTab={(next) => setMode(next as LocalServicePublicExposureModeV1)}
                        accessibilityLabel={t('localServices.publicPreview.linkTypeLabel')}
                        testIDPrefix={`${props.testIDPrefix}-mode`}
                        compact
                    />
                </View>
            ) : null}

            {homeRoute && mode === 'people' && scope ? (
                <LocalServicePreviewAudienceEditor scope={scope} draft={audience} onChange={(draft) => setAudience([...draft])}
                    testID={`${props.testIDPrefix}-audience`} />
            ) : null}

            {ttlTabs.length > 1 ? (
                <View style={styles.choice}>
                    <Text style={styles.choiceLabel}>{t('localServices.publicPreview.lifetimeLabel')}</Text>
                    <SegmentedTabBar
                        role="radiogroup"
                        tabs={ttlTabs}
                        activeTabId={String(ttlMs)}
                        onSelectTab={(next) => setTtlMs(Number.parseInt(next, 10))}
                        accessibilityLabel={t('localServices.publicPreview.lifetimeLabel')}
                        testIDPrefix={`${props.testIDPrefix}-ttl`}
                        compact
                    />
                </View>
            ) : fixedTtlLabel ? (
                // One allowed lifetime is not a decision, but it is still a consequence: the expiry
                // line above promises it, so it is read here as a fact rather than hidden (F-PLAN-26).
                <View style={styles.fixedChoice} testID={`${props.testIDPrefix}-ttl-fixed`}>
                    <Text style={styles.fixedChoiceLabel}>{t('localServices.publicPreview.lifetimeLabel')}</Text>
                    <Text style={styles.fixedChoiceValue}>{fixedTtlLabel}</Text>
                </View>
            ) : null}

            {props.setChrome ? null : footer}
        </View>
    );
};

/**
 * Present the sheet. Resolves to the user's decision, or `null` if they backed out through any
 * surface (cancel, backdrop, Escape) — backing out creates nothing.
 */
export async function showLocalServiceExposureSheet(params: Readonly<{
    serviceTitle: string;
    modeChoices: readonly LocalServiceExposureModeChoice[];
    ttlChoices: readonly LocalServiceExposureTtlChoice[];
    temporaryOffers?: readonly LocalServiceTemporaryAddressOffer[];
    homeUnavailableSubtitle?: string | null;
    testIDPrefix?: string;
    serverId?: string;
}>): Promise<LocalServiceExposureDecision | null> {
    const testIDPrefix = params.testIDPrefix ?? 'local-service-exposure-sheet';
    const deferred = createDeferredOnce<LocalServiceExposureDecision | null>();

    Modal.show({
        component: LocalServiceExposureSheet,
        props: {
            modeChoices: params.modeChoices,
            ttlChoices: params.ttlChoices,
            temporaryOffers: params.temporaryOffers,
            homeUnavailableSubtitle: params.homeUnavailableSubtitle,
            testIDPrefix,
            ...(params.serverId ? { serverId: params.serverId } : {}),
            onResolve: deferred.resolve,
        },
        onRequestClose: () => deferred.resolve(null),
        chrome: {
            kind: 'card',
            phonePresentation: 'sheet',
            title: t('localServices.publicPreview.confirmTitle'),
            subtitle: t('localServices.publicPreview.confirmMessage', { service: params.serviceTitle }),
            testID: `${testIDPrefix}-modal`,
            bodyScroll: 'auto',
            dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.85, size: 'md' },
        },
        closeOnBackdrop: true,
    });

    return await deferred.promise;
}
