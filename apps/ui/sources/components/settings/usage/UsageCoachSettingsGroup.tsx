import * as React from 'react';
import { USAGE_COACH_DETECTOR_IDS } from '@happier-dev/protocol/usage/coach/coachFinding';
import type { UsageCoachPreferencesV1 } from '@happier-dev/protocol/account/settings/usageCoachPreferencesV1';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { useHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { getServerProfileById, listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { t } from '@/text';
import { USAGE_SETTINGS } from './usageSettings';
import { UsageWidgetPageAuthorityContext, useUsageAccountSettingRead } from './widgets/usageWidgetPageContext';
import { useCurrentUiContextLocalCommands, type CurrentUiContextCommandInvocation, type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

const MODEL_MODES = ['off', 'suggest_with_estimates', 'complete_only'] as const;

/** The rows of Coach's Configure checks disclosure, which names them. Mounted only while it is open; the Account declaration owns all persistence/approval. */
export function UsageCoachSettingsGroup(props: Readonly<{ serverId: string; testID: string }>) {
    useServerProfilesGeneration();
    const home = useHomeSentenceLabel(getServerProfileById(props.serverId));
    const scope = listServerProfiles().length > 1
        ? t('usage.board.coach.accountScopeHome', { home })
        : t('usage.board.coach.accountScope');
    const accountLifetime = React.useContext(UsageWidgetPageAuthorityContext);
    const { shown: preferences, status, retry } = useUsageAccountSettingRead('usageCoachPreferencesV1');
    const { setSetting, isCurrent } = useSettingActionFeedback({ serverId: props.serverId, accountLifetime });
    const [modelOpen, setModelOpen] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const saveInFlight = React.useRef(false);
    const write = async (next: UsageCoachPreferencesV1, invocation: CurrentUiContextCommandInvocation) => {
        if (saveInFlight.current || !isCurrent()) return false;
        // Every choice saves the whole document. Hold other choices until the saved value is available.
        saveInFlight.current = true;
        setSaving(true);
        try {
            return await setSetting(USAGE_SETTINGS.settings.coachPreferences, {
                v: next.v, disabledChecks: next.disabledChecks, modelSuggestion: next.modelSuggestion,
            }, { invocation });
        } finally {
            saveInFlight.current = false;
            setSaving(false);
        }
    };
    const modelMode = preferences.disabledChecks.includes('model_misfit') ? 'off' : preferences.modelSuggestion;
    const checks = USAGE_COACH_DETECTOR_IDS.filter(id => id !== 'model_misfit');
    const commands = useCurrentUiContextLocalCommands(status !== 'ready' ? [] : [
        ...checks.map<CurrentUiContextLocalCommand>(id => ({ key: `check:${id}`, title: t(`usage.board.coach.detector_${id}`),
            invoke: (input, _context, invocation) => {
                const enabled = !preferences.disabledChecks.includes(id);
                const next = typeof input === 'boolean' ? input : !enabled;
                return write({ ...preferences, disabledChecks: next ? preferences.disabledChecks.filter(check => check !== id)
                    : [...preferences.disabledChecks.filter(check => check !== id), id] }, invocation);
            } })),
        { key: 'model-menu', title: t('usage.board.coach.detector_model_misfit'),
            invoke: (input) => setModelOpen(current => typeof input === 'boolean' ? input : !current) },
        ...(modelOpen ? MODEL_MODES.map<CurrentUiContextLocalCommand>(modelSuggestion => ({ key: `model:${modelSuggestion}`,
            title: `${t('usage.board.coach.detector_model_misfit')}: ${t(`usage.board.coach.modelMode_${modelSuggestion}`)}`,
            invoke: async (_input, _context, invocation) => {
                const result = await write({ ...preferences, disabledChecks: preferences.disabledChecks.filter(id => id !== 'model_misfit'), modelSuggestion }, invocation);
                setModelOpen(false);
                return result;
            } })) : []),
    ]);
    // Every choice saves the whole document, so nothing can be chosen before it was read.
    if (status !== 'ready') return <ItemGroup header="none" surface="none" accessibilityLabel={t('usage.board.coach.configure')}>
        <ItemLoadStateRows testID={`${props.testID}.settings`} rows={checks.length + 1} lines={1} accessibilityLabel={t('usage.board.coach.configure')}
            state={status === 'failed' ? { kind: 'failed', reason: t('common.requestFailed'), onRetry: retry } : { kind: 'loading' }} />
    </ItemGroup>;
    return <SettingAnchor setting={USAGE_SETTINGS.settings.coachPreferences}>
        <ItemGroup header="none" surface="none" accessibilityLabel={t('usage.board.coach.configure')}>
            <SectionContentRow><Text variant="meta">{scope}</Text></SectionContentRow>
            {checks.map(id => {
                const enabled = !preferences.disabledChecks.includes(id);
                const choose = (value: boolean) => { void commands.invoke(`check:${id}`, value); };
                return <Item key={id} testID={`${props.testID}.check.${id}`} title={t(`usage.board.coach.detector_${id}`)}
                    showChevron={false} disabled={saving} onPress={() => choose(!enabled)}
                    rightElement={<Switch value={enabled} disabled={saving} onValueChange={choose} testID={`${props.testID}.check.${id}.toggle`} />} />;
            })}
            <DropdownMenu testID={`${props.testID}.model`} open={modelOpen} closeOnSelect={false} onOpenChange={setModelOpen}
                selectedId={modelMode} itemTrigger={{ title: t('usage.board.coach.detector_model_misfit'),
                    subtitle: t('usage.board.coach.modelEvidenceDescription'), showSelectedSubtitle: false,
                    itemProps: { accessoryLayout: 'adaptive', subtitleLines: 0, disabled: saving } }}
                items={MODEL_MODES.map(id => ({ id, title: t(`usage.board.coach.modelMode_${id}`), disabled: saving }))}
                onSelect={choice => {
                    const modelSuggestion = MODEL_MODES.find(mode => mode === choice);
                    if (!modelSuggestion) return;
                    void commands.invoke(`model:${modelSuggestion}`);
                }} />
        </ItemGroup>
    </SettingAnchor>;
}
