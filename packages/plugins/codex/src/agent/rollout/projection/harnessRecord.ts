/** Codex stores these standalone harness records as user messages. */
export function isCodexHarnessUserRecord(text: string): boolean {
  const record = text.trim();
  return /^<(environment_context|turn_aborted|INSTRUCTIONS|subagent_notification)>(?:[\s\S]*<\/\1>)?$/.test(record)
    || record === '# AGENTS.md instructions'
    || /^# AGENTS\.md instructions for [^\r\n]+(?:\r?\n|$)/.test(record);
}
