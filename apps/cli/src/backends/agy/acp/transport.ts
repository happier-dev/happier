import { DefaultTransport } from '@/agent/transport';
import type { AcpToolCallAutoReview } from '@/agent/transport/TransportHandler';

import { isAgySubagentWorkInput, type AgySubagentWork } from './subagents/agySubagentWork';

const UPDATE_STEPS_TITLE = 'Run update_steps';

/** agy reports its `update_steps` checklist only as a generic `other` call carrying `steps`, never as an ACP plan. */
function isAgyUpdateStepsInput(input: Record<string, unknown>): boolean {
  const acp = input._acp;
  return Array.isArray(input.steps)
    && typeof acp === 'object' && acp !== null && (acp as Record<string, unknown>).title === UPDATE_STEPS_TITLE;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export class AgyTransport extends DefaultTransport {
  constructor(private readonly subagents: AgySubagentWork | null = null) {
    super('agy');
  }

  /** agy reports calls that hand subagents work as generic `other` calls; each is the sub-agent card of that work. */
  override determineToolName(toolName: string, _toolCallId: string, input: Record<string, unknown>): string {
    if (toolName.trim().toLowerCase() === 'ask_question') return 'AskUserQuestion';
    if (isAgySubagentWorkInput(input)) return 'SubAgent';
    return isAgyUpdateStepsInput(input) ? 'TodoWrite' : toolName;
  }

  /**
   * agy 1.5.25 (accept-edits mode) puts `_meta.antigravity.autoReview` = `{ decision: approved|escalated,
   * mode, trigger?: { type } }` on a call's `pending` update and on its `session/request_permission`.
   */
  readToolCallAutoReview(meta: Readonly<Record<string, unknown>>): AcpToolCallAutoReview | null {
    const antigravity = asRecord(meta.antigravity);
    const review = asRecord(antigravity?.autoReview);
    if (review?.decision !== 'approved' && review?.decision !== 'escalated') return null;
    const trigger = asRecord(review.trigger)?.type;
    return {
      decision: review.decision,
      ...(typeof review.mode === 'string' && review.mode ? { mode: review.mode } : {}),
      ...(typeof trigger === 'string' && trigger ? { trigger } : {}),
    };
  }

  /** A call that handed subagents work stays open while they work (see `AgySubagentWork`). */
  override sanitizeToolUpdateContent<T extends { content?: unknown }>(update: T): T {
    return this.subagents ? this.subagents.reviseToolUpdate(update as T & Readonly<{ toolCallId?: unknown }>) : update;
  }
}
