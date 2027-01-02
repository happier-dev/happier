import { ComputerRecordingSessionV1Schema, ComputerRecordingStartInputV1Schema, ComputerRecordingIdInputV1Schema,
  ComputerRecordingStopInputV1Schema, ComputerRecordingAttachInputV1Schema, ComputerRecordingListInputV1Schema, ComputerRecordingTargetInputV1Schema,
  ComputerRecordingDiscardInputV1Schema, ComputerRecordingSessionAttachInputV1Schema, ComputerRecordingDraftAttachInputV1Schema,
  ComputerRecordingCapturePreparedV1Schema } from '../../computer/recording.js';
import { COMPUTER_RECORDING_ACTION_IDS_V1 } from '../recordingActionIds.js';
import { createRecordingActionSpecFamily, RecordingAttachResultV1Schema } from './recording.js';
import {
  ComputerActionResultV1Schema,
  ComputerCaptureResponseV1Schema,
  ComputerControlStatusResponseV1Schema,
  ComputerInputRequestV1Schema,
  ComputerClipboardWriteRequestV1Schema,
  ComputerClipboardResultV1Schema,
  ComputerSecretFillRequestV1Schema,
  SecretFillSettlementV1Schema,
  ComputerQueryResponseV1Schema,
  ComputerTargetRequestV1Schema,
  ComputerTargetsListRequestV1Schema,
  ComputerTargetsListResponseV1Schema,
  ComputerMachineRequestV1Schema,
  ComputerTargetSelectRequestV1Schema,
  ComputerSelectedTargetResponseV1Schema,
  ComputerOpenSettingsRequestV1Schema,
  ComputerOpenSettingsResponseV1Schema,
  resolveComputerAccess,
} from '../../computer/v1.js';
import type { RuntimeActionSpecFamily } from './common.js';
import type { ApprovalNarrowing } from '../../approvals/approvalNarrowing.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const computerTargetSelectionNarrowing: ApprovalNarrowing = {
  narrow(original, chosen) {
    const source = ComputerTargetSelectRequestV1Schema.safeParse(original);
    const selection = ComputerTargetSelectRequestV1Schema.safeParse(chosen);
    if (!source.success || !selection.success || !selection.data.target) return null;
    const { target: _sourceTarget, access: sourceAccess, ...sourceSubject } = source.data;
    const { target: _chosenTarget, access: chosenAccess, ...chosenSubject } = selection.data;
    if (!sameStrictJsonValue(sourceSubject, chosenSubject)
      || (sourceAccess === 'see' && resolveComputerAccess(chosenAccess) !== 'see')) return null;
    return selection.data;
  },
};

export function projectComputerObservationInput(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const { target: _target, sourceId: _sourceId, ...observation } = input as Record<string, unknown>;
  return observation;
}

export function projectComputerCaptureObservation(output: unknown): unknown {
  if (!output || typeof output !== 'object' || !('frame' in output)) return output;
  const { frame: _pixels, ...observation } = output;
  return observation;
}

export function projectComputerRecordingAttachObservation(output: unknown): unknown {
  if (!output || typeof output !== 'object' || !('prepared' in output)) return output;
  const capture = ComputerRecordingCapturePreparedV1Schema.safeParse(output);
  if (!capture.success) return { redacted: true };
  const { prepared: _capability, ...observation } = capture.data;
  return observation;
}

/**
 * An open review names the target an approved computer Action acts on. Observations and
 * settled receipts keep the narrowed projection; Actions that require a source accept its
 * absence there through their review schema.
 */
