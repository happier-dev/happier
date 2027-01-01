import { isMap, parseDocument } from 'yaml';

import { isPortableRelativePath } from '../filesystem/portablePathSegment.js';
import { readMarkdownFrontmatter } from '../markdown/readMarkdownFrontmatter.js';
import { ReviewTryItComparisonAddressV1Schema, ReviewTryItStepRefV1Schema } from '../reviews/reviewTryItV1.js';
import * as z from '../zodRuntimePolicy.js';

const RecordingRefSchema = z.union([ReviewTryItStepRefV1Schema, ReviewTryItComparisonAddressV1Schema]);

export const APP_FEATURE_PAGE_FOLDER = '.happier/app';
export const AppFeaturePageV1Schema = z.strictObject({
    name: z.string().check(z.refine(name => Boolean(name) && !name.includes('/') && !name.endsWith('.')
        && !name.endsWith(' ') && isPortableRelativePath(`${name}.md`))),
    title: z.string().check(z.minLength(1)),
    group: z.optional(z.string()),
    order: z.optional(z.number()),
    worksWhen: z.optional(z.string()),
    notReached: z.optional(z.string()),
    way: z.array(z.string()),
    alsoTry: z.optional(z.string()),
    picture: z.optional(z.strictObject({ file: z.string(), date: z.optional(z.string()) })),
    tests: z.array(z.strictObject({ path: z.string(), title: z.string() })),
    recording: z.optional(RecordingRefSchema),
});
export type AppFeaturePageV1 = z.infer<typeof AppFeaturePageV1Schema>;

const sections = { way: 'The way in', alsoTry: 'Also try', tests: 'Tests' } as const;
type Section = keyof typeof sections;
type Field = 'title' | 'worksWhen' | 'notReached' | 'picture' | Section;
const headKeys = ['group', 'order'] as const;
const link = /\[((?:\\.|[^\]\\])*)\]\((<[^>]+>|(?:\\.|[^)\\])+)\)/u.source;
const testLink = new RegExp(`^ {0,3}[-*+]\\s+${link}\\s*$`, 'u');
const pictureLink = new RegExp(`^ {0,3}!${link}\\s*$`, 'u');
const stepLine = /^ {0,3}(?:\d+[.)]|[-*+])\s+(.+?)\s*$/u;
const cleanLabel = (label: string) => label.replace(/\\([\\[\]])/gu, '$1');

function workspacePath(target: string): string | undefined {
    const path = target.replace(/^<|>$/gu, '').replace(/\\([()])/gu, '$1');
    if (/[:\\\0]/u.test(path) || path.startsWith('//')) return undefined;
    // Accept canonical repo paths and normal Markdown links relative to the feature page.
    const segments = path.startsWith('/') || /^(?:\.\/)?\.happier\//u.test(path) ? [] : APP_FEATURE_PAGE_FOLDER.split('/');
    for (const segment of path.split('/')) {
        if (segment === '..') {
            if (!segments.length) return undefined;
            segments.pop();
        } else if (segment && segment !== '.') {
            segments.push(segment);
        }
    }
    return segments.length ? segments.join('/') : undefined;
}

