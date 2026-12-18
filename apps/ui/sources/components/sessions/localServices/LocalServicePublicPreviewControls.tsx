import * as React from 'react';
import { useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { joinList } from '@/utils/text/joinList';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';

import type {
    LocalServiceLaunchTargetV1} from '@happier-dev/protocol/local/services/launcher/v1';
import type {
    LocalServiceHomeExposureModeV1,
    LocalServicePublicExposureV1,
} from '@happier-dev/protocol/local/services/public/v1';
import { DEFAULT_LOCAL_SERVICE_TAILNET_SHARE_MAX_TTL_MS_V1 } from '@happier-dev/protocol/local/services/public/v1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { INSTRUMENT_SPRINGS, useMotionPreferences } from '@/components/instrument';
import { QRCode } from '@/components/qr/QRCode';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import { Modal } from '@/modal';
import {
    readLocalServicePublicPreviewBinding,
    type LocalServicePublicPreviewActions,
    type LocalServicePublicPreviewActionTarget,
} from '@/components/sessions/localServices/publicPreviewActions';
import {
    isLocalServicePublicExposureLive,
    selectLocalServicePublicExposureExpiry,
    selectLocalServicePublicPreviewRows,
    selectLocalServicePublicPreviewRowsForBinding,
    type LocalServicePublicPreviewState,
    type LocalServiceTemporaryAddressOffer,
} from '@/sync/domains/local/services/publicPreview/store';
import {
    resolveLocalServicePreviewUnavailableSubtitle,
    resolveLocalServicePublicPreviewCreateDisabledSubtitle,
    temporaryAddressAudienceLabel,
    temporaryAddressProviderLabel,
    temporaryAddressReach,
    temporaryAddressStoppedSubtitle,
    temporaryAddressUnavailableSubtitle,
} from '@/sync/domains/local/services/publicPreview/presentation';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { isActionApprovalRequiredForHome } from '@/sync/domains/settings/actionsSettings';
import { canRegisterLocalServicePreview, readLaunchPreviewServiceTarget } from '@/sync/domains/local/services/preview/resolveLaunchTarget';

import { LocalServiceActionFailureNotice } from './LocalServiceActionFailureNotice';
import { useLocalServiceActionRunner, type LocalServiceActionRunner } from './localServiceActionOutcome';
import type { LocalServiceCapabilityDisabledReasons } from './useLocalServicePublicPreviewFeature';
import {
    showLocalServiceExposureSheet,
    type LocalServiceExposureHomeRoute,
    type LocalServiceExposureModeChoice,
    type LocalServiceExposureTtlChoice,
} from './showLocalServiceExposureSheet';

type PublicPreviewTarget = Readonly<{
    target: LocalServicePublicPreviewActionTarget;
    previewId: string | null;
    targetKey: string;
    title: string;
}>;

type PublicPreviewCreatableTarget = PublicPreviewTarget & Readonly<{
    previewId: string;
}>;

type PublicPreviewDisabledTarget = PublicPreviewTarget & Readonly<{
    subtitle: string;
}>;

/** Big enough to scan from a phone held at arm's length, small enough to sit inside a pane row. */
const PUBLIC_LINK_QR_SIZE_PX = 96;

const stylesheet = StyleSheet.create((theme) => ({
    /**
     * The service's public link, inside its expanded row's card (session-tabs lab S): separated from
     * the row's controls by one hairline, drawn on the card's own surface.
     */
    block: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    note: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        paddingHorizontal: theme.space.s12,
        paddingBottom: theme.space.s10,
    },
    disabledNote: {
        paddingTop: theme.space.s12,
    },
    reach: {
        flex: 1,
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    /** Why the link ended when nobody meant it to. A deliberate end stays in the secondary ink. */
    ended: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    endedByFailure: {
        color: theme.colors.state.danger.foreground,
    },
    qrRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingHorizontal: theme.space.s12,
        paddingBottom: theme.space.s10,
    },
    qrTile: {
        padding: theme.space.s4,
        borderRadius: 6,
        backgroundColor: theme.colors.surface.base,
    },
    qrHint: {
        flex: 1,
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    /** One issued link: a compact card inside the expansion (lab services O): label and expiry, address, consequence. */
    link: {
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s12,
        gap: theme.space.s6,
    },
    linkHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s12,
    },
    linkLabel: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    actionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    urlRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    url: {
        ...Typography.mono(),
        flex: 1,
        minWidth: 0,
        fontSize: 12,
        color: theme.colors.text.secondary,
    },
    linkFooter: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s12,
    },
    /** The share control hosted outside the expansion's action line (the Browser's preview frame). */
    shareRow: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s12,
        gap: theme.space.s8,
    },
    /**
     * The countdown's micro role carries tabular numerals, which is what keeps
     * the row from twitching sideways once a second as the digits change width.
     */
    clock: {
        ...({ ...Typography.variant('micro', 'regular'), ...Typography.tabular() }),
        color: theme.colors.text.secondary,
    },
    /**
     * The last minute. Emphasis, not colour: `state.warning.foreground` (#FF9500) sits at ~2.1:1 on
     * `surface.base`, which is below the 4.5:1 floor for text — so the urgent reading gets the
     * PRIMARY text token instead, which raises contrast rather than lowering it.
     */
    clockUrgent: {
        color: theme.colors.text.primary,
    },
}));

