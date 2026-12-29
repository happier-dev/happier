import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  Collection,
  CollectionCellText,
  Status,
  useHappierCollection,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui';

import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useDeviceType } from '@/utils/platform/responsive';
import { formatOSPlatform } from '@/utils/sessions/sessionUtils';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { FleetUpdatesRow } from './machineFleetUpdates';

const s = 'machineFleetUpdates' as const;
/** The table's narrowest readable width: the Machine and its three facts. */
const LIST_MIN_WIDTH_PX = 320;
const COUNT_COLUMN_WIDTH_PX = 88;
const RESTART_COLUMN_WIDTH_PX = 160;
/** Holds the as-of time in its longest form ("26 Sep, 18:44"), or "As of" before it. */
const CHECKED_COLUMN_WIDTH_PX = 136;
const APPS_AND_TOOLS_COLUMN_WIDTH_PX = 196;

const keyOfRow = (row: FleetUpdatesRow) => row.machineId;

function describeAppsAndTools(row: FleetUpdatesRow): string | null {
  const summary = row.appsAndTools;
  if (!summary) return null;
  if (summary.count === 0 && summary.partial) return t(`${s}.appsNotChecked`);
  const count = summary.count === 0 ? t(`${s}.upToDate`) : t(`${s}.appsCount`, { count: summary.count });
  const updates = summary.partial ? t(`${s}.appsPartial`, { updates: count }) : count;
  return row.online === true ? updates : t(`${s}.appsLastKnown`, { updates });
}

function describeAppsAndToolsInSummary(
  row: FleetUpdatesRow,
  systemStatusShown: boolean,
  title: string,
): string | null {
  const summary = row.appsAndTools;
  if (summary?.count === 0 && summary.partial && (row.online === false || (systemStatusShown && !known(row)))) {
    return null;
  }
  const value = describeAppsAndTools(row);
  return value === null ? null : `${title}: ${value}`;
}

function describeHolds(row: FleetUpdatesRow): string | null {
  return row.held ? t('machineDetailPage.security.heldPackageCount', { count: row.held }) : null;
}

/** What the row knows: its pushed facts, or that it can't say today (offline, not checked yet). */
function known(row: FleetUpdatesRow): boolean {
  return row.online === true && (row.security !== null || row.all !== null);
}

/**
 * The phone's byline: the Machine's system, then the same facts as the table's columns, in one line. While no Machine
 * of the fleet has answered, the page's count line says "Not checked yet" once and the rows don't repeat it; an offline
 * row then says only that it's offline.
 */
