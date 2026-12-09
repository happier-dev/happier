import { describe, expect, it } from 'vitest';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import {
  createSessionFollowContextReconciler,
  type SessionFollowHydrateObservation,
} from './sessionFollowContextReconciler';

const zeroFrontier = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };

describe('createSessionFollowContextReconciler hot-path cost contract', () => {
  it('avoids O(O*D) delivery scans and O(M^2) keptSeqs scans when reconciling many observations', async () => {
    const count = 100;
    let deliveryIdReads = 0;

    const rawDeliveries = Array.from({ length: count }, (_, index) => {
      const localInputId = `orig-input-${index + 1}`;
      const sourceSessionId = `source-${index % 10}`;
      const endSeq = (index + 1) * 40;
      const delivery = SessionFollowInputV1Schema.parse({
        v: 1,
        delivery: 'next_turn',
        event: { kind: 'message' },
        original: {
          sourceSessionId,
          sourceMessage: { localId: `msg-${index + 1}`, seq: endSeq },
        },
      });
      const entry = {
        userMessageSeq: 1000 + index,
        delivery,
        get localInputId() {
          deliveryIdReads += 1;
          return localInputId;
        },
      };
      return { localInputId, sourceSessionId, delivery, entry, startSeq: index * 40, endSeq };
    });

    const observations = rawDeliveries.map(({ localInputId, sourceSessionId, delivery, startSeq, endSeq }) => ({
      kind: 'admitted_input' as const,
      localInputId,
      delivery,
      effectiveDelivery: 'next_turn' as const,
      sourceSessionId,
      destinationSessionId: 'destination',
      delivered: { ...zeroFrontier, transcriptSeq: startSeq },
      observed: { ...zeroFrontier, transcriptSeq: endSeq },
    }));

    const session = createMutableApiSessionClientFixture({
      sessionId: 'destination',
      overrides: {
        observePendingSessionFollow: async () => ({
          ok: true,
          v: 1,
          sessionId: 'destination',
          publisherGeneration: '1',
          currentSourceSessionIds: Array.from({ length: 10 }, (_, i) => `source-${i}`),
          observations,
        }),
      },
    });

    let keptSeqIncludesCalls = 0;
    const origIncludes = Array.prototype.includes;
    const includesBackup = Array.prototype.includes;

    const hydrateObservation: SessionFollowHydrateObservation = async ({ observation }) => {
      const startSeq = observation.delivered.transcriptSeq;
      const endSeq = observation.observed.transcriptSeq;
      const msgCount = endSeq - startSeq;
      return {
        v: 1,
        kind: 'session_follow_update',
        edge: {
          sourceSessionId: observation.sourceSessionId,
          destinationSessionId: observation.destinationSessionId,
        },
        reason: 'source_changed',
        deliveryIntent: 'context_only',
        observed: observation.observed,
        awareness: {
          v: 1,
          sessionId: observation.sourceSessionId,
          lifecycle: 'ready',
          runtime: 'idle',
          freshness: 'live',
          operational: { primary: 'ready', reasons: ['ready'] },
          encryption: 'plain',
          availability: 'complete',
        },
        recentMessages: Array.from({ length: msgCount }, (_, i) => ({
          messageId: `msg-${startSeq + i + 1}`,
          seq: startSeq + i + 1,
          text: `snippet-${startSeq + i + 1}`,
          provenance: null,
        })),
        truncated: false,
      };
    };

    const reconcile = createSessionFollowContextReconciler({
      session,
      hydrateObservation,
      maxFollowContextUtf8Bytes: 2_000_000,
    });

    Array.prototype.includes = function (this: unknown[], ...args: [unknown, number?]) {
      if (this.length >= 20 && typeof args[0] === 'number' && args[0] >= 1) {
        keptSeqIncludesCalls += 1;
      }
      return origIncludes.apply(this, args);
    };

    try {
      const prepared = await reconcile({
        signal: new AbortController().signal,
        followDeliveries: rawDeliveries.map((d) => d.entry),
      });

      expect(prepared).not.toBeNull();
      expect(prepared!.representedFollowLocalInputIds).toHaveLength(count);
      // O(O*D) scans read delivery.localInputId > 15,000 times for 100 deliveries.
      // Indexed Map/Set lookups keep reads strictly linear (< 1,200).
      expect(deliveryIdReads).toBeLessThan(1_200);
      // O(M^2) keptSeqs.includes(message.seq) across 100 observations x 40 messages runs >= 4,000+ includes calls.
      // Indexed Set lookup eliminates array .includes scans completely.
      expect(keptSeqIncludesCalls).toBe(0);
    } finally {
      Array.prototype.includes = includesBackup;
    }
  });
});
