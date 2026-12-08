/** The catalog Action and the original Next shortcut invoke the same Inbox queue owner. */
export const KEYBOARD_COMMAND_ALIASES = {
    'action:session.pending.next': 'session.pending.next',
} as const;

export function canonicalKeyboardCommandId(id: string): string {
    return Object.hasOwn(KEYBOARD_COMMAND_ALIASES, id)
        ? KEYBOARD_COMMAND_ALIASES[id as keyof typeof KEYBOARD_COMMAND_ALIASES] : id;
}
