import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';
import stringWidth from 'string-width';

import { compactHomePath } from '@/ui/format/styles';
import { formatSessionUpdatedAtForCli, shortenSessionIdForCli } from '@/ui/sessionListFormatting';
import { resolveSessionSelectorColumnLayout, truncateEnd, truncateMiddle } from '@/ui/sessionTableLayout';

export type SessionActionSelectorRow = Readonly<{
  sessionId: string;
  agentId: string;
  updatedAt: number;
  title: string;
  path: string;
  annotation?: string | null;
  probeable?: boolean;
  disabled?: boolean;
  disabledReason?: string | null;
}>;

export function findNextSessionActionSelectorIndex(
  rows: ReadonlyArray<SessionActionSelectorRow>,
  start: number,
  direction: 1 | -1,
): number {
  if (rows.length === 0) return 0;
  const normalizedStart = Number.isInteger(start)
    ? Math.max(0, Math.min(rows.length - 1, start))
    : 0;
  return (normalizedStart + direction + rows.length) % rows.length;
}

function resolveInitialSelectedIndex(rows: ReadonlyArray<SessionActionSelectorRow>): number {
  const firstEnabled = rows.findIndex((row) => !row.disabled);
  return firstEnabled === -1 ? 0 : firstEnabled;
}

export function resolveSessionActionSelectorDisabledGroupLabel(actionVerb: string): string {
  const verb = actionVerb.trim().toLowerCase();
  return `Cannot ${verb || 'select'}`;
}

const graphemes = new Intl.Segmenter();

function wrapSelectorText(text: string, columns: number): string[] {
  return text.split('\n').flatMap((paragraph) => {
    if (stringWidth(paragraph) <= columns) return [paragraph];
    const lines: string[] = [];
    let line = '';
    let width = 0;
    const finishLine = () => {
      lines.push(line);
      line = '';
      width = 0;
    };
    for (const word of paragraph.match(/ +|[^ ]+/gu) ?? []) {
      const wordWidth = stringWidth(word);
      if (width > 0 && !word.startsWith(' ') && width + wordWidth > columns) finishLine();
      if (wordWidth <= columns && width + wordWidth <= columns) {
        line += word;
        width += wordWidth;
        continue;
      }
      for (const { segment } of graphemes.segment(word)) {
        const segmentWidth = stringWidth(segment);
        if (width > 0 && width + segmentWidth > columns) finishLine();
        line += segment;
        width += segmentWidth;
      }
    }
    return [...lines, line];
  });
}

export function resolveSessionActionSelectorViewport(params: Readonly<{
  rowLines: readonly number[];
  selectedIndex: number;
  availableLines: number;
  pageIndicatorLines: number;
}>): Readonly<{ startIndex: number; endIndex: number }> {
  const { rowLines, availableLines, pageIndicatorLines } = params;
  if (rowLines.reduce((total, lines) => total + lines, 0) <= availableLines || rowLines.length === 0) {
    return { startIndex: 0, endIndex: rowLines.length };
  }

  let startIndex = params.selectedIndex;
  let endIndex = startIndex + 1;
  let remaining = availableLines - pageIndicatorLines - rowLines[startIndex];
  while (startIndex > 0 && rowLines[startIndex - 1] <= remaining) {
    remaining -= rowLines[--startIndex];
  }
  while (endIndex < rowLines.length && rowLines[endIndex] <= remaining) {
    remaining -= rowLines[endIndex++];
  }
  return { startIndex, endIndex };
}

export function resolveSessionActionSelectorIndicator(params: Readonly<{
  disabled?: boolean;
  isSelected: boolean;
}>): string {
  return params.isSelected ? '› ' : '  ';
}

export function resolveSessionActionSelectorEnterResult(
  row: SessionActionSelectorRow | null | undefined,
  actionVerb: string,
): Readonly<{ type: 'selected'; sessionId: string } | { type: 'blocked'; message: string } | { type: 'none' }> {
  if (!row) return { type: 'none' };
  if (!row.disabled) return { type: 'selected', sessionId: row.sessionId };

  const reason = row.disabledReason?.trim() || row.annotation?.trim();
  return {
    type: 'blocked',
    message: reason || `This session cannot be ${actionVerb.trim() || 'selected'}ed.`,
  };
}

