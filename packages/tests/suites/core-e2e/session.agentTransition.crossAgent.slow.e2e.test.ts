import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
    SessionAgentTransitionResultV1Schema,
    SessionSpawnNewActionResultV1Schema,
    type SessionAgentTransitionRequestV1,
    buildSessionAgentTransitionDividerLocalId,
    isSessionAgentTransitionDividerLocalId,
    readSessionAgentTransitionDividerFromStoredRecordV1,
} from '@happier-dev/protocol';
import { SESSION_AGENT_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';

import { decodeStoredCredentials, type StoredCredentials } from '../../../../apps/cli/src/persistence';
import {
    openSessionForRead,
    openSessionMessageContent,
    type SessionEncryptionContext,
} from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { createTestAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon, stopDaemonFromHomeDir, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import {
    fakeClaudeFixturePath,
    waitForFakeClaudeInvocation,
    waitForFakeClaudeUserText,
} from '../../src/testkit/fakeClaude';
import {
    readFakeCodexAppServerRequestLog,
    writeFakeCodexAppServerScript,
} from '../../src/testkit/codexAppServerRemoteHarness';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { resolveAcpSdkTestRuntime } from '../../src/testkit/providers/acpSdkTestRuntime';
import { waitForDaemonMachineIds } from '../../src/testkit/providers/scenarios/runtimeHelpers';
import {
    enqueueSessionPromptForScenario,
    waitForAssistantMessageContaining,
    waitForSessionActive,
} from '../../src/testkit/providers/scenarios/sessionRuntime';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { fetchAllMessages, fetchSessionV2, type SessionMessageRow, type SessionV2ById } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

/**
 * QA-E-01 / QA-E-02 / QA-E-04 — the same-Session cross-Agent transition proven
 * end to end through a real server + daemon + CLI loop with FAKE Agents. No
 * stack, no Agent credentials, no paid traffic.
 *
 * The targets are fake-Gemini(ACP) and a qualified fake-Pi native runtime,
 * each replacing fake-Claude under the same daemon. The deciding property is
 * Agent-agnostic: the same Session row keeps its identity while its runtime
 * Agent is replaced, exactly one divider is appended, and the submitted localId
 * is admitted exactly once.
 *
 * Strict stop-before-target-effect ORDERING is owned by the coordinator unit
 * test (`sessionAgentTransitionCoordinator.stop.test.ts`); this file proves the
 * composed outcome, including that the source runtime is gone afterwards.
 */

const run = createRunDirs({ runLabel: 'core' });

type ProviderEnvParams = Readonly<{
    daemonHomeDir: string;
    fakeBinDir: string;
    fakeClaudePath: string;
    fakeClaudeLogPath: string;
    fakeGeminiPath: string;
    fakeGeminiLogPath: string;
    serverBaseUrl: string;
}>;

function createProviderEnv(params: ProviderEnvParams): Record<string, string> {
    return {
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: params.daemonHomeDir,
        HAPPIER_SERVER_URL: params.serverBaseUrl,
        HAPPIER_WEBAPP_URL: params.serverBaseUrl,
        HAPPIER_CLAUDE_PATH: params.fakeClaudePath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG: params.fakeClaudeLogPath,
        HAPPIER_GEMINI_PATH: params.fakeGeminiPath,
        HAPPIER_E2E_GEMINI_LOG: params.fakeGeminiLogPath,
        GEMINI_API_KEY: 'e2e-fake-gemini-api-key',
        PATH: `${params.fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
    };
}

function createClaudeCodexProviderEnv(params: Readonly<{
    daemonHomeDir: string;
    fakeClaudeLogPath: string;
    fakeClaudePath: string;
    fakeCodexAppServerPath: string;
    serverBaseUrl: string;
}>): Record<string, string> {
    return {
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: params.daemonHomeDir,
        HAPPIER_SERVER_URL: params.serverBaseUrl,
        HAPPIER_WEBAPP_URL: params.serverBaseUrl,
        HAPPIER_CLAUDE_PATH: params.fakeClaudePath,
        // The composed assertion reads the target's real prompt. The default
        // fixture log only retains a preview, which can omit the admitted input
        // after a bounded replay seed.
        HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
        HAPPIER_E2E_FAKE_CLAUDE_LOG: params.fakeClaudeLogPath,
        HAPPIER_CODEX_PATH: params.fakeCodexAppServerPath,
        HAPPIER_CODEX_APP_SERVER_BIN: params.fakeCodexAppServerPath,
        HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '2000',
        HAPPIER_CODEX_EXECUTION_RUN_TRANSPORT: 'appServer',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    };
}

async function writeFakeGeminiAcpCli(params: Readonly<{
    fakeGeminiLogPath: string;
    fakeGeminiPath: string;
}>): Promise<void> {
    const { sdkEntry: acpSdkEntry, agentAppAdapterEntry } = resolveAcpSdkTestRuntime(repoRootDir());
    await writeFile(
        params.fakeGeminiPath,
        `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Readable, Writable } from "node:stream";
import { connectAcpTestAgentApp } from ${JSON.stringify(agentAppAdapterEntry)};

if (process.argv.includes("--help")) {
  process.stdout.write("fake gemini usage --acp\\n");
  process.exit(0);
}

function log(line) {
  const p = process.env.HAPPIER_E2E_GEMINI_LOG;
  if (p) appendFileSync(p, JSON.stringify({ ts: Date.now(), ...line }) + "\\n", "utf8");
}

function promptText(blocks) {
  return Array.isArray(blocks)
    ? blocks.map((b) => b && typeof b === "object" && b.type === "text" ? String(b.text || "") : "").join("\\n")
    : "";
}

const acp = await import(pathToFileURL(${JSON.stringify(acpSdkEntry)}).href);

class FakeGeminiAgent {
  connection;
  constructor(connection) { this.connection = connection; }

  async initialize(_params) {
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true },
      authMethods: [{ id: "oauth-personal" }, { id: "gemini-api-key" }],
    };
  }

  async authenticate(_params) { return {}; }

  async newSession(_params) {
    const sessionId = randomUUID();
    log({ kind: "newSession", sessionId });
    return { sessionId };
  }

  async loadSession(params) {
    const sessionId = String(params?.sessionId || "");
    log({ kind: "loadSession", sessionId });
    return {};
  }

  async prompt(params) {
    const text = promptText(params.prompt);
    log({ kind: "prompt", text });
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "FAKE_GEMINI_OK_" + Date.now() },
      },
    });
    log({ kind: "promptReturn", marker: "FAKE_GEMINI_OK", stopReason: "end_turn" });
    return { stopReason: "end_turn" };
  }

  async cancel(_params) {}
}

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const connection = connectAcpTestAgentApp({ acp, stream, createAgent: (client) => new FakeGeminiAgent(client) });
await connection.closed;
`,
        'utf8',
    );
    await chmod(params.fakeGeminiPath, 0o755);
}

/** Pi's native JSON-stream process is the provider boundary; the host runtime stays real. */
async function writeFakePiCli(path: string, logPath: string): Promise<void> {
    const source = `
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
if (process.argv.includes('--version')) { console.log('0.82.1'); process.exit(0); }
if (process.argv.includes('--help')) { console.log('fake Pi --mode rpc'); process.exit(0); }
const logPath = ${JSON.stringify(logPath)};
const send = record => process.stdout.write(JSON.stringify(record) + '\\n');
const state = { sessionId: 'qualified-pi-session', isStreaming: false, isCompacting: false,
  model: { id: 'fake-model', provider: 'openai', name: 'Fake Pi model' } };
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const request = JSON.parse(line);
  const data = request.type === 'get_state' ? state : request.type === 'get_commands' ? { commands: [] } : {};
  send({ type: 'response', id: request.id, command: request.type, success: true, data });
  if (request.type !== 'prompt') return;
  appendFileSync(logPath, JSON.stringify({ ts: Date.now(), kind: 'prompt', text: request.message }) + '\\n');
  const message = { role: 'assistant', content: [{ type: 'text', text: 'FAKE_PI_OK_' + Date.now() }],
    api: 'openai-responses', provider: 'openai', model: 'fake-model', stopReason: 'stop', timestamp: Date.now() };
  send({ type: 'agent_start' });
  send({ type: 'message_start', message });
  send({ type: 'message_end', message });
  send({ type: 'agent_end', messages: [message] });
});
`;
    if (process.platform === 'win32') {
        const scriptPath = `${path}.cjs`;
        await writeFile(scriptPath, source, 'utf8');
        await writeFile(`${path}.cmd`, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8');
    } else {
        await writeFile(path, `#!${process.execPath}\n${source}`, 'utf8');
        await chmod(path, 0o755);
    }
}

