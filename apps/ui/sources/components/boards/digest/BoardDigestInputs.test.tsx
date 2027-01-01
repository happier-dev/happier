import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { applyWorkBoardIntentV1, createWorkBoardV1, type WorkBoardsV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildWidgetDefinitionArtifactHeaderV1, type WidgetDefinitionV1, type WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_WIDGET_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { workBoardWidgetSurface } from '@/components/boards/model/workBoardEntityDrop';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { SendToSelect, ThenRows } from '@/components/workflows/triggers/TriggerPopover';
import type { TriggerThenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { renderScreen } from '@/dev/testkit';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { configureConnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { t } from '@/text';

import { BoardDigestInputText } from './BoardDigestInputs';

const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
const runtime = installSessionPaneRuntimeTestHarness({
    configureSocket: configureConnectedServerSocketBoundary,
    request: async (input, init) => {
        const url = new URL(String(input));
        return await artifacts.handle(`${url.pathname}${url.search}`, init);
    },
});

const boardId = '33333333-3333-4333-8333-000000000001';
const widget = (id: string, displayName: string): WidgetInstanceV1 => ({
    v: 1, id, displayName, definition: { kind: 'builtin', id: 'usage_period_summary' }, bindings: {},
});
const recipient = { channelId: 'happier.channel.email/alerts', destination: { connectionId: 'mail-1',
    endpoint: { kind: 'direct', audience: 'direct', id: 'owner@example.test', label: 'owner@example.test' } } };

/** The Home already holds this record, as another device saved it. */
async function store(id: string, header: Parameters<typeof deriveArtifactStoredKindV1>[0], body: unknown) {
    const response = await artifacts.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id, kind: deriveArtifactStoredKindV1(header),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(header),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }) }) });
    expect(response?.ok).toBe(true);
}

async function storeBoard(id: string, instances: readonly WidgetInstanceV1[]) {
    const surface = workBoardWidgetSurface({ serverId: runtime.serverId, accountId: 'account-a' }, id);
    let boards: WorkBoardsV1 = { v: 1, boards: [createWorkBoardV1({ id, name: 'Garden report' })] };
    for (const instance of instances) {
        const placed = applyWorkBoardIntentV1(boards, { kind: 'widget_add', boardId: id, ref: { surface, instanceId: instance.id }, instance, size: 'medium' });
        if (placed.status !== 'applied') throw new Error('Expected the placed widget');
        boards = placed.boards;
    }
    await store(id, buildWorkBoardArtifactHeaderV1(boards.boards[0]!), boards.boards[0]);
}
const named = [widget('revenue', 'Revenue'), widget('visits', 'Visits')];

it('reads a saved digest in a trigger by its Board, widgets and recipient, and keeps what a widget leaves out', async () => {
    await storeBoard(boardId, named);
    let then: TriggerThenValue = { kind: 'doAction', actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, input: {
        boardId, widgets: [{ widgetId: 'revenue', excludeFields: [['customer']] }, { widgetId: 'gone' }], channelDestinations: [recipient],
    } };
    function Host() {
        const [value, setValue] = React.useState(then);
        return <ThenRows testID="then" then={value} onChange={next => { then = next; setValue(next); }} workflowOptions={[]} sendToOptions={null}
            sendToFailure={null} scope="account" machineId={null} serverId={runtime.serverId} directory={null} workflowFields={[]}
            rawInputText={{}} onChangeInputText={() => {}} onChangeInputValue={() => {}} pending={false} />;
    }
    const screen = await renderScreen(<runtime.Wrapper>
        <Host />
        <BoardDigestInputText name="widgets" input={{ boardId, widgets: [{ widgetId: 'revenue' }, { widgetId: 'gone' }] }} />
    </runtime.Wrapper>);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Revenue, ${t('boards.digest.removedTitle')}`));
        const fields = screen.findAllByType(ActionInputFields)[0]!;
        const [board, widgets] = fields.props.fields;
        expect(fields.props.resolveFieldOptions(board)).toEqual([{ value: boardId, label: 'Garden report' }]);
        expect(fields.props.resolveFieldOptions(widgets).map((option: { label: string }) => option.label))
            .toEqual(['Revenue', 'Visits', t('boards.digest.removedTitle')]);
        expect(screen.findByType(SendToSelect).props.selected).toEqual([recipient]);
        expect(screen.getTextContent()).toContain('owner@example.test');
        // Nothing left to read as an id or as JSON.
        for (const path of ['machineId', 'pricing', 'admittedSources', 'channelDestinations', 'channels'])
            expect(screen.findByTestId(`then-action-field-${path}`)).toBeNull();

        await act(async () => fields.props.onPatch({ widgets: ['revenue', 'visits'] }));
        expect(then).toMatchObject({ input: { boardId, widgets: [{ widgetId: 'revenue', excludeFields: [['customer']] }, { widgetId: 'visits' }] } });
        await act(async () => fields.props.onPatch({ boardId: 'another-board' }));
        expect(then).toMatchObject({ input: { boardId: 'another-board', widgets: undefined } });
    } finally { await screen.unmount(); }
});

it('names a saved widget where its Board was never opened', async () => {
    const definition: WidgetDefinitionV1 = { v: 1, id: '44444444-4444-4444-8444-000000000001', name: 'Orders this week',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Orders' } } },
        provenance: { source: { kind: 'authored' }, authorAccountId: 'account-a' } };
    await store(definition.id, buildWidgetDefinitionArtifactHeaderV1(definition), definition);
    const board = '33333333-3333-4333-8333-000000000002';
    await storeBoard(board, [...named, { v: 1, id: 'orders', definition: { kind: 'artifact', artifactId: definition.id }, bindings: {} }]);

    const screen = await renderScreen(<runtime.Wrapper>
        <BoardDigestInputText name="widgets" input={{ boardId: board, widgets: [{ widgetId: 'revenue' }, { widgetId: 'orders' }] }} />
    </runtime.Wrapper>);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Revenue, Orders this week'));
    } finally { await screen.unmount(); }
});

it('names two Data Views in the digest before their Board opens, respecting a widget rename', async () => {
    const viewOne = '44444444-4444-4444-8444-000000000011';
    const viewTwo = '44444444-4444-4444-8444-000000000012';
    const board = '33333333-3333-4333-8333-000000000003';
    await store(viewOne, { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Referrers' }, {});
    await store(viewTwo, { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Visits' }, {});
    const viewWidget = (id: string, artifactId: string): WidgetInstanceV1 => ({
        v: 1, id, definition: { kind: 'installed', surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
        bindings: { artifactId: { kind: 'value', value: artifactId } },
    });
    await storeBoard(board, [viewWidget('referrals', viewOne), { ...viewWidget('traffic', viewTwo), displayName: 'Traffic this week' }]);
    const screen = await renderScreen(<runtime.Wrapper>
        <BoardDigestInputText name="widgets" input={{ boardId: board, widgets: [{ widgetId: 'referrals' }, { widgetId: 'traffic' }] }} />
    </runtime.Wrapper>);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Referrers, Traffic this week'));
    } finally { await screen.unmount(); }
});
