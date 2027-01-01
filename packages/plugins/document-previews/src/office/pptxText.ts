import { readFile } from 'node:fs/promises';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { escapeHtml } from '../formats/xml.js';
import type { BetterOffice } from './betterOffice.js';
import { rejectPassword } from './password.js';
import { locatePptxShape, PptxPictureError, updatePptxShapeXml, type PptxPicturePlace, type PptxXmlNode } from './pptxPicture.js';

export type PptxTextOperation = Readonly<{ place: PptxPicturePlace; text: string; match?: string }>;

function child(node: PptxXmlNode | undefined, local: string) {
    return node?.children.find(candidate => candidate.tag.local === local
        && candidate.tag.uri === node.tag.uri);
}

function drawing(node: PptxXmlNode, local: string) {
    return node.tag.local === local && (node.tag.uri === 'http://schemas.openxmlformats.org/drawingml/2006/main'
        || node.tag.uri === 'http://purl.oclc.org/ooxml/drawingml/main');
}

function drawingChild(node: PptxXmlNode | undefined, local: string) {
    return node?.children.find(candidate => drawing(candidate, local));
}

function paragraphRuns(paragraph: PptxXmlNode) {
    const runs: { node: PptxXmlNode; text: string; start: number; end: number }[] = [];
    let offset = 0;
    for (const node of paragraph.children) {
        const text = drawing(node, 'br') ? '\v' : drawingChild(node, 't')?.text;
        if (!text) continue;
        runs.push({ node, text, start: offset, end: offset + text.length });
        offset += text.length;
    }
    return runs;
}

function readBody(shape: PptxXmlNode) {
    const body = child(shape, 'txBody');
    if (!body) return;
    return { body, paragraphs: body.children.filter(node => drawing(node, 'p')) };
}

function readParagraph(paragraph: PptxXmlNode) {
    return paragraphRuns(paragraph).map(run => run.text).join('');
}

function displayText(paragraphs: readonly string[]) {
    return paragraphs.join('\n').replaceAll('\v', '\n');
}

export async function inspectPptxText(bytes: Uint8Array, place: PptxPicturePlace) {
    const located = await locatePptxShape(bytes, place);
    const text = readBody(located.shape);
    if (!text) return null;
    return { text: displayText(text.paragraphs.map(readParagraph)), editable: !protection(located) };
}

function protection(located: Awaited<ReturnType<typeof locatePptxShape>>) {
    if (located.modifyProtected) return 'office_pptx_modify_protected';
    const props = child(child(located.shape, 'nvSpPr'), 'cNvSpPr')
        ?? child(child(located.shape, 'nvCxnSpPr'), 'cNvCxnSpPr');
    const lock = drawingChild(props, 'spLocks') ?? drawingChild(props, 'cxnSpLocks');
    if (['1', 'true'].includes(lock?.tag.attributes.noTextEdit?.value ?? '')) return 'office_pptx_text_locked';
    if (located.inherited) return 'layoutOrMasterPicture';
}

type Token = { text: string; offset: number };

function tokens(text: string): Token[] {
    return [...text.matchAll(/\v|[^\S\v]+|\S+/gu)].map(match => ({ text: match[0], offset: match.index }));
}

