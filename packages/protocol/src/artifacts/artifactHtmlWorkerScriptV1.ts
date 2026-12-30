export const ARTIFACT_HTML_WORKER_MODULE_URL_NAME_V1 = '__happierHostedWorkerModuleUrl';
export const ARTIFACT_HTML_WORKER_MODULE_URL_BANNER_V1 = `const ${ARTIFACT_HTML_WORKER_MODULE_URL_NAME_V1} = import.meta.url;`;

/** Use the verified worker's bundle URL when its generated script runs as a classic Blob. */
export function artifactHtmlClassicWorkerPartsV1(script: ArrayBuffer, url: string): BlobPart[] {
    const bytes = new Uint8Array(script);
    const banner = ARTIFACT_HTML_WORKER_MODULE_URL_BANNER_V1;
    if (new TextDecoder().decode(bytes.subarray(0, banner.length)) !== banner) return [script];
    return [banner.replace('import.meta.url', JSON.stringify(url)), bytes.subarray(banner.length)];
}
