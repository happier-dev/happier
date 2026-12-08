import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const fixtureBinaryName = 'fixture-ffmpeg';
export const mp4HeaderFixture = Buffer.from('000000186674797069736f6d0000020069736f6d6d703432', 'hex');

export async function writeH264EncoderProbeFixture(directory: string): Promise<string> {
  const binary = join(directory, fixtureBinaryName);
  await writeFile(binary, 'executable identity');
  return binary;
}

/** Replace just the probe subprocess for the fixture binary. Real FFmpeg calls pass through. */
export function stubH264EncoderProbe(actual: typeof import('node:child_process')) {
  return { ...actual, execFile: Object.assign((...args: Parameters<typeof actual.execFile>) => {
    if (basename(args[0]) !== fixtureBinaryName) return actual.execFile(...args);
    args[3]?.(null, ' V..... libx264 H.264 encoder\n', '');
    return new actual.ChildProcess();
  }, { [promisify.custom]: promisify(actual.execFile) }) };
}
