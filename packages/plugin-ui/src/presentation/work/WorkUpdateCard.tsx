import { Fragment, memo, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import type { HappierPortableStyle } from '../portableTypes.js';
import {
  resolveHappierWorkStatusSurfaceStyle,
  resolveHappierWorkStatusWordColor,
  softenHappierWorkColor,
  type HappierWorkStatusTone,
} from './workStatus.js';
import {
  resolveHappierWorkHost,
  useHappierWorkTheme,
  type HappierWorkHost,
  type HappierWorkTextRole,
  type HappierWorkTheme,
} from './workTheme.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { FACT_SEPARATOR } from './FactLine.js';

/**
 * A Work update card: what came back from one unit of agent work, as a transcript or a feed states
 * it (unified-work lab `cards-T1`/`T2`). One anatomy for every kind of work:
 *
 * - head: the work's mark · its title · the owner's state word · a quiet kind and age;
 * - body: the result, in the caller's own content;
 * - footer: a quiet leading action (peek, ask a follow-up), facts as chips, then the actions — at
 *   most one of them primary, and only on work that needs the person.
 *
 * Healthy work stays neutral. Work that needs the person or failed carries the one status
 * treatment: a soft full ring, a faint tint and its state word in the tone, never a coloured edge.
 *
 * The card is presentational: it takes strings, nodes and a tone. A host maps its own facts onto
 * them (Happier core maps its worker updates; a plugin maps the work it started).
 *
 * Extracted from Happier core's `WorkerUpdateCard`, which now binds this frame to the app's card
 * material, text owner, Agent marks and buttons.
 */

/** The size a head mark is drawn at. */
export const HAPPIER_WORK_UPDATE_CARD_MARK_SIZE_PX = 15;

/** The size a footer fact's icon is drawn at. */
export const HAPPIER_WORK_UPDATE_CARD_FACT_ICON_SIZE_PX = 13;

export type HappierWorkUpdateCardFact = Readonly<{
  /** Stable within the card: its key and the end of its test id. */
  id: string;
  /** A 13pt glyph before the label, in the quietest ink. */
  icon?: ReactNode;
  /** A string is drawn in the card's fact text; a node is the caller's own text. */
  label: ReactNode;
}>;

export type HappierWorkUpdateCardProps = Readonly<{
  testID: string;
  /** Prefix of the slot test ids (`-title`, `-state`, `-kind`, `-footer`, `-fact:<id>`); defaults to `testID`. */
  slotTestIDPrefix?: string;
  /** `attention` and `danger` ring and tint the card; `neutral` keeps it quiet. */
  tone: HappierWorkStatusTone;
  /** The work's mark (an Agent mark, a kind glyph), drawn at 15pt. */
  mark: ReactNode;
  /** A string is drawn in the card's own text; a node is the caller's own text (a find-aware host). */
  title: ReactNode;
  /** The owner's own state word ("finished its turn", "needs you"). */
  state?: ReactNode;
  /** The kind and age at the trailing edge ("Background run · 41s"). */
  meta?: ReactNode;
  /** The result. */
  children?: ReactNode;
  /**
   * What the result stands on (lab session-orchestration A5 "Runs in · When · Does", R1's evidence, M1's changed
   * lines): one quiet inset well under the result, at the card's inset radius. A `HappierWorkUpdateDetailTable`, or
   * the caller's own lines.
   */
  details?: ReactNode;
  facts?: readonly HappierWorkUpdateCardFact[];
  /** One quiet action that opens the footer (peek, ask a follow-up). */
  leadingAction?: ReactNode;
  /** The actions that close the footer; at most one primary. */
  actions?: ReactNode;
  /** Omitted inside a mounted plugin surface: the environment's theme. */
  theme?: HappierWorkTheme;
  /** Omitted inside a mounted plugin surface: the environment's text. */
  host?: HappierWorkHost;
  /**
   * The card the update stands on. Happier core passes its own card material; omitted, the card is a
   * plain bordered surface in the theme.
   */
  renderSurface?: (surface: HappierWorkUpdateCardSurface) => ReactNode;
}>;

/** What a host's card receives from a Work update card. */
export type HappierWorkUpdateCardSurface = Readonly<{
  testID: string;
  /** The tone's ring and tint (`resolveHappierWorkStatusSurfaceStyle`); `null` while the work is healthy. */
  toneStyle: HappierPortableStyle | null;
  children: ReactNode;
}>;

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: HAPPIER_PAGE_METRICS.headerGapPx,
    minWidth: 0,
    paddingHorizontal: HAPPIER_PAGE_METRICS.cardPaddingPx,
    paddingTop: HAPPIER_PAGE_METRICS.cardPaddingPx,
  },
  headAlone: { paddingBottom: HAPPIER_PAGE_METRICS.cardPaddingPx },
  mark: { flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  // Title, then the state word and kind: one line when they fit; on a narrow card (a phone) the state word and kind
  // move beneath the title instead of truncating with it, so the name holds its line and the state word survives.
  heading: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: HAPPIER_PAGE_METRICS.headerGapPx,
    rowGap: 2,
  },
  title: { flexShrink: 1, minWidth: 0, maxWidth: '100%' },
  status: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.headerGapPx, minWidth: 0 },
  word: { flexShrink: 1, minWidth: 0 },
  grow: { flexGrow: 1 },
  kind: { flexShrink: 1, minWidth: 0 },
  body: { paddingHorizontal: HAPPIER_PAGE_METRICS.cardPaddingPx, paddingTop: 6, paddingBottom: 13 },
  // The well stands a row-gap under the result, on the body's inset; its rows keep the card's compact rhythm.
  details: { gap: HAPPIER_PAGE_METRICS.rowCompactGapPx, paddingVertical: HAPPIER_PAGE_METRICS.rowCompactGapPx,
    paddingHorizontal: HAPPIER_PAGE_METRICS.rowContentGapPx, minWidth: 0 },
  detailsAfterResult: { marginTop: HAPPIER_PAGE_METRICS.rowCompactGapPx },
  table: { flexDirection: 'row', columnGap: HAPPIER_PAGE_METRICS.rowContentGapPx, minWidth: 0 },
  tableLabels: { flexShrink: 0, gap: HAPPIER_PAGE_METRICS.rowCompactGapPx },
  tableValues: { flex: 1, minWidth: 0, gap: HAPPIER_PAGE_METRICS.rowCompactGapPx },
  tableCell: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: HAPPIER_PAGE_METRICS.rowCompactGapPx,
    rowGap: HAPPIER_PAGE_METRICS.rowCompactGapPx,
    minWidth: 0,
    paddingLeft: HAPPIER_PAGE_METRICS.cardPaddingPx,
    paddingRight: HAPPIER_PAGE_METRICS.cardPaddingPx,
    paddingVertical: HAPPIER_PAGE_METRICS.rowCompactGapPx,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 5, marginRight: HAPPIER_PAGE_METRICS.rowContentGapPx, minWidth: 0, flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: HAPPIER_PAGE_METRICS.rowCompactGapPx, rowGap: HAPPIER_PAGE_METRICS.rowCompactGapPx },
});

