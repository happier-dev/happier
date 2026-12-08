import { expect, it } from 'vitest';

import { buildLaunchShellTheme, readLaunchShellTheme } from './buildLaunchShellTheme.mjs';

it("carries the shell's theme script as built from the theme owner (regenerate: node tools/launch/buildLaunchShellTheme.mjs)", async () => {
  expect(await readLaunchShellTheme()).toBe(await buildLaunchShellTheme());
});
