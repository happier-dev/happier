import type { ActionInputFieldHint, ActionSpec } from './actionSpecs.js';
import type { ActionInputPredicate } from './actionInputPredicates.js';
import { APPROVAL_REQUEST_LIST_ACTION_ID_V1, INBOX_GET_ACTION_ID_V1 } from './actionIds.js';
import { VOICE_BRIEF_REQUEST_ACTION_ID_V1 } from './voiceConversationActionIdsV1.js';

export const VOICE_SPAWN_NAMED_MODEL_GUIDANCE = 'When the person names a model for a new coding Session, pass the name you heard in spokenModelName on the first spawn call. Keep the coding Agent separate from its model. Send the model name in spokenModelName and never reinterpret a requested model as an additional Agent. An unclear model name still counts as a model request, including a garbled name introduced as the model or followed by version words. Pass the words you heard in spokenModelName. If no model words are intelligible, ask which model they meant before creating the Session. If the spawn returns provider_model_ambiguous or provider_model_not_found, offer the relevant selectable labels in details.candidates as a short closed question. Read each offered label in full, including its version, variant, and qualifier. If the reply is incomplete, garbled, or could match more than one label, ask the person to confirm a complete label or choose between complete labels before calling spawn again. When the person unambiguously chooses, submit the chosen label in spokenModelName exactly as returned. For any label marked needsModelPicker, say that the model is available from more than one of their credentials and ask them to choose it in the model picker on the device. You can also offer the other selectable labels. If no labels are returned, say you could not resolve the requested model and ask for an exact name. Omit the model fields only when the person names no model.';

export const VOICE_SEND_RETURN_REPLY_GUIDANCE = 'For “here later” or “after this call,” set reply to return. Use wait only when the person wants to hear the answer during this call.';
export const VOICE_SEND_BOUND_SESSION_GUIDANCE = 'Use null only when no name was spoken and the person means the Session bound to this call.';
export const VOICE_SEND_HEARD_SESSION_NAME_GUIDANCE = `For both Tell and Ask, sessionTitle is required. Copy the Session name exactly as spoken, even if unclear. Never replace those words with a title from context or an ID. ${VOICE_SEND_BOUND_SESSION_GUIDANCE} If you cannot make out the name, or it does not identify one Session, ask and wait.`;

type VoiceGuidanceNote = Readonly<{
  text: string;
  requiresActionIds?: readonly string[];
}>;

export type VoiceGuidanceAvailability = Readonly<{
  disabledActionIds?: readonly string[];
  availableActionIds?: readonly string[];
}>;

function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function joinSentences(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => normalizeText(part))
    .filter(Boolean)
    .map((part) => {
      const trimmed = part!;
      return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
    })
    .join(' ');
}

function formatPredicateValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) return 'null';
  return 'value';
}

function describePredicate(predicate: ActionInputPredicate | undefined): string | null {
  if (!predicate || typeof predicate !== 'object') return null;
  switch ((predicate as any).op) {
    case 'truthy':
      return `when ${String((predicate as any).path ?? '').trim()} is set`;
    case 'eq':
      return `when ${String((predicate as any).path ?? '').trim()}=${formatPredicateValue((predicate as any).value)}`;
    case 'includes':
      return `when ${String((predicate as any).path ?? '').trim()} includes ${String((predicate as any).value ?? '').trim()}`;
    case 'not': {
      const nested = describePredicate((predicate as any).predicate);
      return nested ? `when not (${nested})` : null;
    }
    case 'and': {
      const all = Array.isArray((predicate as any).all) ? ((predicate as any).all as ActionInputPredicate[]) : [];
      const parts = all.map((entry) => describePredicate(entry)).filter(Boolean);
      return parts.length > 0 ? parts.join(' and ') : null;
    }
    case 'or': {
      const any = Array.isArray((predicate as any).any) ? ((predicate as any).any as ActionInputPredicate[]) : [];
      const parts = any.map((entry) => describePredicate(entry)).filter(Boolean);
      return parts.length > 0 ? parts.join(' or ') : null;
    }
    default:
      return null;
  }
}

