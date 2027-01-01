import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPortablePathCollisionRegistry, isPortableRelativePath } from '@happier-dev/plugin-sdk/protocol';
import { z } from 'zod';

import type { DesignRepoMarkupDiagnostic } from '../actions/designRepoContracts.js';
import { escapeDesignMarkupText, inlineDesignCascade, serializeDesignAttributes, serializeDesignInlineStyles } from './designCode.js';
import { designId, designRepoMarkup, importDesignHtml, readDesignRepoStylesheet, repoPreservesBreaks, type DesignStylesV1 } from './designMarkup.js';
import { DesignPackageFontFacesV1Schema } from './designPackageV1.js';
import { collectEditableDesignFrameAssetIds } from './designBlocks.js';
import { DesignWorkV1Schema, type DesignFrameV1, type DesignWorkV1 } from './designWorkV1.js';

const utf8 = new TextEncoder();
const readUtf8 = new TextDecoder('utf-8', { fatal: true });
const workShape = DesignWorkV1Schema.shape;
const relativePath = z.string().refine(isPortableRelativePath);
const frameEntrySchema = z.strictObject({
    id: designId, viewportId: z.optional(designId), modeId: z.optional(designId),
    file: relativePath.refine(path => /^frames\/[^/]+\.html$/u.test(path)),
    stylesheetFile: relativePath.refine(path => /^frames\/[^/]+\.css$/u.test(path)).optional(),
    assetIds: z.array(designId).optional(),
});

export const DesignRepoManifestSchema = z.strictObject({
    v: workShape.v, title: z.string(), roots: workShape.roots, viewports: workShape.viewports,
    breakpoints: workShape.breakpoints, themeModes: workShape.themeModes, parameters: workShape.parameters,
    nodes: workShape.nodes, frames: z.record(designId, frameEntrySchema),
    assets: z.record(designId, z.strictObject({ mime: z.string().regex(/^(?:font\/woff2|image\/[a-z0-9][a-z0-9.+-]*)$/u),
        file: relativePath.refine(path => /^assets\/[^/]+\.[^/.]+$/u.test(path)) })),
    fontFaces: DesignPackageFontFacesV1Schema,
    designSystemRef: z.strictObject({ kind: z.literal('repo'), designMdPath: relativePath, tokensCssPath: relativePath.optional() }).optional(),
}).refine(manifest => {
    const paths = createPortablePathCollisionRegistry();
    return Object.entries(manifest.frames).every(([id, frame]) => id === frame.id
        && paths.add(frame.file, 'file') === null && (!frame.stylesheetFile || paths.add(frame.stylesheetFile, 'file') === null))
        && Object.values(manifest.assets).every(asset => paths.add(asset.file, 'file') === null)
        && manifest.fontFaces.every(face => manifest.assets[face.assetId]?.mime === 'font/woff2');
});

export type DesignRepoManifest = z.infer<typeof DesignRepoManifestSchema>;
type FrameEntry = z.infer<typeof frameEntrySchema>;
type Eol = '\n' | '\r\n';
type RepoFrameLayout = Readonly<{
    authoredText: ReadonlyMap<string, { text: string; source: string }>;
    compact: boolean;
}>;

function invalidRepoFile(file: string, message: string): never {
    throw new PluginError({ code: 'design_repo_file_invalid', message, details: { file } });
}

function readText(file: string, bytes: Uint8Array): { source: string; eol: Eol } {
    try {
        const source = readUtf8.decode(bytes);
        return { source, eol: /\r?\n/u.exec(source)?.[0] === '\r\n' ? '\r\n' : '\n' };
    } catch { return invalidRepoFile(file, 'Design files must contain valid UTF-8.'); }
}

export function decodeDesignRepoManifest(bytes: Uint8Array) {
    const { source, eol } = readText('work.json', bytes);
    let value: unknown;
    try { value = JSON.parse(source); }
    catch { return invalidRepoFile('work.json', 'The Design manifest is not valid JSON.'); }
    const parsed = DesignRepoManifestSchema.safeParse(value);
    if (!parsed.success) invalidRepoFile('work.json', 'The Design manifest contains invalid or conflicting file references.');
    return { value: parsed.data, eol };
}

export function encodeDesignRepoManifest(value: DesignRepoManifest, eol: Eol = '\n'): Uint8Array {
    const ordered = DesignRepoManifestSchema.parse(value);
    return utf8.encode(JSON.stringify(ordered, null, 2).replaceAll('\n', eol) + eol);
}

