import { View } from 'react-native';
import { defineUiSurface, Text, usePluginTheme } from '@happier-dev/plugin-ui';
import { OfficeSelectionAttachmentValueSchema, type OfficeSelectionAttachmentValue } from '../../office/composer/officeSelectionAttachment.js';
import { useDocumentPreviewCopy } from '../copy.js';

export { activate } from '../../office/composer/officeSelectionDragSource.js';

const shownRows = 6;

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
        return words ? <View testID="office-attachment" style={{ paddingHorizontal: 9, paddingVertical: 6, maxWidth: 260 }}>
            <Text variant="meta" tone="secondary" numberOfLines={3} value={words} />
        </View> : null;
    }
    // One line per row of the sheet; several pointed cells of a row stand side by side.
    const rows = new Map<string, { name: string; texts: string[] }>();
    for (const cell of value.cells) {
        const row = cell.ref.replace(/^[A-Za-z]+/u, '');
        const line = rows.get(row) ?? { name: cell.name ?? cell.ref, texts: [] };
        line.texts.push(cell.text ?? (cell.value === null ? '' : String(cell.value)));
        rows.set(row, line);
    }
    const lines = [...rows.entries()];
    const more = lines.length - shownRows;
    return <View testID="office-attachment" style={{ maxWidth: 260 }}>
        {lines.slice(0, more === 1 ? shownRows + 1 : shownRows).map(([row, line]) => (
            <View key={row} style={{ flexDirection: 'row', alignItems: 'stretch', borderTopWidth: 1, borderTopColor: colors.divider }}>
                <View style={{ flex: 1, minWidth: 0, paddingHorizontal: 9, paddingVertical: 1 }}>
                    <Text variant="meta" tone="secondary" numberOfLines={1} value={line.name} />
                </View>
                {line.texts.slice(0, 3).map((text, index) => <View key={index} style={{ justifyContent: 'center', alignItems: 'flex-end', minWidth: 44, paddingHorizontal: 8, position: 'relative' }}>
                    <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.focus, opacity: 0.12 }} />
                    <Text variant="meta" emphasis="semiBold" numberOfLines={1} value={text} />
                </View>)}
            </View>
        ))}
        {more > 1 ? <View style={{ borderTopWidth: 1, borderTopColor: colors.divider, paddingHorizontal: 9, paddingVertical: 2 }}>
            <Text variant="meta" tone="secondary" value={copy('officePage.moreRows', { count: more })} />
        </View> : null}
    </View>;
}

export const renderSurface = defineUiSurface(context => {
    const value = readValue(context.launchInput);
    return value ? <OfficeSelectionCutout value={value} /> : null;
});
