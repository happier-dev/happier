import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useUnistyles } from 'react-native-unistyles';

import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import type { SessionChooserPageRequest } from '@/components/sessions/selection/readSessionChooserPage';
import { readSessionChooserFromCaptureWindow, type SessionChooserTarget } from '@/components/sessions/selection/sessionChooserSource';
import {
    openNativeCapturePermissionSettings,
    openRecentCapture,
    type NativeCaptureResult,
    type NativeCaptureSessionTarget,
    type NativeCaptureWindowDisplay,
    type NativeRecentCaptureEntry,
} from '@/desktop/capture/nativeCapture';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { setDesktopWindowTitle } from '@/utils/platform/desktopWindowBridge';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { executeDesktopWindowActionWithResult, requestCaptureOpenSession, requestCaptureOpenSettings,
    type DesktopWindowActionResult, type DesktopWindowActionWaitOptions } from '@/utils/platform/desktopWindowActionBridge';

import { resolveCaptureDeliveryOutcome } from './captureDeliveryOutcome';
import { CaptureWindowScreen, type CaptureDelivery, type CaptureDeliveryOutcome, type CaptureWindowCaption, type CaptureWindowMeasure,
    type CaptureWindowNoteChips } from './CaptureWindowScreen';
import type { CaptureWindowMoreActions } from './CaptureWindowMoreMenu';
import { CaptureWindowTextChip } from './CaptureWindowTextChip';
import { createCaptureWindowPlacement } from './captureWindowPlacement';
import { captureWindowTitle } from './captureWindowTitle';
import { resolveCaptureWindowFrame, type CaptureRect } from './resolveCaptureWindowFrame';
import { resolveCaptureWindowTextView } from './captureWindowTextView';
import { useCaptureWindowActions } from './useCaptureWindowActions';
import type { CaptureWindowCapture } from './useCaptureWindowCapture';
import type { CaptureWindowText } from './useCaptureWindowText';
import { useDismissOnNextInput } from './useDismissOnNextInput';
import type { ImageAnnotator } from '@/components/ui/media/annotation/annotatorStore';
import { copyCaptureFromUi } from './copyCaptureFromUi';

export const translateCaptureRect = <T extends Readonly<{ x: number; y: number }>>(rect: T, by: Readonly<{ x: number; y: number }>): T =>
    ({ ...rect, x: rect.x - by.x, y: rect.y - by.y });
export const workAreaOf = (display: NativeCaptureWindowDisplay): CaptureRect => ({
    ...display.frame, y: display.frame.y + display.safeAreaTop, height: display.frame.height - display.safeAreaTop,
});

export function openRecentInCaptureWindow(entry: NativeRecentCaptureEntry, targetSession?: NativeCaptureSessionTarget | null,
    options?: DesktopWindowActionWaitOptions): Promise<DesktopWindowActionResult> {
    return openRecentCapture(entry.path).then(({ captureRef }) => executeDesktopWindowActionWithResult({
        windowLabel: 'capture', actionIdentifier: 'screenCapture.open',
        data: { captureRef, ...(targetSession ? { targetSession } : {}) },
    }, options));
}

export type CaptureEditorPreparation = Readonly<{ ok: true; note: string }> | Readonly<{ ok: false; cause: string }>;
type CaptureEditorChoice =
    | Readonly<{ kind: 'session'; address: SessionAddress; target: SessionChooserTarget | null; opened: boolean }>
    | Readonly<{ kind: 'newSession' }>
    | Readonly<{ kind: 'failed'; cause: string }>;

type CaptureDeliveryDestination =
    | Readonly<{ kind: 'session'; session: NativeCaptureSessionTarget; row: NonNullable<SessionChooserTarget['row']> }>
    | Readonly<{ kind: 'newSession' }>;
type CaptureDeliveryAttempt = { delivery: CaptureDelivery; destination: CaptureDeliveryDestination; needsPreparation: boolean };

function matchesCapturePin(target: SessionChooserTarget | null, pinned: NativeCaptureSessionTarget | null): boolean {
    return target !== null && pinned !== null && target.accountId === pinned.accountId
        && areSessionAddressesEqual(target.address, pinned);
}

function deliveryOutcome(attempt: CaptureDeliveryAttempt, result: DesktopWindowActionResult | null): CaptureDeliveryOutcome {
    const { destination, delivery } = attempt;
    return resolveCaptureDeliveryOutcome({ delivery, newSession: destination.kind === 'newSession',
        session: destination.kind === 'session' ? destination.row.label : '',
        detail: destination.kind === 'session' ? destination.row.place : '', result });
}

