import * as React from 'react';
import { resolveCodingPromptBehaviorV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { LlmTaskRunnerChoiceV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { resolveLlmTaskRunnerChoiceV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { useMachineMemorySettings } from '@/components/settings/memory/useMachineMemorySettings';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { SOURCE_CONTROL_SETTINGS } from '@/components/settings/sourceControl/sourceControlSettings';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor, SettingRow, SettingSection, useRequestedSettingAnchor } from '@/components/settings/shell/SettingRow';
import { SettingTextInput } from '@/components/settings/shell/SettingTextInput';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import { useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { BACKGROUND_RUNNER_SETTINGS, BACKGROUND_TASKS_SETTINGS } from './backgroundTasksSettings';
import { LlmTaskRunnerPicker } from './LlmTaskRunnerPicker';
import { backgroundRunnerSummary } from './backgroundRunnerSummary';
import { getSessionTitleGeneratorChoices, readSessionTitleGeneratorChoice } from './sessionTitleGeneratorChoices';

const refs = BACKGROUND_TASKS_SETTINGS.settings;

function MemoryRunnerEditor({ memory, backgroundDefault }: Readonly<{
    memory: ReturnType<typeof useMachineMemorySettings>;
    backgroundDefault: LlmTaskRunnerChoiceV1 | null | undefined;
}>) {
    const { administrationTargetSelection, executionTarget: target, access, settings, writeHintRunner } = memory;
    const { ready, approval } = memory.action;
    const choice = settings.hints.summarizerRunner;
    const effectiveChoice = resolveLlmTaskRunnerChoiceV1({ task: 'memory_hints', taskChoice: choice, backgroundDefault });
    const disabled = !ready || approval.approvalPending;
    function update(summarizerRunner: LlmTaskRunnerChoiceV1 | null | undefined) {
        void writeHintRunner(summarizerRunner);
    }
    return <SettingAnchor settings={[refs.memoryModel, refs.memoryPermissions]}>
        <>
            <MachineAdministrationTargetSelector selection={administrationTargetSelection} testIDPrefix="background-tasks-memory-machine" presentation="chip" />
            {access !== 'ready' ? <Item title={t(access === 'pending' ? 'common.loading' : 'common.unavailable')} /> : <>
                <LlmTaskRunnerPicker task="memory_hints" value={effectiveChoice} onChange={update} unsetMeansAuto={choice !== null} disabled={disabled}
                    machineId={target?.machine.id ?? null} serverId={target?.serverId ?? null}
                    testIDPrefix="background-tasks-memory-runner" />
                {choice !== undefined && <Item title={t('settingsBackgroundTasks.useDefault')} disabled={disabled} onPress={() => update(undefined)} />}
                {choice !== null && <Item title={t('settingsBackgroundTasks.turnOff')} disabled={disabled} onPress={() => update(null)} />}
                {approval.approvalPending ? <ActionApprovalPendingNotice message={t('secrets.catalog.approvalPending')}
                    onOpenApproval={approval.openApproval} /> : null}
            </>}
        </>
    </SettingAnchor>;
}

export function BackgroundTasksSettingsView() {
    const router = useRouter();
    const memoryEnabled = useFeatureEnabled('memory.search');
    const scmEnabled = useFeatureEnabled('scm.writeOperations');
    const selection = useMachineAdministrationTargetSelection(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    const target = selection.resolveExecutionTarget();
    const defaultRunner = useSetting('backgroundTasksDefaultRunnerV1');
    const titleRunner = useSetting('sessionTitleRunnerV1');
    const commitRunner = useSetting('scmCommitMessageGeneratorRunnerV1');
    const commitMessagesOn = useSetting('scmCommitMessageGeneratorEnabled');
    const voiceRunner = useSetting('voiceCleanupRunnerV1');
    const codingPromptBehaviorV1 = useSetting('codingPromptBehaviorV1');
    const behavior = resolveCodingPromptBehaviorV1({ codingPromptBehaviorV1 });
    const instructions = behavior.sessionTitleInstructions;
    const titleGenerator = readSessionTitleGeneratorChoice(behavior);
    const backgroundTitleNote = titleGenerator === 'background' ? undefined : t('settingsBackgroundTasks.titleBackgroundOnly');
    const [titleMenuOpen, setTitleMenuOpen] = React.useState(false);
    const titleChoices = getSessionTitleGeneratorChoices();
    const { setSetting } = useSettingActionFeedback();
    const requested = useRequestedSettingAnchor();
    const revealedRunner = requested === refs.memoryModel.anchor || requested === refs.memoryPermissions.anchor
        ? refs.memoryRunner.anchor : requested;
    const [expansion, setExpansion] = React.useState<{ request: string | null; anchor: string | null }>();
    const expanded = expansion?.request === requested ? expansion.anchor : revealedRunner;
    const memory = useMachineMemorySettings({ enabled: memoryEnabled });

    const visibleRunners = BACKGROUND_RUNNER_SETTINGS.filter(({ task }) =>
        (task !== 'memory_hints' || memoryEnabled) && (task !== 'scm_commit_message' || scmEnabled));
    const rows = [{ task: null, setting: refs.defaultRunner }, ...visibleRunners];
    const byAnchor: Record<string, LlmTaskRunnerChoiceV1 | null | undefined> = {
        [refs.defaultRunner.anchor]: defaultRunner,
        [refs.sessionTitleRunner.anchor]: titleRunner,
        [refs.commitMessageRunner.anchor]: commitMessagesOn ? commitRunner : null,
        [refs.voiceCleanupRunner.anchor]: voiceRunner === 'inherit' ? undefined : voiceRunner,
        [refs.memoryRunner.anchor]: memory.settings.hints.summarizerRunner,
    };
    const renderRunner = ({ task, setting }: (typeof rows)[number]) => {
        const open = expanded === setting.anchor;
        const choice = byAnchor[setting.anchor];
        const isDefault = task === null;
        const isVoice = task === 'voice_cleanup';
        const isMemory = task === 'memory_hints';
        const isCommit = task === 'scm_commit_message';
        const off = isVoice ? voiceRunner === null : isCommit ? !commitMessagesOn : isMemory && choice === null;
        const usesDefault = !isDefault && !off && choice == null;
        const effectiveChoice = task ? resolveLlmTaskRunnerChoiceV1({
            task, taskChoice: usesDefault ? undefined : off ? null : choice, backgroundDefault: defaultRunner,
        }) : choice;
        const summary = isMemory && memory.access !== 'ready' ? t('settingsBackgroundTasks.perMachine')
            : backgroundRunnerSummary(isVoice && usesDefault ? effectiveChoice : choice, isDefault ? 'auto' : off ? 'off' : 'inherit');
        const choose = async (next: LlmTaskRunnerChoiceV1 | null) => {
            const saved = await setSetting(setting, isVoice && next === null ? 'inherit' : projectNativeJsonValueForTransport(next));
            if (saved && isCommit && off) await setSetting(SOURCE_CONTROL_SETTINGS.settings.commitMessageGenerator, true);
        };
        // The runner row is a disclosure: it announces whether its choices are open and the choices follow it.
        return <ExpandableItem key={setting.anchor} expanded={open}
            onExpandedChange={next => setExpansion({ request: requested, anchor: next ? setting.anchor : null })}
            header={({ headerProps }) => <SettingRow setting={setting} {...headerProps} testID={`background-tasks-${setting.anchor}`}
                subtitle={setting === refs.sessionTitleRunner ? backgroundTitleNote : undefined}
                detail={summary} />}>
            {isMemory ? <MemoryRunnerEditor memory={memory} backgroundDefault={defaultRunner} /> : <>
                <LlmTaskRunnerPicker task={task} value={effectiveChoice} unsetMeansAuto={!off}
                    machineId={target?.machine.id ?? null} serverId={target?.serverId ?? null}
                    onChange={next => { void choose(next); }}
                    testIDPrefix={`background-tasks-${task ?? 'default-runner'}`} />
                {!usesDefault && (!isDefault || choice != null) && <Item
                    title={t(isDefault ? 'settingsBackgroundTasks.resetToAuto' : 'settingsBackgroundTasks.useDefault')}
                    onPress={() => { void choose(null); }} />}
                {(isVoice || isCommit) && !off && <Item title={t('settingsBackgroundTasks.turnOff')}
                    onPress={() => { void (isVoice ? setSetting(setting, null)
                        : setSetting(SOURCE_CONTROL_SETTINGS.settings.commitMessageGenerator, false)); }} />}
            </>}
        </ExpandableItem>;
    };
    // The generator choice decides how titles are made, so it sits directly above the Session titles runner it governs.
    const titleGeneratorRow = <SettingAnchor key={refs.sessionTitleGenerator.anchor} setting={refs.sessionTitleGenerator}>
        <DropdownMenu
            open={titleMenuOpen} onOpenChange={setTitleMenuOpen}
            variant="selectable" search={false} showCategoryTitles={false}
            matchTriggerWidth connectToTrigger rowKind="item"
            selectedId={titleGenerator} items={titleChoices}
            itemTrigger={{
                title: t(refs.sessionTitleGenerator.titleKey),
                itemProps: { testID: 'background-tasks-session-title-generator', accessoryLayout: 'adaptive' },
            }}
            onSelect={id => {
                if (id !== titleGenerator && titleChoices.some(choice => choice.id === id)) {
                    void setSetting(refs.sessionTitleGenerator, id);
                }
                setTitleMenuOpen(false);
            }}
        />
    </SettingAnchor>;
    // Three sections, as a person reads the page: what runs every task by default, each task's own choice,
    // and the instructions added to a task's prompt.
    return <ItemList>
        <SettingsPageHeader description={t('settingsBackgroundTasks.description')} />
        <SettingSection section={BACKGROUND_TASKS_SETTINGS.sectionRefs.runners}>
            <ItemGroup title={t('settingsBackgroundTasks.runsOnTitle')} description={t('settingsBackgroundTasks.runsOnDescription')}
                action={<MachineAdministrationTargetSelector selection={selection} testIDPrefix="background-tasks-machine" presentation="chip" />}>
                {rows.slice(0, 1).map(renderRunner)}
            </ItemGroup>
            <ItemGroup title={t('settingsBackgroundTasks.tasksTitle')} description={t('settingsBackgroundTasks.tasksDescription')}>
                {rows.slice(1).flatMap(row => row.setting === refs.sessionTitleRunner ? [titleGeneratorRow, renderRunner(row)] : [renderRunner(row)])}
            </ItemGroup>
            <ItemGroup title={t('settingsBackgroundTasks.instructionsTitle')} description={t('settingsBackgroundTasks.instructionsDescription')}>
                <SettingRow setting={refs.sessionTitleInstructions} subtitle={backgroundTitleNote}
                    accessoryLayout="stacked" showChevron={false}
                    rightElement={<SettingTextInput accessibilityLabel={t(refs.sessionTitleInstructions.titleKey)} value={instructions ?? ''}
                        multiline autoCapitalize="sentences" onCommit={next => setSetting(refs.sessionTitleInstructions, next)} />} />
            </ItemGroup>
        </SettingSection>
        {/* Where the runners' keys live: a destination, so it stands apart from the decisions above with its page's mark. */}
        <ItemGroup>
            <Item testID="background-tasks-open-credentials" icon={<Icon name="key" />} title={t('settingsBackgroundTasks.openCredentials')}
                onPress={() => router.push(SETTINGS_ROUTES.connectedServices)} />
        </ItemGroup>
    </ItemList>;
}
