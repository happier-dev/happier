import { buildPiToolsForPermissionMode } from '../runtime/rpc/permissions.js';
import { buildPiMcpExtensionSource } from './mcpExtensionSource.js';
import { buildPiNativeTurnForkCommandSource, PI_TURN_CHECKPOINT_RECORD_TYPE } from '../runtime/rpc/turnFork.js';
import { buildPiNativeTurnRollbackCommandSource } from '../runtime/rpc/turnRollback.js';

export const PI_HAPPIER_TOOLS_CONFIG_FLAG = 'happier-tools-config';
export const PI_MCP_APPROVAL_CALL_PREFIX = 'happier:mcp-approval:';
export const PI_MCP_DELIVERY_RECORD_TYPE = 'happier-pi-mcp-delivery';
export const PI_MCP_CAPABILITY_NOTICE_RECORD_TYPE = 'happier-pi-mcp-capability-notice';
export const PI_ASSISTANT_USAGE_RECORD_TYPE = 'happier-pi-assistant-usage';
export const PI_TERMINAL_RECORD_WRITER = 'happier.pi.terminalRecordWriter';
export const PI_USER_INPUT_NOTIFICATION_TYPE = 'happy-pi-user-input';

export function buildPiHappierToolsExtensionSource(): string {
  return `// Happier Pi native tools extension. Generated; tool policy is host-owned.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const terminalRecordWriter = Symbol.for(${JSON.stringify(PI_TERMINAL_RECORD_WRITER)});
function writeRuntimeRecord(record) {
  const write = globalThis[terminalRecordWriter];
  if (write) write(record);
  else fs.writeSync(1, JSON.stringify(record) + "\\n");
}

const CONFIG_FLAG = ${JSON.stringify(PI_HAPPIER_TOOLS_CONFIG_FLAG)};
const READ_ONLY_TOOLS = ${JSON.stringify(buildPiToolsForPermissionMode('read-only'))};
const MCP_APPROVAL_CALL_PREFIX = ${JSON.stringify(PI_MCP_APPROVAL_CALL_PREFIX)};
const MCP_DELIVERY_RECORD_TYPE = ${JSON.stringify(PI_MCP_DELIVERY_RECORD_TYPE)};
const MCP_CAPABILITY_NOTICE_RECORD_TYPE = ${JSON.stringify(PI_MCP_CAPABILITY_NOTICE_RECORD_TYPE)};
const ASSISTANT_USAGE_RECORD_TYPE = ${JSON.stringify(PI_ASSISTANT_USAGE_RECORD_TYPE)};
const TURN_CHECKPOINT_RECORD_TYPE = ${JSON.stringify(PI_TURN_CHECKPOINT_RECORD_TYPE)};
const USER_INPUT_NOTIFICATION_TYPE = ${JSON.stringify(PI_USER_INPUT_NOTIFICATION_TYPE)};
const TOOL_OUTPUT_MAX_BYTES = 50 * 1024;
const TOOL_OUTPUT_MAX_LINES = 2000;
const TOOL_OUTPUT_NOTICE_RESERVE_BYTES = 256;

function isToolDecision(value) {
  return value === "off" || value === "deny" || value === "ask" || value === "allow";
}

function isStringRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.values(value).every((entry) => typeof entry === "string");
}

function isConfig(value) {
  return Boolean(
    value && value.v === 1
    && typeof value.directory === "string" && value.directory.trim()
    && typeof value.systemPrompt === "string"
    && (value.nativeTools === undefined || value.nativeTools === null || (Array.isArray(value.nativeTools)
      && value.nativeTools.every((name) => typeof name === "string")))
    && Array.isArray(value.tools)
    && (value.mcpServersStrictMode === undefined || typeof value.mcpServersStrictMode === "boolean")
    && value.tools.every((tool) => (
      tool && typeof tool === "object"
      && typeof tool.name === "string" && tool.name.trim()
      && typeof tool.title === "string"
      && typeof tool.description === "string"
      && tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema)
    ))
    && ((value.launch === undefined && value.tools.length === 0) || (value.launch && typeof value.launch === "object"
    && typeof value.launch.executablePath === "string" && value.launch.executablePath.trim()
    && Array.isArray(value.launch.argsPrefix)
    && value.launch.argsPrefix.every((entry) => typeof entry === "string")
    && (value.launch.env === undefined || isStringRecord(value.launch.env))))
    && (value.mcpToolPolicy === undefined || (value.mcpToolPolicy && typeof value.mcpToolPolicy === "object"
      && !Array.isArray(value.mcpToolPolicy) && Object.values(value.mcpToolPolicy).every((policy) => (
        policy && (policy.unlisted === "allow" || policy.unlisted === "ask" || policy.unlisted === "deny")
        && policy.tools && typeof policy.tools === "object" && !Array.isArray(policy.tools)
        && Object.values(policy.tools).every(isToolDecision)
      ))))
    && (value.mcpServers === undefined || (value.mcpServers && typeof value.mcpServers === "object"
      && !Array.isArray(value.mcpServers) && Object.values(value.mcpServers).every((server) => (
        server && typeof server.command === "string" && server.command.trim()
        && (server.args === undefined || (Array.isArray(server.args) && server.args.every((arg) => typeof arg === "string")))
        && (server.env === undefined || isStringRecord(server.env))
        && (server.enabledTools === undefined || (Array.isArray(server.enabledTools) && server.enabledTools.every((name) => typeof name === "string")))
      ))))
  );
}

function readConfig(pi) {
  try {
    const path = pi.getFlag(CONFIG_FLAG);
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!isConfig(value)) return null;
    return value;
  } catch { return null; }
}

// Check local references before registering any tool in a catalog. Keep the
// original shared document: Pi's argument validator and preserving serializers
// consume it directly. Literal JSON (default/const/enum/examples) is not walked.
function assertToolParameters(document) {
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const visited = new Set();
  const schemaMaps = new Set(["$defs", "definitions", "properties", "patternProperties", "dependentSchemas"]);
  const schemaArrays = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
  const schemaValues = new Set(["not", "if", "then", "else", "items", "contains", "additionalItems",
    "additionalProperties", "unevaluatedProperties", "unevaluatedItems", "propertyNames", "contentSchema"]);
  const resolveReference = (reference) => {
    let fragment;
    try { fragment = decodeURIComponent(reference.slice(1)); } catch {}
    if (fragment === undefined || (fragment !== "" && !fragment.startsWith("/"))) {
      throw new Error("Pi tool schema has an unresolved document-local reference");
    }
    let target = document;
    for (const token of fragment === "" ? [] : fragment.slice(1).split("/")) {
      const key = token.split("~1").join("/").split("~0").join("~");
      if ((!isObject(target) && !Array.isArray(target)) || !Object.hasOwn(target, key)) {
        throw new Error("Pi tool schema has an unresolved document-local reference");
      }
      target = target[key];
    }
    if (typeof target !== "boolean" && !isObject(target)) {
      throw new Error("Pi tool schema reference does not target a schema");
    }
    return target;
  };
  const visit = (schema) => {
    if (!isObject(schema) || visited.has(schema)) return;
    visited.add(schema);
    if (typeof schema.$ref === "string" && schema.$ref.startsWith("#")) visit(resolveReference(schema.$ref));
    for (const [key, value] of Object.entries(schema)) {
      if (schemaMaps.has(key) && isObject(value)) Object.values(value).forEach(visit);
      else if ((schemaArrays.has(key) || key === "items") && Array.isArray(value)) value.forEach(visit);
      else if (schemaValues.has(key)) visit(value);
      else if (key === "dependencies" && isObject(value)) {
        for (const child of Object.values(value)) if (!Array.isArray(child)) visit(child);
      }
    }
  };
  visit(document);
}

function parseEnvelope(stdout) {
  for (const line of String(stdout || "").trim().split("\\n").reverse()) {
    try {
      const value = JSON.parse(line);
      if (value && typeof value.ok === "boolean") return value;
    } catch {}
  }
  return { ok: false, error: { code: "bridge_invalid_output", message: "Happier tools bridge returned invalid output" } };
}

function truncateToolOutput(value) {
  const text = typeof value === "string" ? value : String(value ?? "");
  const totalBytes = Buffer.byteLength(text, "utf8");
  const lines = text.split("\\n");
  const totalLines = lines.length;
  let content = lines.slice(0, TOOL_OUTPUT_MAX_LINES).join("\\n");
  const contentByteLimit = TOOL_OUTPUT_MAX_BYTES - TOOL_OUTPUT_NOTICE_RESERVE_BYTES;
  if (Buffer.byteLength(content, "utf8") > contentByteLimit) {
    const bytes = Buffer.from(content, "utf8");
    let end = contentByteLimit;
    while (end > 0) {
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end));
        break;
      } catch {
        end -= 1;
      }
    }
  }
  const truncated = totalLines > TOOL_OUTPUT_MAX_LINES || totalBytes > Buffer.byteLength(content, "utf8");
  if (!truncated) return { content, truncated: false };
  const notice = "\\n\\n[Happier tool output truncated: showing the first "
    + Buffer.byteLength(content, "utf8") + " of " + totalBytes
    + " bytes and at most " + TOOL_OUTPUT_MAX_LINES + " lines]";
  return { content: content + notice, truncated: true, totalBytes, totalLines };
}

function toResult(envelope) {
  if (envelope.ok) {
    const output = envelope.data && typeof envelope.data === "object" && "output" in envelope.data
      ? envelope.data.output : (envelope.data ?? null);
    const projected = truncateToolOutput(JSON.stringify(output) ?? "null");
    return { content: [{ type: "text", text: projected.content }], details: { truncation: projected } };
  }
  const error = envelope.error && typeof envelope.error === "object" ? envelope.error : {};
  const errorCode = typeof error.code === "string" && error.code.trim() ? error.code : "unknown";
  const requestId = typeof error.requestId === "string" && error.requestId ? { requestId: error.requestId } : {};
  const identity = { ok: false, errorCode, ...requestId };
  const cause = error.failureCause === undefined ? {} : { failureCause: error.failureCause };
  const details = Array.isArray(error.candidates) && error.candidates.length > 0
    ? { ...error.details, candidates: error.candidates } : error.details;
  const serialized = JSON.stringify({
    ...identity,
    ...cause,
    error: typeof error.message === "string" && error.message.trim() ? error.message : errorCode,
    ...(details === undefined ? {} : { details }),
  });
  // Pi uses the thrown message as the failed tool's text. Keep it parseable
  // even when optional diagnostics exceed the native tool output budget.
  if (Buffer.byteLength(serialized, "utf8") <= TOOL_OUTPUT_MAX_BYTES) throw new Error(serialized);
  throw new Error(JSON.stringify({ ...identity, ...cause, error: "Happier tool failure details were truncated." }));
}

function invoke(config, toolName, args, callId, signal, cwd) {
  return new Promise((resolve) => {
    const child = spawn(config.launch.executablePath, [
      ...config.launch.argsPrefix,
      "--tool", toolName,
      "--args-json", JSON.stringify(args ?? {}),
      ...(typeof callId === "string" && callId.trim() ? ["--tool-call-id", callId.trim()] : []),
      "--json",
    ], {
      cwd,
      env: { ...process.env, ...(config.launch.env || {}) },
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    // Preserve the complete envelope until parsing; only the model projection is truncated.
    const stdout = [];
    // Diagnostics use the existing 500-character display allowance as a rolling tail.
    let stderr = "";
    let settled = false;
    let killed = false;
    let forceKillTimer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (forceKillTimer) clearTimeout(forceKillTimer);
      signal?.removeEventListener?.("abort", abort);
      resolve(value);
    };
    const abort = () => {
      if (killed || child.exitCode !== null || child.signalCode !== null) return;
      killed = true;
      try { child.kill("SIGTERM"); } catch {}
      forceKillTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 5000);
      forceKillTimer.unref?.();
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener?.("abort", abort, { once: true });
    child.stdout?.on("data", (chunk) => { stdout.push(chunk); });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => { stderr = (stderr + chunk).slice(-500); });
    child.once("error", (error) => finish({ ok: false, error: { code: "bridge_spawn_failed", message: String(error?.message || error) } }));
    child.once("close", (code) => {
      if (killed) {
        finish({ ok: false, error: { code: "bridge_cancelled", message: "Happier tool call was cancelled" } });
        return;
      }
      const output = Buffer.concat(stdout).toString("utf8");
      if (!output.trim() && code !== 0) {
        const diagnostic = stderr.trim();
        const exit = code === null ? "unavailable" : String(code);
        finish({
          ok: false,
          error: {
            code: "bridge_process_failed",
            message: "Happier tools bridge exited with code " + exit + (diagnostic ? ": " + diagnostic : ""),
          },
        });
        return;
      }
      finish(parseEnvelope(output));
    });
  });
}

${buildPiMcpExtensionSource()}
${buildPiNativeTurnForkCommandSource()}
${buildPiNativeTurnRollbackCommandSource()}

function piDefaultTools(pi) {
  // Pi's default loadout when the transcript has no prior native selection.
  const defaults = ["read", "bash", "edit", "write"];
  const settings = pi.getSettings?.()?.defaultTools;
  if (settings === undefined) return defaults;
  const entries = Array.isArray(settings) ? settings.filter(name => typeof name === "string") : [];
  const plain = entries.filter(name => !name.startsWith("+") && !name.startsWith("-"));
  const names = new Set(plain.length || !entries.length ? plain : defaults);
  for (const entry of entries) {
    if (entry.startsWith("+") && entry.length > 1) names.add(entry.slice(1));
    if (entry.startsWith("-")) names.delete(entry.slice(1));
  }
  return [...names];
}

function restoreNativeTools(pi, ctx, previousSelection) {
  const builtins = new Set(pi.getAllTools?.().filter(tool => tool.sourceInfo?.source === "builtin")
    .map(tool => tool.name));
  const active = pi.getActiveTools?.() ?? [];
  const isRestrictedLoadout = names => {
    const native = names.filter(name => builtins.has(name));
    return native.length === READ_ONLY_TOOLS.length && READ_ONLY_TOOLS.every(name => native.includes(name));
  };
  if (!isRestrictedLoadout(active)) return false;

  // Keep extension tools that registered after the earlier selection.
  const restore = selection => {
    pi.setActiveTools([...new Set([...selection, ...active.filter(name => !builtins.has(name))])]);
    return true;
  };
  if (previousSelection) return restore(previousSelection);

  const defaults = piDefaultTools(pi);
  if (isRestrictedLoadout(defaults)) return false;

  // Pi's existing transcript does not identify who changed the selection. Only
  // reverse a persisted change to our exact restricted built-in loadout.
  const manager = ctx?.sessionManager;
  for (let entry = manager?.getLeafEntry?.(); entry; entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined) {
    if (entry.type !== "message" || entry.message.role !== "system") continue;
    const added = new Set(entry.message.toolsAdded?.map(tool => tool.name));
    const removed = entry.message.toolsRemoved?.map(tool => tool.name) ?? [];
    if (!READ_ONLY_TOOLS.some(name => added.has(name)) && !removed.some(name => builtins.has(name))) continue;
    if (READ_ONLY_TOOLS.every(name => added.has(name)) && removed.length === 0) return restore(defaults);
    return restore([...active.filter(name => !added.has(name)), ...removed]);
  }
  return false;
}

export default function happierPiToolsExtension(pi) {
  pi.registerFlag(CONFIG_FLAG, { description: "Happier session tool configuration", type: "string" });
  let registered = false;
  let mcpServers;
  pi.on("session_shutdown", async () => { await mcpServers?.close(); });
  pi.on("session_start", async (_event, ctx) => {
    if (registered) return;
    const config = readConfig(pi);
    if (!config) return;
    registered = true;
    if (config.nativeTurnFork) registerNativeTurnFork(pi, config.nativeTurnFork, ctx.sessionManager);
    registerNativeTurnRollback(pi, pi.getFlag(CONFIG_FLAG));
    const names = [];
    const mcpToolAliases = {};
    let nativeTools = config.nativeTools ?? null;
    let selectionBeforeRestriction;
    const activateTools = () => {
      const base = nativeTools !== null
        ? [...nativeTools, ...config.tools.map((tool) => tool.name)] : pi.getActiveTools();
      pi.setActiveTools([...new Set([...base, ...names])]);
    };
    // Explicit CLI extensions load before discovered user extensions. Observe submission
    // before another input handler can transform or handle it; RPC input is already host-owned.
    pi.on("input", (event, ctx) => {
      if (!globalThis[terminalRecordWriter] && event.source === "extension" && typeof event.text === "string" && event.text.length > 0) {
        ctx.ui.notify(JSON.stringify({ type: USER_INPUT_NOTIFICATION_TYPE, text: event.text }));
      }
    });
    pi.on("agent_end", (event, ctx) => {
      // Pi appends each completed message before agent_end. Match this run's
      // assistant objects to the persisted entries used by native accounting.
      // Stop at the first older assistant, and never read the whole history.
      const pending = new Set(event.messages.filter(message => message.role === "assistant"));
      const firstUser = event.messages.find(message => message.role === "user");
      const manager = ctx.sessionManager;
      const records = [];
      let terminalEntry;
      let userEntryId;
      for (let entry = manager.getLeafEntry(); entry && (pending.size || (terminalEntry && firstUser && !userEntryId));
        entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined) {
        if (entry.type !== "message") continue;
        if (firstUser && entry.message === firstUser) userEntryId = entry.id;
        if (entry.message.role !== "assistant") continue;
        if (!pending.delete(entry.message)) break;
        terminalEntry ??= entry;
        const { usage, model, stopReason, timestamp } = entry.message;
        if (usage) records.push({ type: ASSISTANT_USAGE_RECORD_TYPE, nativeSessionId: manager.getSessionId(),
          inferenceId: entry.id, usage, model, stopReason, timestamp });
      }
      if (terminalEntry && manager.getSessionFile()
        && (terminalEntry.message.stopReason === "stop" || terminalEntry.message.stopReason === "length")) {
        writeRuntimeRecord({ type: TURN_CHECKPOINT_RECORD_TYPE,
          nativeSessionId: manager.getSessionId(), entryId: terminalEntry.id, userEntryId });
      }
      for (const record of records.reverse()) writeRuntimeRecord(record);
    });
    pi.on("before_agent_start", (event, ctx) => {
      const wasRestricted = nativeTools !== null;
      if (config.perTurnNativeTools) {
        const input = readConfig(pi);
        nativeTools = input?.nativeTools === null ? null : input?.nativeTools ?? READ_ONLY_TOOLS;
      }
      const restricted = nativeTools !== null;
      if (!wasRestricted && restricted) selectionBeforeRestriction = pi.getActiveTools();
      if (restricted) activateTools();
      const toolsChanged = restricted || (wasRestricted && restoreNativeTools(pi, ctx, selectionBeforeRestriction));
      if (!restricted) selectionBeforeRestriction = undefined;
      const addition = String(config.systemPrompt || "").trim();
      if (!addition && !toolsChanged) return undefined;
      const base = toolsChanged ? ctx.getSystemPrompt()
        : typeof event?.systemPrompt === "string" ? event.systemPrompt.trim() : "";
      if (!addition) return { systemPrompt: base };
      return { systemPrompt: base ? base + "\\n\\n" + addition : addition };
    });
    // Non-strict Anthropic alone drops root keywords during serialization.
    // Restore its complete registered document at Pi's supported request seam.
    // getAllTools includes inactive definitions; only selected tools can supply schemas.
    pi.on("before_provider_request", ({ payload }) => {
      // Witness the serialized native request, never the configured catalog.
      // Anthropic uses flat definitions; OpenAI uses function objects.
      if (Object.keys(config.mcpServers || {}).length > 0 && Array.isArray(payload?.tools)) {
        const definitions = payload.tools.flatMap((tool) => Array.isArray(tool.functionDeclarations)
          ? tool.functionDeclarations : [tool.function || tool]);
        if (definitions.every((tool) => typeof tool?.name === "string")) {
          writeRuntimeRecord({ type: MCP_DELIVERY_RECORD_TYPE,
            tools: definitions.map((tool) => tool.name).filter((name) => name.startsWith("mcp__")),
            ...(Object.keys(mcpToolAliases).length ? { aliases: mcpToolAliases } : {}) });
        }
      }
      if (!Array.isArray(payload?.tools) || !payload.tools.some((tool) => tool.input_schema && tool.strict !== true)) return;
      const activeNames = new Set(pi.getActiveTools());
      const tools = pi.getAllTools().filter((tool) => activeNames.has(tool.name));
      const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
      return { ...payload, tools: payload.tools.map((tool) => {
        if (!tool.input_schema || tool.strict === true) return tool;
        // OAuth has already changed native casing. Resolve exact selected
        // identities first so an inactive case-colliding definition cannot win.
        const source = toolsByName.get(tool.name)
          || tools.find((entry) => entry.name.toLowerCase() === tool.name.toLowerCase());
        return source ? { ...tool, input_schema: { type: "object", ...source.parameters } } : tool;
      }) };
    });
    for (const tool of config.tools) assertToolParameters(tool.inputSchema);
    for (const tool of config.tools) {
      pi.registerTool({
        name: tool.name,
        label: tool.title,
        description: tool.description,
        parameters: tool.inputSchema,
        async execute(callId, args, signal, _onUpdate, ctx) {
          const cwd = typeof ctx?.cwd === "string" && ctx.cwd.trim() ? ctx.cwd : config.directory;
          return toResult(await invoke(config, tool.name, args, callId, signal, cwd));
        },
      });
    }
    if (nativeTools !== null) activateTools();
    else restoreNativeTools(pi, ctx);
    mcpServers = createMcpServers(pi, config, (registeredNames, aliases) => {
      Object.assign(mcpToolAliases, aliases);
      names.push(...registeredNames);
      activateTools();
    });
    await mcpServers.start();
  });
}
`;
}
