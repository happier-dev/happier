import * as React from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { formatBackendTargetKeyV2, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { PlanOutputV1, PlanStepAgentV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { buildSessionAgentPickerOptions, resolveSessionAgentPickerOptionIcon } from '@/components/sessions/agentPicker/buildSessionAgentPickerOptions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { PlanCardStep, PlanStepAgentChoice, PlanStepAgentPicker } from './planCardModel';
import { canCopyPlanTasks, canSavePlanTasks } from './planTaskSaveState';
import type { usePlanTaskSave } from './usePlanTaskSave';

export const planTaskStepId = (taskId: string) => `task:${taskId}:title`;

function usePlanStepAgents(
    tasks: PlanOutputV1['tasks'], serverId?: string | null, scope?: ServerAccountScope, onChoose?: PlanStepAgentChoice, stepIdOf = planTaskStepId,
    /** The plan as its Agent wrote it, before anybody chose. */
    authored: PlanOutputV1['tasks'] = tasks,
) {
    const { entries } = useRoleEngineCatalog(serverId, scope);
    const identityScope = { machineId: null, serverId: serverId ?? null, current: scope !== undefined };
    const byStep = new Map(tasks?.map(task => [stepIdOf(task.id), task]));
    const targets = new Map(entries.map(entry => [entry.backendTargetKey, entry]));
    const decorate = (steps: readonly PlanCardStep[]): PlanCardStep[] => steps.map(step => {
        const task = byStep.get(step.id);
        if (!task) return step;
        const { agent } = task;
        if (agent === undefined || agent === 'at_start') return { ...step, who: { kind: 'atStart' } };
        if (agent === 'lead') return { ...step, who: { kind: 'lead' } };
        const target = targets.get(formatBackendTargetKeyV2(agent));
        const name = target?.title ?? (agent.kind === 'agent' ? agent.definitionId ?? agent.identity.localId : agent.backendId);
        return { ...step, who: { kind: 'agent', name, mark: target ? resolveSessionAgentPickerOptionIcon(target, identityScope) : null } };
    });
    const renderPicker: PlanStepAgentPicker | undefined = onChoose ? (stepId, label, mark) => {
        const task = byStep.get(stepId);
        const planned = authored?.find(({ id }) => id === task?.id)?.agent;
        // Where the plan itself says this chat there is nothing to choose.
        return task && !(planned === 'lead' && task.agent === 'lead') ? (
            <StepAgentPicker taskId={task.id} title={task.title} planned={planned} label={label} mark={mark} agent={task.agent}
                entries={entries} identityScope={identityScope} onChoose={onChoose} />
        ) : null;
    } : undefined;
    return { decorate, renderPicker };
}

type AgentPicks = ReadonlyMap<string, PlanStepAgentV1>;
type OfferPicks = ReadonlyMap<string, AgentPicks>;
const drafts = new WeakMap<ServerAccountScopeLifetime, StoreApi<OfferPicks>>();
const emptyDrafts = createStore<OfferPicks>(() => new Map());

function accountDrafts(account: ServerAccountScopeLifetime) {
    const existing = drafts.get(account);
    if (existing) return existing;
    const store = createStore<OfferPicks>(() => new Map());
    drafts.set(account, store);
    account.onRetire(() => store.setState(new Map(), true));
    return store;
}

/** One press-time Task projection for the label, Save and Start. An edit of the plan's words starts from it too. */
export function usePlanStepAgentDraft({ tasks, taskSave, serverId, editable, version, stepIdOf }: Readonly<{
    tasks: PlanOutputV1['tasks'];
    taskSave: ReturnType<typeof usePlanTaskSave> | null;
    serverId?: string | null;
    editable: boolean;
    version?: number | readonly [requestId: string, createdAt?: number | null];
    stepIdOf?: typeof planTaskStepId;
}>) {
    const account = taskSave?.account;
    const saved = taskSave?.saved;
    const store = account ? accountDrafts(account) : emptyDrafts;
    const key = JSON.stringify([taskSave?.draftAddress, version]);
    const selected = useStore(store, offers => offers.get(key));
    const copying = taskSave ? canCopyPlanTasks(taskSave.state) : false;
    const choose: PlanStepAgentChoice | undefined = account && taskSave && editable && (canSavePlanTasks(taskSave.state) || copying)
        ? (taskId, agent) => {
            if (!account.isCurrent()) return;
            store.setState(offers => new Map(offers).set(key, new Map(offers.get(key)).set(taskId, agent)), true);
        } : undefined;
    const draftTasks = React.useMemo(() => selected && tasks ? tasks.map(task => {
        const agent = selected.get(task.id);
        return agent === undefined ? task : { ...task, agent };
    }) : tasks, [tasks, selected]);
    const shownTasks = React.useMemo(() => {
        if (!saved || copying) return draftTasks;
        const byId = new Map(saved.tasks.map(task => [task.planTaskId, task]));
        return draftTasks?.map(task => {
            const savedTask = byId.get(task.id);
            return savedTask ? { ...task, agent: savedTask.agent } : task;
        });
    }, [copying, draftTasks, saved]);
    return { ...usePlanStepAgents(shownTasks, serverId, account?.scope, choose, stepIdOf, tasks), draftTasks };
}

const agentKey = (agent: PlanStepAgentV1 | undefined) => agent === undefined || typeof agent === 'string' ? agent ?? 'at_start' : formatBackendTargetKeyV2(agent);

function StepAgentPicker({ taskId, title, planned, label, mark, agent, entries, identityScope, onChoose }: Readonly<{
    taskId: string;
    title: string;
    planned?: PlanStepAgentV1;
    label: string;
    mark?: React.ReactNode;
    agent?: PlanStepAgentV1;
    entries: Parameters<typeof buildSessionAgentPickerOptions>[0]['entries'];
    identityScope: Parameters<typeof buildSessionAgentPickerOptions>[0]['identityScope'];
    onChoose: PlanStepAgentChoice;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const quiet = theme.colors.text.secondary;
    const items = (): DropdownMenuItem[] => {
        const agents = buildSessionAgentPickerOptions({
            entries, identityScope, resolvePresentation: () => ({ disabled: false, muted: false }), resolveBehavior: () => ({}),
        }).map(({ id, label: name, icon }) => ({ id, title: name, icon }));
        const byPlan = planned === undefined ? null : agentKey(planned);
        const choices = [
            { id: 'lead', title: t('session.planOutput.thisChat'), icon: <Icon name="chat-circle" size={16} color={quiet} /> },
            // The list of Agents can be long; this choice stays in sight above it.
            { id: 'at_start', title: t('session.planOutput.chosenAtStart'), subtitle: t('session.planOutput.chosenAtStartDetail'),
                icon: <Icon name="sparkle" size={16} color={quiet} /> },
            ...agents,
        ].map(choice => ({
            ...choice, testID: `plan-step-agent-option:${choice.id}`, checked: choice.id === agentKey(agent), category: t('agentInput.chipPicker.agentsTitle'),
            ...(choice.id === byPlan ? { subtitle: t('session.planOutput.asThePlanSays') } : {}),
        }));
        // What the plan says leads the menu.
        return [...choices.filter(({ id }) => id === byPlan), ...choices.filter(({ id }) => id !== byPlan)];
    };
    return (
        <View style={styles.anchor}>
            <DropdownMenu open={open} onOpenChange={setOpen} items={open ? items() : []} selectedId={agentKey(agent)}
                matchTriggerWidth={false} minWidth={250} gap={4} showCategoryTitles placement="bottom" popoverPhonePresentation="sheet" popoverAccessibilityLabel={title}
                trigger={({ open: shown, toggle }) => <RoundButton testID={`plan-step-agent:${taskId}`} size="small" display="inverted" title={label} textStyle={styles.name}
                    leading={mark} trailing={<Icon name="caret-down" size={11} color={quiet} />} expanded={shown} onPress={toggle} />}
                onSelect={id => onChoose(taskId, id === 'lead' || id === 'at_start' ? id : parseBackendTargetKeyV2(id))}
            />
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    // As tall as the quiet line it stands in; the press area reaches past it.
    anchor: { alignSelf: 'flex-start', marginVertical: -5 },
    name: { color: theme.colors.text.secondary, ...Typography.variant('body') },
}));
