export function buildScmNonInteractiveEnv(
  overrides?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    GIT_ASK_YESNO: 'false',
    GCM_INTERACTIVE: 'Never',
    ...(overrides ?? {}),
  };
}
