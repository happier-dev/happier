import React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';
import { HappierMaterialRoleProvider } from '@happier-dev/plugin-ui/presentation';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installAgentInputCommonModuleMocks();

let detailPaneRenderCount = 0;

vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: any) => React.createElement('Item', props, null),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: (props: any) => React.createElement('ItemGroup', props, props.children),
}));

vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemListStatic: (props: any) => React.createElement('ItemListStatic', props, props.children),
}));

vi.mock('./AgentInputChipPickerDetailPane', () => ({
    AgentInputChipPickerDetailPane: (props: any) => {
        detailPaneRenderCount += 1;
        return React.createElement('AgentInputChipPickerDetailPane', {
            ...props,
            testID: 'agent-input-chip-picker.detail-pane',
        }, null);
    },
}));

vi.mock('./AgentInputChipPickerOptionSelector', () => ({
    AgentInputChipPickerOptionSelector: (props: any) => {
        const sections = Array.isArray(props.sections) ? props.sections : [];
        return React.createElement(
            'View',
            { testID: 'agent-input-chip-picker.option-rail' },
            sections.flatMap((section: any) => Array.isArray(section?.options) ? section.options : [])
                .map((option: any) => React.createElement(
                    'Pressable',
                    {
                        key: String(option.id),
                        testID: `agent-input-chip-picker.option:${option.id}`,
                        onPress: () => props.onFocusOption?.(String(option.id)),
                    },
                    null,
                )),
        );
    },
}));

