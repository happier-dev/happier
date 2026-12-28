// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { Button, defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1, TriageSourceDescriptorV1Schema,
} from '@happier-dev/triage-protocol/v1';

import { MarkdownEditModeMenu } from '@/components/ui/markdown/editorChrome/MarkdownEditModeMenu';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../../packages/plugin-ui/src/presentationHost/context';
import de from '../../../../../../packages/plugins/triage/assets/i18n/de.json';
import en from '../../../../../../packages/plugins/triage/assets/i18n/en.json';
import fr from '../../../../../../packages/plugins/triage/assets/i18n/fr.json';
import pl from '../../../../../../packages/plugins/triage/assets/i18n/pl.json';
import ru from '../../../../../../packages/plugins/triage/assets/i18n/ru.json';
import { TriageCreateTaskFields } from '../../../../../../packages/plugins/triage/src/ui/detail/taskFields';
import { createTriageEphemeralSharedScopeFixture } from '../../../../../../packages/plugins/triage/src/ui/window/ephemeralSharedScope.test-support';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
const words = vi.hoisted(() => ({ rich: '', raw: '' }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key) => key.endsWith('editor.rich') ? words.rich : key.endsWith('editor.raw') ? words.raw : key,
}));
installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shots = process.env.HAPPIER_WEB_LAYOUT_SHOTS;
const PAGE_GUTTER = 16;
const CATALOGS = { de, en, fr, pl, ru };

/** One source that can create a task with a title and notes. */
function taskSourceContributions() {
    const { configuredInstance: { instance: { source } }, descriptor } = createTriageSourceV1Fixture();
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol };
    const custody = (registeredRootId: string) => ({ kind: 'development' as const, registeredRootId });
    const contributor = { pluginId: source.pluginId, contributionId: source.localId, occurrenceId: 'source-one', sourceCustody: custody('task-source') };
    return {
        target: { pluginId: 'happier.triage', occurrenceId: 'triage-one', sourceCustody: custody('triage-source') },
        points: [{ pointId: point.pointId, protocols: [{ protocol, contributions: [{ contributor, protocol,
            descriptor: PluginJsonValueV2Schema.parse(TriageSourceDescriptorV1Schema.parse({ ...descriptor, kinds: [{ id: 'issue', task: true, workflowSubject: 'issue',
                displayName: 'Issue', taskCapabilities: { createFields: ['title', 'body'] } }] })),
            operations: ['create', 'get'].map((role) => ({ point, contributor, role, action: { pluginId: source.pluginId, localId: role } })),
            surfaces: [],
        }] }] }],
    };
}

/** The App's own pieces in the footer: its Rich / Raw choice, and the Action control where the form declares it. */
function AppPieces({ children }: React.PropsWithChildren) {
    const host = useOptionalPluginUiPresentationHost()!;
    return <PluginUiPresentationHostProviderInternal host={{ ...host,
        renderMarkdownEditorModeToggle: () => <MarkdownEditModeMenu mode="rich" onChange={() => {}} richEligible presentation="quiet" testID="mode" />,
        renderActionControl: ({ presentation }) => <Button testID="create" title={presentation.title} variant={presentation.variant}
            disabled={presentation.disabled} onPress={() => {}} />,
    }}>{children}</PluginUiPresentationHostProviderInternal>;
}

// Phone walkthrough on the 12-28 App: "Abbrechen" stood on three lines ("Abbr / eche / n") beside the notes' mode and
// "Aufgabe erstellen".
it.each([
    ['en', 390, 'Rich', 'Raw'], ['de', 390, 'Formatiert', 'Roh'], ['de', 360, 'Formatiert', 'Roh'], ['fr', 360, 'Enrichi', 'Brut'],
    ['pl', 360, 'Rozszerzony', 'Tekst'], ['ru', 360, 'Визуально', 'Текст'],
] as const)("keeps the new task's Cancel and Create on one line each (%s, %i)", async (locale, width, rich, raw) => {
    Object.assign(words, { rich, raw });
    const translations = CATALOGS[locale] as Record<string, string>;
    const cancel = translations['plugins.triage.tasks.cancel']!;
    const create = translations['plugins.triage.tasks.create']!;
    const source = createTriageSourceV1Fixture().configuredInstance;
    const fixture = await createPluginUiTestkit({
        identity: { instanceId: 'task-form-footer', mountNonce: 'task-form-footer' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => <AppPieces><View testID="form" style={{ width: width - PAGE_GUTTER * 2, height: 600 }}>
            <TriageCreateTaskFields sources={[{ configured: source, sourceInstanceId: source.instance.sourceInstanceId,
                configurationRowId: 'engineering-source-row', displayLabel: 'Engineering' }]}
                sourcesLoaded sourcesUnavailableReason={null} pushed draft={{ title: 'Fix checkout' }} onApplied={async () => undefined}
                onClose={() => undefined} />
        </View></AppPieces>),
        surfaceContext: createSurfaceContextFixture({ locale, translations, targetedContributions: taskSourceContributions() }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
        handlers: { actionControl: createPluginUiActionControlTestHost(async () => ({ ok: true, result: null })).handler, executeAction: () => null },
    });
    try {
        // The place comes first; its draft then holds the footer.
        await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
        await vi.waitFor(() => expect(document.querySelector('[data-testid="create"]')).not.toBeNull());
        const layout = await measureWebLayout(document.body, {
            viewport: { width, height: 640 }, texts: [cancel, create], settle: (replay) => act(replay),
            ...(shots ? { screenshotPath: `${shots}/form-${locale}-${width}.png` } : {}),
        });
        const lineTops = (label: string) => new Set(layout.textRects(label).flatMap((rect) => rect.textFragments ?? []).map((line) => Math.round(line.top)));
        expect(lineTops(cancel).size, cancel).toBe(1);
        expect(lineTops(create).size, create).toBe(1);
        const form = layout.rect('form');
        const cancelBox = layout.textRects(cancel)[0]!;
        const createBox = layout.rect('create');
        const mode = layout.rect('mode:raw');
        // Cancel stands before Create on its line, neither leaves the form, and the notes' mode never runs into them.
        expect(cancelBox.right).toBeLessThanOrEqual(createBox.left);
        expect(cancelBox.top).toBeLessThan(createBox.bottom);
        expect(createBox.right).toBeLessThanOrEqual(form.right + PAGE_GUTTER);
        expect(mode.right <= cancelBox.left || mode.bottom <= createBox.top).toBe(true);
        expect(createBox.receivesPointer).toBe(true);
    } finally {
        await fixture.dispose();
    }
});
