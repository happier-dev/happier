import { createHash, generateKeyPairSync } from 'node:crypto';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ProtocolArtifactGetOutputV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { strToU8, zipSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';

import { OFFICE_EDITOR_PLUGIN_ID } from '../src/connection.js';
import { openOfficeDocument } from '../src/openAction.js';
import { officeEditorLaunch, officeEditorOutcome, type OfficeEditorOpenInput } from '../src/openContract.js';
import { signWopiRequest } from './signWopiRequest.js';

const destination = 'https://code.test/';
const title = 'Team Collabora';
const proofKey = '<proof-key modulus="AQ==" exponent="AQ==" oldmodulus="AQ==" oldexponent="AQ=="/>';
function discovery({ ext = 'docx', host = 'code.test', proof = proofKey } = {}) {
    return '<wopi-discovery><net-zone><app>' +
        `<action name="edit" ext="${ext}" urlsrc="https://${host}/browser/cool.html?"/>` +
        '</app></net-zone>' + proof + '</wopi-discovery>';
}
const docx = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml': strToU8('<doc/>'),
});

function admitted(bytes = docx, provider = 'collabora', server = destination) {
    const selection = { service: { pluginId: OFFICE_EDITOR_PLUGIN_ID, localId: provider }, accountId: URL.canParse(server) ? new URL(server).href : server };
    const digest = createHash('sha256').update(bytes).digest('hex');
    const input: OfficeEditorOpenInput = {
        source: { kind: 'workspaceFile', workspaceId: 'work', machineId: 'machine', path: 'Letter.docx' },
        edition: { revision: 'workspace-file:' + bytes.byteLength + ':' + digest, sha256: digest },
        parentOrigin: 'http://app.test', title, destination: server, selection,
    };
    const route = new AbortController();
    const publish = vi.fn(async () => ({
        url: 'https://private-route.test/', expiresAt: 12345, signal: route.signal, close: async () => route.abort(),
    }));
    const accept = vi.fn((_result: unknown) => route.abort('connector_exited'));
    const replaceFile = vi.fn();
    const checkout = vi.fn(async () => ({ readFiles: async () => [bytes], replaceFile }));
    const update = vi.fn();
    const warn = vi.fn();
    const connectedAccount = { account: selection, state: 'connected', connectedAccountBases: [],
        connectedAccountOrigins: [], displayName: title } as const;
    const listAccounts = vi.fn<PluginInvocationContext['services']['connectedAccounts']['listAccounts']>();
    listAccounts.mockResolvedValue({ status: 'complete', accounts: [connectedAccount] });
    const context = {
        signal: new AbortController().signal,
        surface: 'ui',
        requesterAccount: { accountId: 'guest' },
        chosenMachine: { machineId: 'machine', installationId: 'owner-installation', serverIdentityId: 'home' },
        operation: { accept, documentListener: { isRequesterCurrent: async () => true, publish }, update },
        services: {
            logger: { warn },
            connectedAccounts: { listAccounts },
            worktreeEnvironment: { admitCheckout: checkout },
            fs: { getPluginDataDirectory: async () => '/unused-office-stage' },
        },
    } as unknown as PluginInvocationContext; // Only the real Open handler's OS and connected-account boundaries are supplied.
    return { input, context, checkout, accept, publish, replaceFile, update, warn, listAccounts, connectedAccount };
}

function requestFileInfo({ accept, publish }: Pick<ReturnType<typeof admitted>, 'accept' | 'publish'>, ext = 'docx') {
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const { n, e } = key.publicKey.export({ format: 'jwk' });
    const [modulus, exponent] = [n!, e!].map(value => Buffer.from(value, 'base64url').toString('base64'));
    const request = globalThis.fetch;
    vi.stubGlobal('fetch', async () => new Response(discovery({
        ext,
        proof: `<proof-key modulus="${modulus}" exponent="${exponent}" oldmodulus="${modulus}" oldexponent="${exponent}"/>`,
    })));
    return new Promise<unknown>((resolve, reject) => {
        const stopRoute = accept.getMockImplementation()!;
        accept.mockImplementation(result => {
            const { editorUrl, form } = officeEditorLaunch.parse(result);
            const url = new URL(new URL(editorUrl).searchParams.get('WOPISrc')!);
            url.searchParams.set('access_token', form.access_token);
            const [{ port }] = publish.mock.calls[0] as unknown as [{ port: number }];
            void request('http://127.0.0.1:' + port + url.pathname + url.search, {
                headers: { 'x-forwarded-host': url.host, ...signWopiRequest(key.privateKey, form.access_token, url.href) },
            }).then(response => response.json()).then(resolve, reject).finally(() => stopRoute(result));
        });
    });
}