// Keep unchanged paragraphs and words attached to their original formatting.
function anchors(before: readonly { text: string }[], after: readonly { text: string }[]): ReadonlyArray<readonly [number, number]> {
    const pairs: [number, number][] = [];
    function scores(left: number, right: number, low: number, high: number, direction: 1 | -1) {
        const row = new Uint32Array(high - low + 1);
        for (let i = left; i !== right; i += direction) {
            let diagonal = 0;
            for (let n = 1; n < row.length; n++) {
                const previous = row[n]!;
                const j = direction === 1 ? low + n - 1 : high - n;
                row[n] = before[i]!.text === after[j]!.text ? diagonal + 1 : Math.max(previous, row[n - 1]!);
                diagonal = previous;
            }
        }
        return row;
    }
    function visit(left: number, right: number, low: number, high: number) {
        while (left < right && low < high && before[left]!.text === after[low]!.text) pairs.push([left++, low++]);
        let suffix = 0;
        while (left < right - suffix && low < high - suffix
            && before[right - suffix - 1]!.text === after[high - suffix - 1]!.text) suffix++;
        const endLeft = right - suffix;
        const endRight = high - suffix;
        if (endLeft === left + 1) {
            const j = after.findIndex((token, index) => index >= low && index < endRight && token.text === before[left]!.text);
            if (j >= 0) pairs.push([left, j]);
        } else if (left < endLeft && low < endRight) {
            const mid = Math.floor((left + endLeft) / 2);
            const forward = scores(left, mid, low, endRight, 1);
            const backward = scores(endLeft - 1, mid - 1, low, endRight, -1);
            let best = -1;
            let split = low;
            for (let n = 0; n < forward.length; n++) {
                const score = forward[n]! + backward[forward.length - n - 1]!;
                if (score > best) { best = score; split = low + n; }
            }
            if (best > 0) {
                visit(left, mid, low, split);
                visit(mid, endLeft, split, endRight);
            }
        }
        for (let i = suffix; i > 0; i--) pairs.push([right - i, high - i]);
    }
    visit(0, before.length, 0, after.length);
    return pairs;
}

function qualify(node: PptxXmlNode, name: string) {
    return node.tag.prefix ? `${node.tag.prefix}:${name}` : name;
}

function rewriteParagraph(xml: string, paragraph: PptxXmlNode, next: string, defaultRun?: PptxXmlNode): string {
    const runs = paragraphRuns(paragraph);
    const old = runs.map(run => run.text).join('');
    if (old === next && !paragraph.tag.isSelfClosing) return xml.slice(paragraph.start, paragraph.end);
    const before = tokens(old);
    const after = tokens(next);
    const projected: { node?: PptxXmlNode; text: string }[] = [];
    function append(node: PptxXmlNode | undefined, text: string) {
        if (!text) return;
        const previous = projected.at(-1);
        if (previous && previous.node === node && previous.text !== '\v' && text !== '\v') previous.text += text;
        else projected.push({ node, text });
    }
    function project(token: Token | undefined, text: string) {
        if (!token) return append(defaultRun, text);
        const start = token.offset;
        const end = start + token.text.length;
        let low = 0;
        let high = runs.length;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (runs[mid]!.end <= start) low = mid + 1;
            else high = mid;
        }
        const characters = Array.from(text);
        let cursor = 0;
        for (let i = low; i < runs.length && runs[i]!.start < end; i++) {
            const run = runs[i]!;
            if (token.text === text) {
                append(run.node, text.slice(Math.max(start, run.start) - start, Math.min(run.end, end) - start));
                continue;
            }
            const cutoff = Math.ceil((Math.min(run.end, end) - start) * characters.length / token.text.length);
            append(run.node, characters.slice(cursor, cutoff).join(''));
            cursor = cutoff;
        }
    }

    let left = 0;
    let right = 0;
    for (const [i, j] of [...anchors(before, after), [before.length, after.length] as const]) {
        const removed = before.slice(left, i);
        const removedWords = removed.filter(token => /\S/u.test(token.text));
        let word = 0;
        let whitespace = 0;
        const removedSpace = removed.filter(token => !/\S/u.test(token.text));
        for (const token of after.slice(right, j)) {
            const source = /\S/u.test(token.text)
                ? removedWords[Math.min(word++, removedWords.length - 1)]
                : removedSpace[Math.min(whitespace++, removedSpace.length - 1)];
            project(source ?? removedWords.at(-1) ?? before[left - 1] ?? before[i], token.text);
        }
        if (after[j]) project(before[i], after[j]!.text);
        left = i + 1;
        right = j + 1;
    }

    const rendered = projected.map(({ node, text }) => {
        if (text === '\v') {
            return node && drawing(node, 'br') ? xml.slice(node.start, node.end) : `<${qualify(paragraph, 'br')}/>`;
        }
        if (node && drawingChild(node, 't')?.text === text) return xml.slice(node.start, node.end);
        const props = drawingChild(node, 'rPr');
        const style = props ? xml.slice(props.start, props.end) : '';
        const r = qualify(paragraph, 'r');
        const t = qualify(paragraph, 't');
        return `<${r}>${style}<${t}>${escapeHtml(text)}</${t}></${r}>`;
    }).join('');
    const content = paragraph.children.filter(node => drawing(node, 'pPr') || drawing(node, 'endParaRPr'));
    const properties = content.filter(node => drawing(node, 'pPr')).map(node => xml.slice(node.start, node.end)).join('');
    const endStyle = content.filter(node => drawing(node, 'endParaRPr')).map(node => xml.slice(node.start, node.end)).join('');
    const opening = xml.slice(paragraph.start, paragraph.openEnd).replace(/\/>$/u, '>');
    return `${opening}${properties}${rendered}${endStyle}</${paragraph.tag.name}>`;
}

