import { isMap, isNode, isScalar, stringify } from 'yaml';

import { isBinaryContent } from '../filesystem/isBinaryContent.js';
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
const headKeys = ['group', 'order', 'recording'] as const;
const link = /\[((?:\\.|[^\]\\])*)\]\((<[^>]+>|(?:\\.|[^)\\])+)\)/u.source;
const testLink = new RegExp(`^ {0,3}[-*+]\\s+${link}\\s*$`, 'u');
const pictureLink = new RegExp(`^ {0,3}!${link}\\s*$`, 'u');
const headingLine = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/u;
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
        const heading = headingLine.exec(line);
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

/** What the front matter says to us. A key that holds anything else stays the person's own. */
function readHead(document: ReturnType<typeof readMarkdownFrontmatter>['document']): Pick<AppFeaturePageV1, typeof headKeys[number]> {
    const group = document?.get('group');
    const order = document?.get('order');
    const recording = readRecording(document);
    return {
        ...(typeof group === 'string' ? { group } : {}),
        ...(typeof order === 'number' && Number.isFinite(order) ? { order } : {}),
        ...(recording ? { recording } : {}),
    };
}

/** Read one page under its portable file name. */
export function parseAppFeaturePageV1(name: string, text: string): AppFeaturePageV1 | undefined {
    if (!z.safeParse(AppFeaturePageV1Schema.shape.name, name).success) return undefined;
    const { body, document } = readMarkdownFrontmatter(text);
    const { page } = readBody(name, body);
    if (!page.title) return undefined;
    return { ...page, ...readHead(document) };
}

export type ReadAppFeaturePageV1 = Readonly<{ page: AppFeaturePageV1; text: string }>;

type FeaturePageEntry = Readonly<{ name: string; kind: string }>;
type FeaturePageListing<Entry, Cursor> =
    | Readonly<{ success: true; entries: readonly Entry[]; next?: Cursor }>
    | Readonly<{ success: false; code?: string }>;
type FeaturePageFile = Readonly<{ bytes: Uint8Array }> | Readonly<{ code?: string }>;
type FeaturePagesRead =
    | Readonly<{ success: true; pages: readonly ReadAppFeaturePageV1[]; unreadableFiles: readonly string[]; code?: string }>
    | Readonly<{ success: false; code?: string }>;

let appFeaturePageDecoder: TextDecoder | undefined;

/** Read a catalog through an already admitted checkout. The source owns whole-file delivery and access. */
export async function readAppFeaturePagesV1<Entry extends FeaturePageEntry, Cursor>(source: Readonly<{
    signal?: AbortSignal;
    list(continuation: Cursor | undefined): Promise<FeaturePageListing<Entry, Cursor>>;
    read(path: string, entry: Entry): Promise<FeaturePageFile>;
}>): Promise<FeaturePagesRead> {
    const pages: ReadAppFeaturePageV1[] = [];
    const unreadableFiles: string[] = [];
    let code: string | undefined;
    let continuation: Cursor | undefined;
    do {
        source.signal?.throwIfAborted();
        const listing = await source.list(continuation);
        source.signal?.throwIfAborted();
        if (!listing.success) return listing;
        const files = listing.entries.filter(entry => entry.kind === 'file' && entry.name.endsWith('.md'));
        const contents = await Promise.all(files.map(entry => source.read(`${APP_FEATURE_PAGE_FOLDER}/${entry.name}`, entry)));
        source.signal?.throwIfAborted();
        for (const [index, entry] of files.entries()) {
            const file = contents[index];
            if ('bytes' in file) {
                let text: string | undefined;
                try {
                    appFeaturePageDecoder ??= new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
                    text = appFeaturePageDecoder.decode(file.bytes);
                } catch {
                    // Invalid UTF-8 leaves the file unreadable.
                }
                if (text !== undefined && !isBinaryContent(text.startsWith('\uFEFF') ? text.slice(1) : text)) {
                    const page = parseAppFeaturePageV1(entry.name.slice(0, -3), text);
                    if (page) {
                        pages.push({ page, text });
                        continue;
                    }
                }
            } else {
                code ??= file.code;
            }
            unreadableFiles.push(entry.name);
        }
        continuation = listing.next;
    } while (continuation !== undefined);
    return { success: true, pages, unreadableFiles, ...(code ? { code } : {}) };
}

const escapeLabel = (label: string) => label.replace(/[\\[\]]/gu, '\\$&');
const escapePath = (path: string) => /[\s()]/u.test(path) ? `</${path}>` : `/${path}`;

