import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { formatSupporterNumber } from '@/components/plans/planSurfaceCopy';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { layout } from '@/components/ui/layout/layout';
import { Item } from '@/components/ui/lists/Item';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import {
  fetchSupportersWall,
  type SupportersWall,
  type SupportersWallEntry,
} from '@/sync/api/supporters/fetchSupportersWall';
import { t } from '@/text';

type CreditsState =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; wall: SupportersWall }>
  | Readonly<{ status: 'error' }>;

function sinceYear(since: string | number): string {
  return typeof since === 'number' ? String(since) : since.slice(0, 4);
}

const keyExtractor = (entry: SupportersWallEntry) => String(entry.number);

// A supporter with no public name is credited by number. No row links anywhere: links are kept for
// company sponsorships.
const renderItem = ({ item }: { item: SupportersWallEntry }) => (
  <View style={styles.row}>
    <Item
      title={item.name || t('planSurface.thanksNumberLine', { number: formatSupporterNumber(item.number) })}
      subtitle={item.since !== undefined ? t('planSurface.creditsSince', { year: sinceYear(item.since) }) : undefined}
      detail={item.name ? `No. ${formatSupporterNumber(item.number)}` : undefined}
      showChevron={false}
    />
  </View>
);

/**
 * Settings › Credits (plan 04 U8): the opted-in supporters by number, from the public wall file.
 * One read per open, no polling; the list is virtualized so ten thousand names stay cheap.
 */
export const CreditsScreen = React.memo(function CreditsScreen() {
  const router = useRouter();
  const [state, setState] = React.useState<CreditsState>({ status: 'loading' });
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);

  React.useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    fetchSupportersWall(controller.signal).then(
      (wall) => setState({ status: 'ready', wall }),
      () => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const title = t('planSurface.creditsTitle');
  const description = t('planSurface.creditsSubtitle');
  const header = React.useMemo(
    () => (
      <SettingsPageHeader
        title={title}
        description={description}
      />
    ),
    [description, title],
  );
  if (state.status !== 'ready' || state.wall.entries.length === 0) {
    return (
      <View style={styles.list}>
        {header}
        {state.status === 'loading' ? (
          <SurfaceStateCard
            kind="loading"
            title={t('planSurface.creditsTitle')}
          />
        ) : state.status === 'error' ? (
          <SurfaceStateCard
            kind="error"
            title={t('planSurface.creditsLoadFailed')}
            action={{ label: t('planSurface.retry'), onPress: retry }}
          />
        ) : (
          <SurfaceStateCard
            kind="empty"
            title={t('planSurface.creditsEmpty')}
            action={{
              label: t('planSurface.supportCta'),
              onPress: () => router.push(SETTINGS_ROUTES.plan),
            }}
          />
        )}
      </View>
    );
  }
  return (
    <View style={styles.list}>
      <VirtualizedList
        data={state.wall.entries}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        ListHeaderComponent={header}
      />
    </View>
  );
});

const styles = StyleSheet.create(() => ({
  list: {
    flex: 1,
    width: '100%',
    maxWidth: layout.maxWidth,
    alignSelf: 'center',
  },
  // A bare list: the names stand on the page title's edge.
  row: { paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
}));