function reviewComputerTarget(input: Readonly<{ parse(value: unknown): unknown }>, settled?: z.ZodMiniType) {
  return { projectInput: (value: unknown) => input.parse(value), ...(settled ? { inputSchema: settled } : {}) };
}
const narrowedTarget = { target: true, sourceId: true } as const;
export const COMPUTER_TARGET_APPROVAL_REVIEWS: Readonly<Partial<Record<string, ReturnType<typeof reviewComputerTarget>>>> = Object.freeze({
  'computer.target.select': reviewComputerTarget(ComputerTargetSelectRequestV1Schema),
  'computer.capture': reviewComputerTarget(ComputerTargetRequestV1Schema),
  'computer.query': reviewComputerTarget(ComputerTargetRequestV1Schema),
  'computer.input': reviewComputerTarget(ComputerInputRequestV1Schema),
  'computer.control.status': reviewComputerTarget(ComputerTargetRequestV1Schema),
  'computer.control.interrupt': reviewComputerTarget(ComputerTargetRequestV1Schema),
  'computer.control.handBack': reviewComputerTarget(ComputerTargetRequestV1Schema),
  'computer.target.close': reviewComputerTarget(ComputerTargetRequestV1Schema),
  'computer.recording.start': reviewComputerTarget(ComputerRecordingStartInputV1Schema),
  'computer.recording.stop': reviewComputerTarget(ComputerRecordingStopInputV1Schema,
    lazyZodSchema(() => z.partial(ComputerRecordingStopInputV1Schema, narrowedTarget))),
  'computer.recording.cancel': reviewComputerTarget(ComputerRecordingIdInputV1Schema,
    lazyZodSchema(() => z.partial(ComputerRecordingIdInputV1Schema, narrowedTarget))),
  'computer.recording.status': reviewComputerTarget(ComputerRecordingIdInputV1Schema,
    lazyZodSchema(() => z.partial(ComputerRecordingIdInputV1Schema, narrowedTarget))),
  'computer.recording.listForTarget': reviewComputerTarget(ComputerRecordingListInputV1Schema),
  'computer.recording.discard': reviewComputerTarget(ComputerRecordingDiscardInputV1Schema,
    lazyZodSchema(() => z.partial(ComputerRecordingDiscardInputV1Schema, narrowedTarget))),
  'computer.recording.cleanupExpired': reviewComputerTarget(ComputerRecordingTargetInputV1Schema,
    lazyZodSchema(() => z.partial(ComputerRecordingTargetInputV1Schema, narrowedTarget))),
  'computer.recording.attachToComposer': reviewComputerTarget(ComputerRecordingAttachInputV1Schema,
    lazyZodSchema(() => z.union([
      z.partial(ComputerRecordingSessionAttachInputV1Schema, narrowedTarget),
      z.partial(ComputerRecordingDraftAttachInputV1Schema, narrowedTarget),
    ]))),
});

const computerRecordingAttachOutput = lazyZodSchema(() => z.union([
  RecordingAttachResultV1Schema, ComputerRecordingCapturePreparedV1Schema,
]));

const computerRecording = createRecordingActionSpecFamily({ ids: COMPUTER_RECORDING_ACTION_IDS_V1, subject: 'computer', session: ComputerRecordingSessionV1Schema,
  inputs: { start: ComputerRecordingStartInputV1Schema, stop: ComputerRecordingStopInputV1Schema,
    cancel: ComputerRecordingIdInputV1Schema, status: ComputerRecordingIdInputV1Schema,
    list: ComputerRecordingListInputV1Schema, discard: ComputerRecordingDiscardInputV1Schema,
    cleanupExpired: ComputerRecordingTargetInputV1Schema, attachToComposer: ComputerRecordingAttachInputV1Schema },
});

type ComputerRuntimeActionInputSchemas = typeof computerRecording.inputSchemas & Readonly<{
  'computer.targets.list': typeof ComputerTargetsListRequestV1Schema;
  'computer.target.get': typeof ComputerMachineRequestV1Schema;
  'computer.target.select': typeof ComputerTargetSelectRequestV1Schema;
  'computer.permissions.openSettings': typeof ComputerOpenSettingsRequestV1Schema;
  'computer.capture': typeof ComputerTargetRequestV1Schema;
  'computer.query': typeof ComputerTargetRequestV1Schema;
  'computer.input': typeof ComputerInputRequestV1Schema;
  'computer.clipboard.read': typeof ComputerTargetRequestV1Schema;
  'computer.clipboard.write': typeof ComputerClipboardWriteRequestV1Schema;
  'computer.secret.fill': typeof ComputerSecretFillRequestV1Schema;
  'computer.control.status': typeof ComputerTargetRequestV1Schema;
  'computer.control.interrupt': typeof ComputerTargetRequestV1Schema;
  'computer.control.handBack': typeof ComputerTargetRequestV1Schema;
  'computer.target.close': typeof ComputerTargetRequestV1Schema;
}>;
type ComputerRuntimeActionOutputSchemas = Omit<typeof computerRecording.outputSchemas, typeof COMPUTER_RECORDING_ACTION_IDS_V1.attachToComposer> & Readonly<{
  [COMPUTER_RECORDING_ACTION_IDS_V1.attachToComposer]: typeof computerRecordingAttachOutput;
  'computer.targets.list': typeof ComputerTargetsListResponseV1Schema;
  'computer.target.get': typeof ComputerSelectedTargetResponseV1Schema;
  'computer.target.select': typeof ComputerSelectedTargetResponseV1Schema;
  'computer.permissions.openSettings': typeof ComputerOpenSettingsResponseV1Schema;
  'computer.capture': typeof ComputerCaptureResponseV1Schema;
  'computer.query': typeof ComputerQueryResponseV1Schema;
  'computer.input': typeof ComputerActionResultV1Schema;
  'computer.clipboard.read': typeof ComputerClipboardResultV1Schema;
  'computer.clipboard.write': typeof ComputerClipboardResultV1Schema;
  'computer.secret.fill': typeof SecretFillSettlementV1Schema;
  'computer.control.status': typeof ComputerControlStatusResponseV1Schema;
  'computer.control.interrupt': typeof ComputerActionResultV1Schema;
  'computer.control.handBack': typeof ComputerActionResultV1Schema;
  'computer.target.close': typeof ComputerActionResultV1Schema;
}>;

