import { posix, win32 } from 'node:path';

import type { NativePermissionChoicesV1 } from '@happier-dev/plugin-sdk/sessions';

type NativeCommandDecision = 'accept' | 'decline' | 'cancel'
  | { acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] } };

/** The Codex producer owns the translation to its native response codec. */
export function buildCodexPermissionChoices(
  requirementId: string,
  availableDecisions?: unknown,
  /** What a Session answer would cover. Without it none is offered: Happier could not recognise a repeat. */
  sessionExtent?: readonly string[],
): NativePermissionChoicesV1 {
  const offered: readonly unknown[] = Array.isArray(availableDecisions)
    ? availableDecisions : ['accept', 'acceptForSession', 'decline', 'cancel'];
  // Codex takes `decline` for every command, but lists only `cancel`, which ends the turn.
  const available = offered.includes('cancel') && !offered.includes('decline')
    ? offered.flatMap((value) => value === 'cancel' ? ['decline', value] : [value]) : offered;
  const choices: NativePermissionChoicesV1['choices'][number][] = [];
  for (const [index, value] of available.entries()) {
    if (value === 'accept') choices.push({ id: value, label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } });
    else if (value === 'acceptForSession' && sessionExtent?.length) choices.push({ id: value, label: 'Allow for this session', decision: 'approved_for_session', scope: 'session',
      response: { approved: true, decision: 'approved_for_session', allowedTools: [...sessionExtent] } });
    else if (value === 'decline') choices.push({ id: value, label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } });
    else if (value === 'cancel') choices.push({ id: value, label: 'Stop', decision: 'abort', scope: 'once', response: { approved: false, decision: 'abort' } });
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const amendment = (value as Record<string, unknown>).acceptWithExecpolicyAmendment;
      const command = amendment && typeof amendment === 'object' && !Array.isArray(amendment)
        ? (amendment as Record<string, unknown>).execpolicy_amendment : undefined;
      if (Array.isArray(command) && command.every((part): part is string => typeof part === 'string')) {
        choices.push({ id: `execpolicy:${index}`, label: 'Allow this command rule', decision: 'approved_execpolicy_amendment', scope: 'localPersistent',
          rulePreview: command.join(' '), response: { approved: true, decision: 'approved_execpolicy_amendment', execPolicyAmendment: { command } } });
      }
    }
  }
  return { requirementId, source: 'codex', choices };
}

/** The files a change touches, as Codex itself keys them: every path, including where a file moves to. */
export function readCodexFileChangeExtent(changes: unknown): readonly string[] {
  if (!Array.isArray(changes)) return [];
  const paths = changes.flatMap((change: unknown) => {
    const { path, kind } = (change ?? {}) as { path?: unknown; kind?: { move_path?: unknown } | null };
    return kind?.move_path == null ? [path] : [path, kind.move_path];
  });
  return paths.every((path): path is string => typeof path === 'string' && (posix.isAbsolute(path) || win32.isAbsolute(path)))
    ? [...new Set(paths.map((path) => `Patch(${path})`))] : [];
}

export function resolveCodexNativeCommandDecision(choice: NativePermissionChoicesV1['choices'][number]): NativeCommandDecision {
  switch (choice.decision) {
    case 'approved_execpolicy_amendment':
      return { acceptWithExecpolicyAmendment: { execpolicy_amendment: choice.response.execPolicyAmendment!.command } };
    // Codex would keep its own Session answer without asking again; the host repeats it instead.
    case 'approved_for_session':
    case 'approved': return 'accept';
    case 'denied': return 'decline';
    case 'abort': return 'cancel';
  }
}
