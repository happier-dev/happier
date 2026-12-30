import type { OpenCodeServerDialect } from '../../../runtime/server/dialect.js';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function normalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeJsonValue);
  }

  const record = asRecord(value);
  if (!record) return value;

  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, normalizeJsonValue(record[key])]),
  );
}

/**
 * What a target must know about one exported conversation: which OpenCode
 * generation can open it, and its messages in a form that two copies can be compared by.
 * `null` is not an export of this conversation.
 *
 * Only messages decide sameness. OpenCode gives an imported conversation the
 * project, folder and time of its new computer. `directory` is the folder
 * the conversation works in, also when a request names another one.
 */
export function readOpenCodeSessionExport(
  text: string,
  expectedSessionId: string,
): Readonly<{ dialect: OpenCodeServerDialect; messages: readonly string[]; directory: string | null }> | null {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = asRecord(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
  const messages = parsed?.messages;
  if (asRecord(parsed?.info)?.id !== expectedSessionId || !Array.isArray(messages)) return null;
  // V1 wraps each message as `{ info, parts }`; V2 messages are flat and typed.
  const isV1 = messages.every((message) => {
    const record = asRecord(message);
    return asRecord(record?.info)?.sessionID === expectedSessionId && Array.isArray(record?.parts);
  });
  const isV2 = messages.every((message) => typeof asRecord(message)?.type === 'string');
  // An empty conversation carries no messages to tell by; V2 alone nests its folder.
  const info = asRecord(parsed?.info);
  const location = asRecord(info?.location);
  const directory = location?.directory ?? info?.directory;
  const dialect = messages.length === 0
    ? location ? 'v2' : 'v1'
    : isV1 ? 'v1' : isV2 ? 'v2' : null;
  return dialect && {
    dialect,
    messages: messages.map(message => JSON.stringify(normalizeJsonValue(message))),
    directory: typeof directory === 'string' ? directory : null,
  };
}

export function parseOpenCodeSessionExportRecords(text: string): readonly unknown[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) return parsed;

    const record = asRecord(parsed);
    const messages = Array.isArray(record?.messages) ? record.messages : [];
    return record ? [record, ...messages] : messages;
  } catch {
    return [];
  }
}

function decodeBase64Utf8(value: string): string {
  return Buffer.from(value, 'base64').toString('utf8');
}

export function extractOpenCodeSessionHandoffAgentBundleRecords(
  agentBundle: Readonly<Record<string, unknown>>,
): readonly unknown[] {
  if (agentBundle.agentId !== 'opencode' || typeof agentBundle.exportJsonBase64 !== 'string') {
    return [];
  }
  return parseOpenCodeSessionExportRecords(decodeBase64Utf8(agentBundle.exportJsonBase64));
}
