import type { ResolvedRoleV1, ResolvedRolesSnapshotV1 } from './rolesV1.js';
import { readRetainedCrewRowStartV1 } from '../../sessions/crews/crewRowStartAvailabilityV1.js';
import { readSessionCrewRowTitleV1, resolveSessionCrewRowStartKindV1, type SessionCrewRowV1, type StartedCrewRowV1 } from './sessionRolesSnapshot.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { readRoleInlineInstructionsV1 } from './roleInstructionsV1.js';

export type SessionRolePromptContextV1 = Readonly<{
  modality?: 'coding' | 'voice';
  role?: ResolvedRoleV1;
  /** An `execution_run` reports through its final answer; an update it posts would appear in its lead's own Session. */
  source?: 'dispatch' | 'workflow_step' | 'execution_run';
  originKind?: string;
  availableRoles?: readonly ResolvedRoleV1[];
  notes?: string;
  crewRows?: readonly SessionCrewRowV1[];
  retainedSessionCrewRowsAsRuns?: true;
  retainedCrewRowFailures?: ReadonlyMap<string, import('../../actions/actionExecutionResult.js').ActionExecuteFailure | null>;
  retainedCrewRowRoles?: ResolvedRolesSnapshotV1;
  startedCrewRow?: StartedCrewRowV1;
  worker?: Readonly<{ leadSessionId: string; taskBoundary: string }>;
}>;

