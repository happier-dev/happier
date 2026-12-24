import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import * as React from 'react';
import type { CollectionField } from '@happier-dev/plugin-ui';
import { admitPluginListFilterFieldV1, admitPluginListFilterFieldValueV1, type AdmittedPluginListFilterFieldV1 } from '@happier-dev/protocol/collections/filter/pluginListFilterFieldV1';
import type { PluginCollectionListExtensionV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { useAppShellCollectionListExtensionProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { t, usePreferredLanguage } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { resolveCollectionExtensionColumnLayout } from './collectionColumns';

const COLLECTION_EXTENSION_DATE_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ dateStyle: 'medium' });

type Reader<Row> = (row: Row) => unknown;
type RowDetail<Row> = Readonly<{
    id: string;
    title: string;
    slot: 'context' | 'mark';
    render: (row: Row) => string | null;
}>;

export type CollectionListExtensions<Row> = Readonly<{
    columns: readonly CollectionField<Row>[];
    details: readonly RowDetail<Row>[];
}>;

const EMPTY_COLLECTION_LIST_EXTENSIONS = Object.freeze({ columns: [], details: [] });

export function useCollectionListExtensions<Row>(
    entity: PluginCollectionListExtensionV1['entity'],
    readFacts: ReadonlyMap<string, Reader<Row>>,
): CollectionListExtensions<Row> {
    const projection = useAppShellCollectionListExtensionProjection(entity);
    const localize = usePluginLocalizedTextResolver({ projection, enabled: projection !== null });
    const language = usePreferredLanguage(projection !== null);
    return React.useMemo(() => {
        if (!projection) return EMPTY_COLLECTION_LIST_EXTENSIONS;
        const extensions = Object.values(projection.listExtensionsById);
        const fields = new Map<string, Readonly<{
            pluginId: string;
            field: AdmittedPluginListFilterFieldV1;
            render: (row: Row) => string | null;
        }>>();
        const columns: CollectionField<Row>[] = [];
        const factKeys = new Set(readFacts.keys());
        for (const extension of extensions) {
            const { pluginId } = extension;
            for (const declaration of extension.listExtension.filterFields ?? []) {
                if (!('factKey' in declaration.source)) continue;
                const result = admitPluginListFilterFieldV1({ pluginId, field: declaration, factKeys });
                if (result.kind !== 'admitted' || fields.has(result.field.id)) continue;
                const { id, declaration: field } = result.field;
                const read = readFacts.get(declaration.source.factKey);
                if (!read) continue;
                const optionLabels = field.value.kind === 'set'
                    ? new Map(field.value.options?.map(option => [option.value, localize(pluginId, option.title)])) : null;
                const render = (row: Row) => {
                    const value = read(row);
                    if (value == null) return null;
                    const admitted = admitPluginListFilterFieldValueV1(field, value);
                    if (admitted.kind !== 'available') return null;
                    const scalar = admitted.value;
                    if (typeof scalar === 'boolean') return scalar ? t('common.yes') : t('common.no');
                    if (typeof scalar === 'number') {
                        if (field.value.kind === 'number') {
                            return `${formatWithCachedNumberFormatter(scalar, language)} ${field.value.unit}`;
                        }
                        if (!Number.isFinite(new Date(scalar).getTime())) return null;
                        return formatWithCachedDateTimeFormatter(scalar, language, COLLECTION_EXTENSION_DATE_OPTIONS);
                    }
                    if (typeof scalar === 'string') return optionLabels?.get(scalar) ?? scalar;
                    return scalar?.map(option => optionLabels?.get(option) ?? option).join(', ') || null;
                };
                fields.set(id, { pluginId, field: result.field, render });
                if (field.column) {
                    const { column } = field;
                    columns.push({
                        key: id,
                        title: localize(pluginId, column.title ?? field.title),
                        ...(column.qualifier ? { subtitle: localize(pluginId, column.qualifier) } : {}),
                        description: localize(pluginId, field.title),
                        source: resolveInstalledPluginText(pluginId, 'displayName', projection.installedPackagesById[pluginId]?.displayName) ?? pluginId,
                        ...resolveCollectionExtensionColumnLayout(column),
                        align: column.align,
                        defaultHidden: column.defaultHidden ?? true,
                        render,
                    });
                }
            }
        }
        const details: RowDetail<Row>[] = [];
        const named = new Set<string>();
        for (const extension of extensions) {
            const mark = extension.listExtension.rowMark;
            if (!mark || named.has(mark.fieldId)) continue;
            const field = fields.get(mark.fieldId);
            if (!field || field.pluginId !== extension.pluginId) continue;
            named.add(mark.fieldId);
            details.push({ id: mark.fieldId, title: localize(field.pluginId, field.field.declaration.title),
                slot: mark.slot, render: field.render });
        }
        return { columns, details };
    }, [language, localize, projection, readFacts]);
}

export function readCollectionPluginDetails<Row>(
    details: readonly RowDetail<Row>[],
    choices: Readonly<Record<string, boolean>> | undefined,
    row: Row,
    slot: RowDetail<Row>['slot'],
    defaultEnabled = false,
): string | null {
    return details.flatMap(detail => {
        if (detail.slot !== slot || !(choices?.[detail.id] ?? defaultEnabled)) return [];
        const value = detail.render(row);
        return value === null ? [] : [`${detail.title}: ${value}`];
    }).join(' · ') || null;
}
