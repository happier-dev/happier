export function formatOfflineActionMachineMessage(name?: string): string {
  return `${name ?? 'The computer'} isn’t answering. Try again once it’s back online.`;
}
