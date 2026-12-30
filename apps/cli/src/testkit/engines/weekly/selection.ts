import { readFileSync } from 'node:fs';

const commands = JSON.parse(readFileSync('/work/programs.json', 'utf8')) as Record<string, string[]>;
const requested = readFileSync('/work/cases', 'utf8').trim().split('\n');
const checked = new Set(requested);

export type Kind = 'claude' | 'codex' | 'kimi' | 'copilot' | 'grok' | 'omp' | 'pi' | 'oc1' | 'oc2'
  | 'fx' | 'goose' | 'codebuddy' | 'qwen' | 'kilo' | 'gemini';

export const weeklyPrograms = [...new Set(requested.map(key => key.split('/')[0] as Kind))];
export const programOf = (kind: Kind): readonly string[] | undefined => commands[kind];
export const selected = (kind: Kind, scenario: string) => checked.has(`${kind}/${scenario}`);
export function cases(prefix: string): [Kind, string][] {
  return requested.map(key => key.split('/') as [Kind, string]).filter(([, name]) => name.startsWith(prefix));
}
