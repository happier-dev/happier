'use strict';

/**
 * Shipped SEA-compatible CommonJS worker for Workflow `kind: 'code'` steps.
 *
 * Launched by the managed JavaScript runtime (`happier <absolute .cjs>`) in a
 * bounded short-lived child process on the user's Machine or Happier-managed
 * Sandbox (ordinary Machine/Sandbox access per PLAN-D1 r2 §9; no `--permission`
 * flags or frozen-tool ceremony).
 *
 * Proxies every `happier.*`, `mcp.<server>.<tool>(...)`, and
 * `tools.{search,describe,call}` invocation over IPC back to the parent's
 * canonical `createCodeModeBroker`.
 */

const { Console } = require('node:console');
const { writeSync } = require('node:fs');

const useStdioIpc = process.argv.includes('--stdio-ipc') || typeof process.send !== 'function';
const scriptConsole = new Console({ stdout: process.stderr, stderr: process.stderr });
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor;
const pending = new Map();
const refusedToolRequestIds = new WeakMap();
let nextId = 1;
let sentOutcome = false;
let stdioFramePrefix;
const abortController = new AbortController();

function encodeStdioMessage(payload) {
  // A subprocess may leave inherited stdout in the middle of a log line.
  return '\n' + stdioFramePrefix + JSON.stringify(payload) + '\n';
}

function sendMessage(payload, cb) {
  if (useStdioIpc) {
    process.stdout.write(encodeStdioMessage(payload), cb);
    return;
  }
  if (typeof process.send !== 'function' || !process.connected) {
    if (cb) cb();
    return;
  }
  process.send(payload, cb);
}

class WorkerScriptToolRefusal extends Error {
  constructor(code, message, failureCause, details) {
    super(message);
    this.name = 'ScriptToolRefusal';
    this.code = code;
    this.failureCause = failureCause;
    this.details = details;
  }
}

function sendAndExit(payload) {
  sendMessage(payload, () => {
    sentOutcome = true;
    process.exit(0);
  });
}

function sendToolRequest(operation, input) {
  if (abortController.signal.aborted) {
    return Promise.reject(abortController.signal.reason || new Error('Cancelled.'));
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      sendMessage({ type: 'tool_request', id, operation, input: input || {} });
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

function createActionProxy(invoke, path) {
  const segments = path || [];
  return new Proxy((args) => invoke(segments.join('.'), args === undefined ? {} : args), {
    get(_target, key) {
      return typeof key === 'string' && key !== 'then'
        ? createActionProxy(invoke, segments.concat([key]))
        : undefined;
    },
  });
}

function createMcpProxy(invoke) {
  return new Proxy(Object.create(null), {
    get(_target, source) {
      return typeof source === 'string' && source !== 'then'
        ? new Proxy(Object.create(null), {
            get(_server, tool) {
              return typeof tool === 'string' && tool !== 'then'
                ? (args) => invoke(source, tool, args === undefined ? {} : args)
                : undefined;
            },
          })
        : undefined;
    },
  });
}

const tools = {
  search: (input) => sendToolRequest('search', input || {}),
  describe: (input) => sendToolRequest('describe', input || {}),
  call: (input) => sendToolRequest('call', input || {}),
};
const happier = createActionProxy((tool, args) => tools.call({ source: 'happier', tool, args }));
const mcp = createMcpProxy((source, tool, args) => tools.call({ source, tool, args }));

function handleInboundMessage(msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'abort') {
    const err = new Error(msg.reason || 'Cancelled.');
    abortController.abort(err);
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
    return;
  }

  if (msg.type === 'tool_response') {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      const refusal = new WorkerScriptToolRefusal(msg.errorCode || 'tool_failed', msg.error || 'Tool failed.', msg.failureCause, msg.details);
      refusedToolRequestIds.set(refusal, msg.id);
      entry.reject(refusal);
    }
    return;
  }

  if (msg.type === 'start') {
    stdioFramePrefix = msg.stdioFramePrefix;
    (async () => {
      try {
        const fn = new AsyncFunction(
          'input',
          'steps',
          'trigger',
          'tools',
          'happier',
          'mcp',
          'console',
          'signal',
          '"use strict";\n' + msg.code,
        );
        const raw = await fn(
          msg.input,
          msg.steps,
          msg.trigger,
          tools,
          happier,
          mcp,
          scriptConsole,
          abortController.signal,
        );
        const normalized = raw === undefined || raw === null ? {} : raw;
        let serialized;
        try {
          serialized = JSON.stringify(normalized);
        } catch (err) {
          sendAndExit({
            type: 'error',
            code: 'invalid_code_step_output',
            message: 'Code step output must be JSON-serializable: ' + (err instanceof Error ? err.message : String(err)),
          });
          return;
        }
        if (typeof serialized !== 'string') {
          sendAndExit({
            type: 'error',
            code: 'invalid_code_step_output',
            message: 'Code step output must be a JSON object.',
          });
          return;
        }
        sendAndExit({ type: 'result', serialized });
      } catch (err) {
        const code = err && typeof err.code === 'string' ? err.code : 'code_step_failed';
        const message = err instanceof Error ? err.message : String(err);
        const failureCause = err && typeof err === 'object' && 'failureCause' in err ? err.failureCause : undefined;
        const details = err && typeof err === 'object' && 'details' in err ? err.details : undefined;
        // A script can catch and recover, or throw a different error with the same code.
        const refusedToolRequestId = refusedToolRequestIds.get(err);
        sendAndExit({ type: 'error', code, message, failureCause, details, refusedToolRequestId });
      }
    })();
  }
}

if (useStdioIpc) {
  // A workspace holder reports stream close after draining the output pipes.
  process.once('exit', (exitCode) => {
    if (sentOutcome || !stdioFramePrefix) return;
    try {
      writeSync(process.stdout.fd, encodeStdioMessage({ type: 'exit', exitCode }));
    } catch {
      // The parent can still observe process exit if the output pipe already closed.
    }
  });
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        try {
          handleInboundMessage(JSON.parse(line));
        } catch {
          // Ignore malformed control frame.
        }
      }
      newlineIndex = buffer.indexOf('\n');
    }
  });
  process.stdin.resume();
} else {
  process.on('message', handleInboundMessage);
}
