import { expect, it, vi } from 'vitest';

import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';

import { activateAccount } from '../src/account.js';
import { OFFICE_EDITOR_AUTH_MODE, OFFICE_EDITOR_WORKSPACE_SERVICE } from '../src/connection.js';

const server = 'https://collabora.test/';
const proofKey = '<proof-key modulus="AQ==" exponent="AQ==" oldmodulus="AQ==" oldexponent="AQ=="/>';
function discovery(proof = '', editor = 'https://collabora.test/browser/cool.html', format = 'xlsx') {
    return `<wopi-discovery><net-zone><app><action name="edit" ext="${format}" urlsrc="${editor}"/>
        </app></net-zone>${proof}</wopi-discovery>`;
}
function response(body: string, status = 200) {
    return { status, headers: {}, body: new TextEncoder().encode(body) };
}

function setup(request: Parameters<typeof createPluginHttpFixture>[0]['request'] = async () => response(discovery(proofKey))) {
    type Api = Parameters<typeof activateAccount>[0];
    type Runtime = Parameters<Api['connectedAccounts']['register']>[1];
    let runtime: Runtime | undefined;
    const connectedAccounts: Api['connectedAccounts'] = {
        register(id, value) { if (id === OFFICE_EDITOR_WORKSPACE_SERVICE.localId) runtime = value; },
    };
    activateAccount({ connectedAccounts } as Api, { artifactId: 'connected-account-authentication', exportName: 'activateAccount' });
    const mode = runtime?.authentication.modes[OFFICE_EDITOR_AUTH_MODE];
    if (mode?.kind !== 'manual') throw new Error('Expected the App manual connection form');

    const controller = new AbortController();
    const credentials = new Map<string, string>();
    const send = vi.fn(request);
    const http = createPluginHttpFixture({ request: send });
    const submit = (address = server) => {
        const context = {
            signal: controller.signal, configuration: { values: { server: address } }, services: { http },
            attemptCredentials: { async set(field: string, value: string) { credentials.set(field, value); } },
        } as Parameters<typeof mode.complete>[1];
        return mode.complete({ fields: {} }, context, { signal: controller.signal });
    };
    return { submit, credentials, controller, send };
}

it('rejects an HTTP editor connection before reading discovery or staging credentials', async () => {
    const { submit, credentials, send } = setup();
    await expect(submit('http://collabora.test/')).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'office_editor_https_required' },
    });
    expect(credentials.size).toBe(0);
    expect(send).not.toHaveBeenCalled();
});

it('refuses discovery without a proof key before staging credentials', async () => {
    const { submit, credentials, controller, send } = setup(async () => response(discovery()));
    await expect(submit()).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'office_editor_discovery_proof_missing' },
    });
    expect(credentials.size).toBe(0);
    expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ url: `${server}hosting/discovery`, method: 'GET', redirect: 'error' }),
        { signal: controller.signal },
    );
});

it('connects when discovery publishes a proof key for a supported format', async () => {
    const { submit, credentials } = setup();
    await expect(submit()).resolves.toMatchObject({ status: 'connected', accountId: server });
    expect(credentials.get('server')).toBe(server);
});

it.each([
    ['unreadable discovery', async () => { throw new TypeError('Failed to fetch'); }],
    ['HTTP 500', async () => response(discovery(), 500)],
    ['an HTML page', async () => response('<html><body>Welcome</body></html>')],
    ['a different editor address', async () => response(discovery('', 'https://elsewhere.test/browser/cool.html'))],
    ['no supported format', async () => response(discovery('', undefined, 'txt'))],
] satisfies [string, Parameters<typeof setup>[0]][])('connects quietly with %s', async (_name, request) => {
    const { submit, credentials } = setup(request);
    await expect(submit()).resolves.toEqual({ status: 'connected', accountId: server, displayName: 'collabora.test', scopes: [] });
    expect(credentials.get('server')).toBe(server);
});

it('connects quietly when the HTTP service times out waiting for discovery', async () => {
    const { submit, credentials, send } = setup(async () => {
        throw new DOMException('The operation timed out', 'TimeoutError');
    });
    await expect(submit()).resolves.toEqual({ status: 'connected', accountId: server, displayName: 'collabora.test', scopes: [] });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 10_000 }), expect.anything());
    expect(credentials.get('server')).toBe(server);
});

it('propagates cancellation during discovery without staging credentials', async () => {
    const { submit, credentials, controller } = setup(async (_input, options) => {
        queueMicrotask(() => controller.abort());
        return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(new TypeError('Request cancelled')), { once: true });
        });
    });
    await expect(submit()).rejects.toMatchObject({ name: 'AbortError' });
    expect(credentials.size).toBe(0);
});
