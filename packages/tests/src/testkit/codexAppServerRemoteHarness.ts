import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createTempDirHandle } from './fs/tempDir';
import { createTestAuth, type TestAuth } from './auth';
import { startHttpRequestRecordingProxy } from './httpRequestRecordingProxy';
import { seedCliAuthForTestAccount } from './cliAuth';
import { startAttachedCli } from './startAttachedCli.js';
import { resolveDaemonStartupPhaseTimeoutMs } from './daemon/daemon';
import { writeTestManifestForServer } from './manifestForServer';
import { encryptLegacyBase64 } from './messageCrypto';
import { startServerLight, type StartedServer } from './process/serverLight';
import { createSessionWithCiphertexts, fetchSessionV2, type SessionV2 } from './sessions';
import { waitFor } from './timing';

export const FAKE_CODEX_APP_SERVER_VERSION = '0.162.1';

export type FakeCodexAppServerRequest = Readonly<{
  method?: string;
  params?: Record<string, unknown> | null;
  terminal?: Readonly<{ tmux: string | null; pane: string | null }>;
}>;

export type FakeCodexAppServerGoal = Readonly<{
  threadId: string;
  objective: string;
  status: 'active' | 'paused' | 'budgetLimited' | 'complete';
  tokenBudget?: number | null;
  tokensUsed?: number;
  timeUsedSeconds?: number;
}>;

export type FakeCodexAppServerVendorPlugin = Readonly<{
  id: string;
  name: string;
  displayName?: string;
  description?: string;
  mentionPath: string;
  installed: boolean;
  enabled: boolean;
}>;

export type FakeCodexAppServerSkill = Readonly<{
  name: string;
  displayName?: string;
  description?: string;
  path: string;
  enabled: boolean;
}>;

function createDefaultFakeCodexVendorPlugins(): FakeCodexAppServerVendorPlugin[] {
  return [
    {
      id: 'reviewer@codex',
      name: 'reviewer',
      displayName: 'Reviewer',
      description: 'Review session context from the fake Codex app-server.',
      mentionPath: 'plugin://reviewer@codex',
      installed: true,
      enabled: true,
    },
  ];
}

function createDefaultFakeCodexSkills(dir: string): FakeCodexAppServerSkill[] {
  return [
    {
      name: 'code-review',
      displayName: 'Code Review',
      description: 'Review code with the fake Codex app-server.',
      path: join(dir, 'skills', 'code-review', 'SKILL.md'),
      enabled: true,
    },
  ];
}

