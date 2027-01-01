import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import * as installationStore from '@/daemon/identity/store';
import { installationRecipientFixture, installationKeyPairFixture, installationXWingSeedFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { WorkspaceSyncTargetRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import {
  createWorkspaceSyncTargetContent,
  isWorkspaceSyncTargetInstalledContent,
  openWorkspaceSyncTargetContent,
} from './workspaceSyncTargetContent';
import { assertMcpRuntimeRegistrationSecretFree } from '@/mcp/hosted/safety';

beforeEach(() => {
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('W66-PKGS-SDK-MCP-P5 CLI API & MCP cost contracts', () => {
  it('short-circuits isWorkspaceSyncTargetInstalledContent without JSON.parse on ordinary RPC payloads and reuses coders', async () => {
    const parseSpy = vi.spyOn(JSON, 'parse');
    const ordinaryPayloads = [
      'AAAAAQIDBAUGBwgJCgsMDQ4PEA==',
      '{"v":1,"kind":"ordinary_rpc","payload":"hello"}',
      'not-json-at-all',
    ];
    for (let i = 0; i < 100; i += 1) {
      expect(isWorkspaceSyncTargetInstalledContent(ordinaryPayloads[i % ordinaryPayloads.length]!)).toBe(false);
    }
    // BEFORE: 100 JSON.parse calls (and ~66 thrown SyntaxErrors). AFTER: 0.
    expect(parseSpy.mock.calls.length).toBe(0);

    // Still returns true for actual workspace_sync_target_request_v1 JSON and false for invalid JSON containing substring.
    expect(isWorkspaceSyncTargetInstalledContent('{"kind":"workspace_sync_target_request_v1"}')).toBe(true);
    expect(isWorkspaceSyncTargetInstalledContent('not json workspace_sync_target_request_v1')).toBe(false);
    parseSpy.mockRestore();

    // TextEncoder/TextDecoder reuse across continuation frames
    const keys = installationKeyPairFixture();
    // The stored seed is read for every frame. Made once here, so deriving the fixture isn't counted as the codec's work.
    const storedSeed = installationXWingSeedFixture(keys.publicKey);
    vi.mocked(installationStore.readOrCreateInstallationXWingSeed).mockImplementation(async () => storedSeed.slice());
    const destination = {
      machineId: 'target',
      installationId: 'installation',
      installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'),
    };
    const installation = {
      version: 1 as const,
      installationId: 'installation',
      createdAt: 1,
      publicKey: encodeBase64(keys.ed25519PublicKey, 'base64url'),
      privateKey: encodeBase64(keys.secretKey, 'base64url'),
    };
    const routing = WorkspaceSyncTargetRoutingV1Schema.parse({
      v: 1,
      phase: 'remove',
      operationId: 'sync',
      accountServerId: 'home',
      targetMachineId: 'target',
      targetRootPath: '/checkout',
      targetContext: {
        machineAdmission: {
          actorAccountId: 'owner',
          custodianAccountId: 'owner',
          machineId: 'target',
          installationId: 'installation',
          role: 'manage',
          encryptionMode: 'plain',
        },
        callerAuthority: 'present_user',
        workspaceWrites: 'allow',
      },
    });
    const method = 'target:remove';
    const source = createWorkspaceSyncTargetContent({ destination, recipient: installationRecipientFixture(keys), method, routing });
    const initial = await socketRpcCodec.encodeParams(source, { kind: 'remove' }, { method, callId: '11'.repeat(16) });
    const target = await openWorkspaceSyncTargetContent({ ciphertext: String(initial), installation, machineId: 'target', method, routing });
    expect(target).not.toBeNull();

    const OriginalTextEncoder = globalThis.TextEncoder;
    const OriginalTextDecoder = globalThis.TextDecoder;
    let encoderCtors = 0;
    let decoderCtors = 0;
    class CountingTextEncoder extends OriginalTextEncoder { constructor() { super(); encoderCtors += 1; } }
    class CountingTextDecoder extends OriginalTextDecoder {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) { super(...args); decoderCtors += 1; }
    }
    vi.stubGlobal('TextEncoder', CountingTextEncoder);
    vi.stubGlobal('TextDecoder', CountingTextDecoder);

    for (let i = 0; i < 10; i += 1) {
      const frame = await socketRpcCodec.encodeParams(source, { kind: 'review', i }, { method, callId: '22'.repeat(16) });
      const decoded = await socketRpcCodec.decodeRequestParams(target!, frame, method);
      expect(decoded.params).toEqual({ kind: 'review', i });
      if (target!.mode !== 'e2ee' || source.mode !== 'e2ee') throw new Error('expected e2ee cipher');
      const reply = await target!.cipher.encryptRaw({ ok: true, i });
      const openedReply = await source.cipher.decryptRaw(reply);
      expect(openedReply).toEqual({ ok: true, i });
    }
    expect(encoderCtors).toBe(0);
    expect(decoderCtors).toBe(0);
  });

  it('walks MCP runtime registration trees without Object.entries tuple allocations and preserves exact error paths', () => {
    const registration = {
      name: 'demo-mcp',
      transport: { kind: 'stdio', command: 'demo', args: ['--mode', 'read', '--verbose'] },
      tools: Array.from({ length: 40 }, (_, i) => ({
        name: `tool_${i}`,
        description: `Safe tool ${i}`,
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' }, limit: { type: 'number' } },
        },
      })),
    };
    const entriesSpy = vi.spyOn(Object, 'entries');
    for (let i = 0; i < 10; i += 1) {
      assertMcpRuntimeRegistrationSecretFree(registration);
    }
    // BEFORE: thousands of Object.entries + [...path, key] array copies. AFTER: 0 Object.entries calls.
    expect(entriesSpy.mock.calls.length).toBe(0);

    // Exact error paths remain identical
    expect(() => assertMcpRuntimeRegistrationSecretFree({
      transport: { headers: { nested: [{ apiKey: '123' }] } },
    })).toThrow("'transport.headers.nested.0.apiKey'");
    expect(() => assertMcpRuntimeRegistrationSecretFree({
      transport: { args: ['--api-key=abc'] },
    })).toThrow("'transport.args.0'");
  });
});
