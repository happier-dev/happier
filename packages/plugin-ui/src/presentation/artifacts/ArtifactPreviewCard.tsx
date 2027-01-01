import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import type { HappierPortableStyle } from '../portableTypes.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import type { WorkBoardPreviewLayoutV1 } from '@happier-dev/plugin-sdk/ui';

type PreviewTable = Readonly<{ headers: readonly string[]; rows: readonly (readonly string[])[]; alignments: readonly ('default' | 'left' | 'center' | 'right')[] }>;
type PreviewLine =
  | Readonly<{ kind: 'heading' | 'text' | 'code'; text: string }>
  /** `mark` is the number of a numbered list; without it a dot is drawn. */
  | Readonly<{ kind: 'bullet'; text: string; mark?: string }>
  | Readonly<{ kind: 'check'; text: string; done: boolean }>
  | Readonly<{ kind: 'table' } & PreviewTable>;

export type HappierArtifactPreview =
  /** A document's first lines as its host's Markdown reader gives them: plain words, no marks. */
  | Readonly<{ kind: 'markdown'; lines: readonly PreviewLine[] }>
  | Readonly<{ kind: 'code'; text: string; language: string }>
  /** A saved table: only its first rows and columns are drawn. */
  | Readonly<{ kind: 'table' } & PreviewTable>
  | Readonly<{ kind: 'image' | 'html'; name: string }>
  | Readonly<{ kind: 'file'; name: string; mime: string; sizeBytes: number }>
  | Readonly<{ kind: 'workflow'; steps: readonly Readonly<{ title: string }>[] }>
  | Readonly<{ kind: 'board'; layout: WorkBoardPreviewLayoutV1 }>
  | Readonly<{ kind: 'none' }>;

export type HappierArtifactPreviewCardHost = Readonly<{
  renderText(input: Readonly<{ text: string; style: HappierPortableStyle; numberOfLines?: number; typography?: 'semiBold' | 'mono' }>): React.ReactNode;
  renderIcon(input: Readonly<{ name: 'square' | 'check-square' | 'image' | 'code' | 'file' | 'fallback'; size: number; color: string }>): React.ReactNode;
}>;
export type HappierArtifactPreviewCardProps = Readonly<{
  preview: HappierArtifactPreview;
  colors: Readonly<{ primary: string; secondary: string; tertiary: string; paper: string; paperBorder: string }>;
  htmlLabel: string;
  fileDetail?: string;
  boardLabels?: Readonly<{ layout: string; sources: string; widgetCount: string; widget: string; widthOne: string; widthTwo: string }>;
  host: HappierArtifactPreviewCardHost;
  testID?: string;
}>;

const PREVIEW_LINES = 7;
const PREVIEW_COLUMNS = 3;
const STRUCTURE_TOP = HAPPIER_PAGE_METRICS.cardPaddingPx;
const STRUCTURE_GAP = HAPPIER_PAGE_METRICS.rowCompactGapPx;

/**
 * Admit the next row only after the preceding row's actual wrapped/scaled height is known. Heights are kept
 * by position across a re-projected structure (a new `rows` identity): native layout fires only when a box
 * changes, so a mounted row or summary reports its own change, and a newly admitted row reports on mount.
 */
