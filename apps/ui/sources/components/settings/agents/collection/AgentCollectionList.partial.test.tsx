import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDraftAcpBackend } from '@/components/settings/acpCatalog/createDraftAcpBackend';
import { applyAcpCatalogSnapshot, getAcpCatalogSnapshot, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';

const width = vi.hoisted(() => ({ value: 1440 }));
installUiListsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            useWindowDimensions: () => ({ width: width.value, height: 900, scale: 1, fontScale: 1 }),
        });
    },
});
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const { AgentCollectionList, resolveAgentGridCellState } = await import('./AgentCollectionList');
const { useAgentAdministrationCatalog } = await import('./useAgentAdministrationCatalog');

const scope = { serverId: 'partial-agents-home', accountId: 'partial-agents-account' };
let previousState = storage.getState();
beforeEach(async () => {
    await loadSyncSingletonForTests();
    previousState = storage.getState();
    storage.setState({ settingsScope: scope });
    const draft = createDraftAcpBackend();
    // The HTTP boundary carries JSON, not the editor draft's optional undefined fields.
    const opened = openAcpCatalogContentV1({ mode: 'plain', material: null, content: { t: 'plain', v: JSON.parse(JSON.stringify({
        v: 1, definitions: [
            { ...draft, id: 'working', name: 'working', title: 'Working agent', launch: { kind: 'command', command: 'agent', args: [] } },
            { id: 'broken', name: 'broken', title: 'Broken agent', launch: { command: 42 } },
        ],
    })) } });
    if (opened.status !== 'partial') throw new Error('Expected the real decoder to isolate the malformed sibling');
    applyAcpCatalogSnapshot(scope, { ...opened, revision: 1 }, true);
});
afterEach(() => {
    standardCleanup();
    resetAcpCatalogSnapshotsForTests();
    storage.setState(previousState, true);
});

describe('Agents collection partial inventory', () => {
    it.each(['rail', 'page'] as const)('renders the valid and typed invalid sibling in the %s', async (variant) => {
        const loaded = getAcpCatalogSnapshot(scope)!;
        function Collection() {
            const catalog = useAgentAdministrationCatalog({ loadProjection: false });
            return <AgentCollectionList catalog={catalog} variant={variant} />;
        }
        const screen = await renderScreen(<Collection />);
        // Mounting observes the catalog and starts a read; settle that read at the snapshot ingress.
        await act(async () => { applyAcpCatalogSnapshot(scope, loaded.catalog, true); });
        expect(screen.findHostByTestId('settings-agents-collection.custom.working')).not.toBeNull();
        const invalid = screen.findHostByTestId('settings-agents-collection.invalid.definitions[1]');
        expect(invalid).not.toBeNull();
        const visible = invalid!.findAll(node => typeof node.type === 'string').flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        expect(visible).toContain('Broken agent');
        expect(visible).toContain('settingsAgents.collection.invalidConfiguration');
        expect(visible).toContain('invalid_definition');
        expect(visible).toContain('definitions[1]');
        expect(screen.findByTestId('settings-agents-collection.custom.broken')).toBeNull();
        expect(invalid!.props.onPress ?? invalid!.props.onClick).toBeUndefined();
        // One presentation per collection: the valid sibling is a row like the invalid one (with what it runs), never a
        // grid tile beside a row (COR5-OPS-STORE-1114 / QA-SHELL-1114: at 390 it became a narrow tile with its name cut).
        expect(screen.findByTestId('settings-agents-collection.grid.custom')).toBeNull();
        const working = screen.findHostByTestId('settings-agents-collection.custom.working')!;
        const workingText = working.findAll(node => typeof node.type === 'string').flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        expect(workingText).toContain('Working agent');
        expect(workingText).toContain('agent');
    });
});

describe('Agents collection render order', () => {
    it.each([{ variant: 'page', windowWidth: 390 }, { variant: 'rail', windowWidth: 1440 }] as const)(
        'appends a late catalog entry in the $variant at $windowWidth px', async ({ variant, windowWidth }) => {
            width.value = windowWidth;
            function Collection({ includeClaude }: { includeClaude: boolean }) {
                const catalog = useAgentAdministrationCatalog({ loadProjection: false });
                const codex = catalog.agentEntries.find(entry => entry.agentId === 'codex')!;
                const claude = catalog.agentEntries.find(entry => entry.agentId === 'claude')!;
                return <AgentCollectionList catalog={{ ...catalog, agentEntries: includeClaude ? [claude, codex] : [codex] }} variant={variant} />;
            }
            const screen = await renderScreen(<Collection includeClaude={false} />);
            const visible = () => screen.root.findAll(node => typeof node.type === 'string'
                && typeof node.props.testID === 'string' && node.props.testID.startsWith('settings-agents-collection.row.'))
                .map(node => node.props.testID);
            expect(visible()).toEqual(['settings-agents-collection.row.codex']);
            await screen.update(<Collection includeClaude />);
            expect(visible()).toEqual(['settings-agents-collection.row.codex', 'settings-agents-collection.row.claude']);
        },
    );
});

describe('Agents grid cell state', () => {
    const row = (status: 'ready' | 'unknown') => ({ key: 'codex', entry: { agentId: 'codex', title: 'Codex' }, status, signIn: null, trouble: false }) as unknown as Parameters<typeof resolveAgentGridCellState>[0];
    it('says Ready only for a known ready Agent, and nothing for one whose state is unknown', () => {
        expect(resolveAgentGridCellState(row('ready'), false)?.label).toBe('settingsAgents.collection.ready');
        // A failed check or an offline Machine on a first visit leaves the state unknown: no status line, never "Ready".
        expect(resolveAgentGridCellState(row('unknown'), false)).toBeNull();
    });
});