/** Only a registered, bound preview counts; a declared service's stable Open locator still needs registration. */
function readTargetPreviewId(target: LocalServiceLaunchTargetV1): string | null {
    return readLocalServicePublicPreviewBinding(target)?.previewId ?? null;
}

/**
 * A registered preview, an admitted registration intent, or a detected loopback service whose
 * unavailable reason is worth showing. The row asks before offering to expand.
 */
export function hasLocalServicePublicPreviewSurface(target: LocalServiceLaunchTargetV1): boolean {
    return readTargetPreviewId(target) !== null
        || canRegisterLocalServicePreview(target)
        || (target.source === 'inventory_entry' && target.browserTarget?.kind === 'externalUrl');
}

function publicPreviewTargets(targets: readonly LocalServiceLaunchTargetV1[]): readonly PublicPreviewTarget[] {
    return targets
        .map((target): PublicPreviewTarget | null => {
            const previewId = readTargetPreviewId(target);
            if (!hasLocalServicePublicPreviewSurface(target)) {
                return null;
            }
            return {
                target,
                previewId,
                targetKey: previewId ?? target.id,
                title: target.title,
            };
        })
        .filter((target): target is PublicPreviewTarget => Boolean(target));
}

function hasPreviewId(target: PublicPreviewTarget): target is PublicPreviewCreatableTarget {
    return typeof target.previewId === 'string' && target.previewId.length > 0;
}

function canPreparePreview(target: PublicPreviewTarget): boolean {
    return hasPreviewId(target) || ('id' in target.target && canRegisterLocalServicePreview(target.target));
}

/** The link can no longer be opened by anyone: there is nothing to revoke, and a new one can be shared. */
function hasExposureEnded(exposure: LocalServicePublicExposureV1, nowMs: number): boolean {
    return exposure.state === 'stopped' || exposure.state === 'revoked' || selectLocalServicePublicExposureExpiry(exposure, nowMs).expired;
}

/** Keep the newest link's result visible alongside any older links that are still live. */
function visibleExposuresForBinding(
    state: LocalServicePublicPreviewState,
    binding: Parameters<typeof selectLocalServicePublicPreviewRowsForBinding>[1],
): readonly LocalServicePublicExposureV1[] {
    const now = Date.now();
    const exposures = selectLocalServicePublicPreviewRowsForBinding(state, binding);
    if (exposures.length === 0) return exposures;
    const latest = exposures.reduce((last, next) => next.issuedAt > last.issuedAt ? next : last);
    const open = exposures.filter((exposure) => !hasExposureEnded(exposure, now));
    return hasExposureEnded(latest, now) ? [...open, latest] : open;
}

function countOpenExposures(state: LocalServicePublicPreviewState): number {
    const now = Date.now();
    return selectLocalServicePublicPreviewRows(state).filter((exposure) => isLocalServicePublicExposureLive(exposure, now)).length;
}

function visibleExposuresForTarget(
    state: LocalServicePublicPreviewState,
    target: PublicPreviewTarget,
): readonly LocalServicePublicExposureV1[] {
    if (hasPreviewId(target)) return visibleExposuresForBinding(state, { previewId: target.previewId });
    const serviceTarget = 'id' in target.target ? readLaunchPreviewServiceTarget(target.target) : undefined;
    return serviceTarget ? visibleExposuresForBinding(state, { serviceTarget }) : [];
}

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const EXACT_TTL_SECONDS_FORMAT = Object.freeze({
    style: 'unit', unit: 'second', unitDisplay: 'long', maximumFractionDigits: 3,
} as const satisfies Intl.NumberFormatOptions);

/** Under this much time left, the row counts down live; above it, a coarse label is honest enough. */
const LIVE_COUNTDOWN_WINDOW_MS = HOUR_MS;

/** Under this much time left, the countdown takes the warning tint. */
const URGENT_COUNTDOWN_WINDOW_MS = 60 * SECOND_MS;

/** The shorter limits a person may pick instead of "while it runs", longest first, below the Home's `maxTtlMs`. */
const PUBLIC_PREVIEW_SHORTER_TTL_CHOICES_MS: readonly number[] = [
    24 * HOUR_MS,
    8 * HOUR_MS,
    HOUR_MS,
    10 * MINUTE_MS,
];

/** Who can open a share the Home carries, in the sheet's words. */
const PUBLIC_PREVIEW_MODE_LABEL_KEYS = {
    people: 'localServices.publicPreview.peopleMode',
    secret_link: 'localServices.publicPreview.anyoneWithLinkMode',
} as const satisfies Record<LocalServiceHomeExposureModeV1, string>;