describe('AgentInputChipPickerPanel', () => {
    it('reconciles an external selection change without a passive follow-up render', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        const options = [
            { id: 'one', label: 'One', detailDescription: 'Primary checkout' } as any,
            { id: 'two', label: 'Two', detailDescription: 'Feature checkout' } as any,
        ];
        detailPaneRenderCount = 0;

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={options}
            selectedOptionId="one"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);
        const rendersAfterMount = detailPaneRenderCount;

        await screen.update(<AgentInputChipPickerPanel
            title="Pick"
            options={[...options]}
            selectedOptionId="two"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);

        expect(screen.findByTestId('agent-input-chip-picker.detail-pane')?.props.option.id).toBe('two');
        expect(detailPaneRenderCount).toBe(rendersAfterMount + 1);
    });

    it('does not render inner scroll views in simple mode', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                { id: 'one', label: 'One' } as any,
                { id: 'two', label: 'Two' } as any,
            ]}
            selectedOptionId="one"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);

        expect(screen.findByTestId('agent-input-chip-picker')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.title')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.close')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.option:one')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.option:two')).toBeTruthy();
        expect(screen.findAllByType('ScrollView')).toHaveLength(0);
    });

    it('keeps the picker open when a choice is refused', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        const onSelect = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
        const onRequestClose = vi.fn();
        const screen = await renderScreen(<AgentInputChipPickerPanel title="Pick"
            options={[{ id: 'pick', label: 'Pick' }]} onSelect={onSelect} onRequestClose={onRequestClose} />);
        await screen.pressByTestIdAsync('agent-input-chip-picker.option:pick');
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(onRequestClose).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('agent-input-chip-picker.option:pick');
        await vi.waitFor(() => expect(onRequestClose).toHaveBeenCalled());
        expect(onRequestClose).toHaveBeenCalledOnce();
    });

    it('keeps split detailed selector rows reachable through a scrollable rail', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            maxHeight={321}
            options={[
                { id: 'one', label: 'One', detailDescription: 'Primary checkout' } as any,
                { id: 'two', label: 'Two', detailDescription: 'Feature checkout' } as any,
            ]}
            selectedOptionId="one"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);

        expect(screen.findByTestId('agent-input-chip-picker')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.title')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.close')).toBeTruthy();
        const railScroll = screen.findByTestId('agent-input-chip-picker.option-rail-scroll');
        expect(railScroll).toBeTruthy();
        expect(railScroll?.type).toBe('ScrollView');
        expect(railScroll?.parent?.props.style).toEqual(expect.arrayContaining([
            expect.objectContaining({ maxHeight: 321 }),
        ]));
        expect(screen.findByTestId('agent-input-chip-picker.option-rail')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.detail-pane')).toBeTruthy();
    });

    // Owner 2026-11-11 (desktop #23): the engine popover's agent rail was an opaque near-black slab beside the glass.
    it('fills the split rail through the containing material, so on glass it is part of the same glass', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        const glass = 'rgba(235, 230, 225, 0.02)';
        const screen = await renderScreen(<HappierMaterialRoleProvider role="floating" resolveMaterialColor={() => glass}>
            <AgentInputChipPickerPanel
                title="Pick"
                maxHeight={321}
                options={[
                    { id: 'one', label: 'One', detailDescription: 'Primary checkout' } as any,
                    { id: 'two', label: 'Two', detailDescription: 'Feature checkout' } as any,
                ]}
                selectedOptionId="one"
                onSelect={() => {}}
                onRequestClose={() => {}}
            />
        </HappierMaterialRoleProvider>);
        const rail = screen.findByTestId('agent-input-chip-picker.option-rail-scroll')!.parent!;
        const fill = Object.assign({}, ...[rail.props.style].flat(Infinity).filter(Boolean)).backgroundColor;
        expect(fill).toBe(glass);
    });

    it('keeps the selector rail visible for a single detailed option', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                { id: 'one', label: 'One', detailDescription: 'Primary checkout' } as any,
            ]}
            selectedOptionId="one"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);

        expect(screen.findByTestId('agent-input-chip-picker')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.option-rail')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.option:one')).toBeTruthy();
        expect(screen.findByTestId('agent-input-chip-picker.detail-pane')).toBeTruthy();
    });

    it('omits the title row when the title is empty', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title=""
            showCloseButton={false}
            options={[
                { id: 'one', label: 'One' } as any,
            ]}
            selectedOptionId="one"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);

        expect(screen.findByTestId('agent-input-chip-picker')).toBeTruthy();
        expect(screen.findAllByTestId('agent-input-chip-picker.title')).toHaveLength(0);
        expect(screen.findAllByTestId('agent-input-chip-picker.close')).toHaveLength(0);
    });

    it('dismisses the picker when the close button is pressed', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        const onRequestClose = vi.fn();

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                { id: 'one', label: 'One' } as any,
            ]}
            selectedOptionId="one"
            onSelect={() => {}}
            onRequestClose={onRequestClose}
        />);

        await screen.pressByTestIdAsync('agent-input-chip-picker.close');
        expect(onRequestClose).toHaveBeenCalledTimes(1);
    });

    it('closes by default when selecting an immediate option in detailed mode', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        const onRequestClose = vi.fn();
        const onSelect = vi.fn();
        const onSelectImmediate = vi.fn();

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                { id: 'one', label: 'One', detailDescription: 'Primary checkout' } as any,
                {
                    id: 'two',
                    label: 'Two',
                    detailDescription: 'Feature checkout',
                    onSelectImmediate,
                } as any,
            ]}
            selectedOptionId="one"
            onSelect={onSelect}
            onRequestClose={onRequestClose}
        />);

        await screen.pressByTestIdAsync('agent-input-chip-picker.option:two');
        expect(onSelectImmediate).toHaveBeenCalledTimes(1);
        expect(onSelect).not.toHaveBeenCalled();

        // `deferAgentInputPopoverClose` uses `setTimeout(0)` on web to avoid click fall-through.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(onRequestClose).toHaveBeenCalledTimes(1);
    });

    it('keeps the popover open when immediate selection opts out of auto-close', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        const onRequestClose = vi.fn();
        const onSelectImmediate = vi.fn();

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                { id: 'one', label: 'One', detailDescription: 'Primary checkout' } as any,
                {
                    id: 'two',
                    label: 'Two',
                    detailDescription: 'Feature checkout',
                    closeOnSelectImmediate: false,
                    onSelectImmediate,
                } as any,
            ]}
            selectedOptionId="one"
            onSelect={() => {}}
            onRequestClose={onRequestClose}
        />);

        await screen.pressByTestIdAsync('agent-input-chip-picker.option:two');
        expect(onSelectImmediate).toHaveBeenCalledTimes(1);

        // Allow any deferred close to run (it should not be scheduled for this option).
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(onRequestClose).not.toHaveBeenCalled();
    });

    it('keeps a preserved detail option focused when an immediate selection updates the selected option', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                {
                    id: 'favorites',
                    label: 'Favorites',
                    preserveFocusOnExternalSelectionChange: true,
                    renderDetailContent: () => React.createElement('View', { testID: 'detail:favorites' }),
                },
                {
                    id: 'engine:codex',
                    label: 'Codex',
                    renderDetailContent: () => React.createElement('View', { testID: 'detail:codex' }),
                },
            ]}
            selectedOptionId="favorites"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);

        expect(screen.findByTestId('agent-input-chip-picker.detail-pane')?.props.option.id).toBe('favorites');

        await screen.update(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                {
                    id: 'favorites',
                    label: 'Favorites',
                    preserveFocusOnExternalSelectionChange: true,
                    renderDetailContent: () => React.createElement('View', { testID: 'detail:favorites' }),
                },
                {
                    id: 'engine:codex',
                    label: 'Codex',
                    renderDetailContent: () => React.createElement('View', { testID: 'detail:codex' }),
                },
            ]}
            selectedOptionId="engine:codex"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);

        expect(screen.findByTestId('agent-input-chip-picker.detail-pane')?.props.option.id).toBe('favorites');
    });

    it('inspects an option that owns an apply action without applying or closing', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        const onApply = vi.fn();
        const onSelect = vi.fn();
        const onRequestClose = vi.fn();

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                { id: 'one', label: 'One', detailDescription: 'Running this Session' } as any,
                {
                    id: 'two',
                    label: 'Two',
                    detailDescription: 'Continue with Two',
                    onApply,
                } as any,
            ]}
            selectedOptionId="one"
            onSelect={onSelect}
            onRequestClose={onRequestClose}
        />);

        await screen.pressByTestIdAsync('agent-input-chip-picker.option:two');

        expect(screen.findByTestId('agent-input-chip-picker.detail-pane')?.props.option.id).toBe('two');
        expect(onApply).not.toHaveBeenCalled();
        expect(onSelect).not.toHaveBeenCalled();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(onRequestClose).not.toHaveBeenCalled();
    });

    it('keeps its footer beneath both a plain list and a detailed picker', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');
        for (const detailDescription of [undefined, 'Engine detail']) {
            const screen = await renderScreen(<AgentInputChipPickerPanel
                title=""
                options={[{ id: 'one', label: 'One', detailDescription }]}
                onSelect={() => {}}
                onRequestClose={() => {}}
                footer={React.createElement('View', { testID: 'picker-foot' })}
            />);
            expect(screen.findByTestId('picker-foot')).toBeTruthy();
        }
    });

    it('lets a focused option name its own apply consequence', async () => {
        const { AgentInputChipPickerPanel } = await import('./AgentInputChipPickerPanel');

        const screen = await renderScreen(<AgentInputChipPickerPanel
            title="Pick"
            options={[
                { id: 'one', label: 'One', detailDescription: 'Running this Session' } as any,
                {
                    id: 'two',
                    label: 'Two',
                    detailDescription: 'Continue with Two',
                    applyLabel: 'Continue with Two',
                    onApply: () => {},
                } as any,
            ]}
            selectedOptionId="one"
            applyLabel="Use"
            onSelect={() => {}}
            onRequestClose={() => {}}
        />);

        expect(screen.findByTestId('agent-input-chip-picker.detail-pane')?.props.applyLabel).toBe('Use');

        await screen.pressByTestIdAsync('agent-input-chip-picker.option:two');

        expect(screen.findByTestId('agent-input-chip-picker.detail-pane')?.props.applyLabel).toBe('Continue with Two');
    });
});
