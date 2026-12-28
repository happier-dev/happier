import { createManualSystemTaskRunner } from '@/dev/testkit/harness/manualSystemTaskRunner';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, renderHook } from '@/dev/testkit';
import type { SystemTaskRunState, SystemTaskRunner } from '@/components/systemTasks/types';
import type { SystemTaskEvent, SystemTaskResult, SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import type { RemoteHost } from '@/sync/domains/remoteHosts/remoteHostModel';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                textSecondary: '#666',
            },
        },
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));






function createDiscoveryRunner(): SystemTaskRunner {
    const snapshots = new Map<string, SystemTaskRunState | null>();
    const subscribers = new Map<string, Set<() => void>>();
    const publish = (taskId: string, snapshot: SystemTaskRunState | null) => {
        snapshots.set(taskId, snapshot);
        subscribers.get(taskId)?.forEach((notify) => notify());
    };
    function subscribe(taskId: string, listener: () => void): () => void;
    function subscribe(taskId: string, onEvent?: (event: SystemTaskEvent) => void, onResult?: (result: SystemTaskResult) => void): () => void;
    function subscribe(taskId: string, listenerOrOnEvent?: (() => void) | ((event: SystemTaskEvent) => void)): () => void {
        if (!listenerOrOnEvent) return () => {};
        const listener = listenerOrOnEvent as () => void;
        const listeners = subscribers.get(taskId) ?? new Set<() => void>();
        listeners.add(listener);
        subscribers.set(taskId, listeners);
        return () => {
            listeners.delete(listener);
        };
    }
    return {
        ...createManualSystemTaskRunner().runner,
        mode: 'tauri',
        start: vi.fn(async (spec: SystemTaskSpec) => {
            expect(spec.kind).toBe('local.ssh.discoverConfiguredHosts.v1');
            const taskId = 'discover-task';
            publish(taskId, {
                taskId,
                status: 'succeeded',
                currentStepId: null,
                latestMessage: null,
                awaitingInput: false,
                cancelRequested: false,
                events: [],
                result: {
                    protocolVersion: 1,
                    taskId,
                    ok: true,
                    data: [
                        {
                            id: 'ssh-config:devbox',
                            alias: 'devbox',
                            hostname: '10.0.0.5',
                            port: 2222,
                            username: 'ubuntu',
                            source: 'ssh-config',
                            sourcePath: '/Users/test/.ssh/config',
                        },
                    ],
                },
            } as SystemTaskRunState);
            return taskId;
        }),
        cancel: vi.fn(async () => undefined),
        respond: vi.fn(async () => undefined),
        getSnapshot: (taskId) => snapshots.get(taskId) ?? null,
        subscribe,
    };
}

async function renderEditor(
    runner: SystemTaskRunner,
    localOverrides: Readonly<{ sshConfigFilePath: string }> | null = null,
    remoteHost: RemoteHost | null = null,
) {
    const { RemoteHostEditorSections, useRemoteHostEditor } = await import('./RemoteHostForm');
    const editorSpy: { current: ReturnType<typeof useRemoteHostEditor> | null } = { current: null };
    function Harness() {
        const editor = useRemoteHostEditor({
            remoteHost, catalogRevision: remoteHost ? 1 : 'absent', localOverrides, secretMaterialAllowed: false,
        });
        editorSpy.current = editor;
        return React.createElement(RemoteHostEditorSections, {
            editor,
            remoteHost,
            savedRemoteHosts: [],
            systemTaskRunner: runner,
            secretMaterialAllowed: false,
        });
    }
    const screen = await renderScreen(React.createElement(Harness));
    return { screen, editorSpy };
}

// Load the real owner after boundaries during collection, outside behavior deadlines.
await import('./RemoteHostForm');