/** An issued link is titled for who can open it: a people share is not a public link. */
function exposureLinkTitle(exposure: LocalServicePublicExposureV1): string {
    switch (exposure.mode) {
        case 'people': return t('localServices.publicPreview.peopleLinkTitle');
        case 'secret_link': return t('localServices.publicPreview.secretLinkMode');
        case 'tailnet': return exposure.temporaryRoute
            ? temporaryAddressAudienceLabel(exposure.temporaryRoute)
            : t('localServices.publicPreview.temporary.tailnetAudience');
    }
}

function ttlChoiceLabel(ttlMs: number): string {
    if (ttlMs % MINUTE_MS !== 0) {
        return formatWithCachedNumberFormatter(ttlMs / SECOND_MS, getPreferredLanguage(), EXACT_TTL_SECONDS_FORMAT);
    }
    if (ttlMs % DAY_MS === 0) return t('localServices.publicPreview.ttlOptionDays', { count: ttlMs / DAY_MS });
    if (ttlMs % HOUR_MS === 0) return t('localServices.publicPreview.ttlOptionHours', { count: ttlMs / HOUR_MS });
    return t('localServices.publicPreview.ttlOptionMinutes', { count: ttlMs / MINUTE_MS });
}

/**
 * The lifetimes the sheet offers. The first, and the default, is "while it runs": the Home's maximum, so a
 * share ends when sharing or the service stops, or at that ceiling at the latest. The shorter limits follow.
 * A Home with no maximum carries no share of its own; it admits a tailnet share up to the shared default.
 */
function resolveTtlChoices(maxTtlMs: number | undefined): readonly LocalServiceExposureTtlChoice[] {
    const ceiling = typeof maxTtlMs === 'number' && maxTtlMs > 0 ? maxTtlMs : DEFAULT_LOCAL_SERVICE_TAILNET_SHARE_MAX_TTL_MS_V1;
    return [
        { ttlMs: ceiling, label: t('localServices.publicPreview.whileItRuns'),
            detail: t('localServices.publicPreview.whileItRunsDetail', { duration: ttlChoiceLabel(ceiling) }) },
        ...PUBLIC_PREVIEW_SHORTER_TTL_CHOICES_MS.filter((choice) => choice < ceiling)
            .map((ttlMs) => ({ ttlMs, label: ttlChoiceLabel(ttlMs) })),
    ];
}

/** The modes and lifetimes the consequence sheet offers, from the server's policy. */
function resolvePublicLinkChoices(
    state: LocalServicePublicPreviewState,
    homeDisabledSubtitle: string | null,
    configuredMaxTtlMs: number | undefined,
): Readonly<{
    modeChoices: readonly LocalServiceExposureModeChoice[];
    ttlChoices: readonly LocalServiceExposureTtlChoice[];
}> {
    const allowedModes = state.policy?.allowedModes ?? [];
    return {
        modeChoices: homeDisabledSubtitle ? [] : (allowedModes.length > 0 ? allowedModes : (['secret_link'] as const))
            .map((mode) => ({ mode, label: t(PUBLIC_PREVIEW_MODE_LABEL_KEYS[mode]) })),
        // A temporary-only daemon status has no Home policy. The Home features already carry its configured cap.
        ttlChoices: resolveTtlChoices(state.policy?.maxTtlMs ?? configuredMaxTtlMs),
    };
}

/**
 * Where the service answers, as the sheet names it (`localhost:3000`): the preview's projected address label, else the
 * observed endpoint without its scheme or a bare trailing slash.
 */
function readServiceAddress(target: LocalServicePublicPreviewActionTarget): string | undefined {
    const browserTarget = 'id' in target ? target.browserTarget : target;
    const label = browserTarget?.display?.addressLabel;
    if (label) return label;
    const endpointUrl = 'id' in target ? target.endpointUrl : undefined;
    return endpointUrl?.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '').replace(/\/$/u, '');
}

/**
 * Resolve a private preview when needed, show the sheet, then create the link the person chose. One flow for the Services row's
 * link control and the Processes port menu's "Public link…"; the exposure is created only after the
 * sheet returns a decision, so nothing is busy while the person is still reading (UX-5, UB-4).
 */
