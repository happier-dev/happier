import * as React from 'react';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { HappierWorkUpdateCard, HappierWorkUpdateDetailTable, joinHappierFacts, type HappierWorkUpdateDetail } from '@happier-dev/plugin-ui/presentation';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { resolveHref } from 'expo-router/build/link/href';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useUnistyles } from 'react-native-unistyles';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { renderWorkUpdateCardSurface, useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { readTriggerThen } from '@/components/workflows/triggers/sessionTriggerForm';
import { describeTriggerTarget } from '@/components/workflows/triggers/sessionTriggerGroups';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { readSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { isRecord, readHappierActionToolResultCandidates } from './happierActionToolResult';

export function readSavedAutomationDraft(result: unknown) {
    const parsed = WorkflowTriggerWriteResultV1Schema.safeParse(result);
    if (!parsed.success) return null;
    const { set, triggerId } = parsed.data;
    const trigger = set.triggers.find(row => row.id === triggerId);
    return trigger?.enabled === false ? { set, trigger } : null;
}

function readDraft(tool: ToolCall) {
    if (tool.state !== 'completed') return null;
    for (const candidate of readHappierActionToolResultCandidates(tool.result, tool.input)) {
        const result = isRecord(candidate) && candidate.ok === true && 'result' in candidate ? candidate.result : candidate;
        const draft = readSavedAutomationDraft(result);
        if (draft) return draft;
    }
    return null;
}

export const AutomationDraftActionResultReference = React.memo(function AutomationDraftActionResultReference(props: Readonly<{
    tool: ToolCall;
    serverId?: string;
}>) {
    const draft = React.useMemo(() => readDraft(props.tool), [props.tool]);
    return draft ? <SavedAutomationDraft draft={draft} serverId={props.serverId} /> : null;
});

type Draft = NonNullable<ReturnType<typeof readSavedAutomationDraft>>;
type Activation = 'off' | 'pending' | 'on' | { message: string; canRetry: boolean };

export function SavedAutomationDraft({ draft, serverId }: Readonly<{ draft: Draft; serverId?: string }>) {
    const source = useOptionalSessionTranscriptSource();
    const { binding } = useServerCredentialAccountScopeBinding(source?.kind === 'app' ? serverId ?? source.serverId : null);
    const theme = useWorkTheme();
    const [state, setState] = React.useState<Activation>('off');
    // The draft is the Action result's saved snapshot (always off). The focused Account's Automation projection
    // holds the persisted set once any Session surface has read it or a write committed, so a reloaded card
    // reads its real state there; an Account outside that projection keeps the snapshot and this card's own write.
    const triggerSetScope = React.useMemo(
        () => ({ workflowTriggerSetsById: [draft.set.automationId] as const }),
        [draft.set.automationId],
    );
    const live = useStorage(current => current.workflowTriggerSetsById[draft.set.automationId], triggerSetScope);
    const liveTrigger = live?.triggers.find(row => row.id === draft.trigger.id);
    const set = live && liveTrigger ? live : draft.set;
    const trigger = live && liveTrigger ? liveTrigger : draft.trigger;
    const on = live && liveTrigger ? live.enabled && liveTrigger.enabled : state === 'on';
    const then = set.target ? readTriggerThen(set.target, set.context?.executionTarget, set.context?.inputs) : null;
    const runsInChoice = then?.kind === 'sendPrompt' ? then.runsIn : undefined;
    const sessionId = runsInChoice?.kind === 'session' ? runsInChoice.sessionId : set.scopeSessionId;
    const otherDestination = runsInChoice && runsInChoice.kind !== 'session' ? t(`workflows.triggers.then.runsInChoice.${runsInChoice.kind}`)
        : set.context?.executionTarget?.kind === 'detached_run' ? t('workflows.triggers.then.runsInChoice.backgroundRun')
            : null;
    const isSessionVisible = useSessionRecordingVisibility(otherDestination === null && !!sessionId);
    const sessionServerId = serverId ?? source?.serverId;
    const runsIn = otherDestination ?? (sessionId
        ? (isSessionVisible({ sessionId, serverId: sessionServerId })
            ? readSessionDisplayTitle({ sessionId, serverId: sessionServerId }) : null) ?? t('workflows.triggers.then.session')
        : set.project?.directory);
    const body = then?.kind === 'sendPrompt' ? then.prompt : then?.kind === 'notifyMe' ? then.message
        : describeTriggerTarget(set.target, () => null);
    const openTrigger = binding && source?.navigate ? (view?: 'history') => {
        if (!binding.isCurrent()) return;
        source.navigate?.(resolveHref(resolveTriggerEditorHref({ automationId: set.automationId, triggerId: trigger.id,
            scopeSessionId: set.scopeSessionId, serverId: binding.scope.serverId, view })));
    } : undefined;
    const enable = async () => {
        if (!binding) return;
        setState('pending');
        try {
            await writeAccountTriggerEnabled(set, trigger.id, true, binding);
            setState('on');
        } catch (error) {
            const problem = resolveWorkflowProblemPresentation(error);
            setState({ message: problem.message, canRetry: problem.repair === 'retry' });
        }
    };

    const canEnable = binding && !on && (typeof state !== 'object' || state.canRetry);
    const { theme: appTheme } = useUnistyles();
    const factIcon = (name: 'chat-circle' | 'calendar' | 'pause') =>
        <Icon name={name} size={ICON_SIZE.xs} color={appTheme.colors.text.tertiary} />;
    // Where it runs, when, and the state it waits in (lab session-orchestration A5): the facts the sentence stands on.
    const details: HappierWorkUpdateDetail[] = [
        ...(runsIn ? [{ id: 'runs-in', icon: factIcon('chat-circle'), label: t('workflows.triggers.then.runsIn'), value: runsIn }] : []),
        { id: 'when', icon: factIcon('calendar'), label: t('workflows.triggers.card.when'), value: formatTriggerSummary(trigger) },
        ...(on ? [] : [{ id: 'state', icon: factIcon('pause'), label: t('botTemplates.automationDraftState'), value: t('botTemplates.automationDraftOffUntilOn') }]),
    ];
    return <HappierWorkUpdateCard
        testID="transcript-automation-draft"
        theme={theme}
        host={WORK_HOST}
        renderSurface={renderWorkUpdateCardSurface}
        mark={<Icon name="calendar" size={ICON_SIZE.sm} />}
        title={t('botTemplates.automationDraftTitle')}
        tone="neutral"
        state={on ? t('common.done') : joinHappierFacts(t('botTemplates.automationDraftProposed'), t('botTemplates.automationDraftOff'))}
        details={<HappierWorkUpdateDetailTable testID="transcript-automation-draft-detail" rows={details} theme={theme} host={WORK_HOST} />}
        // One quiet promise, then Edit and the one primary (lab A5): nothing starts until the person turns it on.
        facts={on ? undefined : [{ id: 'note', label: t('botTemplates.automationDraftNothingRuns') }]}
        actions={openTrigger || canEnable ? <>
            {openTrigger ? <RoundButton testID="transcript-automation-draft-review" size="small"
                display="secondary" title={t('common.edit')} onPress={() => openTrigger()} /> : null}
            {on && openTrigger ? <RoundButton testID="transcript-automation-draft-history" size="small"
                display="secondary" title={t('workflows.destination.history.title')} onPress={() => openTrigger('history')} /> : null}
            {canEnable ? <RoundButton
                testID="transcript-automation-draft-enable"
                size="small"
                display="default"
                title={t('workflows.triggers.popover.turnOn')}
                loading={state === 'pending'}
                disabled={state === 'pending'}
                action={enable}
            /> : null}
        </> : undefined}
    >
        <Text variant="body" selectable style={{ color: appTheme.colors.text.primary }}>{body}</Text>
        {typeof state === 'object' ? <Text variant="meta" accessibilityLiveRegion="polite">{state.message}</Text> : null}
    </HappierWorkUpdateCard>;
}
