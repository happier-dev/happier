export const RELEASED_MACHINE_TERMINAL_HOSTS = ['zellij', 'herdr'] as const;
export const RELEASED_ACCOUNT_TERMINAL_HOSTS = ['none', 'tmux', ...RELEASED_MACHINE_TERMINAL_HOSTS] as const;
/** Hosts that released apps cannot read in the original terminal-host settings. */
export const EXTENDED_TERMINAL_HOSTS = ['herdr_core', 'agent_manager'] as const;

export const TERMINAL_HOSTS = [...RELEASED_ACCOUNT_TERMINAL_HOSTS, ...EXTENDED_TERMINAL_HOSTS] as const;
export type TerminalHost = (typeof TERMINAL_HOSTS)[number];

export function isExtendedTerminalHost(value: unknown): value is (typeof EXTENDED_TERMINAL_HOSTS)[number] {
    return (EXTENDED_TERMINAL_HOSTS as readonly unknown[]).includes(value);
}

export function isReleasedMachineTerminalHost(value: TerminalHost): value is (typeof RELEASED_MACHINE_TERMINAL_HOSTS)[number] {
    return (RELEASED_MACHINE_TERMINAL_HOSTS as readonly TerminalHost[]).includes(value);
}
