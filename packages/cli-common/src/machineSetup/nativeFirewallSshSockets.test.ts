import { expect, it } from 'vitest';
import { readNativeTcpListeners } from './nativeFirewallSshSockets.js';

// Lines as `ss` printed them on a computer that serves something on its Tailscale network.
const ss: Readonly<Record<string, string>> = {
    '-4': 'LISTEN 0 4096 100.84.248.35%tailscale0:443 0.0.0.0:* users:(("tailscaled",pid=900,fd=30))\n'
        + 'LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=150,fd=3))\n',
    '-6': 'LISTEN 0 4096 [fd7a:115c:a1e0::9a32:f825]%tailscale0:443 [::]:* users:(("tailscaled",pid=900,fd=31))\n'
        + 'LISTEN 0 4096 [fe80::1%eth0]:8080 [::]:* users:(("web",pid=901,fd=3))\n',
};

it('reads the open ports of a computer that listens on one network only, IPv4 and IPv6', async () => {
    const listeners = await readNativeTcpListeners(async (_program, [family]) => ss[family!]!, {
        scope: 'identity', readExecutable: async pid => pid === 150 ? '/usr/sbin/sshd' : '/usr/bin/other', assertExecutable: async () => undefined,
    });
    expect(listeners).toMatchObject([
        { hostAddress: '100.84.248.35', port: 443, interfaceName: 'tailscale0', ssh: false },
        { hostAddress: '0.0.0.0', port: 22, ssh: true },
        { hostAddress: 'fd7a:115c:a1e0::9a32:f825', port: 443, interfaceName: 'tailscale0', family: 6 },
        { hostAddress: 'fe80::1', port: 8080, interfaceName: 'eth0', family: 6 },
    ]);
});
