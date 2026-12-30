export function formatSessionCommandError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unknown error';
  if (message === 'target_unavailable') {
    return 'The selected machine is not currently available. Check its connection and try again.';
  }

  return message;
}
