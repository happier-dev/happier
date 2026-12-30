import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { CapabilityRow } from '@/components/capabilities/row/CapabilityRow';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { SkillMark } from '@/components/settings/skills/SkillKindGlyph';
import { skillHref } from '@/components/settings/skills/skillsCollectionModel';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { CollectionSkeletonRows } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import {
  ItemGroupColumn,
  ItemGroupColumns,
} from '@/components/ui/lists/ItemGroupColumns';
import { PageDirectoryRowsContext } from '@/components/ui/lists/listPresentation';
import { SectionLeadingColumnProvider } from '@/components/ui/lists/sectionLeadingColumn';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Switch } from '@/components/ui/forms/Switch';
import { Text } from '@/components/ui/text/Text';
import { useReachRules } from '@/sync/domains/capabilities/reach/useReachRules';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { useFoundSkillsCount } from '@/sync/domains/skills/useFoundSkills';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { AnnouncedCheckoutLine } from '@/components/workspaces/reachability/checkoutReachability';
import { describeOfflineMachines } from '@/components/capabilities/where/whereItsOnPresentation';

import {
  SCOPE_ROW_LIMIT,
  describeScope,
  readScope,
  scopeWrite,
  type ScopeMachine,
  type ScopePlace,
} from './capabilityScopeModel';
import {
  useCapabilityScope,
  type CapabilityScopeData,
  type ScopeListData,
  type ScopeRowData,
} from './useCapabilityScope';

/** The least width a sheet reads well at (default text size); below two of these side by side, the sheets stack (Skills first). */
const SHEET_MIN_WIDTH_PX = 300;

type Place = Readonly<{
  place: ScopePlace;
  /** The place's own name in the words a change speaks ("nl2", "happier"). */
  label: string;
}>;

/**
 * One switch row: the place's agent-general state, the words under it naming where it differs, and the status that
 * needs the person. The row reads and writes through the shared rules owner, so a flip is optimistic, Undo-able
 * and refused or failed visibly there; nothing here decides precedence.
 */
const ScopeRow = React.memo(function ScopeRow(
  props: Readonly<{
    row: ScopeRowData;
    place: Place;
    data: Pick<CapabilityScopeData, 'machines' | 'names' | 'open'>;
    stacked?: boolean;
    testID: string;
  }>,
) {
  const { row, place, data } = props;
  const owner = useReachRules(row.kind, row.id);
  const read = React.useMemo(
    () => readScope(owner.rules, place.place, data.machines, owner.resolveReach),
    [owner.rules, owner.resolveReach, place.place, data.machines],
  );
  const words = React.useMemo(
    () => describeScope(read, place.place, data.names),
    [read, place.place, data.names],
  );
  const { change, rules } = owner;
  const flip = React.useCallback(
    (requestedOn: boolean) => {
      void change(scopeWrite(rules, place.place, data.machines, requestedOn, owner.resolveReach), {
        message: t(
          requestedOn
            ? 'capabilities.scopeSection.turnedOn'
            : 'capabilities.scopeSection.turnedOff',
          { name: row.name, place: place.label },
        ),
      }).then((result) => {
        if (!result.ok) {
          publishPresentationNotice({
            key: `scope:${row.id}`,
            message: t('capabilities.control.changeFailed'),
            severity: 'error',
          });
        }
      });
    },
    [change, data.machines, place.label, place.place, row.id, row.name, rules, owner.resolveReach],
  );
  const href =
    row.kind === 'skill' ? skillHref(row.id) : mcpServerRoute(row.id);
  const { open } = data;
  return (
    <CapabilityRow
      testID={props.testID}
      {...(props.stacked ? { rowRole: 'item' as const } : {})}
      title={row.name}
      whereSummary={owner.valueAvailable ? words : undefined}
      status={owner.valueAvailable ? row.status : null}
      {...(row.kind === 'skill' ? { mark: <SkillMark /> } : {})}
      {...(row.kind === 'mcp_server' && row.transport
        ? {
            mark: (
              <HappierBrandMark
                brand={row.brandMark ?? { displayName: row.name }} externallyLabelled
                pixelSize={20}
              />
            ),
          }
        : {})}
      {...(!owner.valueAvailable
        ? { note: <SurfaceStateCard testID={`${props.testID}.${owner.status === 'loading' ? 'loading' : 'unavailable'}`}
            kind={owner.status === 'loading' ? 'loading' : 'error'} size="line"
            title={t(owner.status === 'loading' ? 'common.loading' : 'common.unavailable')} /> }
        : {})}
      {...(row.masked || !owner.valueAvailable
        ? {}
        : {
            action: (
              <Switch
                value={read.on}
                onValueChange={flip}
                // A write waits for the rules' current read; offering it earlier would only refuse it.
                disabled={owner.status !== 'ready'}
                testID={`${props.testID}.switch`}
              />
            ),
          })}
      onPress={() => open(href)}
    />
  );
});

