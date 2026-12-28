/**
 * Marks a terminal card that shows the output of a shell command the user ran, not an agent tool call.
 * The user asked for this output, so it is neither collapsed nor folded into the agent's tool group.
 */
export const USER_SHELL_TOOL_INPUT = { _happier: { userShell: true } } as const;

export function isUserShellToolInput(input: unknown): boolean {
    if (typeof input !== 'object' || input === null || !('_happier' in input)) return false;
    const hints = input._happier;
    return typeof hints === 'object' && hints !== null && 'userShell' in hints && hints.userShell === true;
}
