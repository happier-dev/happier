import type { ArtifactBodyEditionFactsV1 } from '@happier-dev/plugin-sdk/protocol';
import { zipSync } from 'fflate';
import { SaxesParser, type SaxesTagNS } from 'saxes';

import { createDecodedBudget, DocumentArchive } from '../archive.js';
import { imageMime } from '../formats/image.js';
import { packagePath } from '../formats/xml.js';
import type { OfficePlace } from './address.js';
import { isPasswordProtectedOffice } from './password.js';

export type PptxPicturePlace = Readonly<{ format: 'pptx'; slide: number; shapeId: string }>;

export function exactPptxShape(place: OfficePlace): PptxPicturePlace | undefined {
    if (place.format === 'pptx' && place.shapeId) return { format: 'pptx', slide: place.slide, shapeId: place.shapeId };
}

export type PptxPictureNotice = 'previousPictureMayRemain' | 'pictureEffectsRemoved';
const pptxPictureRefusals = ['layoutOrMasterPicture', 'placeNotFound', 'notAPicture', 'unsupportedImage',
    'office_pptx_modify_protected', 'macroFile', 'encryptedFile', 'unreadableFile'] as const;
export type PptxPictureRefusal = typeof pptxPictureRefusals[number];

/** The picture, or its place in this file, is what can't be used. */
export function isPptxPictureRefusal(code: string): boolean {
    return pptxPictureRefusals.some(refusal => refusal === code);
}

export class PptxPictureError extends Error {
    constructor(readonly code: PptxPictureRefusal) {
        super(code);
    }
}

export type PptxPictureImage = Readonly<{ part: string; bytes: Uint8Array; contentType: string }>;
export type PptxPictureSnapshot = Readonly<{ description: string; image?: PptxPictureImage }>;
export type PptxPictureInspection =
    | (PptxPictureSnapshot & { replaceable: true; image: PptxPictureImage; name: string })
    | (Partial<PptxPictureSnapshot> & { replaceable: false; reason: PptxPictureRefusal });

type InspectInput = Readonly<{ bytes: Uint8Array; place: PptxPicturePlace }>;
export type PptxPictureEdition = ArtifactBodyEditionFactsV1 & Readonly<{ previousPictureParts?: readonly string[] }>;
type ReplaceInput = InspectInput & Readonly<{ image?: { bytes: Uint8Array }; description?: string; edition?: PptxPictureEdition }>;
type ReplaceResult = Readonly<{
    bytes: Uint8Array;
    before: PptxPictureSnapshot;
    after: PptxPictureSnapshot;
    notices: readonly PptxPictureNotice[];
    edition?: PptxPictureEdition;
}>;

const office = 'http://schemas.openxmlformats.org';
const strict = 'http://purl.oclc.org/ooxml';
const presentation = [office + '/presentationml/2006/main', strict + '/presentationml/main'];
const drawing = [office + '/drawingml/2006/main', strict + '/drawingml/main'];
const officeRels = [office + '/officeDocument/2006/relationships', strict + '/officeDocument/relationships'];
const packageRels = office + '/package/2006/relationships';
const contentTypes = '[Content_Types].xml';
const replacementPicturePartPrefix = 'ppt/media/picture-edit-';
const contentNs = office + '/package/2006/content-types';
const drawing2010 = 'http://schemas.microsoft.com/office/drawing/2010/main';
const drawingSvg = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';
const utf8 = new TextEncoder();

function refuse(code: PptxPictureRefusal): never {
    throw new PptxPictureError(code);
}

function refusal(error: unknown): PptxPictureError {
    return error instanceof PptxPictureError ? error : new PptxPictureError('unreadableFile');
}

function viewOf(bytes: Uint8Array) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export type PptxXmlNode = {
    tag: SaxesTagNS;
    start: number;
    openEnd: number;
    end: number;
    closeStart: number;
    children: PptxXmlNode[];
    text: string;
};
type XmlNode = PptxXmlNode;

