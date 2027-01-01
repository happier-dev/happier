import * as React from 'react';
import { usePluginHostApi, usePluginTranslation, type PluginTranslate } from '@happier-dev/plugin-ui';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';
import type { PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';

import { mintTriageOpaqueIdV1 } from '../../opaqueId.js';
import { presentedFailureWords } from '../taskWriteMessage.js';

type Note = Extract<PluginActionInputById['session.message.send'], { message: string }>;
/** What didn't arrive at which chat, on which Task's page; another try sends the same message. */
export type TriageTaskLeadNoticeFailure = Readonly<{ page: string; leadSessionId: string; reason: string | null; retry: () => void }>;

export function taskLeadNoticeTitle(text: PluginTranslate, leadName?: string): string {
  return text('plugins.triage.tasks.hold.allowNoticeFailed', "New work can start, but {lead} wasn't told.", {
    lead: leadName || text('plugins.triage.tasks.hold.theLead', 'the lead') });
}

/** Tells a Task's lead once that new work can start again. */
export function useTriageTaskLeadNotice(page: string) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<TriageTaskLeadNoticeFailure | null>(null);

  /** Undefined once the lead has it, a person is asked first, or nobody leads it any more. */
  const readReason = async (refusal: unknown): Promise<string | null | undefined> => {
    if (refusal === null) return undefined;
    const failed = projectPluginActionRejectionV1(refusal, text);
    if (failed.status !== 'error' && failed.status !== 'outcomeUnknown') return undefined;
    const { code, authoredMessage: message, details, failureCause } = failed;
    if (code === 'session_not_found' || (code === 'session_input_target_unavailable' && !details && !failureCause)) return undefined;
    return presentedFailureWords(host, { ok: false, errorCode: code, ...(message === undefined ? {} : { message }),
      ...(details === undefined ? {} : { details }), ...(failureCause === undefined ? {} : { failureCause }) });
  };
  const send = async (serverId: string, leadSessionId: string, note: Note): Promise<TriageTaskLeadNoticeFailure | null> => {
    setBusy(true);
    const reason = await readReason(await host.executeAction('session.message.send', note, { sessionAddress: { serverId, sessionId: leadSessionId } })
      .then(result => 'status' in result && (result.status === 'rejected' || result.status === 'outcomeUnknown') ? result : null, (error: unknown) => error));
    setBusy(false);
    const failed = reason === undefined ? null : { page, leadSessionId, reason, retry: () => { void send(serverId, leadSessionId, note); } };
    setFailure(failed);
    return failed;
  };

  return {
    busy, failure: failure?.page === page ? failure : null,
    /** Settles with what didn't arrive, for a place that keeps no notice of its own. */
    onApplied: async ({ clearedHold, scope, todo }: Extract<PluginActionResultById['tasks.internal.edit'], { status: 'applied' }>) => {
      const leadSessionId = todo.savedLeadSessionId;
      if (clearedHold === undefined || leadSessionId === undefined) return null;
      return send(scope.serverId, leadSessionId, {
        sessionId: leadSessionId, reply: 'none', idempotencyKey: mintTriageOpaqueIdV1(),
        message: text('plugins.triage.tasks.hold.allowNotice', 'New work can start again: {names}.', { names: todo.title }),
      });
    },
  };
}
