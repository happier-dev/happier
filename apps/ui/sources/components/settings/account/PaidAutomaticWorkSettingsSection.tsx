import * as React from 'react';

import { ACCOUNT_SETTINGS } from '@/components/settings/account/accountSettings';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { useSetting } from '@/sync/domains/state/storage';
import type { Settings } from '@/sync/domains/settings/settings';
import { t } from '@/text';

const setting = ACCOUNT_SETTINGS.settings.paidAutomaticWork;
type Policy = Settings['paidAutomaticWorkV1'];

function readAmount(input: string): number | undefined {
    const normalized = input.trim().replace(',', '.');
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(normalized)) return undefined;
    const value = Number(normalized);
    return Number.isFinite(value) ? value : undefined;
}

export const PaidAutomaticWorkSettingsSection = React.memo(function PaidAutomaticWorkSettingsSection() {
    const saved = useSetting('paidAutomaticWorkV1');
    const { ready, setSetting } = useSettingActionFeedback();
    const [modeEdit, setMode] = React.useState<Policy['mode']>();
    const [runEdit, setRun] = React.useState<string>();
    const [monthEdit, setMonth] = React.useState<string>();
    const mode = modeEdit ?? saved.mode;
    const run = runEdit ?? (saved.mode === 'bounded' ? String(saved.perRunUsd) : '');
    const month = monthEdit ?? (saved.mode === 'bounded' && saved.perMonthUsd !== undefined ? String(saved.perMonthUsd) : '');
    const perRunUsd = readAmount(run);
    const perMonthUsd = readAmount(month);
    const hasMonth = month.trim() !== '';
    const candidate: Policy | undefined = mode !== 'bounded' ? { mode }
        : perRunUsd === undefined || (hasMonth && perMonthUsd === undefined) ? undefined
        : { mode, perRunUsd, ...(perMonthUsd === undefined ? {} : { perMonthUsd }) };
    const edited = modeEdit !== undefined || runEdit !== undefined || monthEdit !== undefined;
    const [saving, save] = useHappyAction(async () => {
        if (!candidate || !await setSetting(setting, candidate)) return;
        setMode(undefined);
        setRun(undefined);
        setMonth(undefined);
    });
    const options = [
        { id: 'unlimited', label: t('settingsAccount.paidAutomaticWork.unlimited') },
        { id: 'bounded', label: t('settingsAccount.paidAutomaticWork.bounded') },
        { id: 'manual', label: t('settingsAccount.paidAutomaticWork.manual') },
    ] as const;
    const perRunLabel = t('settingsAccount.paidAutomaticWork.perRun');
    const perMonthLabel = t('settingsAccount.paidAutomaticWork.perMonth');
    const invalidAmount = t('settingsAccount.paidAutomaticWork.invalidAmount');
    return (
        <ItemGroup title={t('settingsAccount.paidAutomaticWork.section')}>
            <SettingAnchor setting={setting}>
                <SegmentedChoiceItem<Policy['mode']> testID="settings-account-paid-work" testIDPrefix="settings-account-paid-work"
                    title={t(setting.titleKey)} subtitle={t('settingsAccount.paidAutomaticWork.description')} subtitleLines={0}
                    options={options} value={mode} onChange={setMode} disabled={saving} />
            </SettingAnchor>
            {mode === 'bounded' ? (
                <>
                    <Item title={perRunLabel} accessoryLayout="adaptive" showChevron={false}
                        rightElement={<FieldTextInput testID="settings-account-paid-work-per-run"
                            accessibilityLabel={perRunLabel} value={run} onChangeText={setRun} inputMode="decimal" editable={!saving}
                            error={run.trim() !== '' && perRunUsd === undefined ? invalidAmount : undefined} />} />
                    <Item title={perMonthLabel} accessoryLayout="adaptive" showChevron={false}
                        rightElement={<FieldTextInput testID="settings-account-paid-work-per-month"
                            accessibilityLabel={perMonthLabel} value={month} onChangeText={setMonth} inputMode="decimal" editable={!saving}
                            error={hasMonth && perMonthUsd === undefined ? invalidAmount : undefined} />} />
                </>
            ) : null}
            {edited ? (
                <SectionContentRow>
                    <RoundButton testID="settings-account-paid-work-save" title={t('common.save')}
                        size="small" disabled={!ready || candidate === undefined} loading={saving} onPress={save} />
                </SectionContentRow>
            ) : null}
        </ItemGroup>
    );
});
