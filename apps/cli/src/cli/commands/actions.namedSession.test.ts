import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { createAccountTokenForTests } from '../../../../ui/sources/dev/testkit/fixtures/accountToken';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { configuration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import * as persistence from '@/persistence';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { handleActionsCommand } from './actions';

const SESSION_ID = 'cmvbeu0ig0041m203zcysq5v9';
const token = createAccountTokenForTests('session-owner', { currentAccount: true, signInId: 'terminal-sign-in' });
const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
const originalConfiguration = { happyHomeDir: configuration.happyHomeDir, settingsFile: configuration.settingsFile,
  activeServerDir: configuration.activeServerDir, serversDir: configuration.serversDir, serverUrl: configuration.serverUrl,
  apiServerUrl: configuration.apiServerUrl, clientEncryptionRequirement: configuration.clientEncryptionRequirement };
let root: string;
let sent: unknown[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'happier-named-session-'));
  await mkdir(join(root, 'project'));
  await writeFile(join(root, 'project', 'note.md'), 'From the Session folder');
  Object.assign(configuration, { happyHomeDir: root, settingsFile: join(root, 'settings.json'), activeServerDir: root, serversDir: root,
    serverUrl: 'https://named-session.example.test', apiServerUrl: 'https://named-session.example.test', clientEncryptionRequirement: 'follow_account' });
  vi.stubEnv('HAPPIER_SESSION_MCP_CONTEXT_FILE', '');
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {}, capabilities: {} })));
  await updateMachineRegistration(current => ({ ...current, machineId: 'this-computer', accountId: 'session-owner' }));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetServerFeaturesClientForTests();
  resetInMemoryAccountSettingsContextForTests();
  Object.assign(configuration, originalConfiguration);
  await rm(root, { recursive: true, force: true });
});

/** Home's HTTP answers are the boundary: the named Session, and what gets saved. */
function answerHome(level: 'owner' | 'admin') {
  sent = [];
  const owner = level === 'owner';
  const answer = V2SessionByIdResponseSchema.parse({ session: createSessionRecordFixture({ id: SESSION_ID, active: true, encryptionMode: 'plain',
    metadata: JSON.stringify({ machineId: 'this-computer', path: join(root, 'project') }),
    effectiveAccess: { v: 1, level, sources: [owner ? { kind: 'owner' } : { kind: 'direct', shareId: 'share-1' }],
      capabilities: projectSessionAccessCapabilitiesV1({ owner, grants: owner ? [] : [{ accessLevel: 'admin', canApprovePermissions: true }] }) } }) });
  vi.spyOn(axios, 'get').mockImplementation(async (url: string) => ({ status: 200, data:
    url.endsWith('/v1/account/encryption/currentness') ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' })
      : url.endsWith('/v1/account/encryption') ? { mode: 'plain', updatedAt: 1 }
        : url.includes(`/v2/sessions/${SESSION_ID}`) ? answer
          : { version: 1, content: { t: 'plain', v: {} } } }));
  vi.spyOn(axios, 'post').mockImplementation(async (url: string, wire: unknown) => {
    if (!url.endsWith('/v1/artifacts')) throw new Error(`Unexpected request ${url}`);
    sent.push(readCarrierMutation(wire));
    return { status: 200, data: { ...readCarrierMutation(wire), headerVersion: 1, bodyVersion: 1 } };
  });
}

async function publishFromNamedSession() {
  const output = captureStdoutJsonOutput();
  const previousExitCode = process.exitCode;
  try {
    await handleActionsCommand(['invoke', 'artifact.publish_from_file', '--session-id', SESSION_ID,
      '--input-json', '{"path":"note.md"}', '--json'], { readCredentialsFn: async () => credentials });
    return output.json();
  } finally { output.restore(); process.exitCode = previousExitCode; }
}

it("saves the file from the folder of the person's own Session that the command names", async () => {
  answerHome('owner');
  const printed = await publishFromNamedSession();
  expect(printed, JSON.stringify(printed)).toMatchObject({ ok: true, data: { artifactId: expect.any(String) } });
  expect(sent).toHaveLength(1);
  expect(decodePlainArtifactStoredContent(String((sent[0] as { body: unknown }).body))).toEqual({ body: 'From the Session folder' });
}, 60_000);

it("doesn't open the folder of a Session that somebody else shared", async () => {
  answerHome('admin');
  const printed = await publishFromNamedSession();
  expect(printed, JSON.stringify(printed)).toMatchObject({ ok: false, error: { code: 'artifact_source_unavailable' } });
  expect(sent).toEqual([]);
}, 60_000);
