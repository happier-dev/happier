import { basename, dirname } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { OfficePlace } from './address.js';
import { acquireBetterOfficeExecutable, betterOfficeWordReaderId, type BetterOffice } from './betterOffice.js';
import type { ReplaceTextOperation } from './contracts.js';
import { docxParagraphAt, docxParagraphIndexFromRef } from './docxAddress.js';
import { textSpan } from './typing/textSpan.js';
import { nameParagraph } from './viewer/wordNames.js';
import { otherParagraphName, otherPresentContent } from './refusal.js';

type Place = Extract<OfficePlace, { format: 'docx' }>;
type TextRun = { id: string; text: string };
type FixedRun = { id: string; kind: string };
type RunParagraph = { ref: string; revision: number; text: string; runs: (TextRun | FixedRun)[] };

const invalidReply = () => new PluginError({ code: 'office_engine_invalid_result' });
const staleTarget = (message = otherPresentContent) => new PluginError({ code: 'STALE_TARGET', message });
const unsupportedTarget = () => new PluginError({ code: 'UNSUPPORTED_TARGET' });

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidReply();
    return value as Record<string, unknown>;
}

function parseParagraph(value: unknown): RunParagraph {
    const { ref, revision, text, runs } = record(value);
    if (typeof ref !== 'string' || typeof revision !== 'number' || typeof text !== 'string' || !Array.isArray(runs)) throw invalidReply();
    return { ref, revision, text, runs: runs.map(value => {
        const { id, text, kind } = record(value);
        if (typeof id !== 'string') throw invalidReply();
        if (typeof text === 'string') return { id, text };
        if (typeof kind === 'string') return { id, kind };
        throw invalidReply();
    }) };
}

type WordReader = {
    runs(offset: number, limit: number): Promise<RunParagraph[]>;
    outline(): Promise<{ paragraph: number; text: string; level: number }[]>;
};

/** The installed Agents companion exposes run handles that the public CLI omits from read. */
async function withWordReader<T>(context: PluginInvocationContext, path: string, use: (reader: WordReader) => Promise<T>): Promise<T> {
    const { signal, services } = context;
    const executable = await acquireBetterOfficeExecutable(context, betterOfficeWordReaderId);
    const handle = await services.exec.clients.spawn({
        kind: 'jsonRpc', framing: 'jsonLines',
        launch: { executable, args: ['--root', dirname(path), '--formats', 'docx', '--read-only',
            '--tools', 'office_open,office_outline,docx_read_runs'] },
    }, { signal });
    const { client } = handle;
    try {
        await client.request('initialize', { protocolVersion: '2025-03-26', capabilities: {},
            clientInfo: { name: 'happier-office', version: '1' } }, { signal });
        await client.notify('notifications/initialized');
        async function tool(name: string, args: Record<string, string | number | boolean>) {
            const result = record(await client.request('tools/call', { name, arguments: args }, { signal }));
            const payload = record(result.structuredContent);
            if (result.isError === true) {
                throw new PluginError({ code: typeof payload.code === 'string' ? payload.code : 'office_engine_failed' });
            }
            return payload;
        }
        const { document } = await tool('office_open', { path: basename(path) });
        if (typeof document !== 'string') throw invalidReply();
        return await use({
            async runs(offset, limit) {
                const { paragraphs } = await tool('docx_read_runs', { document, story: 'body', offset, limit });
                if (!Array.isArray(paragraphs)) throw invalidReply();
                return paragraphs.map(parseParagraph);
            },
            async outline() {
                const headings: { paragraph: number; text: string; level: number }[] = [];
                let offset = 0;
                for (;;) {
                    const { items, nextOffset } = await tool('office_outline', { document, story: 'body', headingsOnly: true, offset });
                    if (!Array.isArray(items)) throw invalidReply();
                    for (const item of items) {
                        const { ref, text, headingLevel } = record(item);
                        const paragraph = typeof ref === 'string' ? docxParagraphIndexFromRef(ref) : null;
                        if (paragraph === null || typeof text !== 'string' || typeof headingLevel !== 'number') throw invalidReply();
                        headings.push({ paragraph, text, level: headingLevel });
                    }
                    if (nextOffset === null) return headings;
                    if (typeof nextOffset !== 'number' || nextOffset <= offset) throw invalidReply();
                    offset = nextOffset;
                }
            },
        });
    } finally {
        await handle.dispose().catch(() => services.logger.warn('Office could not close the Word reader'));
    }
}

function expectedParagraph(paragraphs: readonly RunParagraph[], place: Place, asItIsNow = false): RunParagraph {
    const target = paragraphs.find(paragraph => paragraph.ref === docxParagraphAt(place.paragraph).ref);
    if (!target || (!asItIsNow && target.text !== place.text)) throw staleTarget();
    return target;
}

