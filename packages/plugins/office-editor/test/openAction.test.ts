import { createHash } from 'node:crypto';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { strToU8, zipSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';

import { OFFICE_EDITOR_PLUGIN_ID } from '../src/connection.js';
import { openOfficeDocument } from '../src/openAction.js';
import { officeEditorLaunch, type OfficeEditorOpenInput } from '../src/openContract.js';

const destination = 'https://code.test/';
const title = 'Team Collabora';
const docx = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml': strToU8('<doc/>'),
});

function admitted(bytes = docx, provider = 'collabora', server = destination) {
    const selection = { service: { pluginId: OFFICE_EDITOR_PLUGIN_ID, localId: provider }, accountId: 'connection' };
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
    const context = {
        signal: new AbortController().signal,
        surface: 'ui',
        requesterAccount: { accountId: 'guest' },
        chosenMachine: { machineId: 'machine', installationId: 'owner-installation' },
        operation: { accept, documentListener: { isRequesterCurrent: async () => true, publish }, update },
        services: {
            connectedAccounts: { listAccounts: async () => ({ accounts: [{ account: selection, state: 'connected', connectedAccountBases: [server] }] }) },
            worktreeEnvironment: { admitCheckout: checkout },
            fs: { getPluginDataDirectory: async () => '/unused-office-stage' },
        },
    } as unknown as PluginInvocationContext; // Only the real Open handler's OS and connected-account boundaries are supplied.
    return { input, context, checkout, accept, publish, replaceFile, update };
}

afterEach(() => vi.unstubAllGlobals());

it('accepts a mounted Workspace edition and strips the launch from its route-stop outcome and progress', async () => {
    const { input, context, accept, publish, update, replaceFile } = admitted();
    vi.stubGlobal('fetch', async () => new Response('<wopi-discovery><net-zone><app>' +
        '<action name="edit" ext="docx" urlsrc="https://code.test/browser/cool.html?"/>' +
        '</app></net-zone><proof-key modulus="AQ==" exponent="AQ==" oldmodulus="AQ==" oldexponent="AQ=="/></wopi-discovery>'));
    const result = await openOfficeDocument(input, context);
    expect(publish).toHaveBeenCalledOnce();
    expect(officeEditorLaunch.parse(accept.mock.calls[0]?.[0]).editorUrl).toContain('private-route.test');
    expect(result).toEqual({ kind: 'stopped', edition: input.edition, lastSave: 'none', review: { title, destination } });
    expect(JSON.stringify({ result, updates: update.mock.calls })).not.toContain('private-route.test');
    expect(replaceFile).not.toHaveBeenCalled();
});

it('refuses a failed connection with the unchanged edition before publishing a route', async () => {
    const { input, context, accept, publish, replaceFile } = admitted();
    vi.stubGlobal('fetch', async () => { throw new TypeError('connection failed'); });
    await expect(openOfficeDocument(input, context)).resolves.toEqual({
        kind: 'refused', code: 'office_editor_connection_unavailable', edition: input.edition, review: { title, destination },
    });
    expect(publish).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(replaceFile).not.toHaveBeenCalled();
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