afterEach(() => vi.unstubAllGlobals());

it('accepts a mounted Workspace edition and strips the launch from its route-stop outcome and progress', async () => {
    const { input, context, accept, publish, update, replaceFile } = admitted();
    vi.stubGlobal('fetch', async () => new Response(discovery()));
    const result = await openOfficeDocument(input, context);
    expect(publish).toHaveBeenCalledOnce();
    expect(officeEditorLaunch.parse(accept.mock.calls[0]?.[0]).editorUrl).toContain('private-route.test');
    expect(result).toEqual({ kind: 'stopped', edition: input.edition, lastSave: 'none', review: { title, destination } });
    expect(JSON.stringify({ result, updates: update.mock.calls })).not.toContain('private-route.test');
    expect(replaceFile).not.toHaveBeenCalled();
});

it.each([['Alice Kiln', 'Alice Kiln', true], [undefined, 'Happier', undefined]])('signs what the person %s writes there as %s, never as their Account, and offers a download only where one arrives (%s)', async (authorName, shown, canDownload) => {
    const { input, context, accept, publish } = admitted();
    const asked = requestFileInfo({ accept, publish });
    await openOfficeDocument({ ...input, ...(authorName ? { authorName } : {}), ...(canDownload ? { canDownload } : {}) }, context);
    expect(await asked).toMatchObject({
        BaseFileName: 'Letter.docx', UserId: 'guest', UserFriendlyName: shown,
        DisableExport: !canDownload, DisablePrint: true, DisableCopy: false,
    });
});

it('refuses a failed connection with the unchanged edition before publishing a route', async () => {
    const { input, context, accept, publish, replaceFile } = admitted();
    vi.stubGlobal('fetch', async () => { throw new TypeError('connection failed'); });
    await expect(openOfficeDocument(input, context)).resolves.toEqual({
        kind: 'refused', code: 'office_editor_discovery_unreachable', edition: input.edition, review: { title, destination },
    });
    expect(publish).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(replaceFile).not.toHaveBeenCalled();
});