/** What the question calls this paragraph: the count the page shows, under the same heading. */
async function readShownAs(reader: WordReader, outline: Awaited<ReturnType<WordReader['outline']>>, paragraph: number): Promise<ReplaceTextOperation['shownAs']> {
    const headings = new Set<number>();
    let first = 0;
    for (const heading of outline) {
        if (!heading.text.trim() || heading.paragraph > paragraph) continue;
        headings.add(heading.paragraph);
        first = Math.max(first, heading.paragraph);
    }
    const paragraphs: { paragraph: number; text: string; heading: boolean }[] = [];
    while (first + paragraphs.length <= paragraph) {
        const offset = first + paragraphs.length;
        const read = await reader.runs(offset, Math.min(200, paragraph - offset + 1));
        if (!read.length) throw invalidReply();
        paragraphs.push(...read.map(({ text }, index) => ({ paragraph: offset + index, text, heading: headings.has(offset + index) })));
    }
    const name = nameParagraph(paragraphs, paragraph);
    return name && { paragraph: name.nth, ...(name.heading && { under: name.heading }) };
}

export function inspectDocx(context: PluginInvocationContext, path: string, place: Place, asItIsNow: boolean) {
    return withWordReader(context, path, async reader => {
        const offset = Math.max(0, place.paragraph - 1);
        const paragraphs = await reader.runs(offset, place.paragraph === 0 ? 2 : 3);
        const { text } = expectedParagraph(paragraphs, place, asItIsNow);
        const outline = await reader.outline();
        return { place: { ...place, text }, shownAs: await readShownAs(reader, outline, place.paragraph), outline, paragraphs: paragraphs.map(({ text }, index) => ({ paragraph: offset + index, text })) };
    });
}

function replaceTextRuns(paragraph: RunParagraph, operation: ReplaceTextOperation) {
    if (paragraph.runs.some(run => !('text' in run))) throw unsupportedTarget();
    const runs = paragraph.runs.filter((run): run is TextRun => 'text' in run);
    const before = paragraph.text;
    const { match, text } = operation;
    let after = text;
    if (match !== undefined) {
        const start = before.indexOf(match);
        if (start < 0 || before.indexOf(match, start + 1) !== -1) throw unsupportedTarget();
        after = before.slice(0, start) + text + before.slice(start + match.length);
    }
    if (before === after) return { after, runs: [] };
    if (/\r|\n/u.test(text) || !runs.length) throw unsupportedTarget();
    const span = textSpan(before, after);
    const replacements: { run: string; text: string }[] = [];
    let offset = 0;
    for (const { id, text } of runs) {
        const end = offset + text.length;
        const containsStart = offset <= span.start && (span.start < end || (span.start === end && end === before.length));
        if (containsStart || (offset < span.end && end > span.start)) {
            replacements.push({ run: id, text: text.slice(0, Math.max(0, span.start - offset))
                + (containsStart ? span.text : '') + text.slice(Math.min(text.length, span.end - offset)) });
        }
        offset = end;
    }
    if (offset !== before.length || !replacements.length) throw invalidReply();
    return { after, runs: replacements };
}

export async function editDocx(
    context: PluginInvocationContext, run: BetterOffice, beforePath: string, afterPath: string, operations: readonly ReplaceTextOperation[],
) {
    const planned = await withWordReader(context, beforePath, async reader => {
        const plans = [];
        const paragraphs = new Set<number>();
        const outline = await reader.outline();
        for (const operation of operations) {
            const { place, shownAs } = operation;
            if (place.format !== 'docx' || paragraphs.has(place.paragraph)) throw unsupportedTarget();
            paragraphs.add(place.paragraph);
            const paragraph = expectedParagraph(await reader.runs(place.paragraph, 1), place);
            const present = await readShownAs(reader, outline, place.paragraph);
            if (present?.paragraph !== shownAs?.paragraph || present?.under !== shownAs?.under) throw staleTarget(otherParagraphName);
            const { runs, after } = replaceTextRuns(paragraph, operation);
            plans.push({ place, before: paragraph.text, after, edit: {
                op: 'set_runs', paragraph: paragraph.ref, revision: paragraph.revision, runs,
            } });
        }
        return plans;
    });
    const edits = planned.filter(plan => plan.edit.runs.length).map(plan => plan.edit);
    if (!edits.length) throw new PluginError({ code: 'office_no_changes' });
    await run(['edit', beforePath, '--edits', '-', '--output', afterPath, '--engine', 'native', '--json'], { edits });
    await withWordReader(context, afterPath, async reader => {
        for (const { place, after } of planned) {
            const paragraph = (await reader.runs(place.paragraph, 1))[0];
            if (paragraph?.ref !== docxParagraphAt(place.paragraph).ref || paragraph.text !== after) {
                throw new PluginError({ code: 'UNEXPECTED_EDIT' });
            }
        }
    });
    return { changes: planned.filter(({ before, after }) => before !== after).map(({ place, before, after }) => ({
        place, before, after, label: docxParagraphAt(place.paragraph).ref,
    })), consequences: [] };
}