export function createDesignRepoFrameEntries(frames: DesignWorkV1['frames']): DesignRepoManifest['frames'] {
    const paths = createPortablePathCollisionRegistry();
    return Object.fromEntries(Object.keys(frames).sort().map(id => {
        const frame = frames[id]!;
        const preferred = `frames/${id.replace(/[^a-z0-9_-]+/giu, '-')}.html`;
        let file = preferred;
        if (!isPortableRelativePath(file) || paths.add(file, 'file') !== null) {
            const stem = `frames/frame-${computeSha256HexDigest(id)}`;
            file = `${stem}.html`;
            for (let suffix = 2; paths.add(file, 'file') !== null; suffix++) file = `${stem}-${suffix}.html`;
        }
        const assetIds = [...collectEditableDesignFrameAssetIds(frame)].sort();
        return [id, { id, viewportId: frame.viewportId, modeId: frame.modeId, file,
            ...(frame.stylesheet ? { stylesheetFile: file.replace(/\.html$/u, '.css') } : {}),
            ...(assetIds.length ? { assetIds } : {}) }];
    }));
}

function hashToPositiveInt31(hash: string): number {
    return (Number.parseInt(hash.slice(0, 8), 16) & 0x7fff_ffff) || 1;
}

export function computeRepoFrameRevision(htmlBytes: Uint8Array, cssBytes?: Uint8Array): number {
    return hashToPositiveInt31(computeSha256HexDigest(`${computeSha256HexDigest(htmlBytes)}:${cssBytes ? computeSha256HexDigest(cssBytes) : ''}`));
}

function escapeRepoText(text: string): string {
    return escapeDesignMarkupText(text).replaceAll('\r', '&#13;').replaceAll('\n', '&#10;');
}

function stylesheetPreservesBreaks(frame: DesignFrameV1): boolean {
    if (!/\bwhite-space\b/iu.test(frame.stylesheet)) return false;
    const { textLayout } = readDesignRepoStylesheet(frame.stylesheet, () => undefined);
    if (!textLayout) return false;
    return textLayout.mayPreserveBreaks || [...inlineDesignCascade(frame).values()]
        .some(styles => repoPreservesBreaks(styles['white-space'], false));
}

export function encodeDesignRepoFrame(frame: DesignFrameV1, eol: Readonly<{ html?: Eol; css?: Eol }> = {}, layout?: RepoFrameLayout) {
    const { repoFrameAttribute, repoTextPrefix, layerIdAttribute, assetBindingAttribute, layerMetadataAttribute } = designRepoMarkup;
    const attributes = { [repoFrameAttribute]: '', ...(Object.keys(frame.styles).length ? { style: serializeDesignInlineStyles(frame.styles) } : {}) };
    const lines = [`<div${serializeDesignAttributes(attributes, escapeRepoText)}>`];
    const { roots, nodes } = frame.layerTree;
    // Pretty-printing is safe only when it cannot add to the frame's text layers.
    const compact = layout?.compact || Boolean(layout?.authoredText.size)
        || stylesheetPreservesBreaks(frame)
        || repoPreservesBreaks(frame.styles['white-space'], false)
        || Object.values(nodes).some(node => node.kind === 'element'
            && repoPreservesBreaks(node.styles['white-space'], false, node.namespace === 'html' && node.tag === 'pre'));
    const appendLine = (line: string) => {
        if (compact) lines[lines.length - 1] += line;
        else lines.push(line);
    };
    const pending = roots.slice().reverse().map(id => ({ id, depth: 1, close: false, parentNamespace: 'html' as 'html' | 'svg' }));
    while (pending.length) {
        const { id, depth, close, parentNamespace } = pending.pop()!;
        const node = nodes[id]!;
        const indent = compact ? '' : '  '.repeat(depth);
        if (node.kind === 'text') {
            const identity = JSON.stringify(id).replaceAll('-', '\\u002d').replaceAll('>', '\\u003e');
            const original = layout?.authoredText.get(id);
            const source = original?.text === node.text ? original.source : undefined;
            const content = source === undefined ? escapeRepoText(node.text) : source.replaceAll('<', '&lt;');
            appendLine(`${indent}<!--${repoTextPrefix}${identity}-->${content}`);
        } else if (close) {
            appendLine(`${indent}</${node.tag}>`);
        } else {
            const { [layerIdAttribute]: originalId, [assetBindingAttribute]: originalBinding, [layerMetadataAttribute]: originalMetadata, ...visible } = node.attributes;
            const namespace = node.tag === 'svg' ? 'svg' : parentNamespace;
            const originalAttributes = { [layerIdAttribute]: originalId, [assetBindingAttribute]: originalBinding, [layerMetadataAttribute]: originalMetadata };
            const metadata = namespace !== node.namespace || Object.values(originalAttributes).some(value => value !== undefined)
                ? { namespace: namespace === node.namespace ? undefined : node.namespace, attributes: originalAttributes }
                : undefined;
            const attrs = { ...visible, [layerIdAttribute]: id,
                ...(node.assetId === undefined ? {} : { [assetBindingAttribute]: node.assetId }),
                ...(metadata === undefined ? {} : { [layerMetadataAttribute]: JSON.stringify(metadata) }),
                ...(Object.keys(node.styles).length ? { style: serializeDesignInlineStyles(node.styles) } : {}) };
            const start = `${indent}<${node.tag}${serializeDesignAttributes(attrs, escapeRepoText)}`;
            if (node.children.length === 0) appendLine(`${start} />`);
            else {
                appendLine(`${start}>`);
                pending.push({ id, depth, close: true, parentNamespace });
                for (const child of node.children.slice().reverse()) {
                    pending.push({ id: child, depth: depth + 1, close: false, parentNamespace: node.namespace });
                }
            }
        }
    }
    appendLine('</div>');
    lines.push('');
    return {
        html: utf8.encode(lines.join(eol.html ?? '\n')),
        css: frame.stylesheet ? utf8.encode(frame.stylesheet.replace(/\r?\n/gu, eol.css ?? '\n')) : undefined,
    };
}

