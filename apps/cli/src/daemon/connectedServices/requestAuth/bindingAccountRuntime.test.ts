import { expect, it } from 'vitest';

import { createConnectedAccountPurposeBindingOwner } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createSessionGrantConnectedAccounts } from '../sessionGrants/sessionGrantConnectedAccounts';
import { resolveBindingAccountRuntime } from './bindingAccountRuntime';

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' };
// Every person's first account of a service has this id.
const account = { service, accountId: 'default' };
const unused = async (): Promise<never> => { throw new Error('Unexpected account effect'); };

function resolveFor(owner: ReturnType<typeof createConnectedAccountPurposeBindingOwner>, installedAccountId: string | null) {
    const lease = owner.activatePurposeBindings({ subject: { kind: 'operation', operationId: 'gateway', consumer: purpose.consumer, isCurrent: () => true },
        purposes: [purpose], bindings: [{ purpose, target: { kind: 'account', account } }] });
    try {
        return resolveBindingAccountRuntime({ bindingAuthority: lease.requestAuth, installedAccountId, sessionContext: null });
    } finally { lease.dispose(); }
}

// A sign-in without an Account id leaves the computer owner's own bindings without one too.
it.each([null, 'owner'])('keeps a lent account away from the computer owner when the daemon knows itself as %s', installedAccountId => {
    const own = createConnectedAccountPurposeBindingOwner({ ...(installedAccountId ? { credentialOwnerAccountId: installedAccountId } : {}),
        store: { read: async () => ({ v: 1, bindings: [] }), update: unused, subscribe: () => ({ dispose() {} }) },
        selectTarget: unused, resolveTarget: async () => null, materializeAccount: unused, projectTargetAccounts: unused,
        assertTargetAccountMaterializable: unused });
    const lent = createSessionGrantConnectedAccounts({ registry: {}, reloadController: { acquireRuntimeRegistry: unused, isRuntimeRegistryCurrent: () => true },
        grants: new Map([['openai-codex', { account, content: { kind: 'connectedService', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
            authenticationModeId: 'oauth', payload: { v: 1, values: { accessToken: 'lent' } } } }]]) });

    expect(resolveFor(own, installedAccountId)).toEqual({ context: null });
    expect(resolveFor(lent.owner, installedAccountId)).toBeNull();
});
