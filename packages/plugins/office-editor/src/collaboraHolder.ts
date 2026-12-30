import { randomBytes } from 'node:crypto';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { collaboraLaunch, createCollaboraAdapter } from './collabora.js';
import { readServerBase, type OfficeEditorFormat } from './connection.js';
import { collaboraDiscoveryUrl, readCollaboraDiscovery } from './discovery.js';
import { startDocumentHolder, type DocumentAdmission } from './documentHolder.js';

type CollaboraAdmission = DocumentAdmission & Readonly<{
    review: Readonly<{
        server: string;
        format: OfficeEditorFormat;
        title: string;
        requester: Readonly<{ id: string; name: string }>;
        ownerId: string;
        parentOrigin: string;
    }>;
    requestDiscovery?: typeof fetch;
}>;

/** Runs on the document's computer with the requester and guarded writer supplied by its admission owner. */
export async function startCollaboraHolder(input: CollaboraAdmission) {
    input.lifetime.throwIfAborted();
    const vendor = readServerBase(input.review.server);
    if (!vendor || vendor.origin === input.review.parentOrigin) throw new PluginError({ code: 'office_editor_connection_unavailable' });
    const { editorUrl, proof } = await (async () => {
        try {
            const discovery = await (input.requestDiscovery ?? fetch)(collaboraDiscoveryUrl(vendor), {
                redirect: 'error', signal: input.lifetime,
            });
            if (!discovery.ok) throw new PluginError({ code: 'office_editor_connection_unavailable' });
            return readCollaboraDiscovery(await discovery.text(), vendor, input.review.format);
        } catch {
            input.lifetime.throwIfAborted();
            throw new PluginError({ code: 'office_editor_connection_unavailable' });
        }
    })();
    return startDocumentHolder(input, ({ routeUrl, documentId, expiresAt, document, signal }) => {
        const wopiSource = new URL(routeUrl.pathname.replace(/\/$/u, '') + '/wopi/files/' + documentId, routeUrl.origin).href;
        const accessToken = randomBytes(32).toString('base64url');
        const launch = collaboraLaunch({ editorUrl, serverOrigin: vendor.origin, wopiSource, accessToken, expiresAt });
        if (!launch) throw new PluginError({ code: 'office_editor_connection_unavailable' });
        const handle = createCollaboraAdapter({ document, wopiSource, accessToken, proof, signal,
            title: input.review.title, ownerId: input.review.ownerId, user: input.review.requester,
            postMessageOrigin: input.review.parentOrigin },
        (response, terminal) => ({ response, terminal }));
        return { launch, handle };
    });
}
