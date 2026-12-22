import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { commandExecutionUsesTarget, loadDevTargetExecutionConfig, resolveDevTargetExecutionPolicy } from '../utils/dev_targets/config.mjs';
import { resolveDevTargetSshConfigFile } from '../utils/dev_targets/mutagen_runtime.mjs';
import { hostMemoryEmergencyKiB } from '../utils/proc/admission_memory.mjs';
import { resolveRepoStackIdentity } from '../utils/stack/repo_stack_identity.mjs';

const exec = promisify(execFile);
// Highest cgroup memory.peak by mode on nl1–nl4, Dec 20, 2026.
// The paired service accounts for Home and Metro together. Measured installer
// peaks were lower than these service peaks for each mode.
const observedSeatPeakBytes = {
  home: 4_211_683_328, // pc1214-plain-1219
  app: 20_189_880_320, // reviews-wave-1220-app-e0d1ef3
  both: 15_392_083_968, // record-current-1220
};
const admission = readFileSync(new URL('./app-seat-admission.mjs', import.meta.url), 'utf8');
const [operation, targetName, reuse, mode = 'both'] = process.argv.slice(2);
if (operation !== 'configured' && !Object.hasOwn(observedSeatPeakBytes, mode)) {
  throw new Error(`Unknown App seat mode: ${mode}`);
}
const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
const { stackName } = resolveRepoStackIdentity({ repoRoot: dirname(commonDir) });
const { config, path } = await loadDevTargetExecutionConfig({ stackName });
const registeredTargets = config.targets.filter(target => (!targetName || target.name === targetName)
  && target.platform === 'posix' && !target.managedRuntime && !target.limaInstance);

if (targetName && !registeredTargets.length) throw new Error(`App seat target ${targetName} is not a configured native POSIX worker`);

let targets = registeredTargets;
if (operation !== 'registered') {
  const { commands } = resolveDevTargetExecutionPolicy(config);
  targets = registeredTargets.filter(target => commandExecutionUsesTarget(commands, target.name));
  if (targetName && !targets.length) {
    throw Object.assign(new Error(`App seat target ${targetName} is excluded by commandExecution routing`), {
      code: 'HSTACK_SEAT_ROUTING_EXCLUDED',
    });
  }
}

const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
function transport(target) {
  const sshConfig = resolveDevTargetSshConfigFile(target, { stackBaseDir: dirname(path) });
  return [...(sshConfig ? ['-F', sshConfig] : []), '-T', '-o', 'BatchMode=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', target.ssh];
}
function fields(target) {
  const sshConfig = resolveDevTargetSshConfigFile(target, { stackBaseDir: dirname(path) });
  return [target.name, target.ssh, sshConfig || '-', target.cliHomeDir];
}

function admissionTarget(target) {
  return [target.executorRepoDir ?? target.repoDir, String(target.hostDiskFloorBytes ?? '-')];
}

function diskCheck(target) {
  const args = [admission, '--', ...admissionTarget(target), '--check', target.cliHomeDir];
  return `node --input-type=module -e ${args.map(quote).join(' ')} >/dev/null`;
}

const controllerHost = hostname();

async function probe(target, requiredKiB) {
  if (!target.cliHomeDir.startsWith('/')) return null;
  try {
    const { stdout } = await exec('ssh', [...transport(target), [
      'set -eo pipefail',
      'test "$(uname -s)" = Linux || { echo "QA seats require Linux" >&2; exit 1; }',
      'printf "linux\\n"',
      "awk '/^MemTotal:/{total=$2} /^MemAvailable:/{available=$2} END{print available, total}' /proc/meminfo",
      'test -f /sys/fs/cgroup/cgroup.controllers || { echo "QA seats require cgroup v2" >&2; exit 1; }',
      'systemctl --user show -p Version >/dev/null',
      'sudo -n tailscale serve status >/dev/null',
      ...(reuse && reuse !== '-' ? [`test -d ${quote(target.cliHomeDir + '/app-seats/' + reuse + '/checkout')}`] : []),
      diskCheck(target),
      `sudo -n tailscale status --json | node -e 'let s="";process.stdin.on("data",v=>s+=v).on("end",()=>console.log(JSON.parse(s).Self.DNSName))'`,
      'hostname',
      `awk -v cpus="$(nproc)" '{print $1/cpus}' /proc/loadavg`,
    ].join('\n')]);
    const [platform, availableField, dns, host, loadField] = stdout.trim().split('\n');
    const [availableKiB, totalKiB] = (availableField ?? '').trim().split(/\s+/u).map(Number);
    const load = Number(loadField);
    if (platform !== 'linux' || !availableField || !Number.isSafeInteger(availableKiB) || availableKiB < 0
      || !host || !Number.isFinite(load) || load < 0 || !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(dns ?? '')) {
      throw new Error('ineligible host or invalid memory/load/DNS observation');
    }
    const emergencyKiB = hostMemoryEmergencyKiB(totalKiB);
    const headroomKiB = availableKiB - emergencyKiB;
    if (headroomKiB < requiredKiB) {
      throw new Error(`insufficient QA seat headroom (${availableKiB} KiB available, ${requiredKiB} KiB seat peak, ${emergencyKiB} KiB emergency reserve)`);
    }
    return { target, onController: host === controllerHost, availableKiB, load, dns: dns.replace(/\.$/, '') };
  } catch (error) {
    console.error(`App seat target ${target.name} unavailable: ${error.stderr?.trim() || (error.cmd ? `probe command exited with ${error.code}` : error.message)}`);
    return null;
  }
}

if (operation === 'configured' || operation === 'registered') {
  for (const target of targets) console.log([...fields(target), target.executorRepoDir ?? target.repoDir].join('\t'));
} else {
  const requiredKiB = Math.ceil(observedSeatPeakBytes[mode] / 1024);
  const [selected] = (await Promise.all(targets.map(target => probe(target, requiredKiB)))).filter(Boolean)
    .sort((a, b) => Number(a.onController) - Number(b.onController)
      || Number(a.load >= 1) - Number(b.load >= 1)
      || b.availableKiB - a.availableKiB || a.load - b.load);
  if (!selected) throw new Error('No eligible App seat worker');
  const { target, dns } = selected;
  console.log([...fields(target), dns, ...admissionTarget(target)].join('\t'));
}
