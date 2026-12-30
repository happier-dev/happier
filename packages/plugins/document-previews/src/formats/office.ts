import { artifactHtmlBundleFromBodyV1, type ArtifactHtmlBundleV1 } from '@happier-dev/plugin-sdk/ui';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createDecodedBudget, DocumentArchive, UnsupportedDocument } from '../archive.js';
import type { Preview, PreviewPage, PreviewPart } from '../preview.js';
import { imageMime } from './image.js';
import { sheetPicture } from './sheetPicture.js';
import { attribute, descendants, element, elements, escapeHtml, packagePath, parseXml, textContent, type XmlElement } from './xml.js';

type Budget = ReturnType<typeof createDecodedBudget>;

async function xml(archive: DocumentArchive, path: string, budget: Budget, signal?: AbortSignal): Promise<XmlElement> {
    return parseXml(await archive.text(path, budget, signal));
}

const style = `<meta name="viewport" content="width=device-width, initial-scale=1">
<style>:root{color-scheme:light dark}body{font:1rem/1.6 system-ui;margin:1.75rem;color:CanvasText;background:Canvas}
main{max-width:70rem;margin:auto}img{max-width:100%;height:auto}table{border-collapse:collapse;min-width:100%}
th,td{border:1px solid GrayText;padding:.2rem .55rem;text-align:start;vertical-align:top}p{white-space:pre-wrap}</style>`;