type ScopeRowsProps = Readonly<{
  testID: string;
  kind: 'skill' | 'mcp_server';
  list: ScopeListData;
  place: Place;
  data: Pick<CapabilityScopeData, 'machines' | 'names' | 'open'>;
  /**
   * Offline Machine context accompanies the Account catalog state. The page may already announce reachability.
   */
  offlineMachine: Readonly<{ name: string; announced: boolean }> | null;
  /** The list is an ordinary section of its page (`presentation="stacked"`): its rows are that section's page rows. */
  stacked?: boolean;
}>;

/**
 * One list's rows, or the one line that stands for them. Paired, they lie straight in the bare section that titles them;
 * stacked, each list is an ordinary section of its page (lab b4), with the rule and columns the sections around it have.
 */
const ScopeRows = React.memo(function ScopeRows(props: ScopeRowsProps) {
  const { list, data, kind } = props;
  const skills = kind === 'skill';
  const collectionRoute = skills ? SETTINGS_ROUTES.skills : SETTINGS_ROUTES.mcp;
  return (
    <>
      {list.state !== 'ready' && props.offlineMachine !== null ? (
        props.offlineMachine.announced ? (
          // The page above already says the machine is not answering: the sheet only says what it waits for.
          <AnnouncedCheckoutLine machineName={props.offlineMachine.name} among={false} testID={`${props.testID}.offline`} />
        ) : (
          <Item
            testID={`${props.testID}.offline`}
            mode="info"
            showChevron={false}
            title={t('capabilities.scopeSection.whenRunning', { machine: props.offlineMachine.name })}
          />
        )
      ) : null}
      {list.state === 'unavailable' ? (
        <SurfaceStateCard
          kind="error"
          size="line"
          testID={`${props.testID}.unavailable`}
          title={t('capabilities.scopeSection.loadFailed')}
          action={{ label: t('common.retry'), onPress: list.retry }}
        />
      ) : null}
      {list.state === 'ready' && list.total === 0 ? (
        <SurfaceStateCard
          kind="empty"
          size="line"
          testID={`${props.testID}.empty`}
          title={t(
            skills
              ? 'capabilities.scopeSection.emptySkills'
              : 'capabilities.scopeSection.emptyMcp',
          )}
          action={{ label: t(skills ? 'capabilities.scopeSection.addSkill' : 'capabilities.scopeSection.addMcp'),
            onPress: () => data.open(skills ? SETTINGS_ROUTES.skillsNew : `${SETTINGS_ROUTES.mcp}/new`) }}
        />
      ) : null}
      {/* Paired, the rows and the skeleton that holds their place are the directory's: they stand on its edges. */}
      <PageDirectoryRowsContext.Provider value={props.stacked !== true}>
      {list.state === 'loading' && props.offlineMachine === null ? (
        <CollectionSkeletonRows testID={`${props.testID}.loading`} count={SCOPE_ROW_LIMIT} rowRole={props.stacked ? 'item' : 'catalogRow'} />
      ) : null}
      {list.rows.map((row) => (
        <ScopeRow
          key={row.id}
          row={row}
          place={props.place}
          data={data}
          stacked={props.stacked}
          testID={`${props.testID}.row.${row.id}`}
        />
      ))}
      {list.total > list.rows.length ? (
        // It closes the list: its words stand at the marks' edge, outside the names' column (lab b4).
        <SectionLeadingColumnProvider>
        <Item
          testID={`${props.testID}.all`}
          title={t(
            skills
              ? 'capabilities.scopeSection.allSkills'
              : 'capabilities.scopeSection.allMcp',
            { count: list.total },
          )}
          showChevron
          onPress={() => data.open(collectionRoute)}
        />
        </SectionLeadingColumnProvider>
      ) : null}
      </PageDirectoryRowsContext.Provider>
    </>
  );
});