function useVisibleStructure(rows: readonly unknown[] | undefined, hasSummary: boolean) {
  const [bandHeight, setBandHeight] = React.useState(0);
  const [summaryHeight, setSummaryHeight] = React.useState<number | undefined>(undefined);
  const [heights, setHeights] = React.useState<readonly number[]>([]);
  const settled = bandHeight > 0 && (!hasSummary || summaryHeight !== undefined);
  let count = 0;
  let top: number = STRUCTURE_TOP + (hasSummary && summaryHeight !== undefined ? summaryHeight + STRUCTURE_GAP : 0);
  // Until the band and its summary are measured the first row shows: an unmeasured card is never an empty
  // band (a virtualized grid mounts cards late, and the first paint can land before either layout).
  while (rows && count < rows.length && (settled ? top < bandHeight : count === 0)) {
    const height = heights[count];
    count += 1;
    if (height === undefined) break;
    top += height + STRUCTURE_GAP;
  }
  return {
    count,
    onBandLayout: (event: LayoutChangeEvent) => setBandHeight(event.nativeEvent.layout.height),
    onSummaryLayout: (event: LayoutChangeEvent) => setSummaryHeight(event.nativeEvent.layout.height),
    onRowLayout: (index: number, event: LayoutChangeEvent) => {
      const height = event.nativeEvent.layout.height;
      setHeights(previous => {
        if (previous[index] === height) return previous;
        const next = [...previous];
        next[index] = height;
        return next;
      });
    },
  };
}
/** A one-line text run collapses leading spaces; non-breaking ones keep a code excerpt's indentation on every host. */
function keepIndentation(line: string): string {
  const indent = /^[ \t]*/.exec(line)![0];
  return indent.length === 0 ? line : indent.replace(/\t/g, '  ').replace(/ /g, '\u00a0') + line.slice(indent.length);
}
/** The first rows and columns of a table; a column takes room as its values do, so a short number leaves it to the name beside it. */
function PreviewTableRows({ table, rows, inset, colors, host }: Readonly<{ table: PreviewTable; rows: number; inset: number }> & Pick<HappierArtifactPreviewCardProps, 'colors' | 'host'>) {
  const shown = [table.headers, ...table.rows.slice(0, rows)];
  const widths = table.headers.slice(0, PREVIEW_COLUMNS).map((_, column) => Math.min(14, Math.max(4, ...shown.map(row => row[column]?.length ?? 0))));
  return shown.map((row, rowIndex) => <View key={rowIndex} style={{ flexDirection: 'row', gap: HAPPIER_PAGE_METRICS.rowCompactGapPx,
    paddingHorizontal: inset, paddingVertical: 2, flexShrink: 0, borderBottomWidth: 1, borderBottomColor: colors.paperBorder,
    ...(rowIndex === 0 ? { backgroundColor: colors.paperBorder } : {}) }}>
    {widths.map((width, column) => <View key={column} style={{ flex: width, minWidth: 0 }}>
      {host.renderText({ text: row[column] ?? '', style: { fontSize: 11, lineHeight: 15, color: colors.primary, textAlign: table.alignments[column] === 'right' ? 'right' : 'left' },
        numberOfLines: 1, typography: rowIndex === 0 ? 'semiBold' : undefined })}
    </View>)}
  </View>);
}

