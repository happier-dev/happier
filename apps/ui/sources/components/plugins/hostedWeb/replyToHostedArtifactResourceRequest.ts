import {
    ARTIFACT_HTML_RESOURCE_RESULT_V1,
    readArtifactHtmlResourceRequestV1,
    type ArtifactHtmlResourceResponseV1,
} from '@happier-dev/protocol/artifacts/artifactHtmlResourceWireV1';

import type { BrowserFrameMessageReceipt } from '@/components/browser/frame/types';
import type { PluginBrowserHostedWebArtifactHandle } from '@/sync/domains/plugins/availability/hostedWebArtifactLease';

export function replyToHostedArtifactResourceRequest(
    data: unknown,
    receipt: BrowserFrameMessageReceipt,
    readResource: (path: string) => Promise<
        Readonly<{ kind: 'available'; bytes: Uint8Array }> | Readonly<{ kind: 'unavailable'; code: string }>
    >,
): boolean {
    const reply = receipt.replyOnDocumentPort;
    const request = reply ? readArtifactHtmlResourceRequestV1(data) : null;
    if (!reply || !request) return false;
    const result = { kind: ARTIFACT_HTML_RESOURCE_RESULT_V1, id: request.id } as const;
    void readResource(request.path).then(read => {
        if (read.kind === 'unavailable') {
            reply({ ...result, code: read.code } satisfies ArtifactHtmlResourceResponseV1, []);
            return;
        }
        const view = read.bytes;
        const bytes = view.buffer instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
            ? view.buffer : new Uint8Array(view).buffer;
        reply({ ...result, bytes } satisfies ArtifactHtmlResourceResponseV1, [bytes]);
    }, () => {
        reply({ ...result, code: 'artifact_source_unavailable' } satisfies ArtifactHtmlResourceResponseV1, []);
    });
    return true;
}

export type HostedArtifactRuntimeResources = Pick<PluginBrowserHostedWebArtifactHandle, 'deferredResources' | 'readResource'>;
