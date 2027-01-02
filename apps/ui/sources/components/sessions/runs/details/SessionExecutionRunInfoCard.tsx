import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readSessionModelRefProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { formatRunDiscussionOriginLabel } from '@/components/sessions/agents/presentation/useSessionAgentRowOriginLabels';
import {
    type RunSetupWait,
    resolveExecutionRunStatusPresentation,
    type SessionAgentActivityAttentionPresentation,
} from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { readExecutionRunModelId, resolveExecutionRunSelectionParts, resolveRunAnsweringEngine, resolveRunNativeModelLabel, type RunNativeModelCatalog, type RunSessionModels } from '@/components/sessions/runs/resolveExecutionRunSelectionLabel';
import { useExecutionRunSourceLabel } from '@/components/sessions/runs/useExecutionRunSourceLabel';
import { useProviderSettingsForServer } from '@/providers/hooks/useProviderSettings';
import type { ExecutionRunFolder } from '@/components/sessions/runs/details/useExecutionRunFolder';
import { ExecutionRunActionsMenu, type ExecutionRunMenuFact } from '@/components/sessions/runs/details/ExecutionRunActionsMenu';
import { DetailsTabHeader, type DetailsTabHeaderMetaFact } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { HEADER_BAND_SUBTITLE_TEXT } from '@/components/ui/layout/headerBand';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import type { AgentType } from '@/sync/domains/models/modelOptions';
import { getPermissionModeLabelForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { t } from '@/text';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { resolveAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

const RUN_CLOCK_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    hour: 'numeric',
    minute: '2-digit',
});


const stylesheet = StyleSheet.create((theme) => ({
    live: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        minWidth: 0,
    },
    elapsed: {
        ...Typography.default(),
        ...HEADER_BAND_SUBTITLE_TEXT,
        color: theme.colors.text.secondary,
        fontVariant: ['tabular-nums'],
    },
}));

function resolveAgentId(run: ExecutionRunPublicState): string | null {
    if (!run.backendTarget) return null;
    try {
        return readBackendTargetRefV2(run.backendTarget).backendId;
    } catch {
        return null;
    }
}

/** The permission mode in the agent's own words ("Read-only"), never the wire token. */
function resolvePermissionLabel(run: ExecutionRunPublicState, agentId: string | null): string | null {
    const raw = typeof run.permissionMode === 'string' ? run.permissionMode.trim() : '';
    if (!raw) return null;
    const mode = (parsePermissionIntentAlias(raw) ?? raw) as PermissionMode;
    if (agentId) {
        const label = getPermissionModeLabelForAgentType(agentId as AgentType, mode);
        if (label && label !== mode) return label;
    }
    if (mode === 'read-only') return t('executionRuns.newRun.permissionModes.readOnly');
    if (mode === 'default') return t('executionRuns.newRun.permissionModes.default');
    return mode;
}

/** Where the Run came from, in words — a conversation's title, another Session, a tool — never an id. */
function resolveLaunchOriginLabel(run: ExecutionRunPublicState, hostSessionId: string | null, originTitle: string | null): string | null {
    const origin = run.launchOrigin;
    if (!origin) return null;
    if (origin.kind === 'discussion') return formatRunDiscussionOriginLabel(originTitle);
    if (origin.kind === 'session') {
        if (origin.sessionId === hostSessionId) return null;
        return t('executionRuns.details.launchOrigin.crossSession', { sessionId: origin.sessionId });
    }
    if (origin.source === 'cli') return t('executionRuns.details.launchOrigin.externalCli');
    if (origin.source === 'mcp') return t('executionRuns.details.launchOrigin.externalMcp');
    if (origin.source === 'action') return null;
    return t('executionRuns.details.launchOrigin.externalUnknown');
}

/** The Agent's own sign-in as the host records it when no account, pool or saved sign-in was used (`describeStartedSignIn`). */
const COMPUTER_SIGN_IN = 'This computer’s own sign-in';
const STARTER_SIGN_IN = 'Your own sign-in on this computer';

/**
 * What a helper runs through, in the Session details' words: the viewer's own name for the account, pool or connection,
 * the Agent's own sign-in on its computer, or else the host's label, which carries no name. Older Runs recorded nothing.
 */
