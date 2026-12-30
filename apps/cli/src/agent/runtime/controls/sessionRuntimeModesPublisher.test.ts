import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { projectSessionOwnerCompatibilityViewV1, readSessionModesMetadata, SessionMetadataTuplePatchV1Schema, StoredSessionSharedMetadataV1Schema } from '@happier-dev/protocol';
import type { Metadata } from '@/api/types';
import type { AgentSessionModesSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { releaseSessionModeIntent } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { applySessionRuntimeModes, createSessionRuntimeModesPublisher } from './sessionRuntimeModesPublisher';
import { resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { createOpenCodeServerRuntimeAssembly } from '../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly';
import { createContextFixture } from '../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';

function createTupleMetadataSession(sessionId: string, initialMetadata: Metadata) {
  const credentials = { token: 'modes-test-token', encryption: null };
  let metadata = initialMetadata;
  let fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
    storedContentMode: 'plain', metadata, agentState: null });
  let version = 1;
  let wire: unknown;
  // HTTP is the external boundary; the CLI transport and shared tuple owner stay real.
  vi.spyOn(axios, 'patch').mockImplementation(async (_url, body: unknown) => {
    const patch = SessionMetadataTuplePatchV1Schema.parse(body);
    if (patch.mode !== 'owner' || patch.ownerMetadata.t !== 'plain') throw new Error('Expected admitted plain owner tuple mutation');
    wire = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: StoredSessionSharedMetadataV1Schema.parse(JSON.parse(patch.sharedMetadata.ciphertext)),
      ownerMetadata: patch.ownerMetadata.v,
    });
    fields = { ...fields, sharedMetadata: patch.sharedMetadata, ownerMetadata: patch.ownerMetadata };
    return { status: 200, data: { success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: version + 1 }, agentState: { version: 0 } } };
  });
  return {
    readMetadata: () => metadata,
    readWireMetadata: () => wire,
    session: {
      getMetadataSnapshot: () => metadata,
      updateAgentState: async () => {},
      updateMetadataAsCurrentPublisher: async (handler: (current: Metadata) => Metadata) => {
        const result = await updateSessionMetadataWithRetry({ token: credentials.token, credentials,
          sessionId, rawSession: { metadataLayoutVersion: 1, encryptionMode: 'plain',
            metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
            metadataVersion: version, agentState: null, agentStateVersion: 0 },
          accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null,
            contentKeyFingerprint: null, updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } },
          updater: current => handler(createTestMetadata(current)),
        });
        metadata = createTestMetadata(result.metadata);
        version = result.version;
      },
    },
  };
}

