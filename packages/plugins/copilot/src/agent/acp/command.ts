export const COPILOT_ACP_COMMAND = Object.freeze({ toolId: 'copilot-cli', args: Object.freeze(['--acp']) });

export const COPILOT_HEADLESS_COMMAND = Object.freeze({
  toolId: COPILOT_ACP_COMMAND.toolId,
  args: Object.freeze(['--headless', '--stdio', '--no-auto-update']),
  jsonRpcFraming: 'contentLength',
} as const);
