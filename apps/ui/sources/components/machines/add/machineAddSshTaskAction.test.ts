import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
vi.mock('@/config', () => ({ config: { variant: 'production', identityVariant: 'stable' } }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const { storage } = await import('@/sync/domains/state/storageStore');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { readMachineAddFlowDraft, updateMachineAddFlowDraft, discardMachineAddFlowDraft } = await import('./machineAddFlowStore');
const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { createAccountSettingsScope } = await import('@/sync/domains/settings/scope/accountSettingsScope');
const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
// Load the real Action graph after its transport boundaries, during collection rather than a timed behavior case.
const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
const { createMachineAddSshTaskAction } = await import('./machineAddSshTaskAction');
const { Modal } = await import('@/modal');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { resolveRemoteSshBootstrapPrompt } = await import('@/components/systemTasks/remoteSshBootstrap/useRemoteSshBootstrapTask');
const sshPolicy = { v: 1 as const, actions: {}, approvalWaivedSurfaces: {
    'machines.add.ssh.start': ['ui' as const], 'machines.add.ssh.respond': ['ui' as const] } };

async function admitSsh(serverId: string, accountId: string) {
    const scope = createAccountSettingsScope(serverId, accountId);
    if (!scope) throw new Error('Invalid SSH fixture Account scope');
    await storage.getState().activateSettingsScope(scope);
    storage.getState().activateProfileScope(scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { actionsSettingsV1: sshPolicy } }, version: 1 } });
    storage.setState({ settingsScope: scope, profileScope: scope,
        settings: { ...storage.getState().settings, actionsSettingsV1: sshPolicy }, machineListByServerId: { [serverId]: [] } });
}
beforeEach(async () => { await harness.reset(); });
afterEach(() => { discardMachineAddFlowDraft(); publishAppliedActiveServerRuntimeAvailability(false); standardCleanup(); });
describe('standalone SSH enrollment Actions', () => {
    it.each(['answers', 'cancels the task', 'retires the Account'] as const)('handles native SSH secrets when the person %s', async (scenario) => {
        const previous = storage.getState();
        const serverId = await harness.addHome({ serverUrl: 'https://native-prompts.example.test', name: 'Native prompts', accountId: 'alice' });
        const manual = createManualSystemTaskRunner('native');
        const prompt = vi.mocked(Modal.prompt);
        prompt.mockClear();
        const passphrase = createDeferred<string>();
        vi.stubGlobal('isTauri', true);
        try {
            await setActiveServerId(serverId);
            await admitSsh(serverId, 'alice');
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineAddSshTaskAction: createMachineAddSshTaskAction(manual.runner) }));
            const context = { surface: 'ui', authority: 'present_user', serverId, actionsSettings: normalizeActionsSettingsV1(sshPolicy) } as const;
            const taskId = 'personal-home-task-1';
            expect(await executor.execute('machines.add.ssh.start', { serverId, host: 'server', username: 'root', authMode: 'keyfile',
                identityFilePath: '/keys/setup' }, context)).toEqual({ ok: true, result: { taskId } });
            prompt.mockReturnValueOnce(passphrase.promise);
            const keyPrompt = { type: 'prompt', stepId: 'ssh.auth', tsMs: 10, data: {
                kind: 'ssh.privateKeyPassphrase', promptId: 'key-1', host: 'server', port: 22, username: 'root',
                keyLabel: '/keys/setup', attemptsRemaining: null,
            } };
            manual.emitEvent(taskId, keyPrompt);
            manual.emitEvent(taskId, keyPrompt);
            await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
            expect(prompt.mock.calls[0]?.[2]).toMatchObject({ inputType: 'secure-text' });

            if (scenario !== 'answers') {
                if (scenario === 'cancels the task') {
                    expect(await executor.execute('machines.add.ssh.cancel', { taskId }, context)).toMatchObject({ ok: true });
                } else {
                    await harness.switchAccount(serverId, 'bob');
                    await admitSsh(serverId, 'bob');
                }
                await vi.waitFor(() => expect(manual.bridge.cancel).toHaveBeenCalledWith(taskId));
                passphrase.resolve('fixture-late-passphrase');
                await passphrase.promise;
                expect(manual.bridge.respond).not.toHaveBeenCalled();
                return;
            }

            passphrase.resolve('fixture-key-passphrase');
            await vi.waitFor(() => expect(manual.bridge.respond).toHaveBeenCalledExactlyOnceWith(taskId, { passphrase: 'fixture-key-passphrase' }));
            prompt.mockResolvedValueOnce('fixture-interactive-answer');
            const interactivePrompt = { type: 'prompt', stepId: 'ssh.auth', tsMs: 20, data: {
                kind: 'ssh.keyboardInteractive', promptId: 'interactive-1', host: 'server', port: 22, username: 'root',
                name: null, instruction: null, prompts: [{ id: 'one-time-code', label: 'One-time code', echo: false }],
            } };
            manual.emitEvent(taskId, interactivePrompt);
            manual.emitEvent(taskId, interactivePrompt);
            await vi.waitFor(() => expect(manual.bridge.respond).toHaveBeenCalledTimes(2));
            expect(manual.bridge.respond).toHaveBeenLastCalledWith(taskId, {
                keyboardInteractiveAnswers: [{ id: 'one-time-code', value: 'fixture-interactive-answer' }],
            });
            expect(prompt.mock.calls[1]?.[2]).toMatchObject({ inputType: 'secure-text' });

            manual.emitEvent(taskId, { type: 'prompt', stepId: 'ssh.auth', tsMs: 30, message: 'Password needed',
                data: { kind: 'ssh.password', target: 'server' } });
            const status = await executor.execute('machines.add.ssh.status', { taskId }, context);
            expect(status).toMatchObject({ ok: true, result: { awaitingInput: true, prompt: { kind: 'ssh.password' } } });
            expect(prompt).toHaveBeenCalledTimes(2);
            expect(manual.bridge.respond).toHaveBeenCalledTimes(2);
            const retained = JSON.stringify([readMachineAddFlowDraft(), manual.runner.getSnapshot(taskId), manual.bridge.start.mock.calls, status]);
            expect(retained).not.toMatch(/fixture-key-passphrase|fixture-interactive-answer/);
        } finally {
            passphrase.resolve('');
            discardMachineAddFlowDraft(); storage.setState(previous); vi.unstubAllGlobals();
        }
    });

    it('keeps immutable draft identity across an in-place public draft edit and desktop continuation', async () => {
        const previous = storage.getState();
        const serverId = await harness.addHome({ serverUrl: 'https://immutable-identity.example.test', name: 'Immutable identity', accountId: 'alice' });
        const manual = createManualSystemTaskRunner('tauri');
        vi.stubGlobal('isTauri', true);
        try {
            await setActiveServerId(serverId);
            await admitSsh(serverId, 'alice');
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineAddSshTaskAction: createMachineAddSshTaskAction(manual.runner) }));
            const context = { surface: 'ui', authority: 'present_user', serverId, actionsSettings: normalizeActionsSettingsV1(sshPolicy) } as const;
            const enrollmentIdentity = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server',
                adminAccessAtCreation: 'ask', administrator: { username: 'operator' } } as const;
            expect(await executor.execute('machines.add.ssh.start', { serverId, host: 'server', username: 'root', authMode: 'keyfile',
                identityFilePath: '/keys/setup', enrollmentIdentity }, context)).toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            const editableIdentity = readMachineAddFlowDraft().sshDraft.enrollmentIdentity;
            if (editableIdentity?.kind !== 'dedicatedDaemonUser' || !editableIdentity.administrator) throw new Error('Expected reviewed public draft');
            editableIdentity.administrator.username = 'another-operator';
            manual.emitEvent('personal-home-task-1', { type: 'prompt', message: 'Approve enrollment', data: { kind: 'auth.approveRemoteProvisioning', publicKey: 'key' } });
            manual.emitResult('personal-home-task-1', { protocolVersion: 1, taskId: 'personal-home-task-1', ok: false,
                error: { code: 'prompt_required', message: 'Approval required' } });
            expect(await executor.execute('machines.add.ssh.respond', { taskId: 'personal-home-task-1',
                answer: { kind: 'auth.approveRemoteProvisioning', approved: true } }, context)).toEqual({ ok: true, result: { taskId: 'personal-home-task-2' } });
            expect(manual.bridge.start.mock.calls.at(-1)?.[0]).toMatchObject({ params: { enrollmentIdentity, expectedAccountId: 'alice' } });
            expect(readMachineAddFlowDraft().sshTask?.sshSubmission?.draft.enrollmentIdentity).toEqual(enrollmentIdentity);
        } finally { discardMachineAddFlowDraft(); storage.setState(previous); vi.unstubAllGlobals(); }
    });

    it.each(['signs out first', 'is replaced directly'] as const)('starts empty for the next person at the same Home when the earlier one %s', async departure => {
        const previous = storage.getState();
        const serverUrl = 'https://shared-computer.example.test';
        const serverId = await harness.addHome({ serverUrl, name: 'Shared computer', accountId: 'alice' });
        const manual = createManualSystemTaskRunner('native');
        try {
            await setActiveServerId(serverId);
            await admitSsh(serverId, 'alice');
            const target = { host: 'server', username: 'root', authMode: 'password' } as const;
            updateMachineAddFlowDraft(draft => ({ ...draft, serverId, path: 'ssh', sshDraft: { ...draft.sshDraft, ...target, password: 'fixture-first-person-password' } }));
            await harness.switchAccount(serverId, 'alice');
            expect(readMachineAddFlowDraft().sshDraft).toMatchObject({ ...target, password: 'fixture-first-person-password' });

            if (departure === 'signs out first') await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
            await harness.switchAccount(serverId, 'bob');
            await admitSsh(serverId, 'bob');
            expect(readMachineAddFlowDraft()).toMatchObject({ serverId: null, path: null, sshDraft: { host: '', username: '', password: '' } });

            vi.stubGlobal('isTauri', true);
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineAddSshTaskAction: createMachineAddSshTaskAction(manual.runner) }));
            const context = { surface: 'ui', authority: 'present_user', serverId, actionsSettings: normalizeActionsSettingsV1(sshPolicy) } as const;
            expect(await executor.execute('machines.add.ssh.start', { serverId, ...target }, context)).toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            manual.emitEvent('personal-home-task-1', { type: 'prompt', message: 'Password', data: { kind: 'ssh.password', promptId: 'password-1' } });
            expect(resolveRemoteSshBootstrapPrompt(manual.runner.getSnapshot('personal-home-task-1'))?.kind).toBe('ssh.password');
            expect(manual.bridge.respond).not.toHaveBeenCalled();
        } finally { discardMachineAddFlowDraft(); storage.setState(previous); vi.unstubAllGlobals(); }
    });

    it.each([
        { label: 'padded', password: '  fixture-ssh  ' },
        { label: 'spaces only', password: '   ' },
        { label: 'empty', password: '' },
    ])('handles a $label draft when a standalone setup task prompts', async ({ password }) => {
        const previous = storage.getState();
        const serverId = await harness.addHome({ serverUrl: 'https://ssh-password.example.test', name: 'SSH password', accountId: 'alice' });
        const manual = createManualSystemTaskRunner('tauri');
        vi.stubGlobal('isTauri', true);
        try {
            await setActiveServerId(serverId);
            await admitSsh(serverId, 'alice');
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineAddSshTaskAction: createMachineAddSshTaskAction(manual.runner) }));
            const context = { surface: 'ui', authority: 'present_user', serverId, actionsSettings: normalizeActionsSettingsV1(sshPolicy) } as const;
            const target = { host: 'server', username: 'root', authMode: 'password' } as const;
            updateMachineAddFlowDraft(draft => ({ ...draft, serverId, path: 'ssh', sshDraft: { ...draft.sshDraft, ...target, password } }));
            const taskId = 'personal-home-task-1';
            expect(await executor.execute('machines.add.ssh.start', { serverId, ...target }, context)).toEqual({ ok: true, result: { taskId } });
            manual.emitEvent(taskId, { type: 'prompt', message: 'Password', data: { kind: 'ssh.password' } });
            const respond = () => executor.execute('machines.add.ssh.respond', { taskId, answer: { kind: 'ssh.password' } }, context);
            if (password === '') {
                expect(manual.bridge.respond).not.toHaveBeenCalled();
                expect(await respond()).toMatchObject({ ok: false });
                expect(manual.bridge.respond).not.toHaveBeenCalled();
            } else {
                expect(manual.bridge.respond).toHaveBeenCalledExactlyOnceWith(taskId, { password });
                expect(await respond()).toMatchObject({ ok: true });
                expect(manual.bridge.respond).toHaveBeenLastCalledWith(taskId, { password });
            }
        } finally { discardMachineAddFlowDraft(); storage.setState(previous); vi.unstubAllGlobals(); }
    });

    it('keeps the form when an Account leaves another Home', async () => {
        const serverId = await harness.addHome({ serverUrl: 'https://form-home.example.test', name: 'Form Home', accountId: 'alice' });
        const otherId = await harness.addHome({ serverUrl: 'https://other-home.example.test', name: 'Other Home', accountId: 'alice-elsewhere' });
        updateMachineAddFlowDraft(draft => ({ ...draft, serverId, path: 'ssh', sshDraft: { ...draft.sshDraft, host: 'server' } }));
        await harness.switchAccount(otherId, 'bob');
        expect(readMachineAddFlowDraft()).toMatchObject({ serverId, sshDraft: { host: 'server' } });
    });

    it('retires aborted establishment without delivering its password and obtains a fresh answer from the same prompt', async () => {
        const previous = storage.getState();
        const serverId = await harness.addHome({ serverUrl: 'https://retired-establish.example.test', name: 'Retired establishment', accountId: 'alice' });
        const manual = createManualSystemTaskRunner('native');
        vi.stubGlobal('isTauri', true);
        try {
            await setActiveServerId(serverId);
            await admitSsh(serverId, 'alice');
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineAddSshTaskAction: createMachineAddSshTaskAction(manual.runner) }));
            const context = { surface: 'ui', authority: 'present_user', serverId, actionsSettings: normalizeActionsSettingsV1(sshPolicy) } as const;
            expect(await executor.execute('machines.add.ssh.start', { serverId, host: 'server', authMode: 'keyfile', identityFilePath: '/keys/setup',
                enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server',
                    adminAccessAtCreation: 'ask', administrator: { username: 'operator' } } }, context))
                .toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            manual.emitEvent('personal-home-task-1', { type: 'prompt', message: 'Establish administrator', data: {
                kind: 'administrator.establish', promptId: 'establish-current', administratorUsername: 'operator' } });
            const response = { taskId: 'personal-home-task-1', answer: { kind: 'administrator.establish', promptId: 'establish-current' } };
            const entered = createDeferred<void>();
            const password = createDeferred<string | null>();
            vi.mocked(Modal.prompt).mockImplementationOnce(() => { entered.resolve(); return password.promise; });
            const invocation = new AbortController();
            const pending = executor.execute('machines.add.ssh.respond', response, { ...context, signal: invocation.signal });
            await entered.promise;
            invocation.abort();
            password.resolve('fixture-aborted-password');
            expect(await pending).toMatchObject({ ok: false, errorCode: 'continuation_retired' });
            expect(manual.bridge.respond).not.toHaveBeenCalled();
            expect(manual.runner.getSnapshot('personal-home-task-1')?.cancelRequested).toBe(false);
            vi.mocked(Modal.prompt).mockResolvedValueOnce('fixture-current-password');
            expect(await executor.execute('machines.add.ssh.respond', response, context)).toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            expect(manual.bridge.respond).toHaveBeenLastCalledWith('personal-home-task-1', { password: 'fixture-current-password' });
        } finally { discardMachineAddFlowDraft(); storage.setState(previous); vi.unstubAllGlobals(); }
    });

    it.each(['native', 'tauri'] as const)('captures standalone dedicated identity through the public SSH Action and %s continuation', async mode => {
        const previous = storage.getState();
        const serverId = await harness.addHome({ serverUrl: `https://identity-${mode}.example.test`, name: 'Identity', accountId: 'alice' });
        const manual = createManualSystemTaskRunner(mode);
        vi.stubGlobal('isTauri', true);
        try {
            await setActiveServerId(serverId);
            await admitSsh(serverId, 'alice');
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineAddSshTaskAction: createMachineAddSshTaskAction(manual.runner) }));
            const actionsSettings = normalizeActionsSettingsV1(sshPolicy);
            const context = { surface: 'ui', authority: 'present_user', serverId, actionsSettings } as const;
            const enrollmentIdentity = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'none' } as const;
            const start = await executor.execute('machines.add.ssh.start', { serverId, host: 'server', username: 'root', authMode: 'keyfile', identityFilePath: '/keys/setup', enrollmentIdentity }, context);
            expect(start).toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            expect(manual.bridge.start.mock.calls[0]?.[0]).toMatchObject({ kind: 'remote.ssh.bootstrapMachine.v1', params: { enrollmentIdentity } });
            updateMachineAddFlowDraft(draft => ({ ...draft, sshDraft: { ...draft.sshDraft,
                enrollmentIdentity: { kind: 'existingUser', role: 'personal' } } }));
            manual.emitEvent('personal-home-task-1', { type: 'prompt', message: 'Approve enrollment', data: { kind: 'auth.approveRemoteProvisioning', publicKey: 'key' } });
            if (mode === 'tauri') manual.emitResult('personal-home-task-1', { protocolVersion: 1, taskId: 'personal-home-task-1', ok: false, error: { code: 'prompt_required', message: 'Approval required' } });
            const continued = await executor.execute('machines.add.ssh.respond', { taskId: 'personal-home-task-1', answer: { kind: 'auth.approveRemoteProvisioning', approved: true } }, context);
            expect(continued).toEqual({ ok: true, result: { taskId: mode === 'native' ? 'personal-home-task-1' : 'personal-home-task-2' } });
            expect(readMachineAddFlowDraft().sshTask?.sshSubmission?.draft.enrollmentIdentity).toEqual(enrollmentIdentity);
            expect(manual.bridge.start.mock.calls.at(-1)?.[0]).toMatchObject({ params: { enrollmentIdentity } });
        } finally { discardMachineAddFlowDraft(); storage.setState(previous); vi.unstubAllGlobals(); }
    });

    it('uses unavailable presentation refusal before SSH and answers establishment only through the transient secure prompt', async () => {
        const previous = storage.getState();
        const serverId = await harness.addHome({ serverUrl: 'https://ask-identity.example.test', name: 'Ask identity', accountId: 'alice' });
        const manual = createManualSystemTaskRunner('native');
        vi.stubGlobal('isTauri', true);
        try {
            await setActiveServerId(serverId);
            await admitSsh(serverId, 'alice');
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineAddSshTaskAction: createMachineAddSshTaskAction(manual.runner) }));
            const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
                'machines.add.ssh.start': ['ui', 'agent'], 'machines.add.ssh.respond': ['ui', 'agent'], 'machines.add.ssh.status': ['ui'] } });
            const user = { surface: 'ui', authority: 'present_user', serverId, actionsSettings } as const;
            const unattended = { surface: 'agent', authority: 'account_automation', interactivePresentation: 'unavailable', serverId, actionsSettings } as const;
            const enrollmentIdentity = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server',
                adminAccessAtCreation: 'ask', administrator: { username: 'operator' } } as const;
            const input = { serverId, host: 'server', username: 'root', authMode: 'keyfile', identityFilePath: '/keys/setup', enrollmentIdentity };
            expect(await executor.execute('machines.add.ssh.start', input, unattended)).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
            expect(manual.bridge.start).not.toHaveBeenCalled();
            expect(await executor.execute('machines.add.ssh.start', { ...input, enrollmentIdentity: { ...enrollmentIdentity, administrator: { username: 'root' } } }, user))
                .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
            expect(manual.bridge.start).not.toHaveBeenCalled();
            expect(await executor.execute('machines.add.ssh.start', input, user)).toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            manual.emitEvent('personal-home-task-1', { type: 'prompt', message: 'Establish administrator', data: { kind: 'administrator.establish', promptId: 'establish-1', administratorUsername: 'operator' } });
            const answer = { taskId: 'personal-home-task-1', answer: { kind: 'administrator.establish', promptId: 'establish-1' } };
            expect(await executor.execute('machines.add.ssh.respond', answer, unattended)).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
            expect(await executor.execute('machines.add.ssh.respond', { ...answer, answer: { ...answer.answer, promptId: 'foreign-prompt' } }, user))
                .toMatchObject({ ok: false, errorCode: 'no_prompt' });
            expect(manual.bridge.respond).not.toHaveBeenCalled();
            vi.mocked(Modal.prompt).mockResolvedValueOnce('fixture-administrator-password');
            expect(await executor.execute('machines.add.ssh.respond', answer, user)).toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            expect(manual.bridge.respond).toHaveBeenLastCalledWith('personal-home-task-1', { password: 'fixture-administrator-password' });
            expect(vi.mocked(Modal.prompt).mock.calls.at(-1)?.[2]).toMatchObject({ inputType: 'secure-text' });
            const status = await executor.execute('machines.add.ssh.status', { taskId: 'personal-home-task-1' }, user);
            expect(JSON.stringify([readMachineAddFlowDraft(), status, manual.bridge.start.mock.calls])).not.toContain('fixture-administrator-password');
            expect(status).toMatchObject({ ok: true, result: { prompt: { kind: 'administrator.establish',
                promptId: 'establish-1', administratorUsername: 'operator', requiresPresentUser: true } } });
            const pendingPassword = createDeferred<string | null>();
            const promptEntered = createDeferred<void>();
            vi.mocked(Modal.prompt).mockImplementationOnce(() => { promptEntered.resolve(); return pendingPassword.promise; });
            manual.emitEvent('personal-home-task-1', { type: 'prompt', message: 'Establish administrator', data: {
                kind: 'administrator.establish', promptId: 'establish-2', administratorUsername: 'operator' } });
            const delayed = executor.execute('machines.add.ssh.respond', { ...answer, answer: { ...answer.answer, promptId: 'establish-2' } }, user);
            await promptEntered.promise;
            manual.emitEvent('personal-home-task-1', { type: 'prompt', message: 'Establish administrator', data: {
                kind: 'administrator.establish', promptId: 'establish-3', administratorUsername: 'operator' } });
            pendingPassword.resolve('fixture-retired-password');
            expect(await delayed).toMatchObject({ ok: false, errorCode: 'continuation_retired' });
            expect(manual.bridge.respond).not.toHaveBeenCalledWith('personal-home-task-1', { password: 'fixture-retired-password' });
            vi.mocked(Modal.prompt).mockResolvedValueOnce('fixture-fresh-password');
            expect(await executor.execute('machines.add.ssh.respond', { ...answer, answer: { ...answer.answer, promptId: 'establish-3' } }, user))
                .toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            expect(manual.bridge.respond).toHaveBeenLastCalledWith('personal-home-task-1', { password: 'fixture-fresh-password' });
            expect(JSON.stringify([readMachineAddFlowDraft(), manual.runner.getSnapshot('personal-home-task-1')])).not.toContain('fixture-fresh-password');
        } finally { discardMachineAddFlowDraft(); storage.setState(previous); vi.unstubAllGlobals(); }
    });

    it('keeps omitted identity personal even when another reviewed identity remains in the draft', async () => {
        const previous = storage.getState();
        const serverId = await harness.addHome({ serverUrl: 'https://personal-identity.example.test', name: 'Personal', accountId: 'alice' });
        const manual = createManualSystemTaskRunner('native');
        vi.stubGlobal('isTauri', true);
        try {
            await setActiveServerId(serverId);
            await admitSsh(serverId, 'alice');
            updateMachineAddFlowDraft(draft => ({ ...draft, serverId, sshDraft: { ...draft.sshDraft, host: 'personal', authMode: 'keyfile',
                enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'none' } } }));
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineAddSshTaskAction: createMachineAddSshTaskAction(manual.runner) }));
            expect(await executor.execute('machines.add.ssh.start', { serverId, host: 'personal', authMode: 'keyfile' }, {
                surface: 'ui', authority: 'present_user', serverId, actionsSettings: normalizeActionsSettingsV1(sshPolicy),
            })).toEqual({ ok: true, result: { taskId: 'personal-home-task-1' } });
            expect(manual.bridge.start.mock.calls[0]?.[0].params).not.toHaveProperty('enrollmentIdentity');
            expect(readMachineAddFlowDraft().sshTask?.sshSubmission?.draft.enrollmentIdentity).toBeUndefined();
        } finally { discardMachineAddFlowDraft(); storage.setState(previous); vi.unstubAllGlobals(); }
    });

});

