import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

afterEach(() => standardCleanup());

it('draws a custom Agent with the custom Agent mark, never a letter', async () => {
    const { resolveConfiguredAcpAgentCatalogProjection } = await import('@/agents/backendCatalog/agentCatalogProjection');
    const { AgentCatalogIdentityIcon } = await import('./AgentCatalogIdentityIcon');
    const definition = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        id: 'review', name: 'review', title: 'Review agent', launch: { kind: 'npm', package: 'fixture', version: '1.0', args: [] },
        env: {}, createdAt: 1, updatedAt: 1,
    }] }).definitions[0]!;
    const entry = resolveConfiguredAcpAgentCatalogProjection(definition, { enabledAgentIds: [] });
    const screen = await renderScreen(<AgentCatalogIdentityIcon entry={entry} current={false}
        machineId={null} serverId={null} testID="configured-agent-mark" />);
    expect(screen.findByTestId('configured-agent-mark')).not.toBeNull();
    expect(screen.getTextContent()).toBe('');
});

it('keeps a registry logo and draws every other added Agent with the custom Agent mark', async () => {
    const { ConfiguredAgentMark } = await import('./ConfiguredAgentMark');
    const { getAgentUiConfig } = await import('@/agents/registry/registryUi');
    const sourceOf = async (mark?: React.ComponentProps<typeof ConfiguredAgentMark>['mark']) => {
        const screen = await renderScreen(<ConfiguredAgentMark title="Review agent" mark={mark} pixelSize={20} />);
        return screen.root.findByType(HappierBrandMark).props.brand.light;
    };
    const plug = getAgentUiConfig('custom-acp').brandArtwork?.light;
    const logo = { uri: 'https://registry.example/review.svg' };
    expect(plug).toBeDefined();
    expect(await sourceOf()).toEqual(plug);
    expect(await sourceOf({ displayName: 'Review agent' })).toEqual(plug);
    expect(await sourceOf({ displayName: 'Review agent', light: logo })).toEqual(logo);
});