export const COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS: ComputerRuntimeActionInputSchemas = Object.freeze({
  ...computerRecording.inputSchemas,
  'computer.targets.list': ComputerTargetsListRequestV1Schema,
  'computer.target.get': ComputerMachineRequestV1Schema,
  'computer.target.select': ComputerTargetSelectRequestV1Schema,
  'computer.permissions.openSettings': ComputerOpenSettingsRequestV1Schema,
  'computer.capture': ComputerTargetRequestV1Schema,
  'computer.query': ComputerTargetRequestV1Schema,
  'computer.input': ComputerInputRequestV1Schema,
  'computer.clipboard.read': ComputerTargetRequestV1Schema,
  'computer.clipboard.write': ComputerClipboardWriteRequestV1Schema,
  'computer.secret.fill': ComputerSecretFillRequestV1Schema,
  'computer.control.status': ComputerTargetRequestV1Schema,
  'computer.control.interrupt': ComputerTargetRequestV1Schema,
  'computer.control.handBack': ComputerTargetRequestV1Schema,
  'computer.target.close': ComputerTargetRequestV1Schema,
});

export const COMPUTER_RUNTIME_ACTION_OUTPUT_SCHEMAS: ComputerRuntimeActionOutputSchemas = Object.freeze({
  ...computerRecording.outputSchemas,
  [COMPUTER_RECORDING_ACTION_IDS_V1.attachToComposer]: computerRecordingAttachOutput,
  'computer.targets.list': ComputerTargetsListResponseV1Schema,
  'computer.target.get': ComputerSelectedTargetResponseV1Schema,
  'computer.target.select': ComputerSelectedTargetResponseV1Schema,
  'computer.permissions.openSettings': ComputerOpenSettingsResponseV1Schema,
  'computer.capture': ComputerCaptureResponseV1Schema,
  'computer.query': ComputerQueryResponseV1Schema,
  'computer.input': ComputerActionResultV1Schema,
  'computer.clipboard.read': ComputerClipboardResultV1Schema,
  'computer.clipboard.write': ComputerClipboardResultV1Schema,
  'computer.secret.fill': SecretFillSettlementV1Schema,
  'computer.control.status': ComputerControlStatusResponseV1Schema,
  'computer.control.interrupt': ComputerActionResultV1Schema,
  'computer.control.handBack': ComputerActionResultV1Schema,
  'computer.target.close': ComputerActionResultV1Schema,
});

