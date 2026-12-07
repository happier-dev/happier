import { describe, expect, it } from 'vitest';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildExistingSessionAttachContext } from './resolveExistingSessionAttachContext';

describe('existing Session archive fact', () => {
  it('carries Home archivedAt with the same private metadata read', async () => {
    const rawSession = createSessionRecordFixture({ id: 'archived', archivedAt: 123, encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'codex', path: '/workspace' }), agentState: null });
    const attached = await buildExistingSessionAttachContext({ rawSession, credentials: null, accountEncryptionMode: 'plain' });
    expect(attached).toMatchObject({ ok: true, archivedAt: 123 });
  });
});
