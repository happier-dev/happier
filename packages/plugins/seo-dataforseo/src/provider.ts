import { PluginError } from '@happier-dev/plugin-sdk';
import { z } from 'zod/v4-mini';

export const DATAFORSEO_ORIGIN = 'https://api.dataforseo.com';
export const DATAFORSEO_ACCOUNT = 'dataforseo';
export const DATAFORSEO_PURPOSE = 'dataforseo-read';
export const DATAFORSEO_AUDIT_PURPOSE = 'dataforseo-audit';
export const DATAFORSEO_NETWORK = 'dataforseo-api';

export function basicAuthorization(login: string, password: string): string {
    const bytes = new TextEncoder().encode(`${login}:${password}`);
    return `Basic ${btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))}`;
}

export function checkDataForSeoStatus(status: number) {
    const code = [401, 40100].includes(status) ? 'reconnect_required'
        : [402, 40200, 40210].includes(status) ? 'insufficient_balance'
        : [429, 40202, 40209].includes(status) ? 'rate_limited'
        : 'provider_unavailable';
    throw new PluginError({ code });
}

const taskSchema = z.object({ status_code: z.number(), result: z.nullable(z.array(z.unknown())) });
const envelopeSchema = z.object({ status_code: z.number(), tasks: z.optional(z.nullable(z.array(z.unknown()))) });

export function decodeDataForSeoResponse(response: { status: number; body: Uint8Array }): unknown[] {
    if (response.status < 200 || response.status >= 300) checkDataForSeoStatus(response.status);
    let json: unknown;
    try {
        json = JSON.parse(new TextDecoder().decode(response.body));
    } catch {
        throw new PluginError({ code: 'invalid_provider_response' });
    }
    const envelope = envelopeSchema.safeParse(json);
    if (!envelope.success) throw new PluginError({ code: 'invalid_provider_response' });
    if (envelope.data.status_code !== 20000) checkDataForSeoStatus(envelope.data.status_code);
    const parsedTask = taskSchema.safeParse(envelope.data.tasks?.[0]);
    if (!parsedTask.success) throw new PluginError({ code: 'invalid_provider_response' });
    const task = parsedTask.data;
    if (task.status_code === 40102) return [];
    if (task.status_code !== 20000 && task.status_code !== 40106) checkDataForSeoStatus(task.status_code);
    return task.result ?? [];
}
