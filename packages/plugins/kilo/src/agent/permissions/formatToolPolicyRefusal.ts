const refusal = 'The user has specified a rule which prevents you from using this specific tool call.';
const ruleArrayPrefix = ' Here are some of the relevant rules [';

export function formatToolPolicyRefusal(text: string): string {
  return text.startsWith(refusal + ruleArrayPrefix) && text.trimEnd().endsWith(']') ? refusal : text;
}
