import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { deploymentEnvironmentRoute } from '@/components/projects/deployments/deploymentNavigation';
import { buildDeploymentInsightsHref, deploymentInsightsPath } from '@/components/projects/deployments/deploymentInsightsNavigation';
import { buildNewFlagStartHref } from '@/components/projects/deployments/versions/newChange/newFlagStart';
import { openTestStart } from '@/components/projects/deployments/versions/openTestStart';
import { useDeploymentChanges, useDeploymentVersionActions } from '@/components/projects/deployments/versions/useDeploymentVersions';
import { useClaimPhoneBottomForPageBar } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { useProjectPageBack } from '@/components/projects/detail/projectPageBack';
import { useSideChatLauncherAway } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useNativeBackLayerBackHandler } from '@/components/ui/overlays/NativeBackLayerBoundary';
import { useRetainedPresentationSlotVisible } from '@/components/ui/presentation/retainedPresentationSlots';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { PageEditorSessionError } from '@/sync/domains/browser/pageEdits/sessionBinding';
import type { PageEditorOperationResult, PageEditorPress } from '@/sync/domains/browser/pageEdits/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';

import { openPagePublish } from './openPagePublish';
import { PageEditorFoot } from './PageEditorFoot';
import { PageEditorNewSessionAuthoring } from './PageEditorNewSessionAuthoring';
import { PageEditorNotReady, PageEditorPolicy } from './PageEditorNotice';
import { PageEditorPanel } from './PageEditorPanel';
import { PageEditorPhoneBar, PageEditorRow } from './PageEditorRow';
import { usePageEditorScreenOf, type PageEditorScreen } from './pageEditorScreen';
import { PageEditorStage, type PageEditorSayControl } from './PageEditorStage';
import { PageEventPanel, presentPageEditorOperationFailure } from './PageEventPanel';
import { PageLookBar, PageLookFoot } from './PageLook';
import { usePageEditorHost, usePageEditorPress, type PageEditorHost, type PageEditorHostInput, type PageEditorMode, type PageEditorPending } from './usePageEditorHost';

type Active = NonNullable<PageEditorHost['active']>;
type Editing = Readonly<{ active: Active; screen: PageEditorScreen; lifetime: ServerAccountScopeLifetime; title: string | null; compact: boolean }>;

export type PageEditorHandle = Readonly<{
    start: (mode: PageEditorMode) => void;
    press: PageEditorPress;
    reopenPage(refresh: () => void): Promise<void> | undefined;
}>;

/** Somebody is editing, or asked to and the page isn't ready for it. */
type Shown = Readonly<{ editing: Editing; pending: null } | { editing: null; pending: PageEditorPending }>;

/**
 * Between the mount below and the parts that draw. The Browser holds the slot and only learns whether somebody
 * is editing: what moves with a draft or a word is drawn by the parts, never by the Browser.
 */
export type PageEditorSlot = Readonly<{ getSnapshot: () => Shown | null; subscribe: (listener: () => void) => () => void; set: (shown: Shown | null) => void }>;

export function createPageEditorSlot(): PageEditorSlot {
    let current: Shown | null = null;
    const listeners = new Set<() => void>();
    return {
        getSnapshot: () => current,
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        set: (next) => { if (next !== current) { current = next; listeners.forEach((listener) => listener()); } },
    };
}

const useShown = (slot: PageEditorSlot) => React.useSyncExternalStore(slot.subscribe, slot.getSnapshot, slot.getSnapshot);
const useEditing = (slot: PageEditorSlot) => useShown(slot)?.editing ?? null;

