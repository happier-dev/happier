import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { promisify } from 'node:util';
import { createHostCpuSampler } from './host-cpu.mjs';
import { runPairedAB } from './paired-ab.mjs';

const exec = promisify(execFile);

export async function runPairedCommands(path, readMeasurement = value => ({ value })) {
  if (!path) throw new Error('A paired command configuration path is required');
  const config = JSON.parse(await readFile(path, 'utf8'));
  const { a, b, pairs, seed, workloadPids } = config;
  for (const arm of [a, b]) {
    if (!Array.isArray(arm) || !arm.length || !arm[0] || arm.some(value => typeof value !== 'string')) {
      throw new Error('Each paired command must be a non-empty executable and argument array');
    }
  }
  const sampler = createHostCpuSampler(workloadPids);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const report = await runPairedAB({
      pairs, seed, signal: controller.signal,
      async measure({ side, control }) {
        const [file, ...args] = control || side === 'a' ? a : b;
        const before = sampler.snapshot();
        const { stdout } = await exec(file, args, { signal: controller.signal });
        const after = sampler.snapshot();
        const sample = readMeasurement(JSON.parse(stdout), config);
        return { ...sample, competingCpuCores: sampler.measure(before, after) };
      },
    });
    return { host: hostname(), ...report };
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
