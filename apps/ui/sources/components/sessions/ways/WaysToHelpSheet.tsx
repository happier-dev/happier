import * as React from 'react';
import { SENTRY_PLUGIN_ID } from '@happier-dev/triage-protocol/v1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import { InstalledPluginMarkById } from '@/components/plugins/shared/InstalledPluginMarkById';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useWorkflowRunNowController } from '@/components/workflows/run/useWorkflowRunNowController';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { readAccountNoticeListHeader } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionWorkStateFromMetadata } from '@/sync/domains/session/workState/readSessionWorkState';
import { useArtifact, useSession, useWorkflowRun } from '@/sync/domains/state/storage';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { useWayPluginName } from './useWayPluginName';
import { useWaysSentry } from './useWaysSentry';
import { useWayToHelpNotice } from './useWayToHelpNotice';
import type { WaysPlace } from './WaysMap';
import { WaysToHelpRow } from './WaysToHelpRow';
import { WaysToHelpView, type WaysToHelpStep } from './WaysToHelpView';
import { listOpenWork } from './wayToHelp';
import { buildWaysToHelpRunRequest, readWaysToHelpOutcome, type WaysToHelpOutcome } from './waysToHelpRun';

const FACE_PX = 72;
const MARK_PX = 44;

/** Its place in a Session's setup and among a Bot's automations. */
export function WaysToHelpEntry(props: Readonly<{ sessionId: string; serverId: string }>) {
    return <WaysToHelpRow onChoose={() => showWaysToHelpSheet(props)} />;
}

export function showWaysToHelpSheet(props: Readonly<{ sessionId: string; serverId: string }>): void {
    Modal.show({
        component: WaysToHelpSheet,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: 'ways-to-help' },
        props,
    });
}

type Look = Readonly<{ kind: 'asked' }> | Readonly<{ kind: 'running'; runId: string }> | Readonly<{ kind: 'ended'; runId: string; outcome: WaysToHelpOutcome }>;