function readTransitionSession(credentials: StoredCredentials, rawSession: SessionV2ById) {
    return openSessionForRead({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
}

function decodeRow(row: SessionMessageRow, ctx: SessionEncryptionContext): unknown {
    return openSessionMessageContent({ mode: 'e2ee', ctx, content: row.content });
}

async function readJsonlEvents(path: string): Promise<Array<Record<string, unknown>>> {
    let raw: string;
    try {
        raw = await readFile(path, 'utf8');
    } catch {
        return [];
    }
    return raw
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .flatMap((line) => {
            try {
                const parsed: unknown = JSON.parse(line);
                return parsed && typeof parsed === 'object' ? [parsed as Record<string, unknown>] : [];
            } catch {
                return [];
            }
        });
}

function readEventTimestamp(event: Record<string, unknown>): number {
    const ts = event.ts;
    return typeof ts === 'number' && Number.isFinite(ts) ? ts : 0;
}

function readCodexTurnInputText(params: Record<string, unknown> | null | undefined): string {
    const input = params?.input;
    if (!Array.isArray(input)) return '';
    return input.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
        const text = (entry as { text?: unknown }).text;
        return typeof text === 'string' ? [text] : [];
    }).join('\n');
}

function readCodexThreadId(params: Record<string, unknown> | null | undefined): string | null {
    const threadId = params?.threadId;
    return typeof threadId === 'string' && threadId.length > 0 ? threadId : null;
}

