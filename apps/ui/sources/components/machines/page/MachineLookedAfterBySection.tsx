import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { useAlwaysOnLookAfter } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/**
 * Always-On on the Machine page's Services tab (lab f-f1 "Looked after by"; machine-surfaces-1204 INTENT places it with
 * what runs here): this Machine looks after itself, or the Home does. The
 * field opens on what the Home's plan says now; a change says what it costs and applies on its own press, through
 * the same sequence Deploy's Setup uses.
 */
export function MachineLookedAfterBySection(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    online: boolean;
    accountScope: ServerAccountScope | null;
}>) {
    const [busy, setBusy] = React.useState(false);
    const machine = React.useMemo(() => ({ id: props.machineId, name: props.machineName, online: props.online }),
        [props.machineId, props.machineName, props.online]);
    const alwaysOn = useAlwaysOnLookAfter({ serverId: props.serverId, machine, disabled: busy || props.accountScope === null,
        testID: 'machine-detail.alwaysOn' });
    const { accountScope } = props;
    const { apply } = alwaysOn;
    const onApply = React.useCallback(async () => {
        if (!accountScope) return;
        setBusy(true);
        try {
            await apply(accountScope);
        } finally {
            setBusy(false);
        }
    }, [accountScope, apply]);
    if (!alwaysOn.field) return null;
    return (
        <ItemGroup title={t('alwaysOnLookAfter.sectionTitle')} testID="machine-detail.alwaysOn">
            <View style={styles.body}>
                {alwaysOn.field}
                {alwaysOn.billing}
                {alwaysOn.notice}
                {alwaysOn.changed ? (
                    <View style={styles.actions}>
                        <RoundButton testID="machine-detail.alwaysOn.apply" size="small"
                            title={alwaysOn.chargeTitle(false) ?? t('common.save')} loading={busy}
                            disabled={busy || accountScope === null} onPress={() => void onApply()} />
                    </View>
                ) : null}
            </View>
        </ItemGroup>
    );
}

const styles = StyleSheet.create(theme => ({
    // Inside the sheet on its text edge, as a row's content sits (the sheet's own row padding).
    body: { gap: theme.space.s12, paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
        paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx },
    actions: { flexDirection: 'row', justifyContent: 'flex-end' },
}));
