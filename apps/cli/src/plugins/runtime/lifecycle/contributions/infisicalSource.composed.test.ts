import { PluginError } from '@happier-dev/plugin-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { INFISICAL_PLUGIN } from '../../../../../../../packages/plugins/infisical/src/manifest';
import { createRemoteSecretSource, startSecretServer, type SavedSetting, type SecretServerReply, type SecretServerRequest } from './secretSourceServer.testkit';

const saved = { 'client-id': 'identity', 'client-secret': 'private-client-secret' };

/** The parts of Infisical's API this source uses, with the replies a real server gives. */
function infisicalServer(secrets: Record<string, string>, options: Readonly<{ closedEnvironment?: string; hidden?: boolean }> = {}) {
    return (request: SecretServerRequest): SecretServerReply => {
        if (request.path === '/api/v1/auth/universal-auth/login') {
            return request.body.clientId === 'identity' && request.body.clientSecret === saved['client-secret']
                ? { status: 200, body: { accessToken: 'private-access-token' } } : { status: 401, body: { message: 'Invalid credentials' } };
        }
        if (request.headers.authorization !== 'Bearer private-access-token') return { status: 403, body: { message: 'malformed' } };
        if (request.path === '/api/v1/projects') {
            return { status: 200, body: { projects: [{ id: 'p1', name: 'Shop', environments: [{ name: 'Development', slug: 'dev' }, { name: 'Production', slug: 'prod' }] }] } };
        }
        const { projectId, environment, secretPath = '/' } = request.body ?? Object.fromEntries(request.query);
        if (environment === options.closedEnvironment) return { status: 403, body: { message: 'denied' } };
        const folder = `${projectId}/${environment}${secretPath === '/' ? '' : secretPath}/`;
        if (request.path === '/api/v4/secrets') {
            const hidden = request.query.get('viewSecretValue') === 'false';
            return { status: 200, body: { secrets: Object.entries(secrets).filter(([name]) => name.startsWith(folder)).map(([name, value]) => {
                const segments = name.slice(folder.length).split('/');
                return { secretKey: segments.pop(), secretPath: `/${segments.join('/')}`, secretValue: hidden ? '<hidden-by-infisical>' : value };
            }) } };
        }
        const key = decodeURIComponent(request.path.replace('/api/v4/secrets/', ''));
        const existing = secrets[folder + key];
        if (request.method === 'POST') {
            if (existing !== undefined) return { status: 400, body: { message: 'already exists' } };
            secrets[folder + key] = request.body.secretValue;
            return { status: 200, body: { secret: { secretKey: key, secretValue: request.body.secretValue } } };
        }
        return existing === undefined ? { status: 404, body: { message: 'not found' } }
            : { status: 200, body: { secret: { secretKey: key, secretValueHidden: options.hidden === true,
                secretValue: options.hidden ? '<hidden-by-infisical>' : existing } } };
    };
}

