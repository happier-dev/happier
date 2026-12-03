import { isHappierSessionTitleInstructionEchoV1 } from '@happier-dev/protocol';

import { summarizeDirectSessionTitleText } from './summarizeDirectSessionTitleText';

const BOILERPLATE_PATTERNS = [
  'happier voice is a voice interface',
  'core behavior:',
  '<environment_context>',
  '<instructions>',
  '<turn_aborted>',
  '# agents.md instructions',
] as const;

export function readDirectSessionTitleCandidate(value: string): string | null {
  if (isHappierSessionTitleInstructionEchoV1(value)) return null;

  const title = summarizeDirectSessionTitleText(value);
  if (!title) return null;

  const normalized = title.toLowerCase();
  if (BOILERPLATE_PATTERNS.some((pattern) => normalized.includes(pattern))) {
    return null;
  }

  return title;
}
