import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { readFile } from 'node:fs/promises';
import { MachineSetupEffectError, readNativeFirewallInputPosture, readNativeFirewallSshSources, parseNativeListenerAddress, readNativeTcpListeners,
  readNativeEffectiveSshPolicy, isMissingNativeFile, type NativeRun } from '@happier-dev/cli-common/machineSetup';

type NativeSecurityUnread = Readonly<{ kind: 'unread'; reason: 'needs_admin_to_check' | 'admin_access_unavailable'
  | 'ssh_reachability_unobserved' | 'ssh_policy_unobserved' | 'firewall_unobserved' }>;
type Ssh = NativeSecurityUnread | Readonly<{ kind: 'no_reachable_listener' }> | Readonly<{
  kind: 'observed'; rootCredentialAllowed: boolean | null; passwordAllowed: boolean | null;
}>;
type Firewall = NativeSecurityUnread | Readonly<{ kind: 'effective' | 'ineffective' }>;
export type NativeMachineSecurityObservation = NativeSecurityUnread | Readonly<{
  kind: 'observed'; nonLoopbackListener: boolean; ssh: Ssh; firewall: Firewall;
}>;

const observedUnread = (reason: NativeSecurityUnread['reason']): NativeSecurityUnread => ({ kind: 'unread', reason });
const noSshListener = { kind: 'no_reachable_listener' } as const;
const locale = { LC_ALL: 'C' };

function normalizeAddress(address: string): string {
  return isIP(address) === 6 ? new URL(`http://[${address}]`).hostname.slice(1, -1) : address;
}

function isLoopback(address: string): boolean {
  const normalized = normalizeAddress(address);
  return normalized.startsWith('127.') || normalized === '::1' || normalized.startsWith('::ffff:7f');
}

type ReadFile = (path: string, encoding: 'utf8') => Promise<string>;

async function hasLegacyInputFirewall(read: ReadFile): Promise<boolean> {
  for (const path of ['/proc/net/ip_tables_names', '/proc/net/ip6_tables_names']) {
    try { if ((await read(path, 'utf8')).trim()) return true; }
    catch (error) { if (!isMissingNativeFile(error)) throw error; }
  }
  return false;
}

type SshOptions = Awaited<ReturnType<typeof readNativeEffectiveSshPolicy>>['options'];

function allowsSshMethod(policy: SshOptions, directive: string, method: string): boolean | null {
  const allowed = policy.get(directive)?.[0];
  const methods = policy.get('authenticationmethods')?.[0];
  if (allowed === 'no') return false;
  if (allowed !== 'yes' || !methods) return null;
  return methods === 'any' || methods.split(/[ ,]/).some(entry => entry.split(':')[0] === method);
}

function sshStatus(values: readonly (boolean | null)[]): boolean | null {
  return values.includes(true) ? true : values.includes(null) || values.length === 0 ? null : false;
}

