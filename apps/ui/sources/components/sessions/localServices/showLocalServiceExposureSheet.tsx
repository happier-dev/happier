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

/**
 * How the Home reaches the people a share is for: its own public address, or (with none) a quick
 * tunnel the Home opens for that one share. Either way the share keeps its audience and sign-in.
 */
export type LocalServiceExposureHomeRoute = 'publicAddress' | 'quickTunnel';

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
    reach: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s10,
    },
    /** The glyph is nudged down a hair: centred on a 20px line box it reads high against the first line. */
    reachIcon: {
        width: 20,
        alignItems: 'center',
        paddingTop: 1,
    },
    reachText: {
        flex: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 19,
        color: theme.colors.text.primary,
    },
    choice: {
        gap: theme.space.s6,
    },
    reachUnderChoice: {
        paddingTop: theme.space.s4,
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

/**
 * Who can open the link, the first question of the sheet (lab tunnels `SHARE`): the Home's own link types,
 * plus the audiences only a temporary address reaches.
 */
type ExposureAudienceChoice = LocalServicePublicExposureModeV1 | 'tailnet';

type ExposureRouteChoice = 'home' | LocalServiceTemporaryAddressOffer['provider'];

function offerReaches(offer: LocalServiceTemporaryAddressOffer, who: ExposureAudienceChoice): boolean {
    return offer.audience === 'tailnet' ? who === 'tailnet' : who === 'secret_link' || who === 'public';
}

/** The order link types read in, and the first is the default (lab K): the secret link leads whatever order the server lists. */
const LINK_TYPE_ORDER: readonly LocalServicePublicExposureModeV1[] = ['secret_link', 'people', 'public'];

type ExposureSheetProps = CustomModalInjectedProps & Readonly<{
    serviceTitle: string;
    modeChoices: readonly LocalServiceExposureModeChoice[];
    ttlChoices: readonly LocalServiceExposureTtlChoice[];
    temporaryOffers?: readonly LocalServiceTemporaryAddressOffer[];
    homeUnavailableSubtitle?: string | null;
    homeRoute?: LocalServiceExposureHomeRoute;
    testIDPrefix: string;
    /** The Home whose people directory a people share picks from. */
    serverId?: string;
    onResolve: (decision: LocalServiceExposureDecision | null) => void;
}>;

/**
 * The sheet for sharing one running service (tunnels audit §9.1, lab tunnels `SHARE`).
 *
 * It asks who can open the link first, then how it reaches them, then how long it lasts: the two
 * facts that decide the answer are read before the primary, and only the ways that reach the chosen
 * people are offered. It opens on an audience and a way that work, so the primary is never a dead end.
 *
 * Every control is a primitive the corridor already owns. This is not a second consent gate: it IS
 * the gate, and the daemon still rejects any create that does not carry the acknowledgement.
 */
const LocalServiceExposureSheet: React.FC<ExposureSheetProps> = (props) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { onResolve, onClose, modeChoices, temporaryOffers } = props;
    const whoTabs = React.useMemo(() => {
        const tabs: { id: ExposureAudienceChoice; label: string }[] = [...modeChoices]
            .sort((a, b) => LINK_TYPE_ORDER.indexOf(a.mode) - LINK_TYPE_ORDER.indexOf(b.mode))
            .map((choice) => ({ id: choice.mode, label: choice.label }));
        const anyoneOffered = tabs.some((tab) => tab.id === 'secret_link' || tab.id === 'public');
        if (!anyoneOffered && temporaryOffers?.some((offer) => offerReaches(offer, 'public'))) {
            tabs.push({ id: 'public', label: t('localServices.publicPreview.publicMode') });
        }
        if (temporaryOffers?.some((offer) => offerReaches(offer, 'tailnet'))) {
            tabs.push({ id: 'tailnet', label: t('localServices.publicPreview.temporary.tailnetAudience') });
        }
        return tabs;
    }, [modeChoices, temporaryOffers]);
    const homeRouteLine = props.homeRoute === 'quickTunnel' ? t('localServices.publicPreview.temporary.homeQuickTunnel')
        : props.homeRoute === 'publicAddress' ? t('localServices.publicPreview.temporary.homePublicAddress', { service: props.serviceTitle })
        : undefined;
    const routesFor = (choice: ExposureAudienceChoice): readonly SelectionTile<ExposureRouteChoice>[] => {
        const homeAdmits = modeChoices.some((candidate) => candidate.mode === choice);
        const routes = (temporaryOffers ?? []).filter((offer) => offerReaches(offer, choice))
            .map((offer): SelectionTile<ExposureRouteChoice> => ({
                id: offer.provider,
                title: temporaryAddressProviderLabel(offer.provider),
                subtitle: offer.availability === 'available'
                    ? temporaryAddressAudienceLabel(offer)
                    : `${temporaryAddressAudienceLabel(offer)}\n${temporaryAddressUnavailableSubtitle(offer)}`,
                disabled: offer.availability === 'unavailable',
            }));
        const home: SelectionTile<ExposureRouteChoice> = {
            id: 'home',
            title: t('localServices.publicPreview.temporary.home'),
            subtitle: homeAdmits ? homeRouteLine : props.homeUnavailableSubtitle ?? undefined,
            ...(homeAdmits ? { note: t('localServices.publicPreview.temporary.homeNote') } : {}),
            disabled: !homeAdmits,
        };
        // Home cannot give a tailnet address; where it could give a public one but is off, it says why, last.
        return homeAdmits ? [home, ...routes] : choice === 'tailnet' ? routes : [...routes, home];
    };
    const firstWorking = (choice: ExposureAudienceChoice) => routesFor(choice).find((candidate) => !candidate.disabled)?.id ?? null;
    const [who, setWho] = React.useState<ExposureAudienceChoice>(
        () => whoTabs.find((tab) => firstWorking(tab.id) !== null)?.id ?? whoTabs[0]?.id ?? 'secret_link',
    );
    const [pickedRoute, setPickedRoute] = React.useState<ExposureRouteChoice | null>(null);
    const [ttlMs, setTtlMs] = React.useState<number>(() => props.ttlChoices[0]?.ttlMs ?? 0);
    const [audience, setAudience] = React.useState<NonNullable<LocalServiceExposureDecision['audience']>>([]);
    const scope = useActiveServerAccountScope(props.serverId);
    const routes = routesFor(who);
    const route = routes.some((candidate) => candidate.id === pickedRoute && !candidate.disabled) ? pickedRoute : firstWorking(who);
    const homeRoute = route === 'home';
    const temporaryRoute = temporaryOffers?.find((offer) => offer.provider === route);
    const canCommit = homeRoute ? who !== 'people' || audience.length > 0 : Boolean(temporaryRoute);
    const reach = who === 'people' ? t('localServices.publicPreview.consequenceReachPeople')
        : temporaryRoute ? temporaryAddressReach(temporaryRoute)
        : who === 'tailnet' ? t('localServices.publicPreview.temporary.reachTailnet')
        : t('localServices.publicPreview.consequenceReach');
    const reachIcon: IconName = who === 'people' ? 'users' : who === 'tailnet' ? 'lock' : 'globe';

    const ttlTabs = React.useMemo(
        () => props.ttlChoices.map((choice) => ({ id: String(choice.ttlMs), label: choice.label })),
        [props.ttlChoices],
    );

    const fixedTtlLabel = props.ttlChoices.length === 1 ? props.ttlChoices[0]?.label ?? null : null;

    const commit = React.useCallback(() => {
        if (!canCommit) return;
        if (temporaryRoute) {
            onResolve({ mode: 'public', ttlMs, temporaryProvider: temporaryRoute.provider });
        } else if (who !== 'tailnet') {
            onResolve(who === 'people' ? { mode: who, ttlMs, audience } : { mode: who, ttlMs });
        }
        onClose();
    }, [audience, canCommit, onClose, onResolve, temporaryRoute, ttlMs, who]);

    const cancel = React.useCallback(() => {
        onResolve(null);
        onClose();
    }, [onClose, onResolve]);

    const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: cancel, testID: `${props.testIDPrefix}-cancel` }}
        note={t('localServices.publicPreview.consequenceRevoke')}>
        <RoundButton testID={`${props.testIDPrefix}-commit`} title={t('common.share')} disabled={!canCommit} onPress={commit} />
    </ModalCardFooterActions>, [cancel, canCommit, commit, props.testIDPrefix]);
    useModalCardChrome(props.setChrome, {
        kind: 'card', title: t('localServices.publicPreview.confirmTitle', { service: props.serviceTitle }),
        phonePresentation: 'sheet', bodyScroll: 'auto', footer,
    });

    return (
        <View style={styles.body}>
            <View style={styles.choice}>
                {/* One audience is not a decision: its sentence alone says who can open the link. */}
                {whoTabs.length > 1 ? <>
                    <Text style={styles.choiceLabel}>{t('localServices.publicPreview.audienceLabel')}</Text>
                    <SegmentedTabBar
                        role="radiogroup"
                        tabs={whoTabs}
                        activeTabId={who}
                        onSelectTab={(next) => setWho(next as ExposureAudienceChoice)}
                        accessibilityLabel={t('localServices.publicPreview.audienceLabel')}
                        testIDPrefix={`${props.testIDPrefix}-mode`}
                        compact
                    />
                </> : null}
                <View style={[styles.reach, whoTabs.length > 1 ? styles.reachUnderChoice : null]} testID={`${props.testIDPrefix}-consequence-reach`}>
                    <View style={styles.reachIcon}>
                        {/* A link anyone can open is the one choice here that needs a second look. */}
                        <Icon name={reachIcon} size={16}
                            color={reachIcon === 'globe' ? theme.colors.state.warning.foreground : theme.colors.text.secondary} />
                    </View>
                    <Text style={styles.reachText}>{reach}</Text>
                </View>
            </View>

            {who === 'people' && scope ? (
                <LocalServicePreviewAudienceEditor scope={scope} draft={audience} onChange={(draft) => setAudience([...draft])}
                    testID={`${props.testIDPrefix}-audience`} />
            ) : null}

            {/* How it reaches them, even when the Home is the only way: the line under it says through what. */}
            {routes.length > 0 ? (
                <View style={styles.choice}>
                    <Text style={styles.choiceLabel}>{t('localServices.publicPreview.temporary.chooseAddress')}</Text>
                    <SelectionTiles
                        options={routes}
                        value={route}
                        onChange={setPickedRoute}
                        accessibilityLabel={t('localServices.publicPreview.temporary.chooseAddress')}
                        testIdPrefix={`${props.testIDPrefix}-route`}
                        density="compact"
                        maximumColumns={1}
                    />
                </View>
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
                // One allowed lifetime is not a decision, but it is still a consequence, so it is read
                // here as a fact rather than hidden (F-PLAN-26).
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
    homeRoute?: LocalServiceExposureHomeRoute;
    testIDPrefix?: string;
    serverId?: string;
}>): Promise<LocalServiceExposureDecision | null> {
    const testIDPrefix = params.testIDPrefix ?? 'local-service-exposure-sheet';
    const deferred = createDeferredOnce<LocalServiceExposureDecision | null>();

    Modal.show({
        component: LocalServiceExposureSheet,
        props: {
            serviceTitle: params.serviceTitle,
            modeChoices: params.modeChoices,
            ttlChoices: params.ttlChoices,
            temporaryOffers: params.temporaryOffers,
            homeUnavailableSubtitle: params.homeUnavailableSubtitle,
            ...(params.homeRoute ? { homeRoute: params.homeRoute } : {}),
            testIDPrefix,
            ...(params.serverId ? { serverId: params.serverId } : {}),
            onResolve: deferred.resolve,
        },
        onRequestClose: () => deferred.resolve(null),
        chrome: {
            kind: 'card',
            phonePresentation: 'sheet',
            title: t('localServices.publicPreview.confirmTitle', { service: params.serviceTitle }),
            testID: `${testIDPrefix}-modal`,
            bodyScroll: 'auto',
            dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.85, size: 'md' },
        },
        closeOnBackdrop: true,
    });

    return await deferred.promise;
}