const FIELD_GUIDANCE_BY_OPTIONS_SOURCE_ID: Readonly<Record<string, readonly VoiceGuidanceNote[]>> = Object.freeze({
  'review.engines.available': [{ text: 'Use listReviewEngines to discover engines before adding engine selections to reviewers', requiresActionIds: ['review.engines.list'] }],
  'execution.backends.enabled': [{ text: 'Use listAgentBackends to discover provider/backend targets before choosing backendTargetKeys internally, not as parallelism capacity', requiresActionIds: ['agents.backends.list'] }],
});

const FIELD_GUIDANCE_BY_ACTION_ID: Readonly<Record<string, Readonly<Record<string, readonly VoiceGuidanceNote[]>>>> = Object.freeze({
  'review.start': {
    sessionId: [{ text: 'Optional when the active target session is already correct' }],
  },
  'subagents.plan.start': {
    sessionId: [{ text: 'Optional when the active target session is already correct' }],
  },
  'subagents.delegate.start': {
    sessionId: [{ text: 'Optional when the active target session is already correct' }],
  },
  'voice_agent.start': {
    sessionId: [{ text: 'Optional when the active target session is already correct' }],
  },
  'agents.models.list': {
    agentId: [{
      text: 'Use listAgentBackends first if you do not already know the backend name; when using a canonical backend: key for a plugin or discovered backend, also pass the runtime agentId carrier returned by listAgentBackends',
      requiresActionIds: ['agents.backends.list'],
    }],
    backendTargetKey: [{
      text: 'Pass the exact backendTargetKey, such as backend:plugin-review-bot or acpBackend:review-bot',
    }, {
      text: 'Use listAgentBackends first if you do not already know the backend name',
      requiresActionIds: ['agents.backends.list'],
    }],
    limit: [{ text: 'Set limit when the user only needs a few results' }],
  },
  'execution.run.get': {
    runId: [{ text: 'Use listExecutionRuns to discover runs by title or status before choosing runId internally', requiresActionIds: ['execution.run.list'] }],
  },
  'execution.run.send': {
    runId: [{ text: 'Use listExecutionRuns to discover runs by title or status before choosing runId internally', requiresActionIds: ['execution.run.list'] }],
  },
  'execution.run.stop': {
    runId: [{ text: 'Use listExecutionRuns to discover runs by title or status before choosing runId internally', requiresActionIds: ['execution.run.list'] }],
  },
  'execution.run.action': {
    runId: [{ text: 'Use listExecutionRuns to discover runs by title or status before choosing runId internally', requiresActionIds: ['execution.run.list'] }],
    actionId: [{ text: 'Use getExecutionRun after choosing runId to inspect available actions before choosing actionId internally', requiresActionIds: ['execution.run.get'] }],
  },
  'session.open': {
    sessionId: [{ text: 'Use listSessions to discover sessions by title before choosing sessionId internally', requiresActionIds: ['session.list'] }],
  },
  'session.fork': {
    sessionId: [
      { text: 'Optional when the active target session is already correct' },
      { text: 'Use listSessions to discover sessions by title before choosing sessionId internally', requiresActionIds: ['session.list'] },
    ],
  },
  'session.spawn_new': {
    'executionTarget.serverId': [{ text: 'Use the supplied admitted executionTarget.serverId; use listServers when the person chooses another Home', requiresActionIds: ['servers.list'] }],
    'executionTarget.machineId': [{ text: 'Use the supplied admitted executionTarget.machineId; use listMachines when the person chooses another Machine', requiresActionIds: ['machines.list'] }],
    directory: [
      { text: 'Use listRecentPaths when you need a recent path handle', requiresActionIds: ['paths.list_recent'] },
    ],
    agentTarget: [{ text: 'Omit when no coding Agent was named so the host binds the ready default. Pass the name of an explicitly named Agent in spokenAgentName as you heard it' }],
    modelSelection: [{ text: 'Use modelSelection only to reuse a model ref already supplied by the Session status when the person asks to reuse that model' }],
    modelSelectionInput: [{ text: 'Use spokenModelName when the person names a model or chooses a returned label' }],
    connectedServices: [{ text: 'Use listSpawnConnectedServices or a content-free binding returned by Session status. Preserve the exact requested credential binding, without reading credentials or copying bindings the person did not ask to reuse', requiresActionIds: ['sessions.spawn.connected_services.list'] }],
    connectedServicesAuthIntent: [{ text: 'Use listSpawnConnectedServices to resolve the named profile or group for that Agent. Pass the exact choice as the auth intent when the catalog did not already return a binding', requiresActionIds: ['sessions.spawn.connected_services.list'] }],
    teamCredentialBindings: [{ text: 'For a requested Team credential, use its catalog or Session selection reference. Pass its exact binding when required. Submit the chosen Team model label in spokenModelName. For a label marked needsModelPicker, use the device model picker', requiresActionIds: ['sessions.spawn.connected_services.list'] }],
  },
  'session.permission.respond': {
    requestId: [{ text: 'Optional when only one permission request is pending' }],
  },
  'session.user_action.answer': {
    requestId: [{ text: 'Optional when only one user-action request is pending' }],
  },
  'session.message.send': {
    sessionId: [{ text: 'Optional when the active target session is already correct' }],
  },
  'session.target.primary.set': {
    serverId: [{ text: 'Use listSessions to discover the exact Home-qualified session address', requiresActionIds: ['session.list'] }],
    sessionId: [{ text: 'Use listSessions to discover the exact Home-qualified session address', requiresActionIds: ['session.list'] }],
  },
  'session.target.tracked.set': {
    sessionAddresses: [{ text: 'Use listSessions to discover exact Home-qualified sessions to Include in Voice', requiresActionIds: ['session.list'] }],
  },
  'session.activity.get': {
    sessionId: [{ text: 'Use listSessions to discover sessions by title before choosing sessionId internally', requiresActionIds: ['session.list'] }],
  },
  'session.transcript.get': {
    sessionId: [{ text: 'Omit sessionId for the bound Session. Use listSessions to find the id when the person names another Session', requiresActionIds: ['session.list'] }],
  },
  'session.events.get': {
    sessionId: [{ text: 'Use listSessions to discover sessions by title before choosing sessionId internally', requiresActionIds: ['session.list'] }],
  },
  'session.messages.recent.get': {
    sessionId: [{ text: 'Use listSessions to discover sessions by title before choosing sessionId internally', requiresActionIds: ['session.list'] }],
  },
  'memory.search': {
    machineId: [{ text: 'Use listMachines to discover machines by label before choosing machineId internally', requiresActionIds: ['machines.list'] }],
  },
  'memory.get_window': {
    machineId: [{ text: 'Use memorySearch first so you already have machineId, sessionId, seqFrom, and seqTo', requiresActionIds: ['memory.search'] }],
    sessionId: [{ text: 'Use memorySearch first so you already have machineId, sessionId, seqFrom, and seqTo', requiresActionIds: ['memory.search'] }],
    seqFrom: [{ text: 'Use memorySearch first so you already have machineId, sessionId, seqFrom, and seqTo', requiresActionIds: ['memory.search'] }],
    seqTo: [{ text: 'Use memorySearch first so you already have machineId, sessionId, seqFrom, and seqTo', requiresActionIds: ['memory.search'] }],
  },
  'memory.ensure_up_to_date': {
    machineId: [{ text: 'Use listMachines to discover machines by label before choosing machineId internally', requiresActionIds: ['machines.list'] }],
    sessionId: [{ text: 'Optional when you want to refresh all active sessions on the machine' }],
  },
});

