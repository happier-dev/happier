import {
  HomePlansEditorPreviewV1Schema,
  HomePlansEditorReadV1Schema,
  type HomePlansEditorApplyInputV1,
  type HomePlansEditorPreviewInputV1,
  type HomePlansEditorReadV1,
} from '@happier-dev/protocol/home/governance';
import type { z } from 'zod/mini';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import {
  queryHomeGovernanceAction as query,
  type HomeGovernanceQueryOutcome,
} from './homeGovernanceActionExecution';
import {
  mutateHomeGovernanceForValue as mutate,
  type HomeGovernanceValueMutationOutcome,
} from './homeGovernanceOperations';

/**
 * A Home's plan limits over the protocol catalog, addressed to one explicit Home. The Home decides everything here:
 * only an owner is answered, an edit is checked against the revision it was read at, and a refusal comes back typed.
 * Nothing here holds the limits: the page that asked keeps the Home's answer and reads again.
 */

type Scoped = Readonly<{ scope: ServerAccountScope; signal?: AbortSignal }>;

export type HomePlansEditorPreviewV1 = z.infer<typeof HomePlansEditorPreviewV1Schema>;

/** The catalog's defaults, the limits live now, which of them the Home overrides, and a change waiting for its date. */
export function readHomePlansEditor(
  params: Scoped,
): Promise<HomeGovernanceQueryOutcome<HomePlansEditorReadV1>> {
  return query({
    scope: params.scope,
    ...(params.signal ? { signal: params.signal } : {}),
    actionId: 'home.plans.editor.read',
    input: {},
    parse: (value) => HomePlansEditorReadV1Schema.safeParse(value),
  });
}

/** What a set of changes would do before it is applied: the limits that move and who they reach. */
export function previewHomePlansEditor(
  params: Scoped & HomePlansEditorPreviewInputV1,
): Promise<HomeGovernanceQueryOutcome<HomePlansEditorPreviewV1>> {
  const { scope, signal, ...input } = params;
  return query({
    scope,
    ...(signal ? { signal } : {}),
    actionId: 'home.plans.editor.preview',
    input,
    parse: (value) => HomePlansEditorPreviewV1Schema.safeParse(value),
  });
}

/**
 * Applies the changes now, or from `effectiveAt`. The review sheet's primary names the effect, so it is the
 * confirmation; the Home refuses an edit made against limits someone else has changed since.
 */
export function applyHomePlansEditor(
  params: Scoped & HomePlansEditorApplyInputV1,
): Promise<HomeGovernanceValueMutationOutcome<HomePlansEditorReadV1>> {
  const { scope, signal: _signal, ...input } = params;
  return mutate({
    scope,
    actionId: 'home.plans.editor.apply',
    input,
    approval: 'surface_confirmed',
    parse: (value) => HomePlansEditorReadV1Schema.safeParse(value),
  });
}
