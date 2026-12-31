import * as React from 'react';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { WorkspaceRefV1WriteSchema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { TextInput } from 'react-native';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
// Only the computer's transport, the Home's HTTP and the platform are replaced; the stores, Actions and readers stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => (
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(rpc.machine)));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover'))
    .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const executorBridge = await loadVitestModuleForNodeRequire(
    new URL('../../../sync/ops/actions/defaultActionExecutor.ts', import.meta.url), () => import('@/sync/ops/actions/defaultActionExecutor'));
afterAll(() => executorBridge.dispose());
const { storage } = await import('@/sync/domains/state/storage');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { WorkflowActionBlockEditor } = await import('./WorkflowActionBlockEditor');
const { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');

const PLACE = { machineId: 'machine-a', directory: '/repo' };
const FIELD = 'editor-action-check-field-selection';
const MENU = `${FIELD}-script`;
let homeId: string;
let serverId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

beforeEach(async () => {
    await homes.reset();
    rpc.machine.mockReset();
    homeId = await homes.addHome({ name: 'Home', serverUrl: 'https://step-script.test', accountId: 'account-a', serverIdentityId: 'srv_step_script', currentAccount: true });
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    serverId = resolveServerProfileScopeIdForIdentifier(homeId);
    const machine = { ...createPlainMachineRowFixture({ id: PLACE.machineId, accountId: 'account-a' }), presenceProtocolVersion: 1 as const };
    homes.answer(homeId, 'GET /v1/machines', { body: [machine] });
    homes.answer(homeId, `GET /v1/machines/${machine.id}`, { body: { machine } });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://step-script.test', accountId: 'account-a', serverIdentityId: 'srv_step_script',
        credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) }, request: homes.request });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [['checkout-a', '/repo'], ['checkout-b', '/other']].map(([id, rootPath]) =>
        WorkspaceRefV1WriteSchema.parse({ id, serverId, machineId: PLACE.machineId, rootPath, createdAtMs: 1 })) });
});
afterEach(async () => {
    await standardCleanup();
    if (connection) { await connection.dispose(); connection = null; installHomeGovernanceBoundaries(homes); }
});

/** Each project has its own script, so a list read from the wrong one shows. */
function answerProjects() {
    homes.answer(homeId, 'POST /v1/actions/projects.inspect', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        const { workspace } = envelope.input as { workspace: { rootPath: string } };
        const name = workspace.rootPath === '/repo' ? 'db:reset' : 'docs:build';
        const manifest = { version: 1, scripts: { [name]: { execution: 'portable', source: { kind: 'command', command: `pnpm ${name}` } } } };
        return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.inspect', requestId: envelope.requestId, execution: { ok: true,
            result: ProjectDefinitionInspectOutputSchema.parse({ revision: 'one', importCandidates: [],
                detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
                definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: { status: 'valid', diagnostics: [], manifest } },
                effectiveDefinition: { effectiveManifest: manifest, origins: [] } }) } }) };
    } });
}

const checkout = (id: string, rootPath: string) => ({ kind: 'literal' as const, value: { serverId, workspaceId: id, machineId: PLACE.machineId, rootPath } });
const named = (name: string) => ({ kind: 'literal' as const, value: { kind: 'named', name } });

async function openStep(input: WorkflowActionLeafV1['input']) {
    const initial: WorkflowActionLeafV1 = { kind: 'action', id: 'check', actionId: 'projects.script.run', input };
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'script', name: 'Check', definition: createWorkflowDefinitionFixture({ blocks: [initial] }) });
    let saved = initial;
    const onChange = vi.fn();
    function Editor() {
        const [block, setBlock] = React.useState(initial);
        return <WorkflowActionBlockEditor block={block} draft={draft} composerScope={{ kind: 'machine', serverId, ...PLACE }}
            selected ordinal={1} total={1} actions={[]} onSelect={() => {}} testIDPrefix="editor"
            onChangeBlock={next => { onChange(); saved = next; setBlock(next); }} />;
    }
    const screen = await renderScreen(<Editor />);
    const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === MENU);
    const titles = () => (menu()?.props.items as readonly { title: string }[] | undefined)?.map(item => item.title);
    const typed = () => screen.findAllByType(TextInput).find(node => node.props.testID === `${FIELD}-input-0-literal`);
    return { screen, menu, titles, typed, onChange,
        savedStep: () => buildWorkflowDefinitionCandidate({ ...draft, blocks: [saved] }).blocks[0] };
}