/** Only a changed key is written anew; the order, comments and spacing around it stay as they are. */
function writeHead(page: AppFeaturePageV1, previous: ReturnType<typeof readMarkdownFrontmatter>, newline: string): string {
    const { header, document } = previous;
    const before = readHead(document);
    const changed = headKeys.filter(key => JSON.stringify(page[key]) !== JSON.stringify(before[key]));
    if (!changed.length) return header;
    const write = (key: typeof headKeys[number]) => stringify({ [key]: page[key] }).trimEnd().replace(/\n/gu, newline);
    if (!header) return `---${newline}${changed.map(key => write(key) + newline).join('')}---${newline}`;

    const start = header.indexOf('\n') + 1;
    const end = header.lastIndexOf('---');
    let yaml = header.slice(start, end);
    const map = document && isMap(document.contents) ? document.contents : null;
    if (document && map && (map.flow || !/^$|\n$/u.test(yaml.slice(0, map.range?.[0])))) {
        // Inside braces or indented, a key has no lines of its own to put in or take out.
        for (const key of changed) {
            if (page[key] === undefined) document.delete(key);
            else document.set(key, page[key]);
        }
        return header.slice(0, start) + document.toString().replace(/\n/gu, newline) + header.slice(end);
    }
    const pairs = map?.items.flatMap(({ key, value }) => isScalar(key) && key.range
        ? [{ name: key.value, from: key.range[0], to: Math.max(yaml.indexOf(':', key.range[1]) + 1, isNode(value) ? value.range?.[1] ?? 0 : 0) }] : []) ?? [];
    // From the last one up, so that what stands before keeps its place.
    for (const { name, from, to } of pairs.reverse()) {
        const key = changed.find(candidate => candidate === name);
        if (!key) continue;
        const after = from + yaml.slice(from, to).trimEnd().length;
        yaml = yaml.slice(0, from) + (page[key] === undefined ? yaml.slice(yaml.indexOf('\n', after) + 1) : write(key) + yaml.slice(after));
    }
    const added = changed.filter(key => page[key] !== undefined && !pairs.some(({ name }) => name === key));
    return header.slice(0, start) + yaml + added.map(key => write(key) + newline).join('') + header.slice(end);
}

/** What a page says beyond its steps, tests and picture, under its name; empty when there is no more. */
function joinedPart({ page: { name, title }, text }: ReadAppFeaturePageV1): string[] {
    const { body, header, document } = readMarkdownFrontmatter(text);
    const { lines, fields, headings } = readBody(name, body);
    const gone = new Set([...fields.get('title') ?? [], ...fields.get('picture') ?? [], ...fields.get('way') ?? [], ...fields.get('tests') ?? []]);
    for (const key of ['way', 'tests'] as const) {
        const heading = headings.get(key);
        const next = heading === undefined ? undefined : lines.find((line, index) => index > heading && !gone.has(index) && line.trim());
        if (heading !== undefined && (next === undefined || headingLine.test(next))) gone.add(heading);
    }
    const part: string[] = [];
    let closing = true;
    for (const [index, line] of lines.entries()) {
        // Where a line went away, the space around it closes.
        if (gone.has(index)) closing = true;
        else if (line.trim() || !closing) {
            if (closing && part.length && part[part.length - 1].trim()) part.push('');
            closing = false;
            part.push(line);
        }
    }
    while (part.length && !part[part.length - 1].trim()) part.pop();
    const yaml = header.split(/\r?\n/u).slice(1, header.endsWith('\n') ? -2 : -1);
    const ours = readHead(document);
    // A comment, a value of the person's own or a header that can't be read comes along as it was written.
    const own = !document || /(?:^|\s)#/u.test(yaml.join('\n'))
        || (isMap(document.contents) && document.contents.items.some(({ key }) => !isScalar(key) || !Object.hasOwn(ours, String(key.value))));
    const head = own && yaml.some(line => line.trim()) ? ['```yaml', ...yaml, '```'] : [];
    return head.length || part.length ? ['', `## ${title}`, ...head.length ? ['', ...head] : [], ...part.length ? ['', ...part] : []] : [];
}

/** Every line the page doesn't change, and its ending, is written back as it stood. What `joined` pages say beyond their steps and tests follows at the end. */
export function writeAppFeaturePageV1(page: AppFeaturePageV1, previousText = '', joined: readonly ReadAppFeaturePageV1[] = []): string {
    const previous = readMarkdownFrontmatter(previousText);
    const newline = /\r?\n/u.exec(previousText)?.[0] ?? '\n';
    const mark = previous.body.startsWith('\uFEFF') ? '\uFEFF' : '';
    const { lines, fields, headings, page: before } = readBody(page.name, previous.body);
    const written = previous.body.slice(mark.length).match(/[^\n]*\n|[^\n]+$/gu) ?? [];
    const replacements = new Map<number, string>();
    const insertions = new Map<number, string[]>();
    const insert = (index: number, extra: string[]) => insertions.set(index, [...insertions.get(index) ?? [], ...extra]);
    const replace = (field: Field, next: string[], anchor: number, kept: (offset: number) => boolean = () => false) => {
        const prior = fields.get(field) ?? [];
        for (const [offset, index] of prior.entries()) {
            if (!kept(offset)) replacements.set(index, next[offset] ?? '');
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
                const list = key === 'alsoTry' ? [] : before[key];
                // A step or test that stays in its place keeps the way the person wrote it.
                const kept = fields.get(key)?.length === list.length
                    ? (offset: number) => offset < next.length && JSON.stringify(list[offset]) === JSON.stringify(page[key]?.[offset]) : undefined;
                replace(key, key === 'tests' && !next.length ? ['None linked yet'] : next, heading + 1, kept);
            }
        } else if (next.length) {
            insert(lines.length, ['', `## ${sections[key]}`, ...next]);
        }
    }
    for (const other of joined) insert(lines.length, joinedPart(other));
    let body = mark;
    for (let index = 0; index <= lines.length; index += 1) {
        for (const line of insertions.get(index) ?? []) body += `${body.length > mark.length && !body.endsWith('\n') ? newline : ''}${line}${newline}`;
        const original = written[index] ?? '';
        const replacement = replacements.get(index);
        if (replacement === undefined) body += original;
        else if (replacement) body += replacement + (/\r?\n$/u.exec(original)?.[0] ?? '');
    }
    return writeHead(page, previous, newline) + body;
}
