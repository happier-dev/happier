import type {
  TriageSourceInstanceDraftV1,
  TriageSourceScopeSelectionV1,
  TriageSourceScopeUnitV1,
} from '@happier-dev/triage-protocol/v1';

import type { TriageSourceSettingsDraftEditorPropsV1 } from './surface.js';

/** Source-owned token translation; selection rendering and lifecycle stay shared. */
export type TriageSourceSettingsScopeSelectionV1 = Readonly<{
  unitLabel: string;
  /** The unit word in the source's own language files; `unitLabel` is its English. */
  unitLabelKey?: string;
  listScopeUnitsLocalActionId: string;
  readSelection: (draft: TriageSourceInstanceDraftV1) => TriageSourceScopeSelectionV1 | null;
  /** Preserve the source's other configuration. Null means it cannot encode this selection. */
  writeSelection: (
    draft: TriageSourceInstanceDraftV1,
    selection: TriageSourceScopeSelectionV1,
    units: readonly TriageSourceScopeUnitV1[],
  ) => TriageSourceInstanceDraftV1 | null;
}>;

/** Optional extra source fields inside the shared editor, with one shared Save/Cancel. */
export type TriageSourceSettingsDraftFieldsPropsV1 = Readonly<{
  draft: TriageSourceInstanceDraftV1;
  busy: boolean;
  scopeMode: TriageSourceScopeSelectionV1['kind'];
  onChange: (draft: TriageSourceInstanceDraftV1) => void;
}> & Pick<TriageSourceSettingsDraftEditorPropsV1, 'control'>;
