import { supportsAnthropicProgressUpdates } from '../../provider/catalog.js';

/** The mode belongs to this response. The launch model and other frames' modes are not evidence. */
export function isClaudeProgressUpdate(mode: unknown, answeringModel: unknown): boolean {
    return mode === 'updates' && supportsAnthropicProgressUpdates(answeringModel);
}
