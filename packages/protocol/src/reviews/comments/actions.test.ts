import { describe, expect, it } from 'vitest';
import * as publicationActions from './actions.js';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../crypto/accountMlDsa65WireSizes.js';

import {
  buildReviewPublicationSummaryV1,
  createReviewCommentPrincipalSigningInputV1,
  REVIEW_COMMENT_ACTION_IDS_V1,
  REVIEW_COMMENT_PRINCIPAL_HEADER_V1,
  ReviewCommentActionIdV1Schema,
  ReviewCommentActionInputSchemasV1,
  ReviewCommentBulkTransitionRequestV1Schema,
  ReviewCommentBulkTransitionResponseV1Schema,
  ReviewCommentCreateResponseV1Schema,
  ReviewCommentListRequestV1Schema,
  ReviewCommentOperationErrorCodeV1Schema,
  ReviewCommentPrincipalHeaderV1Schema,
  ReviewCommentPublicationTargetV1Schema,
  reviewCommentPublicationTargetMatchesV1,
  serializeReviewPublicationSummaryForForgeV1,
  stringifyReviewCommentPrincipalCanonicalJsonV1,
} from './actions.js';
import { getActionSpec } from '../../actions/actionSpecs.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import Ajv from 'ajv';

describe('review comment operation contracts', () => {
  it('states the exact range of a new-commits review even when no reviewer supplied a score', () => {
    const range = { kind: 'revisionRange' as const, baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) };
    const input = { verdict: { kind: 'comment' as const, body: 'Checked the latest changes.' },
      headRevision: range.headOid, findings: [], range };
    const summary = buildReviewPublicationSummaryV1(input);
    expect(serializeReviewPublicationSummaryForForgeV1(summary)).toContain(`Review range: ${range.baseOid}..${range.headOid}`);
    const scored = buildReviewPublicationSummaryV1({ ...input,
      quality: { aggregation: 'lowest', score: 2, reviewers: [{ displayName: 'Codex', score: 2 }] } });
    expect(scored.bodyMarkdown).toContain('Range quality: 2/5');
  });

  it('omits private review destinations unless publication supplies a shareable application base', () => {
    const input = {
      verdict: { kind: 'requestChanges' as const, body: 'Please fix the finding.' },
      headRevision: '4f2c1a9',
      reviewId: 'private/review',
      findings: [{ title: 'Fix this', severity: 'blocker' as const, happierCommentId: 'thread 1' }],
    };
    expect(serializeReviewPublicationSummaryForForgeV1(buildReviewPublicationSummaryV1(input)))
      .not.toMatch(/Open in Happier|Fix in Happier|\/artifacts\//);
    const publicSummary = buildReviewPublicationSummaryV1({ ...input, shareableBaseUrl: 'https://reviews.example.test/client/' });
    expect(publicSummary.footerMarkdown).toContain('https://reviews.example.test/client/artifacts/private%2Freview?thread=thread%201');
  });

  it('indexes canonical publication markers once and counts matching rows rather than occurrences', () => {
    const marker = publicationActions.formatReviewCommentPublicationMarkerV1('entry', 'E'.repeat(43));
    const verdict = publicationActions.formatReviewCommentPublicationMarkerV1('verdict', 'V'.repeat(43));
    const rows = [
      { externalRef: '1', body: `${marker}\n${marker}\n${verdict}` },
      { externalRef: '2', body: verdict },
    ];
    expect(publicationActions).toHaveProperty('indexReviewCommentPublicationMarkersV1');
    const match = publicationActions.indexReviewCommentPublicationMarkersV1(rows, row => row.externalRef);
    for (const exact of [marker, verdict, publicationActions.formatReviewCommentPublicationMarkerV1('entry', 'X'.repeat(43))]) {
      expect(match(exact)).toEqual(publicationActions.matchReviewCommentPublicationMarkerV1(rows, exact));
    }
  });

  it('formats one verdict summary as Markdown and a separate Walkthrough from the selected Review evidence', () => {
    const reviewers = [{ displayName: 'Claude', score: 2 }, { displayName: 'Codex', score: 5 }];
    const summary = buildReviewPublicationSummaryV1({
      verdict: { kind: 'requestChanges', body: 'Please address the timeout.' },
      headRevision: '4f2c1a9',
      findings: [
        { title: 'Timeout can overflow', severity: 'blocker', happierCommentId: 'finding-7', href: 'https://forge.test/pull/1#thread-7' },
        { title: 'Prefer consistent spelling', severity: 'nit' },
      ],
      walkthrough: [{ title: 'Back off', explanationMarkdown: 'Retries wait longer. Later attempts also use jitter.' }],
      quality: { aggregation: 'median', score: 3.5, reviewers },
      reviewId: 'review-1',
      shareableBaseUrl: 'https://reviews.example.test/',
    });
    expect(summary).toEqual({
      headingMarkdown: '**Request changes · 2 findings**',
      headRevision: '4f2c1a9',
      bodyMarkdown: [
        'Please address the timeout.',
        '**Blockers**\n- [Timeout can overflow](https://forge.test/pull/1#thread-7)',
        '1 nit',
        'Quality: 3/5 (median of 2). Reviewer scores: Claude 2, Codex 5.',
      ].join('\n\n'),
      walkthrough: { title: 'Walkthrough · 1 stop', markdown: '- **Back off.** Retries wait longer.' },
      footerMarkdown: [
        '[Open in Happier](https://reviews.example.test/artifacts/review-1) · [Fix in Happier](https://reviews.example.test/artifacts/review-1?thread=finding-7)',
        'Reviewed with Happier',
      ].join('\n\n'),
    });
    expect(serializeReviewPublicationSummaryForForgeV1(summary)).toBe(`**Request changes · 2 findings**

Head: 4f2c1a9

Please address the timeout.

**Blockers**
- [Timeout can overflow](https://forge.test/pull/1#thread-7)

1 nit

Quality: 3/5 (median of 2). Reviewer scores: Claude 2, Codex 5.

<details>
<summary>Walkthrough · 1 stop</summary>

- **Back off.** Retries wait longer.

</details>

[Open in Happier](https://reviews.example.test/artifacts/review-1) · [Fix in Happier](https://reviews.example.test/artifacts/review-1?thread=finding-7)

Reviewed with Happier`);
  });

  it('leaves the count out of the headline when the review holds no new finding', () => {
    expect(buildReviewPublicationSummaryV1({ verdict: { kind: 'comment', body: 'Round 3.' }, headRevision: '4f2c1a9', findings: [] })
      .headingMarkdown).toBe('**Comment**');
  });

  it('names the aggregation only when several reviewers scored the round', () => {
    const summary = (reviewers: readonly { displayName: string; score: number }[]) => buildReviewPublicationSummaryV1({
      verdict: { kind: 'comment', body: 'Looks fine.' }, headRevision: '4f2c1a9', findings: [],
      quality: { aggregation: 'lowest', score: 2, reviewers },
    }).bodyMarkdown;
    expect(summary([{ displayName: 'Luna', score: 2 }])).toContain('Quality: 2/5. Reviewer scores: Luna 2.');
    expect(summary([{ displayName: 'Luna', score: 2 }, { displayName: 'Codex', score: 4 }]))
      .toContain('Quality: 2/5 (lowest of 2). Reviewer scores: Luna 2, Codex 4.');
  });

  it('accepts an explicit selected finding set, including an empty selection', () => {
    expect(ReviewCommentListRequestV1Schema.parse({ reviewId: 'review', commentIds: [] }).commentIds).toEqual([]);
    expect(ReviewCommentListRequestV1Schema.parse({ reviewId: 'review', commentIds: ['selected'] }).commentIds).toEqual(['selected']);
  });
  it('matches native publication targets by the exact service without accepting account or credential drift', () => {
    const nativeService = { pluginId: 'happier.scm.forge.github', localId: 'github-account' };
    const entryRef = { sourceId: 'happier.scm.forge.github/triage', kindId: 'pull-request', collisionScope: 'github:17', entryId: '42' };
    const target = { providerId: 'github', nativeService, entryRef, subtarget: null };
    expect(ReviewCommentPublicationTargetV1Schema.parse(target)).toEqual(target);
    const expected = { providerId: 'github', nativeService, sourceId: entryRef.sourceId, localRef: entryRef, subtarget: null };
    expect(reviewCommentPublicationTargetMatchesV1(target, expected)).toBe(true);
    expect(reviewCommentPublicationTargetMatchesV1(target, { ...expected, nativeService: { ...nativeService, localId: 'other' } })).toBe(false);
    expect(reviewCommentPublicationTargetMatchesV1(target, { providerId: 'github', configuredAccountId: 'native', sourceId: entryRef.sourceId, localRef: entryRef, subtarget: null })).toBe(false);
    for (const extra of [{ configuredAccountId: 'native' }, { token: 'secret' }, { nativeService: { ...nativeService, token: 'secret' } }]) {
      expect(ReviewCommentPublicationTargetV1Schema.safeParse({ ...target, ...extra }).success).toBe(false);
    }
  });

  it('advertises the optional taxonomy filter without refusing a session-only list', () => {
    const schema = zodSchemaToJsonSchemaObject(ReviewCommentListRequestV1Schema, { target: 'draft-7' });
    const validate = new Ajv({ strict: false }).compile(schema);
    expect(validate({ sessionId: 'origin' }), JSON.stringify(validate.errors)).toBe(true);
    for (const taxonomyIds of ['correctness', ['correctness']]) {
      expect(ReviewCommentListRequestV1Schema.parse({ sessionId: 'origin', taxonomyIds }).taxonomyIds).toEqual(['correctness']);
    }
  });
  it('exposes scoped review reads and CAS moderation to agents and MCP', () => {
    for (const actionId of ['reviews.comments.create', 'reviews.comments.list', 'reviews.comments.transition', 'reviews.comments.setDisposition'] as const) {
      const spec = getActionSpec(actionId);
      expect(spec.surfaces.agent).toBe(true);
      expect(spec.surfaces.mcp).toBe(true);
      expect(spec.bindings?.mcpToolName).toBe(actionId.replaceAll('.', '_'));
    }
    const transition = {
      commentId: 'comment-1', projectId: 'project-1', toState: 'dismissed', reason: 'Evidence disproves this finding.',
      expectedState: 'open', expectedServerRevision: 3, clientMutationId: 'stable-mutation-1',
    };
    expect(ReviewCommentActionInputSchemasV1['reviews.comments.transition'].safeParse(transition).success).toBe(true);
    const { expectedState: _state, ...missingState } = transition;
    const { expectedServerRevision: _revision, ...missingRevision } = transition;
    const { clientMutationId: _mutation, ...missingMutation } = transition;
    for (const input of [missingState, missingRevision, missingMutation]) {
      expect(ReviewCommentActionInputSchemasV1['reviews.comments.transition'].safeParse(input).success).toBe(false);
    }
  });

  it('bounds create mutation identity to the cross-provider storage contract', () => {
    const base = {
      projectId: 'project-1',
      anchor: { kind: 'file' as const, filePath: 'src/example.ts' },
      snapshot: {
        kind: 'binary' as const,
        sizeBytes: 1,
        sha256: 'hash',
        source: 'workingTree' as const,
        capturedAt: 1,
      },
      body: 'Review body',
    };

    expect(ReviewCommentActionInputSchemasV1['reviews.comments.create'].safeParse({
      ...base,
      clientMutationId: 'm'.repeat(191),
    }).success).toBe(true);
    expect(ReviewCommentActionInputSchemasV1['reviews.comments.create'].safeParse({
      ...base,
      clientMutationId: 'm'.repeat(192),
    }).success).toBe(false);
  });

  it('publishes a truthful create replay flag and stable idempotency conflict code', () => {
    expect(ReviewCommentCreateResponseV1Schema.shape.replayed.parse(true)).toBe(true);
    expect(ReviewCommentOperationErrorCodeV1Schema.parse('review_comment_idempotency_conflict'))
      .toBe('review_comment_idempotency_conflict');
  });

  it('publishes stable action ids without registering a parallel review-engine family', () => {
    expect(REVIEW_COMMENT_ACTION_IDS_V1).toEqual([
      'reviews.comments.create',
      'reviews.comments.list',
      'reviews.comments.get',
      'reviews.comments.transition',
      'reviews.comments.edit',
      'reviews.comments.reply',
      'reviews.comments.redact',
      'reviews.comments.setDisposition',
      'reviews.comments.attachEvidence',
      'reviews.comments.bulkTransition',
      'reviews.comments.claimPublicationDispatch',
    ]);

    for (const actionId of REVIEW_COMMENT_ACTION_IDS_V1) {
      expect(ReviewCommentActionIdV1Schema.parse(actionId)).toBe(actionId);
    }
  });

  it('filters comment lists by workspace project session run history author file folder severity and taxonomy targets', () => {
    const parsed = ReviewCommentListRequestV1Schema.parse({
      workspaceId: 'workspace-1',
      projectId: 'project-1',
      sessionId: 'session-1',
      runId: 'run-1',
      states: ['proposed', 'open'],
      authorKind: 'plugin',
      authorId: 'review-coderabbit',
      engineId: 'review-coderabbit',
      filePath: 'src/index.ts',
      folderPath: 'src/security',
      severity: 'critical',
      taxonomyIds: ['security.open_redirect', 'cwe.601'],
      includeHistory: true,
      cursor: 'cursor-1',
      limit: 100,
    });

    expect(parsed.sessionId).toBe('session-1');
    expect(parsed.folderPath).toBe('src/security');
    expect(parsed.severity).toBe('critical');
    expect(parsed.taxonomyIds).toEqual(['security.open_redirect', 'cwe.601']);
    expect(parsed.states).toEqual(['proposed', 'open']);
    expect(parsed.limit).toBe(100);
  });

  it('publishes the host-stamped review-comment principal header contract', () => {
    expect(REVIEW_COMMENT_PRINCIPAL_HEADER_V1).toBe('x-happier-review-comment-principal');

    expect(ReviewCommentPrincipalHeaderV1Schema.parse({
      actor: { kind: 'plugin', pluginId: 'review-coderabbit' },
    })).toEqual({
      actor: { kind: 'plugin', pluginId: 'review-coderabbit' },
    });
  });

  it('binds the exact Workflow invocation Session scope into its signed principal', () => {
    const principal = { actor: { kind: 'workflow' as const, runId: '11111111-1111-4111-8111-111111111111' },
      workflowScope: { actionRequestId: '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/0',
        invocationId: '22222222-2222-4222-8222-222222222222', sessions: [{ serverId: 'home', sessionId: 'review-target' }] } };
    expect(ReviewCommentPrincipalHeaderV1Schema.safeParse(principal).success).toBe(true);
    const proof = { v: 1 as const, alg: 'ml-dsa-65-machine-installation-v1' as const, machineId: 'machine-1',
      installationId: 'installation-1', issuedAt: 1, nonce: 'nonce', method: 'GET' as const,
      path: '/v1/reviews/comments', bodySha256Base64Url: 'body-hash' };
    const signed = createReviewCommentPrincipalSigningInputV1({ ...principal, proof });
    const substituted = createReviewCommentPrincipalSigningInputV1({ ...principal, proof,
      workflowScope: { ...principal.workflowScope, sessions: [{ serverId: 'home', sessionId: 'sibling-target' }] } });
    expect(signed).not.toEqual(substituted);
    expect(ReviewCommentPrincipalHeaderV1Schema.safeParse({ ...principal,
      actor: { kind: 'agent', agentId: 'codex', sessionId: 'origin' } }).success).toBe(false);
  });

  it('admits only the current computer signature and no client-claimed grants', () => {
    const header = {
      actor: { kind: 'plugin', pluginId: 'review-coderabbit' },
      proof: {
        v: 1,
        alg: 'ml-dsa-65-machine-installation-v1',
        machineId: 'machine-1',
        installationId: 'installation-1',
        issuedAt: 1710000000000,
        nonce: 'nonce-1',
        method: 'POST',
        path: '/v1/reviews/comments',
        bodySha256Base64Url: 'body-hash-1',
        signatureBase64Url: Buffer.alloc(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, 1).toString('base64url'),
      },
    };
    const accepts = (value: unknown) => ReviewCommentPrincipalHeaderV1Schema.safeParse(value).success;
    expect(accepts(header)).toBe(true);
    expect(accepts({ ...header, grants: ['reviews.comments.write.direct'] })).toBe(false);
    expect(accepts({ ...header, proof: { ...header.proof, alg: 'ed25519-machine-installation-v1' } })).toBe(false);
    expect(accepts({ ...header, proof: { ...header.proof, signatureBase64Url: Buffer.alloc(64, 1).toString('base64url') } })).toBe(false);
  });

  it('builds stable plugin principal signing input from actor and request-bound proof metadata only', () => {
    const input = new TextDecoder().decode(createReviewCommentPrincipalSigningInputV1({
      actor: { kind: 'plugin', pluginId: 'review-coderabbit' },
      proof: {
        v: 1,
        alg: 'ml-dsa-65-machine-installation-v1',
        machineId: 'machine-1',
        installationId: 'installation-1',
        issuedAt: 1710000000000,
        nonce: 'nonce-1',
        method: 'POST',
        path: '/v1/reviews/comments',
        bodySha256Base64Url: 'body-hash-1',
      },
    }));

    expect(input).toBe(
      'happier.reviewCommentPrincipal.v1\u0000{"actor":{"kind":"plugin","pluginId":"review-coderabbit"},"proof":{"alg":"ml-dsa-65-machine-installation-v1","bodySha256Base64Url":"body-hash-1","installationId":"installation-1","issuedAt":1710000000000,"machineId":"machine-1","method":"POST","nonce":"nonce-1","path":"/v1/reviews/comments","v":1}}',
    );
  });

  it('binds exact execution-run current intent into the machine-signed principal', () => {
    const currentIntent = {
      v: 1 as const,
      kind: 'review_findings_materialization' as const,
      actionId: 'reviews.comments.create' as const,
      effectBodySha256Base64Url: 'b'.repeat(43),
      sessionId: 'session-1',
      runId: 'run-1',
      callId: 'call-1',
      agentId: 'claude',
      projectId: 'project-1',
    };
    const parsed = ReviewCommentPrincipalHeaderV1Schema.parse({
      actor: { kind: 'agent', agentId: 'claude', sessionId: 'session-1' },
      currentIntent,
    });

    expect(parsed.currentIntent).toEqual(currentIntent);
    const input = new TextDecoder().decode(createReviewCommentPrincipalSigningInputV1({
      actor: parsed.actor,
      currentIntent: parsed.currentIntent,
      proof: {
        v: 1,
        alg: 'ml-dsa-65-machine-installation-v1',
        machineId: 'machine-1',
        installationId: 'installation-1',
        issuedAt: 1710000000000,
        nonce: 'nonce-1',
        method: 'POST',
        path: '/v1/reviews/comments',
        bodySha256Base64Url: currentIntent.effectBodySha256Base64Url,
      },
    }));
    expect(input).toContain(`\"currentIntent\":${stringifyReviewCommentPrincipalCanonicalJsonV1(currentIntent)}`);
    expect(() => ReviewCommentPrincipalHeaderV1Schema.parse({
      actor: parsed.actor,
      currentIntent: { ...currentIntent, extraAuthority: true },
    })).toThrow();
    expect(() => ReviewCommentPrincipalHeaderV1Schema.parse({
      actor: parsed.actor,
      currentIntent: { ...currentIntent, occurrenceId: 'process-local' },
    })).toThrow();
  });

  it('canonicalizes principal request bodies with stable object key ordering', () => {
    expect(stringifyReviewCommentPrincipalCanonicalJsonV1({
      z: [{ b: 2, a: 1 }],
      a: 'first',
      omitted: undefined,
    })).toBe('{"a":"first","z":[{"a":1,"b":2}]}');
  });

  it('requires explicit evidence for bulk resolution and exposes stable error codes', () => {
    const parsed = ReviewCommentBulkTransitionRequestV1Schema.parse({
      projectId: 'project-1',
      commentIds: ['comment-1'],
      toState: 'resolved',
      expectedState: 'open',
      expectedServerRevisions: { 'comment-1': 1 },
      evidence: [{ kind: 'reasoning', message: 'Fixed by follow-up commit.' }],
      bulkActionId: 'bulk-1',
      clientMutationId: 'mutation-1',
    });
    expect(parsed.toState).toBe('resolved');
    expect(parsed.expectedState).toBe('open');
    expect(parsed.bulkActionId).toBe('bulk-1');

    const { evidence: _evidence, reason: _reason, ...withoutRationale } = parsed;
    expect(ReviewCommentBulkTransitionRequestV1Schema.safeParse(withoutRationale)).toMatchObject({
      success: false,
      error: { issues: [{ code: 'custom', path: ['evidence'] }] },
    });

    const response = ReviewCommentBulkTransitionResponseV1Schema.parse({
      bulkActionId: 'bulk-1',
      updated: [],
      failed: [{
        commentId: 'comment-stale',
        errorCode: 'review_comment_conflict',
        error: 'Review comment state did not match expectedState',
      }],
    });
    expect(response.failed).toEqual([{
      commentId: 'comment-stale',
      errorCode: 'review_comment_conflict',
      error: 'Review comment state did not match expectedState',
    }]);

    expect(ReviewCommentOperationErrorCodeV1Schema.parse('review_comment_encryption_mode_mismatch'))
      .toBe('review_comment_encryption_mode_mismatch');
    expect(ReviewCommentOperationErrorCodeV1Schema.parse('review_comment_already_redacted'))
      .toBe('review_comment_already_redacted');
  });

  it('registers every review comment action as a canonical ActionSpec entry', () => {
    for (const actionId of REVIEW_COMMENT_ACTION_IDS_V1) {
      const spec = getActionSpec(actionId);
      expect(spec.id).toBe(actionId);
      expect(spec.bindings?.rpcMethod).toBe(actionId);
      expect(spec.surfaces.rpc).toBe(true);
    }
  });
});
