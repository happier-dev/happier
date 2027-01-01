import { describe, expect, it } from 'vitest';

import type { AccountScopedCryptoMaterial } from '../../crypto/accountScopedCipher.js';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import {
  createReviewCommentLinkedIssueIdV1,
  formatReviewCommentActorDispositionKey,
  readReviewFindingChecksV1,
  REVIEW_FINDING_CHECKS_EXTENSION_V1,
  REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1,
  type ReviewCommentEventV1,
  type ReviewCommentV1,
} from './v1.js';
import {
  bindReviewCommentEventSensitiveEnvelopeV1,
  buildReviewCommentEventRequestBindingV1,
  buildReviewCommentMutationEventEnvelopeV1,
  classifyReviewCommentEventSensitiveMigrationLayoutV1,
  openReviewCommentSensitiveMigrationSourceV1,
  openReviewCommentSensitiveEnvelopeV1,
  openReviewCommentEventSensitiveEnvelopeV1,
  openStoredReviewCommentV1,
  ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema,
  ReviewCommentSensitiveMigrationSourceV1Schema,
  ReviewCommentSensitivePayloadV1Schema,
  sealReviewCommentSensitiveEnvelopeV1,
  sealReviewCommentEventSensitiveEnvelopeV1,
  splitReviewCommentV1,
} from './content.js';

const MATERIAL: AccountScopedCryptoMaterial = {
  type: 'dataKey',
  machineKey: new Uint8Array(32).fill(7),
};

const OTHER_MATERIAL: AccountScopedCryptoMaterial = {
  type: 'dataKey',
  machineKey: new Uint8Array(32).fill(8),
};

