import { type ArtifactHtmlBundleV1 } from '@happier-dev/plugin-sdk/ui';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createDecodedBudget, DocumentArchive, UnsupportedDocument } from '../archive.js';
import type { Preview, PreviewPart } from '../preview.js';
import { attribute, descendants, element, elements, packagePath, parseXml, textContent } from './xml.js';

type PackageItem = { path: string; mime: string; properties?: string };

const CHAPTER_RESOURCE_ATTRIBUTES = ['src', 'poster', 'background'] as const;
const CHAPTER_HREF_TAGS = new Set(['link', 'image', 'use']);
const EPUB_UTF8_DECODER = new TextDecoder();

function stylesheetReferences(text: string): string[] {
    const urls = Array.from(text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)/giu),
        match => match[1] ?? match[2] ?? match[3] ?? '');
    const imports = Array.from(text.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/giu),
        match => match[1] ?? match[2] ?? '');
    return [...urls, ...imports];
}

/** Select the chapter's local resources. The passive frame rewrites and admits the original markup. */
function collectNodeChapterReferences(node: ReturnType<typeof parseXml>, results: string[]): void {
    for (const name of CHAPTER_RESOURCE_ATTRIBUTES) {
        const value = attribute(node, name);
        if (value) results.push(value);
    }
    if (CHAPTER_HREF_TAGS.has(node.name)) {
        const value = attribute(node, 'href');
        if (value) results.push(value);
    }
    const srcset = attribute(node, 'srcset');
    if (srcset) {
        for (const part of srcset.split(',')) {
            const candidate = part.trim().split(/\s+/u)[0];
            if (candidate !== undefined) results.push(candidate);
        }
    }
    const style = attribute(node, 'style');
    if (style) results.push(...stylesheetReferences(style));
    if (node.name === 'style') results.push(...stylesheetReferences(textContent(node)));
}

function chapterReferences(text: string): string[] {
    const root = parseXml(text);
    const results: string[] = [];
    collectNodeChapterReferences(root, results);
    for (const node of descendants(root)) {
        collectNodeChapterReferences(node, results);
    }
    return results;
}

function navigationLabels(
    path: string,
    markup: string,
    labels: Map<string, string>,
    legacy: boolean,
): void {
    const navigation = parseXml(markup);
    if (legacy) {
        for (const item of descendants(navigation, 'navPoint')) {
            const href = attribute(element(item, 'content'), 'src');
            const title = element(item, 'navLabel');
            const destination = href ? packagePath(path, href) : undefined;
            if (title && destination && !labels.has(destination)) labels.set(destination, textContent(title).trim());
        }
        return;
    }
    const nav = [...descendants(navigation, 'nav')].find(item => attribute(item, 'type')?.split(/\s+/u).includes('toc'));
    if (!nav) return;
    for (const link of descendants(nav, 'a')) {
        const href = attribute(link, 'href');
        const destination = href ? packagePath(path, href) : undefined;
        if (destination && !labels.has(destination)) labels.set(destination, textContent(link).trim());
    }
}

export async function previewEpub(archive: DocumentArchive, signal?: AbortSignal): Promise<Preview> {
    const metadataBudget = createDecodedBudget();
    const container = parseXml(await archive.text('META-INF/container.xml', metadataBudget, signal));
    const packageFile = attribute([...descendants(container, 'rootfile')][0], 'full-path');
    if (!packageFile) throw new UnsupportedDocument();
    const book = parseXml(await archive.text(packageFile, metadataBudget, signal));
    const manifestNode = element(book, 'manifest');
    const spine = element(book, 'spine');
    if (!manifestNode || !spine) throw new UnsupportedDocument();

    const manifest = new Map<string, PackageItem>();
    for (const entry of elements(manifestNode, 'item')) {
        const id = attribute(entry, 'id');
        const href = attribute(entry, 'href');
        const mime = attribute(entry, 'media-type');
        const path = href ? packagePath(packageFile, href) : undefined;
        if (id && path && mime) manifest.set(id, { path, mime, properties: attribute(entry, 'properties') });
    }

    const labels = new Map<string, string>();
    const nav = [...manifest.values()].find(item => item.properties?.split(/\s+/u).includes('nav'));
    const legacy = manifest.get(attribute(spine, 'toc') ?? '');
    const toc = nav ?? legacy;
    if (toc && archive.find(toc.path)) {
        navigationLabels(toc.path, await archive.text(toc.path, metadataBudget, signal), labels, toc === legacy);
    }
    const byId = new Map<string, PackageItem>();
    const parts: PreviewPart[] = [];
    for (const item of elements(spine, 'itemref')) {
        const resource = manifest.get(attribute(item, 'idref') ?? '');
        if (!resource) continue;
        const id = String(parts.length);
        const label = labels.get(resource.path) || resource.path.split('/').at(-1)
            || { kind: 'chapter' as const, number: parts.length + 1 };
        parts.push({ id, label });
        byId.set(id, resource);
    }
    const manifestByPath = new Map([...manifest.values()].map(item => [item.path, item]));
    return {
        parts,
        async select(id, selectedSignal) {
            const current = byId.get(id);
            if (!current || !['application/xhtml+xml', 'text/html'].includes(current.mime)) {
                return { kind: 'unsupported' };
            }
            try {
                const budget = createDecodedBudget();
                const files: ArtifactHtmlBundleV1['files'] = Object.create(null);
                const queue = [current];
                const queued = new Set([current.path]);
                for (const item of queue) {
                    const entry = archive.find(item.path);
                    if (!entry || entry.kind !== 'file') return { kind: 'unsupported' };
                    const read = await archive.read(entry, budget, selectedSignal);
                    if (read.truncated) return { kind: 'unsupported', truncated: true };
                    files[item.path] = {
                        mime: item.path === current.path ? 'text/html' : item.mime,
                        contentBase64: encodeBase64(read.bytes, 'base64'),
                    };
                    const references = item.path === current.path ? chapterReferences(EPUB_UTF8_DECODER.decode(read.bytes))
                        : item.mime === 'text/css' ? stylesheetReferences(EPUB_UTF8_DECODER.decode(read.bytes)) : [];
                    for (const href of references) {
                        if (!href || href.startsWith('#')) continue;
                        const path = packagePath(item.path, href);
                        const requested = path === undefined ? undefined : manifestByPath.get(path);
                        if (!requested || queued.has(requested.path)) continue;
                        queued.add(requested.path);
                        queue.push(requested);
                    }
                }
                return { kind: 'document', bundle: {
                    v: 1, entrypoint: current.path, files, requestedCapabilities: { network: 'none' },
                } };
            } catch {
                return { kind: 'unsupported' };
            }
        },
    };
}
