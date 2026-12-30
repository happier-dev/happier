import { expect, it } from 'vitest';

import { activateAccount } from '../src/account.js';
import { OFFICE_EDITOR_AUTH_MODE, OFFICE_EDITOR_WORKSPACE_SERVICE } from '../src/connection.js';

it('rejects an HTTP editor connection before staging its credentials and accepts HTTPS', async () => {
    type Api = Parameters<typeof activateAccount>[0];
    type Runtime = Parameters<Api['connectedAccounts']['register']>[1];
    let runtime: Runtime | undefined;
    const connectedAccounts: Api['connectedAccounts'] = {
        register(id, value) { if (id === OFFICE_EDITOR_WORKSPACE_SERVICE.localId) runtime = value; },
    };
    activateAccount({ connectedAccounts } as Api, { artifactId: 'connected-account-authentication', exportName: 'activateAccount' });
    const mode = runtime?.authentication.modes[OFFICE_EDITOR_AUTH_MODE];
    if (mode?.kind !== 'manual') throw new Error('Expected the App manual connection form');
    const signal = new AbortController().signal;
    const credentials = new Map<string, string>();
    const submit = (server: string) => {
        const context = {
            signal, configuration: { values: { server } },
            attemptCredentials: { async set(field: string, value: string) { credentials.set(field, value); } },
        } as Parameters<typeof mode.complete>[1];
        return mode.complete({ fields: {} }, context, { signal });
    };
    await expect(submit('http://collabora.test/')).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'office_editor_https_required' },
    });
    expect(credentials.size).toBe(0);
    await expect(submit('https://collabora.test/')).resolves.toMatchObject({ status: 'connected' });
    expect(credentials.get('server')).toBe('https://collabora.test/');
});
