import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createManualSystemTaskRunner } from '@/dev/testkit/harness/manualSystemTaskRunner';
import { startRemoteSshBootstrapTask } from './remoteSshBootstrapTask';
import { useRemoteSshBootstrapTask } from './useRemoteSshBootstrapTask';

// The native navigation SDK is not exercised by this OS-task boundary test. The
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
// package router stub does not resolve this SDK subpath imported by the app shell.
vi.mock('expo-router/build/link/href', () => ({ resolveHref: vi.fn() }));
// App/build environment is a boundary; task construction and release-ring selection remain real.
const appConfig = vi.hoisted(() => ({ variant: 'production', identityVariant: 'stable' }));
vi.mock('@/config', () => ({ config: appConfig }));
// Canonical UI presentation boundaries; internal task/feed/arrival decisions remain real.
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

afterEach(() => {
    appConfig.identityVariant = 'stable';
    standardCleanup();
});

describe('alpha SSH task admission', () => {
    it.each(['native', 'tauri'] as const)('builds the machine and Personal Home specs for %s', async mode => {
        appConfig.identityVariant = 'alpha';
        const { runner, bridge } = createManualSystemTaskRunner(mode);
        const form = {
            sshUsername: 'ops', sshHost: 'build-box', sshPort: '', sshAuth: 'agent' as const,
            sshPassword: '', identityFilePath: '', identityPrivateKey: '', installRelayRuntime: false,
        };
        const target = { runner, relayUrl: 'https://home.example.test' };

        await startRemoteSshBootstrapTask(target, form);
        await startRemoteSshBootstrapTask({ ...target, intent: 'personalHome.create' }, form);

        expect(bridge.start).toHaveBeenNthCalledWith(1, expect.objectContaining({
            kind: 'remote.ssh.bootstrapMachine.v1',
            params: expect.objectContaining({ channel: 'alpha' }),
        }));
        expect(bridge.start).toHaveBeenNthCalledWith(2, expect.objectContaining({
            kind: 'remote.ssh.manageHost.v1',
            params: expect.objectContaining({
                action: 'personalHome.create', channel: 'alpha', relayRuntime: { channel: 'alpha', mode: 'user' },
            }),
        }));
    });
});

