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
        const colon = tag.name.lastIndexOf(':');
        const name = colon >= 0 ? tag.name.slice(colon + 1) : tag.name;
        const node: XmlElement = { name, attributes: tag.attributes, children: [] };
        stack[stack.length - 1]!.children.push(node);
        stack.push(node);
    });
    parser.on('closetag', () => { stack.pop(); });
    const text = (value: string) => { stack[stack.length - 1]!.children.push(value); };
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
    const { children } = node;
    for (let index = 0; index < children.length; index += 1) {
        const child = children[index];
        if (typeof child !== 'string' && child.name === name) return child;
    }
    return undefined;
}

export function attribute(node: XmlElement | undefined, name: string): string | undefined {
    if (!node) return;
    const { attributes } = node;
    if (Object.hasOwn(attributes, name)) return attributes[name];
    const suffixLength = name.length;
    for (const key in attributes) {
        if (
            Object.hasOwn(attributes, key)
            && key.length > suffixLength
            && key.charCodeAt(key.length - suffixLength - 1) === 58
            && key.endsWith(name)
        ) {
            return attributes[key];
        }
    }
    return undefined;
}

export function* descendants(node: XmlElement, name?: string): Generator<XmlElement> {
    const stack: XmlElement[] = [];
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
        const child = node.children[index];
        if (typeof child !== 'string') stack.push(child);
    }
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
    const { children } = node;
    if (children.length === 0) return '';
    if (children.length === 1 && typeof children[0] === 'string') return children[0];
    const parts: string[] = [];
    const stack: (XmlElement | string)[] = [];
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]!);
    while (stack.length > 0) {
        const child = stack.pop()!;
        if (typeof child === 'string') parts.push(child);
        else {
            for (let index = child.children.length - 1; index >= 0; index -= 1) stack.push(child.children[index]!);
        }
    }
    return parts.join('');
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
};

const HTML_ESCAPE_PATTERN = /[&<>"']/gu;

export function escapeHtml(value: string): string {
    return value.replace(HTML_ESCAPE_PATTERN, character => HTML_ESCAPES[character]!);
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
