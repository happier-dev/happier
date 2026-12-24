import { createSecureTempDirectorySync, writeSecureTempTextFileSync } from '@happier-dev/plugin-sdk/fs';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

type OhMyPiApprovalLaunch = Readonly<{
  args: readonly string[];
  requiredFiles: readonly string[];
  dispose(): void;
}>;

/** Oh My Pi's own default is `yolo`, so the mode is named at every start. A tool list always asks. */
const APPROVAL_MODE_BY_INTENT: Readonly<Record<string, string>> = { 'safe-yolo': 'write', yolo: 'yolo' };

/**
 * A rule saved in Oh My Pi for one tool counts before its approval mode. These settings are read after
 * the saved ones, so a limit chosen for this Session or Run counts first. Left out are tools that also
 * read, such as `lsp` and `github`, because one rule covers every call, and MCP tools, which have no
 * common rule.
 */
const ASK_BEFORE_TOOLS = Object.fromEntries(
  ['bash', 'edit', 'write', 'ast_edit', 'eval', 'task', 'web_search', 'debug', 'vibe_spawn', 'vibe_send',
    'security_scan', 'browser', 'computer'].map(tool => [tool, 'prompt']),
);

export function prepareOhMyPiApprovalLaunch(
  configuration: AgentSessionOpenRequest['configuration'],
): OhMyPiApprovalLaunch {
  const intent = configuration?.permissionIntent.value ?? 'default';
  const toolList = configuration?.unlistedTools === 'deny' ? configuration.allowedTools ?? [] : null;
  const args = ['--approval-mode', toolList === null ? APPROVAL_MODE_BY_INTENT[intent] ?? 'always-ask' : 'always-ask'];
  if (intent !== 'read-only' && intent !== 'plan' && toolList === null) {
    return { args, requiredFiles: [], dispose() {} };
  }
  // Oh My Pi never asks before it reads a page, so page reads are off unless the tool list names them.
  const settings = {
    ...(toolList?.includes('WebFetch') ? {} : { fetch: { enabled: false } }),
    tools: { approval: ASK_BEFORE_TOOLS },
    // Saved command patterns decide before the rule for `bash`; the first match counts, and this one comes first.
    bash: { patterns: [{ match: '*', approval: 'prompt' }] },
  };
  const directory = createSecureTempDirectorySync({ prefix: 'oh-my-pi-approvals' });
  try {
    const file = writeSecureTempTextFileSync({
      prefix: 'approvals', suffix: '.yml', tmpDir: directory.path, contents: JSON.stringify(settings),
    });
    return { args: [...args, '--config', file], requiredFiles: [file], dispose: () => directory.cleanup() };
  } catch (error) {
    directory.cleanup();
    throw error;
  }
}