function describeFacts(row: FleetUpdatesRow, fleetChecked: boolean): string | null {
  if (row.online === false) return t('machineDetailPage.offline');
  if (!known(row)) return fleetChecked ? t(`${s}.notChecked`) : null;
  return [
    row.security === null ? null : t(`${s}.security`, { count: row.security }),
    row.all === null ? null : t(`${s}.all`, { count: row.all }),
    describeHolds(row),
    row.restartNeeded ? t(`${s}.restartNeeded`) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Machines → Updates (pfc-redesign fUpd): the Machine with its system beneath it, then Security, All and Restart from
 * the facts it pushes. A count that needs you (security, a restart) carries the amber dot; what a Machine can't say
 * today reads "—", never zero. A phone keeps the Machine and says its facts beneath it. Rows open the Machine's
 * Security tab. The page owns the Collection scope and column it stands in.
 */
export function MachineFleetUpdatesTable(
  props: Readonly<{
    rows: readonly FleetUpdatesRow[];
    onOpen: (machineId: string) => void;
    testID: string;
  }>,
) {
  const phone = useDeviceType() === 'phone';
  const fleetChecked = props.rows.some(known);
  const showAppsAndTools = props.rows.some(row => row.appsAndTools !== undefined);
  const language = usePreferredLanguage();
  const { theme } = useUnistyles();
  const onOpenChange = props.onOpen;
  const open = React.useCallback(
    (key: string | null) => {
      if (key) onOpenChange(key);
    },
    [onOpenChange],
  );
  // One titled section, so the rows stand on the Machines index's sheet and window in the page with its columns.
  const groups = React.useMemo(() => ({
    axis: [{ key: 'machines', title: t('allMachines.allMachinesGroup') }], groupOf: () => 'machines',
  }), [language]);
  const model = useHappierCollection<FleetUpdatesRow>({
    items: props.rows,
    keyOf: keyOfRow,
    groups,
    selection: 'none',
    openKey: null,
    onOpenChange: open,
  });
  const anatomy = React.useMemo((): CollectionAnatomy<FleetUpdatesRow> => {
    const fields: CollectionField<FleetUpdatesRow>[] = fleetChecked ? [
      {
        key: 'security',
        title: t(`${s}.columnSecurity`),
        minWidth: COUNT_COLUMN_WIDTH_PX,
        priority: 3,
        listColumn: true,
        align: 'end',
        render: (row) => (
          <CountCell value={known(row) ? row.security : null} attention />
        ),
      },
      {
        key: 'all',
        title: t(`${s}.columnAll`),
        minWidth: COUNT_COLUMN_WIDTH_PX,
        priority: 2,
        listColumn: true,
        align: 'end',
        render: (row) => <CountCell value={known(row) ? row.all : null} />,
      },
      {
        key: 'restart',
        title: t(`${s}.columnRestart`),
        minWidth: RESTART_COLUMN_WIDTH_PX,
        priority: 1,
        listColumn: true,
        // Every fact column ends on its edge (DESIGN "Meta lines up"): a start-aligned Restart beside the end-aligned
        // All left one table gap between them, so the header read "All Restart" (QA89b F5).
        align: 'end',
        render: (row) => <RestartCell row={row} />,
      },
      {
        key: 'checked',
        title: t(`${s}.columnChecked`),
        minWidth: CHECKED_COLUMN_WIDTH_PX,
        priority: 0,
        listColumn: true,
        align: 'end',
        render: (row) => <CheckedCell row={row} />,
      },
    ] : [];
    const appsAndToolsTitle = t(`${s}.columnAppsAndTools`);
    if (showAppsAndTools) fields.push({
      key: 'appsAndTools',
      title: appsAndToolsTitle,
      minWidth: APPS_AND_TOOLS_COLUMN_WIDTH_PX,
      priority: 4,
      listColumn: true,
      align: 'end',
      render: (row) => <Text style={[styles.quiet, styles.alignEnd]}>{describeAppsAndTools(row)}</Text>,
    });
    return {
      glyph: (row) => (
        <Icon
          name={resolveMachineKindGlyph({
            isThisComputer: false,
            platform: row.platform,
          })}
          size={ICON_SIZE.md}
          color={theme.colors.text.secondary}
        />
      ),
      title: (row) => row.name,
      // The Machines list's row: the name alone, then what the Machine runs beneath it. Where the columns don't fit (a
      // phone, lab fUpd · 390) that line also says their facts, and the check time stands at the row's end.
      byline: (row, layout) => {
        const systemStatusShown = !layout?.fieldColumns && fleetChecked;
        const line = [
          formatOSPlatform(row.platform),
          layout?.fieldColumns && fleetChecked ? describeHolds(row) : describeFacts(row, fleetChecked),
          layout?.shownColumnKeys?.has('appsAndTools') ? null : describeAppsAndToolsInSummary(row, systemStatusShown, appsAndToolsTitle),
        ].filter(Boolean).join(' · ');
        return !line || layout?.fieldColumns ? line || null : <CollectionCellText numberOfLines={0}>{line}</CollectionCellText>;
      },
      ...(phone || !fleetChecked ? { titleMeta: (row: FleetUpdatesRow) => row.checkedAt === null ? null : <CheckedCell row={row} /> } : {}),
      fields,
      accessibilityLabel: (row) =>
        [
          row.name,
          formatOSPlatform(row.platform),
          describeFacts(row, fleetChecked),
          describeAppsAndToolsInSummary(row, fleetChecked, appsAndToolsTitle),
        ]
          .filter(Boolean)
          .join(', '),
      testID: (row) => `machines.updates.row.${row.machineId}`,
      columnTitles: { title: t('allMachines.columnMachine') },
    };
  }, [language, phone, fleetChecked, showAppsAndTools, theme.colors.text.secondary]);
  return (
      <Collection<FleetUpdatesRow>
        testID={props.testID}
        model={model}
        anatomy={anatomy}
        accessibilityLabel={t(`${s}.title`)}
        // The Machines index's list: the same fleet on the same row, with this page's columns.
        presentation="list"
        detail="none"
        // A fleet is user-sized data: the table windows its rows in the page.
        scroll="page-virtualized"
        minListWidth={LIST_MIN_WIDTH_PX}
        minDetailWidth={0}
        preferredListRatio={1}
      />
  );
}

/** A count in tabular figures; a security count that waits carries the amber dot; unknown is "—". */
function CountCell(
  props: Readonly<{ value: number | null; attention?: boolean }>,
) {
  if (props.value === null) return <Text style={styles.quiet}>—</Text>;
  return props.attention === true && props.value > 0 ? (
    <Status tone="warning" label={String(props.value)} presentation="inline" />
  ) : (
    <Text numberOfLines={1} style={styles.count}>
      {String(props.value)}
    </Text>
  );
}

/**
 * When the Machine last checked. A retained time reads "As of 14:02"; never checked reads "—".
 */
function CheckedCell(props: Readonly<{ row: FleetUpdatesRow }>) {
  const { checkedAt } = props.row;
  if (checkedAt === null) return <Text style={styles.quiet}>—</Text>;
  const time = formatAsOfTime(checkedAt);
  const current = known(props.row);
  return (
    <Text numberOfLines={1} style={current ? styles.count : styles.quiet}>
      {current ? time : t(`${s}.checkedAsOf`, { time })}
    </Text>
  );
}

function RestartCell(props: Readonly<{ row: FleetUpdatesRow }>) {
  if (!known(props.row)) return <Text style={styles.quiet}>—</Text>;
  return props.row.restartNeeded ? (
    <Status tone="warning" label={t(`${s}.restartNeeded`)} presentation="inline" />
  ) : (
    <Text numberOfLines={1} style={styles.quiet}>
      {t(`${s}.restartNotNeeded`)}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  count: {
    ...Typography.variant('meta'),
    ...Typography.tabular(),
    color: theme.colors.text.primary,
  },
  alignEnd: { textAlign: 'right' },
  quiet: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));