export async function editPptxText({ bytes, source, target, run, operation, signal }: {
    bytes: Uint8Array; source: string; target: string; run: BetterOffice; operation: PptxTextOperation; signal?: AbortSignal;
}) {
    signal?.throwIfAborted();
    rejectPassword(bytes);
    const { place, text, match } = operation;
    const edits = match === undefined
        ? [{ op: 'replace_text', shape: place.shapeId, text }]
        : [{ op: 'find_replace', shape: place.shapeId, query: match, replacement: text, caseSensitive: true }];
    const launch = () => run(['edit', source, '--edits', '-', '-o', target, '--force', '--json'], edits);
    const original = await locatePptxShape(bytes, place).catch(async (error: unknown) => {
        if (error instanceof PptxPictureError && error.code === 'macroFile') {
            // Retain the CLI's refusal on .pptm; also reject macro content under a .pptx name.
            if (source.toLowerCase().endsWith('.pptm')) await launch();
            throw new PluginError({ code: 'UNSUPPORTED_FORMAT' });
        }
        if (error instanceof PptxPictureError) throw new PluginError({ code: error.code });
        throw error;
    });
    const refusal = protection(original);
    if (refusal) throw new PluginError({ code: refusal });
    const originalText = readBody(original.shape);
    if (!originalText) throw new PluginError({ code: 'office_engine_incomplete' });

    await launch();
    const produced = await locatePptxShape(await readFile(target), place);
    const producedText = readBody(produced.shape);
    if (!producedText) throw new PluginError({ code: 'office_engine_incomplete' });
    const paragraphs = producedText.paragraphs.map(readParagraph);
    const prior = originalText.paragraphs.map(readParagraph);
    const before = displayText(prior);
    const after = displayText(paragraphs);
    if (prior.length === paragraphs.length && prior.every((line, index) => line === paragraphs[index])) {
        return { bytes, before, after };
    }

    const { xml } = original;
    const { paragraphs: originalParagraphs } = originalText;
    const defaultRun = originalParagraphs.flatMap(paragraphRuns)[0]?.node;
    const first = originalParagraphs[0];
    const last = originalParagraphs.at(-1);
    if (!first || !last) throw new PluginError({ code: 'office_engine_incomplete' });
    const rewritten: string[] = [];
    let left = 0;
    let right = 0;
    const sameParagraphs = anchors(prior.map(text => ({ text })), paragraphs.map(text => ({ text })));
    for (const [i, j] of [...sameParagraphs, [prior.length, paragraphs.length] as const]) {
        for (let index = right; index < j; index++) {
            const sourceIndex = i === left ? Math.max(0, left - 1) : Math.min(i - 1, left + index - right);
            rewritten.push(rewriteParagraph(xml.source, originalParagraphs[sourceIndex]!, paragraphs[index]!, defaultRun));
        }
        if (j < paragraphs.length) {
            rewritten.push(rewriteParagraph(xml.source, originalParagraphs[i]!, paragraphs[j]!, defaultRun));
        }
        left = i + 1;
        right = j + 1;
    }
    const next = updatePptxShapeXml(bytes, original, {
        start: first.start, end: last.end, text: rewritten.join('') || rewriteParagraph(xml.source, first, ''),
    });
    return { bytes: next, before, after };
}
