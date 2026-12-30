import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

import { isKnownUnavailableDefaultTarget } from '@/agents/backendCatalog/defaultSessionTarget';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { readConsumerSessionAgentTarget } from '@/components/discussions/useExecutableParticipantSections';
import type { SessionServerStartDraftSeed, SessionServerStartDraftTarget } from '@/components/sessions/new/serverStartDraftComposer';
import { SessionServerStartDraftComposerBody } from '@/components/sessions/new/SessionServerStartDraftComposerBody';
import { useSessionServerStartDraftRecipe, type SessionServerStartDraftRecipe } from '@/components/sessions/new/useSessionServerStartDraftRecipe';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolveNewParticipantLaunchMachines, resolveNewParticipantPlace } from '@/sync/domains/discussions/resolveNewParticipantPlace';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createUiSessionSpawnUserAttemptId } from '@/sync/domains/session/spawn/spawnSessionNonce';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveSessionSpawnNewActionFailureMessage, resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnNewAction';
import { t } from '@/text';

import type { InvestigationSource } from './investigation';
import { InvestigationSources } from './InvestigationRequest';
import { startInvestigation } from './investigationSession';

/** Why the start did not go through; `null` once the Session exists. */
async function start(input: Readonly<{ lifetime: ServerAccountScopeLifetime; sources: readonly InvestigationSource[]; attemptId: string;
    draft: SessionServerStartSpawnDraftV1; model: SessionServerStartDraftRecipe; onBorn: () => void }>): Promise<string | null> {
    const homeDir = input.model.machine?.metadata?.homeDir;
    try {
        const started = await startInvestigation({ lifetime: input.lifetime, sources: input.sources,
            // Its list row and tab say what it looks at; the first message is written for the Agent.
            launch: { ...input.draft, title: input.sources.map(({ name }) => name).join(' · ') }, userAttemptId: input.attemptId,
            machineHomeDir: typeof homeDir === 'string' ? homeDir : '',
            // The Session stands in the Inbox from here on; its first turn may still take a moment.
            observation: { onCommitted: input.onBorn } });
        if (started.kind === 'unavailable' || started.outcome.status !== 'executed') return t('common.requestFailed');
        const { action } = started.outcome;
        if (!action.ok) return resolveSessionSpawnNewActionFailureMessage(action);
        return action.result.type === 'error' ? resolveSessionSpawnNewResultFailureMessage(action.result) : null;
    } catch (error) {
        return resolveActionExecutionFailureMessage(error, t('common.requestFailed')) ?? t('common.requestFailed');
    }
}

/** Whether this recipe can start as it stands: `null` while its computer still answers which Agents it has. */
function useReady(model: SessionServerStartDraftRecipe): boolean | null {
    const { selectedTarget, machineReady, facts, selection } = model;
    const { agents, status } = useMachineAgents({ serverId: selectedTarget.serverId, machineId: selectedTarget.machineId, load: true });
    if (!machineReady) return false;
    const { phase } = facts.agentCatalog;
    if (phase === 'idle' || phase === 'loading' || facts.defaultAgentPending || status === 'idle' || status === 'loading') return null;
    // Its Agent is filled in just after its computer answers.
    if (phase === 'ready' && !selection.agentTarget && model.agentTargets.length > 0) return null;
    return model.canSubmit && !!selection.agentTarget && !isKnownUnavailableDefaultTarget(agents, resolveBackendTargetKeyV2(selection.agentTarget));
}

type StartProps = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sources: readonly InvestigationSource[];
    /** `started` once the Session exists; otherwise the person let it be, or was told why it couldn't start. */
    onEnd: (started: boolean) => void;
}>;

/**
 * **Look into it together** was pressed, or **Ask why** for one thing: a Session starts at once with the Agent, computer and folder of the first picked
 * Session that asks. When that can't start, the same choices open as a window. Mount it on the press; it draws nothing.
 */
export function InvestigationStart(props: StartProps) {
    const { lifetime, sources, onEnd } = props;
    const { scope } = lifetime;
    const machines = useMachineListForServer(scope.serverId, true, true, 'launch');
    // The first picked Session decides; the start keeps to it while its computers are read again.
    const place = React.useMemo(() => {
        if (machines === null) return undefined;
        const consumerSessionId = sources.flatMap(source => 'sessionId' in source ? [source.sessionId] : [])[0] ?? null;
        const found = resolveNewParticipantPlace({ scope, consumerSessionId, launchMachines: resolveNewParticipantLaunchMachines(scope, machines) });
        if (!found) return null;
        const agentTarget = readConsumerSessionAgentTarget(scope.serverId, consumerSessionId, found.machineId);
        return { target: { serverId: scope.serverId, machineId: found.machineId }, seed: { permissionMode: 'read-only' as const,
            ...(found.directory ? { directory: found.directory } : {}), ...(agentTarget ? { agentTarget } : {}) } };
    }, [machines === null, scope, sources]);
    const none = place === null;
    React.useEffect(() => {
        if (!none) return;
        Modal.alert(t('session.startFailure.title'), t('newSession.noMachinesFound'));
        onEnd(false);
    }, [none, onEnd]);
    return place ? <Starter {...props} {...place} /> : null;
}

