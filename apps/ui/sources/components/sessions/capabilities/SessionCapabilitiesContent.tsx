import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HAPPIER_MENU_ROW_TEXT, HAPPIER_STATE_LINE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { CapabilityRow, type CapabilityRowProps } from '@/components/capabilities/row/CapabilityRow';
import { presentCapabilityStatus } from '@/components/capabilities/status/capabilityStatusPresentation';
import { McpPendingSignInActions } from '@/components/settings/mcpServers/signIn/McpPendingSignInActions';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveMachineAvailabilityReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type {
  SessionCapabilitiesModel,
  SessionCapabilityAddItem,
  SessionCapabilityRowModel,
} from './sessionCapabilitiesModel';

export type SessionCapabilitiesChange = (
  change: Readonly<{
    kind: 'skill' | 'mcp_server' | 'native_skill';
    id: string;
    state: 'on' | 'off' | 'inherit';
  }>,
) => Promise<unknown>;

/** The person's last add or removal, held by the controller for an in-place Undo ("pdf added · Undo"). */
export type SessionCapabilitiesUndo = Readonly<{
  title: string;
  change: 'added' | 'removed';
  onUndo: () => void;
}>;

/** The row control and mounted commands use the same Session removal intent. */
export function sessionCapabilityRowRemovalState(row: SessionCapabilityRowModel): 'off' | 'inherit' | null {
  if (row.readOnlyReason !== null || row.dimmed) return null;
  if (row.removalState) return row.removalState;
  if (row.action.kind === 'turn_on') return null;
  return row.line2?.kind === 'change' && row.line2.change === 'added' ? 'inherit' : 'off';
}

export type SessionCapabilitiesContentProps = Readonly<{
  model: SessionCapabilitiesModel;
  /** A dedicated destination uses the same controls for one capability kind. */
  kind?: 'skills' | 'mcp';
  /**
   * `embedded`: hosted inside another page's row (Session Info's Skills row, owner 11-16 F1). The host owns the
   * scroll, the heading and the edges: no scroller or top rule of its own, no group heading that repeats the host
   * row, dividers on the row inset, and the destinations as trailing rows.
   */
  presentation?: 'popover' | 'embedded' | 'connections';
  skillDetails?: (skillId: string) => Pick<CapabilityRowProps, 'description' | 'mark' | 'note' | 'onPress'>;
  skillSection?: (skillId: string) => Readonly<{ key: string; title: string; order?: number }>;
  adding?: boolean;
  onAddingChange?: (adding: boolean) => void;
  onChange: SessionCapabilitiesChange;
  /** Present while the last change can still be taken back; drawn by the shared line state above the footer. */
  undo?: SessionCapabilitiesUndo | null;
  testID: string;
  /** The popover's remaining height budget; the body scrolls under the fixed add field and footer. */
  maxHeight?: number;
  /** The MCP server's admitted identity mark, by catalog id. */
  renderMark?: (serverId: string) => React.ReactNode;
  /** The explicit retry for a failed or offline preview (always issues the request). */
  onRetry?: () => void;
  /** Destinations: the Skills and MCP servers pages ("Browse" for an empty group). */
  onOpen?: (destination: 'skills' | 'mcp') => void;
  openUnavailableReason?: string | null;
  /** Display name of the session's machine, for the offline line. */
  machineName?: string;
  /** The rows each group held when last seen: the first-load placeholders reserve that many (else the preview size). */
  knownRows?: Readonly<{ skills: number; mcp: number }>;
}>;

/** A group shows this many rows before "n more" (layout density, not a data cap; L3 §12). */
const GROUP_PREVIEW_ROWS = 6;

/**
 * The placeholder rows a group holds while the first preview loads, so the loaded rows land in the box that was
 * reserved (layout reservation, not a data cap): what the group held when last seen, else a full preview. A group
 * that held more than a preview also reserves the "n more" line.
 */