it('chooses a script of the project the step runs in', async () => {
    answerProjects();
    const step = await openStep({ selection: { kind: 'literal', value: '' } });
    await vi.waitFor(() => expect(step.titles()).toEqual(['db:reset']));
    await chooseDropdownMenuItem(step.screen, MENU, 'script:db:reset');
    // The step had no Checkout; it gets the one the script was chosen from.
    expect(step.savedStep()).toMatchObject({ input: { selection: named('db:reset'), workspace: checkout('checkout-a', '/repo') } });
});

it('lists the scripts of the step\'s own Checkout and leaves that as it is', async () => {
    answerProjects();
    const workspace = checkout('checkout-b', '/other');
    const step = await openStep({ workspace, selection: { kind: 'literal', value: '' } });
    await vi.waitFor(() => expect(step.titles()).toEqual(['docs:build']));
    await chooseDropdownMenuItem(step.screen, MENU, 'script:docs:build');
    expect(step.savedStep()).toMatchObject({ input: { selection: named('docs:build'), workspace } });
});

it.each(['unreadable project', 'Checkout from an input'] as const)('takes a typed name: %s', async reason => {
    if (reason === 'unreadable project') homes.answer(homeId, 'POST /v1/actions/projects.inspect', { status: 503, body: { error: 'unavailable' } });
    else answerProjects();
    const step = await openStep({ selection: { kind: 'literal', value: '' },
        ...(reason === 'unreadable project' ? {} : { workspace: { kind: 'input', name: 'checkout' } as const }) });
    await vi.waitFor(() => expect(step.typed()).toBeDefined());
    await act(async () => { step.typed()!.props.onChangeText('test'); });
    expect(step.savedStep()).toMatchObject({ input: { selection: named('test') } });
    expect(step.typed()!.props.value).toBe('test');
});

it('keeps a saved name the project no longer has', async () => {
    answerProjects();
    const step = await openStep({ workspace: checkout('checkout-a', '/repo'), selection: named('old:seed') });
    await vi.waitFor(() => expect(step.titles()).toEqual(['old:seed', 'db:reset']));
    expect(step.menu()!.props.selectedId).toBe('script:old:seed');
    expect(step.onChange).not.toHaveBeenCalled();
    expect(step.savedStep()).toMatchObject({ input: { selection: named('old:seed') } });
});

it.each([
    [{ kind: 'named', name: 'db:reset' }, 'db:reset'],
    [{ kind: 'native', source: { kind: 'native', tool: 'package_script', file: 'package.json', target: 'test' } }, 'package.json#test'],
] as const)('names the script in a Workflow that is only read: %j', async (selection, name) => {
    const block: WorkflowActionLeafV1 = { kind: 'action', id: 'check', actionId: 'projects.script.run', input: { selection: { kind: 'literal', value: selection } } };
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'script', name: 'Check', definition: createWorkflowDefinitionFixture({ blocks: [block] }) });
    const screen = await renderScreen(<WorkflowActionBlockEditor block={block} draft={draft} editable={false}
        ordinal={1} total={1} actions={[]} onSelect={() => {}} testIDPrefix="editor" onChangeBlock={() => {}} />);
    expect(screen.getTextContent(screen.findByTestId(`${FIELD}-value`)!)).toBe(name);
});

it('lists a script chosen from the project\'s own files by its name', async () => {
    answerProjects();
    const selection = { kind: 'native', source: { kind: 'native', tool: 'package_script', file: 'package.json', target: 'test' } };
    const step = await openStep({ workspace: checkout('checkout-a', '/repo'), selection: { kind: 'literal', value: selection } });
    await vi.waitFor(() => expect(step.titles()).toEqual(['package.json#test', 'db:reset']));
    expect(step.onChange).not.toHaveBeenCalled();
});
