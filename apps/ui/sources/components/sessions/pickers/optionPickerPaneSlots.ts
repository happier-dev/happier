import * as React from 'react';

/**
 * What a hosting pane stacks around a filling picker's options (the engine pane's routing hint and
 * Agent controls). The picker's one scroll owner carries them with the status and options beneath its
 * fixed search row, so they scroll with the list and never compete with it for height.
 */
export const OptionPickerPaneSlotsContext = React.createContext<Readonly<{
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
}> | null>(null);
