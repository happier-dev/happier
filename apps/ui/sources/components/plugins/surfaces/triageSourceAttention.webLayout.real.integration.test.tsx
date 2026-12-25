// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import {
    testkitEntryRef, testkitLocator, testkitSnapshot, testkitViewer,
    TESTKIT_SOURCE_INSTANCE_ID, TRIAGE_TESTKIT_SOURCE,
} from '../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support';
import {
    TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1, TriageListEntriesResultV1Schema,
} from '../../../../../../packages/plugins/triage/src/actions/listEntriesProtocol';
import { TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1 } from '../../../../../../packages/plugins/triage/src/actions/savedViewsProtocol';
import { TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1 } from '../../../../../../packages/plugins/triage/src/actions/userMarksProtocol';
import {
    TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, TriageMountedUiInputV1Schema,
} from '../../../../../../packages/plugins/triage/src/actions/mountedUiProtocol';
import { invokeTriageMountedUiAction } from '../../../../../../packages/plugins/triage/src/ui/mountedActions';
import { renderSurface } from '../../../../../../packages/plugins/triage/src/ui/surface';
import { createTriageEphemeralSharedScopeFixture } from '../../../../../../packages/plugins/triage/src/ui/window/ephemeralSharedScope.test-support';
import { refreshTriageListWindow } from '../../../../../../packages/plugins/triage/src/ui/window/mountedWindow';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([1440, 390])('keeps the first PR and New task in place when source attention lands at %ipx, and opens source details', async (width) => {
    const scope = createTriageEphemeralSharedScopeFixture();
    const healthy = TESTKIT_SOURCE_INSTANCE_ID;
    const failing = '22222222-2222-4222-8222-222222222222';
    const source = TRIAGE_TESTKIT_SOURCE;
    const title = 'Keep this pull request visible';
    const label = '1 source needs attention';
    const assembledAtMs = Date.now();
    let failed = false;
    const fixture = await createPluginUiTestkit({
        identity: { instanceId: 'late-source-attention', mountNonce: 'late-source-attention' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: renderSurface,
        surfaceContext: createSurfaceContextFixture({ mount: { kind: 'destination',
            destination: { pluginId: 'happier.triage', localId: 'triage' }, container: 'appPage' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope }),
        handlers: { executeAction: async ({ action, input, signal }) => {
            if (action === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1) {
                const { mountId, operation } = TriageMountedUiInputV1Schema.parse(input);
                return await invokeTriageMountedUiAction(scope, mountId, operation, signal ?? new AbortController().signal) as JsonValue;
            }
            if (action === TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1) return { v: 1, availability: 'absent', views: [], revision: 'revision-1' };
            if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) return { v: 1, pins: [] };
            if (action !== TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) throw new Error(`Action not offered here: ${action}`);
            return TriageListEntriesResultV1Schema.parse({
                v: 1, configuredSourcesStatus: 'complete',
                configuredSources: [
                    { sourceInstanceId: healthy, configurationRowId: healthy, source, displayLabel: 'Healthy account', available: true },
                    { sourceInstanceId: failing, configurationRowId: failing, source, displayLabel: 'Failing account', available: true },
                ],
                window: {
                    v: 1, assembledAtMs, coverage: failed ? 'partial' : 'complete',
                    rows: [{
                        entryRef: testkitEntryRef(), lane: '1-open', sortAtMs: assembledAtMs,
                        presence: { kind: 'present', observedAtMs: assembledAtMs },
                        attention: { level: 'required', fromSourceInstanceId: healthy, reasonId: 'reviewRequested', reasonLabel: 'Review requested' },
                        selected: { kind: 'selected', sourceInstanceId: healthy, reason: 'onlyPresent' },
                        observation: { sourceInstanceId: healthy, observedAtMs: assembledAtMs, outcome: {
                            kind: 'present', locator: testkitLocator(), snapshot: testkitSnapshot({ title }),
                            viewer: testkitViewer({ involvement: ['reviewRequested'] }),
                        } },
                        otherObservations: [], observedByCount: 1,
                    }],
                    lanes: [
                        { sourceInstanceId: healthy, source, exhausted: true, health: { kind: 'walkFinished' } },
                        { sourceInstanceId: failing, source, exhausted: !failed, health: failed
                            ? { kind: 'failed', failure: { class: 'authentication', code: 'sign_in_required' } }
                            : { kind: 'walkFinished' } },
                    ],
                },
            }) as unknown as JsonValue;
        }, replacePageLocation: ({ subPath }) => subPath },
    });
    try {
        await act(() => refreshTriageListWindow('view', fixture.context.hostApi, scope));
        await expect(fixture.getByRole('button', { name: title })).resolves.toBeDefined();
        await expect(fixture.queryByRole('button', { name: label })).resolves.toBeUndefined();
        const page = document.body;
        const toolbar = page.querySelector('[data-testid="triage-toolbar"]')!;
        const primarySelector = '[role="button"][aria-label="New task"]';
        const primaryId = 'source-attention-primary';
        toolbar.querySelector(primarySelector)?.setAttribute('data-testid', primaryId);
        const options = { viewport: { width, height: 900 }, settle: (replay: () => Promise<void>) => act(replay) };
        const firstRow = page.querySelector<HTMLElement>('[data-testid^="triage-entry-row:"]')!.dataset.testid!;
        const before = await measureWebLayout(page, options);
        failed = true;
        await act(() => refreshTriageListWindow('manual', fixture.context.hostApi, scope));
        const control = toolbar.querySelector(`[role="button"][aria-label="${label}"]`);
        control?.setAttribute('data-testid', 'source-attention-control');
        toolbar.querySelector(primarySelector)?.setAttribute('data-testid', primaryId);
        const after = await measureWebLayout(page, options);
        expect(after.rect(firstRow).top).toBe(before.rect(firstRow).top);
        expect(control?.textContent).toBe(width === 390 ? '1' : '1 source · Review');
        expect(after.rect('source-attention-control').receivesPointer).toBe(true);
        const create = after.rect(primaryId);
        expect(create.left).toBe(before.rect(primaryId).left);
        expect(create.receivesPointer).toBe(true);
        expect(after.rect('source-attention-control').top).toBe(create.top);
        const attention = after.rect('source-attention-control');
        expect(create.right <= attention.left || attention.right <= create.left).toBe(true);
        expect(attention.left).toBeGreaterThanOrEqual(0);
        expect(attention.right).toBeLessThanOrEqual(width);
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: label })); });
        await expect(fixture.getByText('Configured sources')).resolves.toBeDefined();
        await expect(fixture.queryByRole('button', { name: label })).resolves.toBeUndefined();
    } finally {
        await fixture.dispose();
    }
});
