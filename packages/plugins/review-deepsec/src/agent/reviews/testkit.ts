import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A native process boundary fixture with the managed DeepSec install layout. */
export async function installWithBundledClaude(): Promise<Readonly<{ root: string; executablePath: string; claude: string }>> {
  const root = await mkdtemp(join(tmpdir(), 'deepsec-run-'));
  const scope = join(root, `current/workspace/node_modules/.pnpm/sdk/node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`);
  await mkdir(scope, { recursive: true });
  await mkdir(join(root, 'current/bin'), { recursive: true });
  const claude = join(scope, process.platform === 'win32' ? 'claude.exe' : 'claude');
  await writeFile(claude, '');
  return { root, executablePath: join(root, 'current/bin/deepsec'), claude };
}