function escape(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function data(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
}

function describeRowSetup(row: SessionCrewRowV1): string {
  const setup = row.setup;
  if (!setup) return row.roleId ? 'Role default' : 'Current Session’s Agent';
  if (setup.kind === 'preset') return `Setup: ${setup.presetName}`;
  if (setup.kind === 'crew') return `Leads Crew: ${setup.crewName}`;
  const target = setup.setup.preferredAgentTargetKey ?? setup.setup.preferredModelSelection?.ref.agentTargetKey;
  const model = setup.setup.preferredModelSelection?.ref.modelId;
  return [target, model].filter(Boolean).join(' · ') || 'Custom agent';
}

const retainedRowRefusalCopy: Readonly<Record<string, string>> = {
  target_unavailable: 'Its Preset is unavailable on this computer.',
  crew_content_unavailable: 'The referenced Crew is unavailable on this computer.',
  role_target_unavailable: 'Its Role is unavailable on this computer.',
};

/** Descriptive host context, never admission or permission authority. FIN uses
 * this same renderer for its initial step input rather than dispatch injection. */
export function renderSessionRoleBlockV1(context: SessionRolePromptContextV1): string {
  if (context.originKind === 'run_step' && context.source !== 'workflow_step') return '';
  const role = context.role;
  if (!role && !context.worker && !context.notes && !context.startedCrewRow && !context.crewRows?.length) return '';
  const voice = context.modality === 'voice';
  const lines = ['<happier_role v="1">'];
  if (role) {
    if (!voice) lines.push(`role_id=${data(role.roleId)}`);
    lines.push(`name=${data(role.name)}`, escape(readRoleInlineInstructionsV1(role.instructions)));
    if (role.secondOpinion === 'encouraged') {
      if (voice) lines.push('Consider a second opinion when useful.');
      else {
        const pullRequest = 'Before a pull request, use the Workflow builtin:open-a-pull-request; it asks for a second opinion first.';
        lines.push(context.worker ? pullRequest : `${pullRequest} Before you call other work done, consider a second opinion.`);
      }
    }
    if (role.workspaceWrites === 'deny') lines.push('Hands-off: do not change the workspace, not even for small or clear work. Coordination and reads remain available.');
    if (!voice && role.canDelegateToOtherRoles === true) {
      lines.push('Available roles (discover the Action schema before supplying its other required input fields):');
      for (const candidate of context.availableRoles ?? []) {
        if (!candidate.enabled) continue;
        const actionId = candidate.runsAs.kind === 'session' ? 'session.spawn_new' : 'execution.run.start';
        lines.push(`${actionId} ${data({ roleId: candidate.roleId })} — ${escape(candidate.name)}`);
      }
    }
    if (!voice) lines.push('Discover Actions through action.spec.search and action.spec.get before invoking them. Omit sessionId for current-session work. Use event-driven waits; a wait timeout does not imply the work stopped.');
  }
  if (context.startedCrewRow) {
    const started = context.startedCrewRow;
    if (!voice) lines.push(`Crew assignment: ${data({ crewRowId: started.rowId, title: started.title })}`);
    if (started.job) lines.push(`Job: ${escape(started.job)}`);
    if (started.instructions) lines.push(escape(started.instructions));
  }
  if (!voice && context.crewRows?.length) {
    const availableRows: string[] = [];
    const unavailableRows: string[] = [];
    for (const row of context.crewRows) {
      const title = escape(readSessionCrewRowTitleV1(row));
      const availability = context.retainedCrewRowFailures
        ? context.retainedCrewRowFailures.get(row.rowId)
        : context.retainedCrewRowRoles && readRetainedCrewRowStartV1(row, { roles: context.retainedCrewRowRoles });
      if (availability && !availability.ok) {
        const reason = availability.error === availability.errorCode
          ? retainedRowRefusalCopy[availability.errorCode] ?? availability.error : availability.error;
        unavailableRows.push(`${title} can't be started here: ${escape(reason)}`);
        continue;
      }
      const startKind = resolveSessionCrewRowStartKindV1(row, context.retainedSessionCrewRowsAsRuns);
      const actionId = startKind === 'session' ? SESSION_SPAWN_NEW_ACTION_ID_V1 : SUBAGENTS_DELEGATE_START_ACTION_ID_V1;
      availableRows.push(`${escape(row.job)} → ${title} on ${escape(describeRowSetup(row))} (${startKind}) → ${actionId} ${data({ crewRowId: row.rowId })}`);
    }
    if (availableRows.length) {
      lines.push('Available crew rows (discover the Action schema before calling):', ...availableRows);
      lines.push('Give work that fits a row to that row.');
    }
    lines.push(...unavailableRows);
  }
  if (context.notes) lines.push(`Orchestration notes: ${escape(context.notes)}`);
  if (context.source === 'execution_run') lines.push('Your final answer is your report: it goes to whoever started you. Put everything they asked for in it.');
  else if (!voice && context.originKind !== 'run_step') lines.push('Post progress, results, blockers, or failure through session.update.post. This persists an update on your current session even when no manager is attached; follow policy determines delivery to observers.');
  if (!voice) lines.push(
    'Use session.message.send for information or an ask: reply none creates no answer obligation; wait observes one exact answer inline; return retains a later answer to the admitted source Session. A wait timeout ends observation, not accepted work. Returned answers are information and need no acknowledgment.',
    'Discover the current Action schema before using these examples; replace the sample message and exact request identity with the real values:',
    'session.message.send {"sessionId":"manager","message":"The API contract is ready.","reply":"none"}',
    'session.message.send {"sessionId":"manager","message":"Which API contract should I use?","reply":"wait"}',
    'session.message.send {"sessionId":"manager","message":"Review the API contract and get back to me.","reply":"return"}',
    'For an admitted request, use its reply_session_id and request_local_id from host context. An explicit answer or typed pass fulfills that exact obligation; the turn final is the fallback, so do not send a second answer. Pass when you have nothing to add; silence and timeout are not passes.',
    'session.message.reply {"sessionId":"self","requestLocalId":"original-input-id","reply":{"kind":"answer","message":"Use the versioned API contract."}}',
    'session.message.reply {"sessionId":"self","requestLocalId":"original-input-id","reply":{"kind":"pass"}}',
    'Preview a group through session.targets.resolve with the intended actionId. A matching selector uses the shared Session list filter; incomplete coverage is unavailable, not permission to act on a subset. In the composer, Matching → Use these keeps the filter; the operation resolves current targets before approval, then retains the reviewed exact list. Selectors address Sessions, never people, and grant no access.',
    'session.targets.resolve {"target":{"selector":"workers"},"actionId":"session.message.send"}',
    'Autonomous conversation check-in is separate from structural work depth. Continue changes the exchange allowance, not spawn authority; returned answers add no autonomous-start count.',
  );
  if (context.worker) {
    if (!voice) lines.push(`lead_session_id=${data(context.worker.leadSessionId)}`);
    lines.push(`Task boundary: ${escape(context.worker.taskBoundary)}`);
    if (!voice) {
      if (context.originKind === 'run_step') {
        lines.push("Your final answer is this step's result. Say plainly whether it succeeded or failed, with outcome and evidence, then go idle; do not poll the lead.");
      } else {
        lines.push('Publish through session.update.post when finished, when a blocker needs the lead, or on failure. Report success or failure explicitly with outcome and evidence, then go idle; do not poll the lead.',
          'List finished files as deliverables there: they are kept and stay open to the lead after you leave. Give each one checks for what you really tested.');
      }
      lines.push('Send lead-owned decisions to the lead and human decisions to the user. A direct user message is user-owned work.');
    }
    if (!voice && context.originKind !== 'run_step' && context.source !== 'execution_run') {
      lines.push('At your next useful update, tell your lead about material changes of direction and include the input’s reportsOccurrence in session.update.post.');
    }
    lines.push("Never approve your own request; approval decisions follow the Action's policy.");
  }
  lines.push('</happier_role>');
  return lines.join('\n');
}
