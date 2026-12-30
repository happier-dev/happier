import * as React from 'react';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { useStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { readRuntimeIssueMessageMeta } from './runtimeIssueMessage';

/** A failure's raw cause (code, provider code, request id) behind the one Technical details disclosure. */
export function RuntimeIssueDetails(
  props: Readonly<{ issue: SessionRuntimeIssueV1 }>,
) {
  const { issue } = props;
  const source = useOptionalSessionTranscriptSource();
  const presentation = presentSessionRuntimeIssue(issue);
  const address = presentation.transcriptNativeReasonInDetails && source?.kind === 'app' && !isEmbedWindowContext()
    ? normalizeSessionAddress(source.serverId, source.sessionId) : null;
  const sessionKeys = address ? [address.sessionId] : [];
  // The server-visible issue omits the private diagnostic. Read it from the row this banner replaces.
  const failureText = useStorage((state) => {
    const transcript = readStoredSessionTranscriptForAddress(state, address);
    if (!transcript) return null;
    const { messageIdsOldestFirst, messagesById } = transcript;
    for (let index = messageIdsOldestFirst.length - 1; index >= 0; index--) {
      const row = messagesById[messageIdsOldestFirst[index]];
      if (row?.kind !== 'agent-text' || row.isThinking || !row.meta?.runtimeIssueHasNativeReason) continue;
      const runtimeIssue = readRuntimeIssueMessageMeta(row.meta);
      if (runtimeIssue?.code === issue.code && runtimeIssue.occurredAt === issue.occurredAt) return row.text;
    }
    return null;
  }, { sessions: sessionKeys, sessionMessages: sessionKeys });
  const lines = failureText ? presentSessionRuntimeIssue(issue, { failureText }).technicalLines : presentation.technicalLines;
  return (
    <TechnicalDetailsDisclosure
      testID="transcript-event-runtime-issue-details-toggle"
      title={t('approvals.technicalDetails')}
      lines={lines}
    />
  );
}
