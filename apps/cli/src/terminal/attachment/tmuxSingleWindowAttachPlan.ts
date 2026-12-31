const PLACEHOLDER_WINDOW_NAME = '__happier_attach_placeholder__';
const PLACEHOLDER_COMMAND = 'sleep 2147483647';

export type TmuxSingleWindowAttachPlan = Readonly<{
  tempSessionName: string;
  createSessionArgs: string[];
  linkWindowArgs: string[];
  killPlaceholderWindowArgs: string[];
  attachSessionArgs: string[];
  cleanupSessionArgs: string[];
}>;

function sanitizeTmuxSessionNamePart(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized.length > 0 ? sanitized : 'session';
}

export function createTmuxSingleWindowAttachPlan(params: Readonly<{
  sessionId: string;
  target: string;
  processId?: number;
  nowMs?: number;
}>): TmuxSingleWindowAttachPlan {
  const processId = params.processId ?? process.pid;
  const nowMs = params.nowMs ?? Date.now();
  const tempSessionName = `happy-attach-${sanitizeTmuxSessionNamePart(params.sessionId)}-${processId}-${nowMs}`;

  return {
    tempSessionName,
    createSessionArgs: [
      'new-session',
      '-d',
      '-s',
      tempSessionName,
      '-n',
      PLACEHOLDER_WINDOW_NAME,
      PLACEHOLDER_COMMAND,
    ],
    // A status bar on the disposable viewer takes a row from the linked pane
    // and can hide the agent's mode indicator in a short terminal.
    linkWindowArgs: [
      'set-option', '-t', tempSessionName, 'status', 'off',
      ';', 'link-window', '-s', params.target, '-t', `${tempSessionName}:`,
    ],
    killPlaceholderWindowArgs: ['kill-window', '-t', `${tempSessionName}:${PLACEHOLDER_WINDOW_NAME}`],
    attachSessionArgs: ['attach-session', '-t', tempSessionName],
    cleanupSessionArgs: ['kill-session', '-t', tempSessionName],
  };
}