/** P20 observes local listeners and kernel input policy once; no network connection is made. */
export async function observeNativeMachineSecurity(input: Readonly<{
  run: NativeRun;
  platform?: NodeJS.Platform;
  privileged: boolean;
  unavailableReason?: 'needs_admin_to_check' | 'admin_access_unavailable';
  signal?: AbortSignal;
  readInterfaces?: typeof networkInterfaces;
  readFile?: ReadFile;
  readExecutable?: (pid: number) => Promise<string>;
  assertExecutable?: (path: string) => Promise<unknown>;
}>): Promise<NativeMachineSecurityObservation> {
  if ((input.platform ?? process.platform) !== 'linux') return observedUnread('ssh_reachability_unobserved');
  const output = async (executable: string, args: readonly string[]) => {
    input.signal?.throwIfAborted();
    const result = await input.run(executable, args, locale);
    if (result.code !== 0) throw new MachineSetupEffectError(
      result.errorCode === 'EPERM' || result.errorCode === 'EACCES' ? 'needs_admin_to_check' : 'required_fact_unavailable');
    return result.stdout;
  };
  const adminGap = observedUnread(input.unavailableReason ?? 'needs_admin_to_check');
  try {
    const readUdp = async (family: 4 | 6) => {
      const raw = await output('/usr/bin/ss', [`-${family}`, '-H', '-lun']);
      return raw.split('\n').filter(line => line.trim()).map(line => {
        const columns = line.trim().split(/\s+/);
        if (columns.length < 5) throw new MachineSetupEffectError('required_fact_unavailable');
        return parseNativeListenerAddress(columns[3]!, family, true);
      });
    };
    const readFirewall = async (): Promise<unknown> => {
      const rules: unknown = JSON.parse(await output('/usr/sbin/nft', ['-j', 'list', 'ruleset']));
      if (await hasLegacyInputFirewall(input.readFile ?? readFile)) throw new MachineSetupEffectError('required_fact_unavailable');
      return rules;
    };
    const [tcp, udp4, udp6, firewallProbe] = await Promise.allSettled([
      readNativeTcpListeners(output, { readExecutable: input.readExecutable, scope: input.privileged ? 'identity' : 'listeners',
        assertExecutable: input.assertExecutable, identifyAddress: hostAddress => !isLoopback(hostAddress) }),
      readUdp(4), readUdp(6), input.privileged ? readFirewall() : undefined,
    ]);
    if (tcp.status === 'rejected') throw tcp.reason;
    if (udp4.status === 'rejected') throw udp4.reason;
    if (udp6.status === 'rejected') throw udp6.reason;
    if (input.signal?.aborted && firewallProbe.status === 'rejected') throw firewallProbe.reason;
    input.signal?.throwIfAborted();
    const remoteTcp = tcp.value.filter(listener => !isLoopback(listener.hostAddress));
    const nonLoopbackListener = remoteTcp.length > 0
      || [udp4.value, udp6.value].some(listeners => listeners.some(listener => !isLoopback(listener.hostAddress)));
    const base = { kind: 'observed', nonLoopbackListener } as const;
    if (!input.privileged) return { ...base, firewall: adminGap, ssh: remoteTcp.length ? adminGap : noSshListener };

    if (firewallProbe.status === 'rejected') {
      return { ...base, firewall: observedUnread('firewall_unobserved'),
        ssh: remoteTcp.some(listener => listener.ssh !== false) ? observedUnread('ssh_reachability_unobserved') : noSshListener };
    }
    const rules = firewallProbe.value;
    const posture = readNativeFirewallInputPosture(rules);
    const firewall: Firewall = posture ? { kind: posture === 'effective' ? 'effective' : 'ineffective' }
      : observedUnread('firewall_unobserved');
    if (remoteTcp.every(listener => listener.ssh === false)) return { ...base, firewall, ssh: noSshListener };
    if (!posture) return { ...base, firewall, ssh: observedUnread('ssh_reachability_unobserved') };

    const interfaces = (input.readInterfaces ?? networkInterfaces)();
    let unknownScope = remoteTcp.some(listener => listener.ssh === null);
    type SshContext = Parameters<typeof readNativeEffectiveSshPolicy>[1];
    const contexts = new Map<string, SshContext>();
    for (const listener of remoteTcp.filter(entry => entry.ssh === true)) {
      const { hostAddress, port, family } = listener;
      const wildcard = hostAddress === '0.0.0.0' || hostAddress === '::';
      const bindings = Object.entries(interfaces).flatMap(([name, addresses]) =>
        listener.interfaceName && listener.interfaceName !== name ? [] : (addresses ?? [])
        .filter(entry => !entry.internal && isIP(entry.address) === family
          && (wildcard || normalizeAddress(entry.address) === normalizeAddress(hostAddress)))
        .map(entry => ({ name, address: entry.address })));
      if (bindings.length === 0) unknownScope = true;
      for (const { name, address } of bindings) {
        const sources = posture !== 'absent' ? readNativeFirewallSshSources(rules, { hostAddress: address, port, interfaceName: name })
          : [family === 4 ? '0.0.0.0/0' : '::/0'];
        if (!sources) { unknownScope = true; continue; }
        for (const source of sources) {
          const [sourceAddress, prefix] = source.split('/');
          // An unbounded source scope permits ordinary remote addresses; this representative
          // does not contact the network and supplies the source-address Match parameter.
          const remote = prefix === '0' ? family === 4 ? '192.0.2.1' : '2001:db8::1' : sourceAddress!;
          const key = JSON.stringify([address, port, remote]);
          contexts.set(key, { user: 'root', host: remote, address: remote, localAddress: address, localPort: port });
        }
      }
    }
    if (!contexts.size && !unknownScope) return { ...base, firewall, ssh: noSshListener };
    const probe = async (context: SshContext) => {
      try {
        input.signal?.throwIfAborted();
        const { options: policy, hasMatch } = await readNativeEffectiveSshPolicy(input.run, context);
        const password = allowsSshMethod(policy, 'passwordauthentication', 'password');
        const interactive = allowsSshMethod(policy, 'kbdinteractiveauthentication', 'keyboard-interactive');
        const permitRoot = policy.get('permitrootlogin')?.[0];
        const publicKey = allowsSshMethod(policy, 'pubkeyauthentication', 'publickey');
        const root = permitRoot === 'no' ? false
          : permitRoot === 'yes' && password === true ? true
            : ['yes', 'prohibit-password', 'without-password'].includes(permitRoot ?? '') && publicKey === true ? true : null;
        // A Match sample can establish an allowed method, but cannot prove a
        // denial across the listener. Keyboard-interactive may use PAM passwords.
        const passwordAllowed = password === false && interactive !== false ? null : password;
        return { hasMatch, root: hasMatch && root !== true ? null : root,
          password: hasMatch && passwordAllowed !== true ? null : passwordAllowed };
      } catch (error) {
        if (input.signal?.aborted || error instanceof MachineSetupEffectError && error.reasonCode === 'needs_admin_to_check') throw error;
        return { hasMatch: null, root: null, password: null };
      }
    };
    const [first, ...remaining] = contexts.values();
    try {
      const initial = first ? await probe(first) : null;
      const policies = initial?.hasMatch === false ? [initial]
        : [initial, ...await Promise.all(remaining.map(probe))];
      input.signal?.throwIfAborted();
      return { ...base, firewall, ssh: { kind: 'observed',
        rootCredentialAllowed: sshStatus([...policies.map(policy => policy?.root ?? null), ...(unknownScope ? [null] : [])]),
        passwordAllowed: sshStatus([...policies.map(policy => policy?.password ?? null), ...(unknownScope ? [null] : [])]) } };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      return { ...base, firewall, ssh: adminGap };
    }
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return observedUnread('ssh_reachability_unobserved');
  }
}
