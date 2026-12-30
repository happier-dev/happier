import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';
import { InlineCode } from '@/components/ui/text/InlineCode';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CopyIconButton } from '@/components/ui/copy/CopyIconButton';
import { t } from '@/text';
import { Typography } from '@/constants/Typography';

/** A path or command has no spaces to break at; on web it wraps anywhere instead of running past the row. Native text already breaks long words. */
const WRAP_LONG_TOKENS: { overflowWrap?: 'anywhere' } =
  Platform.OS === 'web' ? { overflowWrap: 'anywhere' } : {};

/**
 * On web a path breaks after its separators, never inside a name: `<wbr>` adds the break chance without changing the
 * copied text, and `overflowWrap` stays the last resort for a token with no separator. Native text breaks on its own.
 */
function withSeparatorBreaks(value: string): React.ReactNode {
  if (Platform.OS !== 'web') return value;
  const segments: string[] = [];
  let start = 0;
  for (let index = 0; index < value.length - 1; index += 1) {
    if (value[index] !== '/' && value[index] !== '\\') continue;
    // A run of separators (the `//` after a scheme) stays together; the break comes after the last one.
    if (value[index + 1] === '/' || value[index + 1] === '\\') continue;
    segments.push(value.slice(start, index + 1));
    start = index + 1;
  }
  if (segments.length === 0) return value;
  segments.push(value.slice(start));
  return segments.map((segment, index) => (
    <React.Fragment key={index}>
      {index > 0 ? React.createElement('wbr') : null}
      {segment}
    </React.Fragment>
  ));
}

/** The label column: wide enough for a short phrase ("Before it starts"), so every value shares one edge. */
const FIELD_LABEL_WIDTH_PX = 128;

/**
 * A read-only fact's anatomy inside a page row (an approval's arguments, a service's configuration): the label stays
 * quiet and the value reads first, at every width. Wide, the labels share one column and the values one edge down the
 * section; a phone sets each label above its value. Render it as an info `Item`'s title so the row keeps the section's
 * sheet, dividers and insets.
 */
export function FieldLayout(
  props: Readonly<{
    label: string;
    columns: boolean;
    children: React.ReactNode;
  }>,
) {
  return (
    <View style={props.columns ? styles.columns : styles.stacked}>
      <Text style={props.columns ? styles.columnLabel : styles.stackedLabel}>
        {props.label}
      </Text>
      <View style={styles.columnValue}>{props.children}</View>
    </View>
  );
}

/** A list of names collapses past a handful: the first ones and "+N more", which opens the rest (never hidden). */
const FIELD_NAMES_SHOWN = 5;

/**
 * A value, the names it lists as chips, then the quieter line that finishes it. `code` sets a literal people compare
 * character by character (a fingerprint, an image, a command) in the code face at the row's size.
 */
export function FieldValue(
  props: Readonly<{
    value: string;
    names?: readonly string[];
    namesDisclosure?: boolean;
    note?: string | null;
    code?: boolean;
    /** An identifier that keeps one line and ellipsizes; its exact value is shown where the caller keeps it whole. */
    singleLine?: boolean;
    /** The value's own mark (a Machine, an account, a runtime) at the value's leading edge, on its first line. */
    mark?: React.ReactNode;
    /** The exact value one Copy away, when the row shows its short form (a digest's first characters). */
    copyValue?: string;
  }>,
) {
  const [namesView, setNamesView] = React.useState<'closed' | 'preview' | 'all'>(props.namesDisclosure ? 'closed' : 'preview');
  const names = props.names ?? [];
  // One more than the handful shows whole: "+1 more" would hide nothing worth a press.
  const collapsed = namesView !== 'all' && names.length > FIELD_NAMES_SHOWN + 1;
  return (
    <View style={styles.value}>
      {names.length && props.namesDisclosure ? <TextLinkButton label={props.value} expanded={namesView !== 'closed'}
        trailingIcon={namesView === 'closed' ? 'caret-down' : 'caret-up'}
        onPress={() => setNamesView(view => view === 'closed' ? 'preview' : 'closed')} /> : null}
      {names.length ? namesView === 'closed' ? null : (
        <View style={styles.names}>
          {(collapsed ? names.slice(0, FIELD_NAMES_SHOWN) : names).map((name) => (
            <InlineCode key={name}>{name}</InlineCode>
          ))}
          {collapsed ? <TextLinkButton size="meta" label={t('tools.common.more', { count: names.length - FIELD_NAMES_SHOWN })}
            onPress={() => setNamesView('all')} /> : null}
        </View>
      ) : props.mark ? (
        <View style={styles.markedValue}>
          <View style={styles.valueMark}>{props.mark}</View>
          <Text style={[props.code ? styles.codeValueText : styles.valueText, styles.markedText]} numberOfLines={props.singleLine ? 1 : undefined}>
            {props.singleLine ? props.value : withSeparatorBreaks(props.value)}
          </Text>
        </View>
      ) : props.copyValue ? (
        <View style={styles.copyValue}>
          <Text style={[props.code ? styles.codeValueText : styles.valueText, styles.markedText]} numberOfLines={1}>{props.value}</Text>
          <CopyIconButton text={props.copyValue} />
        </View>
      ) : (
        <Text style={props.code ? styles.codeValueText : styles.valueText} numberOfLines={props.singleLine ? 1 : undefined}>
          {props.singleLine ? props.value : withSeparatorBreaks(props.value)}
        </Text>
      )}
      {props.note ? <Text style={styles.noteText}>{props.note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  columns: {
    flexDirection: 'row',
    gap: theme.space.s16,
  },
  // The label sits on the value's first line: the steps differ, so it drops by half their difference.
  columnLabel: {
    ...happierPageTextMetrics('rowDescription'),
    width: FIELD_LABEL_WIDTH_PX,
    flexShrink: 0,
    paddingTop:
      (happierPageTextMetrics('rowTitle').lineHeight -
        happierPageTextMetrics('rowDescription').lineHeight) /
      2,
    color: theme.colors.text.tertiary,
  },
  stacked: {
    gap: theme.space.s4,
  },
  stackedLabel: {
    ...happierPageTextMetrics('rowDescription'),
    color: theme.colors.text.tertiary,
  },
  columnValue: {
    flex: 1,
    minWidth: 0,
  },
  value: {
    gap: theme.space.s4,
  },
  valueText: {
    ...happierPageTextMetrics('rowTitle'),
    ...Typography.default(),
    ...WRAP_LONG_TOKENS,
    color: theme.colors.text.primary,
  },
  codeValueText: {
    ...happierPageTextMetrics('rowTitle'),
    ...Typography.mono(),
    ...WRAP_LONG_TOKENS,
    color: theme.colors.text.primary,
  },
  markedValue: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
  },
  copyValue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  // The mark sits centred on the value's first line, so a wrapped value keeps it at its start.
  valueMark: {
    height: happierPageTextMetrics('rowTitle').lineHeight,
    justifyContent: 'center',
  },
  markedText: {
    flexShrink: 1,
    minWidth: 0,
  },
  noteText: {
    ...happierPageTextMetrics('rowDescription'),
    ...Typography.default(),
    color: theme.colors.text.secondary,
  },
  names: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s4,
  },
}));