function Starter(props: StartProps & Readonly<{ seed: SessionServerStartDraftSeed; target: SessionServerStartDraftTarget }>) {
    const { lifetime, sources, onEnd, seed, target } = props;
    const model = useSessionServerStartDraftRecipe({ seed, target });
    const ready = useReady(model);
    const begun = React.useRef(false);
    React.useEffect(() => {
        if (ready === null || begun.current) return;
        begun.current = true;
        const draft = ready ? model.resolveDraft() : null;
        if (!draft) {
            showInvestigationWindow({ lifetime, sources, onEnd, seed, target });
            return;
        }
        let born = false;
        const onBorn = () => { if (!born) { born = true; onEnd(true); } };
        void start({ lifetime, sources, draft, model, attemptId: createUiSessionSpawnUserAttemptId(), onBorn }).then(failure => {
            if (failure === null) { onBorn(); return; }
            Modal.alert(t('session.startFailure.title'), failure);
            if (!born) onEnd(false);
        });
    }, [lifetime, model, onEnd, ready, seed, sources, target]);
    return null;
}

type WindowProps = React.ComponentProps<typeof Starter>;

function showInvestigationWindow(props: WindowProps): void {
    Modal.show({
        component: InvestigationWindow,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md', width: 560 }, testID: 'investigation.start' },
        props,
    });
}

/** Who looks and what they look at, when no Agent could start by itself. */
export function InvestigationWindow(props: WindowProps & CustomModalInjectedProps) {
    // Another computer starts the recipe again there.
    const [placed, setPlaced] = React.useState<Pick<WindowProps, 'seed' | 'target'>>({ seed: props.seed, target: props.target });
    return <WindowBody key={placed.target.machineId} {...props} {...placed} onMove={setPlaced} />;
}

function WindowBody(props: React.ComponentProps<typeof InvestigationWindow> & Readonly<{ onMove: (placed: Pick<WindowProps, 'seed' | 'target'>) => void }>) {
    const { lifetime, sources, seed, target, onMove, onEnd, onClose, setChrome } = props;
    const gutter = useFlowSheetGutterPx();
    const model = useSessionServerStartDraftRecipe({ seed, target });
    const readiness = useReady(model);
    const ready = readiness === true;
    const [failure, setFailure] = React.useState<string | null>(null);
    const attempt = React.useRef<Readonly<{ id: string; choices: string }> | null>(null);
    const ended = React.useRef(false);
    const end = React.useCallback((started: boolean) => { if (!ended.current) { ended.current = true; onEnd(started); } }, [onEnd]);
    React.useEffect(() => () => end(false), [end]);
    const press = React.useCallback(async () => {
        const draft = model.resolveDraft();
        if (!draft) return;
        setFailure(null);
        // Pressed again with the same choices it is the same start, so a lost answer never starts a second Session.
        const choices = JSON.stringify([draft.agentTarget, draft.executionTarget, draft.directory, draft.modelSelection]);
        if (attempt.current?.choices !== choices) attempt.current = { id: createUiSessionSpawnUserAttemptId(), choices };
        const onBorn = () => { if (!ended.current) { end(true); onClose(); } };
        const why = await start({ lifetime, sources, draft, model, attemptId: attempt.current.id, onBorn });
        if (why === null) onBorn();
        else if (ended.current) Modal.alert(t('session.startFailure.title'), why);
        else setFailure(why);
    }, [end, lifetime, model, onClose, sources]);
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', title: t('investigation.question', { count: sources.length }),
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} status={failure ?? (readiness === false ? t('investigation.notReady') : null)} statusTestID="investigation.start.failure" {...(failure ? { statusTone: 'danger' as const } : {})}>
                <RoundButton testID="investigation.start.confirm" title={sources.length === 1 ? t('common.start') : t('investigation.open')} disabled={!ready} action={press} />
            </ModalCardFooterActions> });
    }, [failure, onClose, press, readiness, ready, setChrome, sources.length]);
    const move = React.useCallback((machineId: string, directoryIntent: SessionServerStartDraftSeed['directoryIntent']) => onMove({
        target: { ...target, machineId }, seed: { permissionMode: 'read-only', ...(directoryIntent ? { directoryIntent } : {}) },
    }), [onMove, target]);
    return <View style={[styles.window, { paddingHorizontal: gutter }]}>
        <InvestigationSources centered sources={sources} />
        <SessionServerStartDraftComposerBody seed={seed} model={model} presentation="chips" onMoveMachine={move} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({ window: { gap: theme.space.s16 } }));