function HeaderRow(props: Readonly<{
  layout: ReturnType<typeof resolveSessionSelectorColumnLayout>;
}>): React.ReactElement | null {
  const { layout } = props;
  if (!layout) return null;
  return (
    <Box>
      <Box width={layout.indicatorWidth} flexShrink={0}>
        <Text>  </Text>
      </Box>
      <Box width={layout.titleWidth} flexShrink={0}>
        <Text dimColor>Title</Text>
      </Box>
      <Box width={layout.separatorWidth} flexShrink={0}><Text> </Text></Box>
      <Box width={layout.agentWidth} flexShrink={0}>
        <Text dimColor>Agent</Text>
      </Box>
      <Box width={layout.separatorWidth} flexShrink={0}><Text> </Text></Box>
      <Box width={layout.updatedWidth} flexShrink={0}>
        <Text dimColor>Updated</Text>
      </Box>
      <Box width={layout.separatorWidth} flexShrink={0}><Text> </Text></Box>
      <Box width={layout.idWidth} flexShrink={0}>
        <Text dimColor>Id</Text>
      </Box>
      <Box width={layout.separatorWidth} flexShrink={0}><Text> </Text></Box>
      <Box width={layout.pathWidth} flexShrink={0}>
        <Text dimColor>Path</Text>
      </Box>
    </Box>
  );
}

function resolveRowText(
  row: SessionActionSelectorRow,
  layout: ReturnType<typeof resolveSessionSelectorColumnLayout>,
  columns: number,
) {
  const title = row.title.trim() || '(untitled)';
  if (!layout) return { title: wrapSelectorText(title, Math.max(1, columns - 2)) };

  return {
    title: wrapSelectorText(truncateEnd(title, layout.titleWidth), layout.titleWidth),
    agent: wrapSelectorText(truncateEnd(row.agentId, layout.agentWidth), layout.agentWidth),
    id: wrapSelectorText(truncateEnd(shortenSessionIdForCli(row.sessionId), layout.idWidth), layout.idWidth),
    path: wrapSelectorText(truncateMiddle(compactHomePath(row.path) || row.path, layout.pathWidth), layout.pathWidth),
  };
}

function SelectorRow(props: Readonly<{
  row: SessionActionSelectorRow;
  isSelected: boolean;
  layout: ReturnType<typeof resolveSessionSelectorColumnLayout>;
  text: ReturnType<typeof resolveRowText>;
  nowMs: number;
}>): React.ReactElement {
  const { row, isSelected, layout, text, nowMs } = props;
  const indicator = resolveSessionActionSelectorIndicator({ isSelected, disabled: row.disabled });
  const tone = isSelected && row.disabled ? 'yellow' : isSelected ? 'cyan' : row.disabled ? 'gray' : undefined;

  if (!layout) {
    return (
      <Box>
        <Box width={2} flexShrink={0}><Text color={tone} dimColor={row.disabled}>{indicator}</Text></Box>
        <Text color={tone} dimColor={row.disabled} wrap="truncate">{text.title.join('\n')}</Text>
      </Box>
    );
  }

  return (
    <Box>
      <Box width={layout.indicatorWidth} flexShrink={0}>
        <Text color={tone}>{indicator}</Text>
      </Box>
      <Box width={layout.titleWidth} flexShrink={0}>
        <Text color={tone} dimColor={row.disabled} bold={isSelected && !row.disabled} wrap="truncate">
          {text.title?.join('\n')}
        </Text>
      </Box>
      <Box width={layout.separatorWidth} flexShrink={0}><Text> </Text></Box>
      <Box width={layout.agentWidth} flexShrink={0}>
        <Text color={tone} dimColor={row.disabled} wrap="truncate">{text.agent?.join('\n')}</Text>
      </Box>
      <Box width={layout.separatorWidth} flexShrink={0}><Text> </Text></Box>
      <Box width={layout.updatedWidth} flexShrink={0}>
        <Text color={tone} dimColor={row.disabled} wrap="truncate">
          {truncateEnd(formatSessionUpdatedAtForCli(row.updatedAt, nowMs), layout.updatedWidth)}
        </Text>
      </Box>
      <Box width={layout.separatorWidth} flexShrink={0}><Text> </Text></Box>
      <Box width={layout.idWidth} flexShrink={0}>
        <Text color={tone} dimColor={row.disabled} wrap="truncate">{text.id?.join('\n')}</Text>
      </Box>
      <Box width={layout.separatorWidth} flexShrink={0}><Text> </Text></Box>
      <Box width={layout.pathWidth} flexShrink={0}>
        <Text color={tone} dimColor={row.disabled} wrap="truncate">{text.path?.join('\n')}</Text>
      </Box>
    </Box>
  );
}