async function requestPublicLink(input: Readonly<{
    target: PublicPreviewTarget;
    modeChoices: readonly LocalServiceExposureModeChoice[];
    ttlChoices: readonly LocalServiceExposureTtlChoice[];
    temporaryOffers?: readonly LocalServiceTemporaryAddressOffer[];
    homeDisabledSubtitle: string | null;
    homeRoute?: LocalServiceExposureHomeRoute | undefined;
    actions: LocalServicePublicPreviewActions;
    run: LocalServiceActionRunner['run'];
}>): Promise<void> {
    let target = input.target;
    const registrationRequired = !hasPreviewId(target);
    if (registrationRequired) {
        const launchTarget = target.target;
        const preparePreview = input.actions.preparePreview;
        const prepared = await input.run({
            id: `create:${target.targetKey}`,
            failureTitle: t('localServices.actions.failureTitle.expose'),
            action: async () => {
                if (!('id' in launchTarget) || !preparePreview) return undefined;
                const result = await preparePreview(launchTarget);
                if ('status' in result && result.status === 'succeeded' && result.target.kind === 'localServicePreview') {
                    target = { ...target, target: result.target, previewId: result.target.targetId, targetKey: result.target.targetId };
                }
                return result;
            },
        });
        if (!prepared || !hasPreviewId(target)) return;
    }
    let confirmationRequired: boolean;
    try {
        // Deliberately probe only the UI surface: adding the host stamp would
        // treat this as direct human execution and silently skip the exposure review.
        confirmationRequired = registrationRequired || Boolean(input.temporaryOffers?.length)
            || await isActionApprovalRequiredForHome('localServices.publicPreview.create', { surface: 'ui' }, input.actions.serverId);
    } catch (error) {
        await input.run({ id: `create:${target.targetKey}`, failureTitle: t('localServices.actions.failureTitle.expose'),
            action: async () => { throw error; } });
        return;
    }
    // A people share needs its audience chosen, so only a link mode can skip the sheet.
    const linkChoice = input.modeChoices.find((choice) => choice.mode !== 'people');
    const address = readServiceAddress(target.target);
    const decision = confirmationRequired || !linkChoice ? await showLocalServiceExposureSheet({
        serviceTitle: target.title,
        ...(address ? { address } : {}),
        machineId: target.target.machineId,
        modeChoices: input.modeChoices,
        ttlChoices: input.ttlChoices,
        temporaryOffers: input.temporaryOffers,
        homeUnavailableSubtitle: input.homeDisabledSubtitle,
        ...(input.homeRoute ? { homeRoute: input.homeRoute } : {}),
        testIDPrefix: `local-service-exposure-sheet:${target.targetKey}`,
        ...(input.actions.serverId ? { serverId: input.actions.serverId } : {}),
    }) : input.ttlChoices[0]
        ? { mode: linkChoice.mode, ttlMs: input.ttlChoices[0].ttlMs }
        : null;
    if (!decision) return;
    await input.run({
        id: `create:${target.targetKey}`,
        failureTitle: t('localServices.actions.failureTitle.expose'),
        action: () => input.actions.create(target.target, decision),
    });
}

/**
 * What one service's public link offers elsewhere than its Services row: create one (through the
 * same sheet and Action), or the reason it cannot. A link that already exists is the Services row's
 * to show, so it offers nothing here. Decided by the same selectors the row's controls use.
 */
export type LocalServicePublicLinkOffer =
    | Readonly<{ kind: 'create'; request: (actions: LocalServicePublicPreviewActions, run: LocalServiceActionRunner['run']) => Promise<void> }>
    | Readonly<{ kind: 'disabled'; subtitle: string }>;

function publicLinkOfferForTarget(
    target: PublicPreviewTarget,
    state: LocalServicePublicPreviewState,
    activeExposureCount: number,
    capabilityDisabledReasons: LocalServiceCapabilityDisabledReasons | undefined,
): LocalServicePublicLinkOffer {
    const homeDisabledSubtitle = resolveLocalServicePublicPreviewCreateDisabledSubtitle({
        state,
        activeExposureCount,
        previewId: target.previewId,
        homeFeatureEnabled: capabilityDisabledReasons?.sharing?.home,
        capabilityDisabledReasons: capabilityDisabledReasons?.publicPreview,
    });
    if (!canPreparePreview(target)) {
        return { kind: 'disabled', subtitle: homeDisabledSubtitle ?? resolveLocalServicePreviewUnavailableSubtitle({
            capabilityDisabledReasons: capabilityDisabledReasons?.preview,
        }) };
    }
    const temporaryOffers = capabilityDisabledReasons?.sharing?.temporary === false ? undefined : state.temporaryOffers;
    if (!homeDisabledSubtitle || temporaryOffers?.some((offer) => offer.availability === 'available')) {
        const sharing = capabilityDisabledReasons?.sharing;
        // How the Home reaches the people it shares with; unknown until this Home's features are read.
        const homeRoute: LocalServiceExposureHomeRoute | undefined = sharing
            ? sharing.homeQuickTunnel ? 'quickTunnel' : 'publicAddress' : undefined;
        return { kind: 'create', request: (actions, run) => requestPublicLink({
            target, ...resolvePublicLinkChoices(state, homeDisabledSubtitle, sharing?.maxTtlMs),
            temporaryOffers, homeDisabledSubtitle, homeRoute, actions, run,
        }) };
    }
    const unavailable = temporaryOffers?.map((offer) =>
        `${temporaryAddressProviderLabel(offer.provider)}: ${temporaryAddressUnavailableSubtitle(offer)}`).join(' ');
    return { kind: 'disabled', subtitle: unavailable ? `${homeDisabledSubtitle} ${unavailable}` : homeDisabledSubtitle };
}

