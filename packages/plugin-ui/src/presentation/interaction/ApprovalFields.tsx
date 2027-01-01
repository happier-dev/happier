import { useContext, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { View } from 'react-native';

import {
  useOptionalHappierUiPalette,
  useOptionalHappierUiTheme,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import type { HappierUiTypography } from '../../environment/types.js';
import { happierPageTextMetrics } from '../layout/pageText.js';
import type { HappierPortableStyle } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { HappierApprovalFirstFactContext } from './approvalFirstFact.js';

/** One labelled leaf of a structured value; a group heading has no value and indents what follows it by `depth`. */
export type HappierApprovalFieldEntry<TSource = never> = Readonly<{
  label: string;
  value: string | null;
  depth: number;
  /** What the host reads to name the value (an id it knows by name); see `Resolve`. */
  source?: TSource;
}>;

/**
 * One argument of a request, already readable: a value, a structured value's entries, questions and the answers
 * given, or a notice that the value cannot be shown here.
 */
export type HappierApprovalFieldRow<TSource = never> =
  | Readonly<{
      kind: 'value';
      key: string;
      /** Empty for a sentence of its own, which then reads as a quieter line. */
      label: string;
      value: string;
      /** A quieter line that finishes the value's thought (what a permission does not promise). */
      note?: string;
      source?: TSource;
      /**
       * `code`: an exact literal people compare character by character (an unknown key, an id with no name), drawn
       * in the code face unless the host's `Resolve` names it.
       */
      format?: 'code';
    }>
  | Readonly<{
      kind: 'entries';
      key: string;
      label: string;
      entries: readonly HappierApprovalFieldEntry<TSource>[];
    }>
  | Readonly<{
      kind: 'answers';
      key: string;
      label: string;
      answers: readonly Readonly<{
        question: string;
        values: readonly string[];
      }>[];
    }>
  | Readonly<{
      kind: 'notice';
      key: string;
      label: string;
      title: string;
      body: string;
      testID?: string;
    }>;

export type HappierApprovalFieldsTextRole =
  | 'tableLabel'
  | 'label'
  | 'value'
  | 'entryGroup'
  | 'entryLabel'
  | 'entryValue'
  | 'question'
  | 'noticeTitle'
  | 'noticeBody';

export type HappierApprovalFieldsTextRender = (
  input: Readonly<{
    role: HappierApprovalFieldsTextRole;
    text: string;
    style: HappierPortableStyle;
  }>,
) => ReactNode;

/**
 * A same-realm host that knows some values by name (a Session, a Home) reads each sourced value through this
 * slot and hands back the words to show; without it a value reads as given.
 */
export type HappierApprovalFieldResolve<TSource> = ComponentType<
  Readonly<{
    source: TSource;
    label: string;
    value: string;
    children: (
      /** `named`: the host replaced the value with a name, so a `code` literal reads as words again. `note`: what it read beside it. */
      resolved: Readonly<{ label: string; value: string; named?: boolean; note?: string }>,
    ) => ReactNode;
  }>
>;

export type HappierApprovalFieldsColors = Readonly<{
  /** Values and questions. */
  text: string;
  /** Labels and group headings. */
  secondaryText: string;
  /** A structured value's keys on a page, a step quieter than their values. */
  mutedText: string;
  /** The notice that a value cannot be shown. */
  danger: string;
  /** The table's quiet inset fill, a step in from the card it sits in. */
  inset: string;
}>;

export type HappierApprovalFieldsSpace = Readonly<{
  s2: number;
  s4: number;
  s6: number;
  s8: number;
  s10: number;
  s12: number;
}>;

export const HAPPIER_APPROVAL_FIELDS_METRICS = Object.freeze({
  /** The table's key column: wide enough for the common argument names, so the values share one edge. */
  tableLabelWidthPx: 96,
  /** A page facts list's key column: its labels are short single words (Where, Path, As). */
  pageLabelWidthPx: 56,
  /** How far a structured value's nested entries step in per level. */
  entryIndentPx: 12,
  space: Object.freeze({
    s2: 2,
    s4: 4,
    s6: 6,
    s8: 8,
    s10: 10,
    s12: 12,
  }) satisfies HappierApprovalFieldsSpace,
  radiusPx: 8,
});

/** What every part of the fields shares: the host's inks, steps, faces and text owner. */
export type HappierApprovalFieldsLook<TSource = never> = Readonly<{
  Resolve?: HappierApprovalFieldResolve<TSource>;
  colors?: HappierApprovalFieldsColors;
  space?: HappierApprovalFieldsSpace;
  /** The host's type faces; omitted, the mounted environment's (a numeric weight without either). */
  typography?: HappierUiTypography | null;
  renderText?: HappierApprovalFieldsTextRender;
}>;

export type HappierApprovalFieldEntriesProps<TSource = never> =
  HappierApprovalFieldsLook<TSource> &
    Readonly<{
      entries: readonly HappierApprovalFieldEntry<TSource>[];
      /**
       * `card` (default): the card's own value type. `page`: a page row's description size, the keys a step quieter
       * than their values.
       */
      density?: 'card' | 'page';
      /**
       * The entries sit under their argument's name rather than beside it (a stacked field on a phone, the stack
       * anatomy): they step in one level so the nesting still reads.
       */
      stacked?: boolean;
      /** The argument's name as its row already shows it: entries that all repeat it don't say it again. */
      rowLabel?: string;
    }>;

export type HappierApprovalFieldsProps<TSource = never> =
  HappierApprovalFieldsLook<TSource> &
    Readonly<{
      rows: readonly HappierApprovalFieldRow<TSource>[];
      /**
       * `table` (default): an open card's arguments as one inset table, label beside value — the card already says
       * what is asked, so the table carries no heading or border of its own. `stack`: each label over its value,
       * for a body that already sits behind a "Details" line.
       */
      anatomy?: 'table' | 'stack';
      /**
       * `card` (default): the open card's inset table. `page`: a short facts list on the page beneath the thing
       * asked (a script's command): no inset, the compact key column and a page row's description size, the keys a
       * step quieter than their values.
       */
      density?: 'card' | 'page';
      /** The last line of the fields (a Technical details disclosure). */
      footer?: ReactNode;
      radius?: number;
      testID?: string;
    }>;

const renderDefaultText: HappierApprovalFieldsTextRender = (input) => (
  <HappierText style={input.style}>{input.text}</HappierText>
);

type ApprovalFieldsStyleKey =
  | HappierApprovalFieldsTextRole
  | 'codeValue'
  | 'pageCodeValue'
  | 'pageEntryGroup'
  | 'pageEntryLabel'
  | 'pageEntryValue';

function useApprovalFieldsLook<TSource>(
  props: HappierApprovalFieldsLook<TSource>,
) {
  const theme = useOptionalHappierUiTheme();
  const palette = useOptionalHappierUiPalette(theme);
  const environmentTypography = useOptionalHappierUiTypography();
  const typography =
    props.typography === undefined ? environmentTypography : props.typography;
  const colors: HappierApprovalFieldsColors | null =
    props.colors ??
    (theme
      ? {
          text: theme.colors.text,
          secondaryText: theme.colors.secondaryText,
          mutedText: theme.colors.mutedText,
          danger: theme.statusText?.danger ?? theme.colors.danger,
          inset: palette?.inset ?? theme.colors.control,
        }
      : null);
  const role = (
    name: Parameters<typeof resolveHappierTypeRoleStyle>[0],
    emphasis?: Parameters<typeof resolveHappierTypeRoleStyle>[3],
  ) => resolveHappierTypeRoleStyle(name, theme, typography, emphasis);
  const ink = (color: keyof HappierApprovalFieldsColors) =>
    colors ? { color: colors[color] } : {};
  const value = { ...role('label', 'regular'), ...ink('text') };
  const description = happierPageTextMetrics('rowDescription');
  // The host's code face at the value's own size (as a page's code value reads), else the platform's monospace.
  const codeFace = { fontFamily: typography?.mono?.fontFamily ?? theme?.typography.code.fontFamily ?? 'monospace' };
  const styles: Readonly<Record<ApprovalFieldsStyleKey, HappierPortableStyle>> =
    {
      // The key reads in the value's own size and line, regular and quieter, so a table row is one line.
      tableLabel: { ...value, ...ink('secondaryText') },
      label: { ...role('meta', 'semiBold'), ...ink('secondaryText') },
      value,
      entryGroup: { ...role('body', 'semiBold'), ...ink('secondaryText') },
      entryLabel: {
        ...role('body'),
        lineHeight: value.lineHeight,
        ...ink('secondaryText'),
      },
      entryValue: value,
      codeValue: { ...value, ...codeFace },
      pageCodeValue: { ...description, ...ink('secondaryText'), ...codeFace },
      question: { ...role('label', 'semiBold'), ...ink('text') },
      noticeTitle: { ...role('label', 'semiBold'), ...ink('danger') },
      noticeBody: { ...value, ...ink('secondaryText') },
      pageEntryGroup: {
        ...description,
        fontWeight: '500',
        ...ink('secondaryText'),
      },
      pageEntryLabel: { ...description, ...ink('mutedText') },
      pageEntryValue: { ...description, ...ink('secondaryText') },
    };
  const renderText = props.renderText ?? renderDefaultText;
  return {
    colors,
    styles,
    space: props.space ?? HAPPIER_APPROVAL_FIELDS_METRICS.space,
    text: (
      textRole: HappierApprovalFieldsTextRole,
      text: string,
      style: HappierPortableStyle = styles[textRole],
    ) => renderText({ role: textRole, text, style }),
  };
}

/** Reads a sourced value through the host's `Resolve`, or as given. */
function ResolvedText<TSource>(
  props: Readonly<{
    Resolve?: HappierApprovalFieldResolve<TSource>;
    source?: TSource;
    label: string;
    value: string;
    children: (
      resolved: Readonly<{ label: string; value: string; named?: boolean; note?: string }>,
    ) => ReactNode;
  }>,
) {
  const { Resolve } = props;
  if (!Resolve || props.source === undefined)
    return <>{props.children({ label: props.label, value: props.value })}</>;
  return (
    <Resolve source={props.source} label={props.label} value={props.value}>
      {props.children}
    </Resolve>
  );
}

type HappierApprovalFieldEntryLine<TSource> =
  | Readonly<{ kind: 'entry'; entry: HappierApprovalFieldEntry<TSource> }>
  | Readonly<{ kind: 'list'; label: string | null; depth: number; source?: TSource; items: readonly HappierApprovalFieldEntry<TSource>[] }>;

/**
 * A key whose children are only numbered leaves is a list: it reads as one line of those values, not numbered rows.
 * Names that follow each other under one label are one too, and a label that only repeats the row's is not said again.
 */
function readApprovalFieldEntryLines<TSource>(
  entries: readonly HappierApprovalFieldEntry<TSource>[],
  rowLabel: string | undefined,
): readonly HappierApprovalFieldEntryLine<TSource>[] {
  const lines: HappierApprovalFieldEntryLine<TSource>[] = [];
  const isName = (index: number) => entries[index]!.value !== null && entries[index]!.source !== undefined
    && (entries[index + 1]?.depth ?? 0) <= entries[index]!.depth;
  if (entries.length > 0 && entries.every((entry, index) => entry.depth === 0 && /^\d+$/u.test(entry.label) && isName(index)))
    return [{ kind: 'list', label: null, depth: 0, items: entries }];
  // Beside other entries the label still tells which of them it is.
  const said = entries.every(entry => entry.depth === 0 && entry.value !== null && entry.label === rowLabel);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    let end = index + 1;
    while (end < entries.length && entries[end]!.depth > entry.depth) end += 1;
    const children = entries.slice(index + 1, end);
    if (entry.value === null && children.length > 0 && children.every(child =>
      child.depth === entry.depth + 1 && child.value !== null && /^\d+$/u.test(child.label))) {
      lines.push({ kind: 'list', label: entry.label, depth: entry.depth, items: children });
      index = end - 1;
      continue;
    }
    end = index + 1;
    if (isName(index)) while (end < entries.length && entries[end]!.depth === entry.depth
      && entries[end]!.label === entry.label && isName(end)) end += 1;
    if (said || end > index + 1) {
      lines.push({ kind: 'list', label: said ? null : entry.label, depth: entry.depth, source: entry.source, items: entries.slice(index, end) });
      index = end - 1;
    } else lines.push({ kind: 'entry', entry });
  }
  return lines;
}

/** A structured value as one labelled line per leaf, groups indented beneath their key, a list as one line. */
export function HappierApprovalFieldEntries<TSource = never>(
  props: HappierApprovalFieldEntriesProps<TSource>,
) {
  const { styles, space, text } = useApprovalFieldsLook(props);
  const page = props.density === 'page';
  if (props.entries.length === 0) return null;
  const lines = readApprovalFieldEntryLines(props.entries, props.rowLabel);
  // Names under their own label stand on the edge of every other stacked value; only labelled lines step in.
  const plainList = lines.length === 1 && lines[0]!.kind === 'list' && lines[0]!.label === null;
  return (
    <View style={{ gap: space.s4, ...(props.stacked && !plainList ? { paddingLeft: HAPPIER_APPROVAL_FIELDS_METRICS.entryIndentPx } : null) }}>
      {lines.map((line, index) => line.kind === 'list' ? (
        <View
          key={`${index}:${line.label ?? ''}`}
          style={{
            flexDirection: 'row',
            alignItems: 'baseline',
            gap: space.s8,
            paddingLeft: line.depth * HAPPIER_APPROVAL_FIELDS_METRICS.entryIndentPx,
          }}
        >
          {line.label === null ? null : (
            <ResolvedText Resolve={props.Resolve} source={line.source} label={line.label} value="">
              {(resolved) => text('entryLabel', resolved.label, page ? styles.pageEntryLabel : styles.entryLabel)}
            </ResolvedText>
          )}
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap' }}>
            {line.items.map((item, itemIndex) => (
              <ResolvedText key={`${itemIndex}:${item.label}`} Resolve={props.Resolve} source={item.source}
                label={item.label} value={item.value ?? ''}>
                {(resolved) => text('entryValue', itemIndex < line.items.length - 1 ? `${resolved.value}, ` : resolved.value,
                  page ? styles.pageEntryValue : styles.entryValue)}
              </ResolvedText>
            ))}
          </View>
        </View>
      ) : (() => { const entry = line.entry; return (
        <View
          key={`${index}:${entry.label}`}
          style={{
            flexDirection: 'row',
            alignItems: 'baseline',
            gap: space.s8,
            paddingLeft:
              entry.depth * HAPPIER_APPROVAL_FIELDS_METRICS.entryIndentPx,
          }}
        >
          {entry.value === null ? (
            // A heading the host can name (a Group) reads by that name; otherwise by its own label.
            <ResolvedText Resolve={props.Resolve} source={entry.source} label={entry.label} value="">
              {(resolved) => text('entryGroup', resolved.named && resolved.value ? resolved.value : entry.label,
                page ? styles.pageEntryGroup : styles.entryGroup)}
            </ResolvedText>
          ) : (
            <ResolvedText
              Resolve={props.Resolve}
              source={entry.source}
              label={entry.label}
              value={entry.value}
            >
              {(resolved) => (
                <>
                  {text(
                    'entryLabel',
                    resolved.label,
                    { ...(page ? styles.pageEntryLabel : styles.entryLabel), flexShrink: 1, minWidth: 0, maxWidth: '60%' },
                  )}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {text(
                      'entryValue',
                      resolved.value,
                      page ? styles.pageEntryValue : styles.entryValue,
                    )}
                  </View>
                </>
              )}
            </ResolvedText>
          )}
        </View>
      ); })())}
    </View>
  );
}

/**
 * The arguments an approval would run with, in one anatomy for every surface that asks: Happier's own approval
 * cards and the approvals a plugin's Actions request. The caller supplies readable rows; deciding, waiting and
 * settling stay with the request's owner.
 */
export function HappierApprovalFields<TSource = never>(
  props: HappierApprovalFieldsProps<TSource>,
) {
  const { colors, space, styles, text } = useApprovalFieldsLook(props);
  const page = props.density === 'page';
  // Inside a bounded prompt, the table reports where its first row (the deciding fact) ends within the facts.
  const reportFirstFact = useContext(HappierApprovalFirstFactContext);
  const [tableTop, setTableTop] = useState<number | null>(null);
  const [firstRowBottom, setFirstRowBottom] = useState<number | null>(null);
  useEffect(() => {
    if (reportFirstFact && tableTop !== null && firstRowBottom !== null) reportFirstFact(tableTop + firstRowBottom);
  }, [firstRowBottom, reportFirstFact, tableTop]);
  const keyText = (label: string) =>
    page ? text('tableLabel', label, styles.pageEntryLabel) : text('tableLabel', label);
  const valueText = (value: string, code = false) =>
    page ? text('value', value, code ? styles.pageCodeValue : styles.pageEntryValue)
      : text('value', value, code ? styles.codeValue : undefined);
  /** A value with its quieter line beneath it, in a page row's description step. */
  const withNote = (row: HappierApprovalFieldRow<TSource>, value: ReactNode, resolvedNote?: string) => {
    const note = [resolvedNote, row.kind === 'value' ? row.note : undefined].filter(Boolean).join('\n');
    return note ? <View style={{ gap: space.s2 }}>{value}{text('value', note, styles.pageEntryValue)}</View> : value;
  };
  const isCode = (row: HappierApprovalFieldRow<TSource>, resolved: Readonly<{ named?: boolean }>) =>
    row.kind === 'value' && row.format === 'code' && resolved.named !== true;
  const look: HappierApprovalFieldsLook<TSource> = {
    Resolve: props.Resolve,
    colors: props.colors,
    space: props.space,
    typography: props.typography,
    renderText: props.renderText,
  };

  const content = (row: HappierApprovalFieldRow<TSource>) => {
    // Beneath its label (always, in the table too) a grouped fact takes the stacked indent, never a narrow column.
    if (row.kind === 'entries')
      return (
        <HappierApprovalFieldEntries<TSource>
          {...look}
          entries={row.entries}
          rowLabel={row.label}
          density={page ? 'page' : 'card'}
          stacked
        />
      );
    if (row.kind === 'answers') {
      return (
        <View style={{ gap: space.s10 }}>
          {row.answers.map((answer, index) => (
            <View key={`${answer.question}:${index}`} style={{ gap: space.s2 }}>
              {text('question', answer.question)}
              {answer.values.map((value, valueIndex) => (
                <View key={`${value}:${valueIndex}`}>
                  {text('value', value)}
                </View>
              ))}
            </View>
          ))}
        </View>
      );
    }
    if (row.kind === 'notice') {
      return (
        <View testID={row.testID} style={{ gap: space.s2 }}>
          {text('noticeTitle', row.title)}
          {text('noticeBody', row.body)}
        </View>
      );
    }
    return text('value', row.value);
  };

  const rowTestID = (row: HappierApprovalFieldRow<TSource>) =>
    props.testID ? `${props.testID}.row:${row.key}` : undefined;

  if (props.anatomy === 'stack') {
    return (
      <View testID={props.testID} style={{ gap: space.s12 }}>
        <View style={{ gap: space.s10 }}>
          {props.rows.map((row) => (
            <View
              key={row.key}
              testID={rowTestID(row)}
              style={{ gap: space.s4 }}
            >
              {row.kind === 'value' ? (
                <ResolvedText
                  Resolve={props.Resolve}
                  source={row.source}
                  label={row.label}
                  value={row.value}
                >
                  {(resolved) => (
                    <>
                      {resolved.label ? text('label', resolved.label) : null}
                      {withNote(row, text('value', resolved.value, isCode(row, resolved) ? styles.codeValue : resolved.label ? undefined : styles.pageEntryValue), resolved.note)}
                    </>
                  )}
                </ResolvedText>
              ) : (
                <>
                  {text('label', row.label)}
                  {content(row)}
                </>
              )}
            </View>
          ))}
        </View>
        {props.footer}
      </View>
    );
  }

  const labelColumn: HappierPortableStyle = {
    width: page
      ? HAPPIER_APPROVAL_FIELDS_METRICS.pageLabelWidthPx
      : HAPPIER_APPROVAL_FIELDS_METRICS.tableLabelWidthPx,
    flexShrink: 0,
  };
  return (
    <View
      testID={props.testID}
      onLayout={reportFirstFact ? (event) => setTableTop(event.nativeEvent.layout.y) : undefined}
      style={
        page
          ? { gap: space.s4 }
          : {
              borderRadius:
                props.radius ?? HAPPIER_APPROVAL_FIELDS_METRICS.radiusPx,
              ...(colors ? { backgroundColor: colors.inset } : null),
              paddingHorizontal: space.s12,
              paddingVertical: space.s8,
              gap: space.s6,
            }
      }
    >
      {props.rows.map((row, rowIndex) =>
        row.kind === 'value' ? (
          <View
            key={row.key}
            testID={rowTestID(row)}
            onLayout={reportFirstFact && rowIndex === 0 ? (event) => {
              const { y, height } = event.nativeEvent.layout;
              setFirstRowBottom(y + height);
            } : undefined}
            style={{
              flexDirection: 'row',
              alignItems: 'baseline',
              gap: space.s12,
            }}
          >
            <ResolvedText
              Resolve={props.Resolve}
              source={row.source}
              label={row.label}
              value={row.value}
            >
              {(resolved) => (
                <>
                  <View style={labelColumn}>{keyText(resolved.label)}</View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {withNote(row, valueText(resolved.value, isCode(row, resolved)), resolved.note)}
                  </View>
                </>
              )}
            </ResolvedText>
          </View>
        ) : (
          // A grouped fact, questions and answers, or the notice that a value cannot be shown, are content rather
          // than one value: they sit beneath the argument's name, so their own labels never squeeze a narrow column.
          <View key={row.key} testID={rowTestID(row)} style={{ gap: space.s4 }}
            onLayout={reportFirstFact && rowIndex === 0 ? (event) => {
              const { y, height } = event.nativeEvent.layout;
              setFirstRowBottom(y + height);
            } : undefined}>
            {text('label', row.label)}
            {content(row)}
          </View>
        ),
      )}
      {props.footer}
    </View>
  );
}
