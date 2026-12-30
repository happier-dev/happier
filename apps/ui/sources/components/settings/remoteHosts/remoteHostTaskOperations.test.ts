import { expect, it } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createSystemTaskRunner } from '@/components/systemTasks/createSystemTaskRunner';
import { buildRemoteSshManageHostSystemTaskSpec } from '@/components/systemTasks/specs/remoteSsh/buildRemoteSshManageHostSystemTaskSpec';
import { resolveRemoteHostEffectiveSshConfig } from '@/sync/domains/remoteHosts/resolveRemoteHostEffectiveSshConfig';
import type { SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import { connectRemoteHostFromDevice, startAdmittedRemoteHostSystemTask, startRemoteHostMaintenanceTask } from './remoteHostTaskOperations';

it('cancels the accepted task if its captured Account retires before runner acceptance returns', async () => {
    const acceptance = createDeferred<string>();
    const canceled: string[] = [];
    // Only the process bridge is replaced; task admission/state remain real.
    const runner = createSystemTaskRunner({ mode: 'tauri', bridge: {
        start: () => acceptance.promise,
        subscribe: async () => () => {},
        cancel: async taskId => { canceled.push(taskId); },
        respond: async () => {},
    } });
    const spec = buildRemoteSshManageHostSystemTaskSpec({ action: 'testConnection', channel: 'stable',
        sshTarget: 'dev@example.test', sshPort: '', sshAuth: 'agent', identityFilePath: '', identityPrivateKey: '',
        sshConfigFilePath: '', sshPassword: '', knownHostsMode: 'app', serviceMode: 'user',
        relayRuntime: { channel: 'stable', mode: 'user' } });
    let current = true;
    const receipt = startAdmittedRemoteHostSystemTask({ runner,
        assertCurrent: () => { if (!current) throw new Error('account_retired'); } }, spec);
    current = false;
    acceptance.resolve('accepted-task');
    await expect(receipt).rejects.toThrow('account_retired');
    expect(runner.getSnapshot('accepted-task')).toMatchObject({ cancelRequested: true, status: 'canceling' });
    expect(canceled).toEqual(['accepted-task']);
});

it('retains a native task accepted after its caller stops observing while Account authority is still current', async () => {
    const acceptance = createDeferred<string>();
    const canceled: string[] = [];
    const observer = new AbortController();
    const runner = createSystemTaskRunner({ mode: 'tauri', bridge: {
        start: () => acceptance.promise, subscribe: async () => () => {},
        cancel: async taskId => { canceled.push(taskId); }, respond: async () => {},
    } });
    const spec = buildRemoteSshManageHostSystemTaskSpec({ action: 'testConnection', channel: 'stable',
        sshTarget: 'dev@example.test', sshPort: '', sshAuth: 'agent', identityFilePath: '', identityPrivateKey: '',
        sshConfigFilePath: '', sshPassword: '', knownHostsMode: 'app', serviceMode: 'user',
        relayRuntime: { channel: 'stable', mode: 'user' } });
    const admission = { runner, signal: observer.signal,
        assertCurrent: () => observer.signal.throwIfAborted(), assertAccountCurrent: () => {},
    };
    const receipt = startAdmittedRemoteHostSystemTask(admission, spec);
    observer.abort();
    acceptance.resolve('accepted-task');
    await expect(receipt).resolves.toEqual({ status: 'task_started', taskId: 'accepted-task' });
    expect(runner.getSnapshot('accepted-task')).toMatchObject({ cancelRequested: false, status: 'running' });
    expect(canceled).toEqual([]);
});

it.each([false, true])('starts desktop Connect with the saved key when no local identity file exists (local file: %s)', async (hasLocalFile) => {
    const started: SystemTaskSpec[] = [];
    const keyMaterial = 'test identity material';
    const runner = createSystemTaskRunner({ mode: 'tauri', bridge: {
        start: async spec => { started.push(spec); return 'desktop-tunnel'; },
        subscribe: async () => () => {},
        cancel: async () => {},
        respond: async () => {},
    } });
    await expect(connectRemoteHostFromDevice({
        runner, remoteHostId: 'host-a', serverId: 'home-a', assertCurrent: () => {},
        config: { sshTarget: 'dev@example.test', sshPort: 22, sshAuth: 'keyfile', sshConfigFilePath: '', password: '',
            identityPrivateKey: keyMaterial, identityFilePath: hasLocalFile ? '/device/identity' : '' },
    })).resolves.toEqual({ status: 'task_started', taskId: 'desktop-tunnel' });
    if (hasLocalFile) {
        expect(started[0]?.params).toMatchObject({ ssh: { identityFile: '/device/identity' } });
        expect(started[0]?.params).not.toHaveProperty('ssh.identityPrivateKey');
    } else {
        expect(started[0]?.params).toMatchObject({ ssh: { identityPrivateKey: keyMaterial } });
    }
});

it.each([
    { label: 'padded', password: '  fixture-ssh  ' },
    { label: 'spaces only', password: '   ' },
    { label: 'empty', password: '' },
])('uses a changed $label value when testing the connection again', async ({ password }) => {
    const started: SystemTaskSpec[] = [];
    const runner = createSystemTaskRunner({ mode: 'tauri', bridge: {
        start: async spec => { started.push(spec); return `connection-${started.length}`; },
        subscribe: async () => () => {},
        cancel: async () => {},
        respond: async () => {},
    } });
    const host = { id: 'host-a', name: 'Host', createdAt: 1, updatedAt: 1, lastUsedAt: null,
        ssh: { target: 'dev@example.test', authMode: 'password' as const,
            passwordSecretRef: 'happier:shared-secret:v1:ssh-password' } };
    let savedValue = 'previous-fixture';
    const testConnection = async () => {
        const config = await resolveRemoteHostEffectiveSshConfig({ remoteHost: host, localOverrides: null,
            secretMaterialAllowed: true, readSavedSecretValue: async () => ({ ok: true, value: savedValue }) });
        if (!config.ok) throw new Error(config.error.code);
        await startRemoteHostMaintenanceTask({ runner, action: 'testConnection', assertCurrent: () => {}, config: config.value });
    };
    await testConnection();
    savedValue = password;
    await testConnection();
    expect(started[0]?.params).toHaveProperty('ssh.password', 'previous-fixture');
    expect(started[1]?.params).toHaveProperty('action', 'testConnection');
    if (password === '') expect(started[1]?.params).not.toHaveProperty('ssh.password');
    else expect(started[1]?.params).toHaveProperty('ssh.password', password);
});
