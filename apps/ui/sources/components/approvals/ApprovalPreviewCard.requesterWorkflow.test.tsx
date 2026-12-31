import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { t } = await import('@/text');
const { ApprovalPreviewSummary } = await import('./ApprovalPreviewCard');
const workflowStorage = 'POST /v3/automations/runs/workflow-storage';
let serverId: string;
const mcpRows = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1,
    servers: [{ id: 'docs', name: 'docs', title: 'Docs', transport: 'http', remote: { url: 'https://docs.test/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1 }],
    bindings: [{ id: 'docs-on', serverId: 'docs', enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] } } };

beforeEach(async () => {
    await homes.reset();
    serverId = await homes.addHome({ name: 'Shared computer Home', serverUrl: 'https://approval-names.test', serverIdentityId: 'home-identity',
        accountId: 'requester', currentAccount: true });
    homes.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {} } } });
    homes.answer(serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed', rows: [] } });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
    homes.answer(serverId, 'GET /v1/account/entity-rows/mcp', { body: mcpRows });
});
afterEach(async () => { standardCleanup(); await homes.reset(); });

type Rendered = Awaited<ReturnType<typeof renderScreen>>;
/** The words a person reads: a held shape is drawn unseen and hidden from assistive technology. */
function readShown(screen: Rendered): string {
    const read = (node: unknown): string => typeof node === 'string' ? node : Array.isArray(node) ? node.map(read).join('')
        : node && typeof node === 'object' && 'props' in node && 'children' in node
            ? (node.props as Record<string, unknown>)['aria-hidden'] ? '' : read(node.children) : '';
    return read(screen.tree.toJSON());
}
const layout = (screen: Rendered, height: number) => screen.tree.findAll(node => typeof node.props.onLayout === 'function')[0]
    ?.props.onLayout({ nativeEvent: { layout: { height } } });
const isHeld = (screen: Rendered, height: number) => screen.tree.findAll(node => node.props.style?.minHeight === height).length > 0;

const definition = { version: 1, defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    blocks: [{ kind: 'step', id: 'write', document: { text: 'Write it' } }] };
const ask = (source: unknown, effectiveAccessClass: 'restricted' | 'full' = 'restricted', fullSignIn?: boolean) => {
    const actionId = 'workflow.run.start' as const;
    return <ApprovalPreviewSummary serverId={serverId} preview={{ summary: 'Start workflow', requesterCredentialDisclosure: {
        custodian: { accountId: 'alice', displayName: 'Alice' }, effectiveAccessClass, fullSignIn } }}
        request={{ actionId, status: 'open', actionArgs: { runId: '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d', source }, executionOriginV1: {
            v: 1, authority: 'account_automation', surface: 'agent', actionId, requestId: 'workflow-start', serverId,
            caller: { kind: 'session', sessionId: 'guest-session', starterDepth: 0, turnDepth: 0 }, target: { kind: 'machine', machineId: 'devbox' } } }} />;
};
const notice = () => t('machineRequester.scopedRunSignIn', { machine: 'devbox' });
const names = () => t('machineRequester.signInPurposes', { purposes: t('capabilities.notice.openMcp'), retention: 'run' });

it('names what a Workflow an Agent asked for brings to a Restricted computer, in lines held from the start', async () => {
    const drawn = createDeferred<void>();
    homes.answer(serverId, 'GET /v1/account/entity-rows/mcp', { body: mcpRows, respondAfter: drawn.promise });
    const screen = await renderScreen(ask({ kind: 'inline', definition }));
    expect(readShown(screen)).toContain(notice());
    layout(screen, 84);
    drawn.resolve();
    await waitForHomeGovernance(() => expect(readShown(screen)).toContain(names()));
    expect(readShown(screen).split(notice())).toHaveLength(2);
    expect(isHeld(screen, 84)).toBe(true);
});

it.each(['restricted', 'full'] as const)('says before Approve which Code step can’t use its tools there (%s)', async access => {
    const screen = await renderScreen(ask({ kind: 'inline', definition: { ...definition, blocks: [...definition.blocks,
        { kind: 'code', id: 'tell', name: 'Tell me', code: 'return await mcp.docs.search({});' }] } }, access));
    const sentence = t('workflows.start.codeStepTools', { steps: 'Tell me', count: 1 });
    expect(sentence).toContain('Tell me');
    expect(readShown(screen).split(sentence)).toHaveLength(access === 'restricted' ? 2 : 1);
});

it('keeps the sentence without names when what goes along can not be read', async () => {
    homes.answer(serverId, workflowStorage, { status: 500, body: { error: 'unavailable' } });
    const screen = await renderScreen(ask({ kind: 'inline', definition, replay: { runId: 'ada793c2-d4ee-4ee9-8938-d4619c526ee0' } }));
    await waitForHomeGovernance(() => expect(homes.requestsFor(workflowStorage.split(' ')[1]!).length).toBeGreaterThan(0));
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(readShown(screen)).toContain(notice());
    expect(readShown(screen)).not.toContain(names().slice(0, 30));
});

it.each(['full', 'restricted'] as const)('shows %s sign-in disclosure without the stored revision', async access => {
    const screen = await renderScreen(ask({ kind: 'saved', definitionId: '33333333-3333-4333-8333-333333333333',
        revision: { headerVersion: 3, bodyVersion: 5 } }, access, access === 'full'));
    expect(readShown(screen)).toContain(access === 'restricted'
        ? notice() : t('machineRequester.fullSignIn', { machine: 'devbox', retention: 'run' }));
    expect(readShown(screen)).not.toContain('h3 · b5');
});

it('reads no names for a computer with Full access, which gets the whole sign-in', async () => {
    const before = homes.requests.length;
    const screen = await renderScreen(ask({ kind: 'inline', definition }, 'full'));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(readShown(screen)).toContain(t('machineRequester.fullSignIn', { machine: 'devbox', retention: 'run' }));
    expect(homes.requests.slice(before)).toEqual([]);
});