export function resolveLocalServicePublicLinkOffer(input: Readonly<{
    state: LocalServicePublicPreviewState | null | undefined;
    launchTarget: LocalServiceLaunchTargetV1;
    capabilityDisabledReasons?: LocalServiceCapabilityDisabledReasons;
}>): LocalServicePublicLinkOffer | null {
    const { state } = input;
    const [target] = publicPreviewTargets([input.launchTarget]);
    if (!state || !target) return null;
    const now = Date.now();
    if (visibleExposuresForTarget(state, target).some((exposure) => !hasExposureEnded(exposure, now))) return null;
    return publicLinkOfferForTarget(target, state, countOpenExposures(state), input.capabilityDisabledReasons);
}

function pad2(value: number): string {
    return value < 10 ? `0${value}` : String(value);
}

/** `9:58`, or `1:04:12` once the remainder crosses an hour. Digits only — the sentence is the key. */
function formatCountdownClock(remainingMs: number): string {
    const totalSeconds = Math.max(0, Math.floor(remainingMs / SECOND_MS));
    const seconds = totalSeconds % 60;
    const minutes = Math.floor(totalSeconds / 60) % 60;
    const hours = Math.floor(totalSeconds / 3600);
    return hours > 0
        ? `${hours}:${pad2(minutes)}:${pad2(seconds)}`
        : `${minutes}:${pad2(seconds)}`;
}

function coarseExpiresInLabel(remainingMs: number): string {
    if (remainingMs >= DAY_MS) {
        return t('localServices.publicPreview.expiresInDays', { count: Math.floor(remainingMs / DAY_MS) });
    }
    return t('localServices.publicPreview.expiresInHours', { count: Math.floor(remainingMs / HOUR_MS) });
}

/**
 * The secret link, masked down to the part that identifies it without disclosing it.
 *
 * A secret-link URL IS the credential, and the previous design put it in the row's TITLE. Origin
 * plus an ellipsis is enough to recognise which link this is; the reveal is an explicit act.
 * String slicing rather than `URL` parsing so an IPv6 host or a non-standard authority survives
 * verbatim instead of being reformatted by a parser.
 */
function maskPublicUrl(url: string): string {
    const schemeEnd = url.indexOf('://');
    if (schemeEnd < 0) return '…';
    const pathStart = url.indexOf('/', schemeEnd + 3);
    return pathStart < 0 ? `${url}/…` : `${url.slice(0, pathStart + 1)}…`;
}

/**
 * The live remaining-lifetime reading for one exposure.
 *
 * `selectLocalServicePublicExposureExpiry` is the canonical derivation (it also decides `expired`
 * from the deadline rather than trusting a stale daemon `state`); this hook only decides how often
 * to re-read it. The ticker is the app-wide `useElapsedTime`, anchored on `issuedAt`, and it runs
 * ONLY inside the final hour and ONLY until the deadline passes — `apps/ui/AGENTS.md` forbids
 * *indefinite* JS-driven motion, and a bounded, self-terminating one-second text update on a
 * surface that shows at most a handful of links is neither indefinite nor decorative. Above an
 * hour there is no ticker at all: nobody watches a 24-hour clock, and the coarse label re-reads on
 * the daemon snapshot that already re-renders this pane.
 */
function useExposureCountdown(exposure: LocalServicePublicExposureV1): Readonly<{
    expired: boolean;
    remainingMs: number;
    live: boolean;
    ready: boolean;
}> {
    const [ticking, setTicking] = React.useState(true);
    // ONE derivation of "how long is left" — B1's canonical selector. Reading `expiresAt` directly
    // to decide whether to tick would be a second, subtly different answer to the same question.
    const now = Date.now();
    const expiry = selectLocalServicePublicExposureExpiry(exposure, now);
    const ready = isLocalServicePublicExposureLive(exposure, now);
    // Presentation only: a retained pane that is hidden keeps this row mounted, so it stops ticking
    // there (F-PLAN-22). Shown again, it re-renders and reads the clock afresh from the selector.
    const presented = useLayoutPresentationActive();
    const live = ready && expiry.remainingMs <= LIVE_COUNTDOWN_WINDOW_MS;
    const shouldTick = presented && ticking && live;
    // The return value is unused on purpose: the hook is only the tick source. Each tick re-renders,
    // and the reading above is recomputed from the selector against the current clock.
    useElapsedTime(shouldTick ? exposure.issuedAt : null);

    React.useEffect(() => {
        if (expiry.expired && ticking) {
            setTicking(false);
        }
    }, [expiry.expired, ticking]);

    return {
        expired: expiry.expired,
        remainingMs: expiry.remainingMs,
        live,
        ready,
    };
}

/**
 * The exposure's own entrance — the one moment of weight in this corridor.
 *
 * A public link is the single most consequential thing a user can do on this surface, and until now
 * its arrival was indistinguishable from a list re-sort. It springs in from `scale 0.96` (the value
 * `make-interfaces-feel-better` fixes for tactile scale; below 0.95 reads exaggerated) through the
 * canonical `INSTRUMENT_SPRINGS.standard`. Motion is resolved at `useMotionPreferences`, the app's
 * motion chokepoint: at OS reduce-motion it already resolves to `crossfade`, so the travel is
 * dropped and only a short opacity fade remains. The countdown keeps running either way — it is
 * information, not decoration.
 */