/** One column of the paired section, under its own quiet heading; exported for its mounted state tests, which give it plain list data. */
export const ScopeSheet = React.memo(function ScopeSheet({ title, ...rows }: ScopeRowsProps & Readonly<{ title: string }>) {
  return (
    <ItemGroup testID={rows.testID} header="none" surface="none">
      <BareSectionContent>
        <View style={styles.heading}>
          <Text variant="label" emphasis="semiBold" style={styles.title}>{title}</Text>
          {rows.list.total > 0 ? <Text variant="meta" style={styles.count}>{String(rows.list.total)}</Text> : null}
        </View>
      </BareSectionContent>
      <ScopeRows {...rows} />
    </ItemGroup>
  );
});

/** "3 more skills live only on nl2 · Found on your machines": the Found cache's own count, no new read. */
function FoundMoreLine(
  props: Readonly<{
    machineId: string;
    machineName: string;
    open: (href: string) => void;
    testID: string;
  }>,
) {
  const count = useFoundSkillsCount(
    React.useMemo(() => [props.machineId], [props.machineId]),
  );
  if (count === 0) return null;
  return (
    <View style={styles.foundLine} testID={props.testID}>
      <Icon name="copy" size={16} />
      <Text variant="meta" style={styles.foundText}>
        {t('capabilities.scopeSection.foundMore', {
          count,
          machine: props.machineName,
        })}
      </Text>
      <TextLinkButton
        label={t('capabilities.scopeSection.foundLink')}
        size="meta"
        onPress={() => props.open(SETTINGS_ROUTES.skillsFound)}
      />
    </View>
  );
}

/**
 * "Skills and MCP servers" on a machine page and on Project → Context (P8 U8.6, lab xs M/Mp/P/Pp): what sessions
 * there get, as two sheets of at most four switch rows (Skills first, side by side where they fit). The page that
 * mounts it keeps its own composition; the section owns its content.
 */