describe('canonical confidential structural indexes', () => {
  it('seals and opens Review Comment content using the admitted Account root', () => {
    const root = { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(8) };
    const original = comment();
    const split = splitReviewCommentV1(original);
    const envelope = sealReviewCommentSensitiveEnvelopeV1({
      ...split, mode: 'e2ee', material: root, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      randomBytes: length => new Uint8Array(length).fill(3),
    });
    expect(openReviewCommentSensitiveEnvelopeV1({ structural: split.structural, envelope, mode: 'e2ee', material: root }))
      .toEqual({ status: 'available', comment: original });
  });
  it('preserves both full and short test evidence when reopening a reply', () => {
    const short = { kind: 'test' as const, testResultRef: 'smoke', status: 'passed' as const };
    const full = { ...short, testResultRef: 'saved-filter', summary: 'Reloaded the saved filter',
      expected: 'Saved filter', observed: 'All statuses',
      picture: { mediaId: 'private-capture', mediaKind: 'image' as const, width: 800, height: 600, sizeBytes: 37,
        file: { sessionId: 'test-session', storage: 'session' as const, path: 'media/private-browser-picture.png',
          sha256: 'a'.repeat(64), mimeType: 'image/png' } } };
    const reply = comment({ parentCommentId: 'parent-1', threadId: 'parent-1', evidence: [full, short] });
    const { structural, sensitive } = splitReviewCommentV1(reply);
    const envelope = sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive, mode: 'plain' });
    expect(openReviewCommentSensitiveEnvelopeV1({ structural, envelope, mode: 'plain' }))
      .toMatchObject({ status: 'available', comment: { evidence: [full, short] } });
  });
  it('refuses mismatched anchor kind, edit history, transition history and tombstone before disclosure', () => {
    const split = splitReviewCommentV1(comment({ edits: [{ editId: 'edit', editedAt: 1, editedBy: comment().author,
      previousBody: 'Before', nextBody: 'After' }], tombstone: { deletedAt: 1, deletedBy: comment().author, redacted: true } }));
    const envelope = sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'plain' });
    const variants = [
      { ...split.structural, anchorIndex: { kind: 'file' as const } },
      { ...split.structural, editHistory: [] },
      { ...split.structural, editHistory: split.structural.editHistory.map(item => ({ ...item, editId: 'unbound-edit' })) },
      { ...split.structural, editHistory: split.structural.editHistory.map(item => ({ ...item, editedAt: item.editedAt + 1 })) },
      { ...split.structural, editHistory: split.structural.editHistory.map(item => ({ ...item, editedBy: { kind: 'user' as const, userId: 'another' } })) },
      { ...split.structural, transitionHistory: [] },
      { ...split.structural, transitionHistory: split.structural.transitionHistory.map(item => ({ ...item, transitionedAt: item.transitionedAt + 1 })) },
      { ...split.structural, transitionHistory: split.structural.transitionHistory.map(item => ({ ...item, transitionedBy: { kind: 'user' as const, userId: 'another' } })) },
      { ...split.structural, transitionHistory: split.structural.transitionHistory.map(item => ({ ...item, toState: 'dismissed' as const })) },
      { ...split.structural, tombstone: undefined },
      { ...split.structural, tombstone: { deletedAt: 1, deletedBy: { kind: 'user' as const, userId: 'another' }, redacted: true } },
    ];
    for (const structural of variants) {
      expect(openReviewCommentSensitiveEnvelopeV1({ structural, envelope, mode: 'plain' }))
        .toMatchObject({ status: 'locked', reason: 'content_binding_mismatch' });
    }
  });
  it.each(['plain', 'e2ee'] as const)('retains the complete typed finding in sealed %s content without a recursive comment reference', mode => {
    const finding = { id: 'finding-1', title: 'Unsafe input', summary: 'Input reaches the query',
      severity: 'high' as const, category: 'security' as const, filePath: 'src/private.ts', startLine: 3,
      whyItMatters: 'A caller can change the query', evidence: 'query(input)', suggestion: 'Bind the input',
      patch: '- query(input)\n+ query({ value: input })', confidence: 0.9,
      scopeAttribution: 'pre_existing' as const, extensions: { 'acme.reviewer': { evidence: 'Private evidence' } } };
    const withBackref = { ...finding, comment: { id: 'previous-comment', state: 'open', serverRevision: 1, projectId: 'project-1' } };
    const split = splitReviewCommentV1({ ...comment(), finding: withBackref });
    expect(split.structural).not.toHaveProperty('finding');
    const envelope = sealReviewCommentSensitiveEnvelopeV1({ ...split, ...(mode === 'plain' ? { mode } : { mode, material: MATERIAL,
      writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), randomBytes: (size: number) => new Uint8Array(size).fill(2) }) });
    const opened = openReviewCommentSensitiveEnvelopeV1({ structural: split.structural, envelope, mode,
      ...(mode === 'e2ee' ? { material: MATERIAL } : {}) });
    expect(opened).toMatchObject({ status: 'available', comment: { finding } });
    if (opened.status === 'available') expect(opened.comment.finding).not.toHaveProperty('comment');
  });
  it('retains host finding attribution and plugin evidence only inside sealed content', () => {
    const finding = { ...comment(), scopeAttribution: 'pre_existing' as const,
      extensions: { 'acme.reviewer': { evidence: 'Private plugin evidence' } } };
    const split = splitReviewCommentV1(finding);
    expect(split.structural).not.toHaveProperty('scopeAttribution');
    expect(split.structural).not.toHaveProperty('extensions');
    const envelope = sealReviewCommentSensitiveEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ...split, mode: 'e2ee', material: MATERIAL,
      randomBytes: size => new Uint8Array(size).fill(2) });
    const opened = openReviewCommentSensitiveEnvelopeV1({ structural: split.structural, envelope, mode: 'e2ee', material: MATERIAL });
    expect(opened).toMatchObject({ status: 'available', comment: { scopeAttribution: finding.scopeAttribution, extensions: finding.extensions } });
  });
  it('omits private check evidence when reopening a finding redacted by an older computer', () => {
    const picture = { mediaId: 'private-capture', mediaKind: 'image', width: 800, height: 600, sizeBytes: 37,
      file: { sessionId: 'try-it-session', storage: 'session', path: 'media/private-browser-picture.png',
        sha256: 'a'.repeat(64), mimeType: 'image/png' } };
    const evidence = { kind: 'test', testResultRef: 'Reload the saved filter', status: 'failed',
      summary: 'Reload the saved filter', expected: 'Saved filter', observed: 'All statuses', picture };
    const check = { kind: 'tried', evidence };
    const checker = { kind: 'workflow' as const, runId: 'verifier', executionRunId: 'checker-run' };
    const checkerKey = formatReviewCommentActorDispositionKey(checker);
    const unrelated = { 'acme.reviewer': { retained: true } };
    const original = comment({ projectId: undefined, reviewId: 'review-1', bodyVersion: 1,
      dispositions: { [checkerKey]: 'suggest_fix' }, dispositionNotes: { [checkerKey]: { reason: 'Confirm the reset', by: checker, at: 1_003 } },
      extensions: { ...unrelated,
        [REVIEW_FINDING_CHECKS_EXTENSION_V1]: { [checkerKey]: { at: 1_003, bodyVersion: 1, check, roundOrdinal: 1 } },
        [REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1]: { bodyVersion: 1, roundOrdinal: 1, evidence },
      } });
    const reopen = (value: ReviewCommentV1) => {
      const split = splitReviewCommentV1(value);
      const sensitiveEnvelope = sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'e2ee', material: MATERIAL,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        randomBytes: size => new Uint8Array(size).fill(2) });
      const opened = openStoredReviewCommentV1({ stored: { v: 1, structural: split.structural, sensitiveEnvelope }, mode: 'e2ee', material: MATERIAL });
      if (opened.status !== 'available') throw new Error(opened.reason);
      return opened.comment;
    };
    expect(readReviewFindingChecksV1(reopen(original))).toMatchObject([{ by: checker, check }, { source: 'reviewer', check }]);

    // Earlier writers kept unknown extensions and the body version during redaction.
    const redacted = reopen({ ...original, body: '', flags: { redacted: true }, dispositions: {}, dispositionNotes: undefined,
      serverRevision: original.serverRevision + 1, updatedAt: 1_004, tombstone: { deletedAt: 1_004, deletedBy: original.author, redacted: true } });
    expect(redacted.extensions).toEqual(unrelated);
    expect(readReviewFindingChecksV1(redacted)).toEqual([]);
  });
  it('keeps raw paths and message hashes within sensitive content', () => {
    const split = splitReviewCommentV1(comment());
    expect(split.structural.anchorIndex).toEqual({ kind: 'line' });
    expect(split.structural.fingerprintIndex).toBeUndefined();
    expect(split.sensitive.anchor).toMatchObject({ filePath: 'src/private.ts' });
  });
  it('verifies retained optional indexes before opening canonical content', () => {
    const split = splitReviewCommentV1(comment());
    const structural = { ...split.structural,
      anchorIndex: { ...split.structural.anchorIndex, filePath: 'src/private.ts' },
      fingerprintIndex: { normalizedMessageHash: 'dedupe-hash' } };
    const envelope = sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive: split.sensitive, mode: 'plain' });
    expect(openReviewCommentSensitiveEnvelopeV1({ structural, envelope, mode: 'plain' }).status).toBe('available');
    const changedPath = { ...structural, anchorIndex: { ...structural.anchorIndex, filePath: 'other.ts' } };
    const changedHash = { ...structural, fingerprintIndex: { normalizedMessageHash: 'other' } };
    expect(openReviewCommentSensitiveEnvelopeV1({ structural: changedPath, envelope, mode: 'plain' }).status).not.toBe('available');
    expect(openReviewCommentSensitiveEnvelopeV1({ structural: changedHash, envelope, mode: 'plain' }).status).not.toBe('available');
  });
});

