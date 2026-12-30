import * as React from 'react';
import { usePluginHostApi } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1, TriageSourceInstanceIdV1 } from '@happier-dev/triage-protocol/v1';

import { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1, TriageLinkEntryToSessionActionResultV1Schema,
  TriageLinkEntryToSessionInputV1Schema, type TriageLinkEntryToSessionInputV1 } from '../../actions/sessionLinksProtocol.js';
import { selectTriageSendRecipientV1 } from '../../sessions/entryStartChoices.js';
import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1 } from '../header/newSessionSeedCommand.js';

/** What became of the last "Only link it": which Session, and whether the link is there. */
export type TriageLinkEntryOnlyOutcomeV1 =
  | Readonly<{ status: 'linked'; sessionId: string }>
  | Readonly<{ status: 'failed'; sessionId?: string; failure?: TriageNewSessionFailureV1 }>;

/** Links the entry to a Session the person picks. It sends nothing, starts nothing and makes no Task. */
export function useTriageLinkEntryOnly(input: Readonly<{
  entry: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: TriageSourceInstanceIdV1 }> | null;
  display: TriageLinkEntryToSessionInputV1['display'];
  onLinked: () => void;
}>): Readonly<{ outcome: TriageLinkEntryOnlyOutcomeV1 | null; link: () => void }> {
  const host = usePluginHostApi();
  const [outcome, setOutcome] = React.useState<TriageLinkEntryOnlyOutcomeV1 | null>(null);
  const running = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => { running.current?.abort(); running.current = null; }, []);
  const link = async () => {
    if (input.entry === null || running.current !== null) return;
    const lifetime = new AbortController();
    running.current = lifetime;
    setOutcome(null);
    let sessionId: string | undefined;
    try {
      // Linking needs no checkout, so every Session is a choice.
      const picked = await selectTriageSendRecipientV1(host, { action: { workspaceMode: 'reference_only' } }, { signal: lifetime.signal });
      if (lifetime.signal.aborted || picked.kind === 'cancelled') return;
      if (picked.kind !== 'sessionAddress') { setOutcome({ status: 'failed' }); return; }
      sessionId = picked.session.sessionId;
      const result = TriageLinkEntryToSessionActionResultV1Schema.parse(await host.executeAction(
        TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1,
        TriageLinkEntryToSessionInputV1Schema.parse({ v: 1, sessionId, ...input.entry, display: input.display }),
        { signal: lifetime.signal },
      ));
      if (lifetime.signal.aborted) return;
      setOutcome({ status: result.status, sessionId });
      if (result.status === 'linked') input.onLinked();
    } catch (error) {
      if (lifetime.signal.aborted) return;
      const failure = projectTriageNewSessionFailureV1(error);
      setOutcome({ status: 'failed', ...(sessionId === undefined ? {} : { sessionId }), ...(failure === undefined ? {} : { failure }) });
    } finally {
      if (running.current === lifetime) running.current = null;
    }
  };
  return { outcome, link: () => { void link(); } };
}
