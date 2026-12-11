import { PluginError } from '@happier-dev/plugin-sdk';

export const DATAFORSEO_ORIGIN = 'https://api.dataforseo.com';
export const DATAFORSEO_ACCOUNT = 'dataforseo';
export const DATAFORSEO_PURPOSE = 'dataforseo-read';
export const DATAFORSEO_NETWORK = 'dataforseo-api';
const DATAFORSEO_UTF8_ENCODER = new TextEncoder();
const DATAFORSEO_UTF8_DECODER = new TextDecoder();

export function basicAuthorization(login: string, password: string): string {
    const bytes = DATAFORSEO_UTF8_ENCODER.encode(`${login}:${password}`);
    return `Basic ${btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))}`;
}

export function checkDataForSeoStatus(status: number) {
    const code = status === 401 || status === 40100 ? 'reconnect_required'
        : status === 402 || status === 40200 || status === 40210 ? 'insufficient_balance'
        : status === 429 || status === 40202 || status === 40209 ? 'rate_limited'
        : 'provider_unavailable';
    throw new PluginError({ code });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEnvelope(value: unknown): Readonly<{ status_code: number; tasks?: unknown[] | null }> | null {
    if (!isPlainRecord(value)) return null;
    if (typeof value.status_code !== 'number' || !Number.isFinite(value.status_code)) return null;
    if (value.tasks !== undefined && value.tasks !== null && !Array.isArray(value.tasks)) return null;
    return { status_code: value.status_code, tasks: value.tasks as unknown[] | null | undefined };
}

function parseTask(value: unknown): Readonly<{ status_code: number; result: unknown[] | null }> | null {
    if (!isPlainRecord(value)) return null;
    if (typeof value.status_code !== 'number' || !Number.isFinite(value.status_code)) return null;
    if (value.result !== null && !Array.isArray(value.result)) return null;
    return { status_code: value.status_code, result: value.result as unknown[] | null };
}

export function decodeDataForSeoResponse(response: { status: number; body: Uint8Array }): unknown[] {
    if (response.status < 200 || response.status >= 300) checkDataForSeoStatus(response.status);
    let json: unknown;
    try {
        json = JSON.parse(DATAFORSEO_UTF8_DECODER.decode(response.body));
    } catch {
        throw new PluginError({ code: 'invalid_provider_response' });
    }
    const envelope = parseEnvelope(json);
    if (!envelope) throw new PluginError({ code: 'invalid_provider_response' });
    if (envelope.status_code !== 20000) checkDataForSeoStatus(envelope.status_code);
    const task = parseTask(envelope.tasks?.[0]);
    if (!task) throw new PluginError({ code: 'invalid_provider_response' });
    if (task.status_code === 40102) return [];
    if (task.status_code !== 20000 && task.status_code !== 40106) checkDataForSeoStatus(task.status_code);
    return task.result ?? [];
}