export async function writeFakeCodexAppServerScript(params: Readonly<{
  dir: string;
  requestLogPath: string;
  /** Observe the actual provider process terminal for composed spawn tests. */
  captureTerminalEnvironment?: boolean;
  /** Canned vendor output for composed structured-task journeys. */
  assistantReply?: string;
  /** Emit a native background question when this prompt marker is present. */
  asyncQuestionPrompt?: string;
  /** Exact usage from the native provider's rawResponse/completed notification. */
  turnResponseUsage?: Readonly<{ inputTokens: number; outputTokens: number; totalTokens: number }>;
  /** Emit the native modelNotFound variant for this test prompt. */
  refuseModelForPrompt?: string;
  /**
   * Exercise native token rejection: either simulate a vendor 401 for listed
   * tokens, or ask a loopback vendor endpoint with the installed token.
   */
  refusedAccessTokens?: readonly string[] | Readonly<{ vendorUrl: string; readNativeHome?: true; workspaceRoutingRefusal?: Readonly<{ url: string; accessToken: string }> }>;
  /** Ask the stand-in ChatGPT inference endpoint with the installed access token. */
  chatgptTurnUrl?: string;
  /** Send inference through the provider config supplied to the native thread. */
  answerFromConfiguredResponses?: boolean;
  /** Loopback vendor standing in for the native OpenAI Responses endpoint. */
  responsesFixtureUrl?: string;
  distinctThreadStarts?: boolean;
  /** Keep the native rollout with its messages and report its path, for tests that restart Codex or read its conversation. */
  persistThreadRollouts?: boolean;
  /** Linux fixture for a cold restart to observe the old writer at thread/resume. */
  writerExit?: 'normal' | 'forced' | 'cleanup-refused';
  /** Optional provider-boundary fixture, reread on each model/list request. */
  modelListStatePath?: string;
  collaborationModes?: readonly Readonly<{ name: string; mode: string; model?: string; reasoning_effort: string | null }>[];
  /**
   * Test-only strict resume boundary. When set, the fake app-server must reject
   * a `thread/resume` request that names any other native thread.
   */
  expectedResumeThreadId?: string;
  /**
   * Play Codex's own terminal too (`--remote <server> resume <thread>`), and run this command in every turn.
   * As in Codex, every client of the shared server then sees each turn: the input, the command and the reply.
   */
  terminalCommand?: string;
  /** A turn whose input contains `text` stays at work until this file exists. */
  holdTurn?: Readonly<{ text: string; untilFile: string }>;
  resumeGoalUntilFile?: string;
  /**
   * A turn whose input contains `text` asks every client of the shared server before it runs `command`.
   * The first answer counts. Every answer is kept in the request log as `permission/answer`.
   */
  askPermission?: Readonly<{ text: string; command: string }>;
  initialGoal?: FakeCodexAppServerGoal | null;
  supportGoalThreadSettings?: boolean;
  goalSetBehavior?: 'objectiveRequired' | 'nativePartial';
  vendorPlugins?: readonly FakeCodexAppServerVendorPlugin[];
  skills?: readonly FakeCodexAppServerSkill[];
}>): Promise<string> {
  const scriptPath = join(params.dir, 'fake-codex-app-server.mjs');
  const expectedResumeThreadId = typeof params.expectedResumeThreadId === 'string'
    && params.expectedResumeThreadId.trim().length > 0
    ? params.expectedResumeThreadId.trim()
    : null;
  const initialGoal = params.initialGoal ?? null;
  const goalSetBehavior = params.goalSetBehavior ?? 'objectiveRequired';
  const vendorPlugins = params.vendorPlugins ?? createDefaultFakeCodexVendorPlugins();
  const skills = params.skills ?? createDefaultFakeCodexSkills(params.dir);
  const script = [
    '#!/usr/bin/env node',
    'import { appendFile, readFile, rm, writeFile } from "node:fs/promises";',
    'import readline from "node:readline";',
    'import { spawn } from "node:child_process";',

    'import { createServer } from "node:http";',
    'import { connect } from "node:net";',
    'import { mkdir, readdir, stat } from "node:fs/promises";',
    'import { dirname, join } from "node:path";',
    'import { randomUUID } from "node:crypto";',
    `import WebSocketPackage from ${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve('ws')).href)};`,
    'const { WebSocketServer } = WebSocketPackage;',
    `const nativeVersion = ${JSON.stringify(FAKE_CODEX_APP_SERVER_VERSION)};`,
    'if (process.argv.includes("--version")) { console.log(`codex-cli ${nativeVersion}`); process.exit(0); }',
    'if (process.argv[2] === "features" || process.argv[2] === "login") process.exit(0);',
    `const terminalCommand = ${JSON.stringify(params.terminalCommand ?? null)};`,
    `const holdTurn = ${JSON.stringify(params.holdTurn ?? null)};`,
    `const resumeGoalUntilFile = ${JSON.stringify(params.resumeGoalUntilFile ?? null)};`,
    `const asyncQuestionPrompt = ${JSON.stringify(params.asyncQuestionPrompt ?? null)};`,
    `const askPermission = ${JSON.stringify(params.askPermission ?? null)};`,
    'let permissionRequests = 0;',
    'if (terminalCommand && process.argv.includes("--remote")) {',
    '  const endpoint = process.argv[process.argv.indexOf("--remote") + 1];',
    '  const threadId = process.argv[process.argv.indexOf("resume") + 1];',
    '  const client = new WebSocketPackage(`ws+unix://${endpoint.slice("unix://".length)}:/`, { perMessageDeflate: false });',
    '  let sent = 0;',
    '  const send = (method, params) => client.send(JSON.stringify({ id: ++sent, method, params }));',
    '  client.on("open", () => {',
    '    send("initialize", { clientInfo: { name: "codex-tui", title: null, version: nativeVersion } });',
    '    send("thread/resume", { threadId });',
    '  });',
    '  client.on("message", (payload) => {',
    '    const message = JSON.parse(payload.toString());',
    '    if (message.id === 2) console.log("CODEX TERMINAL READY");',
    '    if (message.method === "item/completed" && message.params.item.type === "agentMessage") console.log(message.params.item.text);',
    '    if (message.method === "item/commandExecution/requestApproval") console.log(`PERMISSION ${message.id} OPEN`);',
    '    if (message.method === "serverRequest/resolved") console.log(`PERMISSION ${message.params.requestId} CLOSED`);',
    '  });',
    '  client.on("close", () => process.exit(0));',
    '  client.on("error", (error) => { console.error(error.message); process.exit(1); });',
    '  for await (const line of readline.createInterface({ input: process.stdin })) {',
    '    if (line.trim()) send("turn/start", { threadId, clientUserMessageId: randomUUID(), input: [{ type: "text", text: line.trim(), text_elements: [] }] });',
    '  }',
    '  process.exit(0);',
    '}',
    'if (process.argv[3] === "proxy") {',
    '  const socket = connect(process.argv[process.argv.indexOf("--sock") + 1]);',
    '  process.stdin.pipe(socket); socket.pipe(process.stdout);',
    '  socket.on("end", () => process.exit(0));',
    '  socket.on("error", () => process.exit(1));',
    '  await new Promise(() => {});',
    '}',
    `const requestLogPath = ${JSON.stringify(params.requestLogPath)};`,
    `const chatgptTurnUrl = ${JSON.stringify(params.chatgptTurnUrl ?? null)};`,
    `const distinctThreadStarts = ${JSON.stringify(params.distinctThreadStarts === true)};`,
    `const persistThreadRollouts = ${JSON.stringify(params.persistThreadRollouts === true)};`,
    'const rollouts = new Map();',
    'const keepMessage = async (threadId, role, text) => {',
    '  const rollout = rollouts.get(threadId);',
    '  if (rollout) await appendFile(rollout, JSON.stringify({ timestamp: new Date().toISOString(), type: "response_item", payload: { type: "message", role,',
    '    content: [{ type: role === "user" ? "input_text" : "output_text", text }] } }) + "\\n");',
    '};',
    `const writerExit = ${JSON.stringify(params.writerExit ?? null)};`,
    'const readWriterProcess = async (pid) => {',
    '  const stat = await readFile("/proc/" + pid + "/stat", "utf8").catch(error => {',
    '    if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error; return "";',
    '  });',
    '  if (!stat) return null;',
    '  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");',
    '  return fields[0] === "Z" ? null : fields[19];',
    '};',
    'const startWriterFixture = async (threadId) => {',
    '  if (!writerExit) return;',
    '  const prior = await readFile(requestLogPath + ".writer", "utf8").catch(error => {',
    '    if (error.code !== "ENOENT") throw error; return "";',
    '  });',
    '  if (prior) return;',
    '  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });',
    '  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });',
    '  child.unref();',
    '  setInterval(() => {}, 1000);',
    '  let terminating = false;',
    '  process.on("SIGTERM", async () => {',
    '    if (terminating) return;',
    '    terminating = true;',
    '    await writeFile(requestLogPath + ".term", String(Date.now()));',
    '    if (writerExit !== "forced") {',
    '      await writeFile(requestLogPath + ".exit", String(Date.now()));',
    '      process.exit(0);',
    '    }',
    '  });',
    '  await writeFile(requestLogPath + ".writer", JSON.stringify({ threadId, pid: process.pid, birth: await readWriterProcess(process.pid),',
    '    childPid: child.pid, childBirth: await readWriterProcess(child.pid) }));',
    '};',
    'let threadStarts = 0;',
    `const captureTerminalEnvironment = ${params.captureTerminalEnvironment === true};`,
    `const collaborationModes = ${JSON.stringify(params.collaborationModes ?? [{ name: 'Default', mode: 'default', reasoning_effort: null }])};`,
    `const assistantReply = ${JSON.stringify(params.assistantReply ?? null)};`,
    `const turnResponseUsage = ${JSON.stringify(params.turnResponseUsage ?? null)};`,
    `const refuseModelForPrompt = ${JSON.stringify(params.refuseModelForPrompt ?? null)};`,
    `const answerFromConfiguredResponses = ${params.answerFromConfiguredResponses === true};`,
    `const responsesFixtureUrl = ${JSON.stringify(params.responsesFixtureUrl ?? null)};`,
    `const refusedSignIn = ${JSON.stringify(params.refusedAccessTokens ?? null)};`,
    'const refusedAccessTokens = new Set(Array.isArray(refusedSignIn) ? refusedSignIn : []);',
    'const readTurnResponse = async (userText) => {',
    '  if (!refusedSignIn?.vendorUrl) return { status: refusedAccessTokens.has(accessToken) ? 401 : 200 };',
    '  const response = await fetch(refusedSignIn.vendorUrl, { method: "POST", headers: { authorization: `Bearer ${accessToken}` },',
    '    body: JSON.stringify({ accessToken, userText, pid: process.pid, threadId: activeTurn?.threadId, turnId: activeTurn?.id }) });',
    '  if (refusedSignIn.readNativeHome && response.status === 401) {',
    '    const vendorError = await response.json().catch(() => null);',
    '    return { status: response.status, code: vendorError?.error?.code };',
    '  }',
    '  await response.arrayBuffer();',
    '  return { status: response.status };',
    '};',
    'let accessToken = null;',
    'let usesHostTokens = false;',
    // Native Sign-in with auth.json stays in the App Server's process.
    'if ((refusedSignIn?.readNativeHome || chatgptTurnUrl) && process.env.CODEX_HOME) {',
    '  const homeAuth = await readFile(join(process.env.CODEX_HOME, "auth.json"), "utf8").then(JSON.parse, () => null);',
    '  accessToken = homeAuth?.tokens?.access_token ?? null;',
    '}',
    'let previousAccountId = null;',
    'let hostRequests = 0;',
    'const hostReplies = new Map();',
    // Codex 0.162.1: external_auth.rs waits 10 s and keeps only the reply's code; client.rs
    // makes that a retryable I/O error; the turn retries five times with a growing delay.
    'async function askHostForTokens(write) {',
    '  const id = `host-${++hostRequests}`;',
    '  const reply = await new Promise((resolve) => {',
    '    const timer = setTimeout(() => { hostReplies.delete(id); resolve(null); }, 10_000);',
    '    hostReplies.set(id, (value) => { clearTimeout(timer); resolve(value); });',
    '    write(JSON.stringify({ id, method: "account/chatgptAuthTokens/refresh", params: { reason: "unauthorized", previousAccountId } }) + "\\n");',
    '  });',
    '  if (!reply) return "auth refresh request timed out after 10s";',
    '  if (reply.error) return `auth refresh request failed: code=${reply.error.code}`;',
    '  accessToken = reply.result.accessToken;',
    '  previousAccountId = reply.result.chatgptAccountId;',
    '  return null;',
    '}',
    'async function readRefusal(write, onRetry, userText) {',
    '  for (let attempt = 0; ; attempt += 1) {',
    '    const { status, code } = await readTurnResponse(userText);',
    '    if (status === 200) return null;',
    '    if (status === 403) return { message: "unexpected status 403 Forbidden",',
    '      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: status } }, additionalDetails: null, misalignment: null };',
    '    if (status !== 401) throw new Error(`Unexpected fixture turn status ${status}`);',
    '    if (refusedSignIn?.readNativeHome) {',
    '      if (usesHostTokens && !await askHostForTokens(write) && (await readTurnResponse(userText)).status === 200) return null;',
    // Codex 0.177.3 places the vendor's auth code at the end of the terminal message.
    '      const message = "unexpected status 401 Unauthorized" + (typeof code === "string" ? `, auth error code: ${code}` : "");',
    '      return { message, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: status } }, additionalDetails: null, misalignment: null };',
    '    }',
    '    const problem = await askHostForTokens(write);',
    '    if (!problem && (await readTurnResponse(userText)).status === 200) return null;',
    // A native attempt can end at workspace discovery after the host rejects renewal.
    '    const routingRefusal = refusedSignIn?.workspaceRoutingRefusal;',
    '    if (problem && routingRefusal?.accessToken === accessToken) {',
    '      const routing = await fetch(routingRefusal.url, { headers: { authorization: `Bearer ${accessToken}` } });',
    '      await routing.arrayBuffer();',
    '      if (routing.status === 401) return { message: "workspace routing discovery unauthorized (401)", codexErrorInfo: "other", additionalDetails: null, misalignment: null };',
    '    }',
    // Match the native terminal status observed after a refused renewal.
    '    const message = problem ?? "unexpected status 401 Unauthorized";',
    '    const codexErrorInfo = { httpConnectionFailed: { httpStatusCode: problem ? 403 : 401 } };',
    '    const error = { message, codexErrorInfo, additionalDetails: null, misalignment: null };',
    '    if (attempt === 5) return error;',
    '    onRetry(error, attempt + 1);',
    '    await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));',
    '  }',
    '}',
    'let selectedProvider;',
    'let selectedModel;',
    `const modelListStatePath = ${JSON.stringify(params.modelListStatePath ?? null)};`,
    `const expectedResumeThreadId = ${JSON.stringify(expectedResumeThreadId)};`,
    `const goalStatePath = ${JSON.stringify(join(params.dir, 'fake-codex-app-server.goal.json'))};`,
    `let currentGoal = ${JSON.stringify(initialGoal)};`,
    `const supportGoalThreadSettings = ${JSON.stringify(params.supportGoalThreadSettings ?? false)};`,
    `const goalSetBehavior = ${JSON.stringify(goalSetBehavior)};`,
    `const vendorPlugins = ${JSON.stringify(vendorPlugins)};`,
    `const skills = ${JSON.stringify(skills)};`,

    'if (process.argv[2] === "debug" && process.argv[3] === "models") {',
    '  const state = modelListStatePath ? JSON.parse(await readFile(modelListStatePath, "utf8")) : null;',
    '  console.log(JSON.stringify({ models: (state?.models ?? [{ id: "gpt-5.4" }]).map(model => ({ slug: model.id, tool_mode: "code_mode_only" })) }));',
    '  process.exit(0);',
    '}',
    'const configuredRateLimitsSnapshot = (() => {',
    '  const raw = process.env.HAPPIER_E2E_FAKE_CODEX_APP_SERVER_RATE_LIMITS_JSON;',
    '  if (!raw) return null;',
    '  try { return JSON.parse(raw); } catch { return null; }',
    '})();',
    'try {',
    '  const persistedGoalRaw = await readFile(goalStatePath, "utf8");',
    '  const persistedGoal = JSON.parse(persistedGoalRaw);',
    '  currentGoal = persistedGoal && typeof persistedGoal === "object" ? persistedGoal : currentGoal;',
    '} catch {}',
    'async function persistGoal() {',
    '  if (!currentGoal) {',
    '    await rm(goalStatePath, { force: true });',
    '    return;',
    '  }',
    '  await writeFile(goalStatePath, JSON.stringify(currentGoal), "utf8");',
    '}',
    'const turnDelayMsRaw = process.env.HAPPIER_E2E_FAKE_CODEX_APP_SERVER_TURN_DELAY_MS;',
    'const turnDelayMs = (() => {',
    '  if (!turnDelayMsRaw) return 0;',
    '  const parsed = Number.parseInt(String(turnDelayMsRaw), 10);',
    '  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;',
    '})();',
    'let turnCounter = 0;',
    'let activeTurnId = null;',
    'let activeTurn = null;',
    'let completedTurns = [];',
    'function projectTurn(id, rootTurnId, status, itemsView, items = []) {',
    '  return { id, rootTurnId, status, itemsView, items, error: null, startedAt: null, completedAt: null, durationMs: null };',
    '}',
    'function readReviewLabel(target) {',
    '  if (target?.custom && typeof target.custom.instructions === "string") return target.custom.instructions.trim() || "custom review";',
    '  if (target?.type === "custom" && typeof target.instructions === "string") return target.instructions.trim() || "custom review";',
    '  if (typeof target?.instructions === "string") return target.instructions.trim() || "custom review";',
    '  if (target?.baseBranch && typeof target.baseBranch.branch === "string") return `changes against ${target.baseBranch.branch}`;',
    '  if (target?.type === "baseBranch" && typeof target.branch === "string") return `changes against ${target.branch}`;',
    '  if (target?.commit && typeof target.commit.sha === "string") return `commit ${target.commit.sha}`;',
    '  if (target?.type === "commit" && typeof target.sha === "string") return `commit ${target.sha}`;',
    '  if (target === "uncommittedChanges" || target?.uncommittedChanges != null || target?.type === "uncommittedChanges") return "current changes";',
    '  return "custom review";',
    '}',
    'function buildFakeReviewText() {',
    '  const overviewMarkdown = [',
    '    "Native Codex review completed.",',
    '    "",',
    '    "Full review comments:",',
    '    "",',
    '    "- Duplicate assistant text is persisted once - /fake/workspace/src/nativeReview.ts:12-14",',
    '    "  The review bridge should not store both exitedReviewMode text and the matching final assistant message as duplicate output.",',
    '  ].join("\\n");',
    '  return JSON.stringify({',
    '    summary: "Native Codex review completed.",',
    '    overviewMarkdown,',
    '    findings: [{',
    '      id: "fake-native-review-finding",',
    '      title: "Duplicate assistant text is persisted once",',
    '      severity: "medium",',
    '      category: "correctness",',
    '      summary: "The review bridge should not store both exitedReviewMode text and the matching final assistant message as duplicate output.",',
    '      filePath: "/fake/workspace/src/nativeReview.ts",',
    '      startLine: 12,',
    '      endLine: 14,',
    '    }],',
    '    questions: [],',
    '    assumptions: [],',
    '  });',
    '}',
    'function marketplaceNameForPlugin(plugin) {',
    '  const mentionPath = typeof plugin?.mentionPath === "string" ? plugin.mentionPath : "";',
    '  const match = /^plugin:\\/\\/[^@]+@(.+)$/.exec(mentionPath);',
    '  return match?.[1] ?? "codex";',
    '}',
    'function buildPluginListResponse() {',
    '  const byMarketplace = new Map();',
    '  for (const plugin of vendorPlugins) {',
    '    const marketplaceName = marketplaceNameForPlugin(plugin);',
    '    const entry = byMarketplace.get(marketplaceName) ?? { name: marketplaceName, path: null, interface: null, plugins: [] };',
    '    entry.plugins.push({ id: plugin.id, remotePluginId: null, localVersion: null, name: plugin.name, shareContext: null, source: { type: "remote" }, installed: plugin.installed === true, enabled: plugin.enabled === true, installPolicy: "INSTALLED_BY_DEFAULT", authPolicy: "ON_USE", availability: "AVAILABLE", interface: { displayName: plugin.displayName ?? plugin.name, shortDescription: plugin.description ?? null, longDescription: plugin.description ?? null, developerName: null, category: null, capabilities: [], websiteUrl: null, privacyPolicyUrl: null, termsOfServiceUrl: null, defaultPrompt: null, brandColor: null, composerIcon: null, composerIconUrl: null, logo: null, logoUrl: null, screenshots: [], screenshotUrls: [] }, keywords: [] });',
    '    byMarketplace.set(marketplaceName, entry);',
    '  }',
    '  return { marketplaces: [...byMarketplace.values()], marketplaceLoadErrors: [], featuredPluginIds: [] };',
    '}',
    'function buildSkillsListResponse(cwd) {',
    '  return { data: [{ cwd, skills: skills.map((skill) => ({ name: skill.name, description: skill.description ?? "", shortDescription: skill.description ?? null, interface: { displayName: skill.displayName ?? skill.name, shortDescription: skill.description ?? null, iconSmall: null, iconLarge: null, brandColor: null, defaultPrompt: null }, dependencies: null, path: skill.path, scope: "repo", enabled: skill.enabled === true })), errors: [] }] };',
    '}',
    'async function handleRequest(line, write) {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.method === undefined && Number.isInteger(msg.id) && msg.id < permissionRequests) {',
    '    await appendFile(requestLogPath, JSON.stringify({ method: "permission/answer", params: { requestId: msg.id, answer: msg.result ?? msg.error } }) + "\\n");',
    '    if (!hostReplies.has(msg.id)) return;',
    '  }',
    '  if (msg.method === undefined && hostReplies.has(msg.id)) {',
    '    const settle = hostReplies.get(msg.id);',
    '    hostReplies.delete(msg.id);',
    '    if (msg.error) await appendFile(requestLogPath, JSON.stringify({ method: "host/refused", params: msg.error }) + "\\n");',
    '    settle(msg);',
    '    return;',
    '  }',
    '  await appendFile(requestLogPath, JSON.stringify({ method: msg.method ?? null, params: msg.params ?? null, ...(captureTerminalEnvironment ? { terminal: { tmux: process.env.TMUX ?? null, pane: process.env.TMUX_PANE ?? null } } : {}) }) + "\\n");',
    '  if (msg.method === "initialize") {',
    '    write(JSON.stringify({ id: msg.id, result: { userAgent: `codex-cli/${nativeVersion}`, serverInfo: { name: "fake-codex-app-server", version: nativeVersion } } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "initialized") return;',
    '  if (msg.method === "skills/extraRoots/set") { write(JSON.stringify({ id: msg.id, result: {} }) + "\\n"); return; }',
    '  if (msg.method === "configRequirements/read") { write(JSON.stringify({ id: msg.id, result: { requirements: null } }) + "\\n"); return; }',
    '  if (msg.method === "account/login/start" && msg.params?.type === "chatgptAuthTokens") {',
    '    const valid = typeof msg.params.accessToken === "string" && msg.params.accessToken.length > 0 && typeof msg.params.chatgptAccountId === "string" && msg.params.chatgptAccountId.length > 0;',
    '    const response = valid ? { result: { type: "chatgptAuthTokens" } } : { error: { code: -32602, message: "Invalid connected Account credentials" } };',
    '    if (valid) { accessToken = msg.params.accessToken; previousAccountId = msg.params.chatgptAccountId; usesHostTokens = true; }',
    '    write(JSON.stringify({ id: msg.id, ...response }) + "\\n");',
    '    return;',
    '  }',

    '  if (msg.method === "config/read") {',
    '    const override = process.argv.find(arg => arg.startsWith("features.code_mode.excluded_tool_namespaces="));',
    '    const excluded = override ? JSON.parse(override.slice(override.indexOf("=") + 1)) : [];',
    '    write(JSON.stringify({ id: msg.id, result: { config: { features: { code_mode: { excluded_tool_namespaces: excluded } }, mcp_servers: {} } } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/settings/update") { write(JSON.stringify({ id: msg.id, result: {} }) + "\\n"); return; }',
    '  if (msg.method === "thread/name/set") {',
    '    write(JSON.stringify({ id: msg.id, result: {} }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/start" || msg.method === "thread/resume") {',
    '    selectedProvider = msg.params?.config?.["model_providers." + msg.params?.modelProvider];',
    '    selectedModel = msg.params?.model;',
    '  }',
    '  if (msg.method === "thread/start") {',
    '    const threadId = persistThreadRollouts ? randomUUID() : distinctThreadStarts ? `thread-${process.pid}-${++threadStarts}` : "thread-started";',
    '    await startWriterFixture(threadId);',
    '    let thread;',
    '    if (persistThreadRollouts) {',
    '      const codexHome = process.env.CODEX_HOME;',
    '      if (!codexHome) throw new Error("Missing CODEX_HOME for the fake Codex rollout");',
    '      const timestamp = new Date().toISOString();',
    '      const sessions = join(codexHome, "sessions", ...timestamp.slice(0, 10).split("-"));',
    '      const rollout = join(sessions, `rollout-${timestamp.slice(0, 19).replaceAll(":", "-")}-${threadId}.jsonl`);',
    '      await mkdir(sessions, { recursive: true });',
    '      await writeFile(rollout, JSON.stringify({ timestamp, type: "session_meta", payload: { id: threadId, timestamp, cwd: msg.params?.cwd ?? process.cwd() } }) + "\\n");',
    '      thread = { id: threadId, path: rollout };',
    '      rollouts.set(threadId, rollout);',
    '    }',
    '    write(JSON.stringify({ id: msg.id, result: { threadId, thread, model: answerFromConfiguredResponses ? selectedModel : "gpt-5.4", serviceTier: null } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/fork") {',
    '    write(JSON.stringify({ id: msg.id, result: { threadId: "thread-forked", model: "gpt-5.4", serviceTier: null } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/resume") {',
    '    const requestedThreadId = typeof msg.params?.threadId === "string" ? msg.params.threadId : null;',
    '    if (writerExit) {',
    '      const { pid, birth, childPid, childBirth } = JSON.parse(await readFile(requestLogPath + ".writer", "utf8"));',
    '      const writerAlive = await readWriterProcess(pid) === birth;',
    '      const childAlive = await readWriterProcess(childPid) === childBirth;',
    '      await appendFile(requestLogPath + ".opens", JSON.stringify({ threadId: requestedThreadId, pid: process.pid, writerAlive, childAlive }) + "\\n");',
    '      if (writerAlive || childAlive) {',
    '        write(JSON.stringify({ id: msg.id, error: { code: -32600, message: "thread " + requestedThreadId + " already has an active writer" } }) + "\\n");',
    '        return;',
    '      }',
    '    }',
    '    if (expectedResumeThreadId !== null && requestedThreadId !== expectedResumeThreadId) {',
    '      write(JSON.stringify({ id: msg.id, error: { code: -32602, message: "thread/resume rejected unexpected thread id" } }) + "\\n");',
    '      return;',
    '    }',
    '    if (persistThreadRollouts && requestedThreadId && !rollouts.has(requestedThreadId)) {',
    '      const sessions = join(process.env.CODEX_HOME, "sessions");',
    '      const kept = (await readdir(sessions, { recursive: true })).find((name) => name.endsWith(`-${requestedThreadId}.jsonl`));',
    '      if (kept) rollouts.set(requestedThreadId, join(sessions, kept));',
    '    }',
    '    if (resumeGoalUntilFile && currentGoal?.status === "active" && currentGoal.threadId === requestedThreadId) {',
    '      const threadId = requestedThreadId;',
    '      const turnId = "resumed-goal-turn";',
    '      const notify = (method, params) => write(JSON.stringify({ method, params: { threadId, ...params } }) + "\\n");',
    '      const reply = (id, text) => ({ id, type: "agentMessage", text, phase: null });',
    '      const early = reply("goal-early", "goal-output-before-resume-answer");',
    '      const command = { id: "goal-cmd", type: "commandExecution", command: "printf goal-tool-output", cwd: process.cwd(), status: "inProgress" };',
    '      activeTurnId = turnId;',
    '      notify("turn/started", { turn: projectTurn(turnId, turnId, "inProgress", "notLoaded") });',
    '      notify("item/agentMessage/delta", { turnId, itemId: early.id, delta: early.text });',
    '      notify("item/completed", { turnId, item: early });',
    '      notify("item/started", { turnId, item: command });',
    '      void (async () => {',
    '        while (activeTurnId === turnId && !(await stat(resumeGoalUntilFile).catch(() => null))) await new Promise(resolve => setTimeout(resolve, 50));',
    '        if (activeTurnId !== turnId) return;',
    '        const tool = { ...command, status: "completed", aggregatedOutput: "result-from-resumed-goal", exitCode: 0 };',
    '        const answer = reply("goal-answer", "final-autonomous-goal-answer");',
    '        notify("item/completed", { turnId, item: tool });',
    '        notify("item/completed", { turnId, item: answer });',
    '        activeTurnId = null;',
    '        notify("turn/completed", { turn: projectTurn(turnId, turnId, "completed", "full", [early, tool, answer]) });',
    '      })();',
    '    }',
    '    const resumed = rollouts.has(requestedThreadId) ? { thread: { id: requestedThreadId, path: rollouts.get(requestedThreadId) } } : {};',
    '    write(JSON.stringify({ id: msg.id, result: { threadId: msg.params?.threadId ?? null, ...resumed, model: "gpt-5.4", serviceTier: null } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/inject_items") {',
    '    const valid = typeof msg.params?.threadId === "string" && Array.isArray(msg.params.items);',
    '    const response = valid ? { result: {} } : { error: { code: -32602, message: "Invalid native thread injection" } };',
    '    write(JSON.stringify({ id: msg.id, ...response }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/read") {',
    '    const threadId = typeof msg.params?.threadId === "string" ? msg.params.threadId : "thread-started";',
    '    const turns = completedTurns.filter((turn) => turn.threadId === threadId);',
    '    if (activeTurn?.threadId === threadId) turns.push(activeTurn);',
    '    write(JSON.stringify({ id: msg.id, result: { threadId, turns: msg.params?.includeTurns === true ? turns : [] } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "collaborationMode/list") {',
    '    write(JSON.stringify({ id: msg.id, result: collaborationModes }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "model/list") {',
    '    const state = modelListStatePath ? JSON.parse(await readFile(modelListStatePath, "utf8")) : null;',
    '    if (state?.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));',
    '    const response = state?.error ? { error: { code: -32000, message: "fixture model discovery unavailable" } } : { result: state?.models ?? [{ id: "gpt-5.4", displayName: "GPT-5.4", isDefault: true }] };',
    '    write(JSON.stringify({ id: msg.id, ...response }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "account/rateLimits/read" && configuredRateLimitsSnapshot !== null) {',
    '    write(JSON.stringify({ id: msg.id, result: configuredRateLimitsSnapshot }) + "\\n");',
    '    return;',
    '  }',
    '  if (supportGoalThreadSettings && msg.method === "thread/settings/update") {',
    '    const response = typeof msg.params?.threadId === "string" && msg.params.threadId.length > 0',
    '      ? { result: {} } : { error: { code: -32602, message: "threadId required" } };',
    '    write(JSON.stringify({ id: msg.id, ...response }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/goal/get") {',
    '    write(JSON.stringify({ id: msg.id, result: currentGoal }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/goal/set") {',
    '    const nowIso = new Date().toISOString();',
    '    const providedObjective = typeof msg.params?.objective === "string" ? msg.params.objective.trim() : "";',
    '    const objective = providedObjective || (goalSetBehavior === "nativePartial" && currentGoal?.objective ? currentGoal.objective : "");',
    '    if (!objective) {',
    '      write(JSON.stringify({ id: msg.id, error: { code: -32602, message: "objective required" } }) + "\\n");',
    '      return;',
    '    }',
    '    const tokenBudget = Object.prototype.hasOwnProperty.call(msg.params ?? {}, "tokenBudget")',
    '      ? msg.params.tokenBudget',
    '      : (goalSetBehavior === "nativePartial" && currentGoal && Object.prototype.hasOwnProperty.call(currentGoal, "tokenBudget") ? currentGoal.tokenBudget : null);',
    '    currentGoal = {',
    '      threadId: typeof msg.params?.threadId === "string" ? msg.params.threadId : "thread-started",',
    '      objective,',
    '      status: typeof msg.params?.status === "string" ? msg.params.status : (goalSetBehavior === "nativePartial" && currentGoal?.status ? currentGoal.status : "active"),',
    '      tokenBudget,',
    '      tokensUsed: goalSetBehavior === "nativePartial" && typeof currentGoal?.tokensUsed === "number" ? currentGoal.tokensUsed : 0,',
    '      timeUsedSeconds: goalSetBehavior === "nativePartial" && typeof currentGoal?.timeUsedSeconds === "number" ? currentGoal.timeUsedSeconds : 0,',
    '      createdAt: goalSetBehavior === "nativePartial" && typeof currentGoal?.createdAt === "string" ? currentGoal.createdAt : nowIso,',
    '      updatedAt: nowIso',
    '    };',
    '    await persistGoal();',
    '    write(JSON.stringify({ id: msg.id, result: currentGoal }) + "\\n");',
    '    write(JSON.stringify({ method: "thread/goal/updated", params: { threadId: currentGoal.threadId, goal: currentGoal } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "thread/goal/clear") {',
    '    const threadId = typeof msg.params?.threadId === "string" ? msg.params.threadId : currentGoal?.threadId ?? "thread-started";',
    '    currentGoal = null;',
    '    await persistGoal();',
    '    write(JSON.stringify({ id: msg.id, result: { threadId } }) + "\\n");',
    '    write(JSON.stringify({ method: "thread/goal/cleared", params: { threadId } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "plugin/list") {',
    '    write(JSON.stringify({ id: msg.id, result: buildPluginListResponse() }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "plugin/read") {',
    '    const pluginId = typeof msg.params?.id === "string" ? msg.params.id : null;',
    '    const path = typeof msg.params?.path === "string" ? msg.params.path : null;',
    '    const plugin = vendorPlugins.find((candidate) => candidate.id === pluginId || candidate.mentionPath === path) ?? null;',
    '    if (!plugin) {',
    '      write(JSON.stringify({ id: msg.id, error: { code: -32602, message: "plugin not found" } }) + "\\n");',
    '      return;',
    '    }',
    '    write(JSON.stringify({ id: msg.id, result: plugin }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "skills/list") {',
    '    write(JSON.stringify({ id: msg.id, result: buildSkillsListResponse(msg.params?.cwds?.[0] ?? null) }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "turn/start") {',
    '    turnCounter += 1;',
    '    const threadId = msg.params?.threadId ?? "thread-started";',
    '    const input = Array.isArray(msg.params?.input) ? msg.params.input : [];',
    '    if (configuredRateLimitsSnapshot !== null) write(JSON.stringify({ method: "account/rateLimits/updated", params: configuredRateLimitsSnapshot }) + "\\n");',
    '    const promptText = String(input[0]?.text ?? `prompt-${turnCounter}`);',
    '    const turnId = `turn-${turnCounter}`;',
    '    activeTurnId = turnId;',
    '    activeTurn = { id: turnId, threadId, items: [{ type: "userMessage", text: promptText }] };',
    '    const messageId = `msg_${turnCounter}`;',
    '    write(JSON.stringify({ id: msg.id, result: { turn: projectTurn(turnId, turnId, "inProgress", "notLoaded") } }) + "\\n");',
    '    if (refuseModelForPrompt && promptText.includes(refuseModelForPrompt)) {',
    '      setTimeout(() => {',
    '        const error = { message: "{\\"error\\":{\\"code\\":\\"model_not_supported\\",\\"message\\":\\"Model is not supported with this ChatGPT account.\\"}}", codexErrorInfo: "other", additionalDetails: null, misalignment: null };',
    '        write(JSON.stringify({ method: "error", params: { threadId, turnId, willRetry: false, error } }) + "\\n");',
    '        write(JSON.stringify({ method: "turn/completed", params: { threadId, turn: { ...projectTurn(turnId, turnId, "failed", "summary"), error } } }) + "\\n");',
    '        activeTurn = null;',
    '        activeTurnId = null;',
    '      }, turnDelayMs + 5);',
    '      return;',
    '    }',
    '    if (refusedSignIn) {',
    '      void (async () => {',
    '        write(JSON.stringify({ method: "turn/started", params: { threadId, turn: projectTurn(turnId, turnId, "inProgress", "notLoaded") } }) + "\\n");',
    '        const error = await readRefusal(write, (cause, attempt) => write(JSON.stringify({ method: "error", params: { threadId, turnId, willRetry: true,',
    '          error: { ...cause, message: `Reconnecting... ${attempt}/5`, additionalDetails: cause.message } } }) + "\\n"), promptText);',
    '        if (activeTurnId !== turnId) return;',
    '        if (error) write(JSON.stringify({ method: "error", params: { threadId, turnId, willRetry: false, error } }) + "\\n");',
    '        const items = error ? [] : [{ id: messageId, type: "agentMessage", text: `reply:${promptText}:done`, phase: null }];',
    '        for (const item of items) write(JSON.stringify({ method: "item/completed", params: { threadId, turnId, item } }) + "\\n");',
    '        write(JSON.stringify({ method: "turn/completed", params: { threadId, turn: { ...projectTurn(turnId, turnId, error ? "failed" : "completed", "summary", items), error } } }) + "\\n");',
    '        if (activeTurn?.id === turnId) { completedTurns.push(activeTurn); activeTurn = null; }',
    '        if (activeTurnId === turnId) activeTurnId = null;',
    '      })();',
    '      return;',
    '    }',
    '    if (chatgptTurnUrl && (!answerFromConfiguredResponses || !selectedProvider?.base_url)) {',
    '      const response = await fetch(chatgptTurnUrl, { method: "POST", headers: { "content-type": "application/json" },',
    '        body: JSON.stringify({ accessToken, prompt: promptText, threadId, nativeHome: process.env.CODEX_HOME, pid: process.pid }) });',
    '      if (response.status === 429) {',
    '        const { rateLimitNotification, ...error } = await response.json();',
    '        write(JSON.stringify({ method: "turn/started", params: { threadId, turn: projectTurn(turnId, turnId, "inProgress", "notLoaded") } }) + "\\n");',
    '        if (rateLimitNotification) write(JSON.stringify({ method: "account/rateLimits/updated", params: rateLimitNotification }) + "\\n");',
    '        write(JSON.stringify({ method: "error", params: { threadId, turnId, willRetry: false, error } }) + "\\n");',
    '        write(JSON.stringify({ method: "turn/completed", params: { threadId, turn: { ...projectTurn(turnId, turnId, "failed", "summary"), error } } }) + "\\n");',
    '        activeTurn = null;',
    '        activeTurnId = null;',
    '        return;',
    '      }',
    '      if (!response.ok) throw Error("ChatGPT inference fixture returned " + response.status);',
    '    }',
    '    await keepMessage(threadId, "user", promptText);',
    '    let responseText = assistantReply;',
    '    if (answerFromConfiguredResponses && (!chatgptTurnUrl || selectedProvider?.base_url)) {',
    '      if (!selectedProvider?.base_url || !selectedModel) throw Error("No native Responses provider was supplied");',
    '      const response = await fetch(responsesFixtureUrl ?? selectedProvider.base_url.replace(/\\/$/, "") + "/responses", { method: "POST",',
    '        headers: { "content-type": "application/json", authorization: "Bearer " + process.env[selectedProvider.env_key] },',
    '        body: JSON.stringify({ model: selectedModel, input: promptText, stream: false }) });',
    '      if (responsesFixtureUrl && (response.status === 429 || response.status === 401 || response.status === 403)) {',
    '        const error = await response.json();',
    '        write(JSON.stringify({ method: "turn/started", params: { threadId, turn: projectTurn(turnId, turnId, "inProgress", "notLoaded") } }) + "\\n");',
    '        write(JSON.stringify({ method: "error", params: { threadId, turnId, willRetry: false, error } }) + "\\n");',
    '        write(JSON.stringify({ method: "turn/completed", params: { threadId, turn: { ...projectTurn(turnId, turnId, "failed", "summary"), error } } }) + "\\n");',
    '        if (activeTurn?.id === turnId) { completedTurns.push(activeTurn); activeTurn = null; }',
    '        if (activeTurnId === turnId) activeTurnId = null;',
    '        return;',
    '      }',
    '      if (!response.ok) throw Error("Native Responses inference returned " + response.status);',
    '      responseText = (await response.json()).output[0].content[0].text;',
    '    }',
    '    await keepMessage(threadId, "assistant", responseText ?? `reply:${promptText}:done`);',
    '    setTimeout(() => {',
    '      write(JSON.stringify({ method: "turn/started", params: { threadId, turn: projectTurn(turnId, turnId, "inProgress", "notLoaded") } }) + "\\n");',
    '      if (asyncQuestionPrompt && promptText.includes(asyncQuestionPrompt)) {',
    '        const marker = promptText.split(asyncQuestionPrompt)[1]?.trim().split(/\\s+/)[0];',
    '        const title = `Which environment for ${marker}?`;',
    '        const item = { id: `background-question-${threadId}-${turnId}`, type: "agentMessage", delivery: "async", text: title,',
    '          questions: [{ title, options: ["Staging", "Production"] }] };',
    '        write(JSON.stringify({ method: "item/completed", params: { threadId, turnId, item } }) + "\\n");',
    '      }',
    '      if (terminalCommand) {',
    '        const command = { id: `cmd_${turnCounter}`, type: "commandExecution", command: terminalCommand, cwd: process.cwd() };',
    '        const items = [[{ id: `user_${turnCounter}`, type: "userMessage", clientId: msg.params.clientUserMessageId ?? null, content: input }], [command, { ...command, stdout: "ok\\n", exitCode: 0 }]];',
    '        for (const [started, completed = started] of items) {',
    '          write(JSON.stringify({ method: "item/started", params: { threadId, turnId, item: started } }) + "\\n");',
    '          write(JSON.stringify({ method: "item/completed", params: { threadId, turnId, item: completed } }) + "\\n");',
    '        }',
    '      }',
    '    }, turnDelayMs + 5);',
    '    while (holdTurn && promptText.includes(holdTurn.text) && !(await stat(holdTurn.untilFile).catch(() => null))) await new Promise((resolve) => setTimeout(resolve, 50));',
    // Codex 0.162.1, as in the recordings codex-approval and codex-script-refusal.
    '    if (askPermission && promptText.includes(askPermission.text)) {',
    // Codex asks only after an answer of its model.
    '      await new Promise((resolve) => setTimeout(resolve, turnDelayMs + 250));',
    '      const { command } = askPermission;',
    '      const commandActions = [{ type: "unknown", command }];',
    '      const item = { type: "commandExecution", id: `${turnId}-asked`, command, cwd: process.cwd(), processId: null, source: "agent", status: "inProgress", commandActions, aggregatedOutput: null, exitCode: null, durationMs: null };',
    '      const requestId = permissionRequests++;',
    '      write(JSON.stringify({ method: "item/started", params: { threadId, turnId, item } }) + "\\n");',
    '      const { result } = await new Promise((resolve) => {',
    '        hostReplies.set(requestId, resolve);',
    '        write(JSON.stringify({ method: "item/commandExecution/requestApproval", id: requestId, params: { kind: "command", threadId, turnId, itemId: item.id, environmentId: "local", reason: null, command, cwd: item.cwd, commandActions,',
    '          proposedExecpolicyAmendment: [command], availableDecisions: ["accept", { acceptWithExecpolicyAmendment: { execpolicy_amendment: [command] } }, "cancel"] } }) + "\\n");',
    '      });',
    '      write(JSON.stringify({ method: "serverRequest/resolved", params: { threadId, requestId } }) + "\\n");',
    '      write(JSON.stringify({ method: "item/completed", params: { threadId, turnId, item: result?.decision === "accept"',
    '        ? { ...item, status: "completed", aggregatedOutput: "ok\\n", exitCode: 0, durationMs: 1 } : { ...item, status: "declined" } } }) + "\\n");',
    '    }',
    '    setTimeout(() => {',
    '      write(JSON.stringify({ method: "item/agentMessage/delta", params: { ...(terminalCommand ? { threadId, turnId } : {}), itemId: messageId, delta: responseText ?? `reply:${promptText}:` } }) + "\\n");',
    '    }, turnDelayMs + 6);',
    '    setTimeout(() => {',
    '      if (activeTurn?.id === turnId) activeTurn.items.push({ id: messageId, type: "agentMessage", text: responseText ?? `reply:${promptText}:done` });',
    '      write(JSON.stringify({ method: "item/completed", params: { ...(terminalCommand ? { threadId, turnId } : {}), item: { id: messageId, type: "agentMessage", text: responseText ?? `reply:${promptText}:done` } } }) + "\\n");',
    '    }, turnDelayMs + 7);',
    '    setTimeout(() => {',
    '      if (turnResponseUsage) write(JSON.stringify({ method: "rawResponse/completed", params: { threadId, turnId, responseId: turnId + "-response", usage: turnResponseUsage, usageMetadata: null } }) + "\\n");',
    '      write(JSON.stringify({ method: "turn/completed", params: { threadId, turn: projectTurn(turnId, turnId, "completed", "summary", [{ id: messageId, type: "agentMessage", text: responseText ?? `reply:${promptText}:done`, phase: null }]) } }) + "\\n");',
    '      if (activeTurn?.id === turnId) { completedTurns.push(activeTurn); activeTurn = null; }',
    '      if (activeTurnId === turnId) activeTurnId = null;',
    '    }, turnDelayMs + 10);',
    '    return;',
    '  }',
    '  if (msg.method === "turn/steer") {',
    '    const threadId = typeof msg.params?.threadId === "string" ? msg.params.threadId : "thread-started";',
    '    const expectedTurnId = typeof msg.params?.expectedTurnId === "string" ? msg.params.expectedTurnId : (typeof msg.params?.turnId === "string" ? msg.params.turnId : null);',
    '    if (!expectedTurnId || expectedTurnId !== activeTurnId) {',
    '      write(JSON.stringify({ id: msg.id, error: { code: -32602, message: "turn/steer requires active expectedTurnId" } }) + "\\n");',
    '      return;',
    '    }',
    '    const steerInput = Array.isArray(msg.params?.input) ? msg.params.input : [];',
    '    const steerText = String(steerInput[0]?.text ?? "");',
    '    if (activeTurn?.id === expectedTurnId) activeTurn.items.push({ type: "userMessage", text: steerText });',
    '    write(JSON.stringify({ id: msg.id, result: { threadId, turn: { id: expectedTurnId } } }) + "\\n");',
    '    return;',
    '  }',
    '  if (msg.method === "review/start") {',
    '    turnCounter += 1;',
    '    const threadId = msg.params?.threadId ?? "thread-started";',
    '    const reviewThreadId = msg.params?.delivery === "detached" ? `review-thread-${turnCounter}` : threadId;',
    '    const turnId = `review-turn-${turnCounter}`;',
    '    const enteredId = `review-entered-${turnCounter}`;',
    '    const exitedId = `review-exited-${turnCounter}`;',
    '    const messageId = `review-msg-${turnCounter}`;',
    '    const reviewLabel = readReviewLabel(msg.params?.target);',
    '    const reviewText = buildFakeReviewText();',
    '    write(JSON.stringify({ id: msg.id, result: { turn: projectTurn(turnId, null, "inProgress", "notLoaded", [{ id: turnId, type: "userMessage", clientId: null, content: [{ type: "text", text: reviewLabel, text_elements: [] }] }]), reviewThreadId } }) + "\\n");',
    '    setTimeout(() => {',
    '      write(JSON.stringify({ method: "item/started", params: { threadId: reviewThreadId, turnId, item: { id: enteredId, type: "enteredReviewMode", review: reviewLabel } } }) + "\\n");',
    '    }, turnDelayMs + 5);',
    '    setTimeout(() => {',
    '      write(JSON.stringify({ method: "item/completed", params: { threadId: reviewThreadId, turnId, item: { id: enteredId, type: "enteredReviewMode", review: reviewLabel } } }) + "\\n");',
    '    }, turnDelayMs + 6);',
    '    setTimeout(() => {',
    '      write(JSON.stringify({ method: "item/started", params: { threadId: reviewThreadId, turnId, item: { id: exitedId, type: "exitedReviewMode", review: reviewLabel } } }) + "\\n");',
    '    }, turnDelayMs + 7);',
    '    setTimeout(() => {',
    '      write(JSON.stringify({ method: "item/completed", params: { threadId: reviewThreadId, turnId, item: { id: exitedId, type: "exitedReviewMode", review: reviewText } } }) + "\\n");',
    '    }, turnDelayMs + 8);',
    '    setTimeout(() => {',
    '      write(JSON.stringify({ method: "item/completed", params: { threadId: reviewThreadId, turnId, item: { id: messageId, type: "agentMessage", text: reviewText } } }) + "\\n");',
    '    }, turnDelayMs + 9);',
    '    setTimeout(() => {',
    '      write(JSON.stringify({ method: "turn/completed", params: { threadId: reviewThreadId, turn: projectTurn(turnId, null, "completed", "summary", [{ id: exitedId, type: "exitedReviewMode", review: reviewText }]) } }) + "\\n");',
    '    }, turnDelayMs + 10);',
    '    return;',
    '  }',
    '  if (refusedSignIn?.workspaceRoutingRefusal && msg.method === "turn/interrupt") {',
    '    const { turnId, threadId } = msg.params;',
    '    write(JSON.stringify({ id: msg.id, result: {} }) + "\\n");',
    '    if (activeTurnId === turnId) {',
    '      activeTurnId = null;',
    '      activeTurn = null;',
    '      write(JSON.stringify({ method: "turn/completed", params: { threadId, turn: projectTurn(turnId, turnId, "interrupted", "summary") } }) + "\\n");',
    '    }',
    '    return;',
    '  }',
    '  if (msg.method === "thread/rollback") {',
    '    const numTurns = Number(msg.params?.numTurns);',
    '    if (!Number.isInteger(numTurns) || numTurns < 1 || typeof msg.params?.threadId !== "string" || msg.params.threadId.length === 0) {',
    '      write(JSON.stringify({ id: msg.id, error: { code: -32602, message: "thread/rollback requires { threadId, numTurns >= 1 }" } }) + "\\n");',
    '      return;',
    '    }',
    '    if (activeTurn?.threadId === msg.params.threadId) {',
    '      write(JSON.stringify({ id: msg.id, error: { code: -32000, message: "Cannot roll back while an active turn is running" } }) + "\\n");',
    '      return;',
    '    }',
    '    const retainedTurns = [];',
    '    let remainingToDrop = numTurns;',
    '    for (let index = completedTurns.length - 1; index >= 0; index -= 1) {',
    '      const turn = completedTurns[index];',
    '      if (turn.threadId === msg.params.threadId && remainingToDrop > 0) {',
    '        remainingToDrop -= 1;',
    '        continue;',
    '      }',
    '      retainedTurns.unshift(turn);',
    '    }',
    '    completedTurns = retainedTurns;',
    '    write(JSON.stringify({ id: msg.id, result: { threadId: msg.params.threadId } }) + "\\n");',
    '    return;',
    '  }',
    '  write(JSON.stringify({ id: msg.id, error: { code: -32601, message: "method not found" } }) + "\\n");',
    '}',
    'const listenIndex = process.argv.indexOf("--listen");',
    'const listenUrl = listenIndex < 0 ? "stdio://" : process.argv[listenIndex + 1];',
    'if (listenUrl.startsWith("unix://")) {',
    '  const socketPath = listenUrl.slice("unix://".length);',
    '  await mkdir(dirname(socketPath), { recursive: true });',
    '  const server = createServer();',
    '  const sockets = new WebSocketServer({ server, perMessageDeflate: false });',
    '  sockets.on("connection", socket => {',
    '    socket.on("message", payload => {',
    '      void handleRequest(payload.toString(), line => {',
    '        const receivers = terminalCommand && JSON.parse(line).method !== undefined ? sockets.clients : [socket];',
    '        for (const receiver of receivers) if (receiver.readyState === receiver.OPEN) receiver.send(line.trimEnd());',
    '      });',
    '    });',
    '  });',
    '  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });',
    '} else {',
    '  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    '  for await (const line of rl) await handleRequest(line, value => process.stdout.write(value));',
    '}',
  ].join('\n');
  await writeFile(scriptPath, script, { encoding: 'utf8', mode: 0o755 });
  return scriptPath;
}

