import * as React from 'react';
import type { ScrollView } from 'react-native';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { buildBotMemoryUpkeepInitialTriggerV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { usePaneHeaderSlotContent } from '@/components/appShell/panes/paneHeaderSlot';
import { projectComingUp } from '@/components/sessions/work/SessionWorkComingUp';
import { SessionHabitsSection, type SessionHabitsFrameProps } from '@/components/sessions/work/SessionSetupSections';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { PopoverBoundaryProvider } from '@/components/ui/popover/PopoverBoundary';
import { Modal } from '@/modal';
import { readSessionListRenderableSharedMetadata } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { sessionDisplayActions } from '@/sync/ops/sessions/sessionDisplayActions';
import { useSessionSelector } from '@/sync/store/hooks';
import { WaysToHelpEntry } from '@/components/sessions/ways/WaysToHelpEntry';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';

type Toggle = Readonly<{ value: boolean; disabled?: boolean; change(next: boolean): void }>;
type BotControls = Readonly<{ title: string; pause: Toggle; suggestions: Toggle; waysToHelp?: React.ReactNode }>;

export function SessionAutomationsPaneContent(props: Readonly<{
    summary: Pick<ReturnType<typeof projectComingUp>, 'enabledCount' | 'failedCount'> | null;
    bot?: BotControls;
    children: React.ReactNode;
}>) {
    const { summary, bot } = props;
    const contentRef = React.useRef<ScrollView>(null);
    usePaneHeaderSlotContent({
        line: summary ? { segments: [
            t('sessionWork.comingUp.enabledCount', { count: summary.enabledCount }),
            ...(summary.failedCount > 0 ? [{ text: t('sessionWork.comingUp.failedCount', { count: summary.failedCount }), failure: true as const }] : []),
        ] } : null,
    });
    const pauseTitle = bot ? t('sessionWork.automationsPane.pauseBot', { name: bot.title }) : '';
    const suggestionsTitle = t('sessionWork.automationsPane.memoryUpkeep');
    return <ItemList ref={contentRef} testID="session-automations-pane"><SidePaneInspectorSections>
        {bot ? <>
            <ItemGroup>
                <Item title={pauseTitle} subtitle={t('sessionWork.automationsPane.pauseDescription')}
                    icon={<Icon name="pause-circle" />} showChevron={false}
                    rightElement={<Switch testID="session-automations-pause" accessibilityLabel={pauseTitle}
                        value={bot.pause.value} disabled={bot.pause.disabled} onValueChange={bot.pause.change} />} />
            </ItemGroup>
            <ItemGroup title={t('sessionWork.automationsPane.suggestions')}
                description={t('sessionWork.automationsPane.suggestionsDescription', { name: bot.title })}>
                {bot.waysToHelp}
                <Item title={suggestionsTitle} subtitle={t('sessionWork.automationsPane.memoryUpkeepDescription')}
                    icon={<Icon name="sparkle" />} showChevron={false}
                    rightElement={<Switch testID="session-automations-suggestions" accessibilityLabel={suggestionsTitle}
                        value={bot.suggestions.value} disabled={bot.suggestions.disabled} onValueChange={bot.suggestions.change} />} />
            </ItemGroup>
        </> : null}
        <PopoverBoundaryProvider boundaryRef={contentRef}>{props.children}</PopoverBoundaryProvider>
    </SidePaneInspectorSections></ItemList>;
}

const upkeep = buildBotMemoryUpkeepInitialTriggerV1(true);

function SessionAutomationsLiveContent(props: SessionHabitsFrameProps) {
    const { session, sessionId, serverId, automations } = props;
    const { accountLifetime, editor, read } = automations;
    const [savingSuggestions, setSavingSuggestions] = React.useState(false);
    const [savingPause, setSavingPause] = React.useState(false);
    const summary = React.useMemo(() => projectComingUp(automations.selectedRows), [automations.selectedRows]);
    const isBot = session !== null && readSessionBotV1(readSessionListRenderableSharedMetadata(session)?.bot) !== null;
    const paused = useSessionSelector(sessionId, serverId, current => current?.botPausedAt != null);
    const canEdit = session !== null && isSessionAccessOwner(session.access, session.accessLevel);
    const upkeepSet = isBot ? automations.session?.sets.find(set =>
        set.scopeSessionId === sessionId && sameStrictJsonValue(set.target, upkeep.target)) : undefined;
    const upkeepTrigger = upkeepSet?.triggers.find(trigger => trigger.kind === upkeep.trigger.kind);
    const upkeepEnabled = upkeepSet?.enabled === true && upkeepTrigger?.enabled === true;
    const changePause = async (next: boolean) => {
        setSavingPause(true);
        try {
            const result = await sessionDisplayActions.setBotPausedAt(sessionId, next ? Date.now() : null, { serverId });
            if (!result.ok) alertActionFailure({ reason: result.error, code: result.errorCode ?? null });
        } finally {
            setSavingPause(false);
        }
    };
    const changeSuggestions = async (next: boolean) => {
        if (!accountLifetime?.isCurrent()) return;
        if (upkeepSet && upkeepTrigger) {
            await editor.toggle({ automationId: upkeepSet.automationId, triggerId: upkeepTrigger.id }, next);
        } else if (next) {
            setSavingSuggestions(true);
            try {
                await editor.add({ target: upkeep.target, lifetimeSession: { sessionId }, trigger: upkeep.trigger }, accountLifetime);
                automations.session?.retry();
            } catch (error) {
                void Modal.alert(t('sessionWork.automationsPane.suggestionsSaveFailed'), formatWorkflowProblemMessage(error));
            } finally {
                setSavingSuggestions(false);
            }
        }
    };
    const bot = isBot ? {
        title: props.title,
        waysToHelp: canEdit ? <WaysToHelpEntry sessionId={sessionId} serverId={serverId} /> : null,
        pause: { value: paused, disabled: !canEdit || savingPause, change: changePause },
        suggestions: {
            value: upkeepEnabled,
            disabled: !canEdit || automations.session?.status !== 'ready' || savingSuggestions
                || (upkeepSet !== undefined && editor.pending.has(upkeepSet.automationId)),
            change: changeSuggestions,
        },
    } : undefined;
    return <SessionAutomationsPaneContent summary={!read.attachedPage?.nextCursor && (read.status === 'ready' || automations.selectedRows.length > 0) ? summary : null}
        bot={bot}>{props.children}</SessionAutomationsPaneContent>;
}

export function SessionAutomationsPane(props: SessionAddress) {
    return <SessionHabitsSection {...props} frame={SessionAutomationsLiveContent} />;
}