function readBody(name: string, body: string) {
    const page: AppFeaturePageV1 = { name, title: '', way: [], tests: [] };
    const lines = body ? body.replace(/^\uFEFF/u, '').split(/\r?\n/u) : [];
    const fields = new Map<Field, number[]>();
    const headings = new Map<Section, number>();
    const mark = (field: Field, index: number) => {
        const current = fields.get(field);
        if (current) current.push(index);
        else fields.set(field, [index]);
    };
    let section: Section | undefined;
    let inIntro = false;
    let fence: string | undefined;
    let comment = false;
    const alsoTry: string[] = [];
    let alsoTryEnded = false;
    for (const [index, line] of lines.entries()) {
        const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
        if (!comment && marker) {
            if (!fence) fence = marker[1];
            else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
            continue;
        }
        if (fence) continue;
        if (comment || line.trimStart().startsWith('<!--')) {
            comment = !line.includes('-->');
            continue;
        }
        const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/u.exec(line);
        if (heading) {
            const title = heading[2].replace(/\s+#+$/u, '').trim();
            inIntro = heading[1] === '#' && !page.title && Boolean(title);
            if (inIntro) {
                page.title = title;
                mark('title', index);
            }
            section = heading[1] === '##' ? (Object.keys(sections) as Section[]).find(key => sections[key] === title) : undefined;
            if (section && !headings.has(section)) headings.set(section, index);
            continue;
        }
        if (inIntro) {
            const works = /^You know it works when(?:[ \t]+(.*))?$/u.exec(line);
            const notReached = /^Not reached\.(?:[ \t]+(.*))?$/u.exec(line);
            const picture = pictureLink.exec(line);
            if (works) {
                page.worksWhen ??= works[1]?.trim() ?? '';
                mark('worksWhen', index);
            } else if (notReached) {
                page.notReached ??= notReached[1]?.trim() ?? '';
                mark('notReached', index);
            } else if (!page.picture && picture) {
                const file = picture[2].replace(/^<|>$/gu, '').replace(/^\.\//u, '');
                if (file === `${name}.png`) {
                    const date = /^Picture from\s+(.+)$/u.exec(picture[1])?.[1];
                    page.picture = { file, ...(date ? { date } : {}) };
                    mark('picture', index);
                }
            }
        } else if (section === 'way') {
            const step = stepLine.exec(line)?.[1];
            if (step) {
                page.way.push(step);
                mark('way', index);
            }
        } else if (section === 'tests') {
            const test = testLink.exec(line);
            const path = test && workspacePath(test[2]);
            if (test && path) {
                page.tests.push({ path, title: cleanLabel(test[1]) });
                mark('tests', index);
            } else if (line.trim() === 'None linked yet') {
                mark('tests', index);
            }
        } else if (section === 'alsoTry' && !alsoTryEnded) {
            if (line.trim()) {
                alsoTry.push(line);
                mark('alsoTry', index);
            } else if (alsoTry.length) {
                alsoTryEnded = true;
            }
        }
    }
    if (alsoTry.length) page.alsoTry = alsoTry.join('\n');
    return { page, lines, fields, headings };
}

function readRecording(document: ReturnType<typeof readMarkdownFrontmatter>['document']): AppFeaturePageV1['recording'] {
    const node = document?.get('recording', true);
    if (!document || !isMap(node)) return undefined;
    try {
        const ref = z.safeParse(RecordingRefSchema, node.toJS(document));
        return ref.success ? ref.data : undefined;
    } catch {
        return undefined;
    }
}

/** Read one page under its portable file name. */
export function parseAppFeaturePageV1(name: string, text: string): AppFeaturePageV1 | undefined {
    if (!z.safeParse(AppFeaturePageV1Schema.shape.name, name).success) return undefined;
    const { body, document } = readMarkdownFrontmatter(text);
    const { page } = readBody(name, body);
    if (!page.title) return undefined;
    for (const key of headKeys) {
        const value = document?.get(key);
        if (key === 'order') {
            if (typeof value === 'number' && Number.isFinite(value)) page.order = value;
        } else if (typeof value === 'string') {
            page[key] = value;
        }
    }
    const recording = readRecording(document);
    if (recording) page.recording = recording;
    return page;
}

const escapeLabel = (label: string) => label.replace(/[\\[\]]/gu, '\\$&');
const escapePath = (path: string) => /[\s()]/u.test(path) ? `</${path}>` : `/${path}`;

function writeHead(page: AppFeaturePageV1, previous: ReturnType<typeof readMarkdownFrontmatter>): string {
    const document = previous.document ?? parseDocument('');
    let changed = false;
    for (const key of headKeys) {
        const value = page[key];
        if (value === (document.get(key) ?? undefined)) continue;
        if (value === undefined) document.delete(key);
        else document.set(key, value);
        changed = true;
    }
    if (JSON.stringify(page.recording) !== JSON.stringify(readRecording(previous.document))) {
        if (page.recording) document.set('recording', page.recording);
        else document.delete('recording');
        changed = true;
    }
    if (!changed) return previous.header;
    if (!document.contents || (document.toString().trim() === '{}' && !previous.header)) return '';
    return `---\n${document.toString()}---\n`;
}

export function writeAppFeaturePageV1(page: AppFeaturePageV1, previousText = ''): string {
    const previous = readMarkdownFrontmatter(previousText);
    const { lines, fields, headings, page: before } = readBody(page.name, previous.body);
    const replacements = new Map<number, string>();
    const insertions = new Map<number, string[]>();
    const insert = (index: number, extra: string[]) => insertions.set(index, [...insertions.get(index) ?? [], ...extra]);
    const replace = (field: Field, next: string[], anchor: number) => {
        const prior = fields.get(field) ?? [];
        for (const [offset, index] of prior.entries()) {
            replacements.set(index, next[offset] ?? '');
        }
        if (next.length > prior.length) {
            insert(prior.length ? prior[prior.length - 1] + 1 : anchor, next.slice(prior.length));
        }
    };
    const title = fields.get('title')?.[0] ?? 0;
    if (page.title !== before.title) replace('title', [`# ${page.title}`], title);
    const afterTitle = before.title ? title + 1 : title;
    const intro = {
        worksWhen: page.worksWhen === undefined ? [] : [`You know it works when${page.worksWhen ? ` ${page.worksWhen}` : ''}`],
        notReached: page.notReached === undefined ? [] : [`Not reached.${page.notReached ? ` ${page.notReached}` : ''}`],
        picture: page.picture ? [`![${page.picture.date ? `Picture from ${page.picture.date}` : 'Picture'}](${page.picture.file})`] : [],
    };
    for (const key of ['worksWhen', 'notReached', 'picture'] as const) {
        if (JSON.stringify(page[key]) !== JSON.stringify(before[key])) replace(key, intro[key], afterTitle);
    }
    const sectionLines: Record<Section, string[]> = {
        way: page.way.map((step, index) => `${index + 1}. ${step}`),
        alsoTry: page.alsoTry ? page.alsoTry.split(/\r?\n/u) : [],
        tests: page.tests.map(test => `- [${escapeLabel(test.title)}](${escapePath(test.path)})`),
    };
    for (const key of ['way', 'alsoTry', 'tests'] as const) {
        const heading = headings.get(key);
        const next = sectionLines[key];
        if (heading !== undefined) {
            if (JSON.stringify(page[key]) !== JSON.stringify(before[key])) {
                replace(key, key === 'tests' && !next.length ? ['None linked yet'] : next, heading + 1);
            }
        } else if (next.length) {
            insert(lines.length, ['', `## ${sections[key]}`, ...next]);
        }
    }
    const body = Array.from({ length: lines.length + 1 }, (_, index) => [
        ...insertions.get(index) ?? [],
        ...(replacements.has(index) ? [replacements.get(index)!].filter(Boolean) : index < lines.length ? [lines[index]] : []),
    ]).flat().join('\n').replace(/\n*$/u, '\n');
    const text = writeHead(page, previous).replace(/\r\n/gu, '\n') + body;
    return previousText.includes('\r\n') ? text.replace(/\n/gu, '\r\n') : text;
}
