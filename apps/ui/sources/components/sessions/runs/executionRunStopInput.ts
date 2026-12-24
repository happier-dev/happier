/** A side question stops only for the person who asked, so its Stop travels signed as theirs from every list. */
export function executionRunStopInput(sessionId: string | null, run: Readonly<{ runId: string; intent?: string }>) {
    return { sessionId, runId: run.runId, ...(run.intent === 'side_question' ? { sideQuestion: true as const } : {}) };
}