function comment(overrides: Partial<ReviewCommentV1> = {}): ReviewCommentV1 {
  return {
    v: 1,
    id: 'comment-1',
    accountId: 'account-1',
    projectId: 'project-1',
    workspaceId: 'workspace-1',
    sessionId: 'session-1',
    anchor: {
      kind: 'line',
      filePath: 'src/private.ts',
      line: 14,
      side: 'after',
    },
    snapshot: {
      kind: 'text',
      selectedLines: ['const secret = true;'],
      beforeContext: ['function run() {'],
      afterContext: ['}'],
      selectedLinesHash: 'selected-hash',
      contextWindowHash: 'context-hash',
      capturedAt: 1_000,
      fileLength: 3,
      source: 'workingTree',
      isUncommitted: true,
      isUntracked: false,
      truncated: false,
      hasBidiControls: false,
      likelyMinified: false,
    },
    body: 'Please avoid exposing this value.',
    bodyVersion: 1,
    edits: [],
    author: { kind: 'user', userId: 'user-1' },
    state: 'open',
    flags: {},
    dispositions: {},
    threadId: 'comment-1',
    evidence: [{ kind: 'reasoning', message: 'Repository-private rationale' }],
    transitions: [{
      transitionId: 'transition-1',
      toState: 'open',
      transitionedAt: 1_001,
      transitionedBy: { kind: 'user', userId: 'user-1' },
      reason: 'Needs attention',
      serverRevision: 1,
    }],
    fingerprint: {
      normalizedMessageHash: 'dedupe-hash',
      ruleId: 'private-rule',
    },
    linkedRefs: [{
      kind: 'issue',
      id: createReviewCommentLinkedIssueIdV1({
        source: { pluginId: 'happier.scm.github', localId: 'github' },
        kindId: 'issue',
        collisionScope: 'github:example/repository',
        entryId: '42',
      }),
      url: 'https://github.com/example/repository/issues/42',
    }],
    suggestedFix: {
      kind: 'replacement',
      replacementText: 'const secret = false;',
    },
    metadata: {
      severity: 'error',
      taxonomyIds: ['security.secret'],
      tags: ['private'],
    },
    createdAt: 1_001,
    updatedAt: 1_001,
    serverRevision: 1,
    ...overrides,
  };
}

