import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { readCloudEnvironmentCredentialRef, translateAgentCloudLabel } from '@/agents/registry/agentCloudDeclarationPresentation';
import { resolveAgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { t } from '@/text';
import { AgentCloudEnvironmentFields, readCloudDefaultRepository } from './AgentCloudEnvironmentFields';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({
    createFrontDoorActionExecute: () => execute,
}));

vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock(),
);

const accessRefusal = {
    ok: false,
    errorCode: 'requester_account_material_unavailable',
    error: 'requester_account_material_unavailable',
    failureCause: {
        phase: 'execution_authorization',
        errorClass: 'RpcError',
        errorCode: 'requester_account_material_unavailable',
        nativeErrorReason: 'effective_machine_access_class_unavailable',
        httpStatus: null,
    },
} as const;

describe('Cloud environment fields', () => {
    it('loads environments from an installed Agent’s declared Action and uses a manual ID when omitted', async () => {
        const actionId = 'acme.third-agent/actions/saved-workspaces';
        const fieldPath = 'workspaceChoice';
        const credentialService = { pluginId: 'acme.third-agent', localId: 'workspace-account' };
        const options = { actionId, fieldPath, credentialService } as const;
        const environment = {
            requiredKey: 'required',
            fields: [{ key: 'id', labelKey: 'environment', kind: 'text' as const, testId: 'third-agent-environment-id' }],
            selection: { kind: 'savedId' as const },
        };
        const discovery = {
            serverId: 'home',
            accountId: 'requester',
            machineId: 'machine',
            repositoryOrigin: 'https://github.com/acme/project',
            credentialRef: readCloudEnvironmentCredentialRef(options, {
                v: 2,
                bindingsByServiceId: {
                    [buildQualifiedPluginContributionKey(credentialService)]: { source: 'connected', selection: 'profile', profileId: 'selected-profile' },
                    'acme.other-agent/other-account': { source: 'connected', selection: 'profile', profileId: 'other-profile' },
                },
            }),
        };
        const onSelection = vi.fn();
        execute.mockImplementation(async (_id: string, input: { actionId?: string; fieldPath?: string }) =>
            input.actionId === actionId && input.fieldPath === fieldPath
                ? { ok: true, result: { actionId, fieldPath, optionsSourceId: null,
                    options: [{ value: { id: 'env_third', name: 'Third workspace', updatedAt: '2026-12-12', pinned: false, shared: true }, label: 'Third workspace' }] } }
                : { ok: false, errorCode: 'action_not_found', error: 'Could not list environments' });
        const render = (declared?: typeof options) => (
            <AgentCloudEnvironmentFields environment={{ ...environment, ...(declared ? { options: declared } : {}) }}
                discovery={discovery} savedId="" onSelection={onSelection} translate={key => key} />
        );
        const screen = await renderScreen(render());
        try {
            expect(screen.findByTestId('third-agent-environment-id')).not.toBeNull();
            expect(execute).not.toHaveBeenCalled();
            await screen.update(render(options));
            await screen.pressByTestIdAsync('new-session-cloud-environment.trigger');
            await screen.pressByTestIdAsync('new-session-cloud-environment:saved:env_third');
            expect(onSelection).toHaveBeenLastCalledWith({ savedEnvironmentId: 'env_third' });
            expect(execute).toHaveBeenLastCalledWith('action.options.resolve', {
                actionId,
                fieldPath,
                machineId: 'machine',
                draftInput: {
                    credentialRef: { service: credentialService, accountId: 'selected-profile' },
                    repositoryOrigin: discovery.repositoryOrigin,
                },
            }, expect.objectContaining({ expectedAccountId: 'requester', serverId: 'home' }));
        } finally {
            execute.mockReset();
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('keeps the first page selectable during a later refusal and retries only the refused cursor', async () => {
        const actionId = 'acme.third-agent/actions/saved-workspaces';
        const fieldPath = 'workspaceChoice';
        const environment = {
            requiredKey: 'required',
            fields: [{ key: 'id', labelKey: 'environment', kind: 'text' as const, testId: 'third-agent-environment-id' }],
            selection: { kind: 'savedId' as const },
            options: { actionId, fieldPath } as const,
        };
        const discovery = { serverId: 'home', accountId: 'requester', machineId: 'machine' };
        const onSelection = vi.fn();
        const actionPage = (id: string, name: string, nextCursor?: string) => ({
            ok: true,
            result: { actionId, fieldPath, optionsSourceId: null, options: [{ value: { id, name }, label: name }], nextCursor },
        });
        const refusalReason = t('machines.sharing.upgradeRequired', { machine: t('machines.sharing.accessClass.thisMachine') });
        const pageTwo = createDeferred<typeof accessRefusal>();
        execute.mockResolvedValueOnce(actionPage('env_first', 'First workspace', 'next-page'))
            .mockReturnValueOnce(pageTwo.promise)
            .mockResolvedValueOnce(actionPage('env_second', 'Second workspace'));
        const cursors = () => execute.mock.calls.map(([, input]) => input.cursor);
        const screen = await renderScreen(<AgentCloudEnvironmentFields environment={environment}
            discovery={discovery} savedId="env_first" onSelection={onSelection} translate={key => key} />);
        try {
            expect(cursors()).toEqual([undefined]);
            expect(screen.getTextContent()).toContain('First workspace');

            await screen.pressByTestIdAsync('new-session-cloud-environment-load-more');
            expect(cursors()).toEqual([undefined, 'next-page']);
            expect(screen.getTextContent()).toContain('First workspace');
            await React.act(async () => pageTwo.resolve(accessRefusal));
            expect(screen.getTextContent()).toContain(refusalReason);
            await screen.pressByTestIdAsync('new-session-cloud-environment.trigger');
            await screen.pressByTestIdAsync('new-session-cloud-environment:saved:env_first');
            expect(onSelection).toHaveBeenLastCalledWith({ savedEnvironmentId: 'env_first' });

            await screen.pressByTestIdAsync('new-session-cloud-environment.trigger');
            await screen.pressByTestIdAsync('new-session-cloud-environment.footer');
            await React.act(async () => screen.changeTextByTestId('third-agent-environment-id', 'env_manual'));
            expect(onSelection).toHaveBeenLastCalledWith({ savedEnvironmentId: 'env_manual' });

            await screen.pressByTestIdAsync('new-session-cloud-environment-retry');
            expect(cursors()).toEqual([undefined, 'next-page', 'next-page']);
            expect(screen.getTextContent()).not.toContain(refusalReason);
            await screen.pressByTestIdAsync('new-session-cloud-environment.trigger');
            await screen.pressByTestIdAsync('new-session-cloud-environment:saved:env_second');
            expect(onSelection).toHaveBeenLastCalledWith({ savedEnvironmentId: 'env_second' });
            expect(onSelection.mock.calls).toHaveLength(3);
        } finally {
            execute.mockReset();
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('shows a typed first-page refusal beside Default and retries that page', async () => {
        const behavior = resolveAgentUiBehavior('codex');
        const cloud = behavior.cloud;
        if (!cloud?.environment.options) throw new Error('Codex saved environment options are missing');
        const { environment } = cloud;
        const { actionId, fieldPath } = cloud.environment.options;
        const defaultLabel = t('newSession.cloudWhere.defaultEnvironment', { agent: 'Codex' });
        const refusalReason = t('machines.sharing.upgradeRequired', { machine: t('machines.sharing.accessClass.thisMachine') });
        const issue = 'new-session-cloud-environment-unavailable';
        const retry = 'new-session-cloud-environment-retry';
        const emptyPage = { ok: true, result: { actionId, fieldPath, optionsSourceId: null, options: [] } };
        execute.mockResolvedValueOnce(emptyPage)
            .mockResolvedValueOnce(accessRefusal)
            .mockResolvedValueOnce(emptyPage);
        const onSelection = vi.fn();
        const render = (machineId: string) => (
            <AgentCloudEnvironmentFields environment={environment} savedId="" onSelection={onSelection}
                translate={translateAgentCloudLabel(behavior)} agentName="Codex"
                discovery={{ serverId: 'home', accountId: 'requester', machineId }} />
        );

        const screen = await renderScreen(render('empty-machine'));
        try {
            expect(screen.getTextContent()).toContain(defaultLabel);
            expect(screen.findByTestId(issue)).toBeNull();

            await screen.update(render('refusing-machine'));
            expect(screen.getTextContent()).toContain(defaultLabel);
            expect(screen.getTextContent()).toContain(refusalReason);
            expect(screen.getTextContent()).not.toContain(accessRefusal.errorCode);

            await screen.pressByTestIdAsync(retry);
            expect(execute).toHaveBeenLastCalledWith('action.options.resolve',
                { actionId, fieldPath, machineId: 'refusing-machine', draftInput: {} },
                expect.objectContaining({ expectedAccountId: 'requester', serverId: 'home' }));
            expect(screen.getTextContent()).toContain(defaultLabel);
            expect(screen.findByTestId(issue)).toBeNull();
            expect(screen.findByTestId(retry)).toBeNull();
            expect(onSelection).not.toHaveBeenCalled();
        } finally {
            execute.mockReset();
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('follows a later Factory selection and preserves edits when the draft echoes them', async () => {
        const environment = resolveAgentUiBehavior('droid').cloud?.environment;
        if (environment?.selection.kind !== 'savedId') throw new Error('Factory Cloud selection is missing');
        const fieldId = 'new-session-factory-cloud-workspace-id';
        const computer = environment.selection.choices?.find(choice => choice.id === 'computer');
        const onSelection = vi.fn();
        const render = (savedId: string) => <AgentCloudEnvironmentFields environment={environment}
            savedId={savedId} onSelection={onSelection} translate={key => key} />;
        const screen = await renderScreen(render('environment:old-workspace'));
        try {
            expect(screen.findByTestId(fieldId)?.props.value).toBe('old-workspace');
            await screen.update(render('computer:new-computer'));
            expect(screen.findByTestId(fieldId)?.props.value).toBe('new-computer');
            expect(screen.findByTestId(fieldId)?.props.accessibilityLabel).toBe(computer?.fieldLabelKey);

            await React.act(async () => screen.changeTextByTestId(fieldId, ' '));
            expect(onSelection).toHaveBeenLastCalledWith(undefined);
            await screen.update(render(''));
            expect(screen.findByTestId(fieldId)?.props.value).toBe(' ');
            expect(screen.findByTestId(fieldId)?.props.accessibilityLabel).toBe(computer?.fieldLabelKey);

            await React.act(async () => screen.changeTextByTestId(fieldId, ' next-computer '));
            expect(onSelection).toHaveBeenLastCalledWith({ savedEnvironmentId: 'computer:next-computer' });
            await screen.update(render('computer:next-computer'));
            expect(screen.findByTestId(fieldId)?.props.value).toBe(' next-computer ');

            await screen.pressByTestIdAsync('new-session-factory-cloud-target:environment');
            expect(onSelection).toHaveBeenLastCalledWith(undefined);
            await screen.update(render(''));
            await React.act(async () => screen.changeTextByTestId(fieldId, 'next-workspace'));
            expect(onSelection).toHaveBeenLastCalledWith({ savedEnvironmentId: 'environment:next-workspace' });
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('says in place when a typed value is not one the Cloud can use, and keeps the selection cleared', async () => {
        const behavior = resolveAgentUiBehavior('devin');
        const cloud = behavior.cloud;
        if (!cloud) throw new Error('Devin Cloud contribution is missing');
        const translate = translateAgentCloudLabel(behavior);
        const field = cloud.environment.fields.find(candidate => candidate.pattern);
        if (!field) throw new Error('Devin Cloud declares no patterned field');
        const label = translate(field.labelKey);
        const onSelection = vi.fn();
        const screen = await renderScreen(<AgentCloudEnvironmentFields environment={cloud.environment} savedId="" onSelection={onSelection} translate={translate} />);
        try {
            await React.act(async () => screen.changeTextByTestId(field.testId!, 'not an id'));
            expect(screen.getTextContent()).toContain(t('newSession.cloudFieldInvalid', { field: label }));
            expect(onSelection).toHaveBeenLastCalledWith(undefined);
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('offers the default environment first, an environment ID on request, and says what the folder gives the default', async () => {
        const behavior = resolveAgentUiBehavior('codex');
        const cloud = behavior.cloud;
        if (!cloud) throw new Error('Codex Cloud contribution is missing');
        const translate = translateAgentCloudLabel(behavior);
        const onSelection = vi.fn();
        const render = (repository: React.ComponentProps<typeof AgentCloudEnvironmentFields>['repository']) => (
            <AgentCloudEnvironmentFields environment={cloud.environment} savedId="" onSelection={onSelection}
                translate={translate} agentName="Codex" savedEnvironments={{ status: 'unavailable' }} repository={repository} />
        );
        const upstream = { name: 'upstream', fetchUrl: 'git@github.com:acme/shared.git' };
        const screen = await renderScreen(render(readCloudDefaultRepository('/home/test/storefront', '/home/test', { remotes: [
            upstream,
            { name: 'origin', fetchUrl: 'git@github.com:acme/storefront.git' },
        ] }, cloud.environment.defaultRepositoryOrigin)));
        try {
            expect(screen.getTextContent()).toContain(t('newSession.cloudWhere.defaultEnvironment', { agent: 'Codex' }));
            expect(screen.getTextContent()).toContain('github.com/acme/storefront');
            expect(screen.findByTestId('new-session-codex-cloud-environment-id')).toBeNull();
            await screen.update(render(readCloudDefaultRepository('/home/test/storefront', '/home/test', { remotes: [
                { name: 'origin', fetchUrl: 'ssh://git@ssh.github.com:443/acme/storefront.git' },
            ] }, cloud.environment.defaultRepositoryOrigin)));
            expect(screen.getTextContent()).toContain('github.com/acme/storefront');
            await screen.update(render(readCloudDefaultRepository('/home/test/notes', '/home/test', { remotes: [upstream] }, cloud.environment.defaultRepositoryOrigin)));
            expect(screen.getTextContent()).toContain(t('newSession.cloudWhere.noGitHubOrigin', { folder: '~/notes', agent: 'Codex' }));
            await screen.pressByTestIdAsync('new-session-cloud-environment.trigger');
            await screen.pressByTestIdAsync('new-session-cloud-environment.footer');
            await React.act(async () => screen.changeTextByTestId('new-session-codex-cloud-environment-id', 'env_68c1f2a9e4b7'));
            expect(onSelection).toHaveBeenLastCalledWith({ savedEnvironmentId: 'env_68c1f2a9e4b7' });
            // A pasted ID brings its own repository, so the folder's line goes.
            expect(screen.getTextContent()).not.toContain('~/notes');
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    function renderSavedEnvironment(
        savedId: string,
        savedEnvironments: React.ComponentProps<typeof AgentCloudEnvironmentFields>['savedEnvironments'],
        onSelection: React.ComponentProps<typeof AgentCloudEnvironmentFields>['onSelection'],
    ) {
        const behavior = resolveAgentUiBehavior('cursor');
        if (!behavior.cloud) throw new Error('Cursor Cloud contribution is missing');
        return <AgentCloudEnvironmentFields environment={behavior.cloud.environment} savedId={savedId}
            onSelection={onSelection} translate={translateAgentCloudLabel(behavior)} agentName="Cursor" savedEnvironments={savedEnvironments} />;
    }

    it('shows the saved row when the list resolves after reopening', async () => {
        const onSelection = vi.fn();
        const screen = await renderScreen(renderSavedEnvironment('env_ci', { status: 'loading' }, onSelection));
        try {
            await screen.update(renderSavedEnvironment('env_ci', { status: 'loaded', items: [{ id: 'env_ci', name: 'storefront-ci' }] }, onSelection));
            expect(screen.getTextContent()).toContain('storefront-ci');
            expect(screen.findByTestId('new-session-cursor-cloud-environment-id')).toBeNull();
            expect(onSelection).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('keeps the active environment visible through refusal, retry, and a list from another scope', async () => {
        const onSelection = vi.fn();
        const retry = vi.fn();
        const render = (savedEnvironments: React.ComponentProps<typeof AgentCloudEnvironmentFields>['savedEnvironments']) =>
            renderSavedEnvironment('env_ci', savedEnvironments, onSelection);
        const screen = await renderScreen(render({ status: 'loaded', items: [{ id: 'env_ci', name: 'storefront-ci' }] }));
        try {
            expect(screen.getTextContent()).toContain('storefront-ci');
            await screen.update(render({ status: 'unavailable', retry }));
            expect(screen.getTextContent()).toContain('env_ci');
            await screen.pressByTestIdAsync('new-session-cloud-environment-retry');
            expect(retry).toHaveBeenCalledOnce();
            await screen.update(render({ status: 'loading' }));
            expect(screen.getTextContent()).toContain('env_ci');
            await screen.update(render({ status: 'loaded', items: [{ id: 'env_docs', name: 'docs-site' }] }));
            expect(screen.getTextContent()).toContain('env_ci');
            expect(screen.getTextContent()).not.toContain('storefront-ci');
            expect(onSelection).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('lists the saved environments the resolver returned, and falls back to an ID with the reason when it cannot', async () => {
        const behavior = resolveAgentUiBehavior('cursor');
        const cloud = behavior.cloud;
        if (!cloud) throw new Error('Cursor Cloud contribution is missing');
        const translate = translateAgentCloudLabel(behavior);
        const onSelection = vi.fn();
        const retry = vi.fn();
        const render = (savedEnvironments: React.ComponentProps<typeof AgentCloudEnvironmentFields>['savedEnvironments']) => (
            <AgentCloudEnvironmentFields environment={cloud.environment} savedId="" onSelection={onSelection}
                translate={translate} agentName="Cursor" savedEnvironments={savedEnvironments} />
        );
        const screen = await renderScreen(render({ status: 'loaded', items: [
            { id: 'env_ci', name: 'storefront-ci', repository: 'acme/storefront' },
            { id: 'env_docs', name: 'docs-site' },
        ] }));
        try {
            expect(screen.findByTestId('new-session-cursor-cloud-environment-id')).toBeNull();
            await screen.pressByTestIdAsync('new-session-cloud-environment.trigger');
            await screen.pressByTestIdAsync('new-session-cloud-environment:saved:env_ci');
            expect(onSelection).toHaveBeenLastCalledWith({ savedEnvironmentId: 'env_ci' });
            // A fresh open whose list read was refused.
            await screen.update(React.cloneElement(render({ status: 'unavailable', failure: { ok: false, errorCode: 'provider_cursor_unavailable', error: 'Couldn’t load your Cursor environments.' }, retry }), { key: 'refused' }));
            expect(screen.getTextContent()).toContain('Couldn’t load your Cursor environments.');
            expect(screen.findByTestId('new-session-cursor-cloud-environment-id')).not.toBeNull();
            await screen.pressByTestIdAsync('new-session-cloud-environment-retry');
            expect(retry).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });
});
