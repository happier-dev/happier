/**
 * Claude Code checks `rm`/`rmdir` commands even in bypassPermissions mode and asks the host about
 * the ones it considers dangerous. The pinned Agent SDK forwards only the reason text, not its
 * type, so the check is recognized by the sentences Claude opens the reason with. A reason that is
 * not recognized keeps the ordinary approval request. Claude forwards a hook's own reason unchanged,
 * so on that SDK a hook that opens with one of these sentences is refused as well. The stream-json
 * runner knows when a hook asked and excludes it.
 */
const REMOVAL_SAFETY_CHECK_REASON = new RegExp(
    '^(?:'
    + 'Dangerous rm(?:dir)? operation\\b'
    + '|This command could not be (?:fully )?checked for dangerous rm operations\\b'
    + '|Checking this command took too long, and it may remove files\\b'
    + ')',
);

/** Explains the refusal to Claude so it can correct the command, or null for any other request. */
export function buildClaudeRemovalSafetyDenial(decisionReason: string | null | undefined): string | null {
    const reason = decisionReason?.trim() ?? '';
    if (!REMOVAL_SAFETY_CHECK_REASON.test(reason)) return null;
    return `This command was not run. Claude Code's removal safety check flagged it: ${reason}\n`
        + 'This session runs without approval prompts, so the user was not asked. Correct the command and run it again: '
        + 'use a literal path, or guard every variable so the shell stops when it is empty, for example rm -rf "${DIR:?}/cache". '
        + 'Do not remove the same target another way. If the check still refuses a removal that is needed, '
        + 'continue without it and tell the user.';
}