function skeletonRowsFor(known: number | undefined): Readonly<{ rows: number; reservesMore: boolean }> {
  if (known === undefined) return { rows: GROUP_PREVIEW_ROWS, reservesMore: false };
  return { rows: Math.min(Math.max(known, 1), GROUP_PREVIEW_ROWS), reservesMore: known > GROUP_PREVIEW_ROWS };
}
/** A placeholder row stands in a loaded menu row's box: two lines, so the real rows land without a jump. */
const SKELETON_ROW_BOX = {
  minHeight: MENU_ROW_METRICS.minHeightPx,
  paddingVertical: MENU_ROW_METRICS.paddingVerticalPx,
} as const;
const SKELETON_ROW_LINES = [
  HAPPIER_MENU_ROW_TEXT.label.lineHeight,
  HAPPIER_MENU_ROW_TEXT.subtitle.lineHeight + MENU_ROW_METRICS.subtitleGapPx,
] as const;
/** Hosted in a page row, the menu-anatomy parts move in by the page row's padding beyond a menu row's. */
const EMBEDDED_COLUMN_INSET_PX = PAGE_LIST_METRICS.rowPaddingHorizontalPx - MENU_ROW_METRICS.paddingHorizontalPx;
const SKELETON_ROW_GEOMETRY = {
  insetStart: MENU_ROW_METRICS.paddingHorizontalPx,
  insetEnd: MENU_ROW_METRICS.paddingHorizontalPx,
  glyphColumn: 0,
  gap: 0,
} as const;

/**
 * "This session gets": the one body for the composer chip's popover and its phone sheet (the shared
 * `AgentInputContentPopover` owns the title band and the presentation). Rows are P5's menu-density
 * `CapabilityRow`: mark | name + line 2 | scope | action, recomposed by the row itself on a phone.
 */
