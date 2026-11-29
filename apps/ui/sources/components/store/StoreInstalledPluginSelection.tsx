import * as React from 'react';
import { View } from 'react-native';
import { ListSelectionActionBar } from '@happier-dev/plugin-ui/components';
import type { HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';
import { projectInstalledPluginLifecycleCapabilities, type InstalledPluginEntry } from '@/components/settings/plugins/model/pluginMarketplaceModel';
import type { InstalledPluginActionId, PluginRoutineOperationSettlement } from '@/components/settings/plugins/model/usePluginSettingsScreenState';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';

/** Selection supplies operands only; the existing plugin controller owns every review, effect and result. */
export function StoreInstalledPluginSelection(props: Readonly<{
    store: HappierListMultiSelectionStore;
    plugins: readonly InstalledPluginEntry[];
    enabled: boolean;
    isPluginActionInFlight: (pluginId: string) => boolean;
    onRunAction: (action: InstalledPluginActionId, pluginId: string) => void | Promise<PluginRoutineOperationSettlement | null>;
    renderOutcome: (settlement: PluginRoutineOperationSettlement) => React.ReactNode;
}>) {
    const selection = React.useSyncExternalStore(props.store.subscribe, props.store.getSnapshot, props.store.getSnapshot);
    const [active, setActive] = React.useState<'update' | 'uninstall' | null>(null);
    const running = React.useRef(false);
    const [outcomes, setOutcomes] = React.useState<readonly Readonly<{ plugin: InstalledPluginEntry; settlement: PluginRoutineOperationSettlement }>[]>([]);
    const byId = React.useMemo(() => new Map(props.plugins.map(plugin => [plugin.pluginId, plugin])), [props.plugins]);
    const selected = [...selection.selectedKeys].map(key => byId.get(key)).filter((plugin): plugin is InstalledPluginEntry => plugin !== undefined);
    const available = (action: 'update' | 'uninstall') => props.enabled && selected.length === selection.count && selected.length > 0
        && selected.every(plugin => !props.isPluginActionInFlight(plugin.pluginId)
            && projectInstalledPluginLifecycleCapabilities(plugin)[action === 'update' ? 'canUpdate' : 'canUninstall']);
    const run = async (action: string, keys: readonly string[]) => {
        if ((action !== 'update' && action !== 'uninstall') || running.current || !available(action)) return;
        const plugins = keys.map(key => byId.get(key)).filter((plugin): plugin is InstalledPluginEntry => plugin !== undefined);
        running.current = true;
        setActive(action);
        try {
            if (action === 'uninstall' && !await Modal.confirm(t('settingsPlugins.bulkRemoveTitle', { count: plugins.length }),
                t('settingsPlugins.bulkRemoveBody', { count: plugins.length }), { confirmText: t('settingsPlugins.uninstall'), destructive: true })) return;
            setOutcomes([]);
            const unsuccessful: string[] = [];
            for (const plugin of plugins) {
                const settlement = await props.onRunAction(action, plugin.pluginId);
                if (settlement) setOutcomes(current => [...current, { plugin, settlement }]);
                if (!settlement || settlement.outcome) unsuccessful.push(plugin.pluginId);
            }
            props.store.setSelectedKeys(unsuccessful);
        } finally {
            running.current = false;
            setActive(null);
        }
    };
    return <>
        <ListSelectionActionBar testID="settings.plugins.installed.selection" actions={[
            { id: 'update', label: t('common.update'), glyph: 'refresh', emphasis: 'primary', disabled: active !== null || !available('update'), busy: active === 'update' },
            { id: 'uninstall', label: t('settingsPlugins.uninstall'), glyph: 'delete', emphasis: 'destructive', disabled: active !== null || !available('uninstall'), busy: active === 'uninstall' },
        ]} onAction={run} onDismiss={() => { if (!running.current) props.store.exit(); }} />
        {outcomes.map(({ plugin, settlement }) => <View key={plugin.pluginId} testID={`settings.plugins.installed.selection.outcome.${plugin.pluginId}`}>
            <Text variant="label">{plugin.title}</Text>
            {props.renderOutcome(settlement)}
        </View>)}
    </>;
}
