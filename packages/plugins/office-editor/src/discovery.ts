import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { SaxesParser } from 'saxes';
import type { OfficeEditorFormat } from './connection.js';

type DiscoveryKey = Readonly<{ modulus: string; exponent: string }>;
export type CollaboraProof = Readonly<{ current: DiscoveryKey; previous: DiscoveryKey }>;
export const COLLABORA_DISCOVERY_HOST_MISMATCH = 'office_editor_discovery_host_mismatch';

export function hasCollaboraEditorOrigin(url: URL, origin: string): boolean {
    return url.origin === origin && !url.username && !url.password;
}

export function collaboraDiscoveryUrl(server: URL): string {
    const url = new URL(server);
    url.pathname = url.pathname.replace(/\/$/u, '') + '/hosting/discovery';
    return url.href;
}

export function readCollaboraDiscovery(xml: string, server: URL, format: OfficeEditorFormat) {
    const parser = new SaxesParser();
    const stack: string[] = [];
    let editorUrl: string | undefined;
    let proof: CollaboraProof | undefined;
    let foreignEditor = false;
    const invalid = () => new PluginError({ code: 'office_editor_discovery_unavailable' });
    parser.on('doctype', () => { throw invalid(); });
    parser.on('error', () => { throw invalid(); });
    parser.on('opentag', ({ name, attributes }) => {
        stack.push(name);
        if (stack.length === 1 && name !== 'wopi-discovery') throw invalid();
        if (stack.join('/') === 'wopi-discovery/proof-key'
            && attributes.modulus && attributes.exponent && attributes.oldmodulus && attributes.oldexponent) {
            proof = {
                current: { modulus: attributes.modulus, exponent: attributes.exponent },
                previous: { modulus: attributes.oldmodulus, exponent: attributes.oldexponent },
            };
        }
        if (stack.join('/') === 'wopi-discovery/net-zone/app/action' && attributes.name === 'edit' && attributes.ext === format) {
            let url: URL;
            try { url = new URL(attributes.urlsrc ?? '', server); } catch { return; }
            if (!url.pathname.endsWith('/cool.html')) return;
            if (hasCollaboraEditorOrigin(url, server.origin)) {
                editorUrl ??= url.href;
            } else {
                foreignEditor = true;
            }
        }
    });
    parser.on('closetag', () => { stack.pop(); });
    parser.write(xml).close();
    if (!editorUrl) throw new PluginError({ code: foreignEditor ? COLLABORA_DISCOVERY_HOST_MISMATCH : 'office_editor_discovery_format_unavailable' });
    if (!proof) throw new PluginError({ code: 'office_editor_discovery_proof_missing' });
    return { kind: 'collabora' as const, editorUrl, proof };
}
