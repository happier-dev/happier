import * as React from 'react';
import { readReviewTryItChosenFeaturesV1, type ReviewTryItChosenFeaturesV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSessionSelector } from '@/sync/store/hooks';

import { ReviewTryItFeatures } from './ReviewTryItFeatures';
import { useTryItFeaturePages } from './useTryItFeaturePages';

type ChosenProps = Readonly<{
  lifetime: ServerAccountScopeLifetime;
  /** The Session the tester works in. */
  sessionId: string;
  /** What it said before this round began isn't about this one. */
  startedAt: number;
}>;

/** Under a tester at work: the features it chose for itself, once it has written them down. */
export function ReviewTryItChosen(props: ChosenProps) {
  const chosen = useChosenTryItFeatures(props);
  const pages = useTryItFeaturePages({ checkout: null, sessionId: chosen?.length ? props.sessionId : null, lifetime: props.lifetime });
  const features = React.useMemo(() => chosen?.map(({ name, reason, title }) => ({ id: name, title, reason, face: pages?.faces.get(name) })) ?? [], [chosen, pages]);
  return features.length === 0 ? null : <ReviewTryItFeatures features={features} size="big" />;
}

/** Its first answer in the round names them or never will, so nothing is read after that one. */
function useChosenTryItFeatures({ lifetime, sessionId, startedAt }: ChosenProps): ReviewTryItChosenFeaturesV1 | null {
  const { serverId } = lifetime.scope;
  useHydrateSession(sessionId, 'ReviewTryItChosen', { serverId, hydrateMessages: false });
  const seq = useSessionSelector(sessionId, serverId, session => session?.seq ?? null);
  const [chosen, setChosen] = React.useState<ReviewTryItChosenFeaturesV1 | null>(null);
  const reading = React.useRef({ busy: false, moved: false, answered: false, cursor: null as string | null });
  const ended = React.useRef<AbortSignal | null>(null);
  React.useEffect(() => {
    const abort = new AbortController();
    const retirement = lifetime.onRetire(() => abort.abort());
    ended.current = abort.signal;
    return () => { abort.abort(); retirement.dispose(); };
  }, [lifetime]);
  React.useEffect(() => {
    const at = reading.current;
    const signal = ended.current;
    if (seq === null || at.answered || !signal) return;
    at.moved = true;
    if (at.busy) return;
    at.busy = true;
    void (async () => {
      while (at.moved && !at.answered && !signal.aborted) {
        at.moved = false;
        let more = true;
        while (more && !at.answered && !signal.aborted) {
          const page: Awaited<ReturnType<typeof readSessionTranscriptForAction>> = await readSessionTranscriptForAction(
            { sessionId, direction: 'after', roles: ['assistant'], signal, ...(at.cursor === null ? {} : { cursor: at.cursor }) }, lifetime.scope, { passive: true });
          if (!page.ok || signal.aborted) return;
          const answer = page.items.find(item => item.createdAt >= startedAt && item.text?.trim());
          if (answer) { at.answered = true; setChosen(readReviewTryItChosenFeaturesV1(answer.text!) ?? null); }
          at.cursor = page.nextCursor ?? at.cursor;
          more = page.hasMore;
        }
      }
    })().finally(() => { at.busy = false; });
  }, [lifetime, seq, sessionId, startedAt]);
  return chosen;
}