/** One look: chosen here, run by the ordinary Workflow start, and answered by the one private card. Opening it reads nothing. */
function WaysToHelpSheet({ sessionId, serverId, ...chrome }: Readonly<{ sessionId: string; serverId: string }> & CustomModalInjectedProps) {
    const session = useSession(sessionId, serverId);
    const title = useConversationName(serverId, sessionId) ?? '';
    const active = useActiveServerAccountScopeLifetime();
    const lifetime = active && areServerProfileIdentifiersEquivalent(active.scope.serverId, serverId) ? active : null;
    const face = React.useMemo(() => session && readSessionBotFaceFacts(session, serverId), [session, serverId]);
    const work = React.useMemo(() => listOpenWork(readSessionWorkStateFromMetadata(session && readSessionOwnerMetadataView(session))?.items ?? []), [session]);
    const [workId, setWorkId] = React.useState<string | null>(null);
    const item = work.find(candidate => candidate.id === workId) ?? work[0] ?? null;
    const sentry = useWaysSentry(lifetime);
    const sentryName = useWayPluginName(SENTRY_PLUGIN_ID);
    // One look reads one of them: the first until the person says another, or none.
    const [sentryId, setSentryId] = React.useState<string | null>();
    const chosenSentry = sentryId === null ? null : sentry.find(({ id }) => id === sentryId) ?? sentry[0] ?? null;
    const source = chosenSentry?.source ?? null;

    const { runNow, refusal, pendingStop, isPending, pendingRunId } = useWorkflowRunNowController(lifetime, JSON.stringify(['ways-to-help', serverId, sessionId]));
    const [look, setLook] = React.useState<Look | null>(null);
    const runId = look && look.kind !== 'asked' ? look.runId : null;
    const run = useWorkflowRun(runId)?.summary ?? null;
    const ended = look?.kind === 'running' && run !== null && isTerminalWorkflowRunState(run.state);
    const [problem, setProblem] = React.useState<string | null>(null);
    React.useEffect(() => { if (refusal) { setLook(null); setProblem(refusal.message); } }, [refusal]);
    React.useEffect(() => {
        if (!ended || runId === null) return;
        const asking = new AbortController();
        createWorkflowRunDetailActions({ accountLifetime: lifetime }).getRun(runId, asking.signal, { includeUsage: false }).then(
            read => { if (!asking.signal.aborted) setLook({ kind: 'ended', runId, outcome: readWaysToHelpOutcome(read) }); },
            error => { if (!asking.signal.aborted) { setLook(null); setProblem(resolveWorkflowProblemPresentation(error).message); } });
        return () => asking.abort();
    }, [ended, lifetime, runId]);
    const itemId = item?.id ?? null;
    const start = React.useCallback((again: boolean) => {
        if (itemId === null) return;
        setProblem(null);
        setLook({ kind: 'asked' });
        void runNow(buildWaysToHelpRunRequest({ sessionId, itemId, source }, again)).then(admitted => setLook(admitted ? { kind: 'running', runId: admitted.run.id } : null));
    }, [itemId, runNow, sessionId, source]);
    const stop = React.useCallback(() => {
        if (!runId || !run) { pendingStop?.cancel(); return; }
        void createWorkflowRunDetailActions({ accountLifetime: lifetime }).cancelCurrentRun({ runId, expectedRevision: run.revision }, () => lifetime?.isCurrent() === true)
            .then(() => setLook(null), error => setProblem(resolveWorkflowProblemPresentation(error).message));
    }, [lifetime, pendingStop, run, runId]);

    const outcome = look?.kind === 'ended' ? look.outcome : null;
    const artifact = useArtifact(outcome?.kind === 'found' ? outcome.artifactId : null);
    const entry = React.useMemo(() => {
        const header = artifact && readAccountNoticeListHeader(artifact, lifetime?.scope.accountId);
        return artifact && header ? { artifact, header } : null;
    }, [artifact, lifetime]);
    const card = useWayToHelpNotice(entry, lifetime?.scope ?? null, chrome.onClose);

    // The card arrives as any other of the person's notices does; until it has, this is still looking.
    const looking = look !== null && (outcome === null || outcome.kind === 'found' && card === null);
    const busy = pendingRunId !== null && isPending(pendingRunId);
    const step: WaysToHelpStep = outcome?.kind === 'found' && card ? { kind: 'found', card }
        : looking ? { kind: 'looking', onStop: outcome ? null : stop }
            : outcome?.kind === 'nothing' ? { kind: 'nothing', why: outcome.why, onAgain: () => start(true) }
                : outcome?.kind === 'failed' ? { kind: 'failed', message: t('waysToHelp.failedBody'), retry: { title: t('common.retry'), onPress: () => start(false) } }
                    : { kind: 'ask' };
    const sentryRead = outcome?.kind === 'nothing' ? outcome.read : card?.way.read?.coverage ?? null;
    const asking = step.kind === 'ask';
    const places: WaysPlace[] = [
        { id: 'session', icon: <AgentMarkGlyph agentId={session ? readSessionPresentationAgentId(session) : null} size={20} />, name: title, chosen: item !== null,
            detail: item ? t(item.status === 'blocked' ? 'waysToHelp.workBlocked' : 'waysToHelp.workOpen', { item: item.title }) : t('waysToHelp.workNone'),
            ...(looking ? { read: 'reading' as const } : {}) },
        ...sentry.map((place): WaysPlace => {
            const chosen = place === chosenSentry;
            return { id: place.id, icon: <InstalledPluginMarkById pluginId={SENTRY_PLUGIN_ID} size={20} />, name: sentryName, chosen,
                detail: sentry.length > 1 && place.label ? place.label : t('waysToHelp.sentryDetail'),
                ...(asking ? { onChange: (next: boolean) => setSentryId(next ? place.id : null) } : chosen && looking ? { read: 'reading' } : chosen && sentryRead ? { read: sentryRead } : {}) };
        }),
    ];
    return <WaysToHelpView {...chrome} step={step} name={face ? title : 'Happier'} places={places} work={work} workId={itemId} onChangeWork={setWorkId}
        face={face ? <SessionBotFace facts={face} size={FACE_PX} /> : <AgentMarkGlyph agentId={session ? readSessionPresentationAgentId(session) : null} size={MARK_PX} />}
        onTry={itemId === null || !lifetime || busy ? null : () => start(false)} onSchedule={null} problem={problem} />;
}
