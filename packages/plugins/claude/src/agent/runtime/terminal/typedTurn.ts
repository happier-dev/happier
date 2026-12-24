import { readAcceptanceEvidenceId } from './unified/lifecycleEvents.js';

/**
 * Proves which turn text started that a person typed in Claude's terminal. Only the prompt hook opens that turn, and only
 * the transcript row says that a person wrote the prompt. Either can come first; Claude's own prompt id is in both.
 * Claude's own scheduler submits prompts too; `turnOrigin` tells them apart. Callers leave out text the host put into the
 * terminal: Claude marks it the same way as typed text.
 */
export function createClaudeTypedTurnProof(prove: (turnId: string) => void) {
    let opened: Readonly<{ turnId: string; promptId: string }> | null = null;
    let typedPromptId: string | null = null;
    const settle = (): void => {
        if (!opened || opened.promptId !== typedPromptId) return;
        const { turnId } = opened;
        opened = null;
        typedPromptId = null;
        prove(turnId);
    };
    return {
        opens(turnId: string, promptId: string | null | undefined): void {
            opened = promptId ? { turnId, promptId } : null;
            settle();
        },
        typed(row: Readonly<Record<string, unknown>>): void {
            if (row.turnOrigin !== 'human') return;
            typedPromptId = readAcceptanceEvidenceId({}, row) ?? null;
            settle();
        },
    };
}