function resolveSignInLabel(signIn: ExecutionRunPublicState['signIn'], names: Readonly<{
    source: string | null; agent: string | null; starter: string | null; computer: string | null;
}>): string | null {
    if (!signIn?.length) return null;
    if (names.source) return names.source;
    const label = signIn.map(entry => entry.label).join(' · ');
    if (label !== COMPUTER_SIGN_IN && label !== STARTER_SIGN_IN) return label;
    // The host says "your" to whoever started the Run; anybody else reads that person's name.
    const whose = (label === STARTER_SIGN_IN ? names.starter : null) ?? names.agent;
    if (!whose) return null;
    return names.computer ? t('session.collaboration.discussion.controls.startOwnSignIn', { agent: whose, computer: names.computer })
        : t('connectedServices.purposeTargets.ownSignIn', { agent: whose });
}

const NO_STARTER_SCOPE = Object.freeze({ serverId: '', accountId: '' });

function useRunStarterName(accountId: string | undefined, serverId: string | null | undefined) {
    const { binding } = useServerCredentialAccountScopeBinding(accountId ? serverId : null);
    const starterAccountId = binding && binding.scope.accountId !== accountId ? accountId : undefined;
    const accountIds = React.useMemo(() => starterAccountId ? [starterAccountId] : [], [starterAccountId]);
    const people = useDiscussionParticipantProfiles({
        scope: binding?.scope ?? NO_STARTER_SCOPE,
        roster: null,
        accountIds,
        enabled: starterAccountId !== undefined,
        accountLifetime: binding,
    });
    if (!starterAccountId) return null;
    const actor = people.accounts.get(starterAccountId);
    return actor ? resolveAccountActorName(actor, false)
        : t('sessionsList.library.starter.other_account');
}