it.each([
    [{ rpcErrorCode: 'public_preview_disabled' }, 'public_preview_disabled'],
    [{ code: 'https://private-route.test/' }, 'Error'],
])('logs only the reason code when the route owner refuses with %o', async (fields, reason) => {
    const { input, context, publish, warn } = admitted();
    vi.stubGlobal('fetch', async () => new Response(discovery()));
    publish.mockRejectedValue(Object.assign(new Error('no route at https://private-route.test/'), fields));
    await expect(openOfficeDocument(input, context)).rejects.toMatchObject({ code: 'office_editor_document_route_unavailable' });
    expect(warn.mock.calls.map(([, logged]) => logged)).toEqual([{ reason }]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-route');
});

it('keeps the existing file admission refusal for a guest and never opens a route', async () => {
    const { input, context, checkout, accept, publish } = admitted();
    checkout.mockRejectedValue(new PluginError({ code: 'access_denied' }));
    await expect(openOfficeDocument(input, context)).rejects.toMatchObject({ code: 'access_denied' });
    expect(publish).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
});

it('keeps the typed refusal for an already-saved unsupported editor connection', async () => {
    const { input, context, checkout, accept, publish } = admitted(docx, 'onlyoffice');
    await expect(openOfficeDocument(input, context)).resolves.toEqual({
        kind: 'refused', code: 'office_editor_provider_unavailable', edition: input.edition, review: { title, destination },
    });
    expect(checkout).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
});

it.each([
    ['https://private:fixture@code.test/', 'http://app.test', 'office_editor_destination_invalid'],
    [destination, 'https://app.test/path', 'office_editor_parent_origin_invalid'],
    [destination, 'https://code.test', 'office_editor_same_origin_refused'],
])('reports the address refusal for %s and parent %s without echoing either', async (server, parentOrigin, code) => {
    const { input, context } = admitted(docx, 'collabora', server);
    await expect(openOfficeDocument({ ...input, parentOrigin }, context)).resolves.toEqual({
        kind: 'refused', code, edition: input.edition, review: { title, destination: 'Unavailable' },
    });
});

it('preserves the account owner refusal code without exposing its diagnostic message', async () => {
    const { input, context, listAccounts } = admitted();
    const code = 'plugin_connected_account_binding_unavailable';
    listAccounts.mockRejectedValue(new PluginError({ code, message: 'private account diagnostic' }));
    expect(officeEditorOutcome.parse(await openOfficeDocument(input, context))).toEqual({
        kind: 'refused', code, edition: input.edition, review: { title, destination },
    });
});

it.each([
    ['different server', 'office_editor_account_not_connected'],
    ['reconnect', 'office_editor_account_reconnect_required'],
    ['expired', 'office_editor_account_reconnect_required'],
    ['multiple', 'office_editor_account_ambiguous'],
] as const)('reports the account refusal for %s', async (scenario, code) => {
    const { input, context, listAccounts, connectedAccount } = admitted();
    const accounts = scenario === 'different server'
        ? [{ ...connectedAccount, account: { ...connectedAccount.account, accountId: 'https://other.test/' } }]
        : scenario === 'reconnect' || scenario === 'expired'
            ? [{ ...connectedAccount, state: scenario === 'reconnect' ? 'reconnectRequired' as const : 'expired' as const }]
            : [connectedAccount, connectedAccount];
    listAccounts.mockResolvedValue({ status: 'complete', accounts });
    await expect(openOfficeDocument(input, context)).resolves.toMatchObject({
        kind: 'refused', code, edition: input.edition,
    });
});

it.each([
    [503, '', 'office_editor_discovery_http_error'],
    [200, '<html/>', 'office_editor_discovery_unavailable'],
    [200, discovery({ proof: '' }), 'office_editor_discovery_proof_missing'],
    [200, discovery({ ext: 'xlsx' }), 'office_editor_discovery_format_unavailable'],
    [200, discovery({ host: 'different.test' }), 'office_editor_discovery_host_mismatch'],
])('reports discovery HTTP %s, body %s, as %s without opening a route', async (status, body, code) => {
    const { input, context, accept, publish, replaceFile } = admitted();
    vi.stubGlobal('fetch', async () => new Response(body, { status }));
    expect(officeEditorOutcome.parse(await openOfficeDocument(input, context))).toEqual({
        kind: 'refused', code, edition: input.edition, review: { title, destination },
    });
    expect(publish).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(replaceFile).not.toHaveBeenCalled();
});

it('refuses HTTP for the editor server before it discovers or publishes a route', async () => {
    const { input, context, publish, accept, replaceFile } = admitted(docx, 'collabora', 'http://code.test/');
    const discover = vi.fn(async () => new Response(''));
    vi.stubGlobal('fetch', discover);
    await expect(openOfficeDocument(input, context)).resolves.toMatchObject({
        kind: 'refused', code: 'office_editor_https_required', edition: input.edition,
    });
    expect(discover).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(replaceFile).not.toHaveBeenCalled();
});

const xlsx = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
    'xl/workbook.xml': strToU8('<workbook/>'),
});
const excelMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const genericMime = 'application/octet-stream';