function event(overrides: Partial<ReviewCommentEventV1> = {}): ReviewCommentEventV1 {
  return {
    eventId: 'event-1',
    commentId: 'comment-1',
    accountId: 'account-1',
    projectId: 'project-1',
    eventKind: 'edited',
    actor: { kind: 'user', userId: 'user-1' },
    createdAt: 2_000,
    serverRevision: 2,
    authorDeviceId: 'device-1',
    clientLamport: 3,
    event: {
      clientMutationId: 'mutation-1',
      reason: 'Repository-private edit reason',
    },
    ...overrides,
  };
}

describe('workspace-scoped Review Comment encryption binding', () => {
  it('round trips a no-Project finding and refuses disclosure under another workspace', () => {
    const source = comment({
      projectId: undefined,
      workspace: { machineId: 'machine-1', path: '/repo' },
      findingIdentity: 'a'.repeat(64),
      findingSeverity: 'high',
      flags: { disputed: true },
    });
    const split = splitReviewCommentV1(source);
    const envelope = sealReviewCommentSensitiveEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      structural: split.structural,
      sensitive: split.sensitive,
      mode: 'e2ee',
      material: MATERIAL,
      randomBytes: (length) => new Uint8Array(length).fill(3),
    });
    expect(openStoredReviewCommentV1({
      stored: { v: 1, structural: split.structural, sensitiveEnvelope: envelope },
      mode: 'e2ee',
      material: MATERIAL,
    })).toMatchObject({ status: 'available', comment: {
      workspace: source.workspace,
      findingIdentity: source.findingIdentity,
      findingSeverity: 'high',
      flags: { disputed: true },
    } });
    expect(openStoredReviewCommentV1({
      stored: { v: 1, structural: { ...split.structural, workspace: { machineId: 'machine-2', path: '/repo' } }, sensitiveEnvelope: envelope },
      mode: 'e2ee',
      material: MATERIAL,
    })).toMatchObject({ status: 'locked', reason: 'content_binding_mismatch' });
    expect(() => buildReviewCommentMutationEventEnvelopeV1({
      accountId: 'account-1', actor: source.author, actionId: 'reviews.comments.transition', mode: 'plain',
      input: { workspace: source.workspace, commentId: source.id, expectedServerRevision: 1, expectedState: 'open', toState: 'pending_review', reason: 'Raised again', clientMutationId: 'workspace-re-raise' },
    })).not.toThrow();
  });
});

