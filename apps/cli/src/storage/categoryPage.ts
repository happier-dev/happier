import { MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import {
    STORAGE_CATEGORY_GROUP_ORDER,
    type MachineStorageCategoryListResultV1,
    type StorageCategoryGroupV1,
    type StorageItemV1,
    type TrashEntryV1,
} from '@happier-dev/protocol/storage/storageV1';

type Page = MachineStorageCategoryListResultV1;
type Row = Readonly<{
    item: StorageItemV1;
    group?: Omit<StorageCategoryGroupV1, 'itemIds'>;
    trashEntry?: TrashEntryV1;
    extraItemBytes?: number;
}>;

function cursor(categoryId: Page['categoryId'], offset: number): string {
    return `${categoryId}:${offset}`;
}

export function readStorageCategoryOffset(categoryId: Page['categoryId'], value: string | undefined): number {
    if (value === undefined) return 0;
    const offset = Number(value.slice(categoryId.length + 1));
    if (!Number.isSafeInteger(offset) || offset <= 0 || value !== cursor(categoryId, offset)) {
        throw Object.assign(new Error('Unknown storage cursor'), { code: 'invalid_storage_cursor' });
    }
    return offset;
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const separator = (length: number) => Number(length > 0);

export function packStorageCategoryPage(
    header: Pick<Page, 'categoryId' | 'revision' | 'sizedAt' | 'incomplete'>,
    offset: number,
    rowCount: number,
    readRow: (index: number) => Row | undefined,
): Page {
    const { categoryId } = header;
    const items: StorageItemV1[] = [];
    const groups = new Map<StorageCategoryGroupV1['id'], StorageCategoryGroupV1>();
    const trashEntries: TrashEntryV1[] | undefined = categoryId === 'trash' ? [] : undefined;
    // Reserve the largest possible cursor and the group field while adding rows.
    let bytes = jsonBytes({ ...header, items, trashEntries, groups: [], nextCursor: cursor(categoryId, rowCount) });
    let index = offset;
    for (; index < rowCount; index++) {
        const row = readRow(index);
        if (!row) continue;
        let rowBytes = jsonBytes(row.item) + separator(items.length) + (row.extraItemBytes ?? 0);
        const group = row.group ? groups.get(row.group.id) ?? { ...row.group, itemIds: [] } : undefined;
        if (group) {
            rowBytes += jsonBytes(row.item.itemId) + separator(group.itemIds.length);
            if (!group.itemIds.length) rowBytes += jsonBytes(group) + separator(groups.size);
        }
        if (row.trashEntry && trashEntries) rowBytes += jsonBytes(row.trashEntry) + separator(trashEntries.length);
        if (bytes + rowBytes > MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES) break;

        bytes += rowBytes;
        items.push(row.item);
        if (group) {
            group.itemIds.push(row.item.itemId);
            groups.set(group.id, group);
        }
        if (row.trashEntry) trashEntries?.push(row.trashEntry);
    }
    if (bytes > MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES || (index < rowCount && !items.length)) {
        throw Object.assign(new Error('Storage category row exceeds the Machine reply budget'), { code: 'storage_response_too_large' });
    }

    return { ...header, items, ...(trashEntries ? { trashEntries } : {}),
        ...(groups.size ? { groups: STORAGE_CATEGORY_GROUP_ORDER.flatMap(id => groups.get(id) ?? []) } : {}),
        ...(index < rowCount ? { nextCursor: cursor(categoryId, index) } : {}) };
}