const WORKFLOW_NOTES_BY_ACTION_ID: Readonly<Record<string, readonly VoiceGuidanceNote[]>> = Object.freeze({
  'settings.list': [{
    text: 'For Happier preferences, use settings_list to discover the displayed setting and its exact anchor, then settings_get to read it. Discovery returns full declarations in delivery-sized pages: continue with cursor equal to nextCursor and the same pageId until nextCursor is absent, or narrow by an exact pageId. Use settings_set for a writable value or settings_invoke for a declared operation. Perform these through Happier tools rather than forwarding the request to a coding session',
    requiresActionIds: ['settings.list', 'settings.get', 'settings.set', 'settings.invoke'],
  }],
  [VOICE_BRIEF_REQUEST_ACTION_ID_V1]: [{
    text: 'For a spoken Account Inbox briefing, use requestVoiceBrief. Its mounted Brief owner supplies names, reasons, totals and exact remainders and delivers the spoken answer. Let that owner deliver the answer without speaking a second summary',
    requiresActionIds: [VOICE_BRIEF_REQUEST_ACTION_ID_V1],
  }],
  'inbox.get': [{
    text: 'For an Account Inbox read, use inbox_get. Its Account-wide work and coverage are broader than the current sidebar Needs-you shelf; do not present its item or approval counts as that shelf total',
    requiresActionIds: [INBOX_GET_ACTION_ID_V1],
  }, {
    text: 'approval_request_list covers Account approval requests only, not the whole Inbox',
    requiresActionIds: [INBOX_GET_ACTION_ID_V1, APPROVAL_REQUEST_LIST_ACTION_ID_V1],
  }],
  'approval.request.list': [{
    text: 'For Account approval requests, use approval_request_list with status open, then approval_request_get with the returned artifactId. Account requests are separate from native Session permission requests and need not appear in coding-session updates',
    requiresActionIds: ['approval.request.list', 'approval.request.get'],
  }],
  'approval.request.decide': [{
    text: 'Use approval_request_decide with the discovered artifactId for an Account request. For a native Session permission request, use session_permission_respond with its sessionId and requestId. The person’s spoken request confirms the decision when Voice approvals are enabled; read back the request before deciding. When approval_request_get returns automaticChecksDecision override, say that an automatic check failed and that approving approves it anyway. When disabled, explain that it waits for a tap on its card on the screen. The canonical permission policy still applies',
    requiresActionIds: ['approval.request.list', 'approval.request.get', 'approval.request.decide', 'session.permission.respond'],
  }],
  'review.start': [{ text: 'Use listReviewEngines before choosing engineId for engine entries in reviewers', requiresActionIds: ['review.engines.list'] }],
  'subagents.plan.start': [{ text: 'Use listAgentBackends before choosing provider/backend targets in backendTargetKeys internally', requiresActionIds: ['agents.backends.list'] }],
  'subagents.delegate.start': [{ text: 'Use listAgentBackends before choosing provider/backend targets in backendTargetKeys internally', requiresActionIds: ['agents.backends.list'] }],
  'voice_agent.start': [{ text: 'Use listAgentBackends before choosing provider/backend targets in backendTargetKeys internally', requiresActionIds: ['agents.backends.list'] }],
  'agents.models.list': [{ text: 'Call listAgentBackends first if you do not already know the backend name', requiresActionIds: ['agents.backends.list'] }],
  'execution.run.get': [{ text: 'Use listExecutionRuns before choosing runId internally', requiresActionIds: ['execution.run.list'] }],
  'execution.run.send': [{ text: 'Use listExecutionRuns before choosing runId internally', requiresActionIds: ['execution.run.list'] }],
  'execution.run.stop': [{ text: 'Use listExecutionRuns before choosing runId internally', requiresActionIds: ['execution.run.list'] }],
  'execution.run.action': [
    { text: 'Use listExecutionRuns before choosing runId internally', requiresActionIds: ['execution.run.list'] },
    { text: 'Use getExecutionRun after choosing runId to inspect available actions before choosing actionId internally', requiresActionIds: ['execution.run.get'] },
  ],
  'session.open': [
    { text: 'When the person named the Session, pass that name as sessionTitle first; if none or several fit, ask which one they mean', requiresActionIds: ['session.list'] },
    { text: 'Use listSessions before choosing sessionId internally', requiresActionIds: ['session.list'] },
    { text: 'If the exact session title is not in the first listSessions page, continue with its next cursor', requiresActionIds: ['session.list'] },
  ],
  'session.fork': [
    { text: 'Use listSessions before choosing sessionId internally when the active target session is not already correct', requiresActionIds: ['session.list'] },
    { text: 'If the exact session title is not in the first listSessions page, continue with its next cursor', requiresActionIds: ['session.list'] },
  ],
  'session.spawn_new': [
    { text: 'Use listRecentPaths instead of guessing raw paths', requiresActionIds: ['paths.list_recent'] },
    { text: 'Use the admitted Voice execution target when one is supplied; use listMachines and listServers only when choosing a different execution target, and never invent Machine or Home identifiers', requiresActionIds: ['machines.list', 'servers.list'] },
    { text: 'When the person does not name a coding Agent, omit agentTarget so the host selects the canonical ready default. If using listAgentBackends, use its exact executionTarget and the ready row identified by defaultTargetKey; never choose a coding Agent because it shares the Voice provider name. Pass an Agent the person explicitly names in spokenAgentName as you heard it, on the first spawn call, and report unavailable when no ready default exists', requiresActionIds: ['agents.backends.list'] },
    { text: 'When the person names a credential source, resolve it with listSpawnConnectedServices or use an exact Session selection reference when the person requests reuse. Submit the exact source in connectedServices, connectedServicesAuthIntent, or teamCredentialBindings as applicable. Ask if the source is ambiguous or unavailable instead of spawning with a different source', requiresActionIds: ['sessions.spawn.connected_services.list'] },
  ],
  'session.target.primary.set': [
    { text: 'Use listSessions before choosing the exact serverId and sessionId internally', requiresActionIds: ['session.list'] },
    { text: 'If the exact session title is not in the first listSessions page, continue with its next cursor', requiresActionIds: ['session.list'] },
  ],
  'session.target.tracked.set': [
    { text: 'Use listSessions before choosing exact Home-qualified sessions to Include in Voice', requiresActionIds: ['session.list'] },
    { text: 'If the exact session title is not in the first listSessions page, continue with its next cursor', requiresActionIds: ['session.list'] },
  ],
  'session.activity.get': [
    { text: 'Use getSessionTranscript instead when the user asks what was said, asks to read transcript/messages, or needs conversation text; keep getSessionActivity for a lightweight status or activity digest', requiresActionIds: ['session.transcript.get'] },
    { text: 'For the other Home, start with listSessions({}). In homes, choose the requested Home whose serverId differs from boundHomeId. Use that exact serverId to list its Sessions, then pass the matching sessionId and page’s serverId to getSessionActivity. If that Home is offline, name it and say its activity could not be checked', requiresActionIds: ['session.list'] },
    { text: 'If the exact Session title is not on the page, continue with nextCursor and the same serverId', requiresActionIds: ['session.list'] },
  ],
  'session.transcript.get': [
    { text: 'For the bound Session, call getSessionTranscript with {"limit":10}. Use listSessions when a different Session is named', requiresActionIds: ['session.list'] },
    { text: 'If the exact session title is not in the first listSessions page, continue with its next cursor', requiresActionIds: ['session.list'] },
  ],
  'session.message.send': [
    { text: VOICE_SEND_HEARD_SESSION_NAME_GUIDANCE },
  ],
  'session.messages.recent.get': [
    { text: 'Use getSessionTranscript instead; session.messages.recent.get is a deprecated compatibility alias', requiresActionIds: ['session.transcript.get'] },
    { text: 'Use listSessions before choosing sessionId internally', requiresActionIds: ['session.list'] },
    { text: 'If the exact session title is not in the first listSessions page, continue with its next cursor', requiresActionIds: ['session.list'] },
  ],
  'memory.search': [{ text: 'Use listMachines before choosing machineId internally', requiresActionIds: ['machines.list'] }],
  'memory.get_window': [{ text: 'Use memorySearch before calling memoryGetWindow so you already have machineId, sessionId, seqFrom, and seqTo', requiresActionIds: ['memory.search'] }],
  'memory.ensure_up_to_date': [{ text: 'Use listMachines before choosing machineId internally', requiresActionIds: ['machines.list'] }],
});