export async function readFakeCodexAppServerRequestLog(requestLogPath: string): Promise<FakeCodexAppServerRequest[]> {
  if (!existsSync(requestLogPath)) return [];
  const raw = await readFile(requestLogPath, 'utf8').catch(() => '');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as FakeCodexAppServerRequest];
      } catch {
        return [];
      }
    });
}

export type StartedCodexAppServerRemoteHarness = Readonly<{
  server: StartedServer;
  serverBaseUrl: string;
  auth: TestAuth;
  cliHome: string;
  workspaceDir: string;
  secret: Uint8Array;
  sessionId: string;
  requestLogPath: string;
  fakeAppServerPath: string;
  readySession: SessionV2;
  waitForProviderStartup: () => Promise<void>;
  stopSession: () => Promise<void>;
  stopRuntime: () => Promise<void>;
  resumeSession: (resumeId: string) => Promise<void>;
  stop: () => Promise<void>;
}>;

export async function startCodexAppServerRemoteHarness(params: Readonly<{
  testDir: string;
  runId: string;
  testName: string;
  goalSetBehavior?: 'objectiveRequired' | 'nativePartial';
  supportGoalThreadSettings?: boolean;
  cliEnvOverrides?: NodeJS.ProcessEnv;
  manifestEnv?: Record<string, string>;
  metadataOverrides?: Record<string, unknown>;
  waitForPublishedMetadata?: boolean;
  holdTurn?: Readonly<{ text: string; untilFile: string }>;
  resumeGoalUntilFile?: string;
  serverRequestProxy?: Omit<Parameters<typeof startHttpRequestRecordingProxy>[0], 'targetBaseUrl'>;
}>): Promise<StartedCodexAppServerRemoteHarness> {
  const startedAt = new Date().toISOString();
  const server = await startServerLight({
    testDir: params.testDir,
    dbProvider: 'sqlite',
    extraEnv: {
      ...process.env,
      HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
    },
  });

  const serverProxy = params.serverRequestProxy
    ? await startHttpRequestRecordingProxy({ targetBaseUrl: server.baseUrl, ...params.serverRequestProxy })
    : undefined;
  const serverBaseUrl = serverProxy?.baseUrl ?? server.baseUrl;
  const auth = await createTestAuth(serverBaseUrl);
  const cliHome = resolve(join(params.testDir, 'cli-home'));
  // Keep the first turn's repository checkpoint out of the checkout that holds the run logs.
  const workspace = await createTempDirHandle({ prefix: 'happier-e2e-session-' });
  const workspaceDir = workspace.path;
  await mkdir(cliHome, { recursive: true });

  const secret = auth.accountSigningSeed;
  await seedCliAuthForTestAccount({ cliHome, serverUrl: serverBaseUrl, auth, mode: 'legacy' });

  const metadataCiphertextBase64 = encryptLegacyBase64(
    {
      path: workspaceDir,
      host: 'e2e',
      name: params.testName,
      permissionMode: 'default',
      permissionModeUpdatedAt: 1000,
      codexBackendMode: 'appServer',
      ...params.metadataOverrides,
    },
    secret,
  );

  const { sessionId } = await createSessionWithCiphertexts({
    baseUrl: serverBaseUrl,
    token: auth.token,
    tag: `e2e-${params.testName}-${randomUUID()}`,
    metadataCiphertextBase64,
    agentStateCiphertextBase64: null,
  });

  const requestLogPath = resolve(join(params.testDir, 'fake-codex-app-server.requests.jsonl'));
  const fakeAppServer = await writeFakeCodexAppServerScript({
    dir: params.testDir,
    requestLogPath,
    goalSetBehavior: params.goalSetBehavior,
    supportGoalThreadSettings: params.supportGoalThreadSettings,
    holdTurn: params.holdTurn,
    resumeGoalUntilFile: params.resumeGoalUntilFile,
  });

  writeTestManifestForServer({
    testDir: params.testDir,
    server,
    startedAt,
    runId: params.runId,
    testName: params.testName,
    sessionIds: [sessionId],
    env: params.manifestEnv ?? {},
  });

  const cliEnv: NodeJS.ProcessEnv = {
    ...process.env,
    CI: '1',
    HAPPIER_VARIANT: 'dev',
    HAPPIER_HOME_DIR: cliHome,
    HAPPIER_SERVER_URL: serverBaseUrl,
    HAPPIER_WEBAPP_URL: serverBaseUrl,
    HAPPIER_CODEX_PATH: fakeAppServer,
    HAPPIER_CODEX_APP_SERVER_BIN: fakeAppServer,
    HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '2000',
    ...params.cliEnvOverrides,
  };

  const start = (resumeId?: string) => startAttachedCli({
    resumeId,
    testDir: params.testDir, cliHome, env: cliEnv, agent: 'codex', sessionId, secret, workspaceDir,
  });
  let { proc, daemon } = await start().catch(async error => {
    await workspace.cleanup();
    await serverProxy?.stop();
    await server.stop();
    throw error;
  });

  const stopSession = () => proc.stop();
  let runtimeStopped = false;
  const stopRuntime = async (): Promise<void> => {
    if (runtimeStopped) return;
    runtimeStopped = true;
    await stopSession().catch(() => {});
    await daemon.stop();
  };

  const stop = async (): Promise<void> => {
    try {
      await stopRuntime();
    } finally {
      await serverProxy?.stop();
      await server.stop().catch(() => {});
      await workspace.cleanup();
    }
  };

  try {
    return {
      server,
      serverBaseUrl,
      auth,
      cliHome,
      workspaceDir,
      secret,
      sessionId,
      requestLogPath,
      fakeAppServerPath: fakeAppServer,
      readySession: await fetchSessionV2(serverBaseUrl, auth.token, sessionId),
      waitForProviderStartup: () => waitFor(async () => {
        if (proc.child.exitCode !== null || proc.child.signalCode !== null) {
          throw new Error(`Native Codex Session exited before provider startup; see ${proc.stdoutPath} and ${proc.stderrPath}`);
        }
        return (await readFakeCodexAppServerRequestLog(requestLogPath)).some(request => request.method === 'initialize');
      }, { timeoutMs: resolveDaemonStartupPhaseTimeoutMs(cliEnv, undefined), failFast: true,
        context: 'native Codex provider initialize request' }),
      stopSession,
      stopRuntime,
      resumeSession: async resumeId => {
        await stopRuntime();
        ({ proc, daemon } = await start(resumeId));
        runtimeStopped = false;
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
