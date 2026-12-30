import * as React from 'react';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { SettingTextInput } from '@/components/settings/shell/SettingTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveTmuxSettings, type TerminalHost } from '@/sync/domains/settings/terminalSettings';
import { useSettingsSelector } from '@/sync/store/hooks';
import { t } from '@/text';

import { machineTerminalHostLabel, useMachineTerminalHostChoice } from './useMachineTerminalHostChoice';

/**
 * How new sessions on this machine use a terminal host (Terminal sub-page): follow the account's host,
 * or choose a host here. tmux options are editable whenever tmux applies. Changes go through the
 * keyed `machines.terminal.host` setting, so they are the same Action an agent would use.
 */
export const MachineTerminalSettingsSection = React.memo(function MachineTerminalSettingsSection(props: Readonly<{
    machineId: string;
    serverId: string;
    /** Whether the machine reported tmux; `null` while unknown. */
    tmuxAvailable: boolean | null;
}>) {
    const { machineId, tmuxAvailable } = props;
    const stopExecution = useMountedActionExecution(props.serverId);
    const hostChoice = useMachineTerminalHostChoice({ serverId: props.serverId, machineId, tmuxAvailable });
    const { value: selectedMachineTerminalHost, fixedReason, setOverridden } = hostChoice;
    const hostOverridden = hostChoice.overridden && !fixedReason;
    const tmuxOptions = useSettingsSelector(settings => resolveTmuxSettings(settings, machineId),
        ['sessionTerminalHostByMachineId', 'sessionTmuxByMachineId', 'sessionTmuxOptionsByMachineId',
            'sessionTmuxSessionName', 'sessionTmuxIsolated', 'sessionTmuxTmpDir']);

    const updateTmuxOptions = React.useCallback(async (patch: Partial<typeof tmuxOptions>) => {
        if (!machineId) return false;
        try {
            const result = await stopExecution.execute('settings.set', { anchor: 'machines.terminal.host', key: machineId,
                value: { tmux: patch } });
            if (!result.ok) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(result, t('common.requestFailed')));
            return result.ok;
        } catch {
            Modal.alert(t('common.error'), t('common.unavailable'));
            return false;
        }
    }, [machineId, stopExecution]);

    return (
        <ItemGroup title={t('settingsSessionPages.runtime.terminalSection')} description={fixedReason ?? t('settingsSessionPages.runtime.pageDescription')}>
            {!fixedReason && <Item
                title={t('machine.tmux.overrideTitle')}
                subtitle={hostOverridden ? t('machine.tmux.overrideEnabledSubtitle') : t('machine.tmux.overrideDisabledSubtitle')}
                rightElement={<Switch value={hostOverridden} onValueChange={setOverridden} />}
                showChevron={false}
                onPress={() => setOverridden(!hostOverridden)}
            />}

            {!hostOverridden && (
                <Item
                    testID="machine-terminal-effective-host"
                    title={t('settingsSessionPages.runtime.terminalHostTitle')}
                    subtitle={machineTerminalHostLabel(selectedMachineTerminalHost)}
                    mode="info"
                    showChevron={false}
                />
            )}

            {hostOverridden && (
                <SegmentedChoiceItem<TerminalHost>
                    title={t('settingsSessionPages.runtime.terminalHostTitle')}
                    options={hostChoice.options}
                    value={selectedMachineTerminalHost}
                    onChange={hostChoice.select}
                />
            )}

            {selectedMachineTerminalHost === 'tmux' && (
                <>
                    <Item
                        title={t('profiles.tmuxSession')}
                        subtitle={t('common.optional')}
                        showChevron={false}
                        mode="info"
                        accessoryLayout="adaptive"
                        rightElement={(
                            <SettingTextInput
                                key={machineId}
                                accessibilityLabel={t('profiles.tmuxSession')}
                                placeholder={t('profiles.tmux.sessionNamePlaceholder')}
                                value={tmuxOptions.sessionName}
                                onCommit={(value) => updateTmuxOptions({ sessionName: value })}
                                autoCapitalize="none"
                                monospace
                            />
                        )}
                    />

                    <Item
                        title={t('profiles.tmux.isolatedServerTitle')}
                        subtitle={tmuxOptions.isolated ? t('profiles.tmux.isolatedServerEnabledSubtitle') : t('profiles.tmux.isolatedServerDisabledSubtitle')}
                        rightElement={<Switch value={tmuxOptions.isolated} onValueChange={(next) => { void updateTmuxOptions({ isolated: next }); }} />}
                        showChevron={false}
                        onPress={() => { void updateTmuxOptions({ isolated: !tmuxOptions.isolated }); }}
                    />

                    {tmuxOptions.isolated && (
                        <Item
                            title={t('profiles.tmuxTempDir')}
                            subtitle={t('common.optional')}
                            showChevron={false}
                            mode="info"
                            accessoryLayout="adaptive"
                            rightElement={(
                                <SettingTextInput
                                    key={machineId}
                                    accessibilityLabel={t('profiles.tmuxTempDir')}
                                    placeholder={t('profiles.tmux.tempDirPlaceholder')}
                                    value={tmuxOptions.tmpDir ?? ''}
                                    normalize={value => value.trim().length > 0 ? value : ''}
                                    onCommit={(value) => updateTmuxOptions({ tmpDir: value || null })}
                                    autoCapitalize="none"
                                    monospace
                                />
                            )}
                        />
                    )}
                </>
            )}
        </ItemGroup>
    );
});
