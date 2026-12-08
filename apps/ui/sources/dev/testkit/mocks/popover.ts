import * as React from 'react';

type PopoverModule = Pick<typeof import('@/components/ui/popover/Popover'), 'Popover'>;
/** `presentation: 'sheet'` stands for a phone, where the shared popover presents as the bottom sheet. */
type InlinePopoverFrame = Readonly<{ maxHeight: number; maxWidth: number; placement: 'bottom'; presentation?: 'anchored' | 'sheet' }>;
type InlinePopoverProps = React.ComponentProps<PopoverModule['Popover']>;

/**
 * The popover's portal and window-measurement boundary, rendered inline: an open popover renders its
 * content in place with a fixed measured frame, so a test drives the real menu (rows, selection,
 * closing) beneath it. Everything else in the module stays real.
 * Register the mock on the implementation module so barrel re-exports share the same double.
 */
export async function createInlinePopoverModuleMock<Module extends PopoverModule>(
    importOriginal: () => Promise<Module>,
    frame: InlinePopoverFrame = { maxHeight: 320, maxWidth: 280, placement: 'bottom' },
    options: Readonly<{ onRender?: (props: InlinePopoverProps, frame: InlinePopoverFrame) => void }> = {},
): Promise<Module> {
    const original = await importOriginal();
    function InlinePopover(props: InlinePopoverProps) {
        options.onRender?.(props, frame);
        if (!props.open) return null;
        return React.createElement(React.Fragment, null,
            props.children({ ...frame, requestClose: props.onRequestClose ?? (() => undefined) }));
    }
    return { ...original, Popover: InlinePopover };
}
