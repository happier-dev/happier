import * as React from 'react';
import { Item } from '@/components/ui/lists/Item';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

const versionDate = Object.freeze({ dateStyle: 'medium' } as const);

export function StoreListingVersionRow(props: Readonly<{
  testID: string;
  version: { version: string; changelog: string | null; createdAt: number };
  current: boolean;
  onCompare?: () => void;
}>) {
  const { testID, version, current, onCompare } = props;
  const title = t('capabilities.store.community.mine.versionLabel', { version: version.version });
  return (
    <Item
      testID={testID}
      title={title}
      subtitle={version.changelog ?? undefined}
      detail={onCompare ? t('workflows.save.compare') : formatWithCachedDateTimeFormatter(version.createdAt, undefined, versionDate)}
      titleAccessory={current ? (
        <StatusPill
          testID={`${testID}.current`}
          variant="neutral"
          hideDot
          label={t('capabilities.store.community.mine.current')}
        />
      ) : undefined}
      accessibilityLabel={onCompare ? `${t('workflows.save.compare')} · ${title}` : undefined}
      onPress={onCompare}
      mode={onCompare ? undefined : 'info'}
      showChevron={Boolean(onCompare)}
    />
  );
}
