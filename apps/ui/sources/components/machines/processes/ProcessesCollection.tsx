import * as React from 'react';
import { Collection, useHappierCollection } from '@happier-dev/plugin-ui';

import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';

import { useProcessRowActions } from './ProcessRowMenu';
import type { ProcessesItem } from './processesPresentation';

export const PROCESSES_TABLE_MIN_WIDTH_PX = 520;

type ModelInput = Omit<Parameters<typeof useHappierCollection<ProcessesItem>>[0], 'keyOf' | 'parentKey'>;
const keyOf = (item: ProcessesItem) => item.key;
const parentKey = (item: ProcessesItem) => item.parentKey;

export function useProcessesCollectionModel(input: ModelInput) {
  return useHappierCollection<ProcessesItem>({ ...input, keyOf, parentKey });
}

type Props = Omit<React.ComponentProps<typeof Collection<ProcessesItem>>, 'minListWidth' | 'minDetailWidth' | 'useRowActions'>;

export function ProcessesCollection(props: Props) {
  return (
    <CoreCollectionScope>
      <Collection<ProcessesItem>
        {...props}
        minListWidth={PROCESSES_TABLE_MIN_WIDTH_PX}
        minDetailWidth={PROCESSES_TABLE_MIN_WIDTH_PX}
        useRowActions={useProcessRowActions}
      />
    </CoreCollectionScope>
  );
}
