import { createPersistentTokenGenerator } from 'privacy-kit';
import { afterEach, expect, it, vi } from 'vitest';
import { WORKFLOW_DEFINITION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationBindingV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createServerAuthPurposeKeyReader } from '@/modules/serverKeyring';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
});

it('verifies admitted Action proofs with the active, previous, and legacy signing keys', async () => {
    const service = 'happier-external-action-execution-authorization-v1';
    const legacy = 'action-authorization-legacy-secret';
    const first = { id: 'auth-first', secret: 'action-authorization-first-secret' };
    const second = { id: 'auth-second', secret: 'action-authorization-second-secret' };
    const env = {
        HANDY_MASTER_SECRET: legacy,
        HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: second, previous: [first] }),
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.stubEnv('HAPPIER_SERVER_STORAGE_KEYRING', undefined);
    const keys = createServerAuthPurposeKeyReader(service)(env);
    if (!keys) throw new Error('test keyring unavailable');
    const binding = ExternalActionExecutionAuthorizationBindingV1Schema.parse({
        accountId: 'account-fixture', serverIdentityId: 'home-fixture', custodianAccountId: 'account-fixture',
        installationId: 'installation-fixture', machineId: 'machine-fixture',
        authentication: { kind: 'account', tokenEpoch: 0 },
        actionId: WORKFLOW_DEFINITION_GET_ACTION_ID_V1,
        requestId: 'request-fixture', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'machine-fixture' },
    });
    const { auth } = await import('./auth');
    await auth.init();
    for (const seed of [legacy, ...keys.previous.map(key => key.toString('base64url')), keys.active.toString('base64url')]) {
        const generator = await createPersistentTokenGenerator({ service, seed });
        const token = await generator.new({ user: binding.accountId, extras: { externalActionExecutionAuthorizationV1: binding } });
        await expect(auth.verifyExternalActionExecutionAuthorization(token)).resolves.toEqual(binding);
    }
}, 120_000);
