import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { applyManagedSshRepairAccess } from './applyManagedSshRepairAccess.js';
import { MANAGED_SSH_REPAIR_USERNAME } from './repairAccess.js';

const [kind, fixture, expected, serviceUser] = process.argv.slice(2);
const bare = path => readFileSync(path, 'utf8').trim().split(' ').slice(0, 2).join(' ');
const valid = bare('/tmp/repair-client.pub');
const repairPublicKey = fixture === 'valid' ? valid : fixture === 'other'
  ? bare('/tmp/repair-other-client.pub') : `${valid}\n${valid}`;
const request = kind === 'remove' ? { kind } : { kind, repairPublicKey };
const uid = execFileSync('/usr/bin/id', ['-u', serviceUser], { encoding: 'utf8' }).trim();
const result = await applyManagedSshRepairAccess(request, {
  // The disposable container has sshd and sudo but does not boot systemd.
  readHostFile: async path => {
    if (path === `/proc/${process.pid}/status`) return `PPid:\t1\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`;
    if (path === `/proc/${process.pid}/cgroup`) return `0::/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/happier-daemon.fixture.service\n`;
    return readFileSync(path, 'utf8');
  },
  readEffectiveSshPolicy: async () => {
    if (kind === 'remove') throw new Error('Removal must work without the installed SSH policy');
    const effective = spawnSync('/usr/sbin/sshd', ['-ddd', '-T', '-f', '/etc/ssh/sshd_config', '-C',
      `user=${MANAGED_SSH_REPAIR_USERNAME},host=localhost,addr=127.0.0.1`], { encoding: 'utf8' });
    if (effective.status !== 0) throw new Error('Could not read the real sshd effective config');
    const options = new Map();
    for (const line of effective.stdout.trim().split('\n')) {
      const separator = line.indexOf(' ');
      if (separator > 0) {
        const name = line.slice(0, separator);
        options.set(name, [...(options.get(name) ?? []), line.slice(separator + 1).trim()]);
      }
    }
    return { options, hasMatch: /^debug3: checking (?:match for |syntax for 'Match )/m.test(effective.stderr) };
  },
});
const outcome = result.status !== 'refused' ? result.status : result.reason === 'unsupported_sshd_configuration'
  ? `${result.reason}:${result.detail}` : result.reason;
if (outcome !== expected) {
  throw new Error(`Native ${kind} expected ${expected}, received ${outcome}`);
}
if (result.status === 'installed' && result.hostPublicKey !== bare('/tmp/repair-host.pub')) throw new Error('Wrong host key evidence');
if (result.status === 'installed') execFileSync('/usr/sbin/visudo', ['-c', '-q']);
