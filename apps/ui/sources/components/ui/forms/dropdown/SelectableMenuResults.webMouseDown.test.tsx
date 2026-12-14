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

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}), eyebrow: () => ({}) },
}));

vi.mock('@/components/ui/lists/SelectableRow', () => {
    const React = require('react');
    return {
        SelectableRow: (props: any) => React.createElement('button', {
            type: 'button',
            'data-testid': props.testID,
            onMouseDownCapture: props.onMouseDownCapture,
            onClick: props.onPress,
        }, props.title, props.right),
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
        }, props.title, props.rightElement),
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
    it('preserves a pointer click modifier when mouse down did not activate the row', async () => {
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
                container.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ctrlKey: true, metaKey: true, detail: 1 }));
            });
            expect(onPressItem).toHaveBeenCalledWith(
                expect.objectContaining({ id: 'stop' }),
                true,
            );
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('does not treat a keyboard click with Ctrl held as a modifier press', async () => {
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
                container.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true, detail: 0 }));
            });
            expect(onPressItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'stop' }));
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('waits for a modified click and cancels when release happens outside the row', async () => {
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
                container.querySelector('button')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, ctrlKey: true, metaKey: true }));
            });

            await act(async () => {
                document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
            });
            expect(onPressItem).not.toHaveBeenCalled();

            await act(async () => {
                container.querySelector('button')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, ctrlKey: true, metaKey: true }));
                container.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ctrlKey: true, metaKey: true, detail: 1 }));
            });
            expect(onPressItem).toHaveBeenCalledTimes(1);
            expect(onPressItem).toHaveBeenCalledWith(
                expect.objectContaining({ id: 'stop' }),
                true,
            );
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });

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

            await act(async () => {
                button!.click();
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

            await act(async () => {
                (option as HTMLButtonElement).click();
            });

            expect(onPressItem).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });

    it('does not activate an item row when mouse down starts from an interactive right element', async () => {
        const { SelectableMenuResults } = await import('./SelectableMenuResults');
        const onPressItem = vi.fn();
        const onFavoritePress = vi.fn();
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
                                items: [{
                                    id: 'model',
                                    title: 'Model',
                                    right: (
                                        <div
                                            role="button"
                                            tabIndex={0}
                                            data-testid="favorite-model"
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                onFavoritePress();
                                            }}
                                        >
                                            Favorite
                                        </div>
                                    ),
                                }],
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

            const favoriteButton = container.querySelector('[data-testid="favorite-model"]');
            expect(favoriteButton).not.toBeNull();

            await act(async () => {
                favoriteButton!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
            });

            expect(onPressItem).not.toHaveBeenCalled();

            await act(async () => {
                (favoriteButton as HTMLElement).click();
            });

            expect(onFavoritePress).toHaveBeenCalledTimes(1);
            expect(onPressItem).not.toHaveBeenCalled();
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });
});
