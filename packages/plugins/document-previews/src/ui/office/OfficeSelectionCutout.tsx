import { Platform, Text as DocumentText, View } from 'react-native';
import { defineUiSurface, Text, usePluginTheme } from '@happier-dev/plugin-ui';
import { OfficeSelectionAttachmentValueSchema, type OfficeSelectionAttachmentValue } from '../../office/composer/officeSelectionAttachment.js';
import { useDocumentPreviewCopy } from '../copy.js';

export { activate } from '../../office/composer/officeSelectionDragSource.js';

const shownRows = 6;
// Names and words end in "…" long before a number loses a digit.
const wordsGiveWay = 1000;
// Holds a line its height where the words of a title stand over it.
const noText = '\u00a0';
// The words of a letter or a slide keep a document's face, so they do not read as the App's own text.
const documentFace = Platform.select({ web: "Georgia, 'Times New Roman', serif", ios: 'Georgia', default: 'serif' });

function readValue(input: unknown): OfficeSelectionAttachmentValue | null {
    const value = (input as { instance?: { value?: unknown } } | null | undefined)?.instance?.value;
    const result = OfficeSelectionAttachmentValueSchema.safeParse(value);
    return result.success ? result.data : null;
}

/** The place she pointed at, cut out of the sheet: the rows by name, the pointed cells tinted. The host's row names it. */
export function OfficeSelectionCutout({ value }: Readonly<{ value: OfficeSelectionAttachmentValue }>) {
    const copy = useDocumentPreviewCopy();
    const { colors } = usePluginTheme();
    const { place } = value.address;
    if (place.format !== 'xlsx') {
        const words = place.text;
        return words ? <View testID="office-attachment" style={{ paddingHorizontal: 10, paddingTop: 2, paddingBottom: 8, maxWidth: 280 }}>
            <DocumentText numberOfLines={3} style={{ fontFamily: documentFace, fontSize: 13, lineHeight: 18, color: colors.text }}>{words}</DocumentText>
        </View> : null;
    }
    // One line per row of the sheet; the pointed columns stand side by side, each as wide as its widest value.
    const rows = new Map<string, { name: string; texts: Map<string, string> }>();
    const columns = new Set<string>();
    for (const cell of value.cells) {
        const row = cell.ref.replace(/^[A-Za-z]+/u, '');
        const column = cell.ref.slice(0, -row.length);
        const line = rows.get(row) ?? { name: cell.name ?? cell.ref, texts: new Map() };
        line.texts.set(column, cell.text ?? (cell.value === null ? '' : String(cell.value)));
        rows.set(row, line);
        columns.add(column);
    }
    const lines = [...rows.entries()];
    const more = lines.length - shownRows;
    const shown = lines.slice(0, more === 1 ? shownRows + 1 : shownRows);
    const shownColumns = [...columns].sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).slice(0, 3);
    const textAt = (line: { texts: Map<string, string> }, column: string) => line.texts.get(column) ?? '';
    const numbered = new Set(value.cells.filter(cell => typeof cell.value === 'number').map(cell => cell.ref.replace(/[0-9]+$/u, '')));
    const [firstColumn = '', ...nextColumns] = shownColumns;
    // A title has nothing beside it: it runs over the next columns, as in the sheet, and does not widen its own.
    const hasNext = (line: { texts: Map<string, string> }) => nextColumns.some(column => textAt(line, column) !== '');
    const titles = new Set(!numbered.has(firstColumn) && shown.some(([, line]) => hasNext(line))
        ? shown.filter(([, line]) => textAt(line, firstColumn) !== '' && !hasNext(line)).map(([row]) => row) : []);
    const named = value.cells.some(cell => cell.name);
    const hasWords = shownColumns.some(column => !numbered.has(column));
    const cellStyle = { minHeight: 21, justifyContent: 'center', paddingHorizontal: 9, borderTopWidth: 1, borderTopColor: colors.divider } as const;
    return <View testID="office-attachment" style={{ maxWidth: 280 }}>
        <View style={{ flexDirection: 'row' }}>
            <View style={{ flexGrow: 1, flexShrink: named ? wordsGiveWay : 0, minWidth: 48 }}>
                {shown.map(([row, line]) => <View key={row} style={cellStyle}>
                    <Text variant="meta" tone="secondary" numberOfLines={1} value={line.name} />
                </View>)}
            </View>
            <View style={{ flexDirection: 'row', flexShrink: hasWords ? wordsGiveWay : 1, minWidth: 0 }}>
                <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.focus, opacity: 0.09 }} />
                {shownColumns.map(column => <View key={column} style={{ flexShrink: numbered.has(column) ? 1 : wordsGiveWay, minWidth: 0 }}>
                    {shown.map(([row, line]) => <View key={row} style={{ ...cellStyle, borderLeftColor: colors.divider,
                        ...(titles.has(row) && column !== firstColumn ? { paddingLeft: 10 } : { borderLeftWidth: 1 }),
                        alignItems: numbered.has(column) ? 'flex-end' : 'flex-start' }}>
                        <Text variant="meta" emphasis="semiBold" numberOfLines={1} value={titles.has(row) ? noText : textAt(line, column)} />
                    </View>)}
                </View>)}
                {titles.size > 0 ? <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 1, pointerEvents: 'none' }}>
                    {shown.map(([row, line]) => <View key={row} style={{ ...cellStyle, borderTopColor: 'transparent', alignItems: 'flex-start' }}>
                        <Text variant="meta" emphasis="semiBold" numberOfLines={1} value={titles.has(row) ? textAt(line, firstColumn) : noText} />
                    </View>)}
                </View> : null}
            </View>
        </View>
        {more > 1 ? <View style={{ borderTopWidth: 1, borderTopColor: colors.divider, paddingHorizontal: 9, paddingTop: 3, paddingBottom: 5 }}>
            <Text variant="meta" tone="secondary" value={copy('officePage.moreRows', { count: more })} />
        </View> : null}
    </View>;
}

export const renderSurface = defineUiSurface(context => {
    const value = readValue(context.launchInput);
    return value ? <OfficeSelectionCutout value={value} /> : null;
});