describe('Review Comment structural/sensitive content', () => {
  it.each(['plain', 'e2ee'] as const)('drops additive stored sensitive payload fields without weakening binding or known fields (%s)', (mode) => {
    const source = comment();
    const split = splitReviewCommentV1(source);
    const sealed = sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'plain' });
    if (sealed.t !== 'plain') throw new Error('Expected plain fixture');
    const payload = ReviewCommentSensitivePayloadV1Schema.parse(sealed.v);
    const extended = { ...payload, future: true, content: { ...payload.content, future: true,
      anchor: { ...payload.content.anchor, future: true } } };
    const envelope = mode === 'plain' ? { t: 'plain' as const, v: extended }
      : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'review_comment_sensitive', material: MATERIAL, payload: extended,
        randomBytes: (length) => new Uint8Array(length).fill(14) }) };
    expect(openReviewCommentSensitiveEnvelopeV1({ structural: split.structural, envelope, mode, material: mode === 'e2ee' ? MATERIAL : undefined }))
      .toEqual({ status: 'available', comment: source });
    expect(() => ReviewCommentSensitivePayloadV1Schema.parse(extended)).toThrow();
    expect(openReviewCommentSensitiveEnvelopeV1({ structural: { ...split.structural, id: 'different' }, envelope, mode, material: MATERIAL }))
      .toMatchObject({ status: 'locked', reason: 'content_binding_mismatch' });
    expect(openReviewCommentSensitiveEnvelopeV1({ structural: split.structural, envelope: { t: 'plain', v: {
      ...extended, content: { ...extended.content, anchor: { ...extended.content.anchor, kind: 'invalid' } },
    } }, mode: 'plain' })).toMatchObject({ status: 'locked', reason: 'content_unreadable' });
  });
  it('parses a provenance-scoped legacy split migration source without pretending it is one ciphertext', () => {
    const source = comment();
    expect(ReviewCommentSensitiveMigrationSourceV1Schema.parse({
      v: 1,
      layout: 'legacy_split_v1',
      sourceMode: 'e2ee',
      anchor: source.anchor,
      snapshotEnvelope: { t: 'encrypted', c: 'snapshot-ciphertext' },
      bodyEnvelope: { t: 'encrypted', c: 'body-ciphertext' },
      edits: source.edits,
      evidence: source.evidence,
      transitions: source.transitions,
      fingerprint: source.fingerprint,
      linkedRefs: source.linkedRefs,
      suggestedFix: source.suggestedFix,
      metadata: source.metadata,
    })).toMatchObject({
      layout: 'legacy_split_v1',
      sourceMode: 'e2ee',
      snapshotEnvelope: { t: 'encrypted', c: 'snapshot-ciphertext' },
      bodyEnvelope: { t: 'encrypted', c: 'body-ciphertext' },
    });
    expect(ReviewCommentSensitiveMigrationSourceV1Schema.safeParse({
      v: 1,
      layout: 'legacy_split_v1',
      sourceMode: 'e2ee',
      anchor: source.anchor,
      snapshotEnvelope: { t: 'encrypted', c: 'snapshot-ciphertext' },
      bodyEnvelope: { t: 'plain', v: source.body },
      edits: source.edits,
      transitions: source.transitions,
    }).success).toBe(false);
    expect(ReviewCommentSensitiveMigrationSourceV1Schema.safeParse({
      v: 1,
      layout: 'legacy_split_v1',
      sourceMode: 'e2ee',
      anchor: source.anchor,
      snapshotEnvelope: { t: 'encrypted', c: 'snapshot-ciphertext' },
      bodyEnvelope: { t: 'encrypted', c: 'body-ciphertext' },
      edits: [{
        editId: 'edit-1',
        editedAt: 1_001,
        editedBy: source.author,
        previousBody: { t: 'encrypted', c: 'previous-ciphertext' },
        nextBody: 'mixed-mode plaintext',
      }],
      transitions: source.transitions,
    }).success).toBe(false);
  });

  it('opens a legacy split source only through its explicit component provenance', async () => {
    const source = comment({
      body: 'updated private body',
      edits: [{
        editId: 'edit-1',
        editedAt: 1_001,
        editedBy: { kind: 'user', userId: 'user-1' },
        previousBody: 'Please avoid exposing this value.',
        nextBody: 'updated private body',
        reason: 'Repository-private edit reason',
      }],
    });
    const split = splitReviewCommentV1(source);
    const migrationSource = ReviewCommentSensitiveMigrationSourceV1Schema.parse({
      v: 1,
      layout: 'legacy_split_v1',
      sourceMode: 'e2ee',
      anchor: source.anchor,
      snapshotEnvelope: { t: 'encrypted', c: 'legacy-snapshot' },
      bodyEnvelope: { t: 'encrypted', c: 'legacy-body' },
      edits: [{
        ...source.edits[0]!,
        previousBody: { t: 'encrypted', c: 'legacy-previous-body' },
        nextBody: { t: 'encrypted', c: 'legacy-next-body' },
      }],
      evidence: source.evidence,
      transitions: source.transitions,
      fingerprint: source.fingerprint,
      linkedRefs: source.linkedRefs,
      suggestedFix: source.suggestedFix,
      metadata: source.metadata,
    });

    await expect(openReviewCommentSensitiveMigrationSourceV1({
      structural: split.structural,
      source: migrationSource,
      openLegacyCiphertext: async (ciphertext) => {
        if (ciphertext === 'legacy-snapshot') return source.snapshot;
        if (ciphertext === 'legacy-body') return source.body;
        if (ciphertext === 'legacy-previous-body') {
          return source.edits[0]!.previousBody;
        }
        if (ciphertext === 'legacy-next-body') {
          return source.edits[0]!.nextBody;
        }
        return null;
      },
    })).resolves.toEqual({ status: 'available', comment: source });
    await expect(openReviewCommentSensitiveMigrationSourceV1({
      structural: split.structural,
      source: migrationSource,
    })).resolves.toEqual({
      status: 'locked',
      reason: 'encryption_material_unavailable',
      structural: split.structural,
      source: migrationSource,
    });
  });

  it('keeps only bounded query/currentness facts in the structural projection', () => {
    const split = splitReviewCommentV1(comment());

    expect(split.structural).toMatchObject({
      id: 'comment-1',
      accountId: 'account-1',
      projectId: 'project-1',
      anchorIndex: {
        kind: 'line',
      },
      bodyVersion: 1,
      serverRevision: 1,
    });
    expect(JSON.stringify(split.structural)).not.toContain('Please avoid exposing');
    expect(JSON.stringify(split.structural)).not.toContain('const secret');
    expect(JSON.stringify(split.structural)).not.toContain('private-rule');
    expect(JSON.stringify(split.structural)).not.toContain('security.secret');
    expect(JSON.stringify(split.structural)).not.toContain('Repository-private');
    expect(JSON.stringify(split.structural)).not.toContain('github:example/repository');
  });

  it('round-trips plain and E2EE sensitive content through the canonical owner', () => {
    const source = comment();
    const split = splitReviewCommentV1(source);
    const plain = sealReviewCommentSensitiveEnvelopeV1({
      structural: split.structural,
      sensitive: split.sensitive,
      mode: 'plain',
    });
    const encrypted = sealReviewCommentSensitiveEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      structural: split.structural,
      sensitive: split.sensitive,
      mode: 'e2ee',
      material: MATERIAL,
      randomBytes: (length) => new Uint8Array(length).fill(11),
    });

    expect(plain.t).toBe('plain');
    expect(encrypted.t).toBe('encrypted');
    expect(openReviewCommentSensitiveEnvelopeV1({
      structural: split.structural,
      envelope: plain,
      mode: 'plain',
    })).toEqual({ status: 'available', comment: source });
    expect(openReviewCommentSensitiveEnvelopeV1({
      structural: split.structural,
      envelope: encrypted,
      mode: 'e2ee',
      material: MATERIAL,
    })).toEqual({ status: 'available', comment: source });
  });

  it('preserves ciphertext and structural position when material is missing or wrong', () => {
    const split = splitReviewCommentV1(comment());
    const encrypted = sealReviewCommentSensitiveEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      structural: split.structural,
      sensitive: split.sensitive,
      mode: 'e2ee',
      material: MATERIAL,
      randomBytes: (length) => new Uint8Array(length).fill(12),
    });

    expect(openReviewCommentSensitiveEnvelopeV1({
      structural: split.structural,
      envelope: encrypted,
      mode: 'e2ee',
    })).toEqual({
      status: 'locked',
      reason: 'encryption_material_unavailable',
      structural: split.structural,
      envelope: encrypted,
    });
    expect(openReviewCommentSensitiveEnvelopeV1({
      structural: split.structural,
      envelope: encrypted,
      mode: 'e2ee',
      material: OTHER_MATERIAL,
    })).toEqual({
      status: 'locked',
      reason: 'content_unreadable',
      structural: split.structural,
      envelope: encrypted,
    });
  });

  it('opens one stored projection or preserves a typed locked row without losing list position', () => {
    const split = splitReviewCommentV1(comment());
    const encrypted = sealReviewCommentSensitiveEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      structural: split.structural,
      sensitive: split.sensitive,
      mode: 'e2ee',
      material: MATERIAL,
      randomBytes: (length) => new Uint8Array(length).fill(15),
    });
    const stored = {
      v: 1 as const,
      structural: split.structural,
      sensitiveEnvelope: encrypted,
    };

    expect(openStoredReviewCommentV1({
      stored,
      mode: 'e2ee',
      material: MATERIAL,
    })).toEqual({ status: 'available', comment: comment() });
    expect(openStoredReviewCommentV1({
      stored,
      mode: 'e2ee',
    })).toEqual({
      status: 'locked',
      reason: 'encryption_material_unavailable',
      structural: split.structural,
      envelope: encrypted,
    });
  });

  it('rejects transplanting a comment payload under another structural identity', () => {
    const split = splitReviewCommentV1(comment());
    const encrypted = sealReviewCommentSensitiveEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      structural: split.structural,
      sensitive: split.sensitive,
      mode: 'e2ee',
      material: MATERIAL,
      randomBytes: (length) => new Uint8Array(length).fill(13),
    });
    const transplanted = {
      ...split.structural,
      id: 'comment-2',
      threadId: 'comment-2',
    };

    expect(openReviewCommentSensitiveEnvelopeV1({
      structural: transplanted,
      envelope: encrypted,
      mode: 'e2ee',
      material: MATERIAL,
    })).toEqual({
      status: 'locked',
      reason: 'content_binding_mismatch',
      structural: transplanted,
      envelope: encrypted,
    });
  });
});