describe('core e2e: same-Session cross-Agent transition', () => {
    let server: StartedServer | null = null;
    let daemon: StartedDaemon | null = null;
    let daemonHomeDir: string | null = null;
    let detachedWorkspaceDir: string | null = null;
    let ui: ReturnType<typeof createUserScopedSocketCollector> | null = null;

    afterEach(async () => {
        ui?.close();
        ui = null;
        if (daemonHomeDir) {
            await stopDaemonFromHomeDir(daemonHomeDir).catch(() => {});
            daemonHomeDir = null;
        }
        await daemon?.stop().catch(() => {});
        daemon = null;
        if (detachedWorkspaceDir) {
            await rm(detachedWorkspaceDir, { recursive: true, force: true });
            detachedWorkspaceDir = null;
        }
        await server?.stop().catch(() => {});
        server = null;
    });

    it.each([
        { selectedAgentId: 'gemini', runtimeAgentId: 'gemini', reply: 'FAKE_GEMINI_OK_' },
        { selectedAgentId: 'happier.agent.pi/pi', runtimeAgentId: 'pi', reply: 'FAKE_PI_OK_' },
    ])('keeps the Session, appends exactly one divider, and admits the exact localId once ($selectedAgentId)', async target => {
        const testDir = run.testDir(`agent-transition-${randomUUID()}`);
        server = await startServerLight({ testDir, dbProvider: 'sqlite' });
        const auth = await createTestAuth(server.baseUrl);

        daemonHomeDir = resolve(join(testDir, 'daemon-home'));
        // An empty workspace must stay outside the worker checkout's Git repository.
        const workspaceDir = await mkdtemp(join(tmpdir(), 'happier-transition-'));
        detachedWorkspaceDir = workspaceDir;
        const fakeBinDir = resolve(join(testDir, 'fake-bin'));
        await mkdir(daemonHomeDir, { recursive: true });
        await mkdir(fakeBinDir, { recursive: true });
        const seeded = await seedCliAuthForTestAccount({
            cliHome: daemonHomeDir,
            serverUrl: server.baseUrl,
            auth,
            mode: 'legacy',
        });
        const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({
            auth: { ...auth, token: seeded.token },
            mode: 'legacy',
        }));
        if (!credentials) throw new Error('Expected the daemon fixture credentials');

        const fakeClaudePath = fakeClaudeFixturePath();
        const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
        const fakeGeminiPath = resolve(join(fakeBinDir, 'gemini'));
        const fakeGeminiLogPath = resolve(join(testDir, 'fake-gemini.jsonl'));
        await writeFakeGeminiAcpCli({ fakeGeminiPath, fakeGeminiLogPath });
        const fakePiLogPath = resolve(join(testDir, 'fake-pi.jsonl'));
        await writeFakePiCli(resolve(join(fakeBinDir, 'pi')), fakePiLogPath);
        const targetLogPath = target.runtimeAgentId === 'pi' ? fakePiLogPath : fakeGeminiLogPath;

        const providerEnv = createProviderEnv({
            daemonHomeDir,
            fakeBinDir,
            fakeClaudePath,
            fakeClaudeLogPath,
            fakeGeminiPath,
            fakeGeminiLogPath,
            serverBaseUrl: server.baseUrl,
        });
        if (target.runtimeAgentId === 'pi') {
            providerEnv.PI_CODING_AGENT_DIR = resolve(join(testDir, 'pi-agent'));
            providerEnv.OPENAI_API_KEY = 'e2e-fake-pi-api-key';
            await mkdir(providerEnv.PI_CODING_AGENT_DIR, { recursive: true });
        }
        daemon = await startTestDaemon({
            testDir,
            happyHomeDir: daemonHomeDir,
            env: {
                ...process.env,
                ...providerEnv,
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            },
            snapshotDir: resolve(join(testDir, 'daemon-cli-snapshot')),
        });

        const spawnRes = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
            port: daemon.state.httpPort,
            path: '/spawn-session',
            controlToken: daemon.state.controlToken,
            body: {
                directory: workspaceDir,
                // Required by the current /spawn-session contract: the daemon threads this
                // into the child's env, the child stamps it on its session marker, and the
                // canonical-adoption check rejects the marker without it
                // (`session_marker_canonical_adoption_ownership_mismatch`).
                spawnNonce: randomUUID(),
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                terminal: { mode: 'plain' },
                environmentVariables: providerEnv,
            },
        });
        expect(spawnRes.status).toBe(200);
        expect(spawnRes.data.success).toBe(true);
        const sessionId = spawnRes.data.sessionId;
        if (typeof sessionId !== 'string' || sessionId.length === 0) {
            throw new Error('Missing sessionId from daemon spawn-session');
        }
        const { crypto } = await readTransitionSession(credentials, await fetchSessionV2(server.baseUrl, auth.token, sessionId));
        if (crypto?.mode !== 'e2ee') throw new Error('Could not open the Session content key');
        const sessionCipher = { secret: crypto.ctx.encryptionKey, encryptionVariant: crypto.ctx.encryptionVariant };

        // Drive one real source turn so the transition starts from a Session with
        // history and a live provider runtime, not an empty shell.
        const sourceText = `AGENT_TRANSITION_SOURCE_${randomUUID()}`;
        await enqueueSessionPromptForScenario({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            ...sessionCipher,
            text: sourceText,
        });
        await waitForFakeClaudeInvocation(fakeClaudeLogPath, (invocation) => invocation.mode === 'sdk', {
            timeoutMs: 120_000,
        });
        await waitForAssistantMessageContaining({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            ...sessionCipher,
            requiredSubstring: 'FAKE_CLAUDE_OK_1',
            timeoutMs: 180_000,
        });
        await waitForSessionActive({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            timeoutMs: 60_000,
        });

        const beforeTransition = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
        const messagesBefore = await fetchAllMessages(server.baseUrl, auth.token, sessionId);

        const machineIds = await waitForDaemonMachineIds({
            settingsPath: resolve(join(daemonHomeDir, 'settings.json')),
            timeoutMs: 60_000,
        });
        expect(machineIds.length).toBeGreaterThan(0);
        const machineId = machineIds[0]!;

        ui = createUserScopedSocketCollector(server.baseUrl, auth.token);
        ui.connect();

        const submittedLocalId = `transition-${randomUUID()}`;
        const transitionText = `AGENT_TRANSITION_TARGET_${randomUUID()}`;
        const transitioned = await runCliJson({
            testDir, cliHomeDir: daemonHomeDir, serverUrl: server.baseUrl, webappUrl: server.baseUrl,
            env: { ...process.env, ...providerEnv }, label: 'transition',
            launchOptions: { preferSourceEntrypoint: true },
            args: ['actions', 'invoke', SESSION_AGENT_TRANSITION_ACTION_ID_V1, '--machine-id', machineId, '--yes', '--json',
                '--input-json', JSON.stringify({
                sessionId,
                expectedCurrentAgentId: 'claude',
                selection: { v: 1, agentId: target.selectedAgentId,
                    ...(target.runtimeAgentId === 'pi' ? { modelId: 'openai/fake-model' } : {}) },
                input: { text: transitionText, localId: submittedLocalId, meta: {} },
            })],
            timeoutMs: 300_000,
        });
        expect(transitioned.ok).toBe(true);
        const result = SessionAgentTransitionResultV1Schema.parse(transitioned.data);
        expect(result).toEqual({ type: 'accepted', localId: submittedLocalId });

        // REQ-PRODUCT-01: the Session row itself is untouched.
        const afterTransition = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
        expect(afterTransition.id).toBe(sessionId);
        expect(afterTransition.createdAt).toBe(beforeTransition.createdAt);

        // `flavor` is the declared current-Agent identity written by
        // `projectCurrentAgentSessionView`, and the transition replaces exactly it.
        //
        // Deliberately NOT `JSON.stringify(metadata).toContain('gemini')`. That form
        // asserts only that the document mentions the target Agent SOMEWHERE, and the
        // same projection also writes `runtimeDescriptorV1.agentId`. A cutover that
        // landed the descriptor but not the declared identity therefore satisfies it
        // while the Session still declares `claude` — checked against the real
        // projector, which is why this asserts the key the transition owns.
        const { ownerMetadata: metadataAfter } = await readTransitionSession(credentials, afterTransition);
        expect(metadataAfter?.flavor).toBe(target.runtimeAgentId);
        if (target.runtimeAgentId === 'pi') {
            expect(metadataAfter?.modelSelectionIntentV1).toMatchObject({
                selection: { agentTargetKey: 'agent:happier.agent.pi/pi', modelId: 'openai/fake-model' },
            });
        }

        // Exactly one divider, at the deterministic reserved local ID, carrying the sidecar.
        const messagesAfter = await fetchAllMessages(server.baseUrl, auth.token, sessionId);
        const dividerLocalId = buildSessionAgentTransitionDividerLocalId(submittedLocalId);
        const dividers = messagesAfter.filter((row) => isSessionAgentTransitionDividerLocalId(row.localId));
        expect(dividers).toHaveLength(1);
        const divider = dividers[0]!;
        expect(divider.localId).toBe(dividerLocalId);
        // Read through the protocol's canonical stored-record reader — the same
        // function the server's cutover owner and the daemon's divider-evidence
        // path use — rather than re-deriving the `role:'agent'` / `content.type:'event'`
        // wrapper checks here, where the copy could silently drift from the real one.
        const dividerSidecar = readSessionAgentTransitionDividerFromStoredRecordV1({
          localId: divider.localId,
          record: decodeRow(divider, crypto.ctx),
        });
        expect(dividerSidecar).toEqual({
            v: 1,
            fromAgentId: 'claude',
            toAgentId: target.runtimeAgentId,
            // The departure seq is part of the sidecar, not an optional extra: it is the
            // ONE input that survives the transition, and the bounded away-delta a
            // returning Agent is seeded with is derived from it. Asserting the payload
            // without it let a divider that had LOST the bound pass this gate.
            sourceCutoffSeqInclusive: expect.any(Number),
        });
        // …and it is the real head of the source, not the `?? 0` fallback: it covers
        // everything the departing Agent saw, and stops below the divider itself so
        // the divider is not inside its own bound.
        expect(dividerSidecar?.sourceCutoffSeqInclusive)
            .toBeGreaterThanOrEqual(Math.max(...messagesBefore.map((row) => row.seq)));
        expect(dividerSidecar?.sourceCutoffSeqInclusive).toBeLessThan(divider.seq);

        // QA-E-04 is deliberately NOT asserted here: by the time this RPC returns
        // `accepted` the user's own message has been admitted, and a user message
        // legitimately moves the activity watermark. The divider's own zero effect
        // is proven precisely where it is isolatable — the server integration spec
        // `applySessionAgentTransitionCutover.sqlite.integration.spec.ts` and the
        // client-side unread/activity fold in
        // `apps/ui/sources/sync/domains/messages/messageUserAttention.test.ts`.

        // Source history is preserved, not rewritten.
        for (const before of messagesBefore) {
            expect(messagesAfter.some((row) => row.seq === before.seq)).toBe(true);
        }

        // The target Agent actually runs the admitted input in the SAME Session.
        await waitForAssistantMessageContaining({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            ...sessionCipher,
            requiredSubstring: target.reply,
            afterSeqStart: divider.seq,
            timeoutMs: 180_000,
        });

        // ---- What the TARGET actually received, and when.
        //
        // A composed run that only checks the target's reply is insufficient: `C3` was a
        // real shipped defect in which dev activated the target with ZERO context, and a
        // reply proves only that something ran. These assertions read the target Agent's
        // own recorded prompts and the two logs' timestamps.

        const targetEvents = await readJsonlEvents(targetLogPath);
        const targetPrompts = targetEvents.filter((event) => event.kind === 'prompt');
        expect(targetPrompts.length).toBeGreaterThan(0);
        const targetPromptText = targetPrompts
            .map((event) => (typeof event.text === 'string' ? event.text : ''))
            .join('\n');

        // REQ-INPUT-01 reaches the Agent, not just the Session row: the exact admitted
        // text is what the target was actually prompted with.
        expect(targetPromptText).toContain(transitionText);

        // `C3` regression guard. The target must be able to see the turn the source Agent
        // already ran in this same Session. BOTH halves are required: the coordinator asks
        // the Replay owner with `strategy: 'recent_messages'`, so the brief is the
        // transcript tail rather than a summary, and both roles are rendered into it.
        //
        // Deliberately NOT asserted by length. The ACP prompt always carries the Happier
        // system preamble, so `length > transitionText.length` holds even for a target
        // that received ZERO context — measured, not assumed: under a seed-removal break
        // the observed zero-context prompt was 2 199 chars against 2 711 for the seeded
        // one, so the length comparison passed while these `toContain`s failed.
        expect(targetPromptText).toContain(sourceText);
        expect(targetPromptText).toContain('FAKE_CLAUDE_OK_1');

        // The context is a PREFIX seed, not a trailing artifact: `buildProviderPromptWithReplaySeed`
        // composes `${seedText}\n\n${userText}`, so the source history has to reach the
        // Agent before the input it is context for. (`indexOf` alone would accept an
        // absent seed as -1; the two assertions above already exclude that.)
        expect(targetPromptText.indexOf(sourceText)).toBeLessThan(targetPromptText.indexOf(transitionText));

        // Ordering: the source Agent is finished before the target produces its first
        // effect. §7.2/§7.4 confirm the stop before cutover and activate only after it,
        // so no source activity may be recorded at or after the target's first prompt.
        // (The strict per-step call order is owned by the coordinator unit test; this is
        // the composed, cross-process form of the same invariant.)
        const sourceTimestamps = (await readJsonlEvents(fakeClaudeLogPath))
            .map(readEventTimestamp)
            .filter((value) => value > 0);
        const targetPromptTimestamps = targetPrompts
            .map(readEventTimestamp)
            .filter((value) => value > 0);
        expect(sourceTimestamps.length).toBeGreaterThan(0);
        expect(targetPromptTimestamps.length).toBeGreaterThan(0);
        expect(Math.max(...sourceTimestamps)).toBeLessThan(Math.min(...targetPromptTimestamps));

        // The same ordering has to hold in the durable transcript the user reads: the
        // divider precedes the target's first output.
        const messagesFinal = await fetchAllMessages(server.baseUrl, auth.token, sessionId);
        const targetReplyRow = messagesFinal.find(
            (row) => JSON.stringify(decodeRow(row, crypto.ctx) ?? '').includes(target.reply),
        );
        expect(targetReplyRow).toBeDefined();
        expect(targetReplyRow!.seq).toBeGreaterThan(divider.seq);

        // Still EXACTLY one divider once the target has spoken. The count above is
        // read before activation, so on its own it cannot see a second divider
        // appended by the activation or reconcile path — the same right-claim,
        // wrong-moment shape as the admission assertion below.
        expect(messagesFinal.filter((row) => isSessionAgentTransitionDividerLocalId(row.localId))).toHaveLength(1);

        // REQ-INPUT-01: the exact submitted localId is admitted once, not duplicated.
        //
        // Asserted HERE, not at `accepted`. That arm claims canonical PENDING-QUEUE
        // admission and nothing more — `admitExactInput` calls `sendSessionMessage`
        // with `wait: false`, which enqueues into pending v2; the transcript row only
        // appears once the target drains the queue. Asserted at the RPC boundary this
        // reads an empty transcript. The target has replied by this point, so the row
        // is durable, and it has to land after the boundary the divider drew.
        const admitted = messagesFinal.filter((row) => row.localId === submittedLocalId);
        expect(admitted).toHaveLength(1);
        expect(admitted[0]!.seq).toBeGreaterThan(divider.seq);

        // The source runtime is gone: the daemon tracks only the target child now.
        await waitFor(async () => {
            const list = await daemonControlPostJson<{ children?: Array<{ happySessionId?: string }> }>({
                port: daemon!.state.httpPort,
                path: '/list',
                controlToken: daemon!.state.controlToken,
            });
            const children = list.data.children ?? [];
            return children.filter((child) => child.happySessionId === sessionId).length <= 1;
        }, { timeoutMs: 60_000, context: 'exactly one tracked runtime for the transitioned Session' });
    }, 600_000);

    // MATRIX-1110 row 74: continuation after a real alternate-Agent cutover and Stop.
    it('wakes the current qualified Pi Agent in the same Session after Stop', async () => {
        const testDir = run.testDir(`current-agent-recovery-${randomUUID()}`);
        const fakeBinDir = join(testDir, 'fake-bin');
        await mkdir(fakeBinDir, { recursive: true });
        const piLog = join(testDir, 'pi.jsonl');
        const claudeLog = join(testDir, 'claude.jsonl');
        await writeFakePiCli(join(fakeBinDir, 'pi'), piLog);
        const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
        let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
        let person: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
        let journeyFailure: unknown;
        try {
            fixture = await startProjectDaemonFixture({ testDir, serverEnv: { ...process.env, DATABASE_URL: database.homeDatabaseUrl } });
            const account = await fixture.createAccount('continuation-owner');
            const providerEnvironment = {
                ...process.env,
                HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(), HAPPIER_E2E_FAKE_CLAUDE_LOG: claudeLog,
                HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
                PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
                PI_CODING_AGENT_DIR: join(testDir, 'pi-agent'), OPENAI_API_KEY: 'synthetic-pi-key',
                ANTHROPIC_API_KEY: 'synthetic-claude-key',
            };
            const machine = await fixture.enrollDaemon(account, { env: providerEnvironment });
            person = await connectUiPersonActionClient({ serverUrl: fixture.server.baseUrl,
                accountSecret: account.auth.accountSigningSeed });
            await waitFor(() => person!.isAccountReady() && person!.isMachineActive(machine.target.machineId),
                { timeoutMs: 60_000 });
            const updatedAtMs = Date.now();
            const capabilitySelection = { mcp: { managedServersEnabled: false, happierToolsEnabled: false,
                forceIncludeServerIds: [], forceExcludeServerIds: [] } };
            const spawned = await account.execute('session.spawn_new', {
                executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                permissionMode: 'read-only', approvalProfileId: null,
                configuration: { mode: { value: null, updatedAtMs },
                    model: { value: null, updatedAtMs, selectionSource: 'explicit' },
                    permissionIntent: { value: 'read-only', updatedAtMs }, options: {} },
                connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' }, capabilitySelection,
                environmentVariables: providerEnvironment,
            });
            expect(spawned, JSON.stringify(spawned)).toMatchObject({ ok: true });
            if (!spawned.ok) throw new Error('Initial Session creation refused');
            const created = SessionSpawnNewActionResultV1Schema.parse(spawned.result);
            if (created.type !== 'success') throw new Error(JSON.stringify(created));
            const { sessionId } = created;
            const before = await fetchSessionV2(fixture.server.baseUrl, account.auth.token, sessionId);
            const context = { surface: 'ui' as const, authority: 'present_user' as const,
                serverId: person.serverId, actionCaller: { kind: 'host' as const }, defaultSessionId: sessionId };
            const sourceText = `SOURCE_HISTORY_${randomUUID()}`;
            expect(await person.execute('session.message.send', { sessionId, message: sourceText }, context))
                .toMatchObject({ ok: true });
            await waitForFakeClaudeUserText(claudeLog, text => text.includes(sourceText), { timeoutMs: 120_000 });
            await waitFor(async () => (await fetchSessionV2(fixture!.server.baseUrl, account.auth.token, sessionId)).latestTurnStatus === 'completed',
                { timeoutMs: 120_000, context: 'source Claude turn settles before Agent transition' });
            const targetText = `ALTERNATE_AGENT_${randomUUID()}`;
            const transitioned = await person.executeConfirmed('session.agent.transition', {
                sessionId, expectedCurrentAgentId: 'claude',
                selection: { v: 1, agentId: 'happier.agent.pi/pi', modelId: 'openai/fake-model' },
                input: { text: targetText, localId: `transition-${randomUUID()}`, meta: {} },
            }, context);
            expect(transitioned, JSON.stringify(transitioned)).toMatchObject({ ok: true });
            await waitFor(async () => (await readJsonlEvents(piLog)).some(row => typeof row.text === 'string'
                && row.text.includes(targetText) && row.text.includes(sourceText)), { timeoutMs: 120_000 });
            expect(await account.readSessionMetadata(sessionId)).toMatchObject({ flavor: 'pi',
                mcpSelectionV1: { v: 1, ...capabilitySelection.mcp } });
            expect(await person.executeConfirmed('session.stop', { sessionId }, context)).toMatchObject({ ok: true });
            await waitFor(async () => !(await fetchSessionV2(fixture!.server.baseUrl, account.auth.token, sessionId)).active,
                { timeoutMs: 60_000 });
            const recoveryText = `CURRENT_AGENT_RECOVERY_${randomUUID()}`;
            const sent = await person.execute('session.message.send', { sessionId, message: recoveryText,
                requestedAction: { v: 1, kind: 'send_now' } }, context);
            expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
            await waitFor(async () => (await readJsonlEvents(piLog)).some(row => typeof row.text === 'string'
                && row.text.includes(recoveryText)), { timeoutMs: 120_000 });
            const after = await fetchSessionV2(fixture.server.baseUrl, account.auth.token, sessionId);
            expect(after).toMatchObject({ id: sessionId, createdAt: before.createdAt, active: true });
            expect(await account.readSessionMetadata(sessionId)).toMatchObject({ flavor: 'pi',
                mcpSelectionV1: { v: 1, ...capabilitySelection.mcp } });

            // Explicit Resume followed by ordinary Composer input is a distinct
            // lifecycle path from sending directly to the stopped Session above.
            expect(await person.executeConfirmed('session.stop', { sessionId }, context)).toMatchObject({ ok: true });
            await waitFor(async () => !(await fetchSessionV2(fixture!.server.baseUrl, account.auth.token, sessionId)).active,
                { timeoutMs: 60_000 });
            const resumed = await person.execute('session.open', { sessionId, intent: 'resume' }, context);
            expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
            await waitFor(async () => (await fetchSessionV2(fixture!.server.baseUrl, account.auth.token, sessionId)).active,
                { timeoutMs: 60_000 });
            const composerText = `POST_RESUME_COMPOSER_${randomUUID()}`;
            const composerSend = await person.execute('session.message.send', {
                sessionId, message: composerText, messageMeta: { permissionMode: 'read-only' },
            }, context);
            expect(composerSend, JSON.stringify(composerSend)).toMatchObject({ ok: true });
            await waitFor(async () => (await readJsonlEvents(piLog)).some(row => typeof row.text === 'string'
                && row.text.includes(composerText)), { timeoutMs: 120_000 });
            expect(await fetchSessionV2(fixture.server.baseUrl, account.auth.token, sessionId))
                .toMatchObject({ id: sessionId, createdAt: before.createdAt, active: true });
            expect(await account.readSessionMetadata(sessionId)).toMatchObject({ flavor: 'pi' });
        } catch (error) {
            journeyFailure = error;
            throw error;
        } finally {
            const failures: unknown[] = [];
            for (const cleanup of [() => person?.close(), () => fixture?.stop(), () => database.stop()]) {
                try { await cleanup(); } catch (error) { failures.push(error); }
            }
            if (failures.length) {
                const errors = [...(journeyFailure ? [journeyFailure] : []), ...failures];
                const messages = errors.flatMap(error => error instanceof AggregateError ? error.errors : [error])
                    .map(error => error instanceof Error ? error.message : String(error));
                throw new AggregateError(errors, `Continuation journey/cleanup failed: ${messages.join('; ')}`);
            }
        }
    }, 600_000);

    it('returns through the exact Codex app-server thread without duplicating a retried Claude-to-Codex input', async () => {
        const testDir = run.testDir(`agent-transition-codex-claude-codex-${randomUUID()}`);
        server = await startServerLight({ testDir, dbProvider: 'sqlite' });
        const auth = await createTestAuth(server.baseUrl);

        daemonHomeDir = resolve(join(testDir, 'daemon-home'));
        const workspaceDir = await mkdtemp(join(tmpdir(), 'happier-transition-'));
        detachedWorkspaceDir = workspaceDir;
        await mkdir(daemonHomeDir, { recursive: true });
        const seeded = await seedCliAuthForTestAccount({
            cliHome: daemonHomeDir,
            serverUrl: server.baseUrl,
            auth,
            mode: 'legacy',
        });
        const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({
            auth: { ...auth, token: seeded.token },
            mode: 'legacy',
        }));
        if (!credentials) throw new Error('Expected the daemon fixture credentials');

        const fakeClaudePath = fakeClaudeFixturePath();
        const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
        const requestLogPath = resolve(join(testDir, 'fake-codex-app-server.requests.jsonl'));
        const fakeCodexAppServerPath = await writeFakeCodexAppServerScript({
            dir: testDir,
            requestLogPath,
            // A logged resume request alone can be a prompt-transport lookalike.
            // The fake provider rejects every other native id, so a green target
            // turn proves the app-server accepted this exact returning identity.
            expectedResumeThreadId: 'thread-started',
        });
        const providerEnv = createClaudeCodexProviderEnv({
            daemonHomeDir,
            fakeClaudeLogPath,
            fakeClaudePath,
            fakeCodexAppServerPath,
            serverBaseUrl: server.baseUrl,
        });
        daemon = await startTestDaemon({
            testDir,
            happyHomeDir: daemonHomeDir,
            env: {
                ...process.env,
                ...providerEnv,
            },
            snapshotDir: resolve(join(testDir, 'daemon-cli-snapshot')),
        });

        const spawnRes = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
            port: daemon.state.httpPort,
            path: '/spawn-session',
            controlToken: daemon.state.controlToken,
            body: {
                directory: workspaceDir,
                agent: 'codex',
                spawnNonce: randomUUID(),
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                codexBackendMode: 'appServer',
                terminal: { mode: 'plain' },
                environmentVariables: providerEnv,
            },
        });
        expect(spawnRes.status).toBe(200);
        expect(spawnRes.data.success).toBe(true);
        const sessionId = spawnRes.data.sessionId;
        if (typeof sessionId !== 'string' || sessionId.length === 0) {
            throw new Error('Missing sessionId from daemon spawn-session');
        }
        const { crypto } = await readTransitionSession(credentials, await fetchSessionV2(server.baseUrl, auth.token, sessionId));
        if (crypto?.mode !== 'e2ee') throw new Error('Could not open the Session content key');
        const sessionCipher = { secret: crypto.ctx.encryptionKey, encryptionVariant: crypto.ctx.encryptionVariant };

        // Start with a real Codex turn. Its native identity must be persisted
        // before the first cutover can capture it for the later native return.
        const codexSourceText = `AGENT_TRANSITION_CODEX_SOURCE_${randomUUID()}`;
        await enqueueSessionPromptForScenario({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            ...sessionCipher,
            text: codexSourceText,
        });
        await waitFor(async () => {
            const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
            return requests.some((request) => request.method === 'turn/start'
                && readCodexTurnInputText(request.params).includes(codexSourceText));
        }, { timeoutMs: 60_000, context: 'initial Codex app-server turn receives the source input' });
        await waitForSessionActive({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            timeoutMs: 60_000,
        });

        let initialCodexThreadId: string | null = null;
        await waitFor(async () => {
            const snapshot = await fetchSessionV2(server!.baseUrl, auth.token, sessionId);
            const { ownerMetadata: metadata } = await readTransitionSession(credentials, snapshot);
            const threadId = typeof metadata?.codexSessionId === 'string' ? metadata.codexSessionId : null;
            if (metadata?.flavor !== 'codex' || !threadId) return false;
            initialCodexThreadId = threadId;
            return true;
        }, { timeoutMs: 60_000, context: 'initial Codex native thread identity is published' });
        if (!initialCodexThreadId) throw new Error('Initial Codex native thread identity was not published');
        expect(initialCodexThreadId).toBe('thread-started');

        const beforeFirstCutover = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
        const messagesBeforeFirstCutover = await fetchAllMessages(server.baseUrl, auth.token, sessionId);

        const machineIds = await waitForDaemonMachineIds({
            settingsPath: resolve(join(daemonHomeDir, 'settings.json')),
            timeoutMs: 60_000,
        });
        expect(machineIds.length).toBeGreaterThan(0);
        const machineId = machineIds[0]!;
        async function invokeTransition(label: string, input: Omit<SessionAgentTransitionRequestV1, 'v'>) {
            const outcome = await runCliJson({
                testDir, cliHomeDir: daemonHomeDir!, serverUrl: server!.baseUrl, webappUrl: server!.baseUrl,
                env: { ...process.env, ...providerEnv }, label,
                launchOptions: { preferSourceEntrypoint: true },
                args: ['actions', 'invoke', SESSION_AGENT_TRANSITION_ACTION_ID_V1, '--machine-id', machineId, '--yes', '--json',
                    '--input-json', JSON.stringify(input)],
                timeoutMs: 300_000,
                acceptedExitCodes: [1, 2],
            });
            const failure = outcome.error;
            const code = failure && typeof failure === 'object' && 'code' in failure && typeof failure.code === 'string'
                ? failure.code
                : 'no_error_code';
            expect(outcome.ok, `${label}: ${code}`).toBe(true);
            return SessionAgentTransitionResultV1Schema.parse(outcome.data);
        }

        const toClaudeLocalId = `transition-to-claude-${randomUUID()}`;
        const toClaudeText = `AGENT_TRANSITION_TO_CLAUDE_${randomUUID()}`;
        const toClaude = await invokeTransition('codex-to-claude', {
            sessionId,
            expectedCurrentAgentId: 'codex',
            selection: { v: 1, agentId: 'claude' },
            input: { text: toClaudeText, localId: toClaudeLocalId, meta: {} },
        });
        expect(toClaude).toEqual({ type: 'accepted', localId: toClaudeLocalId });

        const afterClaudeCutover = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
        expect(afterClaudeCutover.id).toBe(sessionId);
        expect(afterClaudeCutover.createdAt).toBe(beforeFirstCutover.createdAt);
        const { ownerMetadata: claudeMetadata } = await readTransitionSession(credentials, afterClaudeCutover);
        expect(claudeMetadata?.flavor).toBe('claude');

        const messagesAfterClaudeCutover = await fetchAllMessages(server.baseUrl, auth.token, sessionId);
        const toClaudeDividerLocalId = buildSessionAgentTransitionDividerLocalId(toClaudeLocalId);
        const toClaudeDivider = messagesAfterClaudeCutover.find((row) => row.localId === toClaudeDividerLocalId);
        expect(toClaudeDivider).toBeDefined();
        expect(readSessionAgentTransitionDividerFromStoredRecordV1({
            localId: toClaudeDivider!.localId,
            record: decodeRow(toClaudeDivider!, crypto.ctx),
        })).toEqual({
            v: 1,
            fromAgentId: 'codex',
            toAgentId: 'claude',
            sourceCutoffSeqInclusive: expect.any(Number),
        });
        expect(toClaudeDivider!.seq).toBeGreaterThanOrEqual(Math.max(...messagesBeforeFirstCutover.map((row) => row.seq)));

        const claudeInvocation = await waitForFakeClaudeInvocation(
            fakeClaudeLogPath,
            (invocation) => invocation.mode === 'sdk',
            { timeoutMs: 120_000 },
        );
        const claudeTargetPrompt = await waitForFakeClaudeUserText(
            fakeClaudeLogPath,
            (text) => text.includes(codexSourceText) && text.includes(toClaudeText),
            { invocationId: claudeInvocation.invocationId, timeoutMs: 120_000 },
        );
        // The reverse Codex -> Claude leg is a real provider prompt with the
        // source turn as a prefix, not a Session-only transcript projection.
        expect(claudeTargetPrompt.indexOf(codexSourceText)).toBeLessThan(claudeTargetPrompt.indexOf(toClaudeText));
        await waitForAssistantMessageContaining({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            ...sessionCipher,
            requiredSubstring: 'FAKE_CLAUDE_OK_1',
            afterSeqStart: toClaudeDivider!.seq,
            timeoutMs: 180_000,
        });

        const toCodexLocalId = `transition-to-codex-${randomUUID()}`;
        const toCodexText = `AGENT_TRANSITION_TO_CODEX_${randomUUID()}`;
        const toCodexRequest = {
            sessionId,
            expectedCurrentAgentId: 'claude' as const,
            selection: { v: 1 as const, agentId: 'codex' as const },
            input: { text: toCodexText, localId: toCodexLocalId, meta: {} },
        };
        const toCodex = await invokeTransition('claude-to-codex', toCodexRequest);
        expect(toCodex).toEqual({ type: 'accepted', localId: toCodexLocalId });

        const afterCodexReturn = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
        expect(afterCodexReturn.id).toBe(sessionId);
        expect(afterCodexReturn.createdAt).toBe(beforeFirstCutover.createdAt);
        const { ownerMetadata: codexMetadata } = await readTransitionSession(credentials, afterCodexReturn);
        expect(codexMetadata?.flavor).toBe('codex');
        expect(codexMetadata?.codexSessionId).toBe(initialCodexThreadId);

        const messagesAfterCodexReturn = await fetchAllMessages(server.baseUrl, auth.token, sessionId);
        const toCodexDividerLocalId = buildSessionAgentTransitionDividerLocalId(toCodexLocalId);
        const toCodexDivider = messagesAfterCodexReturn.find((row) => row.localId === toCodexDividerLocalId);
        expect(toCodexDivider).toBeDefined();
        const toCodexDividerPayload = readSessionAgentTransitionDividerFromStoredRecordV1({
            localId: toCodexDivider!.localId,
            record: decodeRow(toCodexDivider!, crypto.ctx),
        });
        expect(toCodexDividerPayload).toEqual({
            v: 1,
            fromAgentId: 'claude',
            toAgentId: 'codex',
            sourceCutoffSeqInclusive: expect.any(Number),
            returningAgentLastSeenSeqInclusive: expect.any(Number),
        });
        // The native return starts after Codex's departure, before Claude's divider and turn.
        expect(toCodexDividerPayload?.returningAgentLastSeenSeqInclusive)
            .toBeGreaterThanOrEqual(Math.max(...messagesBeforeFirstCutover.map((row) => row.seq)));
        expect(toCodexDividerPayload?.returningAgentLastSeenSeqInclusive).toBeLessThan(toClaudeDivider!.seq);

        let codexRequests = await readFakeCodexAppServerRequestLog(requestLogPath);
        await waitFor(async () => {
            codexRequests = await readFakeCodexAppServerRequestLog(requestLogPath);
            const resumeIndex = codexRequests.findIndex((request) => request.method === 'thread/resume'
                && readCodexThreadId(request.params) === initialCodexThreadId);
            const targetTurnIndex = codexRequests.findIndex((request) => request.method === 'turn/start'
                && readCodexThreadId(request.params) === initialCodexThreadId
                && readCodexTurnInputText(request.params).includes(toCodexText));
            return resumeIndex >= 0 && targetTurnIndex > resumeIndex;
        }, { timeoutMs: 120_000, context: 'Codex app-server strictly resumes the recorded native thread before the return turn' });

        const returnedTurn = codexRequests.find((request) => request.method === 'turn/start'
            && readCodexThreadId(request.params) === initialCodexThreadId
            && readCodexTurnInputText(request.params).includes(toCodexText));
        expect(returnedTurn).toBeDefined();
        const returnedPrompt = readCodexTurnInputText(returnedTurn!.params);
        // This is the required real-process Claude -> Codex direction: exact
        // admitted input plus source-Claude history reaches the app-server.
        expect(returnedPrompt).toContain(toClaudeText);
        expect(returnedPrompt).toContain('FAKE_CLAUDE_OK_1');
        expect(returnedPrompt).toContain(toCodexText);
        expect(returnedPrompt.indexOf(toClaudeText)).toBeLessThan(returnedPrompt.indexOf(toCodexText));
        expect(returnedPrompt.indexOf('FAKE_CLAUDE_OK_1')).toBeLessThan(returnedPrompt.indexOf(toCodexText));

        await waitForAssistantMessageContaining({
            baseUrl: server.baseUrl,
            token: auth.token,
            sessionId,
            ...sessionCipher,
            requiredSubstring: 'reply:',
            afterSeqStart: toCodexDivider!.seq,
            timeoutMs: 180_000,
        });
        const messagesAfterReturnedTurn = await fetchAllMessages(server.baseUrl, auth.token, sessionId);
        expect(messagesAfterReturnedTurn.filter((row) => isSessionAgentTransitionDividerLocalId(row.localId))).toHaveLength(2);
        expect(messagesAfterReturnedTurn.filter((row) => row.localId === toCodexDividerLocalId)).toHaveLength(1);
        expect(messagesAfterReturnedTurn.filter((row) => row.localId === toCodexLocalId)).toHaveLength(1);
        const returnedReply = messagesAfterReturnedTurn.find((row) => row.seq > toCodexDivider!.seq
            && JSON.stringify(decodeRow(row, crypto.ctx) ?? '').includes('reply:'));
        expect(returnedReply).toBeDefined();

        // Retry the exact same request after its first response. This is the
        // retry/lost-ack-safe shape the coordinator reconciles: it must not
        // append a second divider, re-admit the localId, or start another turn.
        const targetTurnCountBeforeRetry = codexRequests.filter((request) => request.method === 'turn/start'
            && readCodexThreadId(request.params) === initialCodexThreadId
            && readCodexTurnInputText(request.params).includes(toCodexText)).length;
        const retry = await invokeTransition('retry-claude-to-codex', toCodexRequest);
        expect(retry).toEqual({ type: 'accepted', localId: toCodexLocalId });

        let stableRetryReads = 0;
        await waitFor(async () => {
            const rows = await fetchAllMessages(server!.baseUrl, auth.token, sessionId);
            const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
            const stable = rows.filter((row) => isSessionAgentTransitionDividerLocalId(row.localId)).length === 2
                && rows.filter((row) => row.localId === toCodexDividerLocalId).length === 1
                && rows.filter((row) => row.localId === toCodexLocalId).length === 1
                && requests.filter((request) => request.method === 'turn/start'
                    && readCodexThreadId(request.params) === initialCodexThreadId
                    && readCodexTurnInputText(request.params).includes(toCodexText)).length === targetTurnCountBeforeRetry;
            stableRetryReads = stable ? stableRetryReads + 1 : 0;
            return stableRetryReads >= 3;
        }, { timeoutMs: 30_000, intervalMs: 250, context: 'retry leaves one divider, one input, and one returned Codex turn' });
    }, 900_000);
});
