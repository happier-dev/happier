import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { SaxesParser } from 'saxes';
import type { OfficeEditorFormat } from './connection.js';

type DiscoveryKey = Readonly<{ modulus: string; exponent: string }>;
export type CollaboraProof = Readonly<{ current: DiscoveryKey; previous: DiscoveryKey }>;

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
    const invalid = () => new PluginError({ code: 'office_editor_discovery_unavailable' });
    parser.on('doctype', () => { throw invalid(); });
    parser.on('error', () => { throw invalid(); });
    parser.on('opentag', ({ name, attributes }) => {
        stack.push(name);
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
            if (url.origin === server.origin && !url.username && !url.password && url.pathname.endsWith('/cool.html')) {
                editorUrl ??= url.href;
            }
        }
    });
    parser.on('closetag', () => { stack.pop(); });
    parser.write(xml).close();
    if (!editorUrl || !proof) throw invalid();
    return { kind: 'collabora' as const, editorUrl, proof };
}
