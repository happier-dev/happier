import { randomBytes } from 'node:crypto';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { collaboraLaunch, createCollaboraAdapter } from './collabora.js';
import { readOfficeEditorDestination, type OfficeEditorFormat } from './connection.js';
import { COLLABORA_DISCOVERY_HOST_MISMATCH, collaboraDiscoveryUrl, readCollaboraDiscovery } from './discovery.js';
import { startDocumentHolder, type DocumentAdmission } from './documentHolder.js';

type CollaboraAdmission = DocumentAdmission & Readonly<{
    review: Readonly<{
        server: string;
        format: OfficeEditorFormat;
        title: string;
        requester: Readonly<{ id: string; name: string }>;
        ownerId: string;
        parentOrigin: string;
        canDownload?: boolean;
    }>;
    requestDiscovery?: typeof fetch;
}>;

/** Runs on the document's computer with the requester and guarded writer supplied by its admission owner. */
export async function startCollaboraHolder(input: CollaboraAdmission) {
    input.lifetime.throwIfAborted();
    const destination = readOfficeEditorDestination(input.review.server, input.review.parentOrigin);
    if ('code' in destination) throw new PluginError({ code: destination.code });
    const vendor = destination.server;
    let response: Response;
    let xml: string;
    try {
        response = await (input.requestDiscovery ?? fetch)(collaboraDiscoveryUrl(vendor), {
            redirect: 'error', signal: input.lifetime,
        });
        xml = response.ok ? await response.text() : '';
    } catch {
        input.lifetime.throwIfAborted();
        throw new PluginError({ code: 'office_editor_discovery_unreachable' });
    }
    if (!response.ok) throw new PluginError({ code: 'office_editor_discovery_http_error' });
    const { editorUrl, proof } = readCollaboraDiscovery(xml, vendor, input.review.format);
    return startDocumentHolder(input, ({ routeUrl, documentId, expiresAt, document, signal }) => {
        const wopiSource = new URL(routeUrl.pathname.replace(/\/$/u, '') + '/wopi/files/' + documentId, routeUrl.origin).href;
        const accessToken = randomBytes(32).toString('base64url');
        const launch = collaboraLaunch({ editorUrl, serverOrigin: vendor.origin, wopiSource, accessToken, expiresAt });
        if (!launch) throw new PluginError({ code: COLLABORA_DISCOVERY_HOST_MISMATCH });
        const handle = createCollaboraAdapter({ document, wopiSource, accessToken, proof, signal,
            title: input.review.title, ownerId: input.review.ownerId, user: input.review.requester, canDownload: input.review.canDownload,
            postMessageOrigin: input.review.parentOrigin },
        (response, terminal) => ({ response, terminal }));
        return { launch, handle };
    });
}
