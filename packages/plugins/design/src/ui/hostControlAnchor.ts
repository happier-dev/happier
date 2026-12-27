import type { PluginUiOpenResourceAnchorV1 } from '@happier-dev/plugin-sdk/protocol';

/** Measure the opening control in the viewport the host embeds. */
export function hostControlAnchor(control: Element | null | undefined): PluginUiOpenResourceAnchorV1 | undefined {
    const view = control?.ownerDocument.defaultView;
    if (!control || !view) return undefined;
    const { x, y, width, height } = control.getBoundingClientRect();
    return { rect: { x, y, width, height }, viewport: { width: view.innerWidth, height: view.innerHeight } };
}
