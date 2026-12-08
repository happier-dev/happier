/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { installModalComponentCommonModuleMocks } from '../modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installModalComponentCommonModuleMocks({ reactNative: async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
} });
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());

const { ModalCardFrame } = await import('./ModalCardFrame');
const { PluginUiHostPresentationScope } = await import('@happier-dev/plugin-ui/advanced');
const { HappierChoiceField, HappierText } = await import('@happier-dev/plugin-ui/presentation');
const { projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
const { readPluginUiHostTypography } = await import('@/components/plugins/surfaces/pluginUiThemeProjection');
const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
const theme = createPluginSurfaceContextFixture().theme;

it('floats a field menu outside the modal card flow and settles the chosen value while retaining the draft', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    // Browser geometry is the platform boundary beneath the real Popover placement owner.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, left: 100, top: 100, right: 380, bottom: 140, width: 280, height: 40,
        toJSON: () => ({}),
    });
    function Form() {
        const [team, setTeam] = React.useState<string | readonly string[]>('studio');
        return <ModalCardFrame title="Connect" testID="choice-card" footer={<button>Connect</button>}>
            <HappierChoiceField label="Team" testID="team" theme={theme} value={team} onChange={setTeam}
                options={[{ value: 'studio', label: 'Fathom Studio', testID: 'studio' }, { value: 'personal', label: 'Personal', testID: 'personal' }]} />
            <input data-testid="choice-draft" defaultValue="Keep the draft" />
        </ModalCardFrame>;
    }
    try {
        await act(async () => root.render(<Form />));
        const card = document.querySelector<HTMLElement>('[data-testid="choice-card"]')!;
        const draft = card.querySelector<HTMLInputElement>('[data-testid="choice-draft"]')!;
        await act(async () => card.querySelector<HTMLElement>('[data-testid="team.trigger"]')!.click());
        const menu = document.querySelector<HTMLElement>('[data-testid="team"]')!;
        expect(menu).not.toBeNull();
        expect(card.contains(menu)).toBe(false);
        await act(async () => document.querySelector<HTMLElement>('[data-testid="personal"]')!.click());
        expect(card.querySelector('[data-testid="team.trigger"]')?.textContent).toContain('Personal');
        expect(card.querySelector('[data-testid="choice-draft"]')).toBe(draft);
        expect(draft.value).toBe('Keep the draft');
    } finally {
        await act(async () => root.unmount());
        rect.mockRestore();
        host.remove();
    }
});

it('preserves the inherited presentation host of a modal body', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const typography = readPluginUiHostTypography();
    const inherited = createPluginUiPrivatePresentationHost(undefined, {
        typography: { ...typography, body: { ...typography.body, fontFamily: 'monospace' } },
    });
    try {
        await act(async () => root.render(<PluginUiHostPresentationScope
            environment={projectHappierUiEnvironment(createPluginSurfaceContextFixture())} presentationHost={inherited}>
            <ModalCardFrame title="Choose a team"><HappierText variant="body" testID="inherited-type">Teams</HappierText></ModalCardFrame>
        </PluginUiHostPresentationScope>));
        expect(document.querySelector<HTMLElement>('[data-testid="inherited-type"]')!.style.fontFamily).toContain('monospace');
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
