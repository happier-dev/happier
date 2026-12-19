import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { loadDevTargetExecutionConfig } from '../utils/dev_targets/config.mjs';
import { resolveDevTargetSshConfigFile } from '../utils/dev_targets/mutagen_runtime.mjs';
import { resolveRepoStackIdentity } from '../utils/stack/repo_stack_identity.mjs';

const exec = promisify(execFile);
const workerNames = ['nl3', 'nl1'];
const fallbackName = 'nl4';
// P03's Dec 19 sample measured 86 GB for 21 Metro seats.
const minimumSeatHeadroomKiB = 4 * 1024 * 1024;
const worker = readFileSync(new URL('./app-seat-worker.sh', import.meta.url), 'utf8');
const [operation, targetName, reuse] = process.argv.slice(2);
const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
const { stackName } = resolveRepoStackIdentity({ repoRoot: dirname(commonDir) });
const { config, path } = await loadDevTargetExecutionConfig({ stackName });
const names = targetName ? [targetName] : [...workerNames, fallbackName];
const targets = names.map(name => config.targets.find(target => target.name === name))
  .filter(target => target?.platform === 'posix' && !target.managedRuntime && !target.limaInstance);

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

async function probe(target) {
  if (!target.cliHomeDir.startsWith('/')) return null;
  try {
    const { stdout } = await exec('ssh', [...transport(target), [
      'set -e', 'test "$(uname -s)" = Linux', 'printf "linux\\n"',
      "awk '/^MemTotal:/{print $2} /^MemAvailable:/{print $2}' /proc/meminfo",
      'systemctl --user show -p Version >/dev/null',
      ...(reuse && reuse !== '-' ? [`test -d ${quote(target.cliHomeDir + '/app-seats/' + reuse + '/checkout')}`] : []),
      `sudo -n tailscale status --json | node -e 'let s="";process.stdin.on("data",v=>s+=v).on("end",()=>console.log(JSON.parse(s).Self.DNSName))'`,
      `bash -c ${quote(worker)} app-seat headroom`,
    ].join('\n')]);
    const [platform, total, available, dns, seatAvailable] = stdout.trim().split('\n');
    if (platform !== 'linux' || !Number.isSafeInteger(Number(total)) || !Number.isSafeInteger(Number(available))
      || Number(total) <= 32 * 1024 * 1024 || Number(available) <= 0
      || !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(dns ?? '')) {
      throw new Error('ineligible host or invalid memory/DNS observation');
    }
    const headroom = Math.min(Number(available) - (target.autoHostMemoryFloorKiB ?? 0), Number(seatAvailable));
    if (!Number.isSafeInteger(headroom) || headroom < minimumSeatHeadroomKiB) {
      throw new Error('insufficient QA seat headroom');
    }
    return { target, available: Number(available), headroom, dns: dns.replace(/\.$/, '') };
  } catch (error) {
    console.error(`App seat target ${target.name} unavailable: ${error.stderr?.trim() || error.message}`);
    return null;
  }
}

if (operation === 'configured') {
  for (const target of targets) console.log(fields(target).join('\t'));
} else {
  let selected = (await Promise.all(targets.filter(target => targetName || target.name !== fallbackName).map(probe)))
    .filter(Boolean).sort((a, b) => b.headroom - a.headroom || b.available - a.available)[0];
  const fallback = targets.find(target => target.name === fallbackName);
  if (!selected && !targetName && fallback) selected = await probe(fallback);
  if (!selected) throw new Error('No eligible App seat worker');
  console.log([...fields(selected.target), selected.dns].join('\t'));
}