/** Draws nothing: it holds the editor of the page in view and hands it to the slot. */
export function PageEditorMount({ title, compact, slot, handleRef, onEditingChange, ...input }: PageEditorHostInput & Readonly<{
    /** The page's own title, as a first name for the change. */
    title: string | null;
    compact: boolean;
    slot: PageEditorSlot;
    handleRef: React.Ref<PageEditorHandle>;
    onEditingChange: (mode: PageEditorMode | null) => void;
}>) {
    const { onPagePress, active, pending, start, reopenPage } = usePageEditorHost(input);
    const { lifetime } = input;
    const screen = usePageEditorScreenOf(active?.editor ?? null, active?.request ?? null, undefined, onPagePress, active?.preparedWish ?? '');
    const press = usePageEditorPress((point) => { if (onPagePress) void screen?.press(point); }, active?.editor.writing ?? false, (inside) => onPagePress?.pointer?.(inside));
    const router = useRouter();
    const reopen = useEventCallback((refresh: () => void) => reopenPage()?.then(result => {
        if (result.kind === 'ok') refresh();
        else presentResult(result, approvalId => {
            if (lifetime?.isCurrent()) router.pushRetainingCurrent(buildApprovalHref(approvalId, lifetime.scope.serverId));
        });
    }));
    React.useImperativeHandle(handleRef, () => ({ start, press, reopenPage: reopen }), [press, reopen, start]);
    const report = useEventCallback(onEditingChange);
    // The host answers with a new object on every render, so only its parts say whether something changed.
    const { editor, request, mode, agent, files, sessionAuthoring, opened, findPart, preparedWish } = active ?? {};
    React.useLayoutEffect(() => { slot.set(active && screen && lifetime ? { editing: { active, screen, lifetime, title, compact }, pending: null } : pending ? { editing: null, pending } : null); },
        [editor, request, mode, agent, files, sessionAuthoring, opened, findPart, preparedWish, compact, lifetime, pending?.kind, pending?.mode, screen, slot, title]);
    React.useLayoutEffect(() => { report(mode ?? null); }, [mode, report]);
    React.useLayoutEffect(() => () => { slot.set(null); report(null); }, [report, slot]);
    return null;
}

/** Under the Browser's own row; on a phone it takes that row's place and keeps the address. */
export function PageEditorChrome({ slot, address }: Readonly<{ slot: PageEditorSlot; address: React.ReactNode }>) {
    const editing = useEditing(slot);
    return editing ? <Chrome key={editing.active.request.environmentId} {...editing} address={address} /> : null;
}

function Chrome({ active, screen, lifetime, title, compact, address }: Editing & Readonly<{ address: React.ReactNode }>) {
    const { editor, request, mode, close } = active;
    const { projectSourceId, environmentId } = request;
    const { serverId } = lifetime.scope;
    const router = useRouter();
    const openApproval = (approvalId: string) => router.pushRetainingCurrent(buildApprovalHref(approvalId, serverId));
    /** A saved comparison opens its start once the Environment has it. */
    const [comparison, setComparison] = React.useState<Readonly<{ key: string; revision: number; share: number }> | null>(null);
    const path = readPath(request.address);
    const openFlag = (key: string) => router.pushRetainingCurrent(buildDeploymentInsightsHref({ serverId, projectSourceId, environmentId }, deploymentInsightsPath({ id: environmentId, projectSourceId }, 'flags', key)));
    const back = () => { close(); if (mode === 'look' && request.key) openFlag(request.key); };
    // One bar on a phone: this one. Every Back, the system's too, leaves the editor before it leaves the page.
    const ownsBar = useRetainedPresentationSlotVisible() && compact;
    const alone = useProjectPageBack(ownsBar, back, 'bar') && ownsBar;
    // It reaches to the screen's edges: the Project's own bars and the Side Chat button step aside with that bar.
    useClaimPhoneBottomForPageBar(ownsBar);
    useSideChatLauncherAway(alone);
    const above = useChromeSafeAreaInsets().top;
    useNativeBackLayerBackHandler(ownsBar, () => { back(); return true; });
    const top = alone && above > 0 ? <View style={[styles.edge, { height: above }]} /> : null;
    if (mode === 'look') return request.look ? <>{top}<PageLookBar editor={editor} look={request.look} phone={compact} address={address} onBack={back} /></> : null;
    const publish = () => void openPagePublish({
        editor, path, address: request.address, name: title?.trim() || path, flag: false,
        pictures: Promise.all([editor.picture('today'), editor.picture(editor.activeVersionId)]).then(([today, next]) => ({ today, next }), () => ({ today: null, next: null })),
        publish: editor.publish, onOpenApproval: openApproval, onStartTest: setComparison,
        onCheckAddress: () => router.pushRetainingCurrent(deploymentEnvironmentRoute({ serverId, projectSourceId, environmentId, tab: 'domains' })),
        onPublished: openFlag,
    });
    return <>
        {top}
        {compact ? <PageEditorPhoneBar editor={editor} mode={mode} address={address} onPublish={publish} onClose={close} />
            : <PageEditorRow editor={editor} mode={mode} onPublish={publish} onClose={close} />}
        {comparison ? <StartComparison lifetime={lifetime} projectSourceId={projectSourceId} environmentId={environmentId} pageAddress={request.address} comparison={comparison} onOpenApproval={openApproval} onSettled={() => setComparison(null)} /> : null}
    </>;
}