describe('Review Comment event-sensitive binding', () => {
  it('seals mutation intent using the admitted Account root', () => {
    const root = { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(8) };
    const envelope = buildReviewCommentMutationEventEnvelopeV1({
      accountId: 'account-1',
      actor: { kind: 'user', userId: 'account-1' },
      actionId: 'reviews.comments.edit',
      input: {
        projectId: 'project-1', commentId: 'comment-1', expectedServerRevision: 4, expectedBodyVersion: 2,
        nextBody: 'updated body', clientMutationId: 'mutation-1',
      },
      mode: 'e2ee', material: root, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      randomBytes: length => new Uint8Array(length).fill(3),
    });
    expect(envelope.t).toBe('encrypted');
    if (envelope.t !== 'encrypted') throw new Error('Expected encrypted mutation intent');
    expect(openAccountScopedBlobCiphertext({ kind: 'review_comment_event_sensitive', material: root, ciphertext: envelope.c })?.value)
      .toMatchObject({ details: { nextBody: 'updated body' } });
  });
  it('builds the canonical one-roundtrip mutation envelope without server-generated facts', () => {
    const eventEnvelope = buildReviewCommentMutationEventEnvelopeV1({
      accountId: 'account-1',
      actor: { kind: 'user', userId: 'account-1' },
      actionId: 'reviews.comments.edit',
      input: {
        projectId: 'project-1',
        commentId: 'comment-1',
        expectedServerRevision: 4,
        expectedBodyVersion: 2,
        nextBody: 'updated body',
        clientMutationId: 'mutation-1',
        eventEnvelope: { t: 'plain', v: { stale: true } },
      },
      mode: 'plain',
    });

    expect(eventEnvelope).toEqual({
      t: 'plain',
      v: {
        v: 1,
        requestBinding: expect.objectContaining({
          accountId: 'account-1',
          projectId: 'project-1',
          actionId: 'reviews.comments.edit',
          eventKind: 'edited',
          actor: { kind: 'user', userId: 'account-1' },
          clientMutationId: 'mutation-1',
          target: { kind: 'comment', commentId: 'comment-1' },
          expectedCurrentness: {
            kind: 'edit',
            expectedServerRevision: 4,
            expectedBodyVersion: 2,
          },
        }),
        details: {
          projectId: 'project-1',
          commentId: 'comment-1',
          expectedServerRevision: 4,
          expectedBodyVersion: 2,
          nextBody: 'updated body',
          clientMutationId: 'mutation-1',
        },
      },
    });
    expect(JSON.stringify(eventEnvelope)).not.toContain('eventId');
    expect(JSON.stringify(eventEnvelope)).not.toContain('createdAt');
    expect(JSON.stringify(eventEnvelope)).not.toContain('bodyVersion":3');
  });

  it('binds ciphertext only to request-known facts and keeps server facts outside it', () => {
    const source = event();
    const requestBinding = buildReviewCommentEventRequestBindingV1({
      accountId: source.accountId,
      projectId: source.projectId,
      actor: source.actor,
      actionId: 'reviews.comments.transition',
      input: {
        commentId: source.commentId,
        projectId: source.projectId,
        toState: 'resolved',
        expectedState: 'open',
        expectedServerRevision: 1,
        clientMutationId: 'mutation-1',
      },
    });
    expect(JSON.parse(createCanonicalJsonSigningInput(requestBinding)))
      .toEqual(requestBinding);
    const sensitive = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'review_comment_event_sensitive', material: MATERIAL,
      payload: { v: 1, requestBinding, details: source.event, future: true },
      randomBytes: (length) => new Uint8Array(length).fill(14),
    }) };
    const bound = bindReviewCommentEventSensitiveEnvelopeV1({
      event: source,
      requestBinding,
      sensitive,
    });
    // An Account conversion signs this binding, also for an event without its optional facts.
    expect(JSON.parse(createCanonicalJsonSigningInput(bound))).toEqual(bound);
    expect(classifyReviewCommentEventSensitiveMigrationLayoutV1(sensitive))
      .toBe('canonical_v1');
    expect(classifyReviewCommentEventSensitiveMigrationLayoutV1({
      t: 'encrypted',
      c: 'legacy-raw-ciphertext',
    })).toBe('legacy_split_v1');

    expect(openReviewCommentEventSensitiveEnvelopeV1({
      event: source,
      bound,
      mode: 'e2ee',
      material: MATERIAL,
    })).toEqual({ status: 'available', event: source });

    const serverRegenerated = event({
      eventId: 'event-2',
      createdAt: 30_000,
      serverRevision: 8,
    });
    const rebound = bindReviewCommentEventSensitiveEnvelopeV1({
      event: serverRegenerated,
      requestBinding,
      sensitive,
    });
    expect(openReviewCommentEventSensitiveEnvelopeV1({
      event: serverRegenerated,
      bound: rebound,
      mode: 'e2ee',
      material: MATERIAL,
    })).toEqual({ status: 'available', event: serverRegenerated });

    const transplanted = event({
      commentId: 'comment-2',
    });
    expect(openReviewCommentEventSensitiveEnvelopeV1({
      event: transplanted,
      bound,
      mode: 'e2ee',
      material: MATERIAL,
    })).toEqual({
      status: 'locked',
      reason: 'event_binding_mismatch',
      event: transplanted,
      bound,
    });
  });

  it('preserves complete authenticated Account-transition inventories with strict record fields', () => {
    const source = event();
    const requestBinding = buildReviewCommentEventRequestBindingV1({
      accountId: source.accountId,
      projectId: source.projectId,
      actor: source.actor,
      actionId: 'reviews.comments.transition',
      input: {
        commentId: source.commentId,
        projectId: source.projectId,
        toState: 'resolved',
        expectedState: 'open',
        expectedServerRevision: 1,
        clientMutationId: 'mutation-1',
      },
    });
    const split = splitReviewCommentV1(comment());
    const sensitive = sealReviewCommentEventSensitiveEnvelopeV1({
      payload: { v: 1, requestBinding, details: source.event },
      mode: 'plain',
    });
    const item = {
      structural: split.structural,
      sensitiveSource: {
        v: 1 as const,
        layout: 'canonical_v1' as const,
        envelope: sealReviewCommentSensitiveEnvelopeV1({
          structural: split.structural,
          sensitive: split.sensitive,
          mode: 'plain',
        }),
      },
      events: [{
        event: source,
        sensitiveEnvelope: bindReviewCommentEventSensitiveEnvelopeV1({
          event: source,
          requestBinding,
          sensitive,
        }),
        sourceLayout: 'canonical_v1' as const,
      }],
    };

    expect(ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema.parse({
      v: 1,
      items: [item],
    }).items).toHaveLength(1);
    expect(ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema.safeParse({
      v: 1,
      items: [{ ...item, extra: true }],
    }).success).toBe(false);
    expect(ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema.safeParse({
      v: 1,
      items: Array.from({ length: 201 }, () => item),
    }).success).toBe(true);
    expect(ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema.parse({
      v: 1,
      items: [{ ...item, events: Array.from({ length: 2_001 }, () => item.events[0]) }],
    }).items[0]?.events).toHaveLength(2_001);
    expect(ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema.parse({
      v: 1,
      items: Array.from({ length: 201 }, () => ({
        ...item, events: Array.from({ length: 10 }, () => item.events[0]),
      })),
    }).items.reduce((count, entry) => count + entry.events.length, 0)).toBe(2_010);
  });
});