function RowAnnotation(props: Readonly<{
  annotation: string;
  isSelected?: boolean;
  layout: ReturnType<typeof resolveSessionSelectorColumnLayout>;
}>): React.ReactElement {
  const { annotation, isSelected, layout } = props;
  const indentWidth = layout?.indicatorWidth ?? 2;
  return (
    <Box>
      <Box width={indentWidth} flexShrink={0}><Text> </Text></Box>
      <Text color={isSelected ? 'yellow' : 'gray'} wrap="truncate">{annotation}</Text>
    </Box>
  );
}

function GroupDivider(props: Readonly<{ text: string }>): React.ReactElement {
  return (
    <Box marginTop={1} marginBottom={0}>
      <Text dimColor wrap="truncate">{props.text}</Text>
    </Box>
  );
}

export function SessionActionSelector(props: Readonly<{
  title: string;
  actionVerb: string;
  footerHint?: string | null;
  rows: ReadonlyArray<SessionActionSelectorRow>;
  onSelect: (sessionId: string) => void;
  onCancel: () => void;
  onProbe?: (sessionId: string) => Promise<{ reachable: boolean; reason?: string }>;
}>): React.ReactElement {
  const initialRows = useMemo(() => props.rows.slice(0, 200), [props.rows]);
  const [rows, setRows] = useState<ReadonlyArray<SessionActionSelectorRow>>(initialRows);
  const [selectedIndex, setSelectedIndex] = useState<number>(() => resolveInitialSelectedIndex(initialRows));
  const [blockedSelectionMessage, setBlockedSelectionMessage] = useState<string | null>(null);

  useEffect(() => {
    setRows(initialRows);
    setSelectedIndex(resolveInitialSelectedIndex(initialRows));
    setBlockedSelectionMessage(null);
  }, [initialRows]);

  useInput((input, key) => {
    if (rows.length === 0) return;
    if (key.upArrow) {
      setBlockedSelectionMessage(null);
      setSelectedIndex((prev) => findNextSessionActionSelectorIndex(rows, prev, -1));
      return;
    }
    if (key.downArrow) {
      setBlockedSelectionMessage(null);
      setSelectedIndex((prev) => findNextSessionActionSelectorIndex(rows, prev, 1));
      return;
    }
    if (key.return) {
      const result = resolveSessionActionSelectorEnterResult(rows[selectedIndex], props.actionVerb);
      if (result.type === 'selected') {
        props.onSelect(result.sessionId);
        return;
      }
      if (result.type === 'blocked') {
        setBlockedSelectionMessage(result.message);
      }
      return;
    }
    if ((input === 'p' || input === 'P') && props.onProbe) {
      const selected = rows[selectedIndex];
      if (!selected?.probeable) return;

      setRows((currentRows) => currentRows.map((row, index) => index === selectedIndex
        ? {
            ...row,
            annotation: 'remote checking',
            disabled: true,
            disabledReason: 'Checking remote reachability…',
          }
        : row));

      void props.onProbe(selected.sessionId).catch(() => ({ reachable: false, reason: undefined })).then((result) => {
        setRows((currentRows) => currentRows.map((row) => {
          if (row.sessionId !== selected.sessionId) return row;
          if (result.reachable) {
            return {
              ...row,
              annotation: 'remote ok',
              disabled: false,
              disabledReason: null,
            };
          }
          return {
            ...row,
            annotation: 'remote',
            disabled: true,
            disabledReason: result.reason ?? 'Remote session is unreachable.',
          };
        }));
      });
      return;
    }
    if (key.escape || (key.ctrl && input === 'c')) {
      props.onCancel();
    }
  });

  const { columns, rows: terminalRows } = useWindowSize();
  const layout = useMemo(() => resolveSessionSelectorColumnLayout(columns), [columns]);
  const title = wrapSelectorText(props.title, columns);
  const instructions = wrapSelectorText(`Use ↑/↓ to select, Enter to ${props.actionVerb}, Esc to cancel`, columns);
  const probeHint = props.onProbe ? wrapSelectorText('Press P to check remote reachability', columns) : [];
  const blocked = blockedSelectionMessage
    ? wrapSelectorText(`Cannot ${props.actionVerb}: ${blockedSelectionMessage}`, columns)
    : [];
  const selectedRow = rows[selectedIndex];
  const selectedReason = selectedRow?.disabled && selectedRow.disabledReason
    ? wrapSelectorText(selectedRow.disabledReason, columns)
    : [];
  const footerHint = props.footerHint ? wrapSelectorText(props.footerHint, columns) : [];

  const { displayRows, divider, rowLines } = useMemo(() => {
    const firstDisabledIndex = rows.findIndex((row) => row.disabled);
    const dividerLabel = `── ${resolveSessionActionSelectorDisabledGroupLabel(props.actionVerb)} `;
    const divider = firstDisabledIndex > 0
      ? wrapSelectorText(dividerLabel + '─'.repeat(Math.max(0, Math.min(42, columns - stringWidth(dividerLabel)))), columns)
      : [];
    const displayRows = rows.map((row, index) => {
      const text = resolveRowText(row, layout, columns);
      const annotation = row.annotation?.trim();
      const annotationLines = annotation
        ? wrapSelectorText(`↳ ${annotation}`, Math.max(1, columns - (layout?.indicatorWidth ?? 2)))
        : [];
      const showDivider = divider.length > 0 && index === firstDisabledIndex;
      return { row, text, annotationLines, showDivider };
    });
    const rowLines = displayRows.map(({ text, annotationLines, showDivider }) =>
      Math.max(...Object.values(text).map((cell) => cell.length))
      + annotationLines.length + (showDivider ? divider.length + 1 : 0));
    return { displayRows, divider, rowLines };
  }, [columns, layout, props.actionVerb, rows]);

  // Two outer padding lines and one margin line each after the title and before the footer.
  const showHeader = rows.length > 0 && layout;
  const availableLines = terminalRows - 4 - title.length - (showHeader ? 1 : 0)
    - instructions.length - probeHint.length - blocked.length - selectedReason.length - footerHint.length;
  const { startIndex, endIndex } = resolveSessionActionSelectorViewport({
    rowLines,
    selectedIndex,
    availableLines,
    pageIndicatorLines: wrapSelectorText(`Showing ${rows.length}-${rows.length} of ${rows.length}`, columns).length,
  });
  const nowMs = Date.now();
  const pageIndicator = endIndex - startIndex < rows.length
    ? wrapSelectorText(`Showing ${startIndex + 1}-${endIndex} of ${rows.length}`, columns)
    : [];

  return (
    <Box flexDirection="column" paddingY={1}>
      <Box marginBottom={1}>
        <Text bold wrap="truncate">{title.join('\n')}</Text>
      </Box>

      {showHeader ? <HeaderRow layout={layout} /> : null}

      <Box flexDirection="column">
        {displayRows.slice(startIndex, endIndex).map(({ row, text, annotationLines, showDivider }, visibleIndex) => {
          const isSelected = startIndex + visibleIndex === selectedIndex;
          return (
            <React.Fragment key={row.sessionId}>
              {showDivider ? <GroupDivider text={divider.join('\n')} /> : null}
              <SelectorRow row={row} isSelected={isSelected} layout={layout} text={text} nowMs={nowMs} />
              {annotationLines.length > 0 ? (
                <RowAnnotation annotation={annotationLines.join('\n')} isSelected={isSelected} layout={layout} />
              ) : null}
            </React.Fragment>
          );
        })}
      </Box>

      <Box marginTop={1} flexDirection="column">
        {[
          { lines: instructions, key: 'instructions' },
          { lines: pageIndicator, key: 'page' },
          { lines: probeHint, key: 'probe' },
          { lines: blocked, key: 'blocked' },
          { lines: selectedReason, key: 'reason' },
          { lines: footerHint, key: 'hint' },
        ].map(({ lines, key }) => lines.length > 0 && (
          <Text key={key} wrap="truncate" dimColor={key !== 'blocked'} color={key === 'blocked' ? 'yellow' : undefined}>
            {lines.join('\n')}
          </Text>
        ))}
      </Box>
    </Box>
  );
}
