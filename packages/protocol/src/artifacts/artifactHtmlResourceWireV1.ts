export const ARTIFACT_HTML_RESOURCE_TRANSPORT_V1 = '__HAPPIER_HTML_BUNDLE_RESOURCE_TRANSPORT_V1__';
export const ARTIFACT_HTML_RESOURCE_READ_V1 = 'artifact-html-resource-read-v1';
export const ARTIFACT_HTML_RESOURCE_RESULT_V1 = 'artifact-html-resource-result-v1';

export type ArtifactHtmlResourceRequestV1 = Readonly<{
    kind: typeof ARTIFACT_HTML_RESOURCE_READ_V1;
    id: number;
    path: string;
}>;

export type ArtifactHtmlResourceResponseV1 = Readonly<{
    kind: typeof ARTIFACT_HTML_RESOURCE_RESULT_V1;
    id: number;
}> & (Readonly<{ bytes: ArrayBuffer }> | Readonly<{ code: string }>);

export type ArtifactHtmlResourceTransportV1 = Readonly<{
    connect(send: (message: ArtifactHtmlResourceRequestV1) => void): void;
    receive(data: unknown): boolean;
    disconnect(): void;
}>;

export function readArtifactHtmlResourceRequestV1(value: unknown): ArtifactHtmlResourceRequestV1 | null {
    if (typeof value !== 'object' || value === null
        || Reflect.get(value, 'kind') !== ARTIFACT_HTML_RESOURCE_READ_V1) return null;
    const id: unknown = Reflect.get(value, 'id');
    const path: unknown = Reflect.get(value, 'path');
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && typeof path === 'string'
        ? { kind: ARTIFACT_HTML_RESOURCE_READ_V1, id, path } : null;
}
