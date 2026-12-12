import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { deriveLinkFromHostedMetadata } from '@happier-dev/agents';
import { writeProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { createPiExternalSessionsContribution } from '../externalSessions/contribution.js';
import { createPiAgentRuntime } from './engine.js';
import { hostBoundaries } from './nativeProcess.test-support.js';

it('reopens a fresh Pi native Session at its recorded isolated file even with a same-ID decoy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-pi-recorded-log-'));
  const sessionId = 'retained-pi';
  const machineId = 'owning-machine';
  const providerSessionId = 'native-fresh-session';
  const sessionsRoot = join(root, 'sessions');
  const sessionFile = join(sessionsRoot, 'renamed-native-file.jsonl');
  const timestamp = '2026-01-01T00:00:00.000Z';
  const file = (prompt: string, reply: string) => [
    { type: 'session', version: 3, id: providerSessionId, timestamp, cwd: root },
    { type: 'message', id: 'question', parentId: null, timestamp, message: { role: 'user', content: prompt } },
    { type: 'message', id: 'answer', parentId: 'question', timestamp, message: { role: 'assistant', content: reply } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n';
  const boundary = hostBoundaries(undefined, { sessionId: providerSessionId, sessionFile, messageCount: 2 });
  let runtime: AgentSessionRuntime | undefined;
  try {
    await mkdir(sessionsRoot);
    await writeFile(sessionFile, file('retained prompt', 'retained reply'));
    await writeFile(join(sessionsRoot, 'duplicate-native-id.jsonl'), file('different prompt', 'different reply'));
    runtime = await createPiAgentRuntime().sessions.open({ kind: 'create', sessionId, cwd: root,
      launchEnvironment: { values: { PI_CODING_AGENT_DIR: root }, unset: [] } }, boundary.context);
    const sourceAtStart = runtime.describeExternalTranscriptSource?.({ providerSessionId, nativeSessionLogPath: null });
    expect(sourceAtStart).toEqual({ kind: 'piAgentDir', agentDir: root, sessionsRoot, sessionFile });
    const initial = createSessionMetadata({ flavor: 'pi', machineId, directory: root,
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
      runtimeDescriptorV1: runtime.runtimeDescriptorV1 ?? { v: 1, agentId: 'pi', agent: {} } }).metadata;
    const metadata = writeProviderSessionIdSessionState(initial, {
      metadataKey: 'piSessionId', value: providerSessionId, nativeExternalTranscriptSource: sourceAtStart,
    });
    const exact = deriveLinkFromHostedMetadata(metadata, { requireExactSource: true });
    if (!exact) throw new Error('The retained metadata did not carry its native address');
    const contribution = createPiExternalSessionsContribution({ env: {} });
    const request = { source: exact.source, remoteSessionId: exact.remoteSessionId, signal: boundary.context.signal,
      exec: boundary.context.services.exec, maxSerializedBytes: 65_536,
      managedEndpointRead: async () => { throw new Error('Pi has no managed endpoint'); },
      ripgrep: { run: async () => { throw new Error('The exact file must never require search'); } } };
    const identity = await contribution.resolveLinkIdentity(request);
    expect(identity).toMatchObject({ ok: true, value: { source: exact.source, remoteSessionId: providerSessionId } });
    const page = await contribution.pageTranscript({ ...request, direction: 'older', maxItems: 10 });
    if (!page.ok) throw new Error(`The retained file was refused (${page.code})`);
    expect(page.value.items).toHaveLength(2);
    expect(JSON.stringify(page.value.items)).toContain('retained prompt');
    expect(JSON.stringify(page.value.items)).toContain('retained reply');
    expect(JSON.stringify(page.value.items)).not.toContain('different reply');
    await unlink(sessionFile);
    await expect(contribution.resolveLinkIdentity(request)).resolves.toMatchObject({ ok: false, code: 'candidate_not_found' });
  } finally {
    await runtime?.dispose();
    await rm(root, { force: true, recursive: true });
  }
});
