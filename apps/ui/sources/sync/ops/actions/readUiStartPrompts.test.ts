import { afterEach, expect, it } from 'vitest';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { prepareRestrictedStartPromptsV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartPromptsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { createUiStartPromptPorts } = await import('./readUiStartPrompts');
afterEach(() => homes.reset());

it("reads the person's own prompts as text for a start on another person's Machine", async () => {
  const serverId = await homes.addHome({ name: 'Prompts', serverUrl: 'https://start-prompts.test', serverIdentityId: 'srv_start_prompts', accountId: 'guest', currentAccount: true });
  const entry = (id: string, artifactId: string) => ({ id, ref: { kind: 'doc' as const, artifactId }, enabled: true, placement: 'system_append' as const });
  homes.answer(serverId, '/v2/account/settings', { body: { version: 0, content: { t: 'plain', v: {} } } });
  homes.answer(serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed', rows: [{ key: 'coding', revision: 1,
    content: { t: 'plain', v: { key: 'coding', value: { v: 1, scope: { kind: 'coding' }, entries: [entry('always', 'style')] } } } }] } });
  for (const [id, markdown] of [['style', 'Answer briefly.'], ['task', 'Fix the login.']]) {
    const seeded = await homes.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id,
      header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: id }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
    expect(seeded?.status).toBe(200);
  }
  const account = await captureLazyActionAccountContext(serverId);
  try {
    await expect(prepareRestrictedStartPromptsV1({ ...createUiStartPromptPorts(account), promptStack: [entry('session.instructions', 'task')] }))
      .resolves.toEqual({ inheritedBlocks: ['Answer briefly.'], sessionBlocks: ['Fix the login.'] });
  } finally { account.dispose(); }
});
