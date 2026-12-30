import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';

function kdlString(value: string): string {
  const escaped = value.replace(/[\\"]/gu, character => `\\${character}`)
    .replace(/[\u0000-\u001f\u007f]/gu, character => `\\u{${character.codePointAt(0)!.toString(16)}}`);
  return `"${escaped}"`;
}

/** Zellij's own bars around one pane with the launched command, so no shell of Zellij's own is left behind. */
export function buildZellijSinglePaneLayout(params: Readonly<{ command: readonly string[]; cwd: string }>): string {
  const [executable = '', ...args] = params.command;
  return [
    'layout {',
    '  pane size=1 borderless=true { plugin location="zellij:tab-bar"; }',
    `  pane command=${kdlString(executable)} cwd=${kdlString(params.cwd)} {`,
    ...(args.length ? [`    args ${args.map(kdlString).join(' ')}`] : []),
    '  }',
    '  pane size=1 borderless=true { plugin location="zellij:status-bar"; }',
    '}',
    '',
  ].join('\n');
}

export async function writeZellijSinglePaneLayout(params: Parameters<typeof buildZellijSinglePaneLayout>[0]) {
  const directory = await createHappierTempDir({ purpose: 'zellij-layout' });
  const path = join(directory, 'layout.kdl');
  const dispose = () => removeHappierTempDirAsync(directory);
  try { await writeFile(path, buildZellijSinglePaneLayout(params), { mode: 0o600 }); }
  catch (error) { await dispose(); throw error; }
  return { path, dispose };
}
