import { setImmediate } from 'node:timers/promises';
import { assertUsageReaderOpen } from './projectUsageAnalyticsDemands';

const portionRows = 1_000;

/** Readers choose a cursor order. Usage owns the read size and yields before handing each page to accounting. */
export async function* readUsageCursorPages<Row>(read: (cursor: Row | undefined, take: number) => Promise<Row[]>,
    isReaderClosed?: () => boolean): AsyncGenerator<Row[]> {
    let cursor: Row | undefined;
    while (true) {
        assertUsageReaderOpen(isReaderClosed);
        const page = await read(cursor, portionRows);
        await setImmediate();
        assertUsageReaderOpen(isReaderClosed);
        if (page.length) yield page;
        if (page.length < portionRows) return;
        cursor = page.at(-1)!;
    }
}
