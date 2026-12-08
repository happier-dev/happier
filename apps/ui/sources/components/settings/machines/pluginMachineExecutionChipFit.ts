import { createContext } from 'react';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';

type RenderNavigationActions = NonNullable<NonNullable<PluginUiPresentationHost['pageChrome']>['renderNavigationActions']>;
export type PluginMachineExecutionChipFit = Parameters<RenderNavigationActions>[3];

export const PluginMachineExecutionChipFitContext = createContext<PluginMachineExecutionChipFit>(undefined);
