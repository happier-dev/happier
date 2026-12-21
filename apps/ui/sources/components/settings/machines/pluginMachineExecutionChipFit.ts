import { createContext, type RefObject } from 'react';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';

type RenderNavigationActions = NonNullable<NonNullable<PluginUiPresentationHost['pageChrome']>['renderNavigationActions']>;
/** What a canvas page's own Machine chip says, and how it opens the host's picker. */
export type PluginMachineExecutionCanvasChip = Readonly<{ label: string; note?: string; open: () => void }>;
/**
 * Where the page's Machine chip stands: the host's navigation chrome (`renderNavigationActions`), or a `canvas`
 * page's own header, which receives the chip's words and opens the picker at `anchor`.
 */
export type PluginMachineExecutionChipFit = Parameters<RenderNavigationActions>[3] | Readonly<{
    canvas: true;
    anchor: RefObject<unknown>;
    publish: (chip: PluginMachineExecutionCanvasChip | undefined) => void;
}>;

export const PluginMachineExecutionChipFitContext = createContext<PluginMachineExecutionChipFit>(undefined);
