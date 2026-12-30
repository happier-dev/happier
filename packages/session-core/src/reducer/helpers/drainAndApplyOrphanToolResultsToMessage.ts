import type { ReducerState } from "../reducer.js";
import { applyToolResultUpdateToReducerMessage } from "./applyToolResultUpdateToReducerMessage.js";
import { drainOrphanToolResults } from "./orphanToolResults.js";

export function drainAndApplyOrphanToolResultsToMessage(params: Readonly<{
  state: ReducerState;
  toolUseId: string;
  messageId: string;
  sidechainId?: string;
  changed: Set<string>;
}>): void {
  const { state, toolUseId, messageId, sidechainId, changed } = params;
  const orphanResults = drainOrphanToolResults({ state, toolUseId, sidechainId });
  if (!orphanResults) return;

  const message = state.messages.get(messageId);
  if (!message) return;

  for (const orphan of orphanResults) {
    applyToolResultUpdateToReducerMessage({
      message,
      messageId,
      toolResult: orphan.toolResult,
      resultCreatedAt: orphan.createdAt,
      meta: orphan.meta,
      changed,
    });
  }
}