function kept(bytes: Uint8Array, mime: string, headerTitle?: string) {
    const fixture = admitted(bytes);
    const artifactId = 'kept-result';
    const sha256 = fixture.input.edition.sha256;
    const artifact = ProtocolArtifactGetOutputV1Schema.parse({ artifact: {
        artifactId, access: 'edit', header: headerTitle === undefined ? {} : { title: headerTitle },
        body: { blobId: '00000000-0000-4000-8000-000000000001', mime, sizeBytes: bytes.length, sha256 },
        revision: { bodyVersion: 1, headerVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1,
    } });
    const execute = vi.fn(async (_action: string, _input: unknown, options?: ActionExecutionOptions) => {
        options?.artifactBinaryTransfer?.opened?.(artifactId, bytes);
        return artifact;
    });
    const input: OfficeEditorOpenInput = {
        ...fixture.input, source: { kind: 'artifact', artifactId, revision: '1' }, edition: { revision: '1', sha256 },
    };
    const context: PluginInvocationContext = {
        ...fixture.context,
        chosenMachine: { ...fixture.context.chosenMachine!, requesterOwned: true },
        services: { ...fixture.context.services, actions: { execute } as unknown as PluginInvocationContext['services']['actions'] },
    };
    return { ...fixture, input, context };
}

it.each([
    ['price-list.xlsx', genericMime, 'price-list.xlsx'],
    ['Price list', excelMime, 'Price list.xlsx'],
    ['Orders', 'Application/Vnd.Openxmlformats-Officedocument.Spreadsheetml.Sheet; charset=binary', 'Orders.xlsx'],
    ['quotes/2027\\price-list.XLSX', genericMime, 'price-list.XLSX'],
    [undefined, excelMime, 'Office document.xlsx'],
])('opens the kept workbook named %s (%s) as %s', async (headerTitle, mime, fileName) => {
    const fixture = kept(xlsx, mime, headerTitle);
    const info = requestFileInfo(fixture, 'xlsx');
    await expect(openOfficeDocument(fixture.input, fixture.context)).resolves.toMatchObject({
        kind: 'stopped', review: { title, destination },
    });
    expect(await info).toMatchObject({ BaseFileName: fileName });
});

it.each([
    ['text with an Office filename', strToU8('not an Office file'), genericMime, 'price-list.xlsx'],
    ['a text file', strToU8('ordinary text'), 'text/plain', 'readme.txt'],
    ['Office bytes without an Office name or MIME', xlsx, genericMime, 'price-list'],
    ['a macro-enabled MIME', xlsx, 'application/vnd.ms-excel.sheet.macroEnabled.12', 'price-list.xlsx'],
] as const)('refuses opening a kept file with %s before contacting the editor', async (_scenario, bytes, mime, headerTitle) => {
    const { input, context, publish, accept } = kept(bytes, mime, headerTitle);
    const providerFetch = vi.fn();
    vi.stubGlobal('fetch', providerFetch);
    await expect(openOfficeDocument(input, context)).resolves.toMatchObject({
        kind: 'refused', code: 'office_editor_format_unsupported', review: { title, destination },
    });
    expect(providerFetch).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
});

it.each([false, true])('refuses Artifact access before content or discovery (requester-owned machine %s)', async requesterOwned => {
    const { input, context, accept, publish } = admitted();
    const execute = vi.fn(async () => ({ artifact: { access: 'view' } }));
    const providerFetch = vi.fn();
    vi.stubGlobal('fetch', providerFetch);
    const artifactInput = {
        ...input,
        source: { kind: 'artifact' as const, artifactId: 'kept-result', revision: '1' },
        edition: { revision: '1', sha256: input.edition.sha256 },
    };
    const artifactContext = {
        ...context,
        chosenMachine: { ...context.chosenMachine!, ...(requesterOwned ? { requesterOwned: true as const } : {}) },
        services: { ...context.services, actions: { execute } as unknown as PluginInvocationContext['services']['actions'] },
    };
    await expect(openOfficeDocument(artifactInput, artifactContext)).resolves.toMatchObject({
        kind: 'refused', code: requesterOwned ? 'access_denied' : 'office_editor_artifact_source_unavailable',
    });
    if (requesterOwned) {
        expect(execute).toHaveBeenCalledExactlyOnceWith('artifact.get',
            { artifactId: 'kept-result', revision: { bodyVersion: 1 } },
            { signal: context.signal, refuseOnApprovalRequired: true, artifactBinaryTransfer: { expectedHomeServerId: 'home', opened: undefined } });
    } else {
        expect(execute).not.toHaveBeenCalled();
    }
    expect(providerFetch).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
});
