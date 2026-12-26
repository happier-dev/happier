import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { ProviderConnectionIdSchema} from '@happier-dev/protocol/providers/ids';
import { createPersonalSessionModelSelection, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { DaemonProviderModelProjectionGroupV1Schema } from '@happier-dev/protocol/rpc';

import { createResolvedAgentCatalogEntryFixture } from '@/dev/testkit/fixtures/agentCatalogFixtures';
import {
    createCapturingLegendListMock,
    renderScreen,
    withPopoverWebGlobals,
} from '@/dev/testkit';
import type { SessionModelProjectionGroup } from '@/components/sessions/modelPicker/buildSessionModelPickerSections';
import { sessionModelPickerValueFromRef, sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type { SelectionListOption } from '@/components/ui/selectionList';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';
import { reportPopoverContentLayout } from '@/dev/testkit/harness/popoverHarness';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

installNewSessionComponentsCommonModuleMocks({
    storage: async (importOriginal) => importOriginal(),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

const { module: capturedLegendList, state: legendListState } = createCapturingLegendListMock({
    renderItems: true,
    renderItemLimit: 12,
});

vi.mock('@legendapp/list/react-native', async importOriginal => ({
    ...await importOriginal<typeof import('@legendapp/list/react-native')>(),
    LegendList: capturedLegendList.LegendList,
}));

const CONNECTION_ID = ProviderConnectionIdSchema.parse('pc_large_catalog');
const TARGET_KEY = 'agent:happier.agent.codex/codex';
const CODEX_BACKEND_ENTRY: ResolvedBackendCatalogEntry = {
    agentCatalogEntry: createResolvedAgentCatalogEntryFixture({ agentId: 'codex' }),
    backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    backendTargetKey: TARGET_KEY,
    kind: 'builtInAgent',
    backendId: 'codex',
    agentId: 'codex',
    catalogAgentId: 'codex',
    builtInAgentId: 'codex',
    iconAgentId: 'codex',
    title: 'Codex',
    subtitle: 'Codex',
    cliAuthBackgroundCheckSafe: false,
};

function providerGroup(count: number): SessionModelProjectionGroup {
    return DaemonProviderModelProjectionGroupV1Schema.parse({
        connectionId: CONNECTION_ID,
        providerName: 'Large catalog',
        connectionName: 'Work',
        connectionRole: 'named',
        connectionDisplayNameMode: 'custom',
        connectionRevision: 1,
        authorization: { authorized: true },
        manualModelPolicy: 'catalog-only',
        supportsFreeformModelIds: false,
        suppressedConnectedServiceIds: [],
        modelLoadAction: 'descriptor_absent',
        rows: Array.from({ length: count }, (_, index) => {
            const modelId = `provider-model-${String(index).padStart(4, '0')}`;
            return {
                ref: {
                    agentTargetKey: TARGET_KEY,
                    providerConnectionId: CONNECTION_ID,
                    modelId,
                },
                descriptor: { id: modelId, name: `Provider model ${String(index).padStart(4, '0')}` },
                sources: { manual: false, static: false, probe: true },
                confidence: 'probe',
                compatibility: {
                    result: {
                        status: 'verified',
                        selectedProtocol: 'openai-responses',
                        evidence: {
                            sourceUrls: ['https://example.test/models'],
                            verifiedAt: '2026-07-26',
                        },
                    },
                    compatibilityFingerprint: `compatibility:v1:${modelId}`,
                    confirmed: true,
                },
                endpointHealth: 'available',
                catalog: { stale: false },
                loadState: 'loaded',
                visibility: 'visible',
            };
        }),
    });
}

function expectCompleteModelCatalog() {
    expect(legendListState.props).not.toBeNull();
    const options: readonly SelectionListOption[] = legendListState.props?.data ?? [];
    expect(options.map((option) => option.id)).toEqual(Array.from({ length: 5_000 }, (_, index) => (
        sessionModelSelectionKey({
            agentTargetKey: TARGET_KEY,
            providerConnectionId: CONNECTION_ID,
            modelId: `provider-model-${String(index).padStart(4, '0')}`,
        })
    )));
}

function LargeCatalogHarness(props: Readonly<{ count: number }>) {
    const [selection, setSelection] = React.useState<SessionModelSelection | null>(null);
    return (
        <>
            <NewSessionModelSelectionContent
                presentation="compact"
                providerProjectionAuthoritative
                modelOptions={[]}
                selectedModelId={selection?.ref.modelId ?? 'default'}
                selectedModelSelection={selection}
                selectedIndicatorColor="#fff"
                selectedBackendEntry={CODEX_BACKEND_ENTRY}
                providerGroups={[providerGroup(props.count)]}
                onSelectModel={() => {}}
                onSelectSelection={(ref) => {
                    setSelection(ref ? createPersonalSessionModelSelection(ref, 123) : null);
                }}
            />
            <React.Fragment>
                {selection ? sessionModelSelectionKey(sessionModelPickerValueFromRef(selection.ref)) : 'no-selection'}
            </React.Fragment>
        </>
    );
}

const { NewSessionModelSelectionContent } = await import('./NewSessionModelSelectionContent');

describe('NewSessionModelSelectionContent canonical virtualized renderer', () => {
    it('opens the real compact picker, searches and selects an exact Provider ref, then reopens with cleared search and retained selection', async () => {
        await withPopoverWebGlobals(async () => {
            legendListState.reset();
            const screen = await renderScreen(<LargeCatalogHarness count={5_000} />, {
                createNodeMock: () => ({
                    measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(80, 120, 44, 44),
                    getBoundingClientRect: () => ({ x: 80, y: 120, left: 80, top: 120, width: 44, height: 44, right: 124, bottom: 164 }),
                    focus: () => {},
                    blur: () => {},
                    addEventListener: () => {},
                    removeEventListener: () => {},
                }),
            });

            await screen.pressByTestIdAsync('new-session-model-dropdown-trigger');
            await act(async () => { reportPopoverContentLayout(screen.tree, { width: 420, height: 400 }); });

            expect(screen.findByTestId('model-picker-overlay-selection-list')).toBeTruthy();
            expectCompleteModelCatalog();
            expect(screen.tree.root.findAllByType('LegendListItem')).toHaveLength(12);

            act(() => screen.changeTextByTestId('model-picker-overlay-search', 'Provider model 0007'));
            await screen.pressByTestIdAsync(`model-picker-overlay-option:${JSON.stringify([
                TARGET_KEY,
                CONNECTION_ID,
                'provider-model-0007',
            ])}`);

            expect(screen.getTextContent()).toContain(JSON.stringify([
                TARGET_KEY,
                CONNECTION_ID,
                'provider-model-0007',
            ]));
            expect(screen.findByTestId('model-picker-overlay-selection-list')).toBeNull();

            await screen.pressByTestIdAsync('new-session-model-dropdown-trigger');
            await act(async () => { reportPopoverContentLayout(screen.tree, { width: 420, height: 400 }); });

            expectCompleteModelCatalog();
            expect(screen.findByTestId(
                `model-picker-overlay-option-selected-indicator:${JSON.stringify([
                    TARGET_KEY,
                    CONNECTION_ID,
                    'provider-model-0007',
                ])}`,
            )).toBeTruthy();

            act(() => screen.changeTextByTestId('model-picker-overlay-search', 'Provider model 0007'));
            act(() => screen.changeTextByTestId('model-picker-overlay-search', ''));
            expectCompleteModelCatalog();
        });
    });
});
