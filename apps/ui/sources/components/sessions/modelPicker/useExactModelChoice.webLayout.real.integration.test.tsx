// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

// The window size is the platform boundary under test.
let viewport = { width: 1440, height: 900 };
const resizeListeners = new Set<() => void>();
vi.mock('react-native', async () => {
    const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const { useSyncExternalStore } = await vi.importActual<typeof import('react')>('react');
    const dimensions = () => ({ ...viewport, scale: 1, fontScale: 1 });
    const useWindow = () => useSyncExternalStore((changed) => { resizeListeners.add(changed); return () => { resizeListeners.delete(changed); }; },
        () => viewport) && dimensions();
    return { ...native, Dimensions: { get: dimensions,
        addEventListener: native.Dimensions.addEventListener.bind(native.Dimensions) }, useWindowDimensions: useWindow };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge();

const agentTargetKey = 'agent:happier.agent.codex/codex';
const account = (id: string) => TeamCredentialResourceCatalogEntryV1Schema.parse({
    id, teamId: 'acme', resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
    displayName: { content: { t: 'plain', v: id }, recipientEnvelope: null, legacyPlaintext: true },
    mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'team_visibility_required',
    providerModels: Array.from({ length: 9 }, (_, index) => ({
        selection: { kind: 'team_credential_provider_model', teamId: 'acme', resourceId: id, expectedResourceRevision: 1,
            deliveryMode: 'brokered', agentTargetKey, modelId: `model-${index}` },
        descriptor: { id: `model-${index}`, name: `Model ${index}` }, sourceRevision: 'source-1', availability: 'available',
        application: { agentTargetKey, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
            endpointTemplateId: 'responses', protocol: 'openai-responses' },
    })),
    sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
});

const low = { width: 1440, height: 520 };
it.each([{ label: 'a low window', opened: low, size: low }, { label: 'a phone', opened: { width: 390, height: 844 }, size: { width: 390, height: 844 } },
    { label: 'a window made low while it is open', opened: { width: 1440, height: 900 }, size: low }])(
    'keeps a long exact-model card inside $label and its last model in reach', async ({ opened, size }) => {
        viewport = opened;
        const { useExactModelChoice } = await import('./useExactModelChoice');
        const { ModalProvider } = await import('@/modal');
        let open!: () => void;
        const teamModelChoice = { teamCredentialResources: [account('one'), account('two')],
            teamCredentialDisplayNames: { one: 'One', two: 'Two' }, teamNameById: { acme: 'Acme' } };
        function Host() {
            const choice = useExactModelChoice({ agentTargetKey, agentId: null, machineId: null, serverId: null,
                selected: null, title: 'Model', fallbackLabel: 'Choose', teamModelChoice });
            open = () => choice.open(() => {});
            return null;
        }
        const host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        try {
            await act(async () => root.render(<ModalProvider><Host /></ModalProvider>));
            await act(async () => open());
            const last = 'model-picker-overlay-option:' + JSON.stringify(['team_resource', 'acme', 'two', 1, 'brokered', agentTargetKey, 'model-8']);
            const settle = (replay: () => Promise<void>) => act(replay);
            if (opened !== size) {
                await measureWebLayout(document.body, { viewport: opened, settle });
                await act(async () => { viewport = size; for (const changed of resizeListeners) changed(); });
                // The list keeps its height for a moment, then takes the room it has.
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
            }
            const layout = await measureWebLayout(document.body, { viewport: size, focusedTestId: last,
                settle });
            const card = layout.rect('exact-model-choice');
            expect(card.top).toBeGreaterThanOrEqual(0);
            expect(card.bottom).toBeLessThanOrEqual(size.height);
            // Focus also scrolls a clipped card, which a person cannot do: the whole list lies inside it.
            const list = layout.rect('model-picker-overlay-selection-list');
            expect(list.top).toBeGreaterThanOrEqual(card.top);
            expect(list.bottom).toBeLessThanOrEqual(card.bottom);
            expect(layout.rect(last).bottom).toBeLessThanOrEqual(card.bottom);
            expect(layout.rect(last).receivesPointer).toBe(true);
        } finally {
            await act(async () => root.unmount());
            host.remove();
        }
    },
);