export const HappierWorkUpdateCard = memo(function HappierWorkUpdateCard(props: HappierWorkUpdateCardProps) {
  const theme = useHappierWorkTheme(props.theme);
  const host = resolveHappierWorkHost(props.host);
  const { Text } = host;
  const prefix = props.slotTestIDPrefix ?? props.testID;
  const facts = props.facts ?? [];
  const hasResult = props.children !== undefined && props.children !== null && props.children !== false;
  const hasDetails = props.details !== undefined && props.details !== null && props.details !== false;
  const hasBody = hasResult || hasDetails;
  const hasFooter = facts.length > 0 || Boolean(props.leadingAction) || Boolean(props.actions);
  const toneStyle = resolveHappierWorkStatusSurfaceStyle(props.tone, theme.colors);
  const wordColor = resolveHappierWorkStatusWordColor(props.tone, theme.colors);

  const slot = (value: ReactNode, role: HappierWorkTextRole, color: string, testID: string, strong = false) => (
    typeof value === 'string'
      ? <Text role={role} strong={strong} numberOfLines={1} testID={testID} style={{ color }}>{value}</Text>
      : value
  );

  const content = (
    <>
      <View style={[styles.head, hasBody ? null : styles.headAlone]}>
        <View style={styles.mark}>{props.mark}</View>
        <View style={styles.heading} testID={`${prefix}-heading`}>
          <View style={styles.title}>{slot(props.title, 'cardTitle', theme.colors.text, `${prefix}-title`)}</View>
          <View style={styles.status}>
            {props.state === undefined || props.state === null ? null : (
              <View style={styles.word}>
                {slot(props.state, 'cardWord', wordColor ?? theme.colors.secondaryText, `${prefix}-state`, wordColor !== null)}
              </View>
            )}
            <View style={styles.grow} />
            {props.meta === undefined || props.meta === null ? null : (
              <View style={styles.kind}>{slot(props.meta, 'cardMeta', theme.colors.mutedText, `${prefix}-kind`)}</View>
            )}
          </View>
        </View>
      </View>
      {hasBody ? <View style={styles.body}>
        {hasResult ? props.children : null}
        {hasDetails ? (
          <View testID={`${prefix}-details`}
            // An ink wash, not a grey: it reads as one step in from the card on whatever ground the card stands on.
            style={[styles.details, hasResult ? styles.detailsAfterResult : null,
              { backgroundColor: softenHappierWorkColor(theme.colors.text, 0.035) ?? theme.colors.inset, borderRadius: theme.radii.inset }]}>
            {props.details}
          </View>
        ) : null}
      </View> : null}
      {hasFooter ? (
        <View
          testID={`${prefix}-footer`}
          style={[
            styles.footer,
            // On a tinted card the hairline is ink at a whisper, so it never fights the ring's hue.
            { borderTopColor: toneStyle ? softenHappierWorkColor(theme.colors.text, 0.07) ?? theme.colors.border : theme.colors.border },
          ]}
        >
          {props.leadingAction ?? null}
          {facts.map((fact) => (
            <View key={fact.id} style={styles.fact}>
              {fact.icon ?? null}
              {slot(fact.label, 'cardFact', theme.colors.secondaryText, `${prefix}-fact:${fact.id}`)}
            </View>
          ))}
          {/* The spacer only pushes actions to the end; without them a growing leading action keeps the whole row. */}
          {props.actions ? <><View style={styles.grow} /><View style={styles.actions}>{props.actions}</View></> : null}
        </View>
      ) : null}
    </>
  );

  if (props.renderSurface) return props.renderSurface({ testID: props.testID, toneStyle, children: content });
  const plain: HappierPortableStyle = {
    minWidth: 0,
    borderRadius: theme.radii.card,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
    overflow: 'hidden',
  };
  return <View testID={props.testID} style={[plain, toneStyle]}>{content}</View>;
});

