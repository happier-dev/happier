import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, posix } from 'node:path';
import { promisify } from 'node:util';
import { loadDevTargetExecutionConfig } from '../utils/dev_targets/config.mjs';
import { resolveDevTargetSshConfigFile } from '../utils/dev_targets/mutagen_runtime.mjs';
import { hostMemoryMarginKiB } from '../utils/proc/admission_memory.mjs';
import { resolveRepoStackIdentity } from '../utils/stack/repo_stack_identity.mjs';

const exec = promisify(execFile);
const mib = 1024 ** 2;
// Highest cgroup memory.peak by mode on nl1–nl4, Dec 20, 2026.
// The paired service accounts for Home and Metro together. Measured installer
// peaks were lower than these service peaks for each mode.
const observedSeatPeakBytes = {
  home: 4_211_683_328, // pc1214-plain-1219
  app: 20_189_880_320, // reviews-wave-1220-app-e0d1ef3
  both: 15_392_083_968, // record-current-1220
};
const worker = readFileSync(new URL('./app-seat-worker.sh', import.meta.url), 'utf8');
const [operation, targetName, reuse, mode = 'both'] = process.argv.slice(2);
if (operation !== 'configured' && !Object.hasOwn(observedSeatPeakBytes, mode)) {
  throw new Error(`Unknown App seat mode: ${mode}`);
}
const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
const { stackName } = resolveRepoStackIdentity({ repoRoot: dirname(commonDir) });
const { config, path } = await loadDevTargetExecutionConfig({ stackName });
const targets = config.targets.filter(target => (!targetName || target.name === targetName)
  && target.platform === 'posix' && !target.managedRuntime && !target.limaInstance);

if (targetName && !targets.length) throw new Error(`App seat target ${targetName} is not a configured native POSIX worker`);

const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
function transport(target) {
  const sshConfig = resolveDevTargetSshConfigFile(target, { stackBaseDir: dirname(path) });
  return [...(sshConfig ? ['-F', sshConfig] : []), '-T', '-o', 'BatchMode=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', target.ssh];
}
function fields(target) {
  const sshConfig = resolveDevTargetSshConfigFile(target, { stackBaseDir: dirname(path) });
  return [target.name, target.ssh, sshConfig || '-', target.cliHomeDir];
}

function diskCheck(target) {
  const owner = posix.join(target.executorRepoDir ?? target.repoDir, 'apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs');
  const args = ['node', owner, '--check', '--class=runtime-build',
    `--repo=${posix.join(target.cliHomeDir, 'app-seats')}`, `--cache=${posix.join(target.cliHomeDir, 'cache')}`];
  if (target.hostDiskFloorBytes !== undefined) args.push(`--minimum-free-bytes=${target.hostDiskFloorBytes}`);
  return `${args.map(quote).join(' ')} >/dev/null`;
}

const jobsLimitsCommand = ['--user', 'show', 'happier-jobs.slice', '-p', 'MemoryHigh', '-p', 'MemoryMax'];
const controllerHost = hostname();
let controllerJobsMax;
const gib = 1024 ** 3;
// Outside the jobs slices, FLEET-LOAD-1219 measured a 65 GiB controller
// daemon cgroup and an 18.1 GiB tmux scope during the crash window.
const controllerSessionReserve = 84 * gib;
// Keep the measured nl4 QA hard ceiling (45.12 GiB, rounded down) when
// smaller jobs caps free room for workloads outside jobs and QA.
const controllerSeatCeiling = 45 * gib;

function jobsLimit(observation, property) {
  const match = new RegExp(`^${property}=(\\d+)$`, 'm').exec(observation);
  const bytes = Number(match?.[1]);
  return Number.isSafeInteger(bytes) ? bytes : null;
}

async function seatBudget(totalKiB, workerLimits, onController) {
  const workerMax = jobsLimit(workerLimits, 'MemoryMax');
  const workerBudget = workerMax ?? jobsLimit(workerLimits, 'MemoryHigh');
  if (workerBudget === null) throw new Error('worker jobs slice has no memory budget');

  const remaining = totalKiB * 1024 - workerBudget;
  if (!onController) return remaining;

  controllerJobsMax ??= exec('systemctl', jobsLimitsCommand).then(({ stdout }) => jobsLimit(stdout, 'MemoryMax'));
  const controllerMax = await controllerJobsMax;
  if (workerMax === null || controllerMax === null) {
    throw new Error('worker and controller jobs slices require a hard memory cap on the shared host');
  }
  const residual = remaining - controllerMax - controllerSessionReserve - hostMemoryMarginKiB(totalKiB) * 1024;
  return Math.min(residual, controllerSeatCeiling);
}

