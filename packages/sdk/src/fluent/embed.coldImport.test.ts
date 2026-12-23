import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const EMBED_SOURCE_URL = new URL('./embed.ts', import.meta.url).href;

describe('SDK embed cold-import cost contract (W30-C)', () => {
  it('loads embed.ts and serves embed.get() + embed.listSessions() without eagerly loading protocol session/embed/grant/crypto modules', () => {
    const code = [
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ load(url, context, nextLoad) { loaded.push(url); return nextLoad(url, context); } });',
      `const { createEmbed } = await import(${JSON.stringify(EMBED_SOURCE_URL)});`,
      'const embedConfig = { organization: { folderId: "folder-1", tagIds: ["tag-1"] }, newChat: { enabled: true } };',
      'const listCalls = [];',
      'const embed = createEmbed({',
      '  apiTokens: {',
      '    self: async () => ({ grant: { create: null, actions: { families: [], ids: [] }, targets: { sessions: [], machines: [] }, approve: false }, embedConfig, accountEncryptionMode: "plain" }),',
      '    revokeChild: async () => { throw new Error("unused"); },',
      '  },',
      '  createChildToken: async () => { throw new Error("unused"); },',
      '  machineSessions: () => { throw new Error("unused"); },',
      '  sessions: { list: async (query) => { listCalls.push(query); return { sessions: [] }; } },',
      '  readSession: async () => { throw new Error("unused"); },',
      '  requireSessionId: (id) => id,',
      '});',
      'const got = await embed.get();',
      'const listed = await embed.listSessions({ limit: 5 });',
      'console.log(JSON.stringify({',
      '  got,',
      '  listed,',
      '  listCalls,',
      '  loadedCount: loaded.length,',
      '  loadedSessionContract: loaded.some(u => u.includes("sessions/control/contract")),',
      '  loadedEmbedSessionOptions: loaded.some(u => u.includes("embedSessionOptionsV1")),',
      '  loadedSessionMetadataEnvelopes: loaded.some(u => u.includes("sessionMetadataEnvelopesV1")),',
      '  loadedEmbedBridge: loaded.some(u => u.includes("embedBridgeV1")),',
      '  loadedApiTokenGrant: loaded.some(u => u.includes("apiTokenGrant")),',
      '  loadedActionIds: loaded.some(u => u.endsWith("/actionIds.ts") || u.endsWith("/actionIds.js")),',
      '  loadedOpenSessionDataKey: loaded.some(u => u.includes("openSessionDataKey")),',
      '  loadedCrypto: loaded.some(u => u.includes("/crypto/boxBundle") || u.includes("/crypto/encryptedDataKeyEnvelopeV1")),',
      '}));',
    ].join('\n');

    const output = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', 'tsx', '--input-type=module', '-e', code],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 << 20 },
    );
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(report).toMatchObject({
      got: { organization: { folderId: 'folder-1', tagIds: ['tag-1'] }, newChat: { enabled: true } },
      listed: { sessions: [] },
      listCalls: [{ limit: 5, folderIds: ['folder-1'], tagIds: ['tag-1'] }],
      loadedSessionContract: false,
      loadedEmbedSessionOptions: false,
      loadedSessionMetadataEnvelopes: false,
      loadedEmbedBridge: false,
      loadedApiTokenGrant: false,
      loadedActionIds: false,
      loadedOpenSessionDataKey: false,
      loadedCrypto: false,
    });
    expect(Number(report.loadedCount)).toBeLessThan(15);
  }, 60_000);
});