// The return type is inferred on purpose: writing `ReturnType<typeof useAnimatedStyle>` resolves to
// the unparameterised `AnimatedStyleHandle<DefaultStyle>`, which `Animated.View`'s `style` prop does
// not accept. Letting the call's own generic flow out keeps the handle assignable.
function useExposureEntrance() {
    const motion = useMotionPreferences();
    const travel = motion.entrance.kind === 'travel';
    const progress = useSharedValue(0);

    React.useEffect(() => {
        progress.value = travel
            ? withSpring(1, INSTRUMENT_SPRINGS.standard)
            : withTiming(1, { duration: motion.entrance.durationMs });
    }, [motion.entrance.durationMs, progress, travel]);

    const style = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: travel ? [{ scale: 0.96 + (progress.value * 0.04) }] : [],
    }), [travel]);

    return { style };
}

function ExposureRow(props: Readonly<{
    exposure: LocalServicePublicExposureV1;
    actions: LocalServicePublicPreviewActions;
    runCopy: LocalServiceActionRunner['run'];
    testID: string;
}>): React.ReactElement {
    const styles = stylesheet;
    const { exposure, actions, runCopy } = props;
    const countdown = useExposureCountdown(exposure);
    const entrance = useExposureEntrance();
    const copyFeedback = useHappierCopyFeedback();
    const { run: runRevoke, pendingId, failure, dismissFailure } = useLocalServiceActionRunner({ presentation: 'inline' });
    const [revealed, setRevealed] = React.useState(false);
    // Q2/F0-C3: the small plain controls grow a real box-model press frame (react-native-web ignores
    // `hitSlop`, and the desktop app IS the web bundle) bounded by the declared neighbour gap.
    const onCopy = React.useCallback(() => {
        void (async () => {
            const copied = await runCopy({
                id: `exposure:${exposure.exposureId}`,
                failureTitle: t('localServices.actions.failureTitle.copyExposure'),
                action: () => actions.copyUrl(exposure),
            });
            if (copied) {
                copyFeedback.markCopied();
            }
        })();
    }, [actions, copyFeedback, exposure, runCopy]);

    const onRevoke = React.useCallback(() => {
        void (async () => {
            await runRevoke({
                id: exposure.exposureId,
                failureTitle: t('localServices.actions.failureTitle.revokeExposure'),
                action: () => actions.revoke(exposure, {
                    confirmation: () => Modal.confirm(
                        t('localServices.publicPreview.revokeConfirmTitle'),
                        t('localServices.publicPreview.revokeConfirmMessage', { url: maskPublicUrl(exposure.publicUrl) }),
                        { confirmText: t('localServices.publicPreview.revokeConfirmCta'), destructive: true },
                    ),
                }),
            });
        })();
    }, [actions, exposure, runRevoke]);

    const temporaryRoute = exposure.temporaryRoute;
    const stopped = exposure.state === 'stopped' || exposure.state === 'revoked';
    const endedReason = stopped
        ? temporaryAddressStoppedSubtitle(exposure.stopReason)
        : countdown.expired ? t('localServices.publicPreview.expiredSubtitle') : null;
    const detail = endedReason !== null
        ? null
        : temporaryRoute && exposure.state === 'pending'
            ? t('localServices.publicPreview.temporary.pending')
        : countdown.live
            ? t('localServices.publicPreview.expiresInClock', {
                clock: formatCountdownClock(countdown.remainingMs),
            })
            : coarseExpiresInLabel(countdown.remainingMs);
    // The audience the share already names says who can open it; until its names read, the mode's sentence.
    const audienceNames = useSharePrincipalNames(exposure.mode === 'people' ? exposure.audience ?? null : null,
        props.actions.serverId ?? null).names;
    const namedAudience = exposure.mode === 'people' && audienceNames
        ? (exposure.audience ?? []).map((ref) => audienceNames.get(sharePrincipalKey(ref))).filter((name): name is string => Boolean(name))
        : [];
    const reach = temporaryRoute ? temporaryAddressReach(temporaryRoute) : exposure.mode !== 'people'
        ? t('localServices.publicPreview.consequenceReach')
        : namedAudience.length > 0 && namedAudience.length === (exposure.audience ?? []).length
            ? t('localServices.publicPreview.consequenceReachNamed', { names: joinList(namedAudience) })
            : t('localServices.publicPreview.consequenceReachPeople');

    return (
        <Animated.View style={entrance.style}>
            <View testID={props.testID} style={styles.link}>
                <View style={styles.linkHeader}>
                    <Text style={styles.linkLabel}>{exposureLinkTitle(exposure)}</Text>
                    {detail !== null ? <Text
                        testID={`${props.testID}-countdown`}
                        style={[
                            styles.clock,
                            countdown.ready && countdown.remainingMs <= URGENT_COUNTDOWN_WINDOW_MS
                                ? styles.clockUrgent
                                : null,
                        ]}
                        // A value that changes on its own must announce itself politely rather
                        // than interrupting; the deadline is not an alert.
                        accessibilityLiveRegion="polite"
                    >
                        {detail}
                    </Text> : null}
                </View>
                <View style={styles.urlRow}>
                    <Text
                        testID={`${props.testID}-url`}
                        style={styles.url}
                        numberOfLines={1}
                        ellipsizeMode="middle"
                    >
                        {revealed && !stopped ? exposure.publicUrl : maskPublicUrl(exposure.publicUrl)}
                    </Text>
                    <View style={styles.actionRow}>
                        <CopiedPill visible={copyFeedback.isCopied()} testID={`${props.testID}-copy-feedback`} />
                        <IconButton
                            testID={`${props.testID}-reveal`}
                            iconName={revealed ? 'eye-slash' : 'eye'}
                            accessibilityLabel={revealed
                                ? t('localServices.publicPreview.hideUrlA11y')
                                : t('localServices.publicPreview.revealUrlA11y')}
                            tooltip={revealed
                                ? t('localServices.publicPreview.hideUrlA11y')
                                : t('localServices.publicPreview.revealUrlA11y')}
                            variant="plain"
                            size={24}
                            disabled={stopped || (Boolean(temporaryRoute) && !countdown.ready)}
                            interactiveTargetGapPx={4}
                            onPress={() => setRevealed((current) => !current)}
                        />
                        <IconButton
                            testID={`${props.testID}-copy`}
                            iconName="copy"
                            accessibilityLabel={t('common.copy')}
                            variant="plain"
                            size={24}
                            // Copying a link that has already expired hands someone a dead URL.
                            disabled={!countdown.ready}
                            interactiveTargetGapPx={4}
                            onPress={onCopy}
                        />
                    </View>
                </View>
                {endedReason !== null ? <Text
                    testID={`${props.testID}-ended`}
                    style={[styles.ended, exposure.stopReason === 'connector_exited' ? styles.endedByFailure : null]}
                    accessibilityLiveRegion="polite"
                >
                    {endedReason}
                </Text> : <View style={styles.linkFooter}>
                    <Text style={styles.reach}>{reach}</Text>
                    {/* Revoke is a deliberate, confirmed act, not an alarm: a quiet button, red only in its confirmation. */}
                    <RoundButton
                        testID={`${props.testID}-revoke`}
                        size="mini"
                        display="secondary"
                        title={t('localServices.publicPreview.revokeConfirmCta')}
                        accessibilityLabel={t('localServices.publicPreview.revokeActionA11y')}
                        leading={<Icon name="link" size={ICON_SIZE.xs} />}
                        loading={pendingId !== null}
                        onPress={onRevoke}
                    />
                </View>}
            </View>
            {failure && endedReason === null ? (
                <LocalServiceActionFailureNotice
                    failure={failure}
                    onDismiss={dismissFailure}
                    testID={`${props.testID}-failure`}
                />
            ) : null}
            {/* The QR carries the secret link, so it appears only once the user reveals the link. */}
            {revealed && countdown.ready ? (
                <View style={styles.qrRow}>
                    <View testID={`${props.testID}-qr`} style={styles.qrTile}>
                        <QRCode data={exposure.publicUrl} size={PUBLIC_LINK_QR_SIZE_PX} />
                    </View>
                    <Text style={styles.qrHint}>{t('localServices.pane.publicLinkScanHint')}</Text>
                </View>
            ) : null}
            {!temporaryRoute ? <Text style={styles.note}>{t('localServices.publicPreview.groupFooter')}</Text> : null}
        </Animated.View>
    );
}