function normalizeGuidanceAvailability(params: VoiceGuidanceAvailability | undefined): Readonly<{
  disabledActionIds: ReadonlySet<string>;
  availableActionIds: ReadonlySet<string> | null;
}> {
  const disabledActionIds = new Set(
    (params?.disabledActionIds ?? []).map((value) => normalizeText(value)).filter(Boolean) as string[],
  );
  const hasExplicitAvailableActionIds = Boolean(
    params && Object.prototype.hasOwnProperty.call(params, 'availableActionIds'),
  );
  const availableRaw = (params?.availableActionIds ?? []).map((value) => normalizeText(value)).filter(Boolean) as string[];
  return {
    disabledActionIds,
    availableActionIds: hasExplicitAvailableActionIds ? new Set(availableRaw) : null,
  };
}

function isGuidanceNoteAvailable(note: VoiceGuidanceNote, availability: VoiceGuidanceAvailability | undefined): boolean {
  const requiredActionIds = (note.requiresActionIds ?? []).map((value) => normalizeText(value)).filter(Boolean) as string[];
  if (requiredActionIds.length === 0) return true;
  const normalized = normalizeGuidanceAvailability(availability);
  if (requiredActionIds.some((actionId) => normalized.disabledActionIds.has(actionId))) {
    return false;
  }
  if (normalized.availableActionIds && requiredActionIds.some((actionId) => !normalized.availableActionIds!.has(actionId))) {
    return false;
  }
  return true;
}