/** The single card-preview presentation. Store reads, kind policy and file labels stay host-owned. */
export const HappierArtifactPreviewCard = React.memo(function HappierArtifactPreviewCard(props: HappierArtifactPreviewCardProps) {
  const { preview, colors, host } = props;
  const structure = useVisibleStructure(preview.kind === 'workflow' ? preview.steps : preview.kind === 'board' ? preview.layout.widgets : undefined,
    preview.kind === 'board' && props.boardLabels !== undefined);
  const band = { flex: 1, paddingHorizontal: HAPPIER_PAGE_METRICS.cardPaddingPx, paddingTop: STRUCTURE_TOP, gap: 3, overflow: 'hidden' as const };
  const text = (value: string, style: HappierPortableStyle, numberOfLines?: number, typography?: 'semiBold' | 'mono') => host.renderText({ text: value, style, numberOfLines, typography });
  const codeLine = (line: string) => text(line.length > 0 ? keepIndentation(line) : ' ', { flexShrink: 0, fontSize: 10.5, lineHeight: 16, color: colors.primary }, 1, 'mono');
  if (preview.kind === 'markdown') return <View style={band} testID={props.testID} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
    {preview.lines.slice(0, PREVIEW_LINES).map((line, index) => line.kind === 'heading'
      ? <React.Fragment key={index}>{text(line.text, { flexShrink: 0, fontSize: 12, lineHeight: 16, color: colors.primary, marginTop: index === 0 ? 0 : 4, marginBottom: 2 }, 1, 'semiBold')}</React.Fragment>
      : line.kind === 'code' ? <React.Fragment key={index}>{codeLine(line.text)}</React.Fragment>
      : line.kind === 'table' ? <View key={index} style={{ flexShrink: 0, marginVertical: 2 }}>
        <PreviewTableRows table={line} rows={PREVIEW_LINES} inset={STRUCTURE_GAP} colors={colors} host={host} />
      </View>
      : <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.rowCompactGapPx, flexShrink: 0 }}>
        {line.kind === 'bullet' ? text(line.mark ?? '•', { fontSize: 11, lineHeight: 15, color: colors.tertiary }) : null}
        {line.kind === 'check' ? host.renderIcon({ name: line.done ? 'check-square' : 'square', size: 11, color: colors.tertiary }) : null}
        {text(line.text, { flexShrink: 1, fontSize: 11, lineHeight: 15, color: line.kind === 'check' && line.done ? colors.tertiary : colors.secondary,
          ...(line.kind === 'check' && line.done ? { textDecorationLine: 'line-through' as const } : {}) }, line.kind === 'text' ? 4 : 2)}
      </View>)}
  </View>;
  if (preview.kind === 'code') return <View style={band} testID={props.testID} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
    {preview.text.split('\n').slice(0, PREVIEW_LINES + 1).map((line, index) => <React.Fragment key={index}>
      {codeLine(line)}
    </React.Fragment>)}
  </View>;
  if (preview.kind === 'table') return <View style={{ flex: 1, overflow: 'hidden' }} testID={props.testID} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
    <PreviewTableRows table={preview} rows={PREVIEW_LINES} inset={STRUCTURE_GAP * 2} colors={colors} host={host} />
  </View>;
  if (preview.kind === 'workflow') return <View style={[band, { gap: STRUCTURE_GAP }]} testID={props.testID} onLayout={structure.onBandLayout}
    aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
    {preview.steps.slice(0, structure.count).map((step, index) => <View key={index} onLayout={event => structure.onRowLayout(index, event)} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      <View style={{ width: 16, height: 16, borderRadius: 5, alignItems: 'center', justifyContent: 'center',
        backgroundColor: colors.paper, boxShadow: `0 0 0 1px ${colors.paperBorder}` }}>
        {text(String(index + 1), { fontSize: 9.5, lineHeight: 9.5, color: colors.secondary }, 1, 'semiBold')}
      </View>
      {text(step.title, { flexShrink: 1, fontSize: 11, color: colors.secondary })}
    </View>)}
  </View>;
  if (preview.kind === 'board') return <View style={[band, { gap: STRUCTURE_GAP }]} testID={props.testID} onLayout={structure.onBandLayout}
    aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
    {props.boardLabels ? <View style={{ gap: STRUCTURE_GAP }} onLayout={structure.onSummaryLayout}>
      {text(`${props.boardLabels.layout} · ${props.boardLabels.widgetCount}`, { fontSize: 12, color: colors.primary }, 1, 'semiBold')}
      {text(props.boardLabels.sources, { fontSize: 11, color: colors.secondary }, 2)}
    </View> : null}
    {preview.layout.widgets.slice(0, structure.count).map((widget, index) => <View key={index} onLayout={event => structure.onRowLayout(index, event)} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      {/* The board's full column width leads every row, so wide and small footprints keep one label edge. */}
      <View style={{ width: 16 * widget.footprint.columns }}>
        <View style={{ width: 16 * widget.footprint.columnSpan, height: 16 * widget.footprint.rowSpan, borderRadius: 5, backgroundColor: colors.paper,
          boxShadow: `0 0 0 1px ${colors.paperBorder}` }} />
      </View>
      {text([widget.title ?? props.boardLabels?.widget, widget.footprint.columnSpan === widget.footprint.columns ? props.boardLabels?.widthTwo : props.boardLabels?.widthOne,
        preview.layout.mode === 'canvas' && widget.position ? `(${widget.position.x}, ${widget.position.y})` : null].filter(Boolean).join(' · '),
        { flexShrink: 1, fontSize: 11, color: colors.secondary }, 2)}
    </View>)}
  </View>;
  const caption = { fontSize: 11, color: colors.tertiary };
  return <View style={[band, { alignItems: 'center', justifyContent: 'center', paddingTop: 0, gap: HAPPIER_PAGE_METRICS.cardContentGapPx }]}
    testID={props.testID} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
    {host.renderIcon({ name: preview.kind === 'image' ? 'image' : preview.kind === 'html' ? 'code' : preview.kind === 'file' ? 'file' : 'fallback', size: 26, color: colors.tertiary })}
    {(preview.kind === 'image' || preview.kind === 'file' || preview.kind === 'html') && preview.name ? text(preview.name, caption, 1) : null}
    {preview.kind === 'html' ? text(props.htmlLabel, caption, 1) : null}
    {preview.kind === 'file' && props.fileDetail ? text(props.fileDetail, caption, 1) : null}
  </View>;
});
