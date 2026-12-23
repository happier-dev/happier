import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAPPIER_COLLECTION_LIST_METRICS, resolveHappierCollectionTreeChildIndentPx } from '@happier-dev/plugin-ui/presentation';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createSessionItemRowViewModel } from './sessionItemRowViewModelTestFixture';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const platformState = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' }));

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});
vi.mock('react-native-gesture-handler', () => ({
    Swipeable: (props: Record<string, unknown>) => React.createElement('Swipeable', props),
    GestureDetector: (props: React.PropsWithChildren) => React.createElement('GestureDetector', props, props.children),
}));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Record<string, unknown>) => React.createElement('DropdownMenu', props),
}));
vi.mock('@/components/ui/forms/dropdown/ContextMenu', () => ({
    ContextMenu: (props: Record<string, unknown>) => React.createElement('ContextMenu', props),
}));
vi.mock('@/components/ui/avatar/Avatar', () => ({ Avatar: 'Avatar' }));
vi.mock('@/agents/registry/AgentIcon', () => ({ AgentIcon: 'AgentIcon' }));
vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => vi.fn() }));
vi.mock('@/hooks/ui/useHappyAction', () => ({ useHappyAction: (fn: unknown) => [false, fn] }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => undefined) }));

installSessionShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ pathname: '/workflows/runs' }).module;
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const boundary = await createReactNativeWebMock();
        return { ...boundary, Platform: { ...boundary.Platform, get OS() { return platformState.os; } } };
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
    storage: async () => {
        const { createStorageModuleStub, createUseSettingMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSetting: createUseSettingMock({ fallback: () => undefined }),
            useHasUnreadMessages: () => false,
            useSession: () => null,
            useLocalSetting: ((_key: string) => null) as never,
        });
    },
});

const { SessionItem } = await import('./SessionItem');

const STEP = resolveHappierCollectionTreeChildIndentPx();
const GLYPH_CENTRE = HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox / 2;

function flatStyle(style: unknown): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const visit = (value: unknown) => {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === 'object') Object.assign(out, value);
    };
    visit(style);
    return out;
}

async function renderReport(props: Readonly<{ id: string; reportsDepth: number; treeLevel?: number; reportsFirst?: boolean; reportsLast?: boolean }>) {
    const session = createSessionFixture({
        id: props.id, active: true, presence: 'online',
        metadata: { name: 'Report', path: '/Users/tester/project', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1' } as Session['metadata'],
    });
    const screen = await renderScreen(
        <SessionItem session={session} rowViewModel={createSessionItemRowViewModel({ session })}
            reportsDepth={props.reportsDepth} treeLevel={props.treeLevel}
            reportsFirst={props.reportsFirst} reportsLast={props.reportsLast} />,
    );
    const connector = screen.findByTestId(`session-list-item-reports-connector-${props.id}`);
    return { screen, connector, style: connector ? flatStyle(connector.props.style) : null };
}

describe('SessionItem reports guide line', () => {
    afterEach(() => { standardCleanup(); platformState.os = 'web'; });

    it('stands under the lead icon column: one tree step per level above the row, plus half a glyph box', async () => {
        const direct = await renderReport({ id: 'direct', reportsDepth: 1 });
        expect(direct.style?.left).toBe(GLYPH_CENTRE);
        const nested = await renderReport({ id: 'nested', reportsDepth: 2 });
        expect(nested.style?.left).toBe(STEP + GLYPH_CENTRE);
        const inProject = await renderReport({ id: 'in-project', reportsDepth: 1, treeLevel: 1 });
        expect(inProject.style?.left).toBe(STEP + GLYPH_CENTRE);
    });

    it('fades only the open ends: first report at its top, last at its bottom, a middle report stays solid', async () => {
        const middle = await renderReport({ id: 'middle', reportsDepth: 1 });
        expect(middle.style?.maskImage).toBeUndefined();
        const first = await renderReport({ id: 'first', reportsDepth: 1, reportsFirst: true });
        expect(String(first.style?.maskImage)).toMatch(/^linear-gradient\(to bottom, transparent 0px, black 16px, black 100%/);
        expect(first.style?.top).toBe(0);
        const last = await renderReport({ id: 'last', reportsDepth: 1, reportsLast: true });
        expect(String(last.style?.maskImage)).toMatch(/black calc\(100% - 16px\), transparent 100%\)$/);
        expect(last.style?.bottom).toBe(0);
        const only = await renderReport({ id: 'only', reportsDepth: 1, reportsFirst: true, reportsLast: true });
        expect(String(only.style?.maskImage)).toContain('transparent 0px, black 16px');
        expect(String(only.style?.maskImage)).toContain('calc(100% - 16px)');
    });

    it('keeps the solid line on native', async () => {
        platformState.os = 'ios';
        const first = await renderReport({ id: 'native-first', reportsDepth: 1, reportsFirst: true });
        expect(first.style?.maskImage).toBeUndefined();
    });
});
