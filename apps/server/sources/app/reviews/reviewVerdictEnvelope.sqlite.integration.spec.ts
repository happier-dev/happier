import { injectJson } from "@/testkit/injectJson";
import { randomBytes, randomUUID } from 'node:crypto';
import { prepareReviewVerdictTransportInputV1, ReviewHumanErrorV1Schema, ReviewHumanStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerApiRoutes } from '@/app/api/api';
import { resolveApiRateLimitPluginOptions } from '@/app/api/utils/apiRateLimitPolicy';
import type { Fastify } from '@/app/api/types';
import { writeReviewRoundState } from './reviewRecordService';

function registerHttpRoutes(app: Fastify) {
  app.register(
    import('@fastify/rate-limit'),
    resolveApiRateLimitPluginOptions(process.env),
  );
  registerApiRoutes(app);
}

describe('Review verdict content envelope', () => {
  let harness: LightSqliteHarness;
  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'review-verdict-envelope-',
      initEncrypt: true,
    });
  }, 180_000);
  afterAll(async () => {
    await harness?.close();
  });

  it('replays the exact sealed verdict within its round and rejects changed or plaintext prose', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'e2ee' } });
    const reviewId = randomUUID();
    // Persisted boundary fixture: the server never opens E2EE Review bytes on this route.
    await db.artifact.create({
      data: {
        id: reviewId,
        accountId: owner.id,
        header: randomBytes(32),
        body: randomBytes(32),
        dataEncryptionKey: randomBytes(32),
        reviewMetadata: {
          create: {
            subjectKind: 'comparison',
            sourceKind: 'direct',
            state: 'completed',
            currentRoundOrdinal: 1,
            startedAt: new Date(1),
            finishedAt: new Date(2),
          },
        },
      },
    });
    await withAuthenticatedTestApp(registerHttpRoutes, async (app) => {
      const post = (tail: string, payload: unknown) =>
        injectJson(app, {
          method: 'POST',
          url: `/v1/reviews/${reviewId}/${tail}`,
          headers: { 'x-test-user-id': owner.id },
          payload,
        });
      const requested = await post('reviewers', {
        roundOrdinal: 1,
        reviewers: [{ principal: { kind: 'account', accountId: owner.id }, required: true }],
      });
      expect(requested.statusCode).toBe(200);
      expect(
        (
          await post('verdicts', {
            roundOrdinal: 1,
            verdict: 'approve',
            content: {
              t: 'plain',
              v: {
                reviewId,
                roundOrdinal: 1,
                accountId: owner.id,
                revision: 1,
                body: 'Looks ready',
              },
            },
          })
        ).json(),
      ).toMatchObject({ error: 'review_verdict_encryption_mode_mismatch' });
      const request = await prepareReviewVerdictTransportInputV1({
        reviewId,
        roundOrdinal: 1,
        verdict: 'approve',
        body: 'Looks ready',
      }, {
        accountId: owner.id,
        state: ReviewHumanStateV1Schema.parse(requested.json()),
        seal: async () => ({ t: 'encrypted', c: 'sealed-prose' }),
      });
      const sealed = await post('verdicts', request);
      expect(sealed.statusCode).toBe(200);
      const submitted = ReviewHumanStateV1Schema.parse(sealed.json());
      expect(submitted.verdicts).toEqual([
        expect.objectContaining({
          accountId: owner.id,
          roundOrdinal: 1,
          revision: 1,
          content: { t: 'encrypted', c: 'sealed-prose' },
        }),
      ]);

      const changes = () => db.accountChange.findMany({ where: { kind: 'artifact', entityId: reviewId } });
      const submittedChanges = await changes();
      const replay = await post('verdicts', request);
      expect(replay.statusCode).toBe(200);
      expect(ReviewHumanStateV1Schema.parse(replay.json())).toEqual(submitted);
      expect(await changes()).toEqual(submittedChanges);

      const conflict = await post('verdicts', { ...request, content: { t: 'encrypted', c: 'different-sealed-prose' } });
      expect(conflict.statusCode).toBe(409);
      expect(ReviewHumanErrorV1Schema.parse(conflict.json())).toEqual({ error: 'review_verdict_revision_mismatch' });
      expect(await changes()).toEqual(submittedChanges);

      await inTx(tx => writeReviewRoundState(tx, {
        reviewId,
        actorAccountId: owner.id,
        metadata: { projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
          state: 'running', currentRoundOrdinal: 2, startedAt: 3, finishedAt: null },
      }));
      const nextRoundChanges = await changes();
      const pastRound = await post('verdicts', request);
      expect(pastRound.statusCode).toBe(400);
      expect(ReviewHumanErrorV1Schema.parse(pastRound.json())).toEqual({ error: 'review_round_not_admitted' });
      expect(await changes()).toEqual(nextRoundChanges);
      expect(await db.reviewVerdict.findMany({ where: { reviewId } })).toEqual([
        expect.objectContaining({ roundOrdinal: 1, verdict: 'approve', revision: 1, content: request.content }),
      ]);
    });
  });
});
