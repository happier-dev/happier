import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { useAlwaysOnLookAfter } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import type { MachinePowerProvider } from '@/components/settings/machines/managed/machinePowerProvider';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/**
 * Who looks after this Machine, on the Machine page's Services tab (lab f-f1/f-f5; machine-surfaces-1204 INTENT places
 * it with what runs here). It opens on the current caretaker and what that means, then "Who looks after it": this
 * Machine or the Home as choice rows. Choosing the Home opens, in place, how the Home keeps the provider's token and
 * what it costs; a change applies on its own press, named by its charge, through the same sequence Deploy's Setup uses.
 */
export function MachineLookedAfterBySection(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    online: boolean;
    /** The provider its managed record names, read by the page's managed-machine owner; null when Happier did not create it. */
    provider: MachinePowerProvider | null;
    accountScope: ServerAccountScope | null;
}>) {
    const [busy, setBusy] = React.useState(false);
    const machine = React.useMemo(() => ({ id: props.machineId, name: props.machineName, online: props.online, provider: props.provider }),
        [props.machineId, props.machineName, props.online, props.provider]);
    const alwaysOn = useAlwaysOnLookAfter({ serverId: props.serverId, machine, disabled: busy || props.accountScope === null,
        scope: props.accountScope, testID: 'machine-detail.alwaysOn', presentation: 'rows' });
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
    if (!alwaysOn.field || !alwaysOn.current) return null;
    const { current } = alwaysOn;
    const charge = alwaysOn.chargeTitle(false);
    return (
        <>
            <ItemGroup testID="machine-detail.alwaysOn.current" surface="none"
                title={t('alwaysOnLookAfter.lookedAfterBy', { who: current.name })}
                description={current.kind === 'home'
                    ? t('alwaysOnLookAfter.lookedAfterByHomeLine', { machine: props.machineName })
                    : t('alwaysOnLookAfter.lookedAfterByMachineLine', { machine: props.machineName })}>
                {null}
            </ItemGroup>
            <ItemGroup title={t('alwaysOnLookAfter.whoLooksAfterIt')} titleRole="label" testID="machine-detail.alwaysOn">
                <View style={styles.body}>
                    {alwaysOn.field}
                    {alwaysOn.notice}
                    {alwaysOn.repairSetup}
                    {alwaysOn.changed && !alwaysOn.waitsForPurchase ? (
                        <View testID="machine-detail.alwaysOn.footer" style={styles.footer}>
                            {charge ? (
                                <Text variant="meta" style={styles.note}>{t('planSurface.billedMonthlyCancel')}</Text>
                            ) : <View style={styles.spacer} />}
                            <RoundButton testID="machine-detail.alwaysOn.cancel" size="small" display="inverted"
                                title={t('common.cancel')} disabled={busy} onPress={alwaysOn.reset} />
                            <RoundButton testID="machine-detail.alwaysOn.apply" size="small"
                                title={charge ?? t('common.save')} loading={busy}
                                disabled={busy || accountScope === null} onPress={() => void onApply()} />
                        </View>
                    ) : null}
                </View>
            </ItemGroup>
        </>
    );
}

const styles = StyleSheet.create(theme => ({
    // Inside the sheet on its text edge, as a row's content sits (the sheet's own row padding).
    body: { gap: theme.space.s12, paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
        paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx },
    // The flow footer's anatomy: the quiet result note leads, Cancel, then the one primary naming the charge.
    footer: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    note: { flex: 1, color: theme.colors.text.secondary },
    spacer: { flex: 1 },
}));
