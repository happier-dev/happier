import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createGlobalFetchRuntime } from '@/plugins/runtime/fetch/globalFetchRuntime';
import { createPluginHttpService } from '@/plugins/runtime/fetch/service';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';
import { createUnavailablePluginServices } from '../../invocation/services/unavailable';

export type SecretServerRequest = Readonly<{ method: string; path: string; query: URLSearchParams;
    headers: Readonly<Record<string, string | string[] | undefined>>;
    /** Untyped JSON from the wire; each stand-in checks the fields it cares about. */
    body: any }>;
export type SecretServerReply = Readonly<{ status: number; body?: unknown; headers?: Readonly<Record<string, string>> }>;

/** A stand-in for the remote secrets server only; the plugin reaches it over real HTTP. */
export async function startSecretServer(reply: (request: SecretServerRequest) => SecretServerReply) {
    const requests: SecretServerRequest[] = [];
    const server = createServer((incoming, outgoing) => {
        const chunks: Buffer[] = [];
        incoming.on('data', chunk => chunks.push(chunk));
        incoming.on('end', () => {
            const url = new URL(incoming.url!, 'http://server');
            const text = Buffer.concat(chunks).toString();
            const request = { method: incoming.method!, path: url.pathname, query: url.searchParams, headers: incoming.headers,
                body: text ? JSON.parse(text) : undefined };
            requests.push(request);
            const { status, body, headers } = reply(request);
            outgoing.writeHead(status, { 'content-type': 'application/json', ...headers });
            outgoing.end(body === undefined ? undefined : JSON.stringify(body));
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return { requests, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        stop: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

type Plugin = Extract<Parameters<typeof createSecretSourceHostFixture>[0], { plugin: unknown }>['plugin'];

/** What the person saved for a setting, or the error the host gives when it can't be read. */
export type SavedSetting = string | Error | undefined;

/** The real plugin, registration and HTTP transport, with the person's saved plugin settings. */
export async function createRemoteSecretSource(plugin: Plugin, saved: Readonly<Record<string, SavedSetting>>) {
    const unavailable = createUnavailablePluginServices();
    const fields = (plugin.manifest.contributes.settings ?? []).flatMap(section => section.fields) as readonly Readonly<{ id: string; secret?: boolean }>[];
    const read = (id: string, secret: boolean) => {
        if (!fields.some(field => field.id === id && (field.secret === true) === secret)) throw new Error(`Undeclared setting ${id}`);
        const value = saved[id];
        if (value instanceof Error) throw value;
        return value;
    };
    const settings = { forScope: () => ({ get: async (id: string) => read(id, false) ?? null }) };
    const secrets = { ...unavailable.secrets, async get(id: string, options?: { sourceKind?: 'inline' }) {
        const value = read(id, true);
        // A sign-in that is itself a vault link would call this source again.
        if (options?.sourceKind !== 'inline') throw new Error('The sign-in must be an inline Saved Secret');
        if (value === undefined) throw new PluginError({ code: 'plugin_secret_missing', message: `Plugin secret '${id}' is not configured` });
        return value;
    } };
    // Only the members a secret source uses are filled in.
    const services = { ...unavailable, settings, secrets,
        http: createPluginHttpService({ adapter: createGlobalFetchRuntime() }) } as unknown as PluginInvocationContext['services'];
    return createSecretSourceHostFixture({ plugin, services });
}
