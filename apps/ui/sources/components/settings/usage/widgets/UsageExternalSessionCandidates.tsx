import * as React from 'react';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { HAPPIER_PAGE_METRICS, HappierList, HappierListItem, HappierListSection } from '@happier-dev/plugin-ui/presentation';
import { projectActionResultForCurrentUiCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { matchesUsageSourceAccountingScope, type UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { resolveExternalSessionBrowseTargetForQualifiedSource } from '@/components/sessions/external/browse/resolveExternalSessionBrowseSourceOptions';
import { useExternalSessionBrowseCandidates, readExternalSessionBrowseCandidateKey, readExternalSessionBrowseCandidatePath,
    type ExternalSessionBrowseCandidate } from '@/components/sessions/external/browse/useExternalSessionBrowseCandidates';
import { resolveExternalSessionBrowseCandidateIdentityPresentation } from '@/components/sessions/presentation/externalSessionIdentityPresentation';
import { UsageAgentMark, UsageShowAllRows, leadingUsageRows, usageAgentTitle, useUsagePluginTheme } from './usageBodyKit';
import { cancelExternalSessionCandidateOpen, openExternalSessionCandidate, type ExternalSessionCandidateOpenState } from '@/components/sessions/external/browse/openExternalSessionCandidate';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { useChosenUsageMachines, useUsageSourcesController } from './useUsageSources';
import { useUsageOpenView } from '../usageDrill';
import { useCurrentUiContextCommandBridge, useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';

/**
 * A page that lists several Sources asks for browsing once: each Source registers while it waits for an
 * explicit browse, and one request opens every waiting Source in the page's own scope. A Source whose
 * root or consent changes later waits again, so the request never reaches a scope the user did not see.
 */
type OutsideBrowseRequest = Readonly<{ revision: number; callerContext?: ActionExecutorContext }>;
type OutsideBrowseRequests = Readonly<{ request: OutsideBrowseRequest; register: (key: string) => () => void;
    /** A Source that may wait for Browse once its Agent projection answers: the page holds the button's row meanwhile. */
    expect: (key: string) => () => void }>;
const OutsideBrowseContext = React.createContext<OutsideBrowseRequests | null>(null);

/** Vendor-backed candidate titles require consent or an explicit browse; linking never enables capture. */
export const UsageExternalSessionCandidates = React.memo(function UsageExternalSessionCandidates(props: Readonly<{
    source: UsageSourceV1;
    lifetime: ServerAccountScopeLifetime;
    online: boolean;
    agentIds?: readonly string[];
    testID: string;
    visible?: boolean;
    /** The Machine's home folder, so a session's project reads "~/code/app". */
    homeDir?: string;
    /**
     * Outside Sources (Work), history that arrived through consent is one counted row that opens Sources, which alone
     * draws those rows, so the list is never drawn twice (USAGE-VISUAL-82 #6). A list asked for with Browse here
     * still opens whole where it was asked for.
     */
    summary?: boolean;
    children?: (candidates: React.ReactNode) => React.ReactNode;
}>) {
    const presentationActiveSignal = useLayoutPresentationSignal();
    const commandBridge = useCurrentUiContextCommandBridge();
    const projected = useDaemonMergedProjectionInputs({ machineId: props.source.machineId,
        serverId: props.lifetime.scope.serverId, enabled: props.online && props.lifetime.isCurrent(),
        sections: DAEMON_AGENT_CATALOG_SECTIONS });
    const target = React.useMemo(() => {
        const resolved = projected.phase === 'ready' && props.source.externalSessionSource
            ? resolveExternalSessionBrowseTargetForQualifiedSource({ agent: props.source.agent,
                source: props.source.externalSessionSource, projection: projected.inputs?.pluginProjectionV2 }) : null;
        return resolved && (!props.agentIds?.length
            || props.agentIds.some(agentId => areSameAgentRoutingIdentity(agentId, resolved.agentId))) ? resolved : null;
    }, [projected.phase, projected.inputs, props.source.agent, props.source.externalSessionSource, props.agentIds]);
    // This mounted request is not capture consent. Its scope changes during render,
    // so a new root or consent transition cannot display the previous history.
    const browseScope = React.useMemo(() => ({ target, sourceId: props.source.sourceId,
        machineId: props.source.machineId, lifetime: props.lifetime }), [target, props.source.sourceId,
        props.source.machineId, props.source.root.kind, props.source.root.path, props.source.consent, props.lifetime]);
    const [browseIntent, setBrowseIntent] = React.useState<Readonly<{ scope: typeof browseScope; callerContext?: ActionExecutorContext }> | null>(null);
    const historyAllowed = props.source.consent === 'enabled' || browseIntent?.scope === browseScope;
    const pageBrowse = React.useContext(OutsideBrowseContext);
    const awaitingBrowse = !!target && !historyAllowed && props.online;
    const pageRegister = pageBrowse?.register;
    const registryKey = `${props.source.machineId}:${props.source.sourceId}`;
    React.useEffect(() => awaitingBrowse ? pageRegister?.(registryKey) : undefined, [awaitingBrowse, pageRegister, registryKey]);
    // Before the paint: a Source whose browse target is still being read may wait for Browse, so the page holds the
    // button's row from its first frame instead of the button pushing the sources down when the projection answers (R142).
    const mayAwaitBrowse = !!props.source.externalSessionSource && !historyAllowed && props.online
        && (projected.phase === 'idle' || projected.phase === 'loading');
    const pageExpect = pageBrowse?.expect;
    React.useLayoutEffect(() => mayAwaitBrowse ? pageExpect?.(registryKey) : undefined, [mayAwaitBrowse, pageExpect, registryKey]);
    const handledRequest = React.useRef(pageBrowse?.request);
    const pageRequest = pageBrowse?.request;
    React.useEffect(() => {
        if (pageRequest === handledRequest.current) return;
        handledRequest.current = pageRequest;
        if (awaitingBrowse && props.lifetime.isCurrent()) setBrowseIntent({ scope: browseScope, callerContext: pageRequest?.callerContext });
    }, [pageRequest]);
    const listing = useExternalSessionBrowseCandidates({ machineId: props.source.machineId,
        serverId: props.lifetime.scope.serverId, providerId: target?.agentId ?? null, source: target?.source ?? null,
        accountLifetime: props.lifetime, callerContext: browseIntent?.scope === browseScope ? browseIntent.callerContext : undefined,
        enabled: !!target && historyAllowed && props.online && props.lifetime.isCurrent() });
    const state = React.useRef<ExternalSessionCandidateOpenState>({ requestToken: 0, linkingCandidateKey: null });
    const [linking, setLinking] = React.useState<string | null>(null);
    const current = React.useRef({ target, browseScope, historyAllowed });
    current.current = { target, browseScope, historyAllowed };
    React.useEffect(() => {
        // Presentation only starts and stops this work: a subscription, so a show/hide renders nothing here.
        const start = (): (() => void) | void => {
            cancelExternalSessionCandidateOpen(state.current);
            setLinking(null);
            return () => { cancelExternalSessionCandidateOpen(state.current); };
        };
        let current = presentationActiveSignal.get();
        let stop = start();
        const unsubscribe = presentationActiveSignal.subscribe(() => {
            if (presentationActiveSignal.get() === current) return;
            current = presentationActiveSignal.get();
            stop?.();
            stop = start();
        });
        return () => { unsubscribe(); stop?.(); };
    }, [browseScope, historyAllowed, presentationActiveSignal]);
    const router = useRouter();
    const openSources = useUsageOpenView('sources');
    const theme = useUsagePluginTheme();
    const visible = props.visible !== false && !!target && props.lifetime.isCurrent();
    const outside = React.useMemo(
        () => (visible && historyAllowed ? listing.candidates.filter(candidate => !candidate.linkedSessionId) : []),
        [visible, historyAllowed, listing.candidates],
    );
    const hasNext = visible && historyAllowed && listing.nextCursor !== null;
    const canContinue = listing.candidatesAuthoritative && props.online && linking === null;
    const commands = useCurrentUiContextLocalCommands([
        ...(visible && !historyAllowed && !pageBrowse && props.online ? [{ key: 'browse', title: t('externalSessions.browseTitle'),
            invoke: (_input: PluginUiJsonValueV1 | undefined, context: ActionExecutorContext) => {
                if (current.current.browseScope !== browseScope || !props.lifetime.isCurrent()) return false;
                setBrowseIntent({ scope: browseScope, callerContext: context });
            } }] : []),
        ...(listing.candidatesAuthoritative && props.online && target ? outside.map(candidate => ({ key: `continue:${readExternalSessionBrowseCandidateKey(candidate)}`,
            title: `${t('usage.board.sources.continueInHappier')}: ${candidate.title ?? candidate.remoteSessionId}`,
            invoke: async (_input: PluginUiJsonValueV1 | undefined, context: ActionExecutorContext) => {
                const outcome = await openExternalSessionCandidate({ candidate, agentId: target.agentId,
                    source: target.source, actionsAllowed: listing.candidatesAuthoritative, offline: !props.online,
                    isSelectionCurrent: () => current.current.browseScope === browseScope && current.current.historyAllowed && props.lifetime.isCurrent(),
                    accountCurrentness: props.lifetime, actionContext: context, commandBridge,
                    resolveCurrentTarget: () => props.lifetime.isCurrent() ? { machineId: props.source.machineId,
                        serverId: props.lifetime.scope.serverId, accountId: props.lifetime.scope.accountId } : null,
                    state: state.current, onLinkingChange: setLinking,
                    openSession: sessionId => { router.push(buildScopedSessionRouteHref({ sessionId,
                        serverId: props.lifetime.scope.serverId }) as Parameters<typeof router.push>[0]); },
                });
                if (typeof outcome === 'object') return projectActionResultForCurrentUiCommand(outcome);
                return outcome === 'opened' ? { ok: true as const } : { ok: false as const, code: 'unavailable' as const };
            } })) : []),
        ...(hasNext && !listing.loadingMore ? [{ key: 'next',
            title: `${t('externalSessions.settingsTitle')}: ${t('common.next')}`,
            invoke: async (_input: PluginUiJsonValueV1 | undefined, context: ActionExecutorContext) => {
                const page = await listing.loadMore(context);
                return page.ok
                    ? { ok: true as const, result: page.value }
                    : { ok: false as const, code: page.code, errorCode: page.code };
            } }] : []),
    ], { contextKey: JSON.stringify([props.source.machineId, props.source.sourceId, props.source.root, props.source.consent]) });
    // The page's explicit Browse still reaches offscreen Sources; only their drawn controls defer.
    const render = (candidates: React.ReactNode) => props.children ? props.children(candidates) : candidates;
    if (!visible) return render(null);
    if (!historyAllowed) return render(pageBrowse ? null : <View style={styles.action}><RoundButton size="small" display="secondary"
        title={t('externalSessions.browseTitle')} testID={`${props.testID}.browse`} disabled={!props.online}
        onPress={() => { void commands.invoke('browse'); }} /></View>);
    const failure = listing.error ? <SurfaceStateCard testID={`${props.testID}.error`} kind="error" size="line"
        accessibilitySemantics="alert" title={t('externalSessions.browseErrorTitle')} reason={listing.error}
        action={{ label: t('common.retry'), testID: `${props.testID}.retry`,
            onPress: hasNext ? () => commands.invoke('next') : listing.reload }} /> : null;
    if (!outside.length && !hasNext) return render(failure);
    const browsedHere = browseIntent?.scope === browseScope;
    if (props.summary && !browsedHere && outside.length > 0) return render(<><HappierList accessibilityLabel={t('externalSessions.settingsTitle')}>
        <HappierListItem theme={theme} testID={`${props.testID}.summary`} density="compact" title={usageAgentTitle(target!.agentId)}
            detail={t('usage.board.work.outsideCount', { count: outside.length })}
            icon={<UsageAgentMark agentId={target!.agentId} serverId={props.lifetime.scope.serverId} />}
            accessibilityLabel={`${usageAgentTitle(target!.agentId)}: ${t('usage.board.work.outsideCount', { count: outside.length })}`}
            onPress={openSources} />
    </HappierList>{failure}</>);
    return render(<><UsageOutsideCandidateList candidates={outside} agentId={target!.agentId} serverId={props.lifetime.scope.serverId}
        homeDir={props.homeDir} hasMore={hasNext && !failure} loadingMore={listing.loadingMore} linking={linking}
        canContinue={canContinue} openOnArrival={browsedHere} testID={props.testID}
        onContinue={key => { void commands.invoke(`continue:${key}`); }} onMore={() => { void commands.invoke('next'); }} />{failure}</>);
});

/**
 * Outside sessions under their Source: a titled, counted section of rows (Agent mark, the session's title or
 * its first date and folder, when and how long, Continue at the row's end). History that arrived through consent leads
 * with its most recent rows and keeps the rest one Show all away, so it never pushes the page's other cards away
 * (USAGE-VISUAL-80B B1, 81 R8); a list the person asked for with Browse opens whole as it arrives.
 */
const UsageOutsideCandidateList = React.memo(function UsageOutsideCandidateList(props: Readonly<{
    candidates: readonly ExternalSessionBrowseCandidate[];
    agentId: string;
    serverId: string;
    homeDir?: string;
    hasMore: boolean;
    loadingMore: boolean;
    linking: string | null;
    canContinue: boolean;
    openOnArrival: boolean;
    testID: string;
    onContinue: (key: string) => void;
    onMore: () => void;
}>) {
    const theme = useUsagePluginTheme();
    const [toggled, setToggled] = React.useState<boolean | null>(null);
    const open = toggled ?? props.openOnArrival;
    // A short list leads with its most recent rows; the rest is one Show all away (81 R8), as every led Usage list.
    const { candidates, sharedPath } = React.useMemo(() => {
        const sorted = [...props.candidates].sort((a, b) =>
            (b.sourceDates?.createdAtMs ?? b.updatedAtMs) - (a.sourceDates?.createdAtMs ?? a.updatedAtMs));
        const firstPath = sorted[0] && readExternalSessionBrowseCandidatePath(sorted[0]);
        const samePath = Boolean(firstPath && sorted.every(candidate => readExternalSessionBrowseCandidatePath(candidate) === firstPath));
        return { candidates: sorted, sharedPath: samePath };
    }, [props.candidates]);
    const { rows, hidden } = leadingUsageRows(candidates, open);
    const title = t('externalSessions.settingsTitle');
    return <View testID={props.testID} style={styles.list}>
        {rows.length > 0 ? <HappierList accessibilityLabel={title}>
            <HappierListSection title={title}>
                {rows.map((candidate, index) => {
                    const key = readExternalSessionBrowseCandidateKey(candidate);
                    const identity = resolveExternalSessionBrowseCandidateIdentityPresentation({ remoteSessionId: candidate.remoteSessionId,
                        title: candidate.title, path: readExternalSessionBrowseCandidatePath(candidate), homeDir: props.homeDir,
                        firstActivityAtMs: candidate.sourceDates?.createdAtMs });
                    const subtitle = [candidate.messageCount ? t('externalSessions.browseContentMessageCount', { count: candidate.messageCount }) : null,
                        sharedPath && index > 0 ? null : identity.secondaryLabel].filter(Boolean).join(' · ');
                    return <HappierListItem key={key} theme={theme} testID={`${props.testID}.row.${key}`} density="compact"
                        title={identity.title} titleNumberOfLines={1} subtitle={subtitle || undefined} subtitleNumberOfLines={1}
                        icon={<UsageAgentMark agentId={props.agentId} serverId={props.serverId} />} accessoryOutsidePressable accessoryWraps
                        // The section says these are outside sessions, so the row's action is one word; its name says the rest.
                        accessory={<RoundButton size="small" display="inverted" title={t('common.continue')}
                            accessibilityLabel={`${t('usage.board.sources.continueInHappier')}: ${identity.title}`}
                            testID={`${props.testID}.continue.${key}`} loading={props.linking === key} disabled={!props.canContinue}
                            onPress={() => props.onContinue(key)} />} />;
                })}
            </HappierListSection>
        </HappierList> : null}
        <UsageShowAllRows label={title} total={props.candidates.length} hidden={hidden} expanded={toggled === true}
            onToggle={() => setToggled(!open)} testID={`${props.testID}.more`} />
        {hidden === 0 && props.hasMore ? <View style={styles.action}><RoundButton size="small" display="inverted" title={t('common.next')}
            loading={props.loadingMore} onPress={props.onMore} /></View> : null}
    </View>;
});

const OutsideMachine = React.memo(function OutsideMachine(props: Readonly<{ machineId: string; online: boolean; lifetime: ServerAccountScopeLifetime;
    query: UsageQuery; homeDir?: string; testID: string }>) {
    const { snapshot } = useUsageSourcesController({
        machineId: props.machineId,
        lifetime: props.lifetime,
        discoverWhileOnline: props.online,
    });
    const matchingSources = React.useMemo(
        () => snapshot.sources.filter(source => source.externalSessionSource && matchesUsageSourceAccountingScope(source, props.query.sources)),
        [snapshot.sources, props.query.sources],
    );
    return <View>
        {snapshot.dismissalReadWarning ? <SurfaceFreshnessLine testID={`${props.testID}.dismissalReadWarning`} tone="warning"
            reason={t('usage.board.sources.dismissalsUnreadable')} /> : null}
        {matchingSources.map(source => <UsageExternalSessionCandidates key={source.sourceId} source={source} online={props.online}
            agentIds={props.query.agents} lifetime={props.lifetime} homeDir={props.homeDir} summary testID={`${props.testID}.${source.sourceId}`} />)}
    </View>;
});

/** The same admitted Source/candidate owners as Sources, restricted to the Work query's scope. */
export function UsageOutsideSessions(props: Readonly<{ serverId: string; query: UsageQuery; testID: string }>) {
    const scope = useActiveServerAccountScope();
    const lifetime = React.useMemo(() => {
        const captured = captureActiveServerAccountScopeLifetime();
        return captured?.scope.serverId === props.serverId ? captured : null;
    }, [scope?.serverId, scope?.accountId, props.serverId]);
    const { machines, nowMs } = useChosenUsageMachines(lifetime?.scope ?? null, props.query.machines);
    // These filters require accounting/session evidence candidates cannot establish; never broaden them.
    if (!lifetime || props.query.session !== null
        || props.query.projects.length || props.query.workspaceIds.length || props.query.modelIds.length || props.query.backendModes.length) return null;
    return <OutsideBrowsePage testID={props.testID}>{machines.map(machine =>
        <OutsideMachine key={machine.id} machineId={machine.id} online={lifetime.isCurrent() && isMachineSelectableForFleet(lifetime.scope, machine, nowMs)} lifetime={lifetime}
            query={props.query} homeDir={machine.metadata?.homeDir} testID={`${props.testID}.${machine.id}`} />)}</OutsideBrowsePage>;
}

export function OutsideBrowsePage(props: Readonly<{ testID: string; children: React.ReactNode }>) {
    const [waiting, setWaiting] = React.useState<ReadonlySet<string>>(() => new Set());
    const [expected, setExpected] = React.useState<ReadonlySet<string>>(() => new Set());
    const [request, setRequest] = React.useState<OutsideBrowseRequest>({ revision: 0 });
    const register = React.useCallback((key: string) => {
        setWaiting(previous => new Set(previous).add(key));
        return () => setWaiting(previous => { const next = new Set(previous); next.delete(key); return next; });
    }, []);
    const expect = React.useCallback((key: string) => {
        setExpected(previous => new Set(previous).add(key));
        return () => setExpected(previous => { const next = new Set(previous); next.delete(key); return next; });
    }, []);
    const requests = React.useMemo(() => ({ request, register, expect }), [request, register, expect]);
    const commands = useCurrentUiContextLocalCommands(waiting.size > 0 ? [{ key: 'browse',
        title: t('externalSessions.browseTitle'), invoke: (_input, context) => setRequest(previous => ({ revision: previous.revision + 1,
            callerContext: context })) }] : []);
    return <View testID={props.testID}>
        {/* While a Source may still wait for Browse the row already shows its button, disabled until a Source can use it:
            the slot is visibly occupied from the first paint, never a blank band (VISUAL-344 N6). It keeps the section's
            row gap from what follows (D16). */}
        {waiting.size > 0 || expected.size > 0 ? <View testID={`${props.testID}.browseRow`} style={[styles.action, styles.browseRow]}>
            <RoundButton size="small" display="secondary" disabled={waiting.size === 0} disabledReason={t('common.loading')}
                title={t('externalSessions.browseTitle')} testID={`${props.testID}.browse`}
                onPress={() => { void commands.invoke('browse'); }} />
        </View> : null}
        <OutsideBrowseContext.Provider value={requests}>{props.children}</OutsideBrowseContext.Provider>
    </View>;
}

const styles = StyleSheet.create(theme => ({ action: { alignSelf: 'flex-start', minHeight: HAPPIER_PAGE_METRICS.smallControlHeightPx },
    browseRow: { marginBottom: theme.space.s12 },
    list: { marginTop: theme.space.s4 } }));