function formatElapsed(totalSeconds: number): string {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const seconds = safe % 60;
    const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
    const ss = String(seconds).padStart(2, '0');
    return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatClockTime(ms: number): string {
    return formatWithCachedDateTimeFormatter(ms, undefined, RUN_CLOCK_TIME_OPTIONS);
}

/** The running time, ticking in its own leaf so the header around it never re-renders per second. */
const RunElapsed = React.memo((props: Readonly<{ startedAtMs: number }>) => {
    const elapsed = useElapsedTime(props.startedAtMs);
    return <Text testID="session-run-header-elapsed" style={stylesheet.elapsed}>{formatElapsed(elapsed)}</Text>;
});

/**
 * The head of a Run page (agents lab RP1; unified-work lab `convo-C1` for the pane): the agent's
 * mark, the Run titled by what it is for, then one line of facts in words — status, how long it has
 * been running (or took), agent · model, permissions and where it came from — and ⋯ (lab MN/C1):
 * Cancel run, cancel the current response, copy the result, show it in the transcript, send it to the
 * lead Session, and the Run's details with its id last.
 */
export const SessionExecutionRunInfoCard = React.memo((props: Readonly<{
    run: ExecutionRunPublicState;
    serverId?: string | null;
    nativeModelCatalog?: RunNativeModelCatalog;
    /** The host Session's own Agent and model list, which names the model before the catalog arrives. */
    sessionModels?: RunSessionModels;
    acpCatalogSnapshot?: AcpCatalogSnapshotV1;
    hostSessionId?: string | null;
    daemonProcessLine?: string | null;
    readProcessLine?: (signal: AbortSignal) => Promise<string | null>;
    /** The title of the conversation this Run was started from, when known. */
    originTitle?: string | null;
    /** The machine the Run works on, by name. A walkthrough conversation names it beside its model (lab WT3-D3). */
    machineName?: string | null;
    machineReachable?: boolean;
    /** Where the Run's edits land, when that is not its lead's folder. */
    folder?: ExecutionRunFolder | null;
    stopAction?: Readonly<{ stopping: boolean; onStop: () => void }> | null;
    deleteAction?: Readonly<{ pending: boolean; onDelete: () => void }> | null;
    cancelResponseAction?: Readonly<{ pending: boolean; onCancel: () => void }> | null;
    /** The Run's result as text, when it has one to copy. */
    copyResultText?: string | null;
    /** Jumps the session transcript to this Run, when its place there is known. */
    onShowInTranscript?: (() => void) | null;
    /** Hands the finished result to the lead Session (⋯ → Send to …). */
    sendToSession?: Readonly<{ sessionTitle: string; onSend: (resultText: string) => void }> | null;
    /**
     * The viewer-scoped attention for a Session Run. Detached Runs use their own public attention.
     */
    attention?: SessionAgentActivityAttentionPresentation | null;
    /** The Run has not begun: its setup question waits for this person or somebody else. */
    setupWait?: RunSetupWait | null;
}>) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const starterName = useRunStarterName(props.run.startedByAccountId, props.serverId);
    const statusPresentation = resolveExecutionRunStatusPresentation(props.run, props.machineReachable, props.setupWait, props.attention);
    const { attention, running } = statusPresentation;
    const agentId = resolveAgentId(props.run);
    const originLabel = resolveLaunchOriginLabel(props.run, props.hostSessionId ?? null, props.originTitle ?? null);
    const modelId = readExecutionRunModelId(props.run);
    const agentLabel = resolveExecutionRunBackendLabel(props.run.backendTarget, props.acpCatalogSnapshot);
    const nativeModelLabel = resolveRunNativeModelLabel(props.run.backendTarget, props.nativeModelCatalog, props.run.resolvedSelection, props.sessionModels);
    const providerConnections = useProviderSettingsForServer(props.serverId ?? undefined).connections;
    const resolvedSourceLabel = useExecutionRunSourceLabel(props.run.resolvedSelection, props.serverId);
    const connectionLabel = (connectionId: string) => (
        providerConnections.find((connection) => connection.id === connectionId)?.displayName ?? null
    );
    // D9: "Inherit session · <route> · <model>" or "Chosen for this run · …" when the host recorded it.
    const selectionParts = resolveExecutionRunSelectionParts(props.run.resolvedSelection, connectionLabel, resolvedSourceLabel, nativeModelLabel, props.run.requestedConfiguration?.reasoningEffort);
    const agentAndModelParts = [agentLabel, ...(selectionParts ?? [(modelId && nativeModelLabel(modelId)) ?? modelId])].filter((part): part is string => Boolean(part));
    const connectionId = props.run.resolvedSelection?.modelSelection
        ? readSessionModelRefProviderConnectionId(props.run.resolvedSelection.modelSelection) : null;
    const sourceLabel = connectionId ? connectionLabel(connectionId) : resolvedSourceLabel;
    const signInLabel = resolveSignInLabel(props.run.signIn, {
        source: sourceLabel, agent: agentLabel, starter: starterName, computer: props.machineName ?? null });
    // In the menu the account has its own row, so the Agent's row doesn't say it again.
    const menuAgent = agentAndModelParts.filter(part => !signInLabel || part !== sourceLabel).join(' · ') || null;
    const permissionLabel = resolvePermissionLabel(props.run, agentId);
    // `> 0`, not `typeof === 'number'`: an unrecorded start or finish arrives as 0, and a time or a
    // duration made from it would be presented as though it were a fact (D-8).
    const startedAtMs = typeof props.run.startedAtMs === 'number' && props.run.startedAtMs > 0 ? props.run.startedAtMs : null;
    const finishedAtMs = typeof props.run.finishedAtMs === 'number' && props.run.finishedAtMs > 0 ? props.run.finishedAtMs : null;
    const tookSeconds = props.run.status !== 'running' && startedAtMs !== null && finishedAtMs !== null && finishedAtMs >= startedAtMs
        ? Math.round((finishedAtMs - startedAtMs) / 1000)
        : null;

    const facts = React.useMemo<readonly ExecutionRunMenuFact[]>(() => {
        const next: ExecutionRunMenuFact[] = [];
        if (menuAgent) next.push({ id: 'agent', label: t('runPage.menu.agent'), value: menuAgent });
        if (signInLabel) next.push({ id: 'account', label: t('connectedServices.authChip.popoverTitle'), value: signInLabel });
        if (props.folder) next.push({ id: 'folder', label: t('sessionPages.info.folder'), value: props.folder.path });
        if (permissionLabel) next.push({ id: 'permissions', label: t('runPage.menu.permissions'), value: permissionLabel });
        const effectiveSpeed = props.run.effectiveSpeed;
        const hasEffectiveSpeed = effectiveSpeed === 'standard' || effectiveSpeed === 'fast';
        const speed = hasEffectiveSpeed ? effectiveSpeed : props.run.requestedSpeed;
        if (speed === 'standard' || speed === 'fast') {
            next.push({
                id: 'speed',
                label: t(hasEffectiveSpeed ? 'runPage.menu.speed' : 'runPage.menu.requestedSpeed'),
                value: t(speed === 'standard' ? 'runPage.menu.speedStandard' : 'runPage.menu.speedFast'),
            });
        }
        if (props.run.runClass === 'bounded' || props.run.runClass === 'long_lived') {
            next.push({
                id: 'kind',
                label: t('runPage.menu.kind'),
                value: props.run.runClass === 'bounded' ? t('runPage.menu.finishesOnItsOwn') : t('runPage.menu.staysOpen'),
            });
        }
        if (startedAtMs !== null) {
            next.push({
                id: 'started',
                label: t('runPage.menu.started'),
                value: tookSeconds !== null
                    ? `${formatClockTime(startedAtMs)} · ${formatElapsed(tookSeconds)}`
                    : formatClockTime(startedAtMs),
            });
        }
        if (props.daemonProcessLine) next.push({ id: 'process', label: t('runPage.menu.process'), value: props.daemonProcessLine });
        next.push({ id: 'run', label: t('runPage.menu.run'), value: props.run.runId });
        return next;
    }, [menuAgent, permissionLabel, props.daemonProcessLine, props.folder, props.run.effectiveSpeed, props.run.requestedSpeed,
        props.run.runClass, props.run.runId, signInLabel, startedAtMs, tookSeconds]);

    // A walkthrough conversation is a talk with what wrote the walkthrough (lab WT3-D3): its own mark, then the
    // model and the machine. The route, permissions and origin stay in ⋯ with the Run's other facts.
    const walkthroughConversation = props.run.intent === 'scm_diff_summary';
    const modelLabel = resolveRunAnsweringEngine({ backendTarget: props.run.backendTarget, selection: props.run.resolvedSelection,
        modelId, catalogProfiles: props.nativeModelCatalog, sessionModels: props.sessionModels })?.label ?? null;
    const meta: DetailsTabHeaderMetaFact[] = [];
    if (walkthroughConversation) {
        if (modelLabel) meta.push({ key: 'model', text: modelLabel });
        if (props.machineName) meta.push({ key: 'machine', text: props.machineName, icon: 'desktop', shrink: true });
    } else {
        // First on the line: facts that do not fit drop from the end, and this one says where the edits are.
        if (props.folder) meta.push({ key: 'folder', text: props.folder.name, icon: 'folder' });
        // One fact each: the header separates and wraps them, so a line never ends on a lone separator.
        agentAndModelParts.forEach((text, index) => meta.push({ key: `agent:${index}`, text }));
        if (permissionLabel) meta.push({ key: 'permissions', text: permissionLabel });
        if (originLabel) meta.push({ key: 'origin', text: originLabel });
    }
    if (starterName) meta.push({ key: 'starter', text: `${t('sessionsList.library.startedBy')} · ${starterName}` });
    return (
        <DetailsTabHeader
            testID="session-run-header"
            title={resolveExecutionRunTitle(props.run, 'conversation')}
            {...(walkthroughConversation ? { leading: <Icon testID="session-run-header-walkthrough-mark" name="path" size={ICON_SIZE.md} color={theme.colors.text.primary} /> } : {})}
            meta={meta}
            metaLeading={<View style={styles.live}>
                <ExecutionRunAgentMark testID="session-run-header-mark" agentId={agentId} size={20} />
                <StatusPill variant={statusPresentation.variant} label={statusPresentation.label} labelVariant={attention || props.setupWait ? 'phrase' : 'micro'} hideDot />
                {statusPresentation.workStatus.bucket === 'working' && !attention && startedAtMs !== null ? <RunElapsed startedAtMs={startedAtMs} /> : null}
                {tookSeconds !== null ? <Text testID="session-run-header-elapsed" style={styles.elapsed}>{formatElapsed(tookSeconds)}</Text> : null}
            </View>}
            menu={<ExecutionRunActionsMenu
                    cancelRun={props.stopAction ? { pending: props.stopAction.stopping, onCancel: props.stopAction.onStop } : null}
                    cancelResponse={props.cancelResponseAction ? {
                        pending: props.cancelResponseAction.pending,
                        onCancel: props.cancelResponseAction.onCancel,
                    } : null}
                    copyResultText={props.copyResultText}
                    resultPending={running}
                    onShowInTranscript={props.onShowInTranscript}
                    sendToSession={props.sendToSession ?? null}
                    deleteAction={props.deleteAction}
                    facts={facts}
                    readProcessLine={props.readProcessLine}
            />}
        />
    );
});
