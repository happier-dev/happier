import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { formatBackendTargetKeyV2, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { PlanOutputV1, PlanStepAgentV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { useHomeAccountProfileRead } from '@/components/account/useHomeAccountProfiles';
import { useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { resolveSessionAgentPickerOptionIcon } from '@/components/sessions/agentPicker/buildSessionAgentPickerOptions';
import { isWritableSessionSelectionCandidate } from '@/components/sessions/selection/sessionSelectionCandidates';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import { usePluginUiPeopleDirectory } from '@/components/plugins/surfaces/usePluginUiPeopleDirectory';
import { SessionBotMark } from '@/components/sessions/bots/face/SessionBotMark';
import { useOrderedBots, useOrderedBotNames } from '@/components/sessions/bots/botsSummary';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { readSessionListRowsForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { EMPTY_STORAGE_SCOPE } from '@/sync/domains/state/storageSubscriptions';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useAccountInventoryDemand, useActiveServerAccountScope, useSessionSelector } from '@/sync/store/hooks';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { getSessionWorkContextParts } from '@/utils/sessions/sessionUtils';

import type { PlanCardStep, PlanStepAgentChoice, PlanStepAgentPicker } from './planCardModel';
import type { PlanStepAssignment, PlanStepAssignments } from './planStepAssignments';
import { usePlanMachineAgentOptions } from './usePlanMachineAgentOptions';
import { usePlanDraft } from './usePlanDraft';
import { usePlanPageNavigation } from './OfferedPlanTasks';
import { leadStepAgents } from './leadStepAgents';
import { PLAN_STEP_WHO_ICON } from './planStepPresentation';
import { canCopyPlanTasks, canSavePlanTasks } from './planTaskSaveState';
import type { usePlanTaskSave } from './usePlanTaskSave';

export const planTaskStepId = (taskId: string) => `task:${taskId}:title`;

const botMark = (serverId: string, sessionId: string, color?: string) => <SessionBotMark serverId={serverId} sessionId={sessionId} size={16}
    fallback={<Icon name={PLAN_STEP_WHO_ICON.bot} size={16} color={color} />} />;

type StepPick = PlanStepAgentV1 | PlanStepAssignment;

function isAssignment(pick: StepPick | undefined): pick is PlanStepAssignment {
    return typeof pick === 'object' && (pick.kind === 'person' || pick.kind === 'bot');
}

export function usePlanStepAgents(
    tasks: PlanOutputV1['tasks'], serverId: string | null | undefined, scope: ServerAccountScope | undefined, onChoose: PlanStepAgentChoice | undefined, stepIdOf = planTaskStepId,
    /** The plan as its Agent wrote it, before anybody chose. */
    authored: PlanOutputV1['tasks'], sessionId: string, assignments: PlanStepAssignments,
    taskSave: ReturnType<typeof usePlanTaskSave> | null, begunTaskIds?: ReadonlySet<string>, savedAssignmentsPending?: boolean,
) {
    const { entries } = useRoleEngineCatalog(serverId, scope);
    const identityScope = { machineId: null, serverId: serverId ?? null, current: scope !== undefined };
    const navigate = usePlanPageNavigation();
    const byStep = new Map(tasks?.map(task => [stepIdOf(task.id), task]));
    const targets = new Map(entries.map(entry => [entry.backendTargetKey, entry]));
    const savedAssignments = taskSave && !canCopyPlanTasks(taskSave.state) ? taskSave.savedAssignments : undefined;
    const peopleIds: string[] = [];
    const sessionIds = new Set<string>();
    const sessionVisible = useSessionRecordingVisibility(!!savedAssignments?.size);
    for (const saved of savedAssignments?.values() ?? []) {
        if ('accountId' in saved) {
            if (saved.accountId !== scope?.accountId) peopleIds.push(saved.accountId);
        } else if (serverId && sessionVisible({ serverId, sessionId: saved.sessionId })) {
            sessionIds.add(saved.sessionId);
        }
    }
    const addresses = serverId ? [...sessionIds].map(sessionId => ({ serverId, sessionId })) : [];
    const readsBotMarks = addresses.length > 0;
    const botRowsScope = React.useMemo(() => readsBotMarks && serverId
        ? { sessionListBotRowsByServerId: [serverId] } : EMPTY_STORAGE_SCOPE, [readsBotMarks, serverId]);
    const botSessionIds = useStorage(state => new Set(addresses.flatMap(({ serverId, sessionId }) =>
        state.sessionListBotRowsByServerId[serverId]?.[sessionId] === undefined ? [] : [sessionId])), botRowsScope, shallow);
    const titles = useSessionDisplayTitles(addresses);
    const titlesBySession = new Map(addresses.map(({ sessionId }, index) => [sessionId, titles[index]]));
    const { accounts: profiles, status: profilesStatus } = useHomeAccountProfileRead(serverId, peopleIds, scope?.accountId);
    const decorate = (steps: readonly PlanCardStep[]): PlanCardStep[] => steps.map(assign).map((step): PlanCardStep =>
        step.who?.kind === 'bot' && serverId ? { ...step, who: { ...step.who, mark: botMark(serverId, step.who.id) } } : step);
    const assign = (step: PlanCardStep): PlanCardStep => {
        const task = byStep.get(step.id);
        if (!task) return step;
        const saved = savedAssignments?.get(task.id);
        const picked = assignments.get(task.id) ?? (saved?.kind === 'bot'
            ? { kind: 'bot', id: saved.sessionId, name: titlesBySession.get(saved.sessionId) ?? t('common.unknown') } as const
            : undefined);
        const assignment = taskSave?.stepAssignments?.get(task.id);
        const savedTaskId = (assignment || saved) && taskSave?.saved?.tasks.find(({ planTaskId }) => planTaskId === task.id)?.taskId;
        const taskPage = savedTaskId === undefined ? null : taskSave?.taskHref(savedTaskId);
        if (saved && saved.kind !== 'bot' && assignment?.kind !== 'refused' && assignment?.kind !== 'uncertain') {
            if ('accountId' in saved) {
                const self = saved.accountId === scope?.accountId;
                const profile = profiles.get(saved.accountId)?.profile;
                const name = self ? t('shareSheet.you') : (profile && formatAccountDisplayName(profile))
                    ?? (picked?.id === saved.accountId ? picked.name : null);
                if (name === null && !profiles.has(saved.accountId) && profilesStatus === 'loading') {
                    return { ...step, who: { kind: 'loading' } };
                }
                return { ...step, who: { kind: 'person', id: saved.accountId, name: name ?? t('common.unknown'), ...(self ? { self } : {}) },
                    assignment: saved.kind === 'person' ? { kind: 'given', held: true } : { kind: 'given' } };
            }
            const name = titlesBySession.get(saved.sessionId) ?? t('common.unknown');
            return { ...step, who: botSessionIds.has(saved.sessionId) ? { kind: 'bot', id: saved.sessionId, name }
                : { kind: 'agent', name, mark: <Icon name="chat-circle" size={16} /> },
                assignment: saved.kind === 'returned' ? { kind: 'returned' } : { kind: 'given' } };
        }
        if (savedAssignmentsPending && !assignment) return { ...step, who: { kind: 'loading' } };
        if (picked) return {
            ...step,
            who: picked.kind === 'person' && picked.id === scope?.accountId ? { ...picked, self: true } : picked,
            assignment, ...(taskPage && navigate ? { openTask: () => navigate(taskPage) } : {}),
            retryAssignment: taskSave?.canRetryStepAssignment(task.id)
                ? () => taskSave.retryStepAssignment(task.id, assignments.get(task.id)) : undefined,
        };
        const { agent } = task;
        const routed = { ...step, assignment, ...(taskPage && navigate ? { openTask: () => navigate(taskPage) } : {}) };
        if (agent === undefined || agent === 'at_start') return { ...routed, who: { kind: 'atStart' } };
        if (agent === 'lead') return { ...routed, who: { kind: 'lead' } };
        const target = targets.get(formatBackendTargetKeyV2(agent));
        const name = target?.title ?? (agent.kind === 'agent' ? agent.definitionId ?? agent.identity.localId : agent.backendId);
        return { ...routed, who: { kind: 'agent', name, mark: target ? resolveSessionAgentPickerOptionIcon(target, identityScope) : null } };
    };
    const renderPicker: PlanStepAgentPicker | undefined = onChoose ? (stepId, label, mark) => {
        const task = byStep.get(stepId);
        const planned = authored?.find(({ id }) => id === task?.id)?.agent;
        const saved = task && savedAssignments?.get(task.id);
        const savedBot = saved?.kind === 'bot' ? saved.sessionId : undefined;
        const editingSavedBot = !!taskSave?.saved && !canCopyPlanTasks(taskSave.state);
        // Where the plan itself says this chat there is nothing to choose.
        return task && scope && !begunTaskIds?.has(task.id) && (savedBot !== undefined || !(planned === 'lead' && task.agent === 'lead'))
            && (!editingSavedBot || savedBot !== undefined) ? (
            <StepAgentPicker taskId={task.id} title={task.title} planned={planned} label={label} mark={mark}
                picked={assignments.get(task.id) ?? (savedBot ? { kind: 'bot', id: savedBot, name: titlesBySession.get(savedBot) ?? label } : task.agent)}
                editingSavedBot={editingSavedBot} scope={scope} sessionId={sessionId}
                canOfferTask={!task.about && taskSave !== null && (canCopyPlanTasks(taskSave.state) || !taskSave.saved)} onChoose={onChoose} />
        ) : null;
    } : undefined;
    return { decorate, renderPicker };
}

/** One press-time Task projection for the label, Save and Start. An edit of the plan's words starts from it too. */
export function usePlanStepAgentDraft({ tasks, taskSave, serverId, sessionId, editable, version, stepIdOf, begunTaskIds, savedAssignmentsPending }: Readonly<{
    tasks: PlanOutputV1['tasks'];
    taskSave: ReturnType<typeof usePlanTaskSave> | null;
    serverId?: string | null;
    sessionId: string;
    editable: boolean;
    savedAssignmentsPending?: boolean;
    begunTaskIds?: ReadonlySet<string>;
    version?: number | readonly [requestId: string, createdAt?: number | null];
    stepIdOf?: typeof planTaskStepId;
}>) {
    const account = taskSave?.account;
    const saved = taskSave?.saved;
    const [selected, setSelected] = usePlanDraft(account, taskSave?.draftAddress, 'stepAgents', version);
    const copying = taskSave ? canCopyPlanTasks(taskSave.state) : false;
    const canEditSavedBot = taskSave?.state.kind === 'saved' && Array.from(taskSave.savedAssignments?.values() ?? [])
        .some(assignment => assignment.kind === 'bot');
    const choose: PlanStepAgentChoice | undefined = account && taskSave && editable
        && (canSavePlanTasks(taskSave.state) || copying || canEditSavedBot)
        ? (taskId, agent) => {
            if (!isAssignment(agent) && !copying && taskSave.savedAssignments?.get(taskId)?.kind === 'bot') {
                void taskSave.chooseSavedStepAgent(taskId, agent).then(changed => {
                    if (changed) setSelected(previous => {
                        const next = new Map(previous);
                        next.delete(taskId);
                        return next;
                    });
                });
                return;
            }
            setSelected(previous => new Map(previous).set(taskId, agent));
        }
        : undefined;
    const draftTasks = React.useMemo(() => selected && tasks ? tasks.map(task => {
        const agent = selected.get(task.id);
        return agent === undefined || isAssignment(agent) ? task : { ...task, agent };
    }) : tasks, [tasks, selected]);
    const assignments = React.useMemo(() => {
        const picks = new Map<string, PlanStepAssignment>();
        for (const [id, pick] of selected ?? []) {
            if (isAssignment(pick) && !begunTaskIds?.has(id) && tasks?.some(task => task.id === id)) picks.set(id, pick);
        }
        return picks;
    }, [selected, tasks, begunTaskIds]);
    const shownTasks = React.useMemo(() => {
        if (!saved || copying) return draftTasks;
        const byId = new Map(saved.tasks.map(task => [task.planTaskId, task]));
        return draftTasks?.map(task => {
            const savedTask = byId.get(task.id);
            return savedTask ? { ...task, agent: savedTask.agent } : task;
        });
    }, [copying, draftTasks, saved]);
    return { ...usePlanStepAgents(shownTasks, serverId, account?.scope, choose, stepIdOf, tasks, sessionId, assignments, taskSave, begunTaskIds, savedAssignmentsPending), draftTasks, assignments };
}

const agentKey = (agent: PlanStepAgentV1 | undefined) => agent === undefined || typeof agent === 'string' ? agent ?? 'at_start' : formatBackendTargetKeyV2(agent);

function StepAgentPicker({ taskId, title, planned, label, mark, picked, scope, sessionId, editingSavedBot, canOfferTask, onChoose }: Readonly<{
    taskId: string;
    title: string;
    planned?: PlanStepAgentV1;
    label: string;
    mark?: React.ReactNode;
    picked?: StepPick;
    scope: ServerAccountScope;
    sessionId: string;
    editingSavedBot: boolean;
    canOfferTask: boolean;
    onChoose: PlanStepAgentChoice;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const quiet = theme.colors.text.secondary;
    const pickedId = isAssignment(picked) ? `${picked.kind}:${picked.id}` : agentKey(picked);
    const { options, status, refresh } = usePlanMachineAgentOptions(scope, sessionId, pickedId, open);
    const appScope = useActiveServerAccountScope(undefined, open);
    const showBots = open && areServerAccountScopesEqual(appScope, scope);
    useAccountInventoryDemand(['sessions'], showBots);
    const isSessionVisible = useSessionRecordingVisibility(showBots);
    const listScope = React.useMemo(() => showBots
        ? { sessionListRowsByServerId: resolveSessionListHomeSubscriptionKeys(scope.serverId) }
        : EMPTY_STORAGE_SCOPE, [showBots, scope.serverId]);
    const botCandidates = useStorage(state => {
        if (!showBots) return [];
        const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, scope.serverId);
        return Object.values(rows ?? {}).flatMap(row => isWritableSessionSelectionCandidate(row)
            && isSessionVisible({ serverId: scope.serverId, sessionId: row.id }) ? [row.id] : []);
    }, listScope, shallow);
    // The Session-encrypted display can identify a Bot even when its Account-owned name is already known.
    useSessionContentDemand(botCandidates.map(sessionId => ({ serverId: scope.serverId, sessionId })), {
        tag: 'plans.pickBot', hydrate: 'unsettled', contentDemand: 'list-display', requireSharedDisplay: true,
    });
    const bots = useOrderedBots(showBots, true);
    const botNames = useOrderedBotNames(bots);
    const people = usePluginUiPeopleDirectory({ scope, enabled: open && !editingSavedBot });
    // The plan goes to this chat's Agent, which decides who does a step nobody was named for.
    const leadName = useSessionSelector(open ? sessionId : '', scope.serverId, session => session ? getSessionWorkContextParts(session, scope.serverId).agentLabel : null);
    const categoryTitles = {
        agents: t('agentInput.chipPicker.agentsTitle'),
        bots: t('bots.title'),
        people: t('agentInput.suggestionGroups.people'),
    };
    const assignments = new Map<string, PlanStepAssignment>();
    const items = (): DropdownMenuItem[] => {
        const byPlan = planned === undefined ? null : agentKey(planned);
        const { leading, more } = leadStepAgents(options, [byPlan, pickedId]);
        const agentRow = (option: typeof options[number]): DropdownMenuItem => ({
            id: option.id, title: option.label, icon: option.icon, subtitle: option.subtitle,
            disabled: option.disabled, rightElement: option.statusMarker, accessibilityLabel: option.accessibilityLabel,
            testID: `plan-step-agent-option:${option.id}`,
        });
        const choices: DropdownMenuItem[] = [
            ...leading.map(agentRow),
            // Bots and People stay in view under a long list of Agents.
            ...(more.length ? [{ id: 'agents:more', title: t('walkthroughSettings.moreAgents'), icon: <Icon name="dots-three" size={16} color={quiet} />,
                submenu: { showCategoryTitles: true, items: more.map(option => ({ ...agentRow(option), category: option.sectionLabel })) } }] : []),
            { id: 'lead', title: t('session.planOutput.thisChat'), icon: <Icon name="chat-circle" size={16} color={quiet} /> },
            { id: 'at_start', title: t('session.planOutput.chosenAtStart'), subtitle: leadName ? t('session.planOutput.chosenAtStartDetail', { name: leadName }) : undefined,
                icon: <Icon name="sparkle" size={16} color={quiet} /> },
        ].map(choice => ({
            category: 'agents', ...choice,
            ...(choice.id === byPlan && !choice.subtitle && !('rightElement' in choice && choice.rightElement) ? { subtitle: t('session.planOutput.asThePlanSays') } : {}),
        }));
        const botItems = bots.flatMap((bot, index) => {
            const name = botNames[index];
            if (bot.serverId !== scope.serverId || !name) return [];
            const id = `bot:${bot.sessionId}`;
            assignments.set(id, { kind: 'bot', id: bot.sessionId, name });
            return [{ id, title: name, category: 'bots', icon: botMark(bot.serverId, bot.sessionId, quiet) }];
        });
        const personItems = [
            { accountId: scope.accountId, name: t('shareSheet.you'), note: undefined },
            ...people.people.filter(person => person.accountId !== scope.accountId),
        ].map(person => {
            const id = `person:${person.accountId}`;
            assignments.set(id, { kind: 'person', id: person.accountId, name: person.name });
            return { id, title: person.name, category: 'people', icon: <Icon name={PLAN_STEP_WHO_ICON.person} size={16} color={quiet} />,
                subtitle: person.accountId === scope.accountId ? undefined : canOfferTask ? t('sessionWork.cameBack.person.getsTask') : person.note };
        });
        const peopleControls: DropdownMenuItem[] = people.continuation ? [{
            id: 'people:more', title: people.continuation.label, category: 'people',
            disabled: people.continuation.loading, keepMenuOpen: true,
        }] : people.status === 'failed' ? [{
            id: 'people:retry', title: t('common.retry'), category: 'people', keepMenuOpen: true,
        }] : [];
        const statusRow: DropdownMenuItem[] = status?.modelSummary ? [{
            id: 'agents:status', title: status.modelSummary, category: 'agents', disabled: true,
        }] : status?.refreshProbe?.refreshErrorMessage ? [{
            id: 'agents:retry', title: t('common.retry'), subtitle: status.refreshProbe.refreshErrorMessage,
            category: 'agents', keepMenuOpen: true,
        }] : [];
        // What the plan says leads the menu.
        const planFirst = [...choices.filter(({ id }) => id === byPlan), ...choices.filter(({ id }) => id !== byPlan)];
        return [...planFirst, ...statusRow, ...botItems, ...(editingSavedBot ? [] : [...personItems, ...peopleControls])]
            .map(choice => ({ ...choice, testID: `plan-step-agent-option:${choice.id}`, checked: choice.id === pickedId }));
    };
    return (
        <View style={styles.anchor}>
            <DropdownMenu open={open} onOpenChange={setOpen} items={open ? items() : []} selectedId={pickedId}
                matchTriggerWidth={false} minWidth={250} gap={4} categoryTitles={categoryTitles} placement="bottom" popoverPhonePresentation="sheet" popoverAccessibilityLabel={title}
                trigger={({ open: shown, toggle }) => <RoundButton testID={`plan-step-agent:${taskId}`} size="small" display="inverted" title={label} textStyle={styles.name}
                    leading={mark} trailing={<Icon name="caret-down" size={11} color={quiet} />} expanded={shown} onPress={toggle} />}
                onSelect={id => {
                    const assignment = assignments.get(id);
                    if (assignment) onChoose(taskId, assignment);
                    else if (id === 'agents:retry') void refresh();
                    else if (id === 'people:more') people.continuation?.load();
                    else if (id === 'people:retry') people.retry?.();
                    else if (id === 'lead' || id === 'at_start') onChoose(taskId, id);
                    else if (options.some(option => option.id === id && !option.disabled)) onChoose(taskId, parseBackendTargetKeyV2(id));
                }}
            />
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    // As tall as the quiet line it stands in; the press area reaches past it.
    anchor: { alignSelf: 'flex-start', marginVertical: -5 },
    name: { color: theme.colors.text.secondary, ...Typography.variant('body') },
}));
