/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { installDropdownCommonModuleMocks } from './dropdownTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installDropdownCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: React.forwardRef((props: any, ref: any) => {
                const { children, testID, ...rest } = props;
                return React.createElement(
                    'div',
                    {
                        ...rest,
                        ref,
                        'data-testid': testID,
                    },
                    children,
                );
            }),
        });
    },
});

vi.mock('@/components/ui/lists/SelectableRow', () => {
    const React = require('react');
    return {
        SelectableRow: (props: any) => React.createElement('button', {
            type: 'button',
            'data-testid': props.testID,
            onMouseDownCapture: props.onMouseDownCapture,
            onClick: props.onPress,
        }, props.title),
    };
});

vi.mock('@/components/ui/lists/Item', () => {
    const React = require('react');
    return {
        Item: (props: any) => React.createElement('button', {
            type: 'button',
            'data-testid': props.testID,
            onMouseDownCapture: props.onMouseDownCapture,
            onClick: props.onPress,
        }, props.title),
    };
});

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroupSelectionContext: {
        Provider: ({ children }: any) => children,
    },
}));

vi.mock('@/components/ui/lists/ItemGroupRowPosition', () => ({
    ItemGroupRowPositionBoundary: ({ children }: any) => children,
}));

vi.mock('@/components/ui/text/Text', () => {
    const React = require('react');
    return {
        Text: (props: any) => React.createElement('span', props, props.children),
    };
});

describe('SelectableMenuResults (web mouse down activation)', () => {
    // react-native-web never calls onPress for a click with Alt held, so a deferred
    // Ctrl/Cmd+Alt press would wait for a click that never arrives.
    it('activates a Ctrl/Cmd+Alt press on mouse down instead of waiting for a click', async () => {
        const { SelectableMenuResults } = await import('./SelectableMenuResults');
        const onPressItem = vi.fn();
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(
                    <SelectableMenuResults
                        categories={[{ id: 'general', title: 'General', items: [{ id: 'stop', title: 'Stop' }] }]}
                        selectedIndex={0}
                        onSelectionChange={() => {}}
                        onPressItem={onPressItem}
                        rowVariant="slim"
                    />,
                );
            });
            await act(async () => {
                container.querySelector('button')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, ctrlKey: true, metaKey: true, altKey: true }));
            });
            expect(onPressItem).toHaveBeenCalledTimes(1);
            expect(onPressItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'stop' }));
            // Finish the gesture: its trailing click must not activate the row again.
            await act(async () => {
                container.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ctrlKey: true, metaKey: true, altKey: true, detail: 1 }));
            });
            expect(onPressItem).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('activates a menu item on mouse down before the follow-up click and does not double-fire', async () => {
        const { SelectableMenuResults } = await import('./SelectableMenuResults');
        const onPressItem = vi.fn();
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        try {
            await act(async () => {
                root.render(
                    <SelectableMenuResults
                        categories={[
                            {
                                id: 'general',
                                title: 'General',
                                items: [{ id: 'upload', title: 'Upload files' }],
                            },
                        ]}
                        selectedIndex={0}
                        onSelectionChange={() => {}}
                        onPressItem={onPressItem}
                        rowVariant="slim"
                    />,
                );
            });

            const button = container.querySelector('button');
            expect(button).not.toBeNull();

            await act(async () => {
                button!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
            });

            expect(onPressItem).toHaveBeenCalledTimes(1);
            expect(onPressItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'upload' }));

            act(() => {
                button!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
            });

            expect(onPressItem).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });

    it('lets item-row rendering own the option test id directly while still activating on mouse down', async () => {
        const { SelectableMenuResults } = await import('./SelectableMenuResults');
        const onPressItem = vi.fn();
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        try {
            await act(async () => {
                root.render(
                    <SelectableMenuResults
                        categories={[
                            {
                                id: 'general',
                                title: 'General',
                                items: [{ id: 'upload', title: 'Upload files' }],
                            },
                        ]}
                        selectedIndex={0}
                        onSelectionChange={() => {}}
                        onPressItem={onPressItem}
                        rowVariant="slim"
                        rowKind="item"
                    />,
                );
            });

            const option = container.querySelector('[data-testid="dropdown-option-upload"]');
            expect(option).not.toBeNull();
            expect(option?.tagName).toBe('BUTTON');

            await act(async () => {
                option!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
            });

            expect(onPressItem).toHaveBeenCalledTimes(1);
            expect(onPressItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'upload' }));

            act(() => {
                option!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
            });

            expect(onPressItem).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });

    it('takes the next press when the menu row was released over an embedded page', async () => {
        const { SelectableMenuResults } = await import('./SelectableMenuResults');
        const pressed = vi.fn();
        const answer = document.createElement('button');
        answer.addEventListener('click', pressed);
        const container = document.createElement('div');
        document.body.append(container, answer);
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(
                    <SelectableMenuResults
                        categories={[{ id: 'general', title: 'General', items: [{ id: 'ask', title: 'Ask' }] }]}
                        selectedIndex={0}
                        onSelectionChange={() => {}}
                        onPressItem={() => {}}
                        rowVariant="slim"
                    />,
                );
            });
            const press = (target: Element, type: string) =>
                target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }));
            // The page under the closed menu hears this release; the App's document doesn't.
            await act(async () => { press(container.querySelector('button')!, 'mousedown'); });
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) press(answer, type);
            expect(pressed).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            answer.remove();
        }
    });

    it('allows a file picker click from the selected action and blocks the trailing pointer click', async () => {
        const { SelectableMenuResults } = await import('./SelectableMenuResults');
        const onPressItem = vi.fn();
        const onUnderlyingPress = vi.fn();
        const onFileInputClick = vi.fn();
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.addEventListener('click', onFileInputClick);
        document.body.appendChild(fileInput);
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        function Harness() {
            const [open, setOpen] = React.useState(true);
            return React.createElement(
                React.Fragment,
                null,
                React.createElement('button', {
                    type: 'button',
                    'data-testid': 'underlying-control',
                    onMouseUp: onUnderlyingPress,
                    onClick: onUnderlyingPress,
                }, 'Underlying'),
                open
                    ? React.createElement(SelectableMenuResults, {
                        categories: [{ id: 'general', title: 'General', items: [{ id: 'upload', title: 'Upload files' }] }],
                        selectedIndex: 0,
                        onSelectionChange: () => {},
                        onPressItem: (item: unknown) => {
                            onPressItem(item);
                            setOpen(false);
                            fileInput.click();
                        },
                        rowVariant: 'slim',
                    })
                    : null,
            );
        }

        try {
            await act(async () => {
                root.render(React.createElement(Harness));
            });
            const option = container.querySelector('[data-testid="dropdown-option-upload"]');
            const underlying = container.querySelector('[data-testid="underlying-control"]') as HTMLButtonElement | null;
            expect(option).not.toBeNull();
            expect(underlying).not.toBeNull();

            await act(async () => {
                option!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
            });
            expect(onPressItem).toHaveBeenCalledTimes(1);
            expect(onFileInputClick).toHaveBeenCalledTimes(1);
            expect(onFileInputClick.mock.calls[0]?.[0].defaultPrevented).toBe(false);
            expect(container.querySelector('[data-testid="dropdown-option-upload"]')).toBeNull();

            act(() => {
                underlying!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
                underlying!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
            });
            expect(onUnderlyingPress).not.toHaveBeenCalled();

            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
            });
            act(() => underlying!.click());
            expect(onUnderlyingPress).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            fileInput.remove();
        }
    });
});
