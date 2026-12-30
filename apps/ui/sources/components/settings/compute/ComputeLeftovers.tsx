import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { alertComputeFailure, type ComputeOwner } from './computeOwner';
import { computeLeftoverRefusal, computeProviderName, type ComputeInventory, type ComputeLeftover, type ComputeRead } from './computePresentation';

/** `lookedAt` is left out while the provider can't be reached: its note says from when the rows are. */
type Leftover = ComputeLeftover & Pick<ComputeInventory[number]['items'][number], 'deletion'> & Readonly<{ lookedAt: number | null }>;
const keyOf = (computer: ComputeLeftover) => JSON.stringify([computer.providerId, computer.nativeId]);

/** The computers only the provider still knows, without those that went while the page was open. */
export function useComputeLeftovers(inventory: ComputeInventory | undefined) {
  const [gone, setGone] = React.useState<ReadonlySet<string>>(() => new Set());
  const rows = React.useMemo(() => (inventory ?? []).flatMap(({ providerId, status, lastCheckedAt, items }) =>
    items.map((item): Leftover => ({ ...item, providerId, lookedAt: status === 'checked' ? lastCheckedAt : null }))).filter((row) => !gone.has(keyOf(row))), [gone, inventory]);
  const drop = React.useCallback((computer: ComputeLeftover) => setGone((current) => new Set(current).add(keyOf(computer))), []);
  return { rows, drop };
}

/** Computers Happier made and has no record of any more: whose they are at the provider, and the one thing left to do. */
export function ComputeLeftovers(props: Readonly<{
  owner: ComputeOwner;
  read: ComputeRead;
  rows: readonly Leftover[];
  disabled: boolean;
  onGone: (computer: ComputeLeftover) => void;
  /** After a refusal: something changed since the list was read. */
  refresh: () => void;
}>) {
  const { owner, read, rows, onGone, refresh } = props;
  const { testID } = owner;
  const [deleting, setDeleting] = React.useState<ReadonlySet<string>>(() => new Set());
  const remove = useEventCallback(async (row: Leftover, provider: string) => {
    if (!await Modal.confirm(t('homeGovernance.compute.leftoverDeleteTitle', { provider }), `${row.nativeId}\n\n${t('homeGovernance.compute.leftoverDeleteBody')}`,
      { cancelText: t('common.keep'), confirmText: t('common.delete'), destructive: true })) return;
    const key = keyOf(row);
    setDeleting((current) => new Set(current).add(key));
    const outcome = await owner.deleteLeftover({ providerId: row.providerId, nativeId: row.nativeId, managedId: row.managedId });
    setDeleting((current) => new Set([...current].filter((entry) => entry !== key)));
    if (outcome.kind === 'succeeded') onGone(row);
    if (outcome.kind !== 'failed') return;
    const { code } = outcome.failure;
    if (code === 'inventory_resource_missing' || code === 'inventory_resource_recorded') onGone(row);
    refresh();
    if (code === 'inventory_delete_pending') return;
    const body = computeLeftoverRefusal(code, provider);
    await alertComputeFailure(body === null ? outcome : { ...outcome, failure: { code, title: t('homeGovernance.changeFailedTitle'), body } });
  });
  return (
    <ItemGroup title={t('homeGovernance.compute.leftoverTitle')} description={t('homeGovernance.compute.leftoverBody', { count: rows.length })}>
      <CollectionRows>{rows.map((row) => {
        const provider = computeProviderName(read, row.providerId);
        const entry = read.providers.find((candidate) => candidate.entry.id === row.providerId);
        const isDeleting = deleting.has(keyOf(row));
        const status = row.deletion === 'pending' ? t('homeGovernance.compute.deleting')
          : row.deletion ? computeLeftoverRefusal(row.deletion, provider)
          : row.lookedAt === null ? null : t('homeGovernance.compute.lastLooked', { time: formatAsOfTime(row.lookedAt) });
        return (
          <Item
            key={keyOf(row)}
            testID={`${testID}-leftover:${row.nativeId}`}
            mode="info"
            title={provider}
            leftElement={entry ? <ConnectedServiceMark legacyServiceId={null} service={entry.service ?? entry.entry.provider} size="row" /> : undefined}
            subtitle={<Text variant="meta" selectable style={styles.id}>{row.nativeId}</Text>}
            subtitleAccessory={status === null ? undefined : <Text variant="meta" style={styles.quiet}>{status}</Text>}
            showChevron={false}
            rightElement={(
              <View>
                <RoundButton testID={`${testID}-leftover-delete:${row.nativeId}`} size="small" display="secondary" title={t('common.delete')}
                  accessibilityLabel={`${t('common.delete')}: ${provider}, ${row.nativeId}`} loading={isDeleting}
                  disabled={props.disabled || isDeleting} onPress={() => remove(row, provider)} />
              </View>
            )}
          />
        );
      })}</CollectionRows>
    </ItemGroup>
  );
}

/** The providers whose answer is old or missing. One that was looked at says nothing here. */
export function ComputeLeftoverNotes({ inventory, read, testID }: Readonly<{ inventory: ComputeInventory | undefined; read: ComputeRead; testID: string }>) {
  const behind = (inventory ?? []).filter(({ status }) => status !== 'checked');
  if (behind.length === 0) return null;
  return (
    <ItemGroup surface="none">
      {behind.map(({ providerId, status, lastCheckedAt }) => {
        const provider = computeProviderName(read, providerId);
        return (
          <SurfaceFreshnessLine key={providerId} testID={`${testID}-leftovers-note:${providerId}`} glyph="clock" asOf={lastCheckedAt}
            reason={status === 'pending' ? t('homeGovernance.compute.leftoverPending', { provider }) : t('homeGovernance.compute.leftoverUnreached', { provider })} />
        );
      })}
    </ItemGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  id: { ...Typography.mono(), color: theme.colors.text.secondary },
  quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
