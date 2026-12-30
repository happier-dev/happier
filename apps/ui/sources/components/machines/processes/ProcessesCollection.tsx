import * as React from 'react';
import { Collection, useHappierCollection } from '@happier-dev/plugin-ui';

import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';

import { useProcessRowActions } from './ProcessRowMenu';
import type { ProcessesItem } from './processesPresentation';

export const PROCESSES_TABLE_MIN_WIDTH_PX = 520;
/** The phone's table: a name of two words beside its CPU and Memory columns (`phoneTable`). */
export const PROCESSES_PHONE_TABLE_MIN_WIDTH_PX = 280;

type ModelInput = Omit<Parameters<typeof useHappierCollection<ProcessesItem>>[0], 'keyOf' | 'parentKey'>;
const keyOf = (item: ProcessesItem) => item.key;
const parentKey = (item: ProcessesItem) => item.parentKey;

export function useProcessesCollectionModel(input: ModelInput) {
  return useHappierCollection<ProcessesItem>({ ...input, keyOf, parentKey });
}

type Props = Omit<React.ComponentProps<typeof Collection<ProcessesItem>>, 'minListWidth' | 'minDetailWidth' | 'useRowActions'>
  & Readonly<{ phoneTable?: boolean }>;

export function ProcessesCollection({ phoneTable = false, ...props }: Props) {
  return (
    <CoreCollectionScope>
      <Collection<ProcessesItem>
        {...props}
        minListWidth={phoneTable ? PROCESSES_PHONE_TABLE_MIN_WIDTH_PX : PROCESSES_TABLE_MIN_WIDTH_PX}
        minDetailWidth={PROCESSES_TABLE_MIN_WIDTH_PX}
        useRowActions={useProcessRowActions}
      />
    </CoreCollectionScope>
  );
}
