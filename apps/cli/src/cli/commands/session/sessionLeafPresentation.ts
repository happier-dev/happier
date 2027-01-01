import chalk from 'chalk';
import { ok } from '@happier-dev/cli-common/output';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionStatusResultSchema, SessionStopResultSchema, SessionWaitResultSchema } from '@happier-dev/protocol/sessions/control/commandResults';
import { SessionRollbackRangePublicationFailureSchema } from '@happier-dev/protocol/sessions/rollback';

import type { ActionCliPresentation } from '@/cli/actions/commandPresentation';
import { ACTION_CLI_ENVELOPE_KINDS } from '@/cli/actions/commandPresentationMetadata';
import { printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';

/**
 * Released presentation for the migrated one-shot Session leaves.
 *
 * Only their input grammar moved to the compiled Action descriptor. The JSON
 * envelope kind, the envelope data and the human line each command has always
 * printed are preserved here, over an already executed canonical result. A root
 * alias such as `happier stop` keeps the nested command's released kind, which
 * the derived `<path>` spelling alone would not produce.
 */

function readRecord(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readSessionId(payload: unknown, input: Readonly<Record<string, unknown>>): string {
  const fromResult = readRecord(payload).sessionId;
  if (typeof fromResult === 'string' && fromResult.length > 0) return fromResult;
  const fromInput = input.sessionId;
  return typeof fromInput === 'string' ? fromInput : '';
}

/** A fixed released envelope kind, whichever friendly spelling was invoked. */
function fixedEnvelopeKind(kind: string): NonNullable<ActionCliPresentation['envelopeKind']> {
  return () => kind;
}

export const SESSION_STATUS_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['session.status.get']),
  presentSuccess: async (payload, context) => {
    // Presentation validation is downstream of a completed Action. Let the
    // compiled dispatcher catch a stale presenter and emit the canonical
    // success payload; a presenter must not relabel an accomplished effect as
    // failure and encourage an unsafe retry.
    const { readLocalSessionControlResult } = await import('@/session/actions/localSessionControl');
    const local = readLocalSessionControlResult(payload);
    if (local?.localSessions[0]) {
      const session = local.localSessions[0];
      if (context.json) {
        await printJsonEnvelope({ ok: true, kind: 'session_status', data: { session, partial: true, notice: local.notice } });
      } else {
        console.log(`${session.id} running`);
        console.warn(local.notice);
      }
      return true;
    }
    const parsed = SessionStatusResultSchema.parse(payload);
    const data = {
      session: parsed.session,
      ...(parsed.observedControls ? { observedControls: parsed.observedControls } : {}),
      ...(parsed.pendingRequests !== undefined ? { pendingRequests: parsed.pendingRequests } : {}),
      ...(parsed.agentState ? { agentState: parsed.agentState } : {}),
      ...(parsed.awareness ? { awareness: parsed.awareness } : {}),
      ...(parsed.readiness ? { readiness: parsed.readiness } : {}),
    };
    if (context.json) {
      await printJsonEnvelope({ ok: true, kind: 'session_status', data });
      return true;
    }
    console.log(chalk.green('✓'), 'status fetched');
    await writeJsonStdout(data, { pretty: true });
    return true;
  },
};

export const SESSION_SET_TITLE_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['session.title.set']),
  presentSuccess: async (payload, context) => {
    const sessionId = readSessionId(payload, context.input);
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_set_title',
        data: { sessionId, title: context.input.title },
      });
      return true;
    }
    console.log(ok(`Title set for ${sessionId}`));
    return true;
  },
};

export const SESSION_SET_PERMISSION_MODE_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['session.permission_mode.set']),
  presentSuccess: async (payload, context) => {
    const result = readRecord(payload);
    const sessionId = readSessionId(payload, context.input);
    const permissionMode = result.permissionMode ?? context.input.permissionMode;
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_set_permission_mode',
        data: { sessionId, permissionMode, updatedAt: result.updatedAt ?? null },
      });
      return true;
    }
    console.log(chalk.green('✓'), `permission mode set for ${sessionId}: ${String(permissionMode)}`);
    return true;
  },
};

export const SESSION_SET_MODEL_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['session.model.set']),
  presentSuccess: async (payload, context) => {
    const result = readRecord(payload);
    const selection = readRecord(result.activeSelection ?? result.selection);
    const modelId = typeof selection.modelId === 'string' ? selection.modelId : context.input.modelId;
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_set_model',
        data: { ...result, modelId, updatedAt: result.updatedAt ?? null },
      });
      return true;
    }
    const requestedModelId = readRecord(result.requestedSelection).modelId;
    if (result.status === 'armed' && typeof requestedModelId === 'string') {
      console.log(
        chalk.green('✓'),
        `Session ${readSessionId(payload, context.input)} will use ${requestedModelId} on its next message. Current model: ${String(modelId)}.`,
      );
      return true;
    }
    console.log(
      chalk.green('✓'),
      `model ${String(result.status ?? 'updated')} for ${readSessionId(payload, context.input)}: ${String(modelId)}`,
    );
    return true;
  },
};

function archivePresentation(kind: string, verb: string): ActionCliPresentation {
  return {
    envelopeKind: fixedEnvelopeKind(kind),
    presentSuccess: async (payload, context) => {
      const result = readRecord(payload);
      const sessionId = readSessionId(payload, context.input);
      const stopOutcome = readRecord(result.stopOutcome);
      if (context.json) {
        await printJsonEnvelope({
          ok: true,
          kind,
          data: { sessionId, archivedAt: result.archivedAt ?? null,
            ...(result.stopOutcome ? { stopOutcome: result.stopOutcome } : {}) },
        });
        return true;
      }
      if (stopOutcome.status === 'physical_stop_unconfirmed' && stopOutcome.reason === 'target_daemon_unavailable') {
        console.log(chalk.yellow('!'), `${verb} ${sessionId}. Stop will be applied when the Machine reconnects.`);
        return true;
      }
      console.log(chalk.green('✓'), `${verb} ${sessionId}`);
      return true;
    },
  };
}