function sourceLineAt(source: string): (offset: number) => number {
    const starts = [0];
    for (const match of source.matchAll(/\n/gu)) starts.push(match.index + 1);
    return offset => {
        let low = 0;
        let high = starts.length;
        while (low + 1 < high) {
            const middle = Math.floor((low + high) / 2);
            if (starts[middle]! <= offset) low = middle;
            else high = middle;
        }
        return low + 1;
    };
}

export function decodeDesignRepoFrame(entry: FrameEntry, html: Uint8Array, css?: Uint8Array, preserveAuthoredText = false) {
    const markup = readText(entry.file, html);
    const diagnostics: Required<DesignRepoMarkupDiagnostic>[] = [];
    const layout = preserveAuthoredText ? {
        authoredText: new Map<string, { text: string; source: string }>(), compact: false,
    } : undefined;
    const cssPath = entry.stylesheetFile;
    const stylesheetFile = css && cssPath ? readText(cssPath, css) : undefined;
    let stylesheet: ReturnType<typeof readDesignRepoStylesheet> | undefined;
    const readStylesheet = () => stylesheet ??= stylesheetFile && cssPath
        ? readDesignRepoStylesheet(stylesheetFile.source, (line, message) => {
            diagnostics.push({ code: 'unsupported_markup', file: cssPath, frameId: entry.id, line, message });
        }) : { source: '', textLayout: undefined };
    const identity = { frameId: entry.id, frameRevision: computeRepoFrameRevision(html, css),
        ...(entry.viewportId === undefined ? {} : { viewportId: entry.viewportId }),
        ...(entry.modeId === undefined ? {} : { modeId: entry.modeId }) };
    let styles: DesignStylesV1 = {};
    let sourceLine: ReturnType<typeof sourceLineAt> | undefined;
    const layerTree = importDesignHtml(markup.source, { repo: {
        issue(offset, message) {
            sourceLine ??= sourceLineAt(markup.source);
            diagnostics.push({ code: 'unsupported_markup', file: entry.file, frameId: entry.id, line: sourceLine(offset), message });
        },
        frameStyles(value) { styles = value; },
        resolveTextLayout(layerTree) {
            const { source: stylesheet, textLayout } = readStylesheet();
            if (!textLayout) return undefined;
            return { ...textLayout, styles: inlineDesignCascade({ ...identity, layerTree, styles, stylesheet }) };
        },
        ...(layout && {
            authoredText(id, text, source) { layout.authoredText.set(id, { text, source }); },
            compactFrame() { layout.compact = true; },
        }),
    } });
    const frame: DesignFrameV1 = { ...identity, layerTree, styles, stylesheet: readStylesheet().source };
    return { frame, diagnostics, layout, eol: { html: markup.eol, ...(stylesheetFile ? { css: stylesheetFile.eol } : {}) } };
}

export function decodeDesignRepoWork(manifest: DesignRepoManifest, files: ReadonlyMap<string, Uint8Array>) {
    const required = (path: string) => files.get(path) ?? invalidRepoFile(path, 'A Design frame file is missing. Refresh to open the current version.');
    const decoded = Object.values(manifest.frames).map(entry => decodeDesignRepoFrame(entry, required(entry.file),
        entry.stylesheetFile ? required(entry.stylesheetFile) : undefined));
    const { roots, nodes, viewports, breakpoints, themeModes, parameters } = manifest;
    const parsed = DesignWorkV1Schema.safeParse({ v: 1, kind: 'design_work.v1', roots, nodes, viewports, themeModes,
        ...(breakpoints === undefined ? {} : { breakpoints }), ...(parameters === undefined ? {} : { parameters }),
        assets: Object.keys(manifest.assets), frames: Object.fromEntries(decoded.map(({ frame }) => [frame.frameId, frame])) });
    if (!parsed.success) invalidRepoFile('work.json', 'The Design manifest and its frames have invalid scene references.');
    return { work: parsed.data, diagnostics: decoded.flatMap(({ diagnostics }) => diagnostics) };
}