function utf8ByteLength(value: string): number {
    let bytes = 0;
    const len = value.length;
    for (let i = 0; i < len; i += 1) {
        const code = value.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            if (i + 1 < len) {
                const next = value.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    bytes += 4;
                    i += 1;
                    continue;
                }
            }
            bytes += 3;
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function officeDocument(chunks: Iterable<string>, assets?: ArtifactHtmlBundleV1['files']): PreviewPage {
    // XLSX cells can repeat one shared string many times after inflation. Bound that HTML
    // before joining or encoding it, using the same ceiling as the selected document bytes.
    const budget = createDecodedBudget();
    const body: string[] = [];
    for (const chunk of chunks) {
        budget.remaining -= utf8ByteLength(chunk);
        if (budget.remaining < 0) return { kind: 'unsupported', truncated: true };
        body.push(chunk);
    }
    return officeBundle(`<!doctype html><html><head>${style}</head><body><main>${body.join('')}</main></body></html>`, assets);
}

function officeBundle(html: string, assets?: ArtifactHtmlBundleV1['files']): PreviewPage {
    const bundle = artifactHtmlBundleFromBodyV1(html);
    return { kind: 'document', bundle: {
        ...bundle, ...(assets ? { files: { ...bundle.files, ...assets } } : {}), requestedCapabilities: { network: 'none' },
    } };
}

async function relationships(archive: DocumentArchive, path: string, budget: Budget, signal?: AbortSignal): Promise<Map<string, string>> {
    const slash = path.lastIndexOf('/') + 1;
    const relPath = `${path.slice(0, slash)}_rels/${path.slice(slash)}.rels`;
    const result = new Map<string, string>();
    if (!archive.find(relPath)) return result;
    for (const relation of elements(await xml(archive, relPath, budget, signal), 'Relationship')) {
        const id = attribute(relation, 'Id');
        const target = attribute(relation, 'Target');
        if (id && target && attribute(relation, 'TargetMode') !== 'External') {
            const member = packagePath(path, target);
            if (member) result.set(id, member);
        }
    }
    return result;
}

function enabled(node: XmlElement | undefined): boolean {
    if (node === undefined) return false;
    const val = attribute(node, 'val');
    return val !== '0' && val !== 'false' && val !== 'off';
}

function descendantText(node: XmlElement, tagName: string): string {
    let result = '';
    for (const match of descendants(node, tagName)) {
        result += textContent(match);
    }
    return result;
}

async function officeImages(archive: DocumentArchive, root: XmlElement, path: string, budget: Budget, signal?: AbortSignal) {
    const images = new Map<string, string>();
    const assets: ArtifactHtmlBundleV1['files'] = {};
    const embeds = new Set<string | undefined>();
    for (const node of descendants(root, 'blip')) embeds.add(attribute(node, 'embed'));
    if (embeds.size > 0) {
        const relations = await relationships(archive, path, budget, signal);
        for (const id of embeds) {
            const member = id ? relations.get(id) : undefined;
            const entry = member ? archive.find(member) : undefined;
            if (!id || !entry || entry.kind !== 'file') continue;
            const read = await archive.read(entry, budget, signal);
            if (read.truncated) return { truncated: true } as const;
            const mime = imageMime(read.bytes);
            if (!mime) continue;
            const assetPath = `assets/image-${images.size + 1}`;
            assets[assetPath] = { mime, contentBase64: encodeBase64(read.bytes, 'base64') };
            images.set(id, assetPath);
        }
    }
    return { truncated: false, images, assets } as const;
}

function* imageTags(node: XmlElement, images: ReadonlyMap<string, string>): Generator<string> {
    for (const embed of descendants(node, 'blip')) {
        const asset = images.get(attribute(embed, 'embed') ?? '');
        if (asset) yield `<img src="${asset}" alt="">`;
    }
}

function* wordParagraph(node: XmlElement, images: ReadonlyMap<string, string>): Generator<string> {
    const styleName = attribute(elements(node, 'pPr').flatMap(properties => elements(properties, 'pStyle'))[0], 'val');
    const heading = styleName?.match(/^Heading\s*([1-6])$/iu)?.[1];
    const tag = heading ? 'h' + heading : styleName === 'Title' ? 'h1' : 'p';
    yield `<${tag}>`;
    for (const run of descendants(node, 'r')) {
        const properties = element(run, 'rPr');
        let openBold = false;
        let openItalic = false;
        let openUnderline = false;
        let openStrike = false;
        if (properties) {
            let sawB = false;
            let sawI = false;
            let sawU = false;
            let sawStrike = false;
            for (const child of properties.children) {
                if (typeof child === 'string') continue;
                if (!sawB && child.name === 'b') { sawB = true; openBold = enabled(child); }
                else if (!sawI && child.name === 'i') { sawI = true; openItalic = enabled(child); }
                else if (!sawU && child.name === 'u') { sawU = true; openUnderline = enabled(child); }
                else if (!sawStrike && child.name === 'strike') { sawStrike = true; openStrike = enabled(child); }
            }
        }
        if (openBold) yield '<strong>';
        if (openItalic) yield '<em>';
        if (openUnderline) yield '<u>';
        if (openStrike) yield '<s>';
        for (const child of run.children) {
            if (typeof child === 'string') continue;
            if (child.name === 't') yield escapeHtml(textContent(child));
            else if (child.name === 'br' || child.name === 'cr') yield '<br>';
            else if (child.name === 'tab') yield '\t';
            else if (child.name === 'drawing') yield* imageTags(child, images);
        }
        if (openStrike) yield '</s>';
        if (openUnderline) yield '</u>';
        if (openItalic) yield '</em>';
        if (openBold) yield '</strong>';
    }
    yield `</${tag}>`;
}

function* wordBlocks(node: XmlElement, images: ReadonlyMap<string, string>): Generator<string> {
    for (const block of elements(node)) {
        if (block.name === 'p') yield* wordParagraph(block, images);
        if (block.name === 'sdt') {
            const content = element(block, 'sdtContent');
            if (content) yield* wordBlocks(content, images);
        }
        if (block.name !== 'tbl') continue;
        yield '<table><tbody>';
        for (const row of elements(block, 'tr')) {
            yield '<tr>';
            for (const cell of elements(row, 'tc')) {
                yield '<td>';
                yield* wordBlocks(cell, images);
                yield '</td>';
            }
            yield '</tr>';
        }
        yield '</tbody></table>';
    }
}

function column(cell: XmlElement, fallback: number): number {
    const ref = attribute(cell, 'r');
    if (!ref) return fallback;
    let i = 0;
    let value = 0;
    while (i < ref.length) {
        const code = ref.charCodeAt(i);
        if (code >= 65 && code <= 90) {
            value = value * 26 + (code - 64);
            i += 1;
        } else {
            break;
        }
    }
    if (i === 0 || i > 3 || i === ref.length) return fallback;
    for (let j = i; j < ref.length; j += 1) {
        const code = ref.charCodeAt(j);
        if (code < 48 || code > 57) return fallback;
    }
    return value;
}

const sharedStringCellType = 's';

function cellText(cell: XmlElement, sharedStrings: readonly string[]): string {
    const cached = element(cell, 'v');
    const value = cached ? textContent(cached) : '';
    const type = attribute(cell, 't');
    return type === sharedStringCellType ? sharedStrings[Number(value)] ?? ''
        : type === 'inlineStr' ? descendantText(cell, 't')
            : type === 'b' ? value === '1' ? 'TRUE' : 'FALSE' : value;
}

function* sheetTable(rows: readonly XmlElement[] | undefined, sharedStrings: readonly string[]): Generator<string> {
    if (!rows) return;
    yield '<table><tbody>';
    for (const row of rows) {
        yield '<tr>';
        let next = 1;
        for (const cell of elements(row, 'c')) {
            const gap = column(cell, next) - next;
            if (gap === 1) yield '<td></td>';
            if (gap > 1) yield `<td colspan="${gap}"></td>`;
            next += Math.max(0, gap) + 1;
            yield `<td>${escapeHtml(cellText(cell, sharedStrings))}</td>`;
        }
        yield '</tr>';
    }
    yield '</tbody></table>';
}

function* slideBody(node: XmlElement, images: ReadonlyMap<string, string>): Generator<string> {
    for (const paragraph of descendants(node, 'p')) {
        const label = descendantText(paragraph, 't');
        if (label) yield `<p>${escapeHtml(label)}</p>`;
    }
    yield* imageTags(node, images);
}

type OfficePart = PreviewPart & { path: string };

export async function previewOffice(
    format: 'docx' | 'xlsx' | 'pptx',
    archive: DocumentArchive,
    signal?: AbortSignal,
    /** Sheets keep the file's own look, for a small picture of it. */
    picture = false,
): Promise<Preview> {
    const budget = createDecodedBudget();
    const path = format === 'docx' ? 'word/document.xml'
        : format === 'xlsx' ? 'xl/workbook.xml' : 'ppt/presentation.xml';
    const parts: OfficePart[] = [];
    if (!archive.find(path)) throw new UnsupportedDocument();
    if (format === 'docx') {
        parts.push({ id: 'document', label: { kind: 'document' }, path });
    } else {
        const document = await xml(archive, path, budget, signal);
        const relations = await relationships(archive, path, budget, signal);
        const items = format === 'xlsx' ? descendants(document, 'sheet') : descendants(document, 'sldId');
        let index = 0;
        for (const item of items) {
            index += 1;
            // Presentation IDs and relationship IDs can coexist on the same element.
            const relationshipId = Object.entries(item.attributes).find(([name]) => name.endsWith(':id'))?.[1];
            const selected = relationshipId ? relations.get(relationshipId) : undefined;
            if (!selected) continue;
            const label = format === 'xlsx'
                ? attribute(item, 'name') || { kind: 'sheet' as const, number: index }
                : { kind: 'slide' as const, number: index };
            parts.push({ id: String(index), label, path: selected });
        }
    }
    const byId = new Map(parts.map(part => [part.id, part.path]));
    let cachedSharedStrings: Readonly<{ strings: readonly string[]; decodedBytes: number }> | undefined;
    return {
        parts,
        async select(id, selectedSignal) {
            const selected = byId.get(id);
            if (!selected) return { kind: 'unsupported' };
            try {
                const budget = createDecodedBudget();
                const current = await xml(archive, selected, budget, selectedSignal);
                if (format !== 'xlsx') {
                    const body = format === 'docx' ? element(current, 'body') : current;
                    if (!body) return { kind: 'unsupported' };
                    const resources = await officeImages(archive, body, selected, budget, selectedSignal);
                    if (resources.truncated) return { kind: 'unsupported', truncated: true };
                    const chunks = format === 'docx' ? wordBlocks(body, resources.images) : slideBody(body, resources.images);
                    return officeDocument(chunks, resources.assets);
                }
                const sharedPath = 'xl/sharedStrings.xml';
                let shared: readonly string[] = [];
                const data = element(current, 'sheetData');
                const rows = data ? elements(data, 'row') : undefined;
                const needsSharedStrings = rows?.some(row => elements(row, 'c')
                    .some(cell => attribute(cell, 't') === sharedStringCellType));
                if (needsSharedStrings && archive.find(sharedPath)) {
                    if (cachedSharedStrings !== undefined) {
                        budget.remaining -= cachedSharedStrings.decodedBytes;
                        if (budget.remaining < 0) throw new UnsupportedDocument();
                        shared = cachedSharedStrings.strings;
                    } else {
                        const before = budget.remaining;
                        const parsed = elements(await xml(archive, sharedPath, budget, selectedSignal), 'si')
                            .map(item => descendantText(item, 't'));
                        cachedSharedStrings = { strings: parsed, decodedBytes: before - budget.remaining };
                        shared = parsed;
                    }
                }
                if (picture) {
                    const optional = async (path: string) => archive.find(path) ? xml(archive, path, budget, selectedSignal) : undefined;
                    return officeBundle(sheetPicture(current, { rows: rows ?? [], label: cell => cellText(cell, shared) },
                        await optional('xl/styles.xml'), await optional('xl/theme/theme1.xml')));
                }
                const page = officeDocument(sheetTable(rows, shared));
                const resultsMissing = page.kind === 'document' && rows?.some(row => elements(row, 'c')
                    .some(cell => element(cell, 'f') && !element(cell, 'v')));
                return resultsMissing ? { ...page, resultsMissing } : page;
            } catch {
                return { kind: 'unsupported' };
            }
        },
    };
}