describe('RemoteHostEditorSections', () => {
    it('keeps the exact unsaved host identity across manual retry while a new editor owns a different identity', async () => {
        const { useRemoteHostEditor } = await import('./RemoteHostForm');
        const first = await renderHook(() => useRemoteHostEditor({ remoteHost: null, catalogRevision: 'absent',
            localOverrides: null, secretMaterialAllowed: false }));
        await act(async () => first.getCurrent().setState(current => ({ ...current, name: 'Retry host',
            sshDraft: { ...current.sshDraft, username: 'root', host: 'example.test' } })));
        const firstSubmission = first.getCurrent().buildSavePayload();
        expect(firstSubmission).not.toBeNull();
        if (!firstSubmission) throw new Error('Expected a ready draft');
        await act(async () => first.getCurrent().setState(current => ({ ...current, name: 'Edited before manual retry' })));
        expect(first.getCurrent().buildSavePayload()?.remoteHost.id).toBe(firstSubmission?.remoteHost.id);
        const second = await renderHook(() => useRemoteHostEditor({ remoteHost: null, catalogRevision: 'absent', localOverrides: null, secretMaterialAllowed: false }));
        await act(async () => second.getCurrent().setState(current => ({ ...current, name: 'Different draft',
            sshDraft: { ...current.sshDraft, username: 'root', host: 'example.test' } })));
        expect(second.getCurrent().buildSavePayload()?.remoteHost.id).not.toBe(firstSubmission?.remoteHost.id);
    });

    it.each([
        { label: 'padded', password: '  fixture-ssh  ' },
        { label: 'spaces only', password: '   ' },
        { label: 'empty', password: '' },
    ])('keeps a $label password out of the durable host and stages nonempty input for save', async ({ password }) => {
        const { useRemoteHostEditor } = await import('./RemoteHostForm');
        const hook = await renderHook(() => useRemoteHostEditor({ remoteHost: null, catalogRevision: 'absent', localOverrides: null, secretMaterialAllowed: true }));
        await act(async () => hook.getCurrent().setState(current => ({ ...current, name: 'Saved host', savePassword: true,
            sshDraft: { ...current.sshDraft, username: 'root', host: 'example.test', authMode: 'password', password } })));
        const payload = hook.getCurrent().buildSavePayload();
        expect(payload?.credentialChanges).toEqual(password === '' ? undefined : { password: { kind: 'new', value: password } });
        expect(payload?.remoteHost.ssh).not.toHaveProperty('passwordEnc');
        expect(JSON.stringify(payload?.remoteHost)).not.toContain('fixture-ssh');
    });

    it('retains captured references while credentials are unavailable and emits clear only for an explicit credential edit', async () => {
        const { useRemoteHostEditor } = await import('./RemoteHostForm');
        const remoteHost = { id: 'host-a', name: 'Host', ssh: { target: 'root@example.test', authMode: 'password' as const,
            passwordSecretRef: 'happier:shared-secret:v1:ssh-password' }, createdAt: 1, updatedAt: 1, lastUsedAt: null };
        const hook = await renderHook(({ allowed }: { allowed: boolean }) => useRemoteHostEditor({ remoteHost, catalogRevision: 4, localOverrides: null,
            secretMaterialAllowed: allowed }), { initialProps: { allowed: false } });
        expect(hook.getCurrent().buildSavePayload()).toMatchObject({ remoteHost: { ssh: { passwordSecretRef: remoteHost.ssh.passwordSecretRef } } });
        expect(hook.getCurrent().buildSavePayload()).not.toHaveProperty('credentialChanges');
        await hook.rerender({ allowed: true });
        await act(async () => hook.getCurrent().setState(current => ({ ...current, savePassword: false })));
        expect(hook.getCurrent().buildSavePayload()).toMatchObject({ credentialChanges: { password: { kind: 'clear' } } });
    });

    it.each(['add', 'edit'] as const)('keeps manual host entry available on mobile in %s mode', async mode => {
        const { runner, bridge } = createManualSystemTaskRunner('native');
        bridge.start.mockRejectedValue(new Error('Host discovery is unavailable.'));
        const remoteHost: RemoteHost | null = mode === 'edit' ? {
            id: 'existing-host', name: 'Existing host', ssh: { target: 'user@previous.example.test', authMode: 'password' },
            createdAt: 1, updatedAt: 1, lastUsedAt: null,
        } : null;
        const { screen } = await renderEditor(runner, null, remoteHost);

        const input = screen.findByTestId('remote-host-form-ssh-sshHostInput');
        expect(input).not.toBeNull();
        await act(async () => { input!.props.onChangeText('manual.example.test'); });
        expect(screen.findByTestId('remote-host-form-ssh-sshHostInput')?.props.value).toBe('manual.example.test');
        expect(bridge.start).not.toHaveBeenCalled();
        expect(screen.findByTestId('remote-host-form-configured-host-picker-refresh')).toBeNull();
    });

    it('saves only the selected alias when a populated SSH draft changes hosts', async () => {
        const { screen, editorSpy } = await renderEditor(createDiscoveryRunner());

        await flushHookEffects({ cycles: 3, turns: 3 });

        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const menu = screen.findAllByType(DropdownMenu).find(node =>
            node.props.items?.some((item: { id: string }) => item.id === 'ssh-config:devbox'));
        expect(menu).toBeTruthy();
        await act(async () => {
            editorSpy.current?.setState(current => ({
                ...current, sshDraft: { ...current.sshDraft, username: 'previous-user', host: 'devbox-old', port: '2200' },
            }));
        });
        const suggestions = screen.findAllByType(DropdownMenu).find(node =>
            node.props.items?.some((item: { id: string }) => item.id === 'ssh-config:devbox'));
        expect(suggestions).toBeTruthy();
        await act(async () => {
            suggestions!.props.onSelect('ssh-config:devbox');
        });

        // Only the alias: OpenSSH reads user, port and everything else for it from the person's own config.
        expect(screen.findByTestId('remote-host-form-ssh-sshUsernameInput')?.props.value).toBe('');
        expect(screen.findByTestId('remote-host-form-ssh-sshHostInput')?.props.value).toBe('devbox');
        expect(screen.findByTestId('remote-host-form-ssh-sshPortInput')?.props.value).toBe('');
        await act(async () => editorSpy.current?.setState(current => ({ ...current, name: 'Devbox' })));
        expect(editorSpy.current?.buildSavePayload()).toMatchObject({
            remoteHost: { ssh: { target: 'devbox', port: null } }, localOverrides: null,
        });
        // Picking a suggestion fills the draft; nothing is saved until the page's Save.
        expect(editorSpy.current?.dirty).toBe(true);
    });

    it.each([
        { saved: '/Users/test/.ssh/config', kept: null },
        { saved: '/Users/test/own-config', kept: { sshConfigFilePath: '/Users/test/own-config' } },
    ])('drops only the config file that an earlier pick had saved: $saved', async ({ saved, kept }) => {
        const { screen, editorSpy } = await renderEditor(createDiscoveryRunner(), { sshConfigFilePath: saved });
        await flushHookEffects({ cycles: 3, turns: 3 });
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const menu = screen.findAllByType(DropdownMenu).find(node =>
            node.props.items?.some((item: { id: string }) => item.id === 'ssh-config:devbox'));
        await act(async () => { menu!.props.onSelect('ssh-config:devbox'); });
        await act(async () => editorSpy.current?.setState(current => ({ ...current, name: 'Devbox' })));
        expect(editorSpy.current?.buildSavePayload()?.localOverrides).toEqual(kept);
    });
});
