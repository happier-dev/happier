import { afterEach, describe, expect, it } from 'vitest';
import { clearPersistenceStorage, getPersistenceStorage } from './persistenceStorage';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { readDeployTargetLastUsed, rememberDeployTargetLastUsed } from './deployTargetUiState';

afterEach(() => clearPersistenceStorage());

describe('Deploy an app: the last place an app was deployed to, on this device', () => {
    const scope = { serverId: 'srv_deploy', accountId: 'alice' };

    it('remembers the place per Account and Home on this device, never in Account settings', () => {
        expect(readDeployTargetLastUsed(scope)).toBeNull();
        rememberDeployTargetLastUsed(scope, 'happier.deploy.vercel/vercel');
        expect(readDeployTargetLastUsed(scope)).toBe('happier.deploy.vercel/vercel');
        rememberDeployTargetLastUsed(scope, 'own-server');
        expect(readDeployTargetLastUsed(scope)).toBe('own-server');
        expect(readDeployTargetLastUsed({ ...scope, accountId: 'bob' })).toBeNull();
        expect(readDeployTargetLastUsed({ ...scope, serverId: 'srv_other' })).toBeNull();
        const keys = getPersistenceStorage().getAllKeys();
        expect(keys.some((key) => key.startsWith('account-settings'))).toBe(false);
    });

    it('reads a damaged stored value as nothing remembered', () => {
        getPersistenceStorage().set(`ui-state:deploy-target-last-used-v1:${serverAccountScopeKeySuffix(scope)}`, JSON.stringify(42));
        expect(readDeployTargetLastUsed(scope)).toBeNull();
    });
});