/** One fact of a Work update's details well: its glyph and name, then the value and what it means. */
export type HappierWorkUpdateDetail = Readonly<{
  /** Stable within the table: its key and the end of its test id. */
  id: string;
  /** A 13pt glyph before the name, in the quietest ink. */
  icon?: ReactNode;
  /** The fact's name ("Runs in", "Check"), in quiet ink. */
  label: string;
  /** What it is ("Weekdays 09:00"); a node is the caller's own text (a command in mono, a thumbnail strip). */
  value: ReactNode;
  /** What it means, after a dot ("Monday to Friday"). */
  note?: string | null;
  /** A control or onward mark at the row's end (a chevron, an open-externally arrow). */
  trailing?: ReactNode;
}>;

/**
 * A details well's facts as one table (lab session-orchestration A5, R1): names in a quiet column, values beside
 * them on one line each, so every value starts on one edge in any language without a fixed name width.
 */
export const HappierWorkUpdateDetailTable = memo(function HappierWorkUpdateDetailTable(props: Readonly<{
  rows: readonly HappierWorkUpdateDetail[];
  testID?: string;
  theme?: HappierWorkTheme;
  host?: HappierWorkHost;
}>) {
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const prefix = props.testID ?? 'work-update-detail';
  const cells = props.rows.map(row => ({
    id: row.id,
    label: (
      <View key={row.id} style={styles.tableCell}>
        {row.icon ?? null}
        <Text role="rowState" numberOfLines={1} style={{ color: theme.colors.secondaryText }}>{row.label}</Text>
      </View>
    ),
    value: (
      <View key={row.id} style={styles.tableCell} testID={`${prefix}:${row.id}`}>
        <View style={{ flexShrink: 1, minWidth: 0 }}>
          <Text role="rowState" numberOfLines={1} style={{ color: theme.colors.secondaryText }}>
            {typeof row.value === 'string' ? <Text role="rowState" style={{ color: theme.colors.text }}>{row.value}</Text> : null}
            {typeof row.value === 'string' && row.note ? `${FACT_SEPARATOR}${row.note}` : null}
          </Text>
          {typeof row.value === 'string' ? null : row.value}
        </View>
        {typeof row.value !== 'string' && row.note ? (
          <Text role="rowState" numberOfLines={1} style={{ color: theme.colors.secondaryText, flexShrink: 1 }}>{row.note}</Text>
        ) : null}
        {row.trailing ? <View style={{ marginLeft: 'auto', flexShrink: 0 }}>{row.trailing}</View> : null}
      </View>
    ),
  }));
  if (Platform.OS === 'web') {
    // The grid sizes one shared label column while the DOM reads each fact in row order.
    return (
      <div data-testid={props.testID} style={{ display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)',
        columnGap: HAPPIER_PAGE_METRICS.rowContentGapPx, rowGap: HAPPIER_PAGE_METRICS.rowCompactGapPx, minWidth: 0 }}>
        {cells.map(({ id, label, value }) => <Fragment key={id}>{label}{value}</Fragment>)}
      </div>
    );
  }
  return (
    <View style={styles.table} testID={props.testID}>
      <View style={styles.tableLabels}>{cells.map(cell => cell.label)}</View>
      <View style={styles.tableValues}>{cells.map(cell => cell.value)}</View>
    </View>
  );
});