/**
 * The create control: "Share a link". Hosted by the expansion's action line next to Copy address, or
 * by `LocalServicePublicPreviewControls` itself where the host has no action line (the Browser's
 * preview frame). One button, one flow (`requestPublicLink`), decided by `resolveLocalServicePublicLinkOffer`.
 */
export function LocalServiceShareLinkButton(props: Readonly<{
    offer: Extract<LocalServicePublicLinkOffer, { kind: 'create' }>;
    actions: LocalServicePublicPreviewActions;
    /**
     * `line`: a secondary beside Copy address. `lead`: the action line's one primary, when sharing is
     * the way this device can open the service (services lab R). `pinned`: that primary in a phone
     * page's pinned bar.
     */
    presentation?: 'line' | 'lead' | 'pinned';
    testID: string;
}>): React.ReactElement {
    const runner = useLocalServiceActionRunner();
    const { offer, actions } = props;
    const presentation = props.presentation ?? 'line';
    return (
        <RoundButton
            testID={props.testID}
            size={presentation === 'pinned' ? 'normal' : 'small'}
            display={presentation === 'line' ? 'secondary' : 'default'}
            title={t('localServices.publicPreview.shareCta')}
            accessibilityLabel={t('localServices.publicPreview.createActionA11y')}
            loading={runner.pendingId !== null}
            onPress={() => { void offer.request(actions, runner.run); }}
        />
    );
}

/**
 * The same create control as a list row, for the phone detail's grouped list (lab RUNSONp). A link
 * that cannot be made keeps its row, dimmed, and says why under it, inside the sheet.
 */
