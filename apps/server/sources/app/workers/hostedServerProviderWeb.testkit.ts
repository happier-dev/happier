import { expect } from 'vitest';

/** The two providers that rent out whole servers. Only their web address is a stand-in; both answer like their REST documentation. */
export const hostedServerProviders = {
    hetzner: { provider: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' },
        choices: { serverTypeId: 'cx23', imageId: 'debian-12', locationId: 'fsn1', publicNetworking: { ipv4: true, ipv6: false } } },
    digitalocean: { provider: { pluginId: 'happier.machine.digitalocean', localId: 'digitalocean' },
        choices: { regionSlug: 'nyc3', sizeSlug: 's-1vcpu-1gb', imageId: 'debian-12-x64', publicNetworking: { ipv6: false } } },
} as const;
export type HostedServerProviderName = keyof typeof hostedServerProviders;

type FakeServer = { id: number; managedId: string; power: 'on' | 'off'; userData: string };

export function createHostedServerProviderWeb(name: HostedServerProviderName, token: string, options: Readonly<{
    /** The public address a created server gets; undefined while the provider hasn't given it one yet. */
    address?: (server: FakeServer) => string | undefined;
    onPower?: (server: FakeServer) => Promise<void> | void;
    onCreate?: (server: FakeServer) => Promise<void> | void;
}> = {}) {
    const servers = new Map<number, FakeServer>();
    const calls: string[] = [];
    // A power change takes a moment: the first look at it still says it is going on.
    const running = new Map<number, { server: FakeServer; power: 'on' | 'off'; looks: number }>();
    let creates = 0;
    let nextId = 100;
    const state = { loseCreateAnswer: false, refuseStart: false };
    /** Servers whose system ignores a request to shut down. */
    const ignoresShutdown = new Set<number>();
    const refused = () => name === 'hetzner' ? Response.json({ error: { code: 'not_found' } }, { status: 404 })
        : Response.json({ id: 'not_found' }, { status: 404 });
    const facts = (server: FakeServer) => {
        const address = options.address ? options.address(server) : '192.0.2.1';
        return name === 'hetzner'
            ? { id: server.id, name: 'server', status: server.power === 'on' ? 'running' : 'off', labels: { 'happier-managed': server.managedId },
                public_net: { ipv4: address ? { id: server.id + 1000, ip: address } : null, ipv6: null } }
            : { id: server.id, name: 'server', status: server.power === 'on' ? 'active' : 'off', tags: [`happier-${server.managedId}`],
                networks: { v4: address ? [{ type: 'public', ip_address: address }] : [], v6: [] } };
    };
    const act = async (server: FakeServer, power: 'on' | 'off') => {
        const id = nextId++;
        running.set(id, { server, power, looks: 0 });
        return Response.json({ action: action(id) }, { status: 201 });
    };
    const action = (id: number) => {
        const change = running.get(id)!;
        const done = change.server.power === change.power;
        return name === 'hetzner' ? { id, status: done ? 'success' : 'running' }
            : { id, status: done ? 'completed' : 'in-progress', type: change.power === 'on' ? 'power_on' : 'shutdown',
                resource_id: change.server.id, resource_type: 'droplet' };
    };
    const look = async (id: number) => {
        const change = running.get(id);
        if (!change) return refused();
        if (change.looks++ > 0 && change.server.power !== change.power && !(change.power === 'off' && ignoresShutdown.has(change.server.id))) {
            change.server.power = change.power;
            await options.onPower?.(change.server);
        }
        return Response.json({ action: action(id) });
    };
    const fetchStandIn: typeof fetch = async (url, init) => {
        const location = new URL(String(url));
        const method = init?.method ?? 'GET';
        expect(location.origin).toBe(name === 'hetzner' ? 'https://api.hetzner.cloud' : 'https://api.digitalocean.com');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
        const path = location.pathname.replace(/^\/v\d/, '');
        calls.push(`${method} ${path}`);
        const body = init?.body ? JSON.parse(typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body as Uint8Array)) : undefined;
        const kind = name === 'hetzner' ? 'servers' : 'droplets';
        if (path === `/${kind}` && method === 'POST') {
            creates++;
            const server: FakeServer = { id: nextId++, power: 'on', userData: body.user_data,
                managedId: name === 'hetzner' ? body.labels['happier-managed'] : String(body.tags[0]).slice('happier-'.length) };
            servers.set(server.id, server);
            await options.onCreate?.(server);
            if (state.loseCreateAnswer) throw new TypeError('connection reset');
            return Response.json(name === 'hetzner' ? { server: facts(server) } : { droplet: facts(server) }, { status: 201 });
        }
        if (path === `/${kind}` && method === 'GET') {
            const tag = location.searchParams.get('tag_name') ?? location.searchParams.get('label_selector')?.replace('happier-managed=', 'happier-');
            const found = [...servers.values()].filter(server => tag === `happier-${server.managedId}`).map(facts);
            return Response.json(name === 'hetzner' ? { servers: found, meta: { pagination: { next_page: null } } } : { droplets: found, links: {} });
        }
        if (path === '/primary_ips') return Response.json({ primary_ips: [], meta: { pagination: { next_page: null } } });
        const detached = /^\/primary_ips\/(\d+)$/.exec(path);
        if (detached) return method === 'DELETE' ? new Response(null, { status: 204 }) : refused();
        const seen = /^\/(?:servers\/(?:\d+\/)?)?actions\/(\d+)$/.exec(path);
        if (seen) return await look(Number(seen[1]));
        const one = new RegExp(`^/${kind}/(\\d+)(/.*)?$`).exec(path);
        const server = one && servers.get(Number(one[1]));
        if (!one || !server) return refused();
        if (!one[2]) {
            if (method === 'GET') return Response.json(name === 'hetzner' ? { server: facts(server) } : { droplet: facts(server) });
            servers.delete(server.id);
            return name === 'hetzner' ? Response.json({ action: { id: nextId++, status: 'success' } }) : new Response(null, { status: 204 });
        }
        if (one[2] === '/actions' && method === 'GET') return Response.json({ actions: [{ id: 1, status: 'completed', type: 'create',
            resource_id: server.id, resource_type: 'droplet' }], links: {} });
        const wanted = name === 'hetzner' ? one[2].replace('/actions/', '') : body.type;
        if (wanted === 'poweron' || wanted === 'power_on') return state.refuseStart ? Response.json({ error: { code: 'forbidden' } }, { status: 403 }) : await act(server, 'on');
        if (wanted === 'shutdown') return await act(server, 'off');
        throw new Error(`Unexpected ${name} request: ${method} ${path}`);
    };
    return { fetch: fetchStandIn, servers, calls, state, ignoresShutdown, creates: () => creates };
}