export const COMPUTER_RUNTIME_ACTION_SPEC_FAMILY = Object.freeze({
  returnsContent: {
    'computer.targets.list': 'screen_capture',
    'computer.target.get': 'none',
    'computer.capture': 'screen_capture',
    'computer.query': 'screen_capture',
    'computer.clipboard.read': 'clipboard',
  } as const,
  sessionAllowedOutcomes: computerRecording.sessionAllowedOutcomes,
  confirmationFacts: computerRecording.confirmationFacts,
  // Reading another Machine's screen is covered; ending a recording is a Stop.
  agentMachineReach: { readsShowMachine: true, exceptions: {
    [COMPUTER_RECORDING_ACTION_IDS_V1.stop]: 'outside', [COMPUTER_RECORDING_ACTION_IDS_V1.cancel]: 'outside' } },
  approvalPolicies: {
    ...computerRecording.approvalPolicies,
    'computer.clipboard.read': { agentDefault: 'egress', requiredSurfaces: ['agent', 'mcp', 'plugin', 'api'] },
    'computer.clipboard.write': { agentDefault: 'authority', requiredSurfaces: ['agent', 'mcp', 'plugin', 'api'] },
    'computer.target.close': { requiredSurfaces: ['plugin', 'api'], directSurfaces: ['mcp'] },
    'computer.targets.list': { agentDefault: 'egress' },
    'computer.capture': { agentDefault: 'egress', shareConsent: true },
    'computer.query': { agentDefault: 'egress', shareConsent: true },
    'computer.input': { shareConsent: true },
    'computer.permissions.openSettings': { agentDefault: 'authority', directSurfaces: ['mcp'] },
    'computer.target.select': { agentDefault: 'authority' },
    'computer.control.interrupt': { agentDefault: 'authority', directSurfaces: ['mcp'] },
    'computer.control.handBack': { agentDefault: 'authority' },
  },
  titles: {
    ...computerRecording.titles,
    'computer.targets.list': 'List computer targets',
    'computer.target.get': 'Get the Session’s selected computer target',
    'computer.target.select': 'Choose the Session’s computer target',
    'computer.permissions.openSettings': 'Open computer privacy settings',
    'computer.capture': 'Capture computer target',
    'computer.query': 'Read computer accessibility',
    'computer.input': 'Send computer input',
    'computer.clipboard.read': 'Copy from the computer clipboard',
    'computer.clipboard.write': 'Paste to the computer clipboard',
    'computer.secret.fill': 'Request confidential credential entry',
    'computer.control.status': 'Get computer control status',
    'computer.control.interrupt': 'Interrupt computer input',
    'computer.control.handBack': 'Return computer control to the Session',
    'computer.target.close': 'Close computer target control',
  },
  descriptions: {
    'computer.targets.list': 'List native windows and display availability, with owning app names and present-user thumbnails when available. Agent calls require approval by default and never return preview pixels.',
    'computer.target.get': 'Read the Session’s selected target, See/Use access, and host-resolved consent display facts.',
    'computer.target.select': 'Propose a native target or window-title/app hint and See/Use access for the human picker. Approval uses the human’s final selection; waivers use an exact target or a uniquely matching title or app. Replace the Session’s previous target only after draining its input.',
    'computer.permissions.openSettings': 'Ask the selected Mac’s daemon to open Screen Recording or Accessibility privacy settings.',
    'computer.capture': 'Take a screenshot of the selected computer window or display. Return a Session image reference with the exact native input geometry.',
    'computer.query': 'Read available native accessibility information for the selected target, reporting partial or unavailable information truthfully. The producing provider and captureId bind returned element IDs to subsequent computer.input operations.',
    'computer.input': 'Send one click, move, key press, typed text, drag, wheel, or element click/set_value to a Use-enabled target, against its current capture: {captureId, operation: {kind: "click", x, y}} or {captureId, operation: {kind: "type", text}}. One operation per call. After each input, call computer.capture again and use its captureId for the next input. Happier Hosted Voice (Gemini) uses 0..1000 for click, move, drag and wheel positions. Its adapter supplies coordinateSpace: normalized_1000. Other callers default to image pixels in [0, captureWidth - 1] × [0, captureHeight - 1]. Wheel deltas retain their original units. An optional provider selects an enabled installed provider; element IDs remain bound to their producing provider and observation. See-only access refuses input. Take Control reports human_interrupted in code on refusal or interruptionCause on in-flight interruption. Ordinary Stop reports user_canceled in interruptionCause. Read completion and inputResult before reporting what landed. After Take Control, wait for the person to hand control back (in Voice by saying "continue"). Dispatched means input was sent; report the effect only after it is verified or visible in a fresh capture.',
    'computer.clipboard.read': 'Read text from the selected computer desktop clipboard. Agent, MCP, plugin, and API calls ask by default; the person can change that. Clipboard content stays private to the live invocation.',
    'computer.clipboard.write': 'Write text to the selected computer desktop clipboard. Agent, MCP, plugin, and API calls ask by default; the person can change that. Clipboard content stays private to the live invocation.',
    'computer.secret.fill': 'Request a human credential choice for the exact observed native field. The request and settlement contain no credential value. Unsupported field or confidential observation verification refuses entry.',
    'computer.control.status': 'Read the host controller, stopping state, and in-flight agent activity with redacted target presentation for the selected native target.',
    'computer.control.interrupt': 'Stop agent input and drain accepted input before returning control to the present user.',
    'computer.control.handBack': 'Return the native target to its owning Session, including after a stop that could not be confirmed; the agent must observe it again before its next input, and canceled input is never replayed.',
    'computer.target.close': 'Stop input and release the owning Session’s native capture and control resources.',
  },
  inputSchemas: COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS,
  outputSchemas: COMPUTER_RUNTIME_ACTION_OUTPUT_SCHEMAS,
} satisfies RuntimeActionSpecFamily);
