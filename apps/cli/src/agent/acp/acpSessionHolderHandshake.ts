import { createJsonRpcQuestions, JSON_RPC_FRAME_CODEC, type SessionHolderHandshake } from '@/subprocess/supervision/sessionHolderAdoption';

const ACP_PERMISSION_REQUEST_METHOD = 'session/request_permission';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * ACP's startup handshake for a held Agent: `initialize` and the Session it
 * opened or loaded. A respawned runner that adopts the Agent gets these answers
 * locally (the live Agent is not asked to load its own open Session again), and
 * the Agent's held output waits until the backend knows that Session again.
 */
export const ACP_SESSION_HOLDER_HANDSHAKE: SessionHolderHandshake = Object.freeze({
  codec: JSON_RPC_FRAME_CODEC,
  requests: Object.freeze({
    initialize: 'initialize', 'session/new': 'session', 'session/fork': 'session', 'session/load': 'session', 'session/resume': 'session',
  }),
  record: (method, params, result) => {
    const sessionId = method === 'session/new' || method === 'session/fork'
      ? asRecord(result)?.sessionId
      : asRecord(params)?.sessionId;
    return { ...asRecord(result), ...(typeof sessionId === 'string' ? { sessionId } : {}) };
  },
  // Only a load or resume of the same Session is answered locally; anything else reaches the Agent.
  answer: (method, params, stored) => method === 'initialize' ? stored
    : (method === 'session/load' || method === 'session/resume')
      && asRecord(stored)?.sessionId === asRecord(params)?.sessionId ? stored : undefined,
  readyAfter: Object.freeze([]),
  questions: createJsonRpcQuestions(new Set([ACP_PERMISSION_REQUEST_METHOD])),
});

export function createAcpSessionHolderHandshake(interactiveRequestMethods?: readonly string[]): SessionHolderHandshake {
  if (!interactiveRequestMethods?.length) return ACP_SESSION_HOLDER_HANDSHAKE;
  return {
    ...ACP_SESSION_HOLDER_HANDSHAKE,
    questions: createJsonRpcQuestions(new Set([ACP_PERMISSION_REQUEST_METHOD, ...interactiveRequestMethods])),
  };
}
