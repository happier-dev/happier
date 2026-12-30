export const DEPLOYMENT_PAGE_FILE_HTTP_PATH_V1 = '/v1/deployments/environments/:environmentId/versions/files/:filename';

const [fileRoutePrefix, fileRouteTail] = DEPLOYMENT_PAGE_FILE_HTTP_PATH_V1.split(':environmentId') as [string, string];
const fileRouteSeparator = fileRouteTail.replace(':filename', '');
const fileRouteInText = new RegExp(
    `${fileRoutePrefix}[^/\\s?#"']+${fileRouteSeparator}[^/\\s?#"']+`, 'gu',
);

export function redactDeploymentPageFileRequestPath(text: string): string {
    return text.includes(fileRoutePrefix) ? text.replace(fileRouteInText, DEPLOYMENT_PAGE_FILE_HTTP_PATH_V1) : text;
}

export type DeploymentPageFileScope = { homeUrl: string; environmentId: string };
const fileTypes = {
    'application/json': 'json',
    'text/css': 'css',
    'text/javascript': 'js',
    'image/png': 'png',
    'image/jpeg': 'jpeg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
} as const;
export const deploymentPageFileExtensions = fileTypes;

export function deploymentPageFileContentType(filename: string): keyof typeof fileTypes | undefined {
    const extension = /^[0-9a-f]{64}\.([a-z]+)$/u.exec(filename)?.[1];
    return (Object.keys(fileTypes) as (keyof typeof fileTypes)[]).find(type => fileTypes[type] === extension);
}

export function deploymentPageFileBase({ homeUrl, environmentId }: DeploymentPageFileScope): URL {
    const home = new URL(homeUrl);
    if (!['http:', 'https:'].includes(home.protocol) || home.username || home.password || !validDeploymentPageEnvironmentId(environmentId)) {
        throw new TypeError('Expected an HTTP publisher address and Environment');
    }
    const route = DEPLOYMENT_PAGE_FILE_HTTP_PATH_V1
        .replace(':environmentId', () => encodeURIComponent(environmentId))
        .replace(':filename', '');
    return new URL(home.pathname.replace(/\/+$/u, '') + route, home.origin);
}

export function deploymentPageFileName(address: string, scope: DeploymentPageFileScope): string | undefined {
    const base = deploymentPageFileBase(scope).href;
    if (!address.startsWith(base)) return undefined;
    const filename = address.slice(base.length);
    return deploymentPageFileContentType(filename) ? filename : undefined;
}

export function deploymentPageAssetUrl(address: string, scope: DeploymentPageFileScope, type: keyof typeof fileTypes): string | undefined {
    const filename = deploymentPageFileName(address, scope);
    return filename && deploymentPageFileContentType(filename) === type ? address : undefined;
}

export function deploymentPageEnvironmentFromAnswer(endpoint: string): string | undefined {
    const match = /\/v1\/deployments\/environments\/([^/]+)\/versions\/answer$/u.exec(new URL(endpoint).pathname);
    return match && decodeURIComponent(match[1]!) || undefined;
}

export function validDeploymentPageEnvironmentId(id: string): boolean {
    return id !== '' && id !== '.' && id !== '..' && !/[\u0000-\u001f\u007f]/u.test(id);
}

export const deploymentPageFileHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox',
    'Cache-Control': 'public, no-cache',
};

export type DeploymentPageFileRequest = { environmentId: string; filename: string };
export function deploymentPageFileRequest(path: string): DeploymentPageFileRequest | undefined {
    if (!path.startsWith(fileRoutePrefix)) return undefined;
    const [encodedId, filename, extra] = path.slice(fileRoutePrefix.length).split(fileRouteSeparator);
    if (!encodedId || !filename || extra !== undefined || !deploymentPageFileContentType(filename)) return undefined;
    try {
        const environmentId = decodeURIComponent(encodedId);
        if (encodeURIComponent(environmentId) === encodedId && validDeploymentPageEnvironmentId(environmentId)) {
            return { environmentId, filename };
        }
    } catch { /* malformed encoding */ }
}

export function deploymentPagePublisherFileUrl(scope: DeploymentPageFileScope, filename: string): URL {
    return new URL(filename, deploymentPageFileBase(scope));
}