export function LocalServiceShareLinkRow(props: Readonly<{
    offer: LocalServicePublicLinkOffer;
    actions: LocalServicePublicPreviewActions;
    testID: string;
}>): React.ReactElement {
    const runner = useLocalServiceActionRunner();
    const { offer, actions } = props;
    if (offer.kind === 'disabled') {
        return (
            <Item
                testID={props.testID}
                title={t('localServices.publicPreview.shareCta')}
                subtitle={offer.subtitle}
                subtitleLines={2}
                disabled
                showChevron={false}
            />
        );
    }
    return (
        <Item
            testID={props.testID}
            title={t('localServices.publicPreview.shareCta')}
            accessibilityLabel={t('localServices.publicPreview.createActionA11y')}
            loading={runner.pendingId !== null}
            onPress={() => { void offer.request(actions, runner.run); }}
        />
    );
}

export function LocalServicePublicPreviewControls(props: Readonly<{
    launchTargets: readonly LocalServiceLaunchTargetV1[];
    browserTarget?: Extract<LocalServicePublicPreviewActionTarget, { kind: 'localServicePreview' }>;
    serviceTitle?: string;
    state: LocalServicePublicPreviewState | null | undefined;
    actions?: LocalServicePublicPreviewActions;
    /**
     * The server's account of which prerequisite is unmet, resolved once by
     * `LocalServicesSurfaceHost`. Without it every disabled row shows the same generic sentence and
     * an operator cannot tell which of eleven variables is wrong (audit P1-3). Optional so a caller
     * that has no server context keeps the previous generic copy.
     */
    capabilityDisabledReasons?: LocalServiceCapabilityDisabledReasons;
    /**
     * The host draws "Share a link" in its own action line (the Services expansion beside Copy
     * address), so this block shows only issued links and the reasons a link cannot be created.
     */
    shareInActionLine?: boolean;
    /** The host lists the reasons a link cannot be created as a row of its own (the phone detail's sheet). */
    reasonsInList?: boolean;
    testID?: string;
}>): React.ReactElement | null {
    const copyRunner = useLocalServiceActionRunner();
    const capabilityDisabledReasons = props.capabilityDisabledReasons;
    const state = props.state;
    const actions = props.actions;
    const targets = React.useMemo(
        (): readonly PublicPreviewTarget[] => (state && actions
            ? props.browserTarget
                ? [{ target: props.browserTarget, previewId: readLocalServicePublicPreviewBinding(props.browserTarget)?.previewId ?? null,
                    targetKey: props.browserTarget.targetId, title: props.serviceTitle ?? props.browserTarget.display?.title ?? props.browserTarget.targetId }]
                : publicPreviewTargets(props.launchTargets)
            : []),
        [actions, props.browserTarget, props.launchTargets, props.serviceTitle, state],
    );

    if (!state || !actions) {
        return null;
    }

    // One scan of the exposure set for the whole pane. This used to run once per service row
    // because the group was mounted inside the row (U-10).
    const activeExposureCount = countOpenExposures(state);
    const targetRows = targets.map((target) => ({
        target,
        exposures: visibleExposuresForTarget(state, target),
        offer: publicLinkOfferForTarget(target, state, activeExposureCount, capabilityDisabledReasons),
    }));
    const exposureRows = targetRows.flatMap((row) => row.exposures);
    const hostedCreatableTargets = props.shareInActionLine ? [] : targetRows.flatMap(({ target, offer }) =>
        offer.kind === 'create' ? [{ target, offer }] : []);
    const allDisabledTargets: readonly PublicPreviewDisabledTarget[] = targetRows
        .flatMap(({ target, exposures, offer }) => exposures.length === 0 && offer.kind === 'disabled'
            ? [{ ...target, subtitle: offer.subtitle }] : []);
    const disabledTargets = props.reasonsInList ? [] : allDisabledTargets;
    if (exposureRows.length === 0 && hostedCreatableTargets.length === 0 && disabledTargets.length === 0) {
        return null;
    }

    const testID = props.testID ?? 'local-service-public-preview-controls';
    const styles = stylesheet;

    return (
        <View testID={testID} style={styles.block}>
            {exposureRows.map((exposure) => (
                <ExposureRow
                    key={`exposure:${exposure.exposureId}`}
                    exposure={exposure}
                    actions={actions}
                    runCopy={copyRunner.run}
                    testID={`${testID}-exposure:${exposure.exposureId}`}
                />
            ))}
            {hostedCreatableTargets.map(({ target, offer }) => (
                <View key={`create:${target.targetKey}`} style={styles.shareRow}>
                    <LocalServiceShareLinkButton
                        testID={`${testID}-target:${target.targetKey}-create`}
                        offer={offer}
                        actions={actions}
                    />
                </View>
            ))}
            {disabledTargets.map((target) => (
                <Text
                    key={`disabled:${target.targetKey}`}
                    testID={`${testID}-target:${target.targetKey}-disabled`}
                    style={[styles.note, styles.disabledNote]}
                >
                    {target.subtitle}
                </Text>
            ))}
        </View>
    );
}
