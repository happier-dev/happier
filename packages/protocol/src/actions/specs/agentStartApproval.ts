import { readBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { readNonEmptyString, readRecord } from '../../inputs/inputRecords.js';
import { readApprovalAgentReference, readApprovalModelReference } from '../actionApprovalValueReferences.js';
import type { ApprovalActionReference } from '../actionApprovalPresentation.js';
import type { ActionSpec } from './definition.js';

type ApprovalPresentation = NonNullable<ActionSpec['approvalPresentation']>;

/** The approval rules any Agent start runs under. An explicit null is the default picker's None, never a missing choice. */
export function readAgentStartApprovalProfileReference(path: string, value: unknown): ApprovalActionReference | undefined {
  return path === 'approvalProfileId' && (value === null || typeof value === 'string') ? { kind: 'approvalProfile', id: value } : undefined;
}

/** The one Agent a Run starts: `backendTarget`, or the single key a hand-off names. */
function readRunAgentTarget(input: unknown): unknown {
  const { backendTarget, backendTargetKeys } = readRecord(input);
  return backendTarget ?? (Array.isArray(backendTargetKeys) && backendTargetKeys.length === 1 ? backendTargetKeys[0] : undefined);
}

/** What a person decides about a Run is who works, with which model and under which rules: each reads by its name, as a Session start does. */
const readRunStartReference: NonNullable<ApprovalPresentation['referenceForField']> = (path, value, input) => {
  switch (path) {
    case 'backendTarget': return readApprovalAgentReference(value);
    case 'backendTargetKeys': return Array.isArray(value) && value.length !== 1 ? undefined
      : readApprovalAgentReference(Array.isArray(value) ? value[0] : value);
    case 'presetId':
    case 'launchProfileId': {
      const id = readNonEmptyString(value);
      return id ? { kind: 'launchProfile', id } : undefined;
    }
    case 'modelId': {
      const id = readNonEmptyString(value);
      const agentTargetKey = readBackendTargetKeyV2(readRunAgentTarget(input));
      return id && agentTargetKey ? { kind: 'agentModel', id, agentTargetKey } : undefined;
    }
    // A Run carries the model reference itself; a Session start wraps the same one in its saved selection.
    case 'modelSelection': return readApprovalModelReference({ ref: value });
    default: return readAgentStartApprovalProfileReference(path, value);
  }
};

/** How a Run is hosted, reported and correlated. None of it changes who works, on what, or what it may do. */
const RUN_HOSTING_PATHS = [
  // Ordinary work says nothing beyond the start itself; a Review, a plan or a side question does.
  ...['agent', 'delegate', 'task'].map(equals => ({ path: 'intent', when: { path: 'intent', equals } })),
  'kind', 'display', 'retentionPolicy', 'runClass', 'ioMode', 'waitForCompletion', 'waitTimeoutSeconds', 'notifyParentOnCompletion',
  'tellLeadWhenQuietAfterMs', 'workflowOwnsRunFailure', 'initialContextMode', 'bootstrapMode', 'launchOrigin', 'localInputId',
  'resumeHandle', 'resultContract', 'projectContext', 'profileSourceCustody',
] satisfies NonNullable<ApprovalPresentation['technicalInputPaths']>;

/** One review of a Run start, however it is asked for: directly, as a hand-off or as a plan. */
export const RUN_START_APPROVAL_PRESENTATION = {
  technicalInputPaths: RUN_HOSTING_PATHS,
  referenceForField: readRunStartReference,
} satisfies Partial<ApprovalPresentation>;
