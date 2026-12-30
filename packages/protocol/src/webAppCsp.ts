import { sha256 } from '@noble/hashes/sha2.js';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';

import { encodeBase64 } from './crypto/base64.js';

export const WEB_APP_SANDBOX_PATH = '/mcp-app-sandbox.html';
export const WEB_APP_DOCUMENT_EDITOR_START_PATH = '/document-editor-start.html';
export const WEB_APP_GITHUB_APP_START_PATH = '/github-app-start.html';
export const WEB_APP_EMBED_PATH_PREFIX = '/embed/';

/** Hash the browser-parsed bodies in trusted exported HTML, never guest content. */
function inlineScriptHashes(html: string): string[] {
    const hashes = new Set<string>();
    const visit = (node: DefaultTreeAdapterTypes.ParentNode): void => {
        for (const child of node.childNodes) {
            if (!('tagName' in child)) continue;
            if (child.tagName === 'script' && !child.attrs.some(attr => attr.name === 'src')) {
                const body = child.childNodes.map(part => 'value' in part ? part.value : '').join('');
                hashes.add(`'sha256-${encodeBase64(sha256(new TextEncoder().encode(body)))}'`);
            }
            visit(child);
        }
    };
    visit(parse(html));
    return [...hashes];
}

export interface WebAppContentSecurityPolicy {
    enforced: string;
    reportOnly?: string;
}

function onlyInlineScripts(html: string): string {
    const scripts = inlineScriptHashes(html);
    return `default-src 'none'; script-src ${scripts.length > 0 ? scripts.join(' ') : "'none'"}`;
}

// These origin-root documents own their response policy, even under a prefixed App.
const standalonePolicies: ReadonlyMap<string, (html: string) => string> = new Map<string, (html: string) => string>([
    [WEB_APP_SANDBOX_PATH, () => "frame-ancestors 'self'"],
    [WEB_APP_DOCUMENT_EDITOR_START_PATH, html => `${onlyInlineScripts(html)}; form-action https:; frame-ancestors 'self'; base-uri 'none'`],
    [WEB_APP_GITHUB_APP_START_PATH, html => `${onlyInlineScripts(html)}; form-action https://github.com; frame-ancestors 'none'; base-uri 'none'`],
]);

export const WEB_APP_STANDALONE_DOCUMENT_PATHS = Object.freeze([...standalonePolicies.keys()]);

/** One policy owner for Home, exported nginx and the desktop projection. */
export function buildWebAppContentSecurityPolicy(input: {
    html: string;
    pathname: string;
    documentPathname?: string;
}): WebAppContentSecurityPolicy {
    const standalone = input.documentPathname && standalonePolicies.get(input.documentPathname);
    if (standalone) return { enforced: standalone(input.html) };
    const hashes = inlineScriptHashes(input.html);
    // Verified CommonJS modules execute as blobs; browser runtimes also compile WASM.
    const scripts = ["'self'", 'blob:', "'wasm-unsafe-eval'", ...hashes].join(' ');
    // React Native Web/Unistyles require inline styles, separately from script permission.
    // User-selected Homes include arbitrary Internet, LAN and local HTTP/WebSocket origins.
    const safePolicy = "object-src 'none'; base-uri 'self'; form-action 'self'";
    const scriptDirective = `script-src ${scripts}`;
    const policy = `default-src 'self'; ${scriptDirective}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; media-src 'self' data: blob: https: http:; worker-src 'self' blob:; connect-src 'self' https: wss: http: ws:; frame-src 'self' https: http: blob: data:; ${safePolicy}`;
    // Preserve the original URL's embed boundary across static/SPA rewrites.
    const framing = input.pathname.startsWith(WEB_APP_EMBED_PATH_PREFIX) ? '' : "; frame-ancestors 'none'";
    return { enforced: `${safePolicy}${framing}; ${scriptDirective}`, reportOnly: policy + framing };
}