const DEMAND = Object.freeze({ mounted: true, visible: true, focused: true });

/** "Compare it with today's page" goes on to the ordinary start of a test: its shares, its length and what decides. */
function StartComparison({ lifetime, projectSourceId, environmentId, pageAddress, comparison, onOpenApproval, onSettled }: Readonly<{
    lifetime: ServerAccountScopeLifetime; projectSourceId: string; environmentId: string; pageAddress: string;
    comparison: Readonly<{ key: string; revision: number; share: number }>;
    onOpenApproval: (approvalId: string) => void;
    onSettled: () => void;
}>) {
    const { items } = useDeploymentChanges(lifetime, { projectSourceId }, DEMAND);
    const actions = useDeploymentVersionActions(lifetime, projectSourceId);
    const router = useRouter();
    const change = items.find((candidate) => candidate.key === comparison.key);
    const version = change?.environments.find((candidate) => candidate.environmentId === environmentId && candidate.revision >= comparison.revision);
    const open = useEventCallback(async () => {
        if (!change || !version) return;
        const [today, ...others] = version.choices;
        const each = Math.floor(comparison.share / Math.max(1, others.length));
        const shares = today ? [{ versionId: today.id, percent: 100 - each * others.length }, ...others.map((choice) => ({ versionId: choice.id, percent: each }))] : undefined;
        await openTestStart({ change, version, actions, counted: true, pageAddress, shares, onOpenApproval,
            onTurnOnInsights: () => router.pushRetainingCurrent(buildDeploymentInsightsHref({ serverId: lifetime.scope.serverId, projectSourceId, environmentId },
                deploymentInsightsPath({ id: environmentId, projectSourceId }, 'enable'))),
            numberSource: { lifetime, projectSourceId, demand: DEMAND } });
        onSettled();
    });
    const found = version !== undefined;
    React.useEffect(() => { if (found) void open(); }, [found, open]);
    return null;
}

/** Over the page: the pressed part, the words to an agent, and why a page can't be changed here. */
export function PageEditorOverPage({ slot }: Readonly<{ slot: PageEditorSlot }>) {
    const shown = useShown(slot);
    if (shown?.pending) return <PageEditorNotReady kind={shown.pending.kind} openManaged={shown.pending.openManaged} onClose={shown.pending.close} />;
    return shown?.editing ? <OverPage {...shown.editing} /> : null;
}

function OverPage({ active, screen, lifetime, compact }: Editing) {
    const { editor, sessionAuthoring, close, opened } = active;
    const { blocked, availability } = editor;
    const [answered, setAnswered] = React.useState<typeof blocked>(null);
    return <>
        {sessionAuthoring ? <PageEditorNewSessionAuthoring {...sessionAuthoring} /> : null}
        {availability.kind !== 'ready' ? <PageEditorNotReady kind={availability.kind} openManaged={editor.openManaged} onClose={close} />
            : active.mode === 'look' ? null : compact || active.mode === 'count' ? <PageEditorStage screen={screen} say={null} counted={active.mode === 'count' ? active.counted : undefined} /> : <StageWithWords active={active} screen={screen} lifetime={lifetime} />}
        {blocked && blocked !== answered ? (
            // Another round keeps this version as it is, so nothing is taken out of it.
            active.mode === 'look' || active.preparedWish !== null ? <PageEditorPolicy block={blocked} onClose={() => setAnswered(blocked)} /> : <PageEditorPolicy block={blocked} onClose={close} onTakeOut={() => { editor.takeOutBlocked(); setAnswered(blocked); }}
                onAsk={(wish) => { screen.setWish(wish); setAnswered(blocked); }} />
        ) : null}
        <OpeningFailed result={opened} serverId={lifetime.scope.serverId} />
    </>;
}

type Words = Pick<Editing, 'active' | 'screen' | 'lifetime'>;

function useSay({ active, lifetime }: Words): PageEditorSayControl | null {
    const { editor, request, mode, agent, files, stop } = active;
    const router = useRouter();
    const sessionId = editor.agentTurn?.sessionId;
    if (mode !== 'change') return null;
    return {
        agentId: agent?.agentId ?? null, agentName: agent?.agentName ?? '',
        files,
        send: async (text) => {
            try { await editor.say(text); return true; } catch (error) {
                presentSayFailure(error);
                return false;
            }
        },
        stop: stop && sessionId ? () => { void stop().catch(() => {}); } : null,
        buildInCode: ({ wish, pageAddress }) => router.pushRetainingCurrent(buildNewFlagStartHref(lifetime, request, { pageAddress: pageAddress ?? request.address, wish: wish ?? '' })),
    };
}