export const SESSION_ARCHIVE_PRESENTATION = archivePresentation(ACTION_CLI_ENVELOPE_KINDS['session.archive'], 'archived');
export const SESSION_UNARCHIVE_PRESENTATION = archivePresentation(ACTION_CLI_ENVELOPE_KINDS['session.unarchive'], 'unarchived');

export const SESSION_STOP_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['session.stop']),
  classifyResult: (payload) => {
    const result = SessionStopResultSchema.safeParse(payload);
    if (!result.success || result.data.stopped || result.data.stopOutcome?.status !== 'physical_stop_unconfirmed') return null;
    const { sessionId, stopOutcome, failureCause, effectAttempted, processFailure, holdFailure, holdRecorded } = result.data;
    // The computer has the request and the Session is ending; that is not a failed Stop.
    if (stopOutcome.reason === 'daemon_stop_requested' && !holdFailure) return null;
    const recovery = stopOutcome.reason === 'target_daemon_unavailable'
      ? '. If the computer is gone for good, remove it in the Happier app: Machines → Details → Remove machine.'
      : '';
    return {
      errorCode: 'session_stop_unconfirmed',
      errorMessage: `stop could not be confirmed (${stopOutcome.reason})${recovery}`,
      details: { sessionId, stopOutcome, ...(processFailure ? { processFailure } : {}),
        ...(holdFailure ? { holdFailure, holdRecorded } : {}) },
      ...(failureCause ? { failureCause } : {}),
      ...(effectAttempted !== undefined ? { effectAttempted } : {}),
    };
  },
  presentSuccess: async (payload, context) => {
    const result = SessionStopResultSchema.parse(payload);
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_stop',
        data: {
          sessionId: result.sessionId,
          stopped: result.stopped,
          ...(result.stopOutcome ? { stopOutcome: result.stopOutcome } : {}),
          ...(result.holdFailure ? { holdRecorded: result.holdRecorded, holdFailure: result.holdFailure } : {}),
        },
      });
      return true;
    }
    if (result.holdFailure) {
      // Loaded only here: the other session commands in this file must not pull in the Stop service.
      const { SESSION_STOP_HOLD_FAILED_MESSAGE } = await import('@/session/services/requestSessionStop');
      console.log(chalk.yellow('!'), SESSION_STOP_HOLD_FAILED_MESSAGE);
    }
    if (result.stopped) {
      console.log(chalk.green('✓'), 'session stopped');
      return true;
    }
    // A confirmed stop with nothing to signal. Before the stop owner could name
    // this state it fell through to "stop could not be confirmed", which told
    // the user an already-stopped Session was indeterminate.
    if (result.stopOutcome?.status === 'already_stopped') {
      console.log(chalk.green('✓'), 'session already stopped');
      return true;
    }
    if (result.stopOutcome?.status === 'stopped_projection_unconfirmed') {
      console.log(chalk.yellow('!'), 'session stopped; status update not yet observed');
      return true;
    }
    if (result.stopOutcome?.status === 'stopped_cleanup_incomplete') {
      console.log(chalk.yellow('!'), 'session stopped; local cleanup could not be completed');
      return true;
    }
    if (result.stopOutcome?.status === 'physical_stop_unconfirmed' && result.stopOutcome.reason === 'daemon_stop_requested') {
      console.log(chalk.yellow('!'), 'session is stopping; it has not ended yet');
      return true;
    }
    console.log(chalk.yellow('!'), 'stop could not be confirmed');
    return true;
  },
};

export const SESSION_WAIT_PRESENTATION: ActionCliPresentation = {
  envelopeKind: fixedEnvelopeKind(ACTION_CLI_ENVELOPE_KINDS['session.wait.idle']),
  presentSuccess: async (payload, context) => {
    const result = SessionWaitResultSchema.parse(payload);
    if (context.json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'session_wait',
        data: { sessionId: result.sessionId, idle: true, observedAt: result.observedAt },
      });
      return true;
    }
    console.log(ok('Session idle'));
    return true;
  },
};

function describeUnrecordedRewind(payload: unknown): string | null {
  const failure = SessionRollbackRangePublicationFailureSchema.safeParse(readRecord(payload).rangePublicationFailure);
  return failure.success
    ? `the rewind ran, but Happier couldn't record it in the transcript (${failure.data.code}). `
      + 'The removed messages may still show, and switching Agents or continuing from the transcript could bring them back. '
      + "Don't rewind again to fix this: the Agent could go back further."
    : null;
}

export const SESSION_ROLLBACK_PRESENTATION: ActionCliPresentation = {
  describeSuccessWarning: describeUnrecordedRewind,
};

/** A decision carries the approved Action's result under `execution`. */
export const APPROVAL_DECISION_PRESENTATION: ActionCliPresentation = {
  async describeSuccessWarning(payload) {
    const rewind = describeUnrecordedRewind(readRecord(readRecord(payload).execution).result);
    if (rewind !== null) return rewind;
    const { describeMachineReachabilityActionWarning } = await import('@happier-dev/protocol/actions/actionApprovalPresentation');
    return describeMachineReachabilityActionWarning(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, payload);
  },
};
