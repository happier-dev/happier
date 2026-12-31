// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DESIGN_WORK_ARTIFACT_KIND_V1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { WorkflowDefinitionArtifactBodyV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { darkTheme } from '@/theme';
import * as mapPresentation from '@happier-dev/plugin-ui/presentation';

import { ArtifactReadOnlyPreview } from './ArtifactReadOnlyPreview.web';
import { resolveArtifactReadOnlyViewer } from './artifactReadOnlyViewer.web';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { darkTheme } = await import('@/theme');
    return createUnistylesMock({ theme: darkTheme });
});

it('opens an owned Design Work with readable viewer chrome in the dark app theme', async () => {
    const load = resolveArtifactReadOnlyViewer(DESIGN_WORK_ARTIFACT_KIND_V1);
    expect(load).toBeDefined();
    await load!();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const artifact: DecryptedArtifact = {
        id: 'pricing-work', title: 'Pricing', headerVersion: 1, bodyVersion: 1, seq: 1,
        isDecrypted: true, createdAt: 0, updatedAt: 0,
        rawHeader: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 },
        body: JSON.stringify({
            v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
            nodes: { frame: { kind: 'frame', title: 'Starter Plan', children: [] } },
            frames: {
                frame: {
                    frameId: 'frame', frameRevision: 1, stylesheet: '', styles: {},
                    layerTree: { roots: ['copy'], nodes: { copy: { kind: 'text', text: 'Start here' } } },
                },
            },
            viewports: [], themeModes: [], assets: [],
        }),
    };

    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        disconnect() {}
    });
    try {
        await act(async () => root.render(
            <ArtifactReadOnlyPreview artifact={artifact}><p>Generic artifact preview</p></ArtifactReadOnlyPreview>,
        ));
        const canvas = host.querySelector('[role="region"][aria-label="Design canvas"]');
        expect(canvas).not.toBeNull();
        const viewerHost = canvas?.closest<HTMLElement>('[aria-busy]');
        expect(viewerHost?.style.getPropertyValue('--fg')).toBe(darkTheme.colors.text.primary);
        expect(viewerHost?.style.getPropertyValue('--fill')).toBe(darkTheme.colors.surface.base);
        expect(host.textContent).not.toContain('Generic artifact preview');
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
        host.remove();
    }
});

it('opens a declared Workflow viewer and falls back for unrecognized kinds and unreadable content', async () => {
    const layout = vi.spyOn(mapPresentation, 'buildHappierWorkMap');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const body = JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
        kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'release', name: 'Approve the release',
            document: { text: 'Ready to release?', references: [], attachments: [] },
        }] },
    }));
    const artifact: DecryptedArtifact = {
        id: 'approval-flow', title: 'Release Flow', headerVersion: 1, bodyVersion: 1, seq: 1,
        isDecrypted: true, createdAt: 0, updatedAt: 0, body,
        rawHeader: { kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 },
    };
    const render = (value: DecryptedArtifact) => act(async () => root.render(
        <ArtifactReadOnlyPreview artifact={value}><p>Generic artifact preview</p></ArtifactReadOnlyPreview>,
    ));

    // jsdom has no ResizeObserver; the Workflow viewer measures its host with the browser's.
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    });
    try {
        const load = resolveArtifactReadOnlyViewer(WORKFLOW_DEFINITION_ARTIFACT_KIND_V1);
        expect(load).toBeDefined();
        await expect(load!()).resolves.toHaveProperty('mount');
        await render(artifact);
        await vi.waitFor(() => expect(host.querySelector('[data-testid="workflow-preview"]')?.textContent ?? host.textContent).toContain('Approve the release'));
        expect(host.textContent).not.toContain('Generic artifact preview');
        expect(layout).toHaveBeenCalledTimes(1);

        await render({ ...artifact, id: 'ordinary', rawHeader: { kind: 'doc' } });
        expect(host.textContent).toBe('Generic artifact preview');

        await render({ ...artifact, body: 'broken payload', bodyVersion: 2 });
        await vi.waitFor(() => expect(host.textContent).toBe('Generic artifact preview'));
    } finally {
        layout.mockRestore();
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
        host.remove();
    }
});
