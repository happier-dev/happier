// Writes the untracked sources that the CLI and Server programs embed. A full install writes them while
// it builds every package; the release builds install without that step.
import { execFileSync } from 'node:child_process';

for (const [script, ...args] of [
  ['packages/protocol/scripts/generate-embedded-feature-policies.mjs'],
  ['packages/protocol/scripts/generate-exports.mjs', '--check'],
  ['apps/server/scripts/preparePublicRendererAssets.mjs'],
]) {
  execFileSync(process.execPath, [script, ...args], { stdio: 'inherit' });
}