/** What a kind of capture brings to the one Capture window: a picture and its marks, or a video and its timeline. */
export type CaptureEditorMedia = Readonly<{
    annotator: ImageAnnotator;
    picture: Readonly<{ width: number; height: number }>;
    pictureUri?: string;
    renderPicture?: () => React.ReactNode;
    canvasHidden?: boolean;
    belowPicture?: React.ReactNode;
    notice?: React.ReactNode;
    noteChips?: CaptureWindowNoteChips;
    discardedTitle?: string;
    caption: CaptureWindowCaption;
    text: CaptureWindowText;
    note: string;
    onNoteChange: (note: string) => void;
    hasWork: boolean;
    thumbnailUri: string | null;
    /** Runs before any delivery; the text it returns is the message's note. */
    prepare: () => Promise<CaptureEditorPreparation>;
    /** Commit current marks before the admitted copy owner reads its native reference. */
    prepareCopy: () => Promise<void | ActionExecuteFailure>;
    copyFrameAtMs?: number;
    more?: Pick<CaptureWindowMoreActions, 'onResetTrim'>;
}>;

/** Everything the two kinds share: placement, target, delivery, discard and the window's actions. */
export function CaptureEditorShell(props: Readonly<{
    held: CaptureWindowCapture;
    capture: NativeCaptureResult;
    media: CaptureEditorMedia;
    display: NativeCaptureWindowDisplay;
    onClose: () => void;
}>) {
    const { theme } = useUnistyles();
    const { held, display, capture, media } = props;
    const { picture, text } = media;
    const [placement] = React.useState(createCaptureWindowPlacement);
    const [placementContext, setPlacementContext] = React.useState<Readonly<{ previousFrame: CaptureRect | null }> | null>(null);
    const signal = held.signal ?? undefined;
    const actions = useCaptureWindowActions(signal);
    const [target, setTarget] = React.useState<SessionChooserTarget | null>(null);
    const [choice, setChoice] = React.useState<CaptureEditorChoice | null>(null);
    // A choice in this window makes the target this person's own, so the remembered-pick cue goes.
    const [chose, setChose] = React.useState(false);
    const [measure, setMeasure] = React.useState<CaptureWindowMeasure | null>(null);
    const [surface, setSurface] = React.useState<CaptureRect | null>(null);
    const discarded = React.useRef(false);
    const presented = React.useRef<AbortSignal | undefined>(undefined);
    const lastDelivery = React.useRef<CaptureDeliveryAttempt | null>(null);

    const pinned = held.targetSession;
    const nativeTitle = captureWindowTitle(capture);
    React.useEffect(() => {
        fireAndForget(setDesktopWindowTitle(nativeTitle), { tag: 'CaptureWindow.title' });
    }, [nativeTitle]);
    React.useEffect(() => {
        let current = true;
        void placement.readPreviousFrame().then(context => { if (current) setPlacementContext(context); }).catch(() => {
            if (current) setPlacementContext({ previousFrame: null });
        });
        return () => { current = false; };
    }, [placement]);
    React.useEffect(() => {
        if (!pinned) return;
        let current = true;
        // A read belongs to the pin that started it, even when the previous pin replies last.
        void readSessionChooserFromCaptureWindow({ kind: 'target', targetSession: pinned }, { signal })
            .then(next => { if (current && !signal?.aborted) setTarget(next); }).catch(() => undefined);
        return () => { current = false; };
    }, [pinned, signal]);

    const choosingAddress = choice?.kind === 'session' ? choice.address : null;
    const captureRef = capture.captureRef;
    React.useEffect(() => {
        if (!choosingAddress) return;
        let current = true;
        const fail = (cause: string) => {
            if (current && !signal?.aborted) setChoice({ kind: 'failed', cause });
        };
        const open = async () => {
            const target = await readSessionChooserFromCaptureWindow({ kind: 'target', targetSession: choosingAddress }, { signal });
            if (!current || signal?.aborted) return;
            if (!target.accountId) {
                fail(target.row?.disabledReason ?? t('common.error'));
                return;
            }
            setChoice({ kind: 'session', address: choosingAddress, target, opened: false });
            const result = await executeDesktopWindowActionWithResult({
                windowLabel: 'capture', intent: 'chooseSession', actionIdentifier: 'screenCapture.open',
                data: { captureRef, targetSession: { ...choosingAddress, accountId: target.accountId } },
            }, { signal });
            if (!result.ok) {
                fail(result.error ?? result.errorCode ?? t('common.error'));
                return;
            }
            if (current && !signal?.aborted) setChoice({ kind: 'session', address: choosingAddress, target, opened: true });
        };
        void open().catch(error => fail(error instanceof Error ? error.message : t('common.error')));
        return () => { current = false; };
    }, [captureRef, choosingAddress, signal]);

    const confirmedChoice = choice?.kind === 'session' && choice.opened && matchesCapturePin(choice.target, pinned) ? choice.target : null;
    React.useEffect(() => {
        if (!confirmedChoice) return;
        setTarget(current => matchesCapturePin(current, pinned) ? current : confirmedChoice);
        setChoice(current => current === choice ? null : current);
    }, [choice, confirmedChoice, pinned]);
    const readPage = React.useCallback((request: SessionChooserPageRequest) =>
        readSessionChooserFromCaptureWindow({ kind: 'page', ...request }, { signal }), [signal]);
    const textView = resolveCaptureWindowTextView({ disclosure: text.disclosure, read: text.read, appName: capture.source?.appName ?? null });
    useDismissOnNextInput(text.disclosure.showBlurCallout, text.onInput);

    const area = React.useMemo<CaptureRect | null>(() => capture.origin
        ? { ...capture.origin.rect, x: display.frame.x + capture.origin.rect.x, y: display.frame.y + capture.origin.rect.y }
        : null, [capture.origin, display.frame]);
    const workArea = React.useMemo(() => workAreaOf(display), [display]);
    const frame = React.useMemo(() => measure && placementContext ? resolveCaptureWindowFrame({
        picture, origin: area, workArea, remembered: placement.remembered,
        previousFrame: placementContext.previousFrame,
        metrics: { gutter: theme.space.s24, screenInset: theme.space.s24, ...measure },
    }) : null, [area, measure, picture, placement.remembered, placementContext, theme.space.s24, workArea]);

    // The native window appears at the union, already painted; only then does the paper start to grow (D3).
    React.useEffect(() => {
        if (!frame || signal?.aborted || (surface && presented.current === signal)) return;
        presented.current = signal;
        const next = surface ?? frame.union;
        void placement.present(next, signal, null, display.desktopScale).then(() => { if (!signal?.aborted) setSurface(next); });
    }, [display.desktopScale, frame, placement, signal, surface]);

    const confirmedTarget = matchesCapturePin(target, pinned) ? target : confirmedChoice;
    const targetPending = choice?.kind === 'session' && !confirmedChoice;
    const sessionTarget = targetPending ? choice.target ?? confirmedTarget : confirmedTarget;
    const row = sessionTarget?.row ?? null;
    const newSession = choice?.kind === 'newSession';

    const prepareAndDeliver = async (attempt: CaptureDeliveryAttempt): Promise<CaptureDeliveryOutcome> => {
        const { delivery, destination } = attempt;
        let prepared: CaptureEditorPreparation;
        try { prepared = await media.prepare(); }
        catch { return { ok: false, phase: 'preparation', cause: t('screenCapture.window.flattenFailed') }; }
        if (signal?.aborted) return { ok: false, phase: 'preparation', cause: t('screenCapture.window.flattenFailed') };
        if (!prepared.ok) return { ok: false, phase: 'preparation', cause: prepared.cause };
        const { note } = prepared;
        const input = { captureRef, ...(note ? { note } : {}) };
        attempt.needsPreparation = false;
        if (destination.kind === 'newSession') return deliveryOutcome(attempt, await actions.newSession(input));
        const addressed = { ...input, session: destination.session };
        return deliveryOutcome(attempt, await (delivery === 'send' ? actions.send(addressed) : actions.addToDraft(addressed)));
    };

    const deliver = async (delivery: CaptureDelivery): Promise<CaptureDeliveryOutcome> => {
        const destination: CaptureDeliveryDestination | null = newSession && delivery === 'addToDraft' ? { kind: 'newSession' }
            : !newSession && !targetPending && pinned && confirmedTarget?.row ? { kind: 'session', session: pinned, row: confirmedTarget.row }
            : null;
        if (!destination) return { ok: false, phase: 'delivery', cause: t('screenCapture.window.chooseSession') };
        const attempt = { delivery, destination, needsPreparation: true };
        lastDelivery.current = attempt;
        return prepareAndDeliver(attempt);
    };

    const toSurface = surface ?? { x: 0, y: 0 };
    return (
        <CaptureWindowScreen
            signal={signal}
            frame={frame && surface ? {
                ...frame,
                window: translateCaptureRect(frame.window, toSurface),
                union: translateCaptureRect(frame.union, toSurface),
            } : null}
            area={area ? translateCaptureRect(area, toSurface) : null}
            workArea={translateCaptureRect(workArea, toSurface)}
            screenInset={theme.space.s24}
            onMeasure={setMeasure}
            onOpenStart={held.onOpenStart}
            annotator={media.annotator}
            {...(media.pictureUri ? { pictureUri: media.pictureUri } : {})}
            {...(media.renderPicture ? { renderPicture: media.renderPicture } : {})}
            canvasHidden={media.canvasHidden}
            belowPicture={media.belowPicture}
            notice={media.notice}
            noteChips={media.noteChips}
            discardedTitle={media.discardedTitle}
            caption={media.caption}
            targetPending={targetPending}
            targetFailure={choice?.kind === 'failed' ? choice.cause : undefined}
            target={newSession ? { kind: 'newSession', title: t('transcript.selection.sendTo.newSession'), machineName: '', mark: null } : row ? {
                title: row.label,
                machineName: row.machineName ?? row.subtitle,
                disabledReason: row.disabledReason,
                ...(held.defaultReason === 'lastCapturePick' && !chose ? { cue: t('screenCapture.window.sameAsLastCapture') } : {}),
                mark: <SessionAgentCatalogIdentityIcon agentId={row.agentId} machineId={row.machineId} serverId={row.address.serverId} size={14} color={theme.colors.composer.chipTint} />,
            } : null}
            chooser={{
                readPage,
                selected: choosingAddress ?? sessionTarget?.address ?? null,
                onSelect: (address) => { setChose(true); setChoice({ kind: 'session', address, target: null, opened: false }); },
                canStartSession: true,
                onNewSession: () => { setChose(true); setChoice({ kind: 'newSession' }); },
                newSessionContext: row?.place ?? null,
            }}
            sendIncludesDraftText={sessionTarget?.hasDraftText === true}
            unreachable={sessionTarget?.machineReachability === 'unreachable' && row ? { machineName: row.machineName ?? row.subtitle, lastSeen: null } : null}
            renderWindowText={capture.source || capture.windowTextRef ? (surface) => (
                <CaptureWindowTextChip
                    view={textView}
                    onToggle={() => text.setIncluded(!text.disclosure.included)}
                    surface={surface}
                    onResolveBlurWarning={text.resolveWarning}
                    onOpenPermissionSettings={() => {
                        void text.requestPermission();
                        void openNativeCapturePermissionSettings('window_text');
                    }}
                    onDeclinePermission={() => text.setIncluded(false)}
                />
            ) : undefined}
            note={media.note}
            onNoteChange={media.onNoteChange}
            onDeliver={deliver}
            onRetry={async () => {
                const attempt = lastDelivery.current;
                if (!attempt) return { ok: false, phase: 'delivery', cause: t('screenCapture.window.chooseSession') };
                return attempt.needsPreparation ? prepareAndDeliver(attempt) : deliveryOutcome(attempt, await actions.retry());
            }}
            thumbnailUri={media.thumbnailUri}
            hasWork={media.hasWork}
            onDiscard={() => { discarded.current = true; }}
            onUndoDiscard={() => { discarded.current = false; }}
            onBeforeClose={async () => {
                if (!discarded.current) return;
                const result = await actions.discard(capture.captureRef);
                if (!result.ok) return { ok: false, cause: result.error ?? result.errorCode ?? t('common.error') };
            }}
            onClosed={() => {
                props.onClose();
                void placement.hide();
            }}
            onOpenSession={() => {
                const destination = lastDelivery.current?.destination;
                if (destination?.kind === 'session') void requestCaptureOpenSession(destination.session, { signal });
            }}
            onCopy={async () => (await copyCaptureFromUi({ captureRef: capture.captureRef,
                ...(media.copyFrameAtMs === undefined ? {} : { frameAtMs: media.copyFrameAtMs }) }, media.prepareCopy)).ok}
            onShowInFolder={() => void actions.showInFolder(capture.captureRef)}
            more={{
                ...(textView.preview ? { onCopyWindowText: () => { void copyCaptureFromUi({ captureRef: capture.captureRef, content: 'windowText' }); } } : {}),
                onOpenSettings: () => void requestCaptureOpenSettings({ signal }),
                ...media.more,
            }}
            onOpenRecent={(entry) => openRecentInCaptureWindow(entry, pinned, { signal })}
            onSurfaceRect={(rect, glassRadius) => {
                const next = { ...rect, x: rect.x + toSurface.x, y: rect.y + toSurface.y };
                void placement.present(next, signal, glassRadius, display.desktopScale).then(() => { if (!signal?.aborted) setSurface(next); });
            }}
        />
    );
}


