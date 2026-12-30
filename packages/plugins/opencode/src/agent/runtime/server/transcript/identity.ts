export function buildOpenCodeProviderSessionMessageKey(providerSessionId: string, messageId: string): string {
  return `${encodeURIComponent(providerSessionId)}:${encodeURIComponent(messageId)}`;
}

export function buildOpenCodeRuntimeTranscriptLocalId(providerSessionId: string, messageId: string, retry?: number): string {
  const localId = `opencode:${buildOpenCodeProviderSessionMessageKey(providerSessionId, messageId)}`;
  return retry === undefined ? localId : `${localId}:retry:${retry}`;
}

export function readOpenCodeRuntimeTranscriptBaseLocalId(localId: string): string {
  // Colons inside OpenCode's session and message IDs are URI-encoded.
  return localId.replace(/^(opencode:[^:]+:[^:]+):retry:[1-9][0-9]*$/, '$1');
}
