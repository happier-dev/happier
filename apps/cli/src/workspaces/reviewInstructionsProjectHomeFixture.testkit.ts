import axios from 'axios';
import { vi } from 'vitest';
import { z } from 'zod/mini';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { decodeArtifactKindV1, PROMPT_DOC_ARTIFACT_KIND_V2, tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readPromptDocInLibrary, updatePromptDocInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createRequesterHopAccount } from '@/testkit/auth/requesterHop';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { createPlainProjectAccountRefRow, createProjectAccountRowsHttpBoundary } from './projectAccountRows.testkit';

/** A previously attached document. Saving uses the same document operation and revision CAS that the UI uses. */
export function installReviewInstructionsProjectHomeFixture(input: Readonly<{
  serverId: string;
  machineId: string;
  projectDirectory: string;
  otherProjectDirectory: string;
  accountId: string;
  entryId: string;
}>) {
  const { serverId, machineId, accountId } = input;
  const projectKey = 'review-project-p';
  const otherProjectKey = 'review-project-q';
  const artifactId = 'project-review-instructions-doc';
  const otherArtifactId = 'other-project-context-doc';
  const boundary = createPlainAccountArtifactHttpBoundary(accountId);
  const { credentials } = createRequesterHopAccount({ accountId, kind: 'terminal', storedSession: true });
  function storeDocument(id: string, title: string, markdown: string) {
    const header = { v: 1, kind: PROMPT_DOC_ARTIFACT_KIND_V2, title };
    boundary.rows.set(id, { id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent(header), kind: decodeArtifactKindV1(tryDeriveArtifactStoredKindV1(header)).kind, kindHint: header.kind,
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
  }
  storeDocument(artifactId, 'Updated Project guidance', '');
  storeDocument(otherArtifactId, 'Review instructions', 'Ordinary Context with a matching title.');
  function entry(id: string, artifactId: string): PromptStackEntryV1 {
    return { id, ref: { kind: 'doc', artifactId }, enabled: true, placement: 'system_append' };
  }
  function organization(projectKey: string, promptStack: PromptStackEntryV1[]) {
    const key = { kind: 'project-organization', serverId, projectKey };
    return { key, revision: 1, content: { t: 'plain', v: { key, value: { promptStack } } } };
  }
  const otherEntry = entry('ordinary-context', otherArtifactId);
  const rows = createProjectAccountRowsHttpBoundary([
    createPlainProjectAccountRefRow({ id: 'checkout-p', serverId, machineId, projectKey, rootPath: input.projectDirectory, createdAtMs: 1 }),
    createPlainProjectAccountRefRow({ id: 'checkout-q', serverId, machineId, projectKey: otherProjectKey, rootPath: input.otherProjectDirectory, createdAtMs: 1 }),
    organization(projectKey, [otherEntry, entry(input.entryId, artifactId)]),
    organization(otherProjectKey, [otherEntry]),
  ]);
  const reads: { method: 'GET' | 'POST'; path: string; body?: unknown }[] = [];
  const get = vi.mocked(axios.get);
  const getArtifact = get.getMockImplementation()!;
  const postArtifact = boundary.writes.getMockImplementation()!;
  const authorized = (config: Parameters<typeof axios.get>[1]) =>
    config?.headers?.Authorization === `Bearer ${credentials.token}`;
  const refused = { status: 401, data: { error: 'wrong_account' } };
  get.mockImplementation(async (url, config) => {
    const path = new URL(url).pathname;
    if (path.startsWith('/v1/artifacts')) {
      reads.push({ method: 'GET', path });
      if (!authorized(config)) return refused;
    }
    return getArtifact(url, config);
  });
  boundary.writes.mockImplementation(async (url, body, config) => {
    const path = new URL(url).pathname;
    if (path.startsWith('/v1/account/project-rows/')) {
      reads.push({ method: 'POST', path, body });
      return authorized(config) ? rows(path, body) : refused;
    }
    if (path.startsWith('/v1/artifacts') && !authorized(config)) return refused;
    if (path === '/v1/artifacts/read') {
      reads.push({ method: 'POST', path, body });
      return artifactReadResponse(body, id => {
        const row = boundary.rows.get(id);
        // A selected read returns stored Artifact fields, without write preconditions from the mutation.
        return row ? z.object(ArtifactHttpReadV1Schema.shape).parse(row) : null;
      });
    }
    return postArtifact(url, body, config);
  });
  return {
    credentials, projectKey, otherProjectKey, artifactId, otherArtifactId, reads,
    async save(markdown: string) {
      const { promptLibraryStore: store } = createCliApprovalsArtifactStore({ credentials, serverId });
      const doc = await readPromptDocInLibrary({ store, artifactId });
      if (!doc.ok) throw new Error(doc.errorCode);
      return await updatePromptDocInLibrary({ store, request: { artifactId, title: doc.title, markdown, expectedRevision: doc.revision } });
    },
    restore() { get.mockRestore(); boundary.writes.mockRestore(); },
  };
}
