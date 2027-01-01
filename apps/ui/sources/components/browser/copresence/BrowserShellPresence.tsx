import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import type { HappierPresenceEnded, HappierPresenceTakeControlResult } from '@happier-dev/plugin-ui/presentation';
import { BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { BrowserCommandDispatchResultV1AnswerSchema } from '@happier-dev/protocol/browser/control/v1';
import { type ActionExecuteResult} from '@happier-dev/protocol/actions/actionExecutionResult';
import { type BrowserCommandV1 } from '@happier-dev/protocol/browser/control/v1';
import * as React from 'react';

import { useShallow } from 'zustand/react/shallow';
import { getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import type { BrowserAutomationControlService } from '@/sync/domains/browser/automation';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useSessionSelector } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionFailure, showActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { readBrowserAgentPoint, selectBrowserAgentPoint, selectBrowserCopresence } from '@/sync/domains/browser/automation/copresence';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { isDaemonAuthoritativeBrowserView } from '@/sync/domains/browser/control/commands';
import { t } from '@/text';

import { BrowserFrameStatusCapsule } from '@/components/browser/frame/BrowserFrameStatusCapsule';
import {
    usePublishSessionViewerPresence,
    usePublishSessionViewerSourceFacts,
    useSessionViewerBodyPresentation,
    type SessionViewerPresence,
    type SessionViewerSourceNavigation,
} from '@/components/sessions/viewer/SessionViewerController';

import type { BrowserStreamedPageRect } from '@/components/browser/adapters/BrowserStreamedTarget';
import { BrowserAgentCursor } from './BrowserAgentCursor';
import { BrowserPresenceFooter } from './BrowserPresenceCapsule';

/**
 * The session whose agent drives this browser. The leaf reads the session's agent (for its mark and
 * name) and its canonical activity (`thinking`: is the turn running) itself, so the chrome around it
 * never subscribes to the session record.
 */
export type BrowserShellAgentPresence = Readonly<{
    sessionId: string;
    serverId?: string | null;
    /**
     * The agent's catalog id when the host already knows it without a Session record in this
     * client's store (a dev specimen; a surface opened from another Home). The Session's own agent,
     * when its record is here, always wins.
     */
    knownAgentId?: string | null;
}>;

function resolveAgentName(agentId: string | null | undefined): Readonly<{ name: string; agentless: boolean }> {
    const core = agentId ? getAgentCore(agentId as AgentId) : null;
    return core ? { name: formatAgentLikeIdForDisplay(core.id), agentless: false } : { name: t('browserPresence.agentFallbackName'), agentless: true };
}

type BrowserSessionAgentFacts = Readonly<{
    agentId: string | null;
    turnActive: boolean | undefined;
}>;

function selectBrowserSessionAgentFacts(session: Session | null): BrowserSessionAgentFacts {
    if (!session) return { agentId: null, turnActive: undefined };
    return {
        agentId: readSessionPresentationAgentId(session),
        turnActive: session.thinking === true,
    };
}

/**
 * The session's agent as the browser surfaces name it: its catalog id (for the mark), its display
 * name, and whether its turn is running (`thinking`, the session's canonical activity). Read in the
 * leaf that renders it, so the chrome never subscribes to the session record.
 */
export function useBrowserSessionAgentIdentity(agent: BrowserShellAgentPresence | null): Readonly<{
    agentId: string | null;
    name: string;
    /** No agent resolves: sentences take their agentless form rather than `name` mid-sentence. */
    agentless: boolean;
    turnActive: boolean | undefined;
}> {
    const { agentId, turnActive } = useSessionSelector(
        agent?.sessionId ?? '',
        agent?.serverId ?? undefined,
        useShallow(selectBrowserSessionAgentFacts),
    );
    const resolvedAgentId = agentId ?? agent?.knownAgentId ?? null;
    return React.useMemo(
        () => ({ agentId: resolvedAgentId, ...resolveAgentName(resolvedAgentId), turnActive }),
        [resolvedAgentId, turnActive],
    );
}

/**
 * The presence capsule's data leaf. It alone subscribes to the automation owner, so a controller
 * change or a finished action re-renders this capsule and not the browser chrome around it.
 *
 * Take control, Hand back and Check again use the host's Browser Action ingress. The existing runtime adapter
 * reaches the controller owner; only its authoritative evidence changes who controls the page.
 */
export function BrowserShellPresence(props: Readonly<{
    view: BrowserControlViewState;
    /** The in-app automation owner, for views the app renders itself. */
    controlService: BrowserAutomationControlService | null;
    onCommand?: (command: BrowserCommandV1) => void | Promise<ActionExecuteResult>;
    onCheckAgain?: (view: Readonly<{ browserSessionId: string; viewId: string }>) => Promise<ActionExecuteResult>;
    agent: BrowserShellAgentPresence | null;
    /** The page's browser ended; the footer says so, with the way back, instead of who controls it. */
    ended?: HappierPresenceEnded;
    /** Where the page is drawn when it does not fill the frame (a fitted stream). */
    pageRect?: BrowserStreamedPageRect | null;
    compact?: boolean;
    /** In the Session viewer: the page's Back, Forward and Reload, offered in the viewer's menu. */
    viewerNavigation?: SessionViewerSourceNavigation | null;
    /** Closing the page is what ends a confidential hold (the source owner drops it with the page). */
    onClosePage?: () => void;
    /**
     * Whether this viewer is the person in control of a streamed page, as the daemon projects it to
     * this stream; `false` while another viewer drives it. Null where no stream says.
     */
    viewerControlling?: boolean | null;
    nowMs?: () => number;
    testID: string;
}>): React.ReactElement | null {
    const { controlService, view } = props;
    const presentation = useSessionViewerBodyPresentation();
    const inViewer = presentation === 'viewer';
    const viewerSource = presentation !== null;
    // A daemon-owned view's controller is the daemon's (its `controllerChanged` events, ingested into
    // the view state); an in-app view's is the in-app automation owner. One projection, two owners,
    // never a third copy here.
    const daemonOwned = isDaemonAuthoritativeBrowserView(view);
    const [version, setVersion] = React.useState(0);
    React.useEffect(() => {
        if (!controlService || daemonOwned) return undefined;
        return controlService.subscribe(() => setVersion((current) => current + 1));
    }, [controlService, daemonOwned]);

    const viewKey = React.useMemo(
        () => ({ browserSessionId: view.browserSessionId, viewId: view.viewId }),
        [view.browserSessionId, view.viewId],
    );
    const identity = useBrowserSessionAgentIdentity(props.agent);
    const agentTurnActive = identity.turnActive;
    const daemonController = daemonOwned ? view.automationController ?? null : null;
    // Presentation of this admitted request only; the controller's uncertainty is never reset here.
    const [checking, setChecking] = React.useState(false);

    const presence = React.useMemo(() => selectBrowserCopresence({
        snapshot: !daemonOwned && controlService ? controlService.getSnapshot() : null,
        controllerState: daemonController,
        view: viewKey,
        agentTurnActive,
        timeline: !daemonOwned && controlService ? controlService.getActionTimeline(viewKey) : [],
    }), [agentTurnActive, controlService, daemonController, daemonOwned, version, viewKey]);

    const agentPoint = React.useMemo(() => selectBrowserAgentPoint({
        lastPoint: daemonOwned ? view.agentPoint : !controlService ? null : readBrowserAgentPoint(controlService.getSnapshot(), viewKey),
        presence,
    }), [controlService, daemonOwned, presence, view.agentPoint, viewKey]);

    const agent = React.useMemo(
        () => ({ agentId: identity.agentId, name: identity.name }),
        [identity.agentId, identity.name],
    );

    // A streamed page has a rect only while its picture is up: without one the agent's hand has nothing to stand on.
    const cursorShown = !props.ended && (!daemonOwned || Boolean(props.pageRect));

    const nowMs = props.nowMs;
    const takeControl = React.useCallback(async (): Promise<HappierPresenceTakeControlResult> => {
        const result = await props.onCommand?.({ kind: 'takeControl', commandId: `take-control:${view.viewId}:${nowMs?.() ?? Date.now()}`, ...viewKey });
        if (!result) return { status: 'failed' };
        if (!result.ok) {
            const presentation = presentActionExecutionFailure(result, t('browserPresence.stopUnconfirmed'), { closedCodesOnly: true });
            return {
                status: result.errorCode === 'browser_control_unconfirmed' ? 'unknown' : 'failed',
                failure: {
                    reason: presentation.reason,
                    details: { label: t('approvals.technicalDetails'), onPress: () => showActionFailureDetails({
                        code: result.errorCode,
                        context: Object.fromEntries(presentation.technicalDetails.filter(line => line.key !== 'code')
                            .map(line => [line.key, line.value])),
                    }) },
                },
            };
        }
        const dispatched = BrowserCommandDispatchResultV1AnswerSchema.safeParse(result.result);
        return { status: dispatched.success && dispatched.data.status === 'dispatched' ? 'accepted' : 'failed' };
    }, [nowMs, props.onCommand, view.viewId, viewKey]);
    // A refused hand back leaves the person in control, so its reason stands until they try again or control moves.
    const [handBackFailure, setHandBackFailure] = React.useState<Readonly<{ reason: string | null }> | null>(null);
    const personControls = presence.kind === 'human';
    const otherViewerControls = personControls && props.viewerControlling === false;
    const thisViewerControls = personControls && !otherViewerControls;
    React.useEffect(() => { if (!thisViewerControls) setHandBackFailure(null); }, [thisViewerControls]);
    const handBack = React.useCallback(() => {
        setHandBackFailure(null);
        void (async () => {
            const result = await props.onCommand?.({ kind: 'handBack', commandId: `hand-back:${view.viewId}:${nowMs?.() ?? Date.now()}`, ...viewKey });
            if (result?.ok) {
                const dispatched = BrowserCommandDispatchResultV1AnswerSchema.safeParse(result.result);
                if (dispatched.success && dispatched.data.status === 'dispatched') return;
            }
            const title = t('browserPresence.handBackFailed');
            const reason = !result || result.ok ? title : presentActionExecutionFailure(result, title, { closedCodesOnly: true }).reason;
            setHandBackFailure({ reason: reason === title ? null : reason });
        })();
    }, [nowMs, props.onCommand, view.viewId, viewKey]);
    const canControl = Boolean(props.onCommand) && (daemonOwned || controlService !== null);
    const checkAgain = React.useCallback(async () => {
        if (!props.onCheckAgain) return;
        setChecking(true);
        const fallback = t('common.requestFailed');
        try {
            const result = await props.onCheckAgain(viewKey);
            if (!result.ok) {
                const failure = presentActionExecutionFailure(result, fallback, { closedCodesOnly: true });
                alertActionFailure({
                    reason: failure.reason,
                    code: result.errorCode,
                    context: Object.fromEntries(failure.technicalDetails.filter(line => line.key !== 'code')
                        .map(line => [line.key, line.value])),
                });
                return;
            }

            const snapshot = BrowserAutomationActionResultV1Schema.safeParse(result.result);
            if (snapshot.success && snapshot.data.status === 'succeeded') return;
            const code = snapshot.success ? snapshot.data.errorCode : undefined;
            const reason = code
                ? presentActionExecutionFailure({ ok: false, errorCode: code, error: code }, fallback, { closedCodesOnly: true }).reason
                : fallback;
            alertActionFailure({ reason, code: code ?? null });
        } catch {
            alertActionFailure({ reason: fallback, code: null });
        } finally {
            setChecking(false);
        }
    }, [props.onCheckAgain, viewKey]);
    // The source owner holds Agent reading and recording while a confidential entry stays on the page;
    // only closing the page ends it (navigating or handing back does not).
    const confidentialityHeld = daemonController?.confidentialityHeld === true;

    // A person drives the page, but from another screen: this viewer watches and may ask for control;
    // the hand back is theirs to give.
    const controls = React.useMemo(() => ({
        ...(otherViewerControls ? { humanTitle: t('browserPresence.interaction.otherViewerTitle'),
            humanDetail: t('browserPresence.interaction.otherViewerDetail') }
            : handBackFailure ? { humanTitle: t('browserPresence.handBackFailed'),
                ...(handBackFailure.reason ? { humanDetail: handBackFailure.reason } : {}) } : {}),
        onTakeControl: canControl ? takeControl : undefined,
        onHandBack: canControl && !otherViewerControls ? handBack : undefined,
    }), [canControl, handBack, handBackFailure, otherViewerControls, takeControl]);

    // The Session viewer draws who acts below the picture and moves by the picture while it is only
    // watched; this leaf stays the one owner of the takeover it hands over.
    // Fit checks in the dock predict the same floating footer. Its source fact must
    // survive that handoff even though the pane draws its own capsule.
    const viewerPresence = React.useMemo<SessionViewerPresence | null>(() => (viewerSource ? {
        presence,
        agent,
        ...controls,
        onCheckAgain: props.onCheckAgain ? checkAgain : undefined,
        checking,
    } : null), [agent, controls, viewerSource, presence, props.onCheckAgain, checkAgain, checking]);
    usePublishSessionViewerPresence('browser', viewerPresence);
    const pageSize = props.pageRect?.pageSize ?? null;
    usePublishSessionViewerSourceFacts('browser', inViewer ? {
        machineName: null,
        personInControl: presence.kind === 'human' && !otherViewerControls,
        watching: otherViewerControls || presence.kind === 'agent' || presence.kind === 'stopping' || presence.kind === 'unconfirmed',
        navigation: props.viewerNavigation ?? null,
        // The page's own shape (as the Computer body publishes its picture's), so the viewer's frame and
        // phone dock hold the page without bands; never the fitted rect, which follows the frame.
        aspectRatio: pageSize ? pageSize.width / pageSize.height : null,
    } : null);

    return (
        <>
            <BrowserAgentCursor
                testID={`${props.testID}-cursor`}
                target={presence.kind === 'agent' && cursorShown ? presence.target : null}
                point={cursorShown ? agentPoint : null}
                pageRect={props.pageRect}
                agentId={agent.agentId}
            />
            {confidentialityHeld ? (
                <BrowserFrameStatusCapsule
                    testID={`${props.testID}-confidential-hold`}
                    text={t('browserPresence.confidentialHeld', { agent: agent.name })}
                    action={props.onClosePage ? { label: t('browserPresence.closePage'), onPress: props.onClosePage } : undefined}
                />
            ) : null}
            {inViewer ? null : (
                <BrowserPresenceFooter
                    frameTestID={`${props.testID}-frame`}
                    testID={props.testID}
                    presence={presence}
                    ended={props.ended}
                    agent={agent}
                    compact={props.compact}
                    {...controls}
                    onCheckAgain={props.onCheckAgain ? checkAgain : undefined}
                    checking={checking}
                />
            )}
        </>
    );
}
