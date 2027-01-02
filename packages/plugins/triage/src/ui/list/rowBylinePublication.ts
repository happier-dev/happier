import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import type { TriageListWindowSnapshotV1, TriageListWindowStoreV1 } from '../../projection/listWindowStore.js';
import type { TriageListRowV1 } from '../../projection/listWindow.js';
import type { TriageListDisplayRowV1 } from '../marks/pinnedRows.js';

export type TriageRowBylinePublicationV1 = Readonly<{
  configuredSources: TriageListWindowSnapshotV1['configuredSources'];
  readRow(key: string): Pick<TriageListDisplayRowV1,
    'entryRef' | 'designation' | 'identifierLabel' | 'scopeLabel' | 'scopeDisplayName'> & Readonly<{ url?: string }> | undefined;
  subscribeRow(key: string, listener: () => void): () => void;
}>;

export const TriageRowBylinePublication = createContext<TriageRowBylinePublicationV1 | null>(null);

export function createTriageRowBylinePublication(
  store: TriageListWindowStoreV1 | null,
  configuredSources: TriageRowBylinePublicationV1['configuredSources'],
  projectRow: (row: TriageListRowV1) => ReturnType<TriageRowBylinePublicationV1['readRow']>,
): TriageRowBylinePublicationV1 {
  return {
    configuredSources,
    readRow(key) {
      const row = store?.getRow(key);
      if (row === undefined || row === null) return undefined;
      const display = projectRow(row);
      const url = row.content?.outcome.locator.webUrl;
      return display === undefined || url === undefined ? display : { ...display, url };
    },
    subscribeRow: (key, listener) => store?.subscribeRow(key, listener) ?? unsubscribe,
  };
}

/**
 * Where an entry lives, in words: its scope when the designation is said beside the title, else the source's own
 * address (which carries the designation itself).
 */
export function readTriageRowPlaceV1(
  row: Pick<TriageListDisplayRowV1, 'designation' | 'identifierLabel' | 'scopeLabel' | 'scopeDisplayName'>,
): string {
  return row.scopeDisplayName ?? (row.designation === null ? row.identifierLabel ?? row.scopeLabel : row.scopeLabel);
}

/** The list byline's parts: the place, which truncates, and the designation after it ("#2481"), which does not. */
export function readTriageRowBylinePartsV1(
  row: Pick<TriageListDisplayRowV1, 'designation' | 'identifierLabel' | 'scopeLabel' | 'scopeDisplayName'>,
): Readonly<{ place: string; designation: string | null }> {
  return { place: readTriageRowPlaceV1(row), designation: row.designation };
}

const unsubscribe = () => {};

export function usePublishedTriageDesignation(ref: TriageEntryRefV1 | undefined): string | null {
  const publication = useContext(TriageRowBylinePublication);
  const key = ref === undefined ? undefined : triageEntryRowKey(ref);
  const subscribe = useCallback((listener: () => void) => key === undefined
    ? unsubscribe : publication?.subscribeRow(key, listener) ?? unsubscribe, [key, publication]);
  const read = useCallback(() => {
    const row = key === undefined ? undefined : publication?.readRow(key);
    return row?.designation ?? null;
  }, [key, publication]);
  return useSyncExternalStore(subscribe, read, read);
}
