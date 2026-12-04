import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { promisify } from 'node:util';
import { createHostCpuSampler } from './host-cpu.mjs';
import { runPairedAB } from './paired-ab.mjs';

const exec = promisify(execFile);

function parseJson(text, message) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(message);
  }
}

export async function runPairedCommands(path, readMeasurement = value => ({ value })) {
  if (!path) throw new Error('A paired command configuration path is required');
  const config = parseJson(await readFile(path, 'utf8'), 'Paired command configuration must be valid JSON');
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
      async measure({ side, control, index }) {
        const [file, ...args] = control || side === 'a' ? a : b;
        const label = `${control ? 'A/A' : 'A/B'} pair ${index + 1}, arm ${side.toUpperCase()}`;
        const before = sampler.snapshot();
        let stdout;
        try {
          ({ stdout } = await exec(file, args, { signal: controller.signal }));
        } catch (error) {
          const status = error.code ?? error.signal ?? 'unknown status';
          throw new Error(`${label}: command failed (${status})`);
        }
        const after = sampler.snapshot();
        const result = parseJson(stdout, `${label}: command must emit one JSON measurement`);
        const sample = readMeasurement(result, config);
        return { ...sample, competingCpuCores: sampler.measure(before, after) };
      },
    });
    return { host: hostname(), ...report };
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
