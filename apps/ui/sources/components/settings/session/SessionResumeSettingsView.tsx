import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { HappierReplayWritableMaxSeedCharsSchema } from '@happier-dev/protocol/sessions/replay-seed-budget';
import { readLlmTaskPermissionModeV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';
import { StyleSheet } from 'react-native-unistyles';
import { Icon } from '@/components/ui/icons/Icon';

import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Switch } from '@/components/ui/forms/Switch';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { LlmTaskRunnerPicker } from '@/components/settings/llmTasks/LlmTaskRunnerPicker';
import { resolvePreferredMachineId } from '@/components/settings/pickers/resolvePreferredMachineId';
import { useActiveServerAccountScope, useAuthoringMemoryField } from '@/sync/domains/state/storage';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useActiveMachineFacts } from '@/sync/store/hooks';
import { Typography } from '@/constants/Typography';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor, SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { SESSION_RESUME_SETTINGS } from '@/components/settings/session/sessionResumeSettings';

type ReplayStrategy = 'recent_messages' | 'summary_plus_recent';

function formatIntegerSettingValue(value: unknown): string {
    return typeof value === 'number' && Number.isFinite(value) ? String(Math.trunc(value)) : '';
}

/**
 * Replay's one size resolver, shared by every replayed seed (Replay and side questions): a draft the budget owner
 * accepts is written when it changed and shown normalized; anything else puts the stored value back.
 */
function commitReplayMaxSeedCharsDraft(draft: string, stored: unknown, write: (value: number) => void): string {
    const parsed = HappierReplayWritableMaxSeedCharsSchema.safeParse(Number(draft));
    if (!parsed.success) return formatIntegerSettingValue(stored);
    if (parsed.data !== stored) write(parsed.data);
    return String(parsed.data);
}

/** Replay summaries run where the person usually works: the preferred reachable machine of the active Account. */
function usePreferredMachineTarget(): Readonly<{ machineId: string | null; serverId: string | null }> {
    const machines = useActiveMachineFacts();
    const scope = useActiveServerAccountScope();
    const reachabilityRevision = useMachineReachabilityRevision(scope != null, scope ?? undefined);
    const recentMachinePaths = useAuthoringMemoryField('recentMachinePaths');
    const machineId = React.useMemo(() => resolvePreferredMachineId({ machines, scope,
        recentMachinePaths: Array.isArray(recentMachinePaths) ? recentMachinePaths : [] }) ?? null,
    [machines, recentMachinePaths, scope, reachabilityRevision]);
    return React.useMemo(() => ({ machineId, serverId: scope?.serverId ?? null }), [machineId, scope?.serverId]);
}

