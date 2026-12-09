import { assertHostedMcpServerRegistration } from './validation';

const MCP_SENSITIVE_REGISTRATION_KEYS = new Set([
    'auth',
    'authorization',
    'credential',
    'credentials',
    'proxyauthorization',
    'apikey',
    'key',
    'token',
    'accesstoken',
    'refreshtoken',
    'githubtoken',
    'clientsecret',
    'pat',
    'password',
    'privatekey',
    'secret',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeMcpRegistrationKey(key: string): string {
    return key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

function isSensitiveMcpRegistrationKey(key: string): boolean {
    const normalized = normalizeMcpRegistrationKey(key);
    return MCP_SENSITIVE_REGISTRATION_KEYS.has(normalized)
        || normalized.endsWith('token')
        || normalized.endsWith('apikey')
        || normalized.endsWith('secret');
}

const BEARER_SECRET_RE = /\bbearer\s+\S+/i;

function normalizeMcpArgFlag(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed.startsWith('-')) {
        return null;
    }
    const eqIndex = trimmed.indexOf('=');
    const flagText = (eqIndex >= 0 ? trimmed.slice(0, eqIndex) : trimmed).replace(/^-+/, '');
    const normalized = normalizeMcpRegistrationKey(flagText);
    return normalized.length > 0 ? normalized : null;
}

function isSensitiveMcpArgFlag(value: string): boolean {
    const normalized = normalizeMcpArgFlag(value);
    return normalized !== null && isSensitiveMcpRegistrationKey(normalized);
}

function assertMcpRuntimeRegistrationStringSecretFree(value: string, path: readonly string[]): void {
    if (BEARER_SECRET_RE.test(value) || isSensitiveMcpArgFlag(value)) {
        throw new Error(`MCP runtime registration contains raw secret material at '${path.join('.') || '<root>'}'`);
    }
}

function walkMcpRuntimeRegistrationSecretFree(value: unknown, path: string[]): void {
    if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index += 1) {
            path.push(String(index));
            walkMcpRuntimeRegistrationSecretFree(value[index], path);
            path.pop();
        }
        return;
    }
    if (!isRecord(value)) {
        if (typeof value === 'string') {
            assertMcpRuntimeRegistrationStringSecretFree(value, path);
        }
        return;
    }
    for (const key in value) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
        const child = value[key];
        if (typeof child === 'function') {
            continue;
        }
        path.push(key);
        if (isSensitiveMcpRegistrationKey(key)) {
            throw new Error(`MCP runtime registration contains raw secret material at '${path.join('.')}'`);
        }
        walkMcpRuntimeRegistrationSecretFree(child, path);
        path.pop();
    }
}

export function assertMcpRuntimeRegistrationSecretFree(value: unknown, path: readonly string[] = []): void {
    walkMcpRuntimeRegistrationSecretFree(value, path.length === 0 ? [] : [...path]);
}

export function assertMcpRuntimeServerRegistrationSafe(
    value: unknown,
    options?: import('./validation').HostedMcpServerRegistrationValidationOptions,
): void {
    assertMcpRuntimeRegistrationSecretFree(value);
    assertHostedMcpServerRegistration(value, options);
}
