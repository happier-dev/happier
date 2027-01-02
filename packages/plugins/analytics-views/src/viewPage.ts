import type { PluginTranslate } from '@happier-dev/plugin-ui/actionSettlement';
import { readAlignedTimestamp } from './viewSeries.js';

/** Why the page shows less than the whole View; its words belong to the App that draws the page. */
export type AnalyticsViewPageNotice = 'moreAtSource' | 'cut' | 'incomplete' | 'unavailable' | 'collectorElsewhere';

/**
 * What the View's own page draws around the data, beside the document an older App renders whole.
 * `data` counts the document's children after its title that are the data itself.
 */
export type AnalyticsViewPage = Readonly<{
    title: string;
    data: number;
    trustStatus?: string;
    notice?: AnalyticsViewPageNotice;
}>;

const notices: ReadonlySet<unknown> = new Set<AnalyticsViewPageNotice>(['moreAtSource', 'cut', 'incomplete', 'unavailable', 'collectorElsewhere']);

const record = (value: unknown): Readonly<Record<string, unknown>> | null =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;

/** A computer from before the page had its own header sends only the document, whose first text is the View's name. */
export function readAnalyticsViewPage(page: unknown, root: unknown): Readonly<{
    title?: string;
    children: readonly unknown[];
    trustStatus?: string;
    notice?: AnalyticsViewPageNotice;
    /** The computer described the page, so its source facts are the header's and not the document's. */
    described: boolean;
}> {
    const stack = record(root);
    const nodes: readonly unknown[] = Array.isArray(stack?.children) ? stack.children : [root];
    const sent = record(page);
    if (typeof sent?.title === 'string' && typeof sent.data === 'number') {
        return {
            title: sent.title, described: true, children: nodes.slice(1, 1 + sent.data),
            ...(typeof sent.trustStatus === 'string' ? { trustStatus: sent.trustStatus } : {}),
            ...(notices.has(sent.notice) ? { notice: sent.notice as AnalyticsViewPageNotice } : {}),
        };
    }
    const first = record(nodes[0]);
    return first?.kind === 'text' && typeof first.text === 'string'
        ? { title: first.text, described: false, children: nodes.slice(1) } : { described: false, children: nodes };
}

/** A table without a next page says itself that it is incomplete, so the page doesn't say it a second time. */
export function hasIncompleteTable(children: readonly unknown[]): boolean {
    return children.some(child => {
        const node = record(child);
        return node?.kind === 'table' && node.incomplete === true && node.next === undefined;
    });
}

const day = /^\d{4}-\d{2}-\d{2}(?:[T ]00:00:00(?:\.0+)?(?:Z|[+-]00(?::?00)?)?)?$/u;
const noValue = 'NULL';

function readTableDay(cell: unknown): number {
    return typeof cell === 'string' && day.test(cell) ? readAlignedTimestamp(cell) : NaN;
}

/** A table column that holds nothing but days reads as the person writes a date; every other cell stays as the query gave it. */
function readDayColumns(node: unknown, locale: string, continues: boolean): unknown {
    const table = record(node);
    const data = record(table?.data);
    const value = record(data?.value);
    if (table?.kind !== 'table' || !value || !Array.isArray(value.rows)) return node;
    const rows = value.rows.map(record);
    const years = new Map<string, Set<number>>();
    const parsedByColumn = new Map<string, readonly number[]>();
    for (const key of Object.keys(rows[0] ?? {})) {
        let seenYears: Set<number> | null = null;
        let parsed: number[] | null = null;
        let isDayColumn = true;
        for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
            const cell = rows[rowIndex]?.[key];
            if (cell === noValue) continue;
            const date = readTableDay(cell);
            if (!Number.isFinite(date)) {
                isDayColumn = false;
                break;
            }
            if (seenYears === null) {
                seenYears = new Set<number>();
                parsed = new Array<number>(rows.length);
            }
            parsed![rowIndex] = date;
            seenYears.add(new Date(date).getUTCFullYear());
        }
        if (isDayColumn && seenYears !== null) {
            years.set(key, seenYears);
            parsedByColumn.set(key, parsed!);
        }
    }
    if (years.size === 0) return node;
    const formats = new Map([...years].map(([key, seen]) => [key, new Intl.DateTimeFormat(locale, {
        // The chart above names the same days the same way: the year only where the days cross one. A table read page by
        // page can cross one on a later page, so it says the year from the start.
        day: 'numeric', month: 'short', timeZone: 'UTC', ...(continues || table.next !== undefined || seen.size > 1 ? { year: 'numeric' as const } : {}),
    })]));
    return { ...table, data: { ...data, value: { ...value, rows: rows.map((row, rowIndex) => row && Object.fromEntries(Object.entries(row).map(([key, cell]) => {
        const format = formats.get(key);
        return [key, format && cell !== noValue ? format.format(parsedByColumn.get(key)![rowIndex]!) : cell];
    }))) } } };
}

/** The data in the reader's language: its days, and the mark of a period that is still running. */
export function localizeAnalyticsViewData(children: readonly unknown[], locale: string, t: PluginTranslate, continues = false): unknown[] {
    return children.map(child => {
        const node = record(child);
        const partial = record(node?.partial);
        return node?.kind === 'chart' && partial
            ? { ...node, partial: { ...partial, label: t('plugins.analyticsViews.page.toDate', '(to date)') } } : readDayColumns(child, locale, continues);
    });
}
