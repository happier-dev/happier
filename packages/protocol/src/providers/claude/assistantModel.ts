export function readClaudeAssistantModelId(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.type !== 'assistant' || row.isApiErrorMessage === true || readString(row.error)) return null;
  const message = row.message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  const modelId = readString((message as Record<string, unknown>).model);
  return modelId && !modelId.includes('<') ? modelId : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null;
}