export const CapabilityScopeSection = React.memo(
  function CapabilityScopeSection(
    props: Readonly<{
      testID: string;
      place: ScopePlace;
      /** The place's own name ("nl2", "happier"). */
      placeLabel: string;
      description: string;
      /** The page already says the place is offline (a machine's own Overview), so the section does not say it again. */
      offlineStatedAbove?: boolean;
      /**
       * `paired` (default): one section, two sheets side by side where they fit. `stacked`: each list is its own titled
       * section, full width, in a host collection (machine Agents & tools, lab b4).
       */
      presentation?: 'paired' | 'stacked';
      /** Which lists a stacked host shows (its filter). Default: both. */
      lists?: readonly ('skill' | 'mcp_server')[];
      /** A host's search over both lists; a stacked list with no match is left out. */
      query?: string;
      /** Each list's total once read (its filter chip's count); null while it is not known. */
      onTotalsChange?: (totals: Readonly<{ skill: number | null; mcp_server: number | null }>) => void;
    }>,
  ) {
    const query = props.query ?? '';
    const data = useCapabilityScope(props.place, { query });
    const skillTotal = data.skills.state === 'ready' ? data.skills.total : null;
    const mcpTotal = data.mcp.state === 'ready' ? data.mcp.total : null;
    const { onTotalsChange } = props;
    React.useEffect(() => {
      onTotalsChange?.({ skill: skillTotal, mcp_server: mcpTotal });
    }, [onTotalsChange, skillTotal, mcpTotal]);
    // Larger text needs a wider sheet before two fit side by side; below that they stack, never squeezing a row.
    const uiFontScale = useLocalSetting('uiFontScale');
    const sheetMinWidthPx = Math.round(SHEET_MIN_WIDTH_PX * Math.max(1, uiFontScale));
    const place = React.useMemo<Place>(
      () => ({ place: props.place, label: props.placeLabel }),
      [props.place, props.placeLabel],
    );
    const rowData = React.useMemo(
      () => ({
        machines: data.machines as readonly ScopeMachine[],
        names: data.names,
        open: data.open,
      }),
      [data.machines, data.names, data.open],
    );
    const migratedNames = data.migrated.names;
    const offlineMachine = data.unreachableMachine;
    const offlineNote = describeOfflineMachines(data.offlineNames);
    if (props.presentation === 'stacked') {
      const lists = props.lists ?? STACKED_LISTS;
      const searching = query.trim().length > 0;
      const stacked = ([
        { kind: 'skill', list: data.skills, title: t('capabilities.scopeSection.skills'), id: 'skills' },
        { kind: 'mcp_server', list: data.mcp, title: t('capabilities.scopeSection.mcp'), id: 'mcp' },
      ] as const).filter((entry) => lists.includes(entry.kind) && !(searching && entry.list.matched === 0));
      return (
        <View testID={props.testID}>
          {offlineNote && props.offlineStatedAbove !== true ? (
            <View style={styles.offline}>
              <SurfaceFreshnessLine testID={`${props.testID}.offline`} reason={offlineNote} />
            </View>
          ) : null}
          {stacked.map((entry) => (
            <ItemGroup
              key={entry.id}
              testID={`${props.testID}.${entry.id}.section`}
              title={entry.title}
              titleAccessory={entry.list.state === 'ready' && entry.list.total > 0 ? <ManagedSectionCount count={entry.list.total} /> : undefined}
              description={props.place.t === 'machine' ? t('capabilities.scopeSection.sheetMachine', { machine: props.placeLabel }) : props.description}
              // A machine's lists read their rule as the title row's meta (lab machine-surfaces b4).
              descriptionPlacement={props.place.t === 'machine' ? 'inline' : 'below'}
            >
              <ScopeRows
                stacked
                testID={`${props.testID}.${entry.id}`}
                kind={entry.kind}
                list={entry.list}
                place={place}
                data={rowData}
                offlineMachine={offlineMachine}
              />
            </ItemGroup>
          ))}
        </View>
      );
    }
    return (
      <ItemGroup
        testID={props.testID}
        title={t('capabilities.scopeSection.title')}
        description={props.description}
        surface="none"
      >
        {offlineNote && props.offlineStatedAbove !== true ? (
          <View style={styles.offline}>
            <SurfaceFreshnessLine
              testID={`${props.testID}.offline`}
              reason={offlineNote}
            />
          </View>
        ) : null}
        {migratedNames.length > 0 ? (
          <AttentionBanner
            testID={`${props.testID}.migrated`}
            tone="neutral"
            title={t('capabilities.scopeSection.migrationNote', {
              names: joinList(migratedNames),
            })}
            onDismiss={data.migrated.dismiss}
          />
        ) : null}
        <ItemGroupColumns columns={2} minColumnWidthPx={sheetMinWidthPx} paddingHorizontal={0} paddingVertical={0}>
          <ItemGroupColumn>
            <ScopeSheet
              testID={`${props.testID}.skills`}
              kind="skill"
              title={t('capabilities.scopeSection.skills')}
              list={data.skills}
              place={place}
              data={rowData}
              offlineMachine={offlineMachine}
            />
          </ItemGroupColumn>
          <ItemGroupColumn>
            <ScopeSheet
              testID={`${props.testID}.mcp`}
              kind="mcp_server"
              title={t('capabilities.scopeSection.mcp')}
              list={data.mcp}
              place={place}
              data={rowData}
              offlineMachine={offlineMachine}
            />
          </ItemGroupColumn>
        </ItemGroupColumns>
        {props.place.t === 'machine' ? (
          <FoundMoreLine
            machineId={props.place.machineId}
            machineName={props.placeLabel}
            open={data.open}
            testID={`${props.testID}.found`}
          />
        ) : null}
      </ItemGroup>
    );
  },
);

const STACKED_LISTS = ['skill', 'mcp_server'] as const;

const styles = StyleSheet.create((theme) => ({
  heading: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8, paddingTop: theme.space.s12, paddingBottom: theme.space.s4 },
  title: { color: theme.colors.text.primary },
  count: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
  offline: { paddingBottom: theme.space.s12 },
  foundLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s12,
    paddingTop: theme.space.s12,
  },
  foundText: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
