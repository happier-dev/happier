import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only Home HTTP and the control listener are substituted. Signed requester custody,
// the daemon dispatcher, Account prompt inventory and Prompt Stack rendering stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43131, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });

function promptDoc(id: string, markdown: string) {
  return { id, ownerAccountId: 'requester', access: 'owner', encryptionMode: 'plain',
    header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: id }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }) }),
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
}
const entry = (artifactId: string) => ({ id: artifactId, ref: { kind: 'doc' as const, artifactId }, enabled: true,
  required: true, placement: 'system_append' as const });

it('renders a placed Session runner’s Account and Session attachments with its requester’s custody and refuses another person’s Session', async () => {
  const homeServerIdentityId = 'srv_prompt_sources';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
  });
  // The runner holds only Session credentials; its daemon renders with the requester's own.
  expect(h.requester.bootstrap.attribution.accountId).toBe('requester');
  expect(h.requester.bootstrap.credentials.token).not.toBe('custodian-token');
  const docs = new Map([['account-doc', promptDoc('account-doc', 'ACCOUNT_RULE')], ['session-doc', promptDoc('session-doc', 'SESSION_NOTE')]]);
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  const writeHome = vi.mocked(axios.post).getMockImplementation()!;
  let foreignOwner = false;
  const libraryReaders: unknown[] = [];
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${h.sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
      id: h.sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({ ...createTestMetadata({ machineId: 'machine' }), work: { promptStack: [entry('session-doc')] } }),
      share: foreignOwner ? { accessLevel: 'view', canApprovePermissions: false } : null,
    }) } };
    if (path === '/v1/account/entity-rows/prompt-library') {
      libraryReaders.push(config?.headers?.Authorization);
      return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => {
        const record = emptyPromptLibraryRecordV1(key);
        return { key, revision: 1, content: { t: 'plain', v: record.key === 'coding'
          ? { ...record, value: { ...record.value, entries: [entry('account-doc')] } } : record } };
      }) } };
    }
    return await readHome(url, config);
  });
  vi.mocked(axios.post).mockImplementation(async (url, body, config) => new URL(String(url)).pathname === '/v1/artifacts/read'
    ? artifactReadResponse(body, artifactId => docs.get(artifactId) ?? null)
    : await writeHome(url, body, config));
  const read = () => h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'prompt_library_sources' } });

  const facts = await read();
  const sources = (facts as { result: { facts: { sources: { inheritedBlocks: string[]; sessionBlocks: string[] } } } }).result.facts.sources;
  expect(sources).toMatchObject({ status: 'ready', incomplete: false });
  expect(sources.inheritedBlocks.join('\n')).toContain('ACCOUNT_RULE');
  expect(sources.inheritedBlocks.join('\n')).not.toContain('SESSION_NOTE');
  expect(sources.sessionBlocks.join('\n')).toContain('SESSION_NOTE');
  expect(libraryReaders.length).toBeGreaterThan(0);
  expect(new Set(libraryReaders)).toEqual(new Set([`Bearer ${h.requester.bootstrap.credentials.token}`]));

  // A Session its requester no longer owns gets the typed refusal and no library read.
  foreignOwner = true;
  const reads = libraryReaders.length;
  expect(await read()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  expect(libraryReaders).toHaveLength(reads);
});