async function probe(target, requiredMiB) {
  if (!target.cliHomeDir.startsWith('/')) return null;
  try {
    const { stdout } = await exec('ssh', [...transport(target), [
      'set -eo pipefail',
      'test "$(uname -s)" = Linux || { echo "QA seats require Linux" >&2; exit 1; }',
      'printf "linux\\n"',
      "awk '/^MemTotal:/{print $2} /^MemAvailable:/{print $2}' /proc/meminfo",
      'test -f /sys/fs/cgroup/cgroup.controllers || { echo "QA seats require cgroup v2" >&2; exit 1; }',
      'sudo -n tailscale serve status >/dev/null',
      ...(reuse && reuse !== '-' ? [`test -d ${quote(target.cliHomeDir + '/app-seats/' + reuse + '/checkout')}`] : []),
      diskCheck(target),
      `sudo -n tailscale status --json | node -e 'let s="";process.stdin.on("data",v=>s+=v).on("end",()=>console.log(JSON.parse(s).Self.DNSName))'`,
      `bash -c ${quote(worker)} app-seat memory-current`,
      `systemctl ${jobsLimitsCommand.join(' ')}`,
      'hostname',
      `awk -v cpus="$(nproc)" '{print $1/cpus}' /proc/loadavg`,
    ].join('\n')]);
    const [platform, totalField, availableField, dns, chargeField, high, max, host, loadField] = stdout.trim().split('\n');
    const total = Number(totalField);
    const available = Number(availableField);
    const charge = Number(chargeField);
    const load = Number(loadField);
    if (platform !== 'linux' || !Number.isSafeInteger(total) || total <= 0
      || !Number.isSafeInteger(available) || !Number.isSafeInteger(charge) || charge < 0
      || !host || !Number.isFinite(load) || load < 0 || !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(dns ?? '')) {
      throw new Error('ineligible host or invalid memory/load/DNS observation');
    }
    const onController = host === controllerHost;
    const residual = await seatBudget(total, `${high}\n${max}`, onController);
    const memoryMax = Math.floor(residual / mib) * mib;
    // Keep the existing 24:32 soft-to-hard split, scaled to the residual budget.
    // Whole MiB values also align with the worker's cgroup page size.
    const memoryHigh = Math.floor(memoryMax * 3 / 4 / mib) * mib;
    const hostFloor = Math.max(target.autoHostMemoryFloorKiB ?? 0, onController ? hostMemoryMarginKiB(total) : 0);
    const headroom = Math.min(available - hostFloor, (memoryHigh - charge) / 1024);
    if (headroom < requiredMiB * 1024) {
      const roomMiB = Math.max(0, Math.floor(headroom / 1024));
      throw new Error(`insufficient QA seat headroom (${roomMiB} MiB free, ${requiredMiB} MiB required)`);
    }
    return { target, onController, available, headroom, load, dns: dns.replace(/\.$/, ''), memoryHigh, memoryMax };
  } catch (error) {
    console.error(`App seat target ${target.name} unavailable: ${error.stderr?.trim() || (error.cmd ? `probe command exited with ${error.code}` : error.message)}`);
    return null;
  }
}

if (operation === 'configured') {
  for (const target of targets) console.log([...fields(target), target.executorRepoDir ?? target.repoDir].join('\t'));
} else {
  const requiredMiB = Math.ceil(observedSeatPeakBytes[mode] / mib);
  const [selected] = (await Promise.all(targets.map(target => probe(target, requiredMiB)))).filter(Boolean)
    .sort((a, b) => Number(a.onController) - Number(b.onController)
      || Number(a.load >= 1) - Number(b.load >= 1)
      || b.headroom - a.headroom || a.load - b.load || b.available - a.available);
  if (!selected) throw new Error('No eligible App seat worker');
  const { target, dns, memoryHigh, memoryMax } = selected;
  console.log([...fields(target), dns, memoryHigh, memoryMax,
    target.executorRepoDir ?? target.repoDir, target.hostDiskFloorBytes ?? '-'].join('\t'));
}
