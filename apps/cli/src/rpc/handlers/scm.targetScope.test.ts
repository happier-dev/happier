import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ScmBranchListResponseSchema, ScmRemoteResponseSchema, ScmStatusSnapshotResponseSchema } from '@happier-dev/protocol/scm';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { createScmBackendRegistry } from '@/scm/registry';
import { createTestGitRpcManager, createTestRpcManager, runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { accountSettingsParse } from '@happier-dev/protocol';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { withTempDir } from '@/testkit/fs/tempDir';

describe('registered SCM target scope', () => {
    it('reads the last-touch commit with a daemon Git identity and keeps the addressed identity on Describe', async () => {
        await withTempDir('scm-history-identity-', async cwd => {
            const daemonIdentity = { name: 'Daemon Person', email: 'daemon@example.test' };
            const addressedIdentity = { name: 'Code Person', email: 'code@example.test' };
            runGit(cwd, ['init']);
            await writeFile(join(cwd, 'one'), 'contents');
            runGit(cwd, ['add', 'one']);
            runGit(cwd, ['-c', 'user.name=Last Author', '-c', 'user.email=last@example.test', 'commit', '-m', 'Known last-touch']);
            setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: 'owner-account', loadedAtMs: 1,
                settings: accountSettingsParse({ scmGitIdentity: daemonIdentity }), settingsVersion: 1, settingsSecretsReadKeys: [] });
            try {
                const receiver = createTestGitRpcManager({ workingDirectory: cwd, ownerAccountId: 'owner-account' });
                await expect(receiver.call(RPC_METHODS.SCM_HISTORY_ENTRIES, { cwd, folder: '', paths: ['one'] }))
                    .resolves.toMatchObject({ success: true, entries: [{ path: 'one', kind: 'commit', commit: { subject: 'Known last-touch' } }] });
                await expect(receiver.call(RPC_METHODS.SCM_BACKEND_DESCRIBE, { cwd, gitIdentity: addressedIdentity }))
                    .resolves.toMatchObject({ success: true, gitIdentityResolution: { source: 'person', identity: addressedIdentity } });
            } finally { resetActiveAccountSettingsSnapshotForTests(); }
        });
    });

    it('refuses Agent local dispatch before an arbitrary SCM root while preserving trusted host dispatch', async () => {
        await withTempDir('scm-local-requester-', async workingDirectory => {
            const receiver = createTestRpcManager({ workingDirectory, registry: createScmBackendRegistry([]) });
            await expect(receiver.invokeLocal(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: workingDirectory }, {
                localActionContext: { authority: 'account_automation' },
            })).resolves.toMatchObject({ errorCode: 'agent_isolation_unavailable' });
            await expect(receiver.invokeLocal(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: workingDirectory }))
                .resolves.toMatchObject({ success: true });
        });
    });
    it('refuses a misbound envelope and a Machine-denied or project-escaping root before dispatch, preserving valid and raw defaults', async () => {
        await withTempDir('scm-target-scope-', async directory => {
            const machineId = 'scm-scope-machine';
            const workingDirectory = join(directory, 'daemon');
            const projectDirectory = join(directory, 'project');
            const deniedDirectory = join(directory, 'outside-policy');
            await Promise.all([workingDirectory, projectDirectory, deniedDirectory].map(path => mkdir(path)));
            const receiver = createTestRpcManager({
                machineId,
                workingDirectory,
                registry: createScmBackendRegistry([]),
                accessPolicy: { kind: 'restrictedRoots', roots: [workingDirectory, projectDirectory] },
            });
            const target = (root: string) => ({ kind: 'machine' as const, machineId,
                project: { machineId, directory: root } });

            for (const input of [{}, { cwd: '' }, { cwd: workingDirectory }]) {
                const response = ScmStatusSnapshotResponseSchema.parse(await receiver.call(
                    RPC_METHODS.SCM_STATUS_SNAPSHOT,
                    createTargetedActionRpcRequestV1(input, target(deniedDirectory)),
                ));
                expect.soft(response, `denied root with ${JSON.stringify(input)}`)
                    .toMatchObject({ success: false, errorCode: 'INVALID_PATH' });
            }

            // The envelope names its receiving Machine; a misbound one is refused
            // outright. An allowed project root confines a Machine-allowed cwd.
            const misbound = { kind: 'machine' as const, machineId: 'different-machine',
                project: { machineId: 'different-machine', directory: projectDirectory } };
            expect(ScmStatusSnapshotResponseSchema.parse(await receiver.call(RPC_METHODS.SCM_STATUS_SNAPSHOT,
                createTargetedActionRpcRequestV1({ cwd: projectDirectory }, misbound))))
                .toMatchObject({ success: false, errorCode: 'INVALID_REQUEST' });
            expect(ScmStatusSnapshotResponseSchema.parse(await receiver.call(RPC_METHODS.SCM_STATUS_SNAPSHOT,
                createTargetedActionRpcRequestV1({ cwd: workingDirectory }, target(projectDirectory)))))
                .toMatchObject({ success: false, errorCode: 'INVALID_PATH' });

            // Other optional-cwd reads and mutations share the receiving registrar.
            // An empty real registry cannot mutate any repository if dispatch leaks.
            for (const method of [RPC_METHODS.SCM_BRANCH_LIST, RPC_METHODS.SCM_REMOTE_FETCH]) {
                for (const input of [{}, { cwd: '' }]) {
                    const result = await receiver.call(method, createTargetedActionRpcRequestV1(input, target(deniedDirectory)));
                    const response = method === RPC_METHODS.SCM_BRANCH_LIST
                        ? ScmBranchListResponseSchema.parse(result) : ScmRemoteResponseSchema.parse(result);
                    expect.soft(response, `${method} with ${JSON.stringify(input)}`)
                        .toMatchObject({ success: false, errorCode: 'INVALID_PATH' });
                }
            }

            for (const input of [{}, { cwd: '' }]) {
                const scoped = ScmStatusSnapshotResponseSchema.parse(await receiver.call(
                    RPC_METHODS.SCM_STATUS_SNAPSHOT, createTargetedActionRpcRequestV1(input, target(projectDirectory)),
                ));
                expect(scoped).toMatchObject({ success: true,
                    snapshot: { projectKey: `${projectDirectory}:${projectDirectory}` } });
                const raw = ScmStatusSnapshotResponseSchema.parse(await receiver.call(RPC_METHODS.SCM_STATUS_SNAPSHOT, input));
                expect(raw).toMatchObject({ success: true,
                    snapshot: { projectKey: `${workingDirectory}:${workingDirectory}` } });
            }
        });
    });
});
