import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { promisify } from 'node:util';

import { resolveFfmpegStaticBinaryPath } from '../runtime/ffmpegStatic';

/** The JPEG picture a finished film shows at `atMs`; after its end, its last one. */
export async function readFilmStill(input: Readonly<{
  path: string;
  atMs: number;
  signal?: AbortSignal;
}>): Promise<Buffer | undefined> {
  const binary = await resolveFfmpegStaticBinaryPath();
  if (!binary) return undefined;
  // A picture at the very start belongs to the film as well.
  const at = String(Math.max(1, Math.round(input.atMs)) / 1000);
  const output = `${input.path}.still.jpg`;
  try {
    // A seek by decode time can land on a keyframe that is shown just after `at` and leaves nothing: then from the start.
    for (const seek of [['-noaccurate_seek', '-copyts', '-start_at_zero', '-ss', at], []]) {
      await promisify(execFile)(binary, ['-y', '-hide_banner', '-loglevel', 'error', ...seek, '-i', input.path,
        '-vf', `trim=end=${at}`, '-q:v', '2', '-update', '1', output], { windowsHide: true, signal: input.signal });
      const picture = await readFile(output).catch(() => undefined);
      if (picture) return picture;
    }
    return undefined;
  } finally {
    await rm(output, { force: true });
  }
}
