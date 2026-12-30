import { resolvePluginLocalizedStringV2Text as labelOf } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import {
    isPluginDeclarativeDataNodeV1,
    readPluginDeclarativeDataFieldV1 as fieldOf,
    readPluginDeclarativeDataRowsV1 as rowsOf,
    type PluginDeclarativeDataNodeV1,
} from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import type { WidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets';

import { t } from '@/text';

type Node = WidgetSnapshotPreviewV1['document']['root'];

function text(value: string | number | boolean): string {
    return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function labelled(tag: string, value: Parameters<typeof labelOf>[0] | undefined): string {
    return value === undefined ? '' : `<${tag}>${text(labelOf(value))}</${tag}>`;
}

function table(title: string, headings: string[], rows: Array<Array<string | number | boolean>>): string {
    const cells = (tag: 'th' | 'td', values: Array<string | number | boolean>) =>
        values.map(value => `<${tag}>${text(value)}</${tag}>`).join('');
    return `<table>${title ? `<caption>${text(title)}</caption>` : ''}`
        + (headings.length ? `<thead><tr>${cells('th', headings)}</tr></thead>` : '')
        + `<tbody>${rows.map(values => `<tr>${cells('td', values)}</tr>`).join('')}</tbody></table>`;
}

function data(node: PluginDeclarativeDataNodeV1): string {
    if (node.data.kind !== 'value') return '';
    const value = node.data.value;
    const label = node.label === undefined ? '' : labelOf(node.label);
    if (node.kind === 'metric') {
        return `<dl><dt>${text(label)}</dt><dd>${text(fieldOf(value, node.value))}`
            + `${node.unit === undefined ? '' : ` ${text(labelOf(node.unit))}`}</dd>`
            + (node.comparison ? `<dt>${text(labelOf(node.comparison.label))}</dt><dd>${text(fieldOf(value, node.comparison.value))}</dd>` : '')
            + '</dl>';
    }

    const rows = rowsOf(value, node.rows);
    if (node.kind === 'chart') {
        return table(label, [], rows.map(row => 'y' in node
            ? [fieldOf(row, node.x), fieldOf(row, node.y),
                ...(node.partial && fieldOf(row, node.partial.field) ? [labelOf(node.partial.label)] : [])]
            : [fieldOf(row, node.x), fieldOf(row, node.series), fieldOf(row, node.value)]));
    }
    if (node.kind === 'countedGroups') {
        const { example } = node;
        const words = new Map<unknown, string>([
            ['known', t('widgetDefinition.groupKnown')],
            ['needsYou', t('widgetDefinition.groupNeedsYou')],
            ['asks', t('widgetDefinition.groupAsks')],
        ]);
        return table(label, [], rows.map(row => [fieldOf(row, node.name), fieldOf(row, node.count),
            ...(example ? [fieldOf(row, example)] : []), words.get(fieldOf(row, node.state)) ?? '']));
    }
    const headings = node.columns.map(column => labelOf(column.label));
    if (node.mark) headings.push('');
    return table(label, headings, rows.map(row => [
        ...node.columns.map(column => fieldOf(row, column.field)),
        ...(node.mark ? [labelOf((fieldOf(row, node.mark.field) ? node.mark.whenTrue : node.mark.whenFalse).label)] : []),
    ]));
}

function render(node: Node): string {
    switch (node.kind) {
        case 'group':
            return `<section>${labelled('h2', node.title)}${labelled('p', node.description)}${node.children.map(render).join('')}</section>`;
        case 'section':
            return `<section>${labelled('h2', node.title)}${node.children.map(render).join('')}${labelled('p', node.footer)}</section>`;
        case 'stack':
            return `<div>${node.children.map(render).join('')}</div>`;
        case 'list':
            return `${labelled('h2', node.label)}<ul>${node.children.map(child => `<li>${render(child)}</li>`).join('')}</ul>`;
        case 'item':
            return `<div>${labelled('h3', node.title)}${labelled('p', node.subtitle)}${labelled('p', node.detail)}</div>`;
        case 'state':
            return `<div>${labelled('h3', node.title)}${labelled('p', node.description)}</div>`;
        case 'text':
            return labelled('p', node.text);
        case 'status':
            return `<dl>${labelled('dt', node.label)}${labelled('dd', node.value)}</dl>`;
        case 'metadata':
            return `${labelled('h2', node.title)}<dl>`
                + node.entries.map(entry => labelled('dt', entry.label) + labelled('dd', entry.value)).join('')
                + '</dl>';
        default:
            return isPluginDeclarativeDataNodeV1(node) ? data(node) : '';
    }
}

export function declarativeVisualSnapshotHtml(preview: WidgetSnapshotPreviewV1): string {
    return `<!doctype html><meta charset="utf-8"><main>${render(preview.document.root)}</main>`;
}
