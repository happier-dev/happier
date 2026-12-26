import type { ArtifactActionIdV1 } from '../../artifacts/artifactActionsV1.js';
import { CREW_ACTION_IDS_V1, CREW_UPDATE_ACTION_ID_V1, type CrewActionIdV1 } from '../../sessions/crews/crewActionIdsV1.js';
import { CrewActionInputSchemasV1, CrewActionOutputSchemasV1 } from '../../sessions/crews/crewActionsV1.js';
import type { ActionInputFieldHint } from '../actionInputHints.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { ARTIFACT_OWNER_INPUT_HINT } from './artifactOwnerInputHint.js';
import type { ApprovalPresentationContext, PreNormalizedActionSpec } from './definition.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { phrase, sentenceTerminated } from './approvalPhrase.js';

export const CrewUpdateApprovalFactsSchema = lazyZodSchema(() => z.object({
  name: z.string(),
  changes: z.array(z.object({ kind: z.enum(['new', 'changed', 'removed']), name: z.string() })),
}));
export type CrewUpdateApprovalFacts = z.infer<typeof CrewUpdateApprovalFactsSchema>;

function describeCrewUpdateApprovalSummary(facts: CrewUpdateApprovalFacts, context?: ApprovalPresentationContext): string {
  const changes = facts.changes.map(({ kind, name: member }) => sentenceTerminated(kind === 'new'
    ? phrase(context, 'Add {member}', { member })
    : kind === 'changed' ? phrase(context, 'Change {member}', { member }) : phrase(context, 'Remove {member}', { member })));
  return [phrase(context, 'Update “{crew}”.', { crew: facts.name }), ...changes].join(' ');
}

const copy = {
  'crews.list': ['List Crews', 'Find Crews you own or can access.'],
  'crews.get': ['Read Crew', 'Read a Crew and its current revision.'],
  'crews.create': ['Create Crew', 'Create a Crew with its lead and members.'],
  'crews.update': ['Update Crew', 'Save the Crew against the revision you opened.'],
  'crews.delete': ['Delete Crew', 'Remove a Crew. Sessions already started with it keep their roster.'],
} as const satisfies Record<CrewActionIdV1, readonly [title: string, description: string]>;

/** A Crew is stored as an Artifact: the Artifact calls `executeCrewActionV1` makes for each Action. */
const artifactCalls = {
  'crews.list': ['artifact.list'],
  'crews.get': ['artifact.get'],
  'crews.create': ['artifact.create'],
  'crews.update': ['artifact.get', 'artifact.update'],
  'crews.delete': ['artifact.list', 'artifact.delete'],
} as const satisfies Record<CrewActionIdV1, readonly ArtifactActionIdV1[]>;

export const CREW_ACTION_SPECS_V1 = lazyActionSpecArray(() => Object.freeze(CREW_ACTION_IDS_V1.map(id => {
  const [title, description] = copy[id];
  const read = id === 'crews.list' || id === 'crews.get';
  const fields: ActionInputFieldHint[] = [];
  if (id !== 'crews.create' && id !== 'crews.list') {
    fields.push({ path: 'crewId', title: 'Crew id', widget: 'text', required: true });
  }
  if (id === 'crews.update' || id === 'crews.delete') {
    fields.push({ path: 'expectedRevision', title: 'Crew revision', widget: 'json', required: true });
  }
  if (id === 'crews.create' || id === 'crews.update') {
    fields.push({ path: 'crew', title: 'Crew', widget: 'json', required: true });
  }
  if (id === 'crews.create') fields.push(ARTIFACT_OWNER_INPUT_HINT);
  if (id === 'crews.update') {
    fields.push(
      { path: 'sessionId', title: 'Session', widget: 'select', optionsSourceId: 'sessions' },
      { path: 'editedRowIds', title: 'Reviewed Session edits', widget: 'json' },
    );
  }
  return {
    id, title, description, executionPlacement: 'account', executionChildEffects: artifactCalls[id],
    ...(id === 'crews.update' ? {
      executionPlacements: ['account', 'session'] as const,
      executionPlacementForInput: (input: unknown) =>
        CrewActionInputSchemasV1['crews.update'].safeParse(input).data?.sessionId ? 'session' as const : 'account' as const,
      sessionTarget: { field: 'sessionId', cardinality: 'one' as const },
      requesterAccountContentDemandForInput: (input: unknown) =>
        CrewActionInputSchemasV1['crews.update'].safeParse(input).data?.sessionId !== undefined,
    } : {}),
    requiredAuthority: 'account_automation',
    approval: { result: 'required' },
    safety: read ? 'safe' : 'danger',
    sideEffectClass: read ? 'read' : 'write', changesAccount: !read,
    ...(read ? { returnsContent: 'none' as const } : {}),
    ...(id === 'crews.delete' ? { irreversible: true as const } : {}),
    ...(id === 'crews.create' || id === 'crews.update' ? { approvalPolicy: { uiConfirmation: 'direct' as const } } : {}),
    placements: [],
    bindings: { mcpToolName: id.replaceAll('.', '_'), rpcMethod: id },
    surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
    inputSchema: CrewActionInputSchemasV1[id],
    outputSchema: CrewActionOutputSchemasV1[id],
    approvalPresentation: { summary: (_input, context) => id === CREW_UPDATE_ACTION_ID_V1 && context?.crewUpdate
      ? describeCrewUpdateApprovalSummary(context.crewUpdate, context) : description },
    inputHints: { title, description, fields },
    cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec;
})));
