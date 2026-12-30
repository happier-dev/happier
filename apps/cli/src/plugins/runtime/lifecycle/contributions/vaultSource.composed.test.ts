import { PluginError } from '@happier-dev/plugin-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { VAULT_PLUGIN } from '../../../../../../../packages/plugins/vault/src/manifest';
import { createRemoteSecretSource, startSecretServer, type SavedSetting, type SecretServerReply, type SecretServerRequest } from './secretSourceServer.testkit';

const TOKEN = 'private-vault-token';
const denied: SecretServerReply = { status: 403, body: { errors: ['1 error occurred:\n\t* permission denied\n\n'] } };
const missing: SecretServerReply = { status: 404, body: { errors: [] } };

/** The parts of Vault's KV engines this source uses, with the replies a real server gives. */
function kvServer(options: Readonly<{ secrets: Record<string, Record<string, unknown>>; unlistable?: string }>) {
    const mounts: Record<string, { type: string; options: { version: string } | null }> = {
        'secret/': { type: 'kv', options: { version: '2' } }, 'team/kv/': { type: 'kv', options: { version: '2' } },
        'old/': { type: 'kv', options: { version: '1' } }, 'cubbyhole/': { type: 'cubbyhole', options: null },
    };
    return (request: SecretServerRequest): SecretServerReply => {
        if (request.headers['x-vault-token'] !== TOKEN) {
            return { status: 403, body: { errors: ['2 errors occurred:\n\t* permission denied\n\t* invalid token\n\n'] } };
        }
        const path = decodeURIComponent(request.path.replace(/^\/v1\//, ''));
        if (path === 'auth/token/lookup-self') return { status: 200, body: { data: { id: TOKEN } } };
        if (path === 'sys/internal/ui/mounts') return { status: 200, body: { data: { auth: {}, secret: mounts } } };
        const lookup = path.startsWith('sys/internal/ui/mounts/') ? path.slice('sys/internal/ui/mounts/'.length) : undefined;
        const mount = Object.keys(mounts).find(name => `${lookup ?? path}/`.startsWith(name));
        if (!mount) return denied;
        if (lookup !== undefined) return { status: 200, body: { data: { ...mounts[mount], path: mount } } };
        const v2 = mounts[mount]!.options?.version === '2';
        const inner = v2 ? path.slice(mount.length).replace(/^(data|metadata)\//, '') : path.slice(mount.length);
        if (request.query.get('list') === 'true') {
            const folder = `${mount}${inner}`.replace(/\/?$/, '/');
            if (folder === options.unlistable) return denied;
            const keys = Object.keys(options.secrets).filter(name => name.startsWith(folder))
                .map(name => name.slice(folder.length).replace(/\/.*/, '/'));
            return keys.length > 0 ? { status: 200, body: { data: { keys: [...new Set(keys)] } } } : missing;
        }
        const name = mount + inner;
        if (request.method === 'GET') {
            const values = options.secrets[name];
            return values ? { status: 200, body: { data: v2 ? { data: values, metadata: { version: 1 } } : values } } : missing;
        }
        if (v2 && request.body.options?.cas === 0 && options.secrets[name]) {
            return { status: 400, body: { errors: ['check-and-set parameter did not match the current version'] } };
        }
        options.secrets[name] = v2 ? request.body.data : request.body;
        return v2 ? { status: 200, body: { data: { version: 1 } } } : { status: 204 };
    };
}

describe('HashiCorp Vault secret source', () => {
    const cleanups: (() => Promise<void>)[] = [];
    afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
    async function start(reply: (request: SecretServerRequest) => SecretServerReply, saved: Readonly<Record<string, SavedSetting>> = {}) {
        const server = await startSecretServer(reply);
        const settings: Record<string, SavedSetting> = { address: `${server.address}/`, token: TOKEN, ...saved };
        const fixture = await createRemoteSecretSource(VAULT_PLUGIN, settings);
        cleanups.push(() => fixture.dispose(), server.stop);
        return { server, settings, host: fixture.host, contribution: fixture.contribution, account: server.address };
    }

    it('browses, links, reads live, stores and tests a connection over HTTP', async () => {
        const secrets: Record<string, Record<string, unknown>> = {
            'secret/app/db': { password: 'private-one', port: 5432 }, 'secret/app/My key #é': { value: 'private-two' },
            'team/kv/ci': { token: 'private-three' }, 'old/legacy/api': { key: 'private-four' },
        };
        const { server, host, contribution, account } = await start(kvServer({ secrets }));
        expect(host.list()[0]).toMatchObject({ title: 'HashiCorp Vault', capabilities: { list: true, store: true, verify: true } });

        const listed = await host.listFields(contribution, { account });
        if (!listed.ok) throw new Error(listed.code);
        expect(listed.vaults).toEqual([{ id: 'secret', name: 'secret' }, { id: 'team/kv', name: 'team/kv' }, { id: 'old', name: 'old' }]);
        expect(JSON.stringify(listed)).not.toContain('private-');
        const values = Object.fromEntries(await Promise.all(listed.fields.map(async field => {
            const acquired = await host.acquire({ contribution, account: field.account, reference: field.reference });
            return [`${field.vault.id}: ${field.item.title} / ${field.field.title}`, acquired.ok ? acquired.value : acquired.code];
        })));
        expect(values).toEqual({ 'secret: app/db / password': 'private-one', 'secret: app/db / port': '5432',
            'secret: app/My key #é / value': 'private-two', 'team/kv: ci / token': 'private-three', 'old: legacy/api / key': 'private-four' });

        server.requests.length = 0;
        expect(await host.listFields(contribution, { account, vaultsOnly: true })).toEqual({
            ok: true, vaults: listed.vaults, fields: [],
        });
        expect(server.requests.map(request => request.path)).toEqual(['/v1/sys/internal/ui/mounts']);

        // A changed value is read at the next use, not remembered.
        secrets['secret/app/db'] = { password: 'private-rotated' };
        expect(await host.acquire({ contribution, account, reference: 'secret/app/db#password#' })).toEqual({ ok: true, value: 'private-rotated' });

        server.requests.length = 0;
        expect(await host.verify(contribution, { account })).toEqual({ ok: true, scope: 'account' });
        expect(await host.verify(contribution, { account, reference: 'secret/app/db#password#' })).toEqual({ ok: true, scope: 'vault' });
        expect(server.requests.map(request => request.path)).toEqual(['/v1/auth/token/lookup-self', '/v1/sys/internal/ui/mounts/secret/app/db']);
    });

    it.each(['secret', 'old'])('stores under a new name and never replaces a secret already there (%s)', async vaultId => {
        const secrets: Record<string, Record<string, unknown>> = { [`${vaultId}/Deploy key`]: { value: 'private-existing' } };
        const { host, contribution, account } = await start(kvServer({ secrets }));
        const references: string[] = [];
        for (const [title, value] of [['Deploy key', 'private-new'], ['a/b', 'private-slash']] as const) {
            const stored = await host.store(contribution, { account, vaultId, title, value });
            if (!stored.ok) throw new Error(stored.code);
            expect(stored.account).toBe(account);
            references.push(stored.reference);
            expect(await host.acquire({ contribution, account, reference: stored.reference })).toEqual({ ok: true, value });
        }
        expect(references[1]).toMatch(vaultId === 'old' ? /^old\/a-b-[0-9a-f]{8}#value#$/ : /^secret\/a-b#value#$/);
        expect(secrets[`${vaultId}/Deploy key`]).toEqual({ value: 'private-existing' });
    });

    it.each(['secret', 'old'])('keeps two secrets of one title saved at the same moment (%s)', async vaultId => {
        const { host, contribution, account } = await start(kvServer({ secrets: {} }));
        const values = ['private-first', 'private-second'];
        const stored = await Promise.all(values.map(value => host.store(contribution, { account, vaultId, title: 'Deploy key', value })));
        expect(await Promise.all(stored.map(result => result.ok
            ? host.acquire({ contribution, account, reference: result.reference }) : result))).toEqual(values.map(value => ({ ok: true, value })));
    });

    it('sends the token only to the server in the person\'s own settings', async () => {
        const other = await start(() => ({ status: 200, body: { data: {} } }));
        const { server, host, contribution } = await start(kvServer({ secrets: {} }));
        const refused = { ok: false, code: 'source_unavailable', repair: 'configure' };
        expect(await host.acquire({ contribution, account: other.account, reference: 'secret/app/db#password#' })).toEqual(refused);
        expect(await host.listFields(contribution, { account: other.account })).toEqual(refused);
        expect(await host.store(contribution, { account: other.account, vaultId: 'secret', title: 'x', value: 'private-new' })).toEqual(refused);
        expect(await host.verify(contribution, { account: other.account })).toEqual(refused);
        expect([...server.requests, ...other.server.requests]).toEqual([]);

        const redirecting = await start(() => ({ status: 307, headers: { location: `${other.account}/v1/secret` } }));
        expect(await redirecting.host.acquire({ contribution, account: redirecting.account, reference: 'secret/app/db#password#' }))
            .toEqual({ ok: false, code: 'source_unavailable', repair: 'configure' });
        expect(other.server.requests).toEqual([]);
    });

    it.each(['secret/../auth/token/lookup-self#id#', 'secret/%2e%2e/auth/token/lookup-self#id#', 'secret/app/db', 'secret#password#',
        'secret/%zz#password#', '#password#', 'secret/app/db#password##'])('refuses the malformed reference %s', async reference => {
        const { server, host, contribution, account } = await start(kvServer({ secrets: { 'secret/app/db': { password: 'private-one' } } }));
        expect(await host.acquire({ contribution, account, reference })).toEqual({ ok: false, code: 'not_found', repair: 'configure' });
        expect(server.requests.some(request => request.path.includes('lookup-self'))).toBe(false);
    });

    it('lists what the token may read and leaves out the rest', async () => {
        const { host, contribution, account } = await start(kvServer({ unlistable: 'secret/private/',
            secrets: { 'secret/open': { value: 'private-one' }, 'secret/private/x': { value: 'private-two' } } }));
        expect(await host.listFields(contribution, { account, vaultId: 'secret' }))
            .toMatchObject({ ok: true, fields: [{ reference: 'secret/open#value#' }] });
    });

    it('offers only the fields that can be linked and read', async () => {
        const { host, contribution, account } = await start(kvServer({
            secrets: { 'secret/app/db': { password: 'private-one', '': 'private-unnamed', unset: null, empty: '', off: false } } }));
        const listed = await host.listFields(contribution, { account, vaultId: 'secret' });
        if (!listed.ok) throw new Error(listed.code);
        expect(listed.fields.map(field => field.field.title)).toEqual(['password', 'empty', 'off']);
    });

    it('says that access is missing instead of showing an empty vault', async () => {
        const { host, contribution, account } = await start(kvServer({ unlistable: 'secret/', secrets: { 'secret/app/db': { password: 'private-one' } } }));
        const refused = { ok: false, code: 'access_denied', repair: 'configure' };
        expect(await host.listFields(contribution, { account })).toEqual(refused);
        expect(await host.listFields(contribution, { account, vaultId: 'team/kv' })).toMatchObject({ ok: true, fields: [] });
    });

    it('says what to do for each failure without repeating the server\'s words or the token', async () => {
        const reference = 'secret/app/db#password#';
        const attempt = async (saved: Record<string, SavedSetting>, reply = kvServer({ secrets: {} })) => {
            const { host, contribution, account } = await start(reply, saved);
            return host.acquire({ contribution, account, reference });
        };
        const signIn = { ok: false, code: 'authentication_required', repair: 'configure' };
        expect(await attempt({ token: undefined })).toEqual(signIn);
        expect(await attempt({ token: 'private-expired' })).toEqual(signIn);
        // The host's words when the Account can't be read now, and when the linked Saved Secret is gone.
        const custody = (retryable: boolean) => new PluginError({ code: 'plugin_secret_custody_unavailable', message: 'private-diagnostic', retryable });
        const later = { ok: false, code: 'source_unavailable', repair: 'retry' };
        const change = { ok: false, code: 'source_unavailable', repair: 'configure' };
        expect(await attempt({ token: custody(true) })).toEqual(later);
        expect(await attempt({ token: custody(false) })).toEqual(change);
        expect(await attempt({ address: new Error('private-diagnostic') })).toEqual(later);
        expect(await attempt({ address: undefined })).toEqual(change);
        expect(await attempt({})).toEqual({ ok: false, code: 'not_found', repair: 'configure' });
        for (const [status, expected] of [
            [403, { ok: false, code: 'access_denied', repair: 'configure' }], [429, { ok: false, code: 'rate_limited', repair: 'retry' }],
            [503, { ok: false, code: 'source_unavailable', repair: 'retry' }],
        ] as const) expect(await attempt({}, () => ({ status, body: { errors: [`private-diagnostic ${TOKEN}`] } }))).toEqual(expected);
        const stopped = await start(kvServer({ secrets: {} }));
        await stopped.server.stop();
        expect(await stopped.host.acquire({ contribution: stopped.contribution, account: stopped.account, reference }))
            .toEqual({ ok: false, code: 'source_unavailable', repair: 'retry' });
    });

    it('does not suggest repeating a write whose outcome is unknown', async () => {
        const mounts = kvServer({ secrets: {} });
        const { host, contribution, account } = await start(request => request.method === 'POST' ? { status: 502 } : mounts(request));
        expect(await host.store(contribution, { account, vaultId: 'secret', title: 'New', value: 'private-new' }))
            .toEqual({ ok: false, code: 'acquisition_failed' });
    });

    it('names the namespace when the person set one', async () => {
        const { server, host, contribution, account } = await start(kvServer({ secrets: {} }), { namespace: 'admin' });
        await host.verify(contribution, { account });
        expect(server.requests[0]!.headers['x-vault-namespace']).toBe('admin');
    });

    it('keeps a link in the namespace it was made in after the setting changes', async () => {
        // The same path exists in each namespace, with a value of its own.
        const names = ['', 'admin', 'admin/team#1'];
        const servers = new Map(names.map(name => [name, kvServer({ secrets: { 'secret/app/db': { password: `made-up-${name}` } } })]));
        const reply = (request: SecretServerRequest) => servers.get(String(request.headers['x-vault-namespace'] ?? '').replace(/\/$/, ''))!(request);
        const { server, settings, host, contribution, account } = await start(reply);
        const change = { ok: false, code: 'not_found', repair: 'configure' };

        const links: string[][] = [];
        for (const name of names) {
            // Vault takes a namespace with and without the closing slash.
            settings.namespace = name && `${name}/`;
            const listed = await host.listFields(contribution, { account, vaultId: 'secret' });
            const stored = await host.store(contribution, { account, vaultId: 'secret', title: 'New', value: `made-up-new-${name}` });
            if (!listed.ok || !stored.ok) throw new Error('The stand-in refused.');
            links.push([listed.fields[0]!.reference, stored.reference]);
        }
        for (const [present, name] of names.entries()) {
            settings.namespace = name;
            for (const [made, [linked, stored]] of links.entries()) {
                server.requests.length = 0;
                const same = made === present;
                expect(await host.acquire({ contribution, account, reference: linked! })).toEqual(same ? { ok: true, value: `made-up-${name}` } : change);
                expect(await host.acquire({ contribution, account, reference: stored! })).toEqual(same ? { ok: true, value: `made-up-new-${name}` } : change);
                expect(await host.verify(contribution, { account, reference: linked! })).toEqual(same ? { ok: true, scope: 'vault' } : change);
                if (!same) expect(server.requests).toEqual([]);
            }
            // A link from before says nothing about its namespace, so nothing is read for it.
            expect(await host.acquire({ contribution, account, reference: 'secret/app/db#password' })).toEqual(change);
        }
    });
});
