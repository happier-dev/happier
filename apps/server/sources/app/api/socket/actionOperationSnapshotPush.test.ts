import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it } from 'vitest';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol';

import { projectActionOperationSnapshotPush } from './actionOperationSnapshotPush';

describe('Action operation snapshot push ingress', () => {
    it('admits Plain content only for the authenticated requester mode and exact Machine and Account', () => {
        const snapshot = { version: 1, operationId: 'operation-1', revision: 1,
            actionId: 'projects.script.run', state: 'accepted', scope: { accountId: 'requester', machineId: 'machine-1' },
            title: 'Run Script', createdAt: 1, cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'script',
                serverId: 'home', machineId: 'worker', workspaceRefId: 'target', cwd: '/target',
                sourceWorkspace: { serverId: 'home', machineId: 'source', workspaceId: 'source', rootPath: '/source' },
                script: { name: 'check', source: { kind: 'command', command: 'check' } } } } as const;
        const payload = { type: 'action-operation-updated', machineId: 'machine-1', content: { t: 'plain', v: snapshot } };
        expect(projectActionOperationSnapshotPush(payload, 'machine-1', { accountId: 'requester', encryptionMode: 'plain' })).toEqual(payload);
        expect(projectActionOperationSnapshotPush(payload, 'machine-1', { accountId: 'requester', encryptionMode: 'e2ee' })).toBeNull();
        expect(projectActionOperationSnapshotPush(payload, 'machine-1', { accountId: 'custodian', encryptionMode: 'plain' })).toBeNull();
        expect(projectActionOperationSnapshotPush(payload, 'another-machine', { accountId: 'requester', encryptionMode: 'plain' })).toBeNull();
        expect(projectActionOperationSnapshotPush({ ...payload, content: { t: 'plain', v: { ...snapshot, unexpected: true } } },
            'machine-1', { accountId: 'requester', encryptionMode: 'plain' })).toBeNull();
    });
    const ciphertext = sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'action_operation_snapshot',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
        payload: { operationId: 'operation-1' },
        randomBytes: (length) => new Uint8Array(length).fill(3),
    });
    const wrongKindCiphertext = sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'account_settings',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
        payload: { operationId: 'operation-1' },
        randomBytes: (length) => new Uint8Array(length).fill(3),
    });
    const currentV2ConfigurationCiphertext = sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        kind: 'qualified_connected_account_configuration',
        material: { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(7) },
        payload: { operationId: 'operation-1' },
        randomBytes: (length) => new Uint8Array(length).fill(3),
    });
    // Frozen from the Action writer at 59cc5917, tagged cli-v0.2.26 and
    // server-v0.2.27: released Action purpose and byte 9. Current is byte 23.
    const releasedActionCiphertext = 'oQkAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcxwrLzCUja6yOamXE3ADapM0LslY3VWIehebr9ZSnWkw==';

    it('forwards only the authenticated machine-bound encrypted domain', () => {
        expect(projectActionOperationSnapshotPush({
            v: 1, machineId: 'machine-1', ciphertext,
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toEqual({
            type: 'action-operation-updated',
            machineId: 'machine-1',
            content: { t: 'encrypted', c: ciphertext },
        });
        expect(projectActionOperationSnapshotPush({
            v: 1, machineId: 'machine-2', ciphertext,
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toBeNull();
        expect(projectActionOperationSnapshotPush({
            v: 1, machineId: 'machine-1', ciphertext: 'not-an-envelope',
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toBeNull();
        expect(projectActionOperationSnapshotPush({
            v: 1, machineId: 'machine-1', ciphertext: wrongKindCiphertext,
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toBeNull();
        expect(projectActionOperationSnapshotPush({
            v: 1, machineId: 'machine-1', ciphertext: currentV2ConfigurationCiphertext,
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toBeNull();
        expect(projectActionOperationSnapshotPush({
            v: 1, machineId: 'machine-1', ciphertext: releasedActionCiphertext,
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toBeNull();
    });

    it('preserves the immutable cli-v0.2.26 producer and outward envelope', () => {
        expect(projectActionOperationSnapshotPush({
            type: 'action-operation-updated',
            machineId: 'machine-1',
            content: { t: 'encrypted', c: releasedActionCiphertext },
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toEqual({
            type: 'action-operation-updated',
            machineId: 'machine-1',
            content: { t: 'encrypted', c: releasedActionCiphertext },
        });
        expect(projectActionOperationSnapshotPush({
            type: 'action-operation-updated',
            machineId: 'machine-2',
            content: { t: 'encrypted', c: releasedActionCiphertext },
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toBeNull();
        expect(projectActionOperationSnapshotPush({
            type: 'action-operation-updated',
            machineId: 'machine-1',
            content: { t: 'plain', v: 'secret' },
        }, 'machine-1', { accountId: 'account-1', encryptionMode: 'e2ee' })).toBeNull();
    });
});
