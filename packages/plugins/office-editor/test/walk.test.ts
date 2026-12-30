import { expect, it } from 'vitest';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';

import { connectedEditorChoices } from '../src/filePage';
import { activateAccount } from '../src/manifest';

const origin = 'https://office.example.test';
const account = { service: { pluginId: 'happier.office-editor', localId: 'collabora' }, accountId: 'own-editor' };
const connection = {
    account, state: 'connected' as const, displayName: 'Own editor',
    connectedAccountOrigins: [origin], connectedAccountBases: [origin],
};

it('offers no row for an empty inventory and preserves a configured server for review', () => {
    expect(connectedEditorChoices([])).toEqual([]);
    expect(connectedEditorChoices([{ ...connection, connectedAccountOrigins: ['https://other.example.test'] }])).toEqual([]);
    expect(connectedEditorChoices([{
        ...connection, connectedAccountBases: [origin], connectedAccountOrigins: [origin],
    }])).toMatchObject([{ server: origin + '/' }]);
});

it('registers the App authentication artifact that saves the reviewed server', async () => {
    type Api = Parameters<typeof activateAccount>[0];
    type Runtime = Parameters<Api['connectedAccounts']['register']>[1];
    let runtime: Runtime | undefined;
    const connectedAccounts: Api['connectedAccounts'] = { register(id, value) { if (id === 'collabora') runtime = value; } };
    activateAccount({ connectedAccounts } as Api, { artifactId: 'connected-account-authentication', exportName: 'activateAccount' });
    const mode = runtime?.authentication.modes.server;
    if (mode?.kind !== 'manual') throw new Error('The App could not load the declared manual authentication artifact');
    const signal = new AbortController().signal;
    const kept = new Map<string, string>();
    const http = createPluginHttpFixture({ async request() {
        return { status: 503, headers: {}, body: new Uint8Array() };
    } });
    const context = {
        signal,
        services: { http },
        configuration: { values: { server: origin } },
        attemptCredentials: { async set(field: string, value: string) { kept.set(field, value); } },
    } as Parameters<typeof mode.complete>[1];
    await expect(mode.complete({ fields: {} }, context, { signal }))
        .resolves.toMatchObject({ status: 'connected', displayName: new URL(origin).host });
    expect(Object.fromEntries(kept)).toEqual({ server: origin + '/' });
});

it('preserves the approved Team credential selector in the exact editor choice', () => {
    const selection = { teamId: 'approved-team', selection: { source: 'team_resource', resourceId: 'credential-resource', deliveryMode: 'brokered' } } as const;
    expect(connectedEditorChoices([{ ...connection, selection }])).toMatchObject([{ account, selection, server: origin + '/' }]);
});

it('offers only Collabora for a mixed inventory of saved editor connections', () => {
    const unsupported = { ...account, service: { ...account.service, localId: 'onlyoffice' } };
    expect(connectedEditorChoices([{ ...connection, account: unsupported }, connection]))
        .toMatchObject([{ account, server: origin + '/' }]);
});