describe('Infisical secret source', () => {
    const cleanups: (() => Promise<void>)[] = [];
    afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
    async function start(reply: (request: SecretServerRequest) => SecretServerReply, changes: Readonly<Record<string, SavedSetting>> = {}) {
        const server = await startSecretServer(reply);
        const fixture = await createRemoteSecretSource(INFISICAL_PLUGIN, { address: server.address, ...saved, ...changes });
        cleanups.push(() => fixture.dispose(), server.stop);
        return { server, host: fixture.host, contribution: fixture.contribution, account: server.address };
    }

    it('browses, links, reads live, stores and tests a connection over HTTP', async () => {
        const secrets: Record<string, string> = { 'p1/dev/DB_PASSWORD': 'private-one', 'p1/dev/api/My key': 'private-two', 'p1/prod/DB_PASSWORD': 'private-three' };
        const { server, host, contribution, account } = await start(infisicalServer(secrets));
        expect(host.list()[0]).toMatchObject({ title: 'Infisical', capabilities: { list: true, store: true, verify: true } });

        const listed = await host.listFields(contribution, { account });
        if (!listed.ok) throw new Error(listed.code);
        expect(listed.vaults).toEqual([{ id: 'p1/dev', name: 'Shop / Development' }, { id: 'p1/prod', name: 'Shop / Production' }]);
        expect(JSON.stringify(listed)).not.toContain('private-');
        // The server is asked to withhold values, so browsing never receives them.
        expect(server.requests.filter(request => request.path === '/api/v4/secrets').every(request => request.query.get('viewSecretValue') === 'false')).toBe(true);
        const values = Object.fromEntries(await Promise.all(listed.fields.map(async field => {
            const acquired = await host.acquire({ contribution, account: field.account, reference: field.reference });
            return [`${field.vault.name}: ${field.item.title}`, acquired.ok ? acquired.value : acquired.code];
        })));
        expect(values).toEqual({ 'Shop / Development: DB_PASSWORD': 'private-one', 'Shop / Development: api/My key': 'private-two',
            'Shop / Production: DB_PASSWORD': 'private-three' });
        secrets['p1/dev/DB_PASSWORD'] = 'private-rotated';
        expect(await host.acquire({ contribution, account, reference: 'p1/dev/DB_PASSWORD' })).toEqual({ ok: true, value: 'private-rotated' });

        server.requests.length = 0;
        expect(await host.listFields(contribution, { account, vaultsOnly: true })).toEqual({
            ok: true, vaults: listed.vaults, fields: [],
        });
        expect(server.requests.map(request => request.path)).toEqual(['/api/v1/auth/universal-auth/login', '/api/v1/projects']);

        for (const title of ['DB_PASSWORD', 'New: key/one']) {
            const stored = await host.store(contribution, { account, vaultId: 'p1/dev', title, value: 'private-new' });
            if (!stored.ok) throw new Error(stored.code);
            expect(await host.acquire({ contribution, account, reference: stored.reference })).toEqual({ ok: true, value: 'private-new' });
        }
        expect(secrets['p1/dev/DB_PASSWORD']).toBe('private-rotated');

        server.requests.length = 0;
        expect(await host.verify(contribution, { account })).toEqual({ ok: true, scope: 'account' });
        expect(await host.verify(contribution, { account, reference: 'p1/dev/DB_PASSWORD' })).toEqual({ ok: true, scope: 'vault' });
        expect(server.requests.filter(request => request.method === 'GET' && request.query.get('viewSecretValue') !== 'false')).toEqual([]);
    });

    it('sends the sign-in only to the server in the person\'s own settings', async () => {
        const other = await start(infisicalServer({}));
        const { server, host, contribution } = await start(infisicalServer({}));
        const refused = { ok: false, code: 'source_unavailable', repair: 'configure' };
        expect(await host.acquire({ contribution, account: other.account, reference: 'p1/dev/DB_PASSWORD' })).toEqual(refused);
        expect(await host.listFields(contribution, { account: other.account })).toEqual(refused);
        expect(await host.store(contribution, { account: other.account, vaultId: 'p1/dev', title: 'x', value: 'private-new' })).toEqual(refused);
        expect(await host.verify(contribution, { account: other.account })).toEqual(refused);
        const redirecting = await start(() => ({ status: 307, headers: { location: `${other.account}/api/v1/auth/universal-auth/login` } }));
        expect(await redirecting.host.verify(contribution, { account: redirecting.account }))
            .toEqual({ ok: false, code: 'source_unavailable', repair: 'configure' });
        expect([...server.requests, ...other.server.requests]).toEqual([]);
    });

    it('reads the references of an identity without access to every environment', async () => {
        const { host, contribution, account } = await start(infisicalServer({ 'p1/dev/A': 'private-one' }, { closedEnvironment: 'prod' }));
        expect(await host.listFields(contribution, { account })).toMatchObject({ ok: true, fields: [{ reference: 'p1/dev/A' }] });
    });

    it('says that access or the server\'s version is the problem instead of showing an empty vault', async () => {
        const reply = infisicalServer({ 'p1/prod/A': 'private-one' }, { closedEnvironment: 'prod' });
        const closed = await start(reply);
        expect(await closed.host.listFields(closed.contribution, { account: closed.account }))
            .toEqual({ ok: false, code: 'access_denied', repair: 'configure' });
        // Older servers answer 404 for this version of the API.
        const older = await start(request => request.path === '/api/v4/secrets' ? { status: 404, body: { message: 'Route not found' } } : reply(request));
        expect(await older.host.listFields(older.contribution, { account: older.account }))
            .toEqual({ ok: false, code: 'not_found', repair: 'configure' });
    });

    it('says what to do for each failure and never returns a withheld value', async () => {
        const secrets = { 'p1/dev/A': 'private-one' };
        const attempt = async (changes: Record<string, SavedSetting>, reply = infisicalServer(secrets), reference = 'p1/dev/A') => {
            const { host, contribution, account } = await start(reply, changes);
            return host.acquire({ contribution, account, reference });
        };
        const signIn = { ok: false, code: 'authentication_required', repair: 'configure' };
        const notFound = { ok: false, code: 'not_found', repair: 'configure' };
        expect(await attempt({ 'client-secret': undefined })).toEqual(signIn);
        expect(await attempt({ 'client-secret': 'private-wrong' })).toEqual(signIn);
        // The host's words when the Account can't be read now, and when the linked Saved Secret is gone.
        const custody = (retryable: boolean) => new PluginError({ code: 'plugin_secret_custody_unavailable', message: 'private-diagnostic', retryable });
        const later = { ok: false, code: 'source_unavailable', repair: 'retry' };
        expect(await attempt({ 'client-secret': custody(true) })).toEqual(later);
        expect(await attempt({ 'client-secret': custody(false) })).toEqual({ ok: false, code: 'source_unavailable', repair: 'configure' });
        expect(await attempt({ address: new Error('private-diagnostic') })).toEqual(later);
        expect(await attempt({ 'client-id': new Error('private-diagnostic') })).toEqual(later);
        expect(await attempt({}, infisicalServer(secrets, { hidden: true }))).toEqual({ ok: false, code: 'access_denied', repair: 'configure' });
        for (const reference of ['p1/dev/B', 'p1/dev', 'p1/dev/..', 'p1/dev/%2e%2e', 'p1/dev/%zz']) expect(await attempt({}, undefined, reference)).toEqual(notFound);
        expect(await attempt({}, () => ({ status: 429, body: { message: 'private-diagnostic' } }))).toEqual({ ok: false, code: 'rate_limited', repair: 'retry' });
        expect(await attempt({}, () => ({ status: 500 }))).toEqual({ ok: false, code: 'source_unavailable', repair: 'retry' });
    });
});
