import { SaxesParser } from 'saxes';
import { UnsupportedDocument } from '../archive.js';

export type XmlElement = {
    name: string;
    attributes: Record<string, string>;
    children: (XmlElement | string)[];
};

export function parseXml(xml: string): XmlElement {
    const root: XmlElement = { name: '', attributes: {}, children: [] };
    const stack = [root];
    const parser = new SaxesParser();
    parser.on('opentag', tag => {
        const node: XmlElement = { name: tag.name.split(':').at(-1)!, attributes: tag.attributes, children: [] };
        stack.at(-1)!.children.push(node);
        stack.push(node);
    });
    parser.on('closetag', () => { stack.pop(); });
    const text = (value: string) => { stack.at(-1)!.children.push(value); };
    parser.on('text', text);
    parser.on('cdata', text);
    parser.write(xml).close();
    const document = root.children.find((child): child is XmlElement => typeof child !== 'string');
    if (!document) throw new UnsupportedDocument();
    return document;
}

export function elements(node: XmlElement, name?: string): XmlElement[] {
    return node.children.filter((child): child is XmlElement =>
        typeof child !== 'string' && (name === undefined || child.name === name));
}

export function element(node: XmlElement, name: string): XmlElement | undefined {
    return elements(node, name)[0];
}

export function attribute(node: XmlElement | undefined, name: string): string | undefined {
    if (!node) return;
    if (Object.hasOwn(node.attributes, name)) return node.attributes[name];
    const qualified = Object.keys(node.attributes).find(key => key.endsWith(':' + name));
    if (qualified !== undefined) return node.attributes[qualified];
}

export function* descendants(node: XmlElement, name?: string): Generator<XmlElement> {
    const stack = [...elements(node)].reverse();
    while (stack.length > 0) {
        const child = stack.pop()!;
        if (name === undefined || child.name === name) yield child;
        for (let index = child.children.length - 1; index >= 0; index -= 1) {
            const nested = child.children[index];
            if (typeof nested !== 'string') stack.push(nested);
        }
    }
}

export function textContent(node: XmlElement): string {
    const parts: string[] = [];
    const stack = [...node.children].reverse();
    while (stack.length > 0) {
        const child = stack.pop()!;
        if (typeof child === 'string') parts.push(child);
        else {
            for (let index = child.children.length - 1; index >= 0; index -= 1) stack.push(child.children[index]);
        }
    }
    return parts.join('');
}

export function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/gu, character =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

const archiveOrigin = 'https://document.invalid';

/** Resolve a container reference to its virtual member. No host paths or requests. */
export function packagePath(from: string, href: string): string | undefined {
    try {
        const url = new URL(href, `${archiveOrigin}/${from.split('/').map(encodeURIComponent).join('/')}`);
        if (url.origin === archiveOrigin) return decodeURIComponent(url.pathname.slice(1));
    } catch {
        return undefined;
    }
}
