export { readClaudeAssistantModelId } from './assistantModel.js';
/** A native Claude text run ends at the first non-text or blank block. */
export function readClaudeTextBlockRun(
  blocks: readonly unknown[],
  start: number,
): Readonly<{ text: string; next: number }> | null {
  const first = readTextBlock(blocks[start]);
  if (first === null) return null;
  let text = first;
  let next = start + 1;
  for (; next < blocks.length; next++) {
    const part = readTextBlock(blocks[next]);
    if (part === null) break;
    text += part;
  }
  return { text, next };
}

function readTextBlock(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const block = value as Readonly<{ type?: unknown; text?: unknown }>;
  return block.type === 'text' && typeof block.text === 'string' && block.text.trim() ? block.text : null;
}
export {
  decodeClaudeShellOutput,
  formatClaudeShellOutputMarkdown,
  readClaudeRelayedShellRow,
  readClaudeShellOutputText,
  readClaudeShellRow,
} from './shellRows.js';
export {
  CLAUDE_UNIFIED_TERMINAL_DIALOG_CHOICE_REQUEST_SOURCE,
  isClaudeUnifiedTerminalDialogChoiceAgentStateRequest,
} from './permissionRequestSource.js';
