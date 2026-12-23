/** Shared footer copy for terminal displays that follow a Session and take no prompts from stdin. */
export function buildReadOnlyFooterLines(providerName: string): string[] {
  return [
    'This terminal only follows the session.',
    `Write to ${providerName.trim() || 'the agent'} in the Happier app or on the web.`,
  ];
}
