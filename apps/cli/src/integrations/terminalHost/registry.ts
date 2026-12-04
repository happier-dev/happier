import type { TerminalHostAdapter, TerminalHostKind } from './_types';

export type TerminalHostRegistry = Readonly<Partial<Record<TerminalHostKind, TerminalHostAdapter>>>;

const TERMINAL_HOST_KINDS: ReadonlySet<unknown> = new Set(Object.keys({
  tmux: true, zellij: true, herdr: true, herdr_core: true, agent_manager: true, windows_console: true,
} satisfies Record<TerminalHostKind, true>));

export function isTerminalHostKind(value: unknown): value is TerminalHostKind {
  return TERMINAL_HOST_KINDS.has(value);
}

export function createTerminalHostRegistry(adapters: readonly TerminalHostAdapter[]): TerminalHostRegistry {
  const registry: Partial<Record<TerminalHostKind, TerminalHostAdapter>> = {};
  for (const adapter of adapters) {
    registry[adapter.kind] = adapter;
  }
  return registry;
}
