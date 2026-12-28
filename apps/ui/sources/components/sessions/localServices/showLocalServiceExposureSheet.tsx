import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { DaemonLocalServicePublicPreviewCreateRequestV1, LocalServiceHomeExposureModeV1 } from '@happier-dev/protocol/local/services/public/v1';

import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Icon } from '@/components/ui/icons/Icon';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { t } from '@/text';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { useMachine, useServerScopedMachine } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { LocalServiceTemporaryAddressOffer } from '@/sync/domains/local/services/publicPreview/store';
import {
    temporaryAddressProviderLabel,
    temporaryAddressUnavailableSubtitle,
} from '@/sync/domains/local/services/publicPreview/presentation';
import { useDeviceType } from '@/utils/platform/responsive';
import { keepHyphenatedNameTogether, readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';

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

/** Who can open a share the Home carries. */
export type LocalServiceExposureModeChoice = Readonly<{
    mode: LocalServiceHomeExposureModeV1;
    label: string;
}>;

/** A lifetime the person may pick. The first is the default: the Home's maximum, "while it runs". */
export type LocalServiceExposureTtlChoice = Readonly<{
    ttlMs: number;
    label: string;
    /** When it ends at the latest ("At most 24 hours"), beside the value and under the choice in the menu. */
    detail?: string;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    /** On the title's edge (`headerInset: 'wide'`): 24 in the dialog, the phone sheet's 16 on a phone. */
    body: {
        paddingHorizontal: theme.space.s24,
        paddingTop: theme.space.s4,
        paddingBottom: 14,
        gap: 18,
    },
    bodyPhone: {
        paddingHorizontal: theme.space.s16,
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
    /** Who can open it, said as a plain line under the choice (people, the tailnet). */
    fact: {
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
    /** The lifetime is one compact row: its label left, the value (or the field that changes it) right. */
    lifetime: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s12,
        // Two lines, so a shorter limit (which needs no "at most") keeps the sheet's height.
        minHeight: 40,
    },
    lifetimeLabel: {
        flexShrink: 1,
        minWidth: 0,
    },
    /** When "while it runs" ends at the latest: read without opening the menu. */
    lifetimeDetail: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    lifetimeValue: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));

/** "People you choose" leads (frame e): a share that keeps its sign-in is the one the sheet opens on. */
const WHO_ORDER: readonly LocalServiceHomeExposureModeV1[] = ['people', 'secret_link'];

/** The Through row's values: the Home's relay, or the sharing Machine's own tailnet. */
type ExposureRoute = 'home' | 'tailnet';

type ExposureSheetProps = CustomModalInjectedProps & Readonly<{
    serviceTitle: string;
    /** Where the service answers on its Machine ("localhost:3000"), when the target names it. */
    address?: string;
    machineId?: string;
    modeChoices: readonly LocalServiceExposureModeChoice[];
    ttlChoices: readonly LocalServiceExposureTtlChoice[];
    temporaryOffers?: readonly LocalServiceTemporaryAddressOffer[];
    homeUnavailableSubtitle?: string | null;
    homeRoute?: LocalServiceExposureHomeRoute;
    testIDPrefix: string;
    /** The Home whose people directory a people share picks from. */
    serverId?: string;
    accountScope?: ServerAccountScope;
    onResolve: (decision: LocalServiceExposureDecision | null) => void;
}>;

function useSheetMachineName(serverId: string | undefined, machineId: string | undefined): string | null {
    const scoped = useServerScopedMachine(serverId, serverId ? machineId ?? '' : '');
    const legacy = useMachine(serverId ? '' : machineId ?? '');
    const name = readDisplayedMachineName(serverId ? scoped : legacy);
    return name === null ? null : keepHyphenatedNameTogether(name);
}

/**
 * The sheet for sharing one running service (servers-ia lab `siaAddr` frame e).
 *
 * Who can open it, then through what, then how long: one row each. The Home's relay is the way
 * through, with a line about its quick tunnel when it has no public address; the Machine's tailnet
 * is the second value of that row when it offers one, and then the tailnet itself decides who can
 * open it. The lifetime defaults to while it runs (the Home's maximum); a shorter limit is one
 * press away in the same row. It opens on a way that works, so the primary is never a dead end.
 *
 * This is not a second consent gate: it IS the gate, and the daemon still rejects any create that
 * does not carry the acknowledgement.
 */
const LocalServiceExposureSheet: React.FC<ExposureSheetProps> = (props) => {
    const styles = stylesheet;
    const phone = useDeviceType() === 'phone';
    const { theme } = useUnistyles();
    const { onResolve, onClose, modeChoices, ttlChoices } = props;
    const whoTabs = React.useMemo(() => [...modeChoices]
        .sort((a, b) => WHO_ORDER.indexOf(a.mode) - WHO_ORDER.indexOf(b.mode))
        .map((choice) => ({ id: choice.mode, label: choice.label })), [modeChoices]);
    const tailnetOffer = props.temporaryOffers?.find((offer) => offer.audience === 'tailnet');
    const homeAdmits = whoTabs.length > 0;
    const routes = React.useMemo((): readonly SelectionTile<ExposureRoute>[] => {
        const quickTunnel = props.homeRoute === 'quickTunnel';
        const home: SelectionTile<ExposureRoute> = {
            id: 'home',
            icon: 'sparkle',
            title: t('localServices.publicPreview.temporary.home'),
            ...(homeAdmits && quickTunnel ? { badge: t('localServices.publicPreview.temporary.homeNote') } : {}),
            subtitle: !homeAdmits ? props.homeUnavailableSubtitle ?? undefined
                : quickTunnel ? t('localServices.publicPreview.temporary.homeQuickTunnel')
                : props.homeRoute === 'publicAddress' ? t('localServices.publicPreview.temporary.homePublicAddress')
                : undefined,
            disabled: !homeAdmits,
        };
        if (!tailnetOffer) return [home];
        const tailnet: SelectionTile<ExposureRoute> = {
            id: 'tailnet',
            icon: 'lock',
            title: t('localServices.publicPreview.temporary.tailnetAudience'),
            subtitle: tailnetOffer.availability === 'available'
                ? temporaryAddressProviderLabel(tailnetOffer.provider)
                : `${temporaryAddressProviderLabel(tailnetOffer.provider)}\n${temporaryAddressUnavailableSubtitle(tailnetOffer)}`,
            disabled: tailnetOffer.availability === 'unavailable',
        };
        // A way that cannot be used now still says why, after the one that works.
        return homeAdmits ? [home, tailnet] : [tailnet, home];
    }, [homeAdmits, props.homeRoute, props.homeUnavailableSubtitle, props.serviceTitle, tailnetOffer]);

    const [pickedRoute, setPickedRoute] = React.useState<ExposureRoute | null>(null);
    const route = routes.find((candidate) => candidate.id === pickedRoute && !candidate.disabled)?.id
        ?? routes.find((candidate) => !candidate.disabled)?.id ?? null;
    const [who, setWho] = React.useState<LocalServiceHomeExposureModeV1 | null>(() => whoTabs[0]?.id ?? null);
    const [audience, setAudience] = React.useState<NonNullable<LocalServiceExposureDecision['audience']>>([]);
    const [ttlMs, setTtlMs] = React.useState<number>(() => ttlChoices[0]?.ttlMs ?? 0);
    const ttlChoice = ttlChoices.find((choice) => choice.ttlMs === ttlMs) ?? ttlChoices[0];
    const scope = props.accountScope;
    const machineName = useSheetMachineName(props.serverId, props.machineId);

    const canCommit = route === 'tailnet' ? tailnetOffer?.availability === 'available'
        : route === 'home' && who !== null && (who !== 'people' || audience.length > 0);

    const commit = React.useCallback(() => {
        if (!canCommit) return;
        if (route === 'tailnet' && tailnetOffer) {
            onResolve({ mode: 'tailnet', ttlMs, temporaryProvider: tailnetOffer.provider });
        } else if (who === 'people') {
            onResolve({ mode: 'people', ttlMs, audience });
        } else if (who) {
            onResolve({ mode: who, ttlMs });
        }
        onClose();
    }, [audience, canCommit, onClose, onResolve, route, tailnetOffer, ttlMs, who]);

    const cancel = React.useCallback(() => {
        onResolve(null);
        onClose();
    }, [onClose, onResolve]);

    // "<address> on <Machine>, while it runs.": where the service is and how long the share lasts.
    const place = props.address && machineName ? t('localServices.publicPreview.sheetPlace', { address: props.address, machine: machineName })
        : props.address ?? (machineName ? t('localServices.publicPreview.sheetPlaceMachine', { machine: machineName }) : null);
    const subtitle = place === null ? undefined
        : ttlChoice === ttlChoices[0] ? t('localServices.publicPreview.sheetWhileItRuns', { place })
        : t('localServices.publicPreview.sheetForDuration', { place, duration: ttlChoice?.label ?? '' });

    const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: cancel, testID: `${props.testIDPrefix}-cancel` }}>
        <RoundButton testID={`${props.testIDPrefix}-commit`} title={t('common.share')} disabled={!canCommit} onPress={commit} />
    </ModalCardFooterActions>, [cancel, canCommit, commit, props.testIDPrefix]);
    useModalCardChrome(props.setChrome, {
        kind: 'card', title: t('localServices.publicPreview.confirmTitle', { service: props.serviceTitle }),
        ...(subtitle ? { subtitle } : {}), headerInset: 'wide',
        phonePresentation: 'sheet', bodyScroll: 'auto', footer,
    });

    const ttlItems = React.useMemo(() => ttlChoices.map((choice) => ({
        id: String(choice.ttlMs), title: choice.label, ...(choice.detail ? { subtitle: choice.detail } : {}),
    })), [ttlChoices]);

    const factLine = (text: string, under: boolean) => (
        <Text style={[styles.fact, under ? styles.reachUnderChoice : null]} testID={`${props.testIDPrefix}-consequence-reach`}>{text}</Text>
    );

    return (
        <View style={[styles.body, phone ? styles.bodyPhone : null]}>
            <View style={styles.choice}>
                <Text style={styles.choiceLabel}>{t('localServices.publicPreview.audienceLabel')}</Text>
                {route === 'tailnet' ? (
                    // The tailnet decides who can open it: a fact, not a choice.
                    factLine(t('localServices.publicPreview.temporary.reachTailnet'), false)
                ) : <>
                    {/* One audience is not a decision: its line alone says who can open the link. */}
                    {whoTabs.length > 1 ? (
                        <SegmentedTabBar
                            role="radiogroup"
                            tabs={whoTabs}
                            activeTabId={who}
                            onSelectTab={(next) => setWho(next as LocalServiceHomeExposureModeV1)}
                            accessibilityLabel={t('localServices.publicPreview.audienceLabel')}
                            testIDPrefix={`${props.testIDPrefix}-mode`}
                            segmentSizing="content"
                        />
                    ) : null}
                    {who === 'people' ? <>
                        {scope ? (
                            <LocalServicePreviewAudienceEditor scope={scope} draft={audience} onChange={(draft) => setAudience([...draft])}
                                testID={`${props.testIDPrefix}-audience`} />
                        ) : null}
                        {factLine(t('localServices.publicPreview.audienceSignIn'), whoTabs.length > 1)}
                    </> : who === 'secret_link' ? (
                        <View style={[styles.reach, whoTabs.length > 1 ? styles.reachUnderChoice : null]} testID={`${props.testIDPrefix}-consequence-reach`}>
                            <View style={styles.reachIcon}>
                                {/* A link anyone can open is the one choice here that needs a second look. */}
                                <Icon name="globe" size={16} color={theme.colors.state.warning.foreground} />
                            </View>
                            <Text style={styles.reachText}>{t('localServices.publicPreview.consequenceReach')}</Text>
                        </View>
                    ) : null}
                </>}
            </View>

            <View style={styles.choice}>
                <Text style={styles.choiceLabel}>{t('localServices.publicPreview.temporary.chooseAddress')}</Text>
                <SelectionTiles
                    options={[...routes]}
                    value={route}
                    onChange={setPickedRoute}
                    accessibilityLabel={t('localServices.publicPreview.temporary.chooseAddress')}
                    testIdPrefix={`${props.testIDPrefix}-route`}
                    density="compact"
                    maximumColumns={1}
                />
            </View>

            <View style={styles.lifetime}>
                <View style={styles.lifetimeLabel}>
                    <Text style={styles.choiceLabel}>{t('localServices.publicPreview.lifetimeLabel')}</Text>
                    {ttlChoice?.detail ? <Text style={styles.lifetimeDetail}>{ttlChoice.detail}</Text> : null}
                </View>
                {ttlItems.length > 1 ? (
                    <ValueFieldSelect
                        testID={`${props.testIDPrefix}-ttl`}
                        label={t('localServices.publicPreview.lifetimeLabel')}
                        items={ttlItems}
                        selectedId={String(ttlMs)}
                        onSelect={(id) => setTtlMs(Number.parseInt(id, 10))}
                        compact
                    />
                ) : (
                    <Text style={styles.lifetimeValue} testID={`${props.testIDPrefix}-ttl-fixed`}>{ttlChoice?.label ?? ''}</Text>
                )}
            </View>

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
    address?: string;
    machineId?: string;
    modeChoices: readonly LocalServiceExposureModeChoice[];
    ttlChoices: readonly LocalServiceExposureTtlChoice[];
    temporaryOffers?: readonly LocalServiceTemporaryAddressOffer[];
    homeUnavailableSubtitle?: string | null;
    homeRoute?: LocalServiceExposureHomeRoute;
    testIDPrefix?: string;
    serverId?: string;
    accountScope?: ServerAccountScope;
}>): Promise<LocalServiceExposureDecision | null> {
    const testIDPrefix = params.testIDPrefix ?? 'local-service-exposure-sheet';
    const deferred = createDeferredOnce<LocalServiceExposureDecision | null>();

    Modal.show({
        component: LocalServiceExposureSheet,
        props: {
            serviceTitle: params.serviceTitle,
            ...(params.address ? { address: params.address } : {}),
            ...(params.machineId ? { machineId: params.machineId } : {}),
            modeChoices: params.modeChoices,
            ttlChoices: params.ttlChoices,
            temporaryOffers: params.temporaryOffers,
            homeUnavailableSubtitle: params.homeUnavailableSubtitle,
            ...(params.homeRoute ? { homeRoute: params.homeRoute } : {}),
            testIDPrefix,
            ...(params.serverId ? { serverId: params.serverId } : {}),
            ...(params.accountScope ? { accountScope: params.accountScope } : {}),
            onResolve: deferred.resolve,
        },
        onRequestClose: () => deferred.resolve(null),
        chrome: {
            kind: 'card',
            phonePresentation: 'sheet',
            title: t('localServices.publicPreview.confirmTitle', { service: params.serviceTitle }),
            testID: `${testIDPrefix}-modal`,
            bodyScroll: 'auto',
            headerInset: 'wide',
            dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.85, size: 'md' },
        },
        closeOnBackdrop: true,
    });

    return await deferred.promise;
}
