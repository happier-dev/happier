import { compareUsageContributionOrder, type UsageContributionOrder } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { withUsageContextOrder } from './joinUsageContributions';
import { PackedRows } from './packedRows';
import type { ScopedUsageContribution } from './resolveScopedUsageContributions';

export type OrderedUsageContributions = Readonly<{
    length: number;
    read(index: number): { row: ScopedUsageContribution; order: UsageContributionOrder };
}>;

/** Sort only positions. Folded rows are unpacked by their next consumer. */
export class PackedUsageContributions {
    private readonly rows = new PackedRows<{ row: ScopedUsageContribution; order: UsageContributionOrder }>(true);
    private readonly moments: number[] = [];
    private readonly created: number[] = [];
    private readonly ids: string[] = [];
    private readonly rowIds: string[] = [];

    add(row: ScopedUsageContribution, order: UsageContributionOrder): void {
        this.rows.add({ row, order });
        this.moments.push(order.atMs);
        this.created.push(order.createdAtMs);
        this.ids.push(order.id);
        this.rowIds.push(row.id);
    }

    ordered(): OrderedUsageContributions {
        return readOrderedRows(this.rows, this.sortedPositions());
    }

    private sortedPositions(): Uint32Array {
        const { moments, created, ids, rowIds } = this;
        return Uint32Array.from(ids, (_, index) => index)
            .sort((left, right) => compareUsageContributionOrder(
                { atMs: moments[left]!, createdAtMs: created[left]!, id: ids[left]! },
                { atMs: moments[right]!, createdAtMs: created[right]!, id: ids[right]! },
            ) || rowIds[left]!.localeCompare(rowIds[right]!));
    }
}

function readOrderedRows(rows: PackedRows<{ row: ScopedUsageContribution; order: UsageContributionOrder }>,
    positions: Uint32Array): OrderedUsageContributions {
    return { length: positions.length, read(index) {
        const { row, order } = rows.read(positions[index]!);
        return { row: withUsageContextOrder(row, order), order };
    } };
}