describe('native session modes publication', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps an existing observation-only Plan when the provider next reports Build', () => {
    const modes = [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }];
    const metadata = createTestMetadata({ flavor: 'opencode', sessionModesV2: {
      v: 2, agentId: 'opencode', currentModeId: 'plan', availableModes: modes, updatedAt: 4,
    } });
    expect(resolveSessionModeKind(metadata)).toBe('plan');
    const next = applySessionRuntimeModes(metadata, 'opencode', { currentModeId: 'build', modes, observedAt: 5 });
    expect(readSessionModesMetadata(next)).toMatchObject({ currentModeId: 'build' });
    expect(next.sessionModeOverrideV1).toMatchObject({ modeId: 'plan', updatedAt: 4 });
    expect(resolveSessionModeKind(next)).toBe('plan');
  });

  it('carries forward a pre-existing observation-only Qwen workflow Plan under Read only', () => {
    const modes = [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }];
    const metadata = createTestMetadata({ flavor: 'qwen', permissionMode: 'read-only', sessionModesV2: {
      v: 2, agentId: 'qwen', currentModeId: 'plan', availableModes: modes, updatedAt: 4,
    } });
    const result = applySessionRuntimeModes(metadata, 'qwen', { currentModeId: 'default', modes, observedAt: 5 });
    expect(result.sessionModeOverrideV1).toMatchObject({ modeId: 'plan' });
    expect(resolveSessionModeKind(result)).toBe('plan');
  });

  it('writes mode metadata once for each change, even after re-observing the catalog', async () => {
    const fixture = createTupleMetadataSession('happi-mode-count', createTestMetadata({ flavor: 'opencode' }));
    const publications = createNativeAgentSessionPublications({ agentId: 'opencode', session: fixture.session,
      signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: false });
    const publisher = createSessionRuntimeModesPublisher({ agentId: 'opencode', session: fixture.session, source: publications.modesSource });
    const initial: AgentSessionModesSnapshot = { modes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
      currentModeId: 'build', observedAt: 1 };
    let observe: (snapshot: AgentSessionModesSnapshot) => void = () => { throw new Error('Missing native mode subscription'); };
    const binding = publications.services.modes.bind({
      read: () => initial,
      subscribe(listener) {
        observe = listener;
        return { dispose() {} };
      },
    });
    try {
      await publisher.flush();
      expect(axios.patch).toHaveBeenCalledTimes(1);
      expect(readSessionModesMetadata(fixture.readMetadata())).toMatchObject({ currentModeId: 'build', updatedAt: 1 });
      observe({ ...initial, observedAt: 2 });
      observe({ ...initial, observedAt: 3 });
      await publisher.flush();
      expect(axios.patch).toHaveBeenCalledTimes(1);
      expect(readSessionModesMetadata(fixture.readMetadata())).toMatchObject({ currentModeId: 'build', updatedAt: 1 });
      observe({ ...initial, currentModeId: 'plan', observedAt: 4 });
      await publisher.flush();
      expect(axios.patch).toHaveBeenCalledTimes(2);
      expect(readSessionModesMetadata(fixture.readMetadata())).toMatchObject({ currentModeId: 'plan', updatedAt: 4 });
      observe({ ...initial, modes: [], currentModeId: 'plan', observedAt: 5 });
      await publisher.flush();
      expect(axios.patch).toHaveBeenCalledTimes(3);
      expect(readSessionModesMetadata(fixture.readMetadata())).toMatchObject({ availableModes: [], currentModeId: 'plan', updatedAt: 5 });
      const hold = fixture.readMetadata().sessionModeOverrideV1;
      const modeId = hold?.modeId;
      if (!hold || !modeId) throw new Error('Expected an owned Plan intent');
      await fixture.session.updateMetadataAsCurrentPublisher(current =>
        releaseSessionModeIntent(current, { modeId, updatedAt: hold.updatedAt }, 6));
      observe({ ...initial, currentModeId: 'plan', observedAt: 7 });
      await publisher.flush();
      expect(resolveSessionModeKind(fixture.readMetadata())).toBeNull();
      observe({ ...initial, observedAt: 8 });
      await publisher.flush();
      observe({ ...initial, currentModeId: 'plan', observedAt: 9 });
      await publisher.flush();
      observe({ ...initial, observedAt: 10 });
      await publisher.flush();
      expect(readSessionModesMetadata(fixture.readMetadata())).toMatchObject({ currentModeId: 'build', updatedAt: 10 });
      expect(resolveSessionModeKind(fixture.readMetadata())).toBe('plan');
    } finally {
      await publisher.stopAndDrain();
      await binding.dispose();
      publications.dispose();
    }
  });

  it('publishes the next observed mode after a temporary save failure and stops on authority loss', async () => {
    const fixture = createTupleMetadataSession('happi-mode-recovery', createTestMetadata({ flavor: 'opencode' }));
    const publications = createNativeAgentSessionPublications({ agentId: 'opencode', session: fixture.session,
      signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: false });
    const initial: AgentSessionModesSnapshot = {
      modes: [{ id: 'build', name: 'Build' }, { id: 'explore', name: 'Explore' }, { id: 'plan', name: 'Plan' }],
      currentModeId: 'build',
      observedAt: 1,
    };
    let observe: (snapshot: AgentSessionModesSnapshot) => void = () => { throw new Error('Missing native mode subscription'); };
    const binding = publications.services.modes.bind({
      read: () => initial,
      subscribe(listener) {
        observe = listener;
        return { dispose() {} };
      },
    });
    let saved: AgentSessionModesSnapshot | null = null;
    // The daemon call is the external boundary. Native observations still flow through the real publisher.
    const publishToDaemon = vi.fn(async (snapshot: AgentSessionModesSnapshot) => { saved = snapshot; });
    const publisher = createSessionRuntimeModesPublisher({
      agentId: 'opencode', session: fixture.session, source: publications.modesSource, publishToDaemon,
    });
    const temporaryFailure = Object.assign(new Error('Daemon connection interrupted'), { code: 'ECONNRESET' });
    const authorityLoss = Object.assign(new Error('Session publisher authority is no longer current'), {
      code: 'session_publisher_authority_lost', retryable: false,
    });
    try {
      await publisher.flush();
      expect(saved).toMatchObject({ currentModeId: 'build', observedAt: 1 });

      publishToDaemon.mockRejectedValueOnce(temporaryFailure);
      observe({ ...initial, currentModeId: 'explore', observedAt: 2 });
      await expect(publisher.flush()).rejects.toBe(temporaryFailure);
      expect(saved).toMatchObject({ currentModeId: 'build', observedAt: 1 });

      observe({ ...initial, currentModeId: 'plan', observedAt: 3 });
      await publisher.flush();
      expect(saved).toMatchObject({ currentModeId: 'plan', observedAt: 3 });

      publishToDaemon.mockRejectedValueOnce(authorityLoss);
      observe({ ...initial, observedAt: 4 });
      await expect(publisher.flush()).rejects.toBe(authorityLoss);
      observe({ ...initial, currentModeId: 'explore', observedAt: 5 });
      await expect(publisher.flush()).rejects.toBe(authorityLoss);
      expect(saved).toMatchObject({ currentModeId: 'plan', observedAt: 3 });
    } finally {
      publisher.dispose();
      await binding.dispose();
      publications.dispose();
    }
  });

  it.each(['create', 'resume', 'resume-legacy', 'resume-unknown'] as const)('preserves V1 zero-turn modes using only a fresh native default, not staged intent (%s)', async (kind) => {
    const fixture = createTupleMetadataSession('happi-v1-modes', createTestMetadata({ flavor: 'opencode', path: '/repo', host: 'localhost', homeDir: '/home/test', happyHomeDir: '/tmp/happier', happyLibDir: '/tmp/lib', happyToolsDir: '/tmp/tools',
      ...(kind === 'resume' ? { sessionModesV1: { v: 1 as const, agentId: 'opencode', updatedAt: 1, currentModeId: 'previous-accepted', availableModes: [] } } : {}),
      ...(kind === 'resume-legacy' ? { acpSessionModesV1: { v: 1 as const, agentId: 'opencode', updatedAt: 1, currentModeId: 'previous-accepted', availableModes: [] } } : {}) }));
    const { session } = fixture;
    const publications = createNativeAgentSessionPublications({ agentId: 'opencode', session, signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: false });
    const projector = createSessionRuntimeModesPublisher({ agentId: 'opencode', session, source: publications.modesSource });
    const rows = [{ name: 'hidden', mode: 'primary', hidden: true }, { name: 'worker', mode: 'subagent' }, { name: 'custom-default', mode: 'primary' }, { name: 'build', mode: 'primary' }];
    let dispatchedAgent: string | null = null;
    const ctx = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49222', managedServerRequest: async (input) => {
      const path = input.pathAndQuery.split('?')[0];
      if (path === '/mcp' && input.method === 'POST' && input.body) {
        const registration = JSON.parse(new TextDecoder().decode(input.body));
        return { ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify({ [registration.name]: { status: 'connected' } })).body };
      }
      if (input.method === 'POST' && path === '/session/native-v1-modes/message' && input.body) dispatchedAgent = JSON.parse(new TextDecoder().decode(input.body)).agent;
      const data = path === '/session' ? { id: 'native-v1-modes' } : path === '/agent' ? rows : path === '/provider' ? { all: [] } : path === '/session/native-v1-modes/message' ? (input.method === 'POST' ? { id: 'native-user-v1' } : []) : { id: 'native-v1-modes' };
      return { ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify(data)).body };
    } });
    const assembly = await createOpenCodeServerRuntimeAssembly({ ctx, directory: '/repo', happierSessionId: 'happi-v1-modes', endpoint: { mode: 'managed-spawn' }, modes: publications.services.modes,
      mcpServers: { happier: { command: '/fixture/happier' } },
      request: kind === 'create' ? { kind, sessionId: 'happi-v1-modes', cwd: '/repo' } : { kind: 'resume', sessionId: 'happi-v1-modes', cwd: '/repo', providerSessionId: 'native-v1-modes' } });
    try {
      await projector.flush();
      expect(readSessionModesMetadata(fixture.readMetadata())?.availableModes.map((mode) => mode.id)).toEqual(rows.map((row) => row.name));
      const current = kind === 'create' ? 'custom-default' : kind === 'resume-unknown' ? null : 'previous-accepted';
      expect(readSessionModesMetadata(fixture.readMetadata())?.currentModeId).toBe(current);
      if (kind === 'resume-unknown') expect(fixture.readMetadata().sessionModesV1).toBeUndefined();
      if (!assembly.runtime.updateConfiguration) throw new Error('Configuration control unavailable');
      await expect(assembly.runtime.updateConfiguration({ mode: { value: 'build', updatedAtMs: 2 }, model: { value: null, updatedAtMs: 0 }, permissionIntent: { value: null, updatedAtMs: 0 }, options: {} })).resolves.toMatchObject({ status: 'deferred' });
      await projector.flush();
      expect(readSessionModesMetadata(fixture.readMetadata())?.currentModeId).toBe(current);
      await expect(assembly.runtime.send({ inputIds: ['native-control-proof'], input: { text: 'boundary-only fixture' }, delivery: { kind: 'newTurn', turnId: 'native-control-turn' } })).resolves.toEqual({ status: 'admitted' });
      await projector.flush();
      expect(dispatchedAgent).toBe('build');
      expect(fixture.readMetadata().sessionModesV1?.currentModeId).toBe('build');
    } finally { await assembly.runtime.dispose(); await projector.stopAndDrain(); publications.dispose(); }
  });
  it('projects native HTTP/SSE modes through the admitted host writer into canonical published mode options', async () => {
    // This proof begins after publisher admission. It exercises the real metadata tuple writer,
    // not the separate constructor/admission RPC. UI owner tests prove packet consumption.
    const fixture = createTupleMetadataSession('happi-modes', createTestMetadata({ flavor: 'opencode', path: '/repo', host: 'localhost', homeDir: '/home/test', happyHomeDir: '/tmp/happier', happyLibDir: '/tmp/lib', happyToolsDir: '/tmp/tools' }));
    const { session } = fixture;
    const scope = new AbortController();
    const publications = createNativeAgentSessionPublications({ agentId: 'opencode', session, signal: scope.signal, isCurrent: () => true, supportsInFlightSteer: false });
    const projector = createSessionRuntimeModesPublisher({ agentId: 'opencode', session, source: publications.modesSource });
    const ids = ['build', 'plan', 'general', 'explore', 'compaction', 'title', 'summary'];
    let agents = ids.map((id) => ({ id, name: id }));
    let nativeMode = 'build';
    let rejectMode = false;
    const stream: { current: ReadableStreamDefaultController<Uint8Array> | null } = { current: null };
    const ctx = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49221', managedServerRequest: async (input) => {
      const path = input.pathAndQuery.split('?')[0];
      if (path === '/api/event') {
        return { ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'text/event-stream' }, body: new ReadableStream<Uint8Array>({ start(controller) { stream.current = controller; controller.enqueue(new TextEncoder().encode('data: {"type":"server.connected","location":{"directory":"/repo"},"data":{}}\n\n')); input.signal?.addEventListener('abort', () => controller.close(), { once: true }); } }) };
      }
      let ok = true;
      if (path === '/api/session/native-modes/agent') {
        ok = !rejectMode;
        if (ok && input.body) nativeMode = JSON.parse(new TextDecoder().decode(input.body)).agent;
      }
      const data = path === '/api/session' ? { id: 'native-modes' }
        : path === '/api/session/native-modes' ? { id: 'native-modes', agent: nativeMode }
          : path === '/api/agent' ? agents
            : path === '/api/plugin' ? [{ id: 'models-dev' }] : [];
      return { ok, status: ok ? 200 : 503, statusText: ok ? 'OK' : 'Service Unavailable', headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify({ data })).body };
    } });
    const assembly = await createOpenCodeServerRuntimeAssembly({
      ctx, directory: '/repo', happierSessionId: 'happi-modes', endpoint: { mode: 'managed-spawn' }, modes: publications.services.modes,
      request: { kind: 'create', sessionId: 'happi-modes', cwd: '/repo', configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 }, permissionIntent: { value: null, updatedAtMs: 0 }, options: { opencodeCliGeneration: { value: 'v2', updatedAtMs: 1 } } } },
    });
    const options = () => readSessionModesMetadata(fixture.readMetadata())?.availableModes.map((mode) => mode.id) ?? [];
    try {
      await projector.flush();
      expect(options()).toEqual(ids);
      expect(fixture.readWireMetadata()).toMatchObject({ sessionModesV1: { agentId: 'opencode', currentModeId: 'build', availableModes: agents } });
      if (!assembly.runtime.updateConfiguration) throw new Error('Configuration control unavailable');
      const control = { mode: { value: 'plan', updatedAtMs: 2 }, model: { value: null, updatedAtMs: 0 }, permissionIntent: { value: null, updatedAtMs: 0 }, options: {} };
      rejectMode = true;
      await expect(assembly.runtime.updateConfiguration(control)).resolves.toMatchObject({ status: 'rejected' });
      await projector.flush();
      expect(fixture.readMetadata().sessionModesV1?.currentModeId).toBe('build');
      rejectMode = false;
      await expect(assembly.runtime.updateConfiguration(control)).resolves.toMatchObject({ status: 'applied' });
      await projector.flush();
      expect(fixture.readMetadata().sessionModesV1?.currentModeId).toBe('plan');
      expect(options()).toEqual(ids);
      agents = [];
      if (!stream.current) throw new Error('Provider stream unavailable');
      stream.current.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'agent.updated', location: { directory: '/repo' }, data: {} })}\n\n`));
      await vi.waitFor(() => expect(options()).toEqual([]));
      expect(fixture.readMetadata().sessionModesV1?.currentModeId).toBe('plan');
      await assembly.runtime.dispose();
      await projector.flush();
      expect(options()).toEqual([]);
      expect(publications.modesSource.read()).toEqual({ modes: null });
    } finally {
      await assembly.runtime.dispose();
      await projector.stopAndDrain();
      publications.dispose();
    }
  });
});
