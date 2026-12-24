import * as React from 'react';
import { View } from 'react-native';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { t } from '@/text';

import type { MachineAddSheetProps } from './MachineAddSheetContent';

// Openers (the New Session picker, Deploy's "Connect a server") import only this presenter; the flow and its panes
// load when the sheet opens.
const LazyMachineAddSheetContent = retryableLazy(async () => ({
  default: (await import('./MachineAddSheetContent')).MachineAddSheetContent,
}));

function MachineAddSheet(props: MachineAddSheetProps) {
  return (
    <React.Suspense
      fallback={
        <View
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
        >
          <ActivitySpinner />
        </View>
      }
    >
      <LazyMachineAddSheetContent {...props} />
    </React.Suspense>
  );
}

/** The sheet's frame before its first step sets the head (also the `/dev/machine-add-sheet` specimen's). */
export function createMachineAddSheetChrome(): CustomModalChromeCardConfig {
  return {
    kind: 'card',
    header: 'question',
    material: 'overContent',
    phonePresentation: 'sheet',
    testID: 'machine-add-sheet',
    title: t('addFlows.whichMachineTitle'),
    scrollHost: 'bounded',
    bodyScroll: 'auto',
    dimensions: { size: 'md' },
  };
}

export type PresentMachineAddSheetInput = Readonly<{
  /** `session`: opened from a picker for the Session being written. */
  purpose?: MachineAddSheetProps['purpose'];
  /** The Home the machine joins; absent, the active one. */
  serverId?: string;
  /** The way the sheet opens on where this device offers it; the others stay one press away. */
  initialPath?: MachineAddSheetProps['initialPath'];
  /** A machine joined and the person chose Use: the sheet closes first, then this runs. */
  onUseMachine: MachineAddSheetProps['onUseMachine'];
  /** Create one runs the shared one-off flow inside this sheet: its draft returns to an opener that uses it, or it creates. */
  createConfiguration?: MachineAddSheetProps['createConfiguration'];
}>;

/**
 * "Connect a machine" as a flow sheet over whatever opened it (lab machine-pick-1204 n-1…n-3): md wide, top-placed on
 * the web, a bounded bottom sheet on a phone. The one Add a machine owner runs it; this is the only entry point a
 * picker or another flow calls.
 */
export function presentMachineAddSheet(
  input: PresentMachineAddSheetInput,
): string {
  return Modal.show({
    component: MachineAddSheet,
    props: {
      purpose: input.purpose ?? 'machine',
      serverId: input.serverId,
      initialPath: input.initialPath,
      onUseMachine: input.onUseMachine,
      createConfiguration: input.createConfiguration,
    },
    chrome: createMachineAddSheetChrome(),
    closeOnBackdrop: true,
    webPlacement: 'top',
  });
}