export function SessionCapabilitiesContent(
  props: SessionCapabilitiesContentProps,
): React.ReactElement {
  const { model } = props;
  const connections = props.presentation === 'connections';
  const embedded = props.presentation === 'embedded' || connections;
  const stateLineStyle = embedded ? styles.stateLineEmbedded : styles.stateLine;
  const groups = React.useMemo(() => (props.kind ? model.groups.filter(group => group.kind === props.kind) : model.groups)
    .flatMap(group => {
      const sectionFor = props.skillSection;
      if (group.kind !== 'skills' || !sectionFor || group.rows.length === 0) return [{ ...group, key: group.kind, sectionCount: undefined }];
      const sections = new Map<string, Readonly<{ key: string; title: string; order?: number }> & { rows: SessionCapabilityRowModel[] }>();
      for (const row of group.rows) {
        const section = sectionFor(row.id);
        const existing = sections.get(section.key);
        if (existing) existing.rows.push(row);
        else sections.set(section.key, { ...section, rows: [row] });
      }
      const result: Array<SessionCapabilitiesModel['groups'][number] & { key: string; sectionCount: number | undefined }> = [...sections.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map(section => ({ ...group, key: section.key, title: section.title, rows: section.rows,
          nativeRow: null, sectionCount: section.rows.filter(row => !row.dimmed).length }));
      if (group.nativeRow) result.push({ ...group, key: 'native', rows: [], sectionCount: 0 });
      return result;
    }), [model.groups, props.kind, props.skillSection]);
  // The phone sheet's title band sits on the 16 px gutter; menu rows start 12 px in, so the sheet's own
  // content takes the difference and the rows' text meets the title's edge.
  const onPhone = useDeviceType() === 'phone';
  const [localAdding, setLocalAdding] = React.useState(false);
  const adding = props.adding ?? localAdding;
  const setAdding = (value: boolean) => { setLocalAdding(value); props.onAddingChange?.(value); };
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const expand = React.useCallback(
    (key: string) => setExpanded((current) => new Set(current).add(key)),
    [],
  );
  const hasRows = groups.some(
    (group) => group.rows.length > 0 || group.nativeRow !== null,
  );
  const resolvingWithoutRows = model.state === 'resolving' && !hasRows;
  // Without a preview there is nothing to list: an offline machine or a failed check says so once, and
  // never as "No skills yet" groups, which would claim the session gets nothing.
  const groupsUnknown =
    !hasRows && model.state !== 'ready' && model.state !== 'resolving';

  const machineError = model.accountPreview?.machineError;
  const machinePreviewReason = machineError
    ? resolveMachineAvailabilityReasonCopy(machineError, props.machineName)
      ?? resolveActionExecutionErrorMessage({ code: machineError }, '', { closedCodesOnly: true })
    : model.accountPreview?.machineSelected === false ? t('newSession.mcpServersNoMachineSelected') : undefined;

  const body = (
    <View testID={`${props.testID}:lists`}>
      {model.accountPreview && !model.accountPreview.portableOnly ? (
        <View style={stateLineStyle}>
          <SurfaceStateCard
            testID={`${props.testID}:machine-preview`}
            kind="unavailable"
            size="line"
            lineDensity={embedded ? 'menu' : undefined}
            title={t('capabilities.session.sheet.machineCheckUnavailable')}
            reason={machinePreviewReason}
            {...(machineError && props.onRetry ? { action: {
              label: t('capabilities.status.fix.tryAgain'),
              onPress: props.onRetry,
            } } : {})}
          />
        </View>
      ) : model.state === 'error' ? (
        <View style={stateLineStyle}>
          <SurfaceStateCard
            testID={`${props.testID}:error`}
            kind="error"
            size="line"
            lineDensity={embedded ? 'menu' : undefined}
            title={t('capabilities.session.sheet.checkFailed')}
            {...(props.onRetry
              ? {
                  action: {
                    label: t('capabilities.status.fix.tryAgain'),
                    onPress: props.onRetry,
                  },
                }
              : {})}
          />
        </View>
      ) : model.state === 'machine_unreachable' ? (
        <View style={stateLineStyle}>
          <SurfaceStateCard
            testID={`${props.testID}:offline`}
            kind="unavailable"
            size="line"
            lineDensity={embedded ? 'menu' : undefined}
            title={t('capabilities.session.sheet.offline', {
              machine: props.machineName ?? '',
            })}
            {...(props.onRetry
              ? {
                  action: {
                    label: t('capabilities.status.fix.tryAgain'),
                    onPress: props.onRetry,
                  },
                }
              : {})}
          />
        </View>
      ) : null}
      {groupsUnknown
        ? null
        : groups.map((group, index) => {
            const open = props.kind !== undefined || expanded.has(group.kind);
            const visible = open
              ? group.rows
              : group.rows.slice(0, GROUP_PREVIEW_ROWS);
            const hidden = group.rows.length - visible.length;
            const skeleton = skeletonRowsFor(props.knownRows?.[group.kind]);
            // Unknown is never zero: the heading of a group still loading carries no count.
            const count = resolvingWithoutRows
              ? undefined
              : group.sectionCount !== undefined ? group.sectionCount : group.kind === 'skills'
                ? model.counts.skills
                : model.counts.mcp;
            return (
              <View
                key={group.key}
                testID={`${props.testID}:group:${group.key}`}
                style={index > 0 ? (embedded ? styles.groupDividerEmbedded : styles.groupDivider) : null}
              >
                {/* Hosted in a row that already names the kind, the kind's own heading is not said again. */}
                {embedded && group.key === group.kind ? null : <CollectionListGroupLabel
                  presentation="menu"
                  title={group.title}
                  count={count}
                  first={index === 0}
                  trailing={
                    <Text
                      variant="meta"
                      numberOfLines={1}
                      style={styles.trailing}
                    >
                      {group.trailing}
                    </Text>
                  }
                />}
                {resolvingWithoutRows ? (
                  <SkeletonRows
                    testID={`${props.testID}:resolving${index === 0 ? '' : `:${group.kind}`}`}
                    rows={skeleton.rows}
                    rowBox={SKELETON_ROW_BOX}
                    lineHeights={SKELETON_ROW_LINES}
                    geometry={SKELETON_ROW_GEOMETRY}
                    {...(index === 0
                      ? { accessibilityLabel: t('capabilities.session.sheet.checking') }
                      : {})}
                  />
                ) : null}
                {resolvingWithoutRows && skeleton.reservesMore ? (
                  // The "n more" line this group will have, reserved at its height and not drawn.
                  <View style={[styles.more, styles.reserved]} aria-hidden testID={`${props.testID}:resolving-more:${group.kind}`}>
                    <TextLinkButton label={t('capabilities.where.more', { count: 0 })} expanded={false} onPress={() => {}} />
                  </View>
                ) : null}
                <View role="list" accessibilityLabel={group.title}>
                  {visible.map((row) => (
                    <SessionCapabilityRow
                      key={row.key}
                      row={row}
                      onChange={props.onChange}
                      renderMark={props.renderMark}
                      skillDetails={props.skillDetails}
                      switchControl={connections}
                      testID={`${props.testID}:row:${row.key}`}
                    />
                  ))}
                </View>
                {hidden > 0 ? (
                  <View style={styles.more}>
                    <TextLinkButton
                      label={t('capabilities.where.more', { count: hidden })}
                      expanded={false}
                      onPress={() => expand(group.kind)}
                      testID={`${props.testID}:more:${group.kind}`}
                    />
                  </View>
                ) : null}
                {group.rows.length === 0 &&
                group.nativeRow === null &&
                !resolvingWithoutRows ? (
                  <View style={stateLineStyle}>
                    <SurfaceStateCard
                      testID={`${props.testID}:empty:${group.kind}`}
                      kind="empty"
                      size="line"
                      lineDensity={embedded ? 'menu' : undefined}
                      title={
                        group.kind === 'skills'
                          ? t('capabilities.session.sheet.noSkills')
                          : t('capabilities.session.sheet.noServers')
                      }
                      {...(props.onOpen && !props.openUnavailableReason
                        ? {
                            action: {
                              label: t('capabilities.session.sheet.browse'),
                              onPress: () =>
                                props.onOpen?.(
                                  group.kind === 'skills' ? 'skills' : 'mcp',
                                ),
                            },
                          }
                        : {})}
                    />
                  </View>
                ) : null}
                {group.nativeRow ? (
                  <NativeSkillsRow
                    nativeRow={group.nativeRow}
                    open={expanded.has('native')}
                    onOpen={() => expand('native')}
                    onChange={props.onChange}
                    testID={`${props.testID}:native`}
                  />
                ) : null}
              </View>
            );
          })}
    </View>
  );

  const addControl = adding ? (
    <SessionCapabilityAddField
      items={props.kind ? model.addItems.filter(item => item.kind === (props.kind === 'mcp' ? 'mcp_server' : 'skill')) : model.addItems}
      onChange={props.onChange}
      onDone={() => setAdding(false)}
      testID={`${props.testID}:add`}
    />
  ) : (
    <AddRow
      onPress={() => setAdding(true)}
      disabled={model.state === 'resolving' && !hasRows}
      testID={`${props.testID}:add`}
    />
  );

  const undoLine = props.undo ? (
    <View style={embedded ? styles.undoLineEmbedded : styles.undoLine}>
      <SurfaceStateCard
        testID={`${props.testID}:undo`}
        kind="success"
        size="line"
        lineDensity={embedded ? 'menu' : undefined}
        accessibilitySemantics="status"
        title={
          props.undo.change === 'added'
            ? t('capabilities.session.sheet.itemAdded', { item: props.undo.title })
            : t('capabilities.session.sheet.itemRemoved', { item: props.undo.title })
        }
        action={{ label: t('capabilities.session.ask.undo'), onPress: props.undo.onUndo }}
      />
    </View>
  ) : null;

  if (connections) {
    return (
      <ItemGroup testID="session-connections.mcp" title={t('capabilities.session.mcpServers')}
        description={t('sessionWork.connections.mcpDescription')}
        titleAccessory={model.state === 'ready' ? <Text variant="meta" style={styles.count}>{t('sessionWork.comingUp.enabledCount', { count: model.counts.mcp })}</Text> : undefined}
        action={<SectionActionButton title={t('common.add')} icon="plus"
          disabled={model.state !== 'ready'} onPress={() => setAdding(!adding)} />}>
        {body}
        {undoLine}
        {adding ? addControl : null}
      </ItemGroup>
    );
  }
  if (embedded) {
    // Hosted in a page row: the menu-anatomy parts (rows, state lines, the add row) move onto the host's text
    // edge and value column; "All your skills" is already a page row.
    return (
      <View testID={props.testID}>
        <View style={styles.embeddedColumn}>
          {body}
          {undoLine}
          {addControl}
        </View>
        {props.onOpen && props.kind === 'mcp' ? (
          <Item testID={`${props.testID}:open:mcp`}
            title={t('capabilities.session.mcpServers')}
            subtitle={props.openUnavailableReason ?? undefined}
            disabled={Boolean(props.openUnavailableReason)}
            density="compact"
            onPress={() => props.onOpen?.('mcp')} />
        ) : props.onOpen ? (
          <Item
            testID={`${props.testID}:open:skills`}
            title={t(props.kind ? 'capabilities.skills.pane.allSkills' : 'capabilities.skills.title')}
            subtitle={props.openUnavailableReason ?? undefined}
            disabled={Boolean(props.openUnavailableReason)}
            density="compact"
            onPress={() => props.onOpen?.('skills')}
          />
        ) : null}
      </View>
    );
  }

  const costInGroup = !embedded && groups.some(group => group.kind === 'mcp' && group.trailing === model.costLine);
  const footer = (
    <View style={styles.footer}>
      {addControl}
      <View style={styles.costLine}>
        <Text
          variant="meta"
          numberOfLines={1}
          style={styles.cost}
          testID={`${props.testID}:cost`}
        >
          {props.kind || costInGroup ? null : model.costLine}
        </Text>
        {props.onOpen ? (
          <View style={styles.destinations}>
            {props.kind !== 'mcp' ? <TextLinkButton
              size="meta"
              tone="strong"
              label={t(props.kind ? 'capabilities.skills.pane.allSkills' : 'capabilities.skills.title')}
              disabled={Boolean(props.openUnavailableReason)}
              accessibilityLabel={props.openUnavailableReason
                ? `${t(props.kind ? 'capabilities.skills.pane.allSkills' : 'capabilities.skills.title')}: ${props.openUnavailableReason}`
                : undefined}
              onPress={() => props.onOpen?.('skills')}
              testID={`${props.testID}:open:skills`}
            /> : null}
            {props.kind === 'skills' ? null : <TextLinkButton
              size="meta"
              tone="strong"
              label={t('capabilities.session.mcpServers')}
              disabled={Boolean(props.openUnavailableReason)}
              accessibilityLabel={props.openUnavailableReason
                ? `${t('capabilities.session.mcpServers')}: ${props.openUnavailableReason}`
                : undefined}
              onPress={() => props.onOpen?.('mcp')}
              testID={`${props.testID}:open:mcp`}
            />}
            {props.openUnavailableReason ? <Text variant="meta">{props.openUnavailableReason}</Text> : null}
          </View>
        ) : null}
      </View>
    </View>
  );

  return (
    <View
      testID={props.testID}
      style={[
        styles.root,
        props.kind ? { flex: 1 } : null,
        onPhone ? styles.rootPhone : null,
        props.maxHeight !== undefined ? { maxHeight: props.maxHeight } : null,
      ]}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {body}
      </ScrollView>
      {undoLine}
      {footer}
    </View>
  );
}

const SessionCapabilityRow = React.memo(function SessionCapabilityRow(
  props: Readonly<{
    row: SessionCapabilityRowModel;
    onChange: SessionCapabilitiesChange;
    renderMark?: (serverId: string) => React.ReactNode;
    skillDetails?: SessionCapabilitiesContentProps['skillDetails'];
    switchControl?: boolean;
    testID: string;
  }>,
) {
  const { row } = props;
  const details = row.kind === 'skill' ? props.skillDetails?.(row.id) : undefined;
  const set = (state: 'on' | 'off' | 'inherit') =>
    props.onChange({ kind: row.kind, id: row.id, state });
  const status = row.line2?.kind === 'status' ? row.line2.status : null;
  const fix = row.action.kind === 'fix' ? row.action.status : null;
  const fixLabel = fix
    ? presentCapabilityStatus(fix, 'row').fixLabel
    : undefined;
  const removalState = sessionCapabilityRowRemovalState(row);
  const rowAction = row.action;
  const toggleState = rowAction.kind === 'turn_on' ? rowAction.state : removalState === null ? null : 'off';
  const action = (
    <>
      {!props.switchControl && rowAction.kind === 'turn_on' ? (
        <TextLinkButton
          tone="strong"
          label={t('capabilities.status.fix.turnOn')}
          accessibilityLabel={t('capabilities.session.sheet.turnOnLabel', {
            item: row.title,
          })}
          onPress={() => set(rowAction.state)}
          testID={`${props.testID}:turn-on`}
        />
      ) : null}
      {row.pendingSignIn ? (
        <McpPendingSignInActions testID={`${props.testID}:signing`} {...row.pendingSignIn} />
      ) : fix?.fix && fixLabel ? (
        <TextLinkButton
          tone="strong"
          label={fixLabel}
          onPress={fix.fix.onPress}
          testID={`${props.testID}:fix`}
        />
      ) : null}
      {props.switchControl ? (
        <Switch testID={`${props.testID}:switch`} accessibilityLabel={row.title} value={!row.dimmed}
          disabled={toggleState === null || row.readOnlyReason !== null}
          onValueChange={() => { if (toggleState !== null) void set(toggleState); }} />
      ) : removalState !== null ? (
        <IconButton
          iconName="x"
          size={24}
          variant="plain"
          accessibilityLabel={t('capabilities.session.sheet.removeLabel', {
            item: row.title,
          })}
          tooltip={t('capabilities.session.sheet.removeLabel', {
            item: row.title,
          })}
          onPress={() => set(removalState)}
          testID={`${props.testID}:remove`}
        />
      ) : null}
    </>
  );
  const description = row.mixedLabel ?? (
    row.line2?.kind === 'change'
      ? row.line2.change === 'added'
        ? t('capabilities.session.sheet.added')
        : t('capabilities.session.sheet.turnedOff')
      : null);
  return (
    <CapabilityRow
      density="menu"
      title={row.title}
      description={description ?? details?.description}
      note={details?.note}
      onPress={details?.onPress}
      status={status}
      {...(row.line2?.kind === 'cost'
        ? { facts: { cost: row.line2.cost, presentation: 'row' as const } }
        : {})}
      whereSummary={row.scope}
      mark={
        row.mark === 'none'
          ? details?.mark
          : props.renderMark?.(row.mark.mcpServerId)
      }
      action={action}
      dimmed={row.dimmed}
      // The Connections pane's switch rows are its page section's own rows (lab session-orchestration-1126 C1).
      {...(props.switchControl ? { rowRole: 'item' as const, divider: false as const } : {})}
      testID={props.testID}
    />
  );
});

function NativeSkillsRow(
  props: Readonly<{
    nativeRow: NonNullable<
      SessionCapabilitiesModel['groups'][number]['nativeRow']
    >;
    open: boolean;
    onOpen: () => void;
    onChange: SessionCapabilitiesChange;
    testID: string;
  }>,
) {
  const { nativeRow } = props;
  const cannotTurnOff = nativeRow.rows.every(
    (row) => row.readOnlyReason === 'native_disable_unsupported',
  );
  if (!props.open) {
    return (
      <View style={styles.more}>
        <TextLinkButton
          label={t('capabilities.session.sheet.nativeFound', {
            count: nativeRow.rows.length,
            machine: nativeRow.machineName,
          })}
          expanded={false}
          onPress={props.onOpen}
          testID={props.testID}
        />
      </View>
    );
  }
  return (
    <View testID={props.testID}>
      {cannotTurnOff ? (
        <Text variant="meta" style={styles.nativeNote}>
          {t('capabilities.session.sheet.nativeCantTurnOff', {
            agent: nativeRow.agentName,
          })}
        </Text>
      ) : null}
      {nativeRow.rows.map((row) => (
        <SessionCapabilityRow
          key={row.key}
          row={row}
          onChange={props.onChange}
          testID={`${props.testID}:${row.key}`}
        />
      ))}
    </View>
  );
}

function AddRow(
  props: Readonly<{ onPress: () => void; disabled: boolean; testID: string }>,
) {
  const { theme } = useUnistyles();
  return (
    <Item
      title={t('capabilities.session.sheet.add')}
      icon={<Icon name="plus" size={18} color={theme.colors.text.secondary} />}
      onPress={props.onPress}
      disabled={props.disabled}
      showChevron={false}
      rowRole="menu"
      testID={props.testID}
    />
  );
}

/** PD10: one list — library skills and every item that exists but is off here; a pick adds it for this session. */
function SessionCapabilityAddField(
  props: Readonly<{
    items: readonly SessionCapabilityAddItem[];
    onChange: SessionCapabilitiesChange;
    onDone: () => void;
    testID: string;
  }>,
) {
  const [query, setQuery] = React.useState('');
  const needle = query.trim().toLowerCase();
  const matches = props.items.filter(
    (item) =>
      needle === '' ||
      item.title.toLowerCase().includes(needle) ||
      item.id.toLowerCase().includes(needle),
  );
  return (
    <View testID={props.testID} style={styles.addField}>
      {matches.length === 0 ? (
        <Text
          variant="meta"
          style={styles.addEmpty}
          testID={`${props.testID}:empty`}
        >
          {props.items.length === 0
            ? t('capabilities.session.sheet.nothingToAdd')
            : t('capabilities.session.sheet.noMatch', { query: query.trim() })}
        </Text>
      ) : (
        <ScrollView
          style={styles.addResults}
          keyboardShouldPersistTaps="handled"
        >
          {matches.map((item) => (
            <Item
              key={`${item.kind}:${item.id}`}
              title={item.title}
              subtitle={
                // A pick that can't apply to this running session says why instead of its kind (PD12).
                item.readOnlyReason === 'new_sessions_only'
                  ? t('capabilities.session.apply.newSessionsOnly', { item: '', machine: '' })
                  : item.kind === 'skill'
                    ? t('capabilities.skills.title')
                    : t('capabilities.session.mcpServers')
              }
              disabled={item.readOnlyReason !== null}
              showChevron={false}
              rowRole="menu"
              onPress={() => {
                void props.onChange({
                  kind: item.kind,
                  id: item.id,
                  state: 'on',
                });
                props.onDone();
              }}
              testID={`${props.testID}:pick:${item.kind}:${item.id}`}
            />
          ))}
        </ScrollView>
      )}
      <CompactSearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t('capabilities.session.sheet.search')}
        autoFocus
        accessibilityLabel={t('capabilities.session.sheet.add')}
        onKeyPress={(event) => {
          if (event.nativeEvent.key === 'Escape') props.onDone();
        }}
        testID={`${props.testID}:search`}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The owner's separator between the popover's title band and what this session gets.
  root: {
    minHeight: 0,
    flexShrink: 1,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  rootPhone: {
    paddingHorizontal:
      theme.space.s16 - MENU_ROW_METRICS.paddingHorizontalPx,
  },
  scroll: { flexShrink: 1 },
  scrollContent: { paddingBottom: theme.space.s4 },
  // A state line draws its own column inset; here its glyph starts on the menu rows' text edge.
  stateLine: {
    marginHorizontal:
      MENU_ROW_METRICS.paddingHorizontalPx -
      HAPPIER_STATE_LINE_METRICS.paddingHorizontalPx,
    paddingVertical: theme.space.s8,
  },
  undoLine: {
    marginHorizontal:
      MENU_ROW_METRICS.paddingHorizontalPx -
      HAPPIER_STATE_LINE_METRICS.paddingHorizontalPx,
    paddingVertical: theme.space.s4,
  },
  groupDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
    marginTop: theme.space.s8,
  },
  // Hosted in a page row, a rule between groups runs on the rows' text edge to the value column, as the host's do.
  groupDividerEmbedded: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
    marginTop: theme.space.s8,
    marginHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
  },
  // The host's page rows sit their text further in than menu rows; this column makes up the difference.
  embeddedColumn: {
    paddingHorizontal: EMBEDDED_COLUMN_INSET_PX,
  },
  // Hosted in a page row, a state line takes the menu rows' anatomy (`lineDensity="menu"`) inside the column, so its
  // sentence starts on the content rows' text edge and its recovery ends on the host value column.
  stateLineEmbedded: {
    paddingVertical: theme.space.s8,
  },
  undoLineEmbedded: {
    paddingVertical: theme.space.s4,
  },
  trailing: { color: theme.colors.text.tertiary },
  // A section's live count beside its title reads in the quiet ink (lab session-orchestration-1126 C1 "MCP servers  3 on").
  count: { color: theme.colors.text.secondary },
  reserved: { opacity: 0 },
  more: {
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s6,
    alignItems: 'flex-start',
  },
  nativeNote: {
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s4,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  costLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  cost: {
    flex: 1,
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  destinations: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  addField: {
    gap: theme.space.s6,
    paddingHorizontal: theme.space.s8,
    paddingVertical: theme.space.s8,
  },
  addResults: { maxHeight: 220 },
  addEmpty: {
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s4,
    paddingVertical: theme.space.s6,
  },
}));
