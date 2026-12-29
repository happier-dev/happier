import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRoleSelectionV1} from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { type RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { PromptLibraryRowReadResponseV1Schema, sealPromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));

const ROLE_OVERRIDES_PATH = '/v1/account/entity-rows/prompt-library/role-overrides';
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { WorkflowAcceptedRunRoles, WorkflowRunRoles, useWorkflowRunRoleSelections } = await import('./WorkflowRunRoles');
let disposeLoader: (() => void) | undefined;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

await loadSyncSingletonForTests();

const definition = createWorkflowDefinitionFixture({ defaults: { roleId: 'portable_builder' }, roles: [{
    roleId: 'portable_builder', name: 'Accepted builder', instructions: roleInstructionsFromTextV1('Build carefully'), runsAs: { kind: 'session' },
}] });

describe('workflow run role controls', () => {
    beforeEach(async () => {
        await home.reset();
        disposeLoader = await installRealActionExecutorModuleLoader();
        const serverUrl = `https://workflow-roles-${crypto.randomUUID()}.test`;
        const serverId = await home.addHome({ name: 'Workflow roles', serverUrl, accountId: 'account-a', currentAccount: true });
        home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        home.answer(serverId, `GET ${ROLE_OVERRIDES_PATH}`, { body: PromptLibraryRowReadResponseV1Schema.parse({
            status: 'present', revision: 1, content: sealPromptLibraryContentV1({
                writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
                record: { key: 'role-overrides', value: { v: 1, overrides: {} } }, mode: 'plain', material: null,
            }),
        }) });
        connection = await restoreServerAccountForTest({ serverUrl, accountId: 'account-a', request: home.request,
            credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) } });
    });
    afterEach(async () => {
        await standardCleanup();
        await connection?.dispose();
        connection = undefined;
        retireActiveServerAccountScopeLifetime();
        await home.reset();
        disposeLoader?.();
        disposeLoader = undefined;
    });

    it('edits one run-layer field and Use your role removes only that role override', async () => {
        const onChange = vi.fn();
        const other: RoleOverrideV1 = { roleId: 'other_role', secondOpinion: 'encouraged' };
        function Host() {
            const [overrides, setOverrides] = React.useState<readonly RoleOverrideV1[]>([
                { roleId: 'portable_builder', workspaceWrites: 'deny' }, other,
            ]);
            const roles = useWorkflowRunRoleSelections(definition, ['portable_builder'], overrides, { enabled: true });
            return <WorkflowRunRoles roles={roles} overrides={overrides}
                pending={false} prefix="run" onChange={(next) => { setOverrides(next); onChange(next); }} />;
        }
        const screen = await renderScreen(<Host />);
        await vi.waitFor(() => expect(screen.findByTestId('run-role-portable_builder-target:background_run')).not.toBeNull());
        await screen.pressByTestIdAsync('run-role-portable_builder-target:background_run');
        expect(onChange).toHaveBeenLastCalledWith([other, {
            roleId: 'portable_builder', workspaceWrites: 'deny', runsAs: { kind: 'background_run', intent: 'task' },
        }]);
        await screen.pressByTestIdAsync('run-role-portable_builder-reset');
        expect(onChange).toHaveBeenLastCalledWith([other]);
        expect(definition.roles?.[0]?.runsAs).toEqual({ kind: 'session' });
    });

    it('renders frozen role facts without reading today’s mutable role catalog', async () => {
        const acceptedRole = resolveRoleSelectionV1({ roleId: 'portable_builder', workflowRoles: definition.roles });
        if (!acceptedRole.ok) throw new Error('invalid_role_fixture');
        const screen = await renderScreen(<WorkflowAcceptedRunRoles leaves={[{ sourceKey: '$root', blockId: 'analyze', kind: 'step',
            selection: {}, authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' }, role: acceptedRole.selection }]} />);
        expect(screen.getTextContent()).toContain('Accepted builder');
        expect(home.requestsFor('/v1/artifacts')).toEqual([]);
        expect(home.requestsFor(ROLE_OVERRIDES_PATH)).toEqual([]);
        expect(screen.findByTestId('run-role-portable_builder-engine')).toBeNull();
    });

    it('names the Agent the Run froze, never the one a new Session would start with today', async () => {
        const accepted = resolveRoleSelectionV1({ roleId: 'portable_builder', workflowRoles: definition.roles });
        if (!accepted.ok) throw new Error('invalid_role_fixture');
        const leaf = { sourceKey: '$root', blockId: 'analyze', kind: 'step' as const, authoredWorkspace: { kind: 'inherit' as const },
            executionTarget: { kind: 'session' as const }, role: accepted.selection };
        const { storage } = await import('@/sync/domains/state/storage');
        const { useRoleEngineCatalog } = await import('@/components/roles/catalog/useRoleEnginePresentation');
        const target = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
        const key = resolveBackendTargetKeyV2(target);
        function AcceptedAndAvailable() {
            const { entries } = useRoleEngineCatalog();
            return <>{entries.some(entry => entry.backendTargetKey === key) ? 'Available to launch' : null}
                <WorkflowAcceptedRunRoles leaves={[{ ...leaf, selection: { agentTarget: target } }]} /></>;
        }
        const { settleInitialHomeReadsForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        await settleInitialHomeReadsForTest();
        storage.getState().applySettingsLocal({ backendEnabledByTargetKey: {
            ...storage.getState().settings.backendEnabledByTargetKey, [key]: false,
        } });
        const disabled = await renderScreen(<AcceptedAndAvailable />);
        expect(disabled.getTextContent()).not.toContain('Available to launch');
        expect(disabled.getTextContent()).toContain('Codex');
        await disabled.unmount();
        const ran = await renderScreen(<WorkflowAcceptedRunRoles leaves={[{ ...leaf,
            selection: { agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } } }]} />);
        expect(ran.getTextContent()).toContain('Codex');
        await ran.unmount();
        // "Run again with another Agent" keeps the role as it was and changes only the step's own Agent.
        const rerun = await renderScreen(<WorkflowAcceptedRunRoles leaves={[{ ...leaf,
            role: { ...accepted.selection, engine: { agentTargetKey: resolveBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude }) } },
            selection: { agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } } }]} />);
        expect(rerun.getTextContent()).toBe('Accepted builder Codex roles.settings.runsAsSession');
        await rerun.unmount();
        const unnamed = await renderScreen(<WorkflowAcceptedRunRoles leaves={[{ ...leaf, selection: {} }]} />);
        expect(unnamed.getTextContent()).toBe('Accepted builder roles.settings.runsAsSession');
    });

    // F-JOURNEY-UI live: "Keep going until done" listed its review role as "Second opinion" while Work, Run and
    // Roles settings read "Independent check"; the role's display name has one owner.
    it('names the second_opinion role through the shared role display name, editable and frozen', async () => {
        const reviewDefinition = createWorkflowDefinitionFixture({ defaults: { roleId: 'second_opinion' }, roles: [{
            roleId: 'second_opinion', name: 'Second opinion', instructions: roleInstructionsFromTextV1('Check the work'), runsAs: { kind: 'session' },
        }] });
        function Editable() {
            const roles = useWorkflowRunRoleSelections(reviewDefinition, ['second_opinion'], [], { enabled: true });
            return <WorkflowRunRoles roles={roles} overrides={[]} pending={false} prefix="run" onChange={() => {}} />;
        }
        const editable = await renderScreen(<Editable />);
        await vi.waitFor(() => expect(editable.findByTestId('run-role-second_opinion-reset')).toBeNull());
        await vi.waitFor(() => expect(editable.getTextContent()).toContain('roles.settings.secondOpinionTitle'));
        expect(editable.getTextContent()).not.toContain('Second opinion');
        await editable.unmount();
        const accepted = resolveRoleSelectionV1({ roleId: 'second_opinion', workflowRoles: reviewDefinition.roles });
        if (!accepted.ok) throw new Error('invalid_role_fixture');
        const frozen = await renderScreen(<WorkflowAcceptedRunRoles leaves={[{ sourceKey: '$root', blockId: 'check', kind: 'step',
            selection: {}, authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' }, role: accepted.selection }]} />);
        expect(frozen.getTextContent()).toContain('roles.settings.secondOpinionTitle');
        expect(frozen.getTextContent()).not.toContain('Second opinion');
    });
});