/** Why nothing was sent, in one window: New Session may have said it already. */
export function presentSayFailure(error: unknown) {
    if (!(error instanceof PageEditorSessionError)) { void Modal.alert(t('pageEditor.notSent'), t('pageEditor.notSentBody')); return; }
    if (error.personTold) return;
    alertActionExecutionFailure(error.failure ?? { ok: false, errorCode: error.code, error: error.code }, {
        title: t('pageEditor.notSent'), fallbackMessage: t(error.code === 'page_unavailable' ? 'pageEditor.pageNotOpen' : 'pageEditor.notSentBody'), closedCodesOnly: true,
    });
}

function StageWithWords(words: Words) {
    return <PageEditorStage screen={words.screen} say={useSay(words)} />;
}

/** What was saved could not be opened again: said once, and the page is there to start anew. */
function OpeningFailed({ result, serverId }: Readonly<{ result: PageEditorOperationResult | null; serverId: string }>) {
    const router = useRouter();
    const present = useEventCallback(() => { if (result) presentResult(result, (approvalId) => router.pushRetainingCurrent(buildApprovalHref(approvalId, serverId))); });
    const failed = result !== null && result.kind !== 'ok';
    React.useEffect(() => { if (failed) present(); }, [failed, present]);
    return null;
}

/** Beside the page on a computer. */
export function PageEditorSide({ slot }: Readonly<{ slot: PageEditorSlot }>) {
    const editing = useEditing(slot);
    return editing && !editing.compact && editing.active.mode !== 'look' && editing.active.editor.availability.kind === 'ready' ? <View style={styles.side}><Panel {...editing} /></View> : null;
}

/** Below the page on a phone: the words and the versions, with the pressed part, the changes and the code in a sheet over them. */
export function PageEditorBelow({ slot }: Readonly<{ slot: PageEditorSlot }>) {
    const editing = useEditing(slot);
    const below = useChromeSafeAreaInsets().bottom;
    if (!editing || !editing.compact || editing.active.editor.availability.kind !== 'ready') return null;
    const { mode, editor, request } = editing.active;
    const edge = below > 0 ? <View style={[styles.edge, { height: below }]} /> : null;
    if (mode === 'look') return request.look ? <><PageLookFoot editor={editor} look={request.look} />{edge}</> : null;
    return <>
        {mode === 'count' ? null : <FootWithWords {...editing} />}
        <Panel {...editing} />
        {edge}
    </>;
}

function FootWithWords(words: Words) {
    return <PageEditorFoot screen={words.screen} say={useSay(words)} />;
}

function Panel({ active, screen, lifetime, compact }: Editing) {
    const router = useRouter();
    if (active.mode !== 'count') return <PageEditorPanel screen={screen} phone={compact} serverId={lifetime.scope.serverId} />;
    return (
        <PageEventPanel key={JSON.stringify(active.request.event)} screen={screen} phone={compact} path={readPath(active.request.address)} address={active.request.address} counted={active.counted} event={active.request.event} onFind={active.findPart}
            onCheckAddress={() => router.pushRetainingCurrent(deploymentEnvironmentRoute({ serverId: lifetime.scope.serverId, projectSourceId: active.request.projectSourceId, environmentId: active.request.environmentId, tab: 'domains' }))}
            onCancel={active.close} onPublish={async (name) => { const result = await active.publishEvent(name); if (result.kind === 'ok') active.close(); return result; }} />
    );
}

function presentResult(result: PageEditorOperationResult, onOpenApproval: (approvalId: string) => void) {
    if (result.kind === 'ok') return;
    if (result.kind === 'approvalNeeded') onOpenApproval(result.approvalId);
    else {
        const words = presentPageEditorOperationFailure(result);
        if (words) void Modal.alert(t('pageEditor.notDone'), words);
    }
}

function readPath(address: string): string {
    try { return new URL(address).pathname; } catch { return address; }
}

const styles = StyleSheet.create((theme) => ({
    /** Behind the phone's own clock and battery, and its home bar. */
    edge: { backgroundColor: theme.colors.surface.base },
    side: { position: 'absolute', top: 0, right: 0, bottom: 0, flexDirection: 'row' },
}));