describe('retained SSH task', () => {
    it('hands admitted credentials to the task without reusing them for a later UI password prompt', async () => {
        const manual = createManualSystemTaskRunner('native');
        const form = { sshUsername: '', sshHost: 'build-box', sshPort: '', sshAuth: 'password' as const,
            sshPassword: '  private-reference-value  ', passwordSource: 'saved_host' as const, identityFilePath: '', identityPrivateKey: '', installRelayRuntime: false };
        const hook = await renderHook(() => useRemoteSshBootstrapTask({ runner: manual.runner, relayUrl: 'https://home.example.test' }));
        let taskId = '';
        await act(async () => { taskId = await hook.getCurrent().start(form, spec => manual.runner.start(spec)); });
        expect(manual.bridge.start).toHaveBeenCalledWith(expect.objectContaining({
            params: expect.objectContaining({ ssh: expect.objectContaining({ password: '  private-reference-value  ' }) }),
        }));
        await act(async () => manual.emitEvent(taskId, { type: 'prompt', message: 'Password needed',
            data: { kind: 'ssh.password', target: 'build-box' } }));
        expect(hook.getCurrent().prompt?.kind).toBe('ssh.password');
        expect(manual.bridge.respond).not.toHaveBeenCalled();
    });

    it.each([
        { label: 'padded', password: '  fixture-ssh  ' },
        { label: 'spaces only', password: '   ' },
        { label: 'empty', password: '' },
    ])('handles a $label draft at bootstrap admission and on automatic response', async ({ password }) => {
        const manual = createManualSystemTaskRunner('native');
        const form = { sshUsername: '', sshHost: 'build-box', sshPort: '', sshAuth: 'password' as const,
            sshPassword: password, passwordSource: 'draft' as const, identityFilePath: '', identityPrivateKey: '', installRelayRuntime: false };
        const hook = await renderHook(() => useRemoteSshBootstrapTask({ runner: manual.runner, relayUrl: 'https://home.example.test' }));
        let taskId = '';
        await act(async () => { taskId = await hook.getCurrent().start(form); });
        const spec = manual.bridge.start.mock.calls[0]?.[0];
        if (password === '') expect(spec?.params).not.toHaveProperty('ssh.password');
        else expect(spec?.params).toHaveProperty('ssh.password', password);
        await act(async () => manual.emitEvent(taskId, { type: 'prompt', message: 'Password needed',
            data: { kind: 'ssh.password', target: 'build-box' } }));
        if (password === '') expect(manual.bridge.respond).not.toHaveBeenCalled();
        else expect(manual.bridge.respond).toHaveBeenCalledExactlyOnceWith(taskId, { password });
        await hook.unmount();
    });

    it.each([
        { label: 'padded', password: '  fixture-ssh  ' },
        { label: 'spaces only', password: '   ' },
    ])('resumes a native prompt and sends a $label password manually', async ({ password }) => {
        const manual = createManualSystemTaskRunner('native');
        const form = {
            sshUsername: '', sshHost: 'build-box', sshPort: '', sshAuth: 'password' as const,
            sshPassword: '', identityFilePath: '', identityPrivateKey: '', installRelayRuntime: false,
        };
        const first = await renderHook(() => useRemoteSshBootstrapTask({ runner: manual.runner, relayUrl: 'https://home.example.test' }));
        let taskId = '';
        await act(async () => { taskId = await first.getCurrent().start(form); });
        await first.unmount();
        const resumed = await renderHook(() => useRemoteSshBootstrapTask({
            runner: manual.runner, relayUrl: 'https://home.example.test', taskId,
        }));
        await act(async () => manual.emitEvent(taskId, {
            type: 'prompt', message: 'Password needed', data: { kind: 'ssh.password', target: 'build-box' },
        }));
        expect(resumed.getCurrent().prompt?.kind).toBe('ssh.password');
        await expect(resumed.getCurrent().answerPasswordPrompt(form)).rejects.toThrow('SSH password is required.');
        expect(manual.bridge.respond).not.toHaveBeenCalled();
        await act(async () => resumed.getCurrent().answerPasswordPrompt({ ...form, sshPassword: password }));
        expect(manual.bridge.respond).toHaveBeenCalledWith(taskId, { password });
        await act(async () => manual.emitResult(taskId, { protocolVersion: 1, taskId, ok: true, data: { machineId: 'ssh-machine' } }));
        expect(resumed.getCurrent().completedMachineId).toBe('ssh-machine');
        expect(resumed.getCurrent().prompt).toBeNull();
        expect(resumed.getCurrent().activeTaskSnapshot?.awaitingInput).toBe(false);
        await resumed.unmount();
    });

    it.each([
        [{ kind: 'auth.approveRemoteProvisioning', publicKey: 'remote-key' }, { approved: true }],
        [{ kind: 'ssh.trustHost', host: 'build-box', target: 'build-box', port: 22, keyType: 'ssh-ed25519', fingerprint: 'SHA256:remote' }, { trusted: true }],
    ])('answers the waiting desktop task for $kind instead of starting the set-up again', async (data, answer) => {
        const manual = createManualSystemTaskRunner('tauri');
        const form = {
            sshUsername: '', sshHost: 'build-box', sshPort: '', sshAuth: 'agent' as const,
            sshPassword: '', identityFilePath: '', identityPrivateKey: '', installRelayRuntime: false,
        };
        const hook = await renderHook(() => useRemoteSshBootstrapTask({ runner: manual.runner, relayUrl: 'https://home.example.test' }));
        let taskId = '';
        await act(async () => { taskId = await hook.getCurrent().start(form); });
        await act(async () => manual.emitEvent(taskId, { type: 'prompt', message: 'Continue?', data }));
        let continued = '';
        await act(async () => { continued = await hook.getCurrent().continueAfterPrompt(form); });
        // The computer makes a new sign-in key for each run, so only this run can use the answer.
        expect(continued).toBe(taskId);
        expect(manual.bridge.respond).toHaveBeenCalledWith(taskId, answer);
        expect(manual.bridge.cancel).not.toHaveBeenCalled();
        expect(manual.bridge.start).toHaveBeenCalledTimes(1);
        await hook.unmount();
    });
});