export const SessionResumeSettingsView = React.memo(function SessionResumeSettingsView() {
    const router = useRouter();
    const executionRunsEnabled = useFeatureEnabled('execution.runs');
    const [sessionReplayEnabled, setSessionReplayEnabled] = useSettingMutable('sessionReplayEnabled');
    const [sessionReplayStrategy, setSessionReplayStrategy] = useSettingMutable('sessionReplayStrategy');
    const [sessionReplayMaxSeedChars, setSessionReplayMaxSeedChars] = useSettingMutable('sessionReplayMaxSeedChars');
    const [sessionReplaySummaryRunnerV1, setSessionReplaySummaryRunnerV1] = useSettingMutable('sessionReplaySummaryRunnerV1');
    const summaryMachine = usePreferredMachineTarget();
    const [sideQuestionRunnerV1, setSideQuestionRunnerV1] = useSettingMutable('sideQuestionRunnerV1');
    const [sideQuestionReplayStrategy, setSideQuestionReplayStrategy] = useSettingMutable('sideQuestionReplayStrategy');
    const [sideQuestionReplayMaxSeedChars, setSideQuestionReplayMaxSeedChars] = useSettingMutable('sideQuestionReplayMaxSeedChars');
    const [sideQuestionTranscriptAccess, setSideQuestionTranscriptAccess] = useSettingMutable('sideQuestionTranscriptAccess');
    /**
     * "Summary + recent" only reaches the daemon as a summary when a runner is
     * forwarded, and the fork resolver forwards one only when execution runs
     * are on AND a runner is set. Either gap silently degrades the strategy to
     * recent-only, so the screen states the unmet requirement instead of
     * letting the user discover it from a fork that looks wrong.
     */
    // Unset means no summary (recent messages only); Auto or a chosen runner starts one.
    const summaryRunnerRequirement: 'satisfied' | 'needs_execution_runs' | 'needs_model' =
        !executionRunsEnabled
            ? 'needs_execution_runs'
            : sessionReplaySummaryRunnerV1 ? 'satisfied' : 'needs_model';
    const summaryRunnerRequirementNotice = summaryRunnerRequirement === 'needs_execution_runs'
        ? t('settingsSession.replayResume.summaryRunner.requiresExecutionRunsNotice')
        : summaryRunnerRequirement === 'needs_model'
            ? t('settingsSession.replayResume.summaryRunner.requiresModelNotice')
            : null;
    const replayStrategyOptions: Array<{ id: ReplayStrategy; label: string; description: string }> = [
        { id: 'recent_messages', label: t('settingsSessionPages.resume.strategyRecent'), description: t('settingsSession.replayResume.strategy.recentSubtitle') },
        {
            id: 'summary_plus_recent',
            label: t('settingsSessionPages.resume.strategySummary'),
            // Execution runs off is the one gap the user cannot close from this
            // screen, so it is disclosed before the choice rather than after.
            description: summaryRunnerRequirement === 'needs_execution_runs'
                ? `${t('settingsSession.replayResume.strategy.summaryRecentSubtitle')} ${t('settingsSession.replayResume.summaryRunner.requiresExecutionRunsNotice')}`
                : t('settingsSession.replayResume.strategy.summaryRecentSubtitle'),
        },
    ];
    const maxSeedCharsDescription = t('settingsSession.replayResume.maxSeedCharsDescription');
    const commitSessionReplayMaxSeedChars = React.useCallback(
        (draft: string) => commitReplayMaxSeedCharsDraft(draft, sessionReplayMaxSeedChars, setSessionReplayMaxSeedChars),
        [sessionReplayMaxSeedChars, setSessionReplayMaxSeedChars]);

    // Side questions take Replay's own size bound and resolver: one budget owner for every replayed seed.
    const commitSideQuestionReplayMaxSeedChars = React.useCallback(
        (draft: string) => commitReplayMaxSeedCharsDraft(draft, sideQuestionReplayMaxSeedChars, setSideQuestionReplayMaxSeedChars),
        [sideQuestionReplayMaxSeedChars, setSideQuestionReplayMaxSeedChars]);
    // A specific engine (not "Same as this session") forks only when it is the Session's own route; elsewhere it replays.
    const sideQuestionRunnerSpecific = sideQuestionRunnerV1 != null && !('mode' in sideQuestionRunnerV1);
    // With No tools the transcript read tool is never offered, so the access preference has nothing to grant.
    const sideQuestionToolsOff = readLlmTaskPermissionModeV1('side_question', sideQuestionRunnerV1?.permissionMode) === 'no_tools';
    const sideQuestionTranscriptEffective = sideQuestionTranscriptAccess && !sideQuestionToolsOff;
    const sideQuestionReplayStrategyOptions: Array<{ id: ReplayStrategy; label: string }> = [
        { id: 'recent_messages', label: t('settingsSessionPages.resume.strategyRecent') },
        { id: 'summary_plus_recent', label: t('settingsSessionPages.resume.strategySummary') },
    ];
    const sideQuestionSections = SESSION_RESUME_SETTINGS.settings;

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settingsSessionPages.resume.pageDescription')} />
            <SettingSection section={SESSION_RESUME_SETTINGS.sectionRefs.replay}>
                <ItemGroup title={t('settingsSession.replayResume.title')} description={t('settingsSession.replayResume.footer')}>
                    <SettingRow
                        setting={SESSION_RESUME_SETTINGS.settings.replayEnabled}
                        testID="settings-session-replay-enabled-item"
                        subtitle={sessionReplayEnabled ? t('settingsSession.replayResume.enabledSubtitleOn') : t('settingsSession.replayResume.enabledSubtitleOff')}
                        rightElement={<Switch value={sessionReplayEnabled} onValueChange={setSessionReplayEnabled} />}
                        showChevron={false}
                        onPress={() => setSessionReplayEnabled(!sessionReplayEnabled)}
                    />
                    {sessionReplayEnabled ? (
                        <SettingAnchor setting={SESSION_RESUME_SETTINGS.settings.replayStrategy}>
                            <SegmentedChoiceItem<ReplayStrategy>
                                testID="settings-session-replay-strategy"
                                testIDPrefix="settings-session-replay-strategy"
                                title={t(SESSION_RESUME_SETTINGS.settings.replayStrategy.titleKey)}
                                subtitleLines={0}
                                options={replayStrategyOptions}
                                value={sessionReplayStrategy === 'summary_plus_recent' ? 'summary_plus_recent' : 'recent_messages'}
                                onChange={setSessionReplayStrategy}
                            />
                        </SettingAnchor>
                    ) : null}
                    {sessionReplayEnabled && summaryRunnerRequirementNotice && sessionReplayStrategy === 'summary_plus_recent' ? (
                        <SectionContentRow testID="settings-session-replay-summaryRunner-requirement-row">
                            <Text testID="settings-session-replay-summaryRunner-requirement" style={styles.fieldNotice}>
                                {summaryRunnerRequirementNotice}
                            </Text>
                        </SectionContentRow>
                    ) : null}
                    {sessionReplayEnabled ? (
                        <SettingAnchor setting={SESSION_RESUME_SETTINGS.settings.maxSeedChars}>
                            <FieldValueItem
                                title={t(SESSION_RESUME_SETTINGS.settings.maxSeedChars.titleKey)}
                                subtitle={maxSeedCharsDescription}
                                subtitleLines={0}
                                kind="integer"
                                fieldTestID="settings-session-replay-maxSeedChars-input"
                                placeholder={t('settingsSession.replayResume.maxSeedCharsPlaceholder')}
                                value={formatIntegerSettingValue(sessionReplayMaxSeedChars)}
                                onCommit={commitSessionReplayMaxSeedChars}
                            />
                        </SettingAnchor>
                    ) : null}
                </ItemGroup>
            </SettingSection>
            {sessionReplayEnabled && executionRunsEnabled && sessionReplayStrategy === 'summary_plus_recent' ? (
                <SettingAnchor setting={SESSION_RESUME_SETTINGS.settings.summaryModel}>
                    <ItemGroup
                        title={t(SESSION_RESUME_SETTINGS.settings.summaryModel.titleKey)}
                        description={t('settingsSessionPages.resume.summaryModelDescription')}
                    >
                        <LlmTaskRunnerPicker
                            task="session_replay_summary"
                            value={sessionReplaySummaryRunnerV1 ?? null}
                            unsetMeansAuto={false}
                            onChange={setSessionReplaySummaryRunnerV1}
                            machineId={summaryMachine.machineId}
                            serverId={summaryMachine.serverId}
                            engineFieldTitle={null}
                            testIDPrefix="settings-session-replay-summaryRunner"
                        />
                    </ItemGroup>
                </SettingAnchor>
            ) : null}
            {executionRunsEnabled ? (
                <SettingSection section={SESSION_RESUME_SETTINGS.sectionRefs.sideQuestions}>
                    <ItemGroup title={t('sideQuestion.settings.title')} description={t('sideQuestion.settings.description')}>
                        <SettingAnchor setting={sideQuestionSections.sideQuestionRunner}>
                            <LlmTaskRunnerPicker
                                task="side_question"
                                leading="session"
                                value={sideQuestionRunnerV1}
                                onChange={setSideQuestionRunnerV1}
                                machineId={summaryMachine.machineId}
                                serverId={summaryMachine.serverId}
                                engineFieldTitle={t('sideQuestion.settings.answeredBy')}
                                engineFieldDescription={sideQuestionRunnerSpecific ? t('sideQuestion.settings.specificRunnerDescription')
                                    : t('sideQuestion.settings.sameAsSessionDescription')}
                                permissionTitle={t('sideQuestion.settings.tools')}
                                testIDPrefix="settings-session-sideQuestion-runner"
                            />
                        </SettingAnchor>
                        <SettingAnchor setting={sideQuestionSections.sideQuestionStartFrom}>
                            <SegmentedChoiceItem<ReplayStrategy>
                                testIDPrefix="settings-session-sideQuestion-strategy"
                                title={t(sideQuestionSections.sideQuestionStartFrom.titleKey)}
                                options={sideQuestionReplayStrategyOptions}
                                value={sideQuestionReplayStrategy === 'summary_plus_recent' ? 'summary_plus_recent' : 'recent_messages'}
                                onChange={setSideQuestionReplayStrategy}
                            />
                        </SettingAnchor>
                        <SettingAnchor setting={sideQuestionSections.sideQuestionReplaySize}>
                            <FieldValueItem
                                title={t(sideQuestionSections.sideQuestionReplaySize.titleKey)}
                                subtitle={maxSeedCharsDescription}
                                subtitleLines={0}
                                kind="integer"
                                fieldTestID="settings-session-sideQuestion-maxSeedChars-input"
                                placeholder={t('settingsSession.replayResume.maxSeedCharsPlaceholder')}
                                value={formatIntegerSettingValue(sideQuestionReplayMaxSeedChars)}
                                onCommit={commitSideQuestionReplayMaxSeedChars}
                            />
                        </SettingAnchor>
                        <SettingRow
                            setting={sideQuestionSections.sideQuestionTranscript}
                            testID="settings-session-sideQuestion-transcript"
                            subtitle={sideQuestionToolsOff ? t('sideQuestion.settings.fullTranscriptNoTools')
                                : sideQuestionTranscriptAccess ? t('sideQuestion.settings.fullTranscriptOn') : t('sideQuestion.settings.fullTranscriptOff')}
                            // The stored preference is kept for when tools come back; the row shows what applies now.
                            rightElement={<Switch value={sideQuestionTranscriptEffective} disabled={sideQuestionToolsOff}
                                onValueChange={setSideQuestionTranscriptAccess} />}
                            disabled={sideQuestionToolsOff}
                            showChevron={false}
                            onPress={() => setSideQuestionTranscriptAccess(!sideQuestionTranscriptAccess)}
                        />
                    </ItemGroup>
                </SettingSection>
            ) : null}
            <ItemGroup title={t('settingsSessionPages.resume.handoffSection')}>
                <SettingRow
                    icon={<Icon name="arrows-left-right" />}
                    setting={SESSION_RESUME_SETTINGS.settings.handoff}
                    onPress={() => router.push(SETTINGS_ROUTES.handoff)}
                />
            </ItemGroup>
        </ItemList>
    );
});

const styles = StyleSheet.create((theme) => ({
    fieldNotice: {
        ...Typography.variant('body'),
        color: theme.colors.state.warning.textForeground,
    },
}));

export default SessionResumeSettingsView;