function parseXml(source: string) {
    const stack: XmlNode[] = [];
    let root: XmlNode | undefined;
    let start = 0;
    const parser = new SaxesParser({ xmlns: true });
    parser.on('opentagstart', () => { start = source.lastIndexOf('<', parser.position - 1); });
    parser.on('opentag', tag => {
        const node: XmlNode = { tag, start, openEnd: parser.position, closeStart: parser.position,
            end: parser.position, children: [], text: '' };
        if (stack.length) stack[stack.length - 1]!.children.push(node);
        else root = node;
        stack.push(node);
    });
    const text = (value: string) => {
        const node = stack.at(-1);
        if (node) node.text += value;
    };
    parser.on('text', text);
    parser.on('cdata', text);
    parser.on('closetag', tag => {
        const node = stack.pop()!;
        node.end = parser.position;
        if (!tag.isSelfClosing) node.closeStart = source.lastIndexOf('</', parser.position - 1);
    });
    parser.write(source).close();
    if (!root) refuse('unreadableFile');
    return { source, root };
}

type Xml = ReturnType<typeof parseXml>;
type XmlEdit = { start: number; end: number; text: string };

function xmlBytes(source: string, edits: XmlEdit[]) {
    let cursor = 0;
    const pieces: string[] = [];
    for (const edit of edits.sort((a, b) => a.start - b.start)) {
        pieces.push(source.slice(cursor, edit.start), edit.text);
        cursor = edit.end;
    }
    pieces.push(source.slice(cursor));
    // The part is encoded as UTF-8 even when its original XML used UTF-16.
    return utf8.encode(pieces.join('').replace(
        /^(<\?xml\s[^?]*?\bencoding\s*=\s*)(["'])([^"']*)\2/u,
        (declaration, prefix: string, quote: string, encoding: string) =>
            encoding.toLowerCase() === 'utf-8' ? declaration : `${prefix}${quote}UTF-8${quote}`,
    ));
}

function is(node: XmlNode, local: string, namespaces: string | readonly string[]) {
    return node.tag.local === local && (typeof namespaces === 'string'
        ? node.tag.uri === namespaces : namespaces.includes(node.tag.uri));
}

function child(node: XmlNode | undefined, local: string, namespaces: string | readonly string[]) {
    return node?.children.find(candidate => is(candidate, local, namespaces));
}

function* tree(root: XmlNode): Generator<XmlNode> {
    const pending = [root];
    while (pending.length) {
        const node = pending.pop()!;
        yield node;
        for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!);
    }
}

function attr(node: XmlNode | undefined, local: string, namespaces: readonly string[] = ['']) {
    return node && Object.values(node.tag.attributes).find(attribute =>
        attribute.local === local && namespaces.includes(attribute.uri));
}

function value(node: XmlNode | undefined, local: string, namespaces?: readonly string[]) {
    return attr(node, local, namespaces)?.value;
}

function xmlAttribute(text: string) {
    const escapes: Record<string, string> = {
        '&': '&amp;', '<': '&lt;', '"': '&quot;', '\r': '&#13;', '\n': '&#10;', '\t': '&#9;',
    };
    return text.replace(/[&<"\r\n\t]/gu, character => escapes[character]!);
}

function setAttribute(node: XmlNode, name: string, text: string): XmlEdit {
    const attributes = Object.values(node.tag.attributes)
        .filter(attribute => attribute.name !== name)
        .map(attribute => ` ${attribute.name}="${xmlAttribute(attribute.value)}"`);
    attributes.push(` ${name}="${xmlAttribute(text)}"`);
    return {
        start: node.start,
        end: node.openEnd,
        text: `<${node.tag.name}${attributes.join('')}${node.tag.isSelfClosing ? '/>' : '>'}`,
    };
}

function qualifiedName(node: XmlNode, local: string) {
    return node.tag.prefix ? `${node.tag.prefix}:${local}` : local;
}

function appendChildren(node: XmlNode, text: string): XmlEdit {
    if (node.tag.isSelfClosing) {
        return { start: node.openEnd - 2, end: node.end, text: `>${text}</${node.tag.name}>` };
    }
    return { start: node.closeStart, end: node.closeStart, text };
}

function omit(node: XmlNode): XmlEdit {
    return { start: node.start, end: node.end, text: '' };
}

// OPC part names use ASCII case-insensitive equivalence.
function partNameKey(name: string) {
    return name.replace(/[A-Z]/gu, character => character.toLowerCase());
}

function archiveParts(archive: DocumentArchive) {
    const entries = new Map<string, DocumentArchive['entries'][number]>();
    for (const entry of archive.entries) {
        if (entry.kind !== 'file') continue;
        const key = partNameKey(entry.name);
        if (entries.has(key)) refuse('unreadableFile');
        entries.set(key, entry);
    }
    const find = (name: string) => entries.get(partNameKey(name));
    const budget = createDecodedBudget();
    const read = async (name: string) => {
        const entry = find(name);
        if (!entry || entry.kind !== 'file') refuse('unreadableFile');
        const result = await archive.read(entry, budget);
        if (result.truncated) refuse('unreadableFile');
        return result.bytes;
    };
    return { find, read };
}

type ReadPart = ReturnType<typeof archiveParts>['read'];

function decodeXml(bytes: Uint8Array) {
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0x3c && bytes[1] === 0
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0 && bytes[1] === 0x3c
            ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

async function readXml(read: ReadPart, name: string) {
    return parseXml(decodeXml(await read(name)));
}

function relPart(owner: string) {
    const slash = owner.lastIndexOf('/') + 1;
    return `${owner.slice(0, slash)}_rels/${owner.slice(slash)}.rels`;
}

function relations(xml: Xml) {
    if (!is(xml.root, 'Relationships', packageRels)) refuse('unreadableFile');
    return xml.root.children.filter(node => is(node, 'Relationship', packageRels));
}

function relationKind(node: XmlNode, kind: string) {
    return officeRels.some(uri => value(node, 'Type') === `${uri}/${kind}`);
}

function internalTarget(owner: string, node: XmlNode) {
    if (value(node, 'TargetMode') === 'External') return undefined;
    const target = value(node, 'Target');
    return (target && packagePath(owner, target)) || null;
}

function typeOf(types: Xml, part: string) {
    const override = types.root.children.find(node => is(node, 'Override', contentNs)
        && partNameKey(packagePath('', value(node, 'PartName') ?? '') ?? '') === partNameKey(part));
    const extension = partNameKey(part.slice(part.lastIndexOf('.') + 1));
    const fallback = types.root.children.find(node => is(node, 'Default', contentNs)
        && partNameKey(value(node, 'Extension') ?? '') === extension);
    return value(override ?? fallback, 'ContentType');
}

const shapes = new Set(['sp', 'grpSp', 'graphicFrame', 'cxnSp', 'pic', 'contentPart']);

function shapeAt(root: XmlNode, indexes: string) {
    let node = child(child(root, 'cSld', presentation), 'spTree', presentation);
    for (const index of indexes.split('.')) {
        node = node?.children.filter(candidate => presentation.includes(candidate.tag.uri) && shapes.has(candidate.tag.local))[Number(index)];
    }
    if (!node) refuse('placeNotFound');
    return node;
}

async function openDeck(bytes: Uint8Array) {
    if (isPasswordProtectedOffice(bytes)) refuse('encryptedFile');
    const archive = new DocumentArchive(bytes);
    if (archive.entries.some(entry => (entry.flags & 1) !== 0)) refuse('encryptedFile');
    const { find, read } = archiveParts(archive);
    const types = await readXml(read, contentTypes);
    if (!is(types.root, 'Types', contentNs)) refuse('unreadableFile');
    if (types.root.children.some(node => /macroenabled|vbaproject/iu.test(value(node, 'ContentType') ?? ''))) {
        refuse('macroFile');
    }
    const main = types.root.children.find(node => is(node, 'Override', contentNs)
        && /^application\/vnd\.openxmlformats-officedocument\.presentationml\.(?:presentation|slideshow|template)\.main\+xml$/u
            .test(value(node, 'ContentType') ?? ''));
    const presentationPart = packagePath('', value(main, 'PartName') ?? '');
    if (!presentationPart) refuse('unreadableFile');
    const deck = await readXml(read, presentationPart);
    const slideIds = child(deck.root, 'sldIdLst', presentation)?.children.filter(node => is(node, 'sldId', presentation)) ?? [];
    return { archive, find, read, types, presentationPart, deck, slideIds };
}

type Deck = Awaited<ReturnType<typeof openDeck>>;

async function deckRelations({ read, presentationPart }: Deck) {
    return relations(await readXml(read, relPart(presentationPart)));
}

function slidePart({ presentationPart }: Deck, deckRels: XmlNode[], slideId: XmlNode) {
    const slideRel = deckRels.find(node => relationKind(node, 'slide')
        && value(node, 'Id') === value(slideId, 'id', officeRels));
    return slideRel && internalTarget(presentationPart, slideRel);
}

/** The slides, counted from 1, that show each of these pictures. A file that can't be read names none. */
export async function slidesWithPictures(bytes: Uint8Array, parts: readonly string[]): Promise<ReadonlyMap<string, number[]>> {
    const showing = new Map<string, number[]>();
    if (!parts.length) return showing;
    try {
        const opened = await openDeck(bytes);
        const { find, read, slideIds } = opened;
        const held = [...new Set(parts)].filter(part => find(part));
        if (!held.length) return showing;
        const deckRels = await deckRelations(opened);
        for (const [index, slideId] of slideIds.entries()) {
            const owner = slidePart(opened, deckRels, slideId);
            if (!owner || !find(relPart(owner))) continue;
            const images = new Map<string, string[]>();
            for (const relation of relations(await readXml(read, relPart(owner)))) {
                const target = relationKind(relation, 'image') && internalTarget(owner, relation);
                const part = target && held.find(name => partNameKey(name) === partNameKey(target));
                if (part) images.set(part, [...images.get(part) ?? [], value(relation, 'Id') ?? '']);
            }
            if (!images.size) continue;
            // A relationship can be left over. The slide shows the picture only where it uses it.
            const used = new Set<string>();
            for (const node of tree((await readXml(read, owner)).root)) {
                for (const attribute of Object.values(node.tag.attributes)) if (officeRels.includes(attribute.uri)) used.add(attribute.value);
            }
            for (const [part, ids] of images) if (ids.some(id => used.has(id))) showing.set(part, [...showing.get(part) ?? [], index + 1]);
        }
        return showing;
    } catch {
        return new Map();
    }
}

export async function locatePptxShape(bytes: Uint8Array, place: PptxPicturePlace) {
    const opened = await openDeck(bytes);
    const { archive, find, read, types, deck, slideIds } = opened;
    const selection = /^slide:(\d+):(\d+):shape:(\d+(?:\.\d+)*)$/u.exec(place.shapeId);
    const inherited = /^(layout|master):(.+):(\d+(?:\.\d+)*)$/u.exec(place.shapeId);
    const slideId = slideIds[place.slide];
    if (!slideId || (!inherited && (!selection || Number(selection[1]) !== place.slide
        || selection[2] !== value(slideId, 'id')))) refuse('placeNotFound');

    let owner = slidePart(opened, await deckRelations(opened), slideId);
    if (!owner) refuse('unreadableFile');
    if (inherited) {
        const slideRels = relations(await readXml(read, relPart(owner)));
        const layoutRel = slideRels.find(node => relationKind(node, 'slideLayout'));
        const layout = layoutRel && internalTarget(owner, layoutRel);
        if (!layout) refuse('placeNotFound');
        owner = layout;
        if (inherited[1] === 'master') {
            const layoutRels = relations(await readXml(read, relPart(layout)));
            const masterRel = layoutRels.find(node => relationKind(node, 'slideMaster'));
            const master = masterRel && internalTarget(layout, masterRel);
            if (!master) refuse('placeNotFound');
            owner = master;
        }
        if (partNameKey(owner) !== partNameKey(inherited[2]!)) refuse('placeNotFound');
    }

    owner = find(owner)?.name ?? owner;
    const xml = await readXml(read, owner);
    const shape = shapeAt(xml.root, (inherited ?? selection)![3]!);
    return { archive, find, read, types, owner, xml, shape, inherited,
        modifyProtected: !!child(deck.root, 'modifyVerifier', presentation) };
}

/** Which picture of its slide this is, as a person can find it: counted from 1, with its description when it has one. */
function pictureName(root: XmlNode, picture: XmlNode, description: string) {
    const picturesIn = (node: XmlNode | undefined): XmlNode[] => (node?.children ?? []).flatMap(item =>
        is(item, 'pic', presentation) ? [item] : is(item, 'grpSp', presentation) ? picturesIn(item) : []);
    const number = picturesIn(child(child(root, 'cSld', presentation), 'spTree', presentation)).indexOf(picture) + 1;
    return description.trim() ? `${number} · ${description.trim()}` : String(number);
}

async function locatePicture(bytes: Uint8Array, place: PptxPicturePlace) {
    const located = await locatePptxShape(bytes, place);
    const { find, read, types, owner, shape: picture } = located;
    if (!is(picture, 'pic', presentation)) refuse('notAPicture');
    const props = child(child(picture, 'nvPicPr', presentation), 'cNvPr', presentation);
    if (!props) refuse('unreadableFile');
    const fill = child(picture, 'blipFill', presentation);
    const blip = child(fill, 'blip', drawing);
    const embed = attr(blip, 'embed', officeRels);
    const relationships = find(relPart(owner));
    const relPath = relationships?.name ?? relPart(owner);
    const relXml = relationships ? await readXml(read, relPath) : undefined;
    const rels = relXml ? relations(relXml) : [];
    const oldRel = embed && rels.find(node => value(node, 'Id') === embed.value && relationKind(node, 'image'));
    const imageTarget = oldRel && internalTarget(owner, oldRel);
    const part = imageTarget && (find(imageTarget)?.name ?? imageTarget);
    const contentType = part && typeOf(types, part);
    const image = part && contentType ? { part, bytes: await read(part), contentType } : undefined;
    const before: PptxPictureSnapshot = { description: value(props, 'descr') ?? '', ...(image && { image }) };
    const xfrm = child(child(picture, 'spPr', presentation), 'xfrm', drawing);
    const size = child(xfrm, 'ext', drawing);
    const width = Number(value(size, 'cx'));
    const height = Number(value(size, 'cy'));
    return {
        ...located, picture, props, fill, blip, embed, relPath, relXml, rels,
        before, image, width, height,
    };
}

type Located = Awaited<ReturnType<typeof locatePicture>>;

function replacementReason(picture: Located): PptxPictureRefusal | undefined {
    if (picture.inherited) return 'layoutOrMasterPicture';
    if (picture.modifyProtected) return 'office_pptx_modify_protected';
    if (!picture.image || value(picture.blip, 'link', officeRels) || !picture.fill
        || ![picture.width, picture.height].every(size => Number.isFinite(size) && size > 0)) return 'unsupportedImage';
}

export async function inspectPptxPicture(input: InspectInput): Promise<PptxPictureInspection> {
    try {
        const picture = await locatePicture(input.bytes, input.place);
        const reason = replacementReason(picture);
        if (reason) return { ...picture.before, replaceable: false, reason };
        return { ...picture.before, image: picture.image!, replaceable: true, name: pictureName(picture.xml.root, picture.picture, picture.before.description) };
    } catch (error) {
        return { replaceable: false, reason: refusal(error).code };
    }
}

function exifOrientation(tiff: Uint8Array) {
    if (tiff.length < 8) return;
    const view = viewOf(tiff);
    const order = view.getUint16(0);
    if (order !== 0x4949 && order !== 0x4d4d) return;
    const little = order === 0x4949;
    if (view.getUint16(2, little) !== 42) return;
    const directory = view.getUint32(4, little);
    if (directory + 2 > tiff.length) return;
    const count = view.getUint16(directory, little);
    for (let i = 0; i < count; i++) {
        const offset = directory + 2 + i * 12;
        if (offset + 12 > tiff.length) return;
        if (view.getUint16(offset, little) === 0x112 && view.getUint16(offset + 2, little) === 3
            && view.getUint32(offset + 4, little) === 1) return view.getUint16(offset + 8, little);
    }
}

export function pptxReplacementImageMime(bytes: Uint8Array) {
    const type = imageMime(bytes);
    if (type === 'image/png' || type === 'image/jpeg' || type === 'image/gif') return type;
}

function imageGeometry(bytes: Uint8Array) {
    const contentType = pptxReplacementImageMime(bytes);
    const data = viewOf(bytes);
    let width = 0;
    let height = 0;
    let orientation = 1;
    let extension: string;
    if (contentType === 'image/png' && bytes.length >= 33 && data.getUint32(4) === 0x0d0a1a0a
        && data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452) {
        extension = 'png';
        width = data.getUint32(16);
        height = data.getUint32(20);
        for (let at = 8; at + 12 <= bytes.length;) {
            const end = at + 12 + data.getUint32(at);
            if (end > bytes.length) break;
            if (data.getUint32(at + 4) === 0x65584966) { // eXIf
                orientation = exifOrientation(bytes.subarray(at + 8, end - 4)) ?? 1;
                break;
            }
            at = end;
        }
    } else if (contentType === 'image/gif' && bytes.length >= 13) {
        extension = 'gif';
        width = data.getUint16(6, true);
        height = data.getUint16(8, true);
    } else if (contentType === 'image/jpeg') {
        extension = 'jpg';
        for (let at = 2; at < bytes.length;) {
            if (bytes[at++] !== 0xff) break;
            while (bytes[at] === 0xff) at++;
            const marker = bytes[at++]!;
            if (marker === 0xda || marker === 0xd9 || at + 2 > bytes.length) break;
            const size = data.getUint16(at);
            const end = at + size;
            if (size < 2 || end > bytes.length) break;
            if (marker === 0xe1 && size >= 8 && data.getUint32(at + 2) === 0x45786966
                && data.getUint16(at + 6) === 0) {
                orientation = exifOrientation(bytes.subarray(at + 8, end)) ?? orientation;
            }
            const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
            if (sof && size >= 8) {
                height = data.getUint16(at + 3);
                width = data.getUint16(at + 5);
            }
            at = end;
        }
    } else {
        refuse('unsupportedImage');
    }
    if (!width || !height) refuse('unsupportedImage');
    if (orientation >= 5 && orientation <= 8) [width, height] = [height, width];
    return { contentType, extension, width, height };
}

function editedCrop(fill: XmlNode, blip: XmlNode, frame: number, media: number): XmlEdit {
    // ST_Percentage uses thousandths of a percent. Keep a positive visible area.
    const side = Math.min(49999, Math.round(50000 * Math.max(0, 1 - frame / media)));
    const vertical = Math.min(49999, Math.round(50000 * Math.max(0, 1 - media / frame)));
    const old = child(fill, 'srcRect', drawing);
    const name = qualifiedName(blip, 'srcRect');
    const text = `<${name} xmlns${blip.tag.prefix ? ':' + blip.tag.prefix : ''}="${blip.tag.uri}" l="${side}" r="${side}" t="${vertical}" b="${vertical}"/>`;
    return old ? { start: old.start, end: old.end, text } : { start: blip.end, end: blip.end, text };
}

function stretchPicture(fill: XmlNode): XmlEdit | undefined {
    const tile = child(fill, 'tile', drawing);
    if (tile) {
        const stretch = qualifiedName(tile, 'stretch');
        const rect = qualifiedName(tile, 'fillRect');
        const namespace = tile.tag.prefix ? `xmlns:${tile.tag.prefix}` : 'xmlns';
        return { start: tile.start, end: tile.end, text: `<${stretch} ${namespace}="${tile.tag.uri}"><${rect}/></${stretch}>` };
    }
    const rect = child(child(fill, 'stretch', drawing), 'fillRect', drawing);
    if (rect && ['l', 'r', 't', 'b'].some(side => value(rect, side) !== undefined)) {
        const namespace = rect.tag.prefix ? `xmlns:${rect.tag.prefix}` : 'xmlns';
        return { start: rect.start, end: rect.end, text: `<${rect.tag.name} ${namespace}="${rect.tag.uri}"/>` };
    }
}

function detachedExtensions(picture: XmlNode) {
    const removed: XmlNode[] = [];
    let effects = false;
    const pending = [picture];
    while (pending.length) {
        const node = pending.pop()!;
        if (!is(node, 'ext', drawing) && !is(node, 'ext', presentation)) {
            pending.push(...node.children);
            continue;
        }
        const detached = node.children.filter(candidate => {
            if (is(candidate, 'imgProps', drawing2010)) {
                effects = true;
                return true;
            }
            return is(candidate, 'svgBlip', drawingSvg);
        });
        if (detached.length && detached.length === node.children.length) {
            removed.push(node);
        } else {
            removed.push(...detached);
            pending.push(...node.children.filter(candidate => !detached.includes(candidate)));
        }
    }
    return { removed, effects };
}

async function unreferencedMedia(
    picture: Located,
    candidates: Set<string>,
    editedRels: Xml,
): Promise<Set<string>> {
    if (candidates.size === 0) return candidates;
    const remove = new Set(candidates);
    try {
        for (const entry of picture.archive.entries) {
            const match = /^(?:(.*)\/)?_rels\/([^/]*)\.rels$/u.exec(partNameKey(entry.name));
            if (!match || entry.kind !== 'file') continue;
            const owner = match[1] ? `${match[1]}/${match[2]}` : match[2]!;
            const xml = partNameKey(entry.name) === partNameKey(picture.relPath) ? editedRels : await readXml(picture.read, entry.name);
            for (const relation of relations(xml)) {
                const part = internalTarget(owner, relation);
                if (part === null) refuse('unreadableFile');
                if (part) remove.delete(partNameKey(part));
            }
            if (!remove.size) break;
        }
    } catch {
        // The edit is safe, but an unreadable relationship part cannot prove media absence.
        return new Set();
    }
    return remove;
}

type ZipRecord = { name: string; local: Uint8Array; central: Uint8Array; originalOffset: number };

function zipRecords(bytes: Uint8Array, archive: DocumentArchive) {
    // DocumentArchive validates and indexes the incoming members. Splice their
    // raw records so untouched file headers, compressed data and descriptors survive.
    const view = viewOf(bytes);
    let end = bytes.length - 22;
    while (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== bytes.length) end--;
    let central = view.getUint32(end + 16, true);
    const physical = [...archive.entries].sort((a, b) => a.offset - b.offset);
    const localEnds = new Map(physical.map((entry, index) => [entry, physical[index + 1]?.offset ?? central]));
    const records = archive.entries.map(entry => {
        const next = central + 46 + view.getUint16(central + 28, true)
            + view.getUint16(central + 30, true) + view.getUint16(central + 32, true);
        const record = {
            name: entry.name,
            local: bytes.subarray(entry.offset, localEnds.get(entry)),
            central: bytes.subarray(central, next),
            originalOffset: entry.offset,
        };
        central = next;
        return record;
    });
    return { records, end: Uint8Array.from(bytes.subarray(end)), prefix: bytes.subarray(0, physical[0]?.offset ?? 0) };
}

function rewriteZip(
    original: Uint8Array,
    archive: DocumentArchive,
    changes: Record<string, Uint8Array>,
    removed: Set<string>,
) {
    const next = zipSync(changes);
    const incoming = zipRecords(next, new DocumentArchive(next)).records;
    const changed = new Map(incoming.map(record => [partNameKey(record.name), record]));
    const { records, end, prefix } = zipRecords(original, archive);
    const existing = new Set(records.map(record => partNameKey(record.name)));
    const kept = records.filter(record => !removed.has(partNameKey(record.name)));
    const added = incoming.filter(record => !existing.has(partNameKey(record.name)));
    const ordered = [...kept, ...added];
    const physical = [...kept].sort((a, b) => a.originalOffset - b.originalOffset).concat(added);
    const offsets = new Map<ZipRecord, number>();
    const parts = [prefix];
    let length = prefix.length;
    for (const record of physical) {
        const local = (changed.get(partNameKey(record.name)) ?? record).local;
        offsets.set(record, length);
        parts.push(local);
        length += local.length;
    }
    const directory = length;
    for (const record of ordered) {
        const central = Uint8Array.from((changed.get(partNameKey(record.name)) ?? record).central);
        viewOf(central).setUint32(42, offsets.get(record)!, true);
        parts.push(central);
        length += central.length;
    }
    const footer = viewOf(end);
    footer.setUint16(8, ordered.length, true);
    footer.setUint16(10, ordered.length, true);
    footer.setUint32(12, length - directory, true);
    footer.setUint32(16, directory, true);
    const result = new Uint8Array(length + end.length);
    let offset = 0;
    for (const part of [...parts, end]) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}

export function updatePptxShapeXml(bytes: Uint8Array, located: Awaited<ReturnType<typeof locatePptxShape>>, edit: XmlEdit) {
    const part = xmlBytes(located.xml.source, [edit]);
    parseXml(decodeXml(part));
    return rewriteZip(bytes, located.archive, { [located.owner]: part }, new Set());
}

export function readPptxPictureEdition(bytes: Uint8Array, edition?: PptxPictureEdition): PptxPictureEdition {
    if (!edition?.previousPictureMayRemain) return {};
    // Older editions and ambiguous relationships identify no specific part we can prove absent.
    if (!edition.previousPictureParts) return { previousPictureMayRemain: true };
    const { find } = archiveParts(new DocumentArchive(bytes));
    const previousPictureParts = edition.previousPictureParts.filter(part => find(part));
    return previousPictureParts.length ? { previousPictureMayRemain: true, previousPictureParts } : {};
}

export async function replacePptxPicture(input: ReplaceInput): Promise<ReplaceResult> {
    try {
        const current = await locatePicture(input.bytes, input.place);
        const { archive, owner, xml, picture, props, before } = current;
        if (current.inherited) refuse('layoutOrMasterPicture');
        if (current.modifyProtected) refuse('office_pptx_modify_protected');
        const description = input.description ?? before.description;
        const edits: XmlEdit[] = [];
        if (description !== before.description) edits.push(setAttribute(props, 'descr', description));
        if (!input.image) {
            let bytes = input.bytes;
            if (edits.length) {
                const newSlide = xmlBytes(xml.source, edits);
                parseXml(decodeXml(newSlide));
                bytes = rewriteZip(input.bytes, archive, { [owner]: newSlide }, new Set());
            }
            return { bytes, before, after: { ...before, description }, notices: [], edition: input.edition };
        }

        const reason = replacementReason(current);
        if (reason) refuse(reason);
        const { fill, blip, embed, relPath, relXml, rels, types, width, height } = current;
        const newBytes = input.image.bytes;
        const geometry = imageGeometry(newBytes);
        let suffix = 1;
        let part = `${replacementPicturePartPrefix}${suffix}.${geometry.extension}`;
        while (current.find(part)) part = `${replacementPicturePartPrefix}${++suffix}.${geometry.extension}`;
        const ids = new Set(rels.map(node => value(node, 'Id')));
        let relId = 'rIdPictureEdit';
        for (let index = 1; ids.has(relId); index++) relId = `rIdPictureEdit${index}`;
        const { removed: extensions, effects } = detachedExtensions(picture);
        const detached = new Set<string>([embed!.value]);
        for (const extension of extensions) {
            edits.push(omit(extension));
            for (const node of tree(extension)) {
                for (const attribute of Object.values(node.tag.attributes)) {
                    if (officeRels.includes(attribute.uri)) detached.add(attribute.value);
                }
            }
        }
        edits.push(setAttribute(blip!, embed!.name, relId));
        edits.push(editedCrop(fill!, blip!, width / height, geometry.width / geometry.height));
        const stretch = stretchPicture(fill!);
        if (stretch) edits.push(stretch);
        const newSlide = xmlBytes(xml.source, edits);
        const updated = parseXml(decodeXml(newSlide));
        const used = new Set<string>();
        for (const node of tree(updated.root)) {
            for (const attribute of Object.values(node.tag.attributes)) used.add(attribute.value);
        }
        const candidates = new Set<string>();
        const relEdits: XmlEdit[] = [];
        let unresolvedDetachedTarget = false;
        for (const relation of rels) {
            const id = value(relation, 'Id')!;
            if (!detached.has(id)) continue;
            if (relationKind(relation, 'image')) {
                const target = internalTarget(owner, relation);
                if (target === null) unresolvedDetachedTarget = true;
                else if (target) candidates.add(partNameKey(target));
            }
            if (!used.has(id)) relEdits.push(omit(relation));
        }
        const relationshipName = qualifiedName(relXml!.root, 'Relationship');
        const type = `${embed!.uri}/image`;
        // An absolute package URI works regardless of where the slide part lives.
        relEdits.push(appendChildren(relXml!.root,
            `<${relationshipName} Id="${relId}" Type="${type}" Target="/${part}"/>`));
        const newRels = xmlBytes(relXml!.source, relEdits);
        const removedMedia = await unreferencedMedia(current, candidates, parseXml(decodeXml(newRels)));
        const changes = { [owner]: newSlide, [relPath]: newRels, [part]: newBytes };
        const typeEdits = types.root.children.filter(node => is(node, 'Override', contentNs)
            && removedMedia.has(partNameKey(packagePath('', value(node, 'PartName') ?? '') ?? ''))).map(omit);
        const registered = typeOf(types, part);
        if (registered !== geometry.contentType) {
            const name = qualifiedName(types.root, registered ? 'Override' : 'Default');
            const key = registered ? `PartName="/${part}"` : `Extension="${geometry.extension}"`;
            typeEdits.push(appendChildren(types.root, `<${name} ${key} ContentType="${geometry.contentType}"/>`));
        }
        if (typeEdits.length) changes[current.find(contentTypes)!.name] = xmlBytes(types.source, typeEdits);
        const bytes = rewriteZip(input.bytes, archive, changes, removedMedia);
        const notices: PptxPictureNotice[] = [];
        const openedParts = input.edition?.previousPictureParts;
        const unknown = unresolvedDetachedTarget || input.edition?.previousPictureMayRemain && !openedParts;
        const parts = [...new Set([...(openedParts ?? []), ...candidates])].filter(name => !removedMedia.has(name));
        const edition = readPptxPictureEdition(bytes, unknown ? { previousPictureMayRemain: true }
            : { previousPictureMayRemain: true, previousPictureParts: parts });
        if (edition.previousPictureMayRemain) notices.push('previousPictureMayRemain');
        if (effects) notices.push('pictureEffectsRemoved');
        return { bytes, before, after: { description, image: { part, bytes: newBytes, contentType: geometry.contentType } }, notices, edition };
    } catch (error) {
        throw refusal(error);
    }
}