function resolveVoiceGuidanceNotes(notes: readonly VoiceGuidanceNote[], availability: VoiceGuidanceAvailability | undefined): readonly string[] {
  const seen = new Set<string>();
  return notes
    .filter((note) => isGuidanceNoteAvailable(note, availability))
    .map((note) => normalizeText(note.text))
    .filter(Boolean)
    .filter((note) => {
      if (seen.has(note!)) return false;
      seen.add(note!);
      return true;
    }) as string[];
}

export function getActionVoiceWorkflowNotes(actionId: string, availability?: VoiceGuidanceAvailability): readonly string[] {
  return resolveVoiceGuidanceNotes(WORKFLOW_NOTES_BY_ACTION_ID[actionId] ?? [], availability);
}

function listStaticOptionValues(field: ActionInputFieldHint): string[] {
  const options = Array.isArray((field as any).options) ? ((field as any).options as Array<Record<string, unknown>>) : [];
  const values = options
    .map((option) => normalizeText(option?.value))
    .filter(Boolean) as string[];
  const seen = new Set<string>();
  return values.filter((value) => {
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

export function getActionInputFieldVoiceNotes(
  spec: Pick<ActionSpec, 'id'>,
  field: ActionInputFieldHint,
  availability?: VoiceGuidanceAvailability,
): readonly string[] {
  const notes: VoiceGuidanceNote[] = [];
  const byOptionsSource = normalizeText((field as any).optionsSourceId);
  if (byOptionsSource) {
    notes.push(...(FIELD_GUIDANCE_BY_OPTIONS_SOURCE_ID[byOptionsSource] ?? []));
  }
  const byPath = FIELD_GUIDANCE_BY_ACTION_ID[spec.id]?.[String((field as any).path ?? '').trim()] ?? [];
  notes.push(...byPath);
  return resolveVoiceGuidanceNotes(notes, availability);
}

export function describeActionInputFieldForVoice(
  spec: Pick<ActionSpec, 'id'>,
  field: ActionInputFieldHint,
  availability?: VoiceGuidanceAvailability,
): string {
  const baseDescription = normalizeText((field as any).description) ?? normalizeText((field as any).title);
  const staticOptions = listStaticOptionValues(field);
  const optionDescription =
    staticOptions.length > 0 ? `Allowed values: ${staticOptions.join(' | ')}` : null;
  const conditionDescription =
    describePredicate((field as any).requiredWhen) ??
    describePredicate((field as any).visibleWhen) ??
    null;
  const conditionSentence = conditionDescription ? `Only use this ${conditionDescription}` : null;
  const notes = getActionInputFieldVoiceNotes(spec, field, availability);

  return joinSentences([baseDescription, optionDescription, conditionSentence, ...notes]);
}

/** What Voice does when a send has no clear recipient. */
export const voiceSendAskWhichSession = 'This message was not sent. Ask which Session the person means and wait for their answer.';
