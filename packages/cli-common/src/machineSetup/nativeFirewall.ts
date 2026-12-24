import { readMachineFirewallKeptPortsV1, readMachineFirewallOpenedPortsV1, renderMachineFirewallOpenPortsV1, type MachineFirewallKeptPortsV1, type MachineFirewallOpenPortsV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import { chmod, chown, lstat, mkdir, readFile, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { isIP } from 'node:net';
import { firstPartyComponentCatalog } from '../firstPartyRuntime/componentCatalog.js';
import { networkInterfaces } from 'node:os';
import type { MachineFirewallRecoveryV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { MachineSetupEffectError, type MachineRecipeStepV1, type MachineSetupStepObservationV1, type MachineSetupNativeStageV1 } from './index.js';
import type { NativeRun } from './nativeSystemBackend.js';
import { readNativeTcpListeners, type NativeTcpListener } from './nativeFirewallSshSockets.js';
import { readDockerPublications } from './dockerPublications.js';
import { observeNativeCaddyFirewallBindings, readCaddyContainerFirewallExposures } from './nativeCaddy.js';
import { nativeFirewallTransitionObservationStepId, nativeFirewallTransitionStepId, readNativeFirewallCaddyBindings, readNativeFirewallPrivateWorkloads, replaceNativeFirewallPrivateWorkloads } from './nativeFirewallWorkloads.js';
import { createMachineFirewallTransitionObservationStepV1, renderNativeFirewallTransition, renderNativeFirewallTransitionStep, reviewNativeFirewallClosure } from './nativeFirewallTransition.js';
import type { MachineCaddyFirewallObservationV1, MachineFirewallClosureReviewV1, MachineFirewallPrivateWorkloadBindingsV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import { activateNativeFile, assertProtectedNativeTarget, inspectNativeAncestors, inspectNativePath, isMissingNativeFile,
    nativeFileDigest, type NativeFileState } from './nativeFileSafety.js';

type Firewall = Extract<MachineRecipeStepV1, { kind: 'firewall' }>;
const homeServerProgram = firstPartyComponentCatalog['happier-server'].executableBaseName;
/** What the port list calls the port the kernel itself holds for a tunnel. */
const wireGuard = 'WireGuard';
const rulesPath = '/etc/happier/firewall/rules.nft';
const unitPath = '/etc/systemd/system/happier-firewall.service';
const nft = '/usr/sbin/nft';
const unit = 'happier-firewall.service';
export const nativeFirewallUnit = '[Unit]\nDescription=Happier owned firewall\nAfter=network-pre.target docker.service\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/sbin/nft -f /etc/happier/firewall/rules.nft\n\n[Install]\nWantedBy=multi-user.target\n';
const rootOwner = { uid: 0, gid: 0 };
const locale = { LC_ALL: 'C' };
const tableReplacementPrefix = 'table inet happier\ndelete table inet happier\n';

/** A confinement check, not an nft parser: native nft owns syntax/semantics.
 * There is one top-level owned-table transaction, no include/variable/command
 * escape. Quoted strings/comments cannot open or close a native block. */
function confinedTable(value: string): string {
    if (/[\r\0]/.test(value)) throw new MachineSetupEffectError('validation_failed');
    const table = value.startsWith(tableReplacementPrefix) ? value.slice(tableReplacementPrefix.length) : value;
    let lexical = '', quoted = false, escaped = false, comment = false, depth = 0, closed = false;
    for (const char of table) {
        if (comment) { if (char === '\n') { comment = false; lexical += '\n'; } continue; }
        if (quoted) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') quoted = false;
            continue;
        }
        if (char === '#') { comment = true; continue; }
        if (closed && !/\s/.test(char)) throw new MachineSetupEffectError('validation_failed');
        if (char === '"') { quoted = true; lexical += '""'; continue; }
        if (char === '\\') throw new MachineSetupEffectError('validation_failed');
        if (char === '{') depth++;
        if (char === '}') { if (--depth < 0) throw new MachineSetupEffectError('validation_failed'); if (depth === 0) closed = true; }
        lexical += char;
    }
    if (quoted || depth !== 0 || !closed || !/^\s*table\s+inet\s+happier\s*\{/.test(lexical)) throw new MachineSetupEffectError('validation_failed');
    const body = lexical.replace(/^\s*table\s+inet\s+happier\s*\{/, '');
    if (/\b(?:include|define|undefine|import|export|flush|add|create|delete|replace|insert|destroy|reset|monitor|list|table)\b/.test(body)) {
        throw new MachineSetupEffectError('validation_failed');
    }
    return table;
}
function candidateRules(value: string) {
    if (!value.startsWith(tableReplacementPrefix)) throw new MachineSetupEffectError('validation_failed');
    confinedTable(value);
    return value;
}
/** Native list output is compared conservatively; a different canonical form
 * is drift, never a green claim inferred from mere table existence. */
function nativeFirewallTableTokens(value: string) {
    const table = confinedTable(value);
    let result = '', ordinary = '', quoted = false, escaped = false, comment = false;
    const flush = () => {
        // nft canonicalizes addresses and omits a full-length host prefix.
        const normalized = ordinary.replace(/\b((ip6?)\s+[sd]addr\s+)([\da-fA-F:.]+)(?:\/(\d+))?(?=[\s;]|$)/g,
            (match, selector: string, protocol: string, address: string, prefixText: string | undefined) => {
                const family = protocol === 'ip6' ? 6 : 4;
                const hostPrefix = family === 4 ? 32 : 128;
                const prefix = prefixText === undefined ? hostPrefix : Number(prefixText);
                if (prefix > hostPrefix || isIP(address) !== family) return match;
                const canonicalAddress = normalizedIp(address);
                return canonicalAddress === null ? match : `${selector}${canonicalAddress}/${prefix}`;
            });
        // Without a protocol table (/etc/protocols) it prints protocols as numbers.
        result += normalized.replace(/\bl4proto\s+(6|17)\b/g, (_, number: string) => `l4proto ${number === '6' ? 'tcp' : 'udp'}`)
            .replace(/[\s;]/g, '').replace(/priorityfilter-10/g, 'priority-10');
        ordinary = '';
    };
    for (const char of table) {
        if (comment) { if (char === '\n') { comment = false; ordinary += char; } continue; }
        if (quoted) {
            result += char;
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') quoted = false;
        } else if (char === '#') comment = true;
        else if (char === '"') { flush(); quoted = true; result += char; }
        else ordinary += char;
    }
    flush(); return result;
}
function equivalentTable(left: string, right: string) {
    return nativeFirewallTableTokens(left) === nativeFirewallTableTokens(right);
}

/** Conservative comparison of nft's line-oriented symbolic listing with rules
 * produced by our renderer. Unknown chains/rules cannot be silently discarded.
 * This is carryability evidence, not a second firewall policy renderer. */
function nativeFirewallUncarriedRules(table: string, declarations: readonly string[]): string[] | null {
    const rules = (value: string): string[] | null => {
        const result: string[] = [];
        let chain: string | undefined;
        for (const raw of confinedTable(value).split('\n')) {
            const line = raw.trim();
            if (!line || line.startsWith('#') || line === 'table inet happier {') continue;
            const opening = /^chain (input|forward) \{$/.exec(line);
            if (opening) { chain = opening[1]; continue; }
            if (line === '}') { chain = undefined; continue; }
            if (!chain) return null;
            if (/\bdrop;?$/.test(line)) continue;
            result.push(`table inet happier {\n chain ${chain} {\n ${line}\n }\n}\n`);
        }
        return result;
    };
    const existing = rules(table);
    const carried = new Set(declarations.flatMap(value => rules(value) ?? []).map(nativeFirewallTableTokens));
    return existing?.filter(rule => !carried.has(nativeFirewallTableTokens(rule))) ?? null;
}
function nativeFirewallRulesCarried(table: string, declarations: readonly string[]): boolean {
    return nativeFirewallUncarriedRules(table, declarations)?.length === 0;
}
type Boot = Readonly<{ present: boolean; enabled: boolean; running: boolean }>;
type Snapshot = Readonly<{ rules: NativeFileState; unit: NativeFileState; table: string | null; boot: Boot }>;
const absentFirewall: Snapshot = {
    rules: { kind: 'absent' }, unit: { kind: 'absent' }, table: null,
    boot: { present: false, enabled: false, running: false },
};
function firewallAbsent(state: Snapshot): boolean {
    return state.rules.kind === 'absent' && state.unit.kind === 'absent' && state.table === null && !state.boot.present;
}
type PrivateInterface = { providerId: string; networkIdentity: string; hostAddress: string; interfaceName: string };
type SshEndpoint = { interfaceName: string; hostAddress: string; port: number; sourceCidrs: string[] };
function legacyRecipeSshRules(endpoints: readonly SshEndpoint[]): string[] {
    return endpoints.flatMap(endpoint => endpoint.sourceCidrs.length ? [
        renderMachineFirewallOpenPortsV1({ tcp: [String(endpoint.port)], from: endpoint.sourceCidrs }).rules,
        ...(endpoint.sourceCidrs.includes(isIP(endpoint.hostAddress) === 4 ? '0.0.0.0/0' : '::/0')
            ? [renderMachineFirewallOpenPortsV1({ tcp: [String(endpoint.port)] }).rules] : []),
    ] : []);
}
/** An optional observation, not another native readiness or admission gate. */
export type MachineSetupFirewallTransitionFactsV1 = Readonly<{
    status: 'available'; externalInterfaces: string[]; privateInterfaces: PrivateInterface[]; retainedSshEndpoints: SshEndpoint[];
    privateWorkloadBindings?: MachineFirewallPrivateWorkloadBindingsV1[];
    openedPorts?: MachineFirewallOpenPortsV1;
    keptPorts?: MachineFirewallKeptPortsV1;
}> | Readonly<{ status: 'unavailable'; requiredFact: string }>;
type RestoreStep = Readonly<
    { kind: 'file'; path: string; state: NativeFileState; mode: number }
    | { kind: 'command'; executable: string; args: string[]; when?: 'unitCreated' | 'tablePresent'; input?: string }
>;
const quoteShell = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
/** The one ordered restoration program, shared by native undo and the recovery card. */
function restoreSteps(state: Snapshot): RestoreStep[] {
    const command = (executable: string, args: string[], when?: 'unitCreated' | 'tablePresent'): RestoreStep =>
        ({ kind: 'command', executable, args, ...(when ? { when } : {}) });
    // A drifted live policy is separate from the saved boot artifact. Restore
    // it after systemd so a service start cannot replace it with the boot rules.
    const liveRules = state.table !== null && state.rules.kind === 'file' && !equivalentTable(state.table, state.rules.bytes!.toString('utf8'))
        ? tableReplacementPrefix + confinedTable(state.table) : undefined;
    return [
        ...(state.unit.kind === 'absent' ? [command('systemctl', ['stop', '--', unit], 'unitCreated'),
            command('systemctl', ['disable', '--', unit], 'unitCreated')] : []),
        { kind: 'file', path: rulesPath, state: state.rules, mode: 0o600 },
        { kind: 'file', path: unitPath, state: state.unit, mode: 0o644 },
        ...(state.table === null ? [command(nft, ['delete', 'table', 'inet', 'happier'], 'tablePresent')]
            : liveRules === undefined ? [command(nft, ['-f', rulesPath])] : []),
        command('systemctl', ['daemon-reload']),
        ...(state.unit.kind !== 'absent' ? [command('systemctl', [state.boot.enabled ? 'enable' : 'disable', '--', unit])] : []),
        ...(state.boot.running ? [command('systemctl', ['start', '--', unit])]
            : state.unit.kind !== 'absent' ? [command('systemctl', ['stop', '--', unit])] : []),
        ...(liveRules === undefined ? [] : [{ kind: 'command' as const, executable: nft, args: ['-f', '-'], input: liveRules }]),
    ];
}
function restoreCommand(step: RestoreStep): string {
    if (step.kind === 'file') {
        if (step.state.kind === 'absent') return `rm -f -- ${quoteShell(step.path)}`;
        if (step.state.kind !== 'file') throw new MachineSetupEffectError('foreign_effect_conflict');
        return `printf '%s' ${quoteShell(step.state.bytes!.toString('utf8'))} > ${quoteShell(step.path)}\nchown 0:0 ${quoteShell(step.path)}\nchmod ${step.mode.toString(8)} ${quoteShell(step.path)}`;
    }
    const command = [step.executable, ...step.args].map(quoteShell).join(' ');
    if (step.when === 'unitCreated') return `if test -f ${quoteShell(unitPath)}; then ${command}; fi`;
    if (step.when === 'tablePresent') return `if ${quoteShell(nft)} list table inet happier >/dev/null 2>&1; then ${command}; fi`;
    if (step.input !== undefined) return `printf '%s' ${quoteShell(step.input)} | ${command}`;
    return command;
}
function recoveryData(state: Snapshot, steps: readonly RestoreStep[]): MachineFirewallRecoveryV1 {
    const file = (value: NativeFileState): MachineFirewallRecoveryV1['rules'] => {
        if (value.kind === 'absent') return { kind: 'absent' };
        if (value.kind !== 'file') throw new MachineSetupEffectError('foreign_effect_conflict');
        return { kind: 'file', content: value.bytes!.toString('utf8') };
    };
    return { rules: file(state.rules), unit: file(state.unit), table: state.table, boot: state.boot,
        restore: { capturedAt: new Date().toISOString(), commands: ['set -e', ...steps.map(restoreCommand)] } };
}
function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function normalizedIp(address: string): string | null {
    if (isIP(address) === 4) return address;
    return isIP(address) === 6 && !address.includes('%') ? new URL(`http://[${address}]`).hostname : null;
}
function nativeInputChains(items: readonly unknown[]) {
    return items.flatMap(item => {
        const chain = record(record(item)?.chain);
        return (chain?.hook === 'input' || chain?.type === 'filter'
            && (chain.hook === 'ingress' || chain.hook === 'prerouting')) && !filtersNothing(chain, items) ? [chain] : [];
    });
}
/** Debian's own empty `inet filter` table: a foreign chain that accepts and has no rule decides nothing. */
function filtersNothing(chain: Record<string, unknown>, items: readonly unknown[]): boolean {
    return !(chain.family === 'inet' && chain.table === 'happier') && chain.policy === 'accept' && typeof chain.name === 'string'
        && !items.some(item => {
            const rule = record(record(item)?.rule);
            return rule?.family === chain.family && rule?.table === chain.table && rule?.chain === chain.name;
        });
}

function ownedInputChain(chain: ReturnType<typeof nativeInputChains>[number] | undefined) {
    return chain?.family === 'inet' && chain.table === 'happier' && chain.hook === 'input'
        && chain.type === 'filter' && typeof chain.name === 'string' && ['accept', 'drop'].includes(String(chain.policy))
        ? chain : undefined;
}

/** Read the supported kernel input policy. A foreign rule set has no inferred effective policy. */
export function readNativeFirewallInputPosture(value: unknown): 'effective' | 'ineffective' | 'absent' | null {
    const items: unknown = record(value)?.nftables;
    if (!Array.isArray(items)) return null;
    const chains = nativeInputChains(items);
    if (chains.length === 0) return 'absent';
    const chain = chains.length === 1 ? ownedInputChain(chains[0]) : undefined;
    if (!chain) return null;
    const expressions = items.flatMap(item => {
        const rule = record(record(item)?.rule);
        return rule?.family === 'inet' && rule.table === 'happier' && rule.chain === chain.name ? [rule.expr] : [];
    });
    const rules: Record<string, unknown>[][] = [];
    for (const expr of expressions) {
        if (!Array.isArray(expr)) return null;
        const nodes = expr.map(record);
        if (nodes.some(node => !node)) return null;
        rules.push(nodes.filter((node): node is Record<string, unknown> => node !== undefined && !('counter' in node)));
    }
    const priorAcceptAll = rules.some(rule => rule.length === 1 && 'accept' in rule[0]!);
    if (priorAcceptAll) return 'ineffective';
    if (chain.policy === 'drop') return 'effective';
    const last = rules.at(-1);
    if (last?.length !== 2 || !('drop' in last[1]!)) return 'ineffective';
    const match = record(last[0]?.match);
    return record(record(match?.left)?.ct)?.key === 'state' && (match?.op === '==' || match?.op === 'in')
        && (match.right === 'new' || Array.isArray(match.right) && match.right.length === 1 && match.right[0] === 'new')
        ? 'effective' : null;
}

/** Only the native owner's supported input-policy vocabulary is proved here.
 * Unknown expressions/jumps are unavailable, never a guessed inverse policy.
 * Source-restricted deny/subtraction is intentionally not approximated. */
export function readNativeFirewallSshSources(value: unknown, endpoint: Omit<SshEndpoint, 'sourceCidrs'>, protocol: 'tcp' | 'udp' = 'tcp'): string[] | null {
    const items = record(value)?.nftables;
    if (!Array.isArray(items)) return null;
    const chains = nativeInputChains(items);
    const chain = chains.length === 1 ? ownedInputChain(chains[0]) : undefined;
    if (!chain) return null;
    const family = isIP(endpoint.hostAddress), anySource = family === 4 ? '0.0.0.0/0' : '::/0';
    const sources: string[] = [];
    const matches = (actual: string | number, expected: unknown): boolean | null => {
        if (typeof expected === 'string' || typeof expected === 'number') return actual === expected;
        // libnftables emits list expressions as bare arrays (including ct state).
        const set = Array.isArray(expected) ? expected : record(expected)?.set;
        return Array.isArray(set) && set.every(item => typeof item === typeof actual) ? set.includes(actual) : null;
    };
    for (const item of items) {
        const rule = record(record(item)?.rule);
        if (!rule || rule.chain !== chain.name) continue;
        if (rule.family !== 'inet' || rule.table !== 'happier' || !Array.isArray(rule.expr)) return null;
        let applies = true, destinationDependent = false, source: string | undefined, verdict: 'accept' | 'drop' | undefined;
        for (const raw of rule.expr) {
            const expr = record(raw);
            if (!expr || Object.keys(expr).length !== 1 || verdict) return null;
            if ('counter' in expr) continue;
            if ('accept' in expr || 'drop' in expr) { verdict = 'accept' in expr ? 'accept' : 'drop'; continue; }
            const match = record(expr.match), left = record(match?.left);
            if (!match || !left || !['==', 'in'].includes(String(match.op))) return null;
            const meta = record(left.meta), payload = record(left.payload), ct = record(left.ct);
            let matched: boolean | null = null;
            if (meta?.key === 'iifname') matched = matches(endpoint.interfaceName, match.right);
            else if (meta?.key === 'nfproto') matched = matches(family === 4 ? 'ipv4' : 'ipv6', match.right);
            else if (meta?.key === 'l4proto') matched = matches(protocol, match.right);
            else if (ct?.key === 'state') matched = matches('new', match.right);
            else if (['tcp', 'udp'].includes(String(payload?.protocol)) && payload?.field === 'dport') matched = payload.protocol === protocol && matches(endpoint.port, match.right);
            else if (['ip', 'ip6'].includes(String(payload?.protocol)) && ['saddr', 'daddr'].includes(String(payload?.field))) {
                if ((payload!.protocol === 'ip' ? 4 : 6) !== family) matched = false;
                else if (payload!.field === 'saddr') {
                    const prefix = record(record(match.right)?.prefix);
                    const address = prefix?.addr ?? match.right;
                    const length = prefix?.len ?? (family === 4 ? 32 : 128);
                    if (typeof address !== 'string' || isIP(address) !== family || !Number.isInteger(length)
                        || Number(length) < 0 || Number(length) > (family === 4 ? 32 : 128)) return null;
                    const cidr = `${address}/${length}`;
                    if (source && source !== cidr) return null;
                    source = cidr; matched = true;
                } else {
                    // A wildcard socket's destination-dependent policy cannot
                    // be collapsed to one source scope without broadening it.
                    if (endpoint.hostAddress === '0.0.0.0' || endpoint.hostAddress === '::') {
                        destinationDependent = true; matched = true;
                    } else matched = typeof match.right === 'string' ? normalizedIp(endpoint.hostAddress) === normalizedIp(match.right) : null;
                }
            }
            if (matched === null) return null;
            applies &&= matched;
        }
        if (!applies) continue;
        if (destinationDependent) return null;
        if (!verdict) return null;
        if (verdict === 'drop') return source ? null : [...new Set(sources)];
        if (!source) return [anySource];
        sources.push(source);
    }
    return chain.policy === 'accept' ? [anySource] : [...new Set(sources)];
}

type NativeOutput = (executable: string, args: readonly string[]) => Promise<string>;
async function readDefaultRouteInterfaces(output: NativeOutput): Promise<string[]> {
    const routes = await Promise.all(['-4', '-6'].map(async family => {
        const value: unknown = JSON.parse(await output('ip', ['-j', family, 'route', 'show', 'default']));
        if (!Array.isArray(value)) throw new MachineSetupEffectError('required_fact_unavailable');
        return value.flatMap(raw => {
            const route = record(raw);
            const hops = route?.nexthops;
            const devices = Array.isArray(hops) ? hops.map((hop: unknown) => record(hop)?.dev) : [route?.dev];
            if (route?.dst !== 'default' || !devices.length || devices.some(device => typeof device !== 'string' || !device)) {
                throw new MachineSetupEffectError('required_fact_unavailable');
            }
            return devices as string[];
        });
    }));
    return [...new Set(routes.flat())];
}
const isLinkLocal = (address: string) => address.startsWith('169.254.') || /^fe[89ab][0-9a-f]:/i.test(address);
/** A computer whose way out has only link-local addresses is reached over its provider's host alone. Happier's
 * firewall denies every new connection it doesn't know, so there it would cut the provider's: running commands
 * in the computer, and waking it. */
function reachedOnlyThroughProvider(externalInterfaces: readonly string[], interfaces: ReturnType<typeof networkInterfaces>): boolean {
    return externalInterfaces.length > 0 && externalInterfaces.every(name =>
        interfaces[name]?.length && interfaces[name].every(entry => isLinkLocal(entry.address)));
}

export function createNativeFirewallBackend(run: NativeRun, recover: NativeRun, signal?: AbortSignal) {
    const effect = async (invoke: NativeRun, executable: string, args: readonly string[], input?: string) => {
        if ((await invoke(executable, args, locale, input === undefined ? undefined : Buffer.from(input))).code !== 0) {
            throw new MachineSetupEffectError('native_effect_failed');
        }
    };
    const boot = async (invoke = run): Promise<Boot> => {
        const result = await invoke('systemctl', ['show', '--property=LoadState', '--property=UnitFileState', '--property=ActiveState', '--', unit], locale);
        const fields = Object.fromEntries(result.stdout.trim().split('\n').map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
        if (result.code !== 0) throw new MachineSetupEffectError('required_fact_unavailable');
        if (fields.LoadState === 'not-found') return { present: false, enabled: false, running: false };
        if (fields.LoadState !== 'loaded' || !['enabled', 'disabled'].includes(fields.UnitFileState ?? '')
            || !['active', 'inactive', 'failed'].includes(fields.ActiveState ?? '')) throw new MachineSetupEffectError('required_fact_unavailable');
        return { present: true, enabled: fields.UnitFileState === 'enabled', running: fields.ActiveState === 'active' };
    };
    const tablePresent = async (invoke = run): Promise<boolean> => {
        const catalog = await invoke(nft, ['-j', 'list', 'tables'], locale);
        if (catalog.code !== 0) throw new MachineSetupEffectError('required_fact_unavailable');
        const value: unknown = JSON.parse(catalog.stdout);
        if (!value || typeof value !== 'object' || !('nftables' in value) || !Array.isArray(value.nftables)) throw new MachineSetupEffectError('required_fact_unavailable');
        return value.nftables.some((entry: unknown) => entry !== null && typeof entry === 'object' && 'table' in entry
            && entry.table !== null && typeof entry.table === 'object' && 'family' in entry.table && entry.table.family === 'inet'
            && 'name' in entry.table && entry.table.name === 'happier');
    };
    const table = async (invoke = run): Promise<string | null> => {
        if (!await tablePresent(invoke)) return null;
        // Compare the same symbolic vocabulary as the owned rules file.
        // Numeric output also rewrites ct state/direction and protocol names.
        const result = await invoke(nft, ['-s', 'list', 'table', 'inet', 'happier'], locale);
        if (result.code !== 0) throw new MachineSetupEffectError('required_fact_unavailable');
        confinedTable(result.stdout);
        return result.stdout;
    };
    const inspect = async (step: Firewall, invoke = run): Promise<Snapshot> => {
        candidateRules(step.rules);
        await assertProtectedNativeTarget(nft, 0, true);
        await assertProtectedNativeTarget(rulesPath, 0o600);
        await assertProtectedNativeTarget(unitPath, 0o644);
        const init = (await readFile('/proc/1/comm', 'utf8')).trim();
        if (init !== 'systemd') throw new MachineSetupEffectError('required_fact_unavailable');
        const [rules, definition, nativeTable, service] = await Promise.all([
            inspectNativePath(rulesPath, false, true), inspectNativePath(unitPath, false, true), table(invoke), boot(invoke),
        ]);
        if (rules.kind === 'file') candidateRules(rules.bytes!.toString('utf8'));
        if (definition.kind === 'file' ? definition.bytes!.toString('utf8') !== nativeFirewallUnit : service.present) {
            throw new MachineSetupEffectError('foreign_effect_conflict');
        }
        // Recipe replacement owns drift when both protected artifacts identify
        // the table. Removal and live Network transition planning require the
        // installed policy to match its rules file.
        if (nativeTable) {
            if (rules.kind !== 'file') throw new MachineSetupEffectError('foreign_effect_conflict');
            if ((step.operation === 'remove' || step.id === nativeFirewallTransitionObservationStepId || definition.kind !== 'file')
                && !equivalentTable(nativeTable, rules.bytes!.toString('utf8'))) {
                throw new MachineSetupEffectError('foreign_effect_conflict');
            }
        }
        if (step.operation === 'remove') {
            const declared = readMachineFirewallOpenedPortsV1(step.rules);
            const saved = rules.kind === 'file' ? rules.bytes!.toString('utf8') : undefined;
            const installed = saved === undefined ? undefined : readMachineFirewallOpenedPortsV1(saved);
            // Composed SSH and service permits do not change the recipe's
            // declaration. Live/saved agreement is still required above.
            if (saved !== undefined ? declared && installed
                ? renderMachineFirewallOpenPortsV1(declared).rules !== renderMachineFirewallOpenPortsV1(installed).rules
                : saved !== step.rules
                : definition.kind !== 'absent' || service.present) throw new MachineSetupEffectError('foreign_effect_conflict');
        }
        return { rules, unit: definition, table: nativeTable, boot: service };
    };
    const available = async () => {
        await assertProtectedNativeTarget(nft, 0, true);
        const version = await run(nft, ['--version'], locale);
        if (version.errorCode === 'ENOENT') return false;
        if (version.code !== 0) throw new MachineSetupEffectError('required_fact_unavailable');
        return true;
    };
    /** Whether a person has Happier's firewall on: it filters now, or systemd
     * loads it at the next start. Saved rules alone stay behind when someone
     * switches it off by hand. The daemon asks this without root, where a missing
     * rules file and the unit's state are readable but the table is not; what it
     * cannot read counts as on, and the root invocation asks again. */
    const isOn = async (): Promise<boolean> => {
        try {
            await lstat(rulesPath);
            return (await boot()).enabled || await available() && await tablePresent();
        } catch (error) { signal?.throwIfAborted(); return !isMissingNativeFile(error); }
    };
    /** The Firewall recipe a person reviews, not a Network, address or share change. */
    const isRecipe = (step: Firewall) => !step.operation && step.id !== nativeFirewallTransitionStepId
        && step.id !== nativeFirewallTransitionObservationStepId && readMachineFirewallOpenedPortsV1(step.rules) !== undefined;
    const satisfied = (step: Firewall, state: Snapshot) => step.operation === 'remove' ? firewallAbsent(state)
        : state.rules.kind === 'file' && state.rules.bytes!.toString('utf8') === step.rules
        && state.unit.kind === 'file' && state.unit.bytes!.toString('utf8') === nativeFirewallUnit
        && state.table !== null && equivalentTable(state.table, step.rules) && state.boot.enabled && state.boot.running;
    /** `census` also lists what listens now, and which of those ports others reach. */
    const transitionFacts = async (step: Firewall, state: Snapshot, census = false): Promise<{
        fact: MachineSetupFirewallTransitionFactsV1; privateScopeAvailable: boolean; openPorts?: readonly NativeTcpListener[];
        listeners?: readonly NativeTcpListener[];
    }> => {
        let requiredFact = 'kernelRoutes';
        let privateScopeAvailable = !step.exposures?.some(exposure => exposure.exposure === 'privateNetwork');
        const output = async (executable: string, args: readonly string[]) => {
            const result = await run(executable, args, locale);
            if (result.code !== 0) throw new MachineSetupEffectError('required_fact_unavailable');
            return result.stdout;
        };
        try {
            requiredFact = 'openedPorts';
            const openedPorts = state.rules.kind === 'file' ? readMachineFirewallOpenedPortsV1(state.rules.bytes!.toString('utf8')) : undefined;
            requiredFact = 'keptPorts';
            const keptPorts = state.rules.kind === 'file' ? readMachineFirewallKeptPortsV1(state.rules.bytes!.toString('utf8')) : undefined;
            requiredFact = 'privateWorkloadBindings';
            // While the firewall is on, each deploy keeps its shares in the saved rules.
            // Turning it on takes the shares that are served now.
            const privateWorkloadBindings = (state.table === null ? step.caddyObservation?.privateWorkloads : undefined)
                ?? (state.rules.kind === 'file' ? readNativeFirewallPrivateWorkloads(state.rules.bytes!.toString('utf8')) : []);
            // Only the CHECK-only discovery step selects one Environment over
            // retained policy. Materialized steps already declare their complete
            // desired exposures; withdrawn addresses must not be resurrected.
            const selectedWorkloads = step.id === nativeFirewallTransitionObservationStepId
                ? readNativeFirewallPrivateWorkloads(step.rules).reduce(
                    (retained, selected) => replaceNativeFirewallPrivateWorkloads(retained, selected), privateWorkloadBindings)
                : [];
            const exposures = [...(step.exposures ?? []), ...selectedWorkloads.flatMap(item => item.bindings.map(binding => binding.exposure))];
            privateScopeAvailable = !exposures.some(exposure => exposure.exposure === 'privateNetwork');
            requiredFact = 'kernelRoutes';
            const externalInterfaces = await readDefaultRouteInterfaces(output);
            requiredFact = 'kernelInterfaceAddresses';
            const interfaces = networkInterfaces();
            if (externalInterfaces.some(name => !interfaces[name]?.length)) throw new MachineSetupEffectError('required_fact_unavailable');
            if (state.table === null && reachedOnlyThroughProvider(externalInterfaces, interfaces)) {
                requiredFact = 'providerConnection';
                throw new MachineSetupEffectError('required_fact_unavailable');
            }
            requiredFact = 'privateInterfaces';
            const privateInterfaces: PrivateInterface[] = [];
            for (const exposure of exposures) {
                if (exposure.exposure !== 'privateNetwork') continue;
                const address = normalizedIp(exposure.hostAddress);
                const names = Object.entries(interfaces).filter(([, entries]) => entries?.some(entry =>
                    !entry.internal && address !== null && normalizedIp(entry.address) === address)).map(([name]) => name);
                if (['0.0.0.0', '::'].includes(exposure.hostAddress) || names.length !== 1 || externalInterfaces.includes(names[0]!)
                    || !exposure.providerId || !exposure.networkIdentity) throw new MachineSetupEffectError('required_fact_unavailable');
                const found = { providerId: exposure.providerId, networkIdentity: exposure.networkIdentity,
                    hostAddress: exposure.hostAddress, interfaceName: names[0]! };
                if (!privateInterfaces.some(item => JSON.stringify(item) === JSON.stringify(found))) privateInterfaces.push(found);
            }
            privateScopeAvailable = true;
            requiredFact = 'sshListeners';
            const retainedSshEndpoints: SshEndpoint[] = [];
            const listeners = await readNativeTcpListeners(output, { scope: 'strict-ssh', census,
                assertExecutable: async executable => {
                    requiredFact = 'sshExecutableIdentity';
                    await assertProtectedNativeTarget(executable, 0, true);
                    requiredFact = 'sshListeners';
                },
            });
            // No program holds a WireGuard port: the kernel does. Someone may be connected through that tunnel.
            const unnamed = listeners.filter(listener => listener.protocol === 'udp' && !listener.name);
            if (unnamed.length) {
                const links = (JSON.parse(await output('ip', ['-d', '-j', 'link', 'show'])) as unknown[]).map(link => record(record(link)?.linkinfo));
                // Another tunnel of the kernel says which port is its own; WireGuard doesn't.
                if (links.some(link => link?.info_kind === 'wireguard')) for (const listener of unnamed)
                    if (!links.some(link => record(link?.info_data)?.port === listener.port)) Object.assign(listener, { name: wireGuard });
            }
            // Docker can forward a published port without a program that listens there.
            if (census) for (const { protocol, hostAddress, hostPort, composeService, containerName }
                of await readDockerPublications(args => run('docker', args, locale)) ?? []) {
                const address = hostAddress || '0.0.0.0', family = isIP(address), name = composeService ?? containerName;
                if (family && !listeners.some(listener => (listener.protocol ?? 'tcp') === protocol && listener.port === hostPort
                    && listener.family === family && ['0.0.0.0', '::', address].includes(listener.hostAddress)))
                    listeners.push({ hostAddress: address, port: hostPort, family: family === 4 ? 4 : 6, ssh: false, protocol, ...(name ? { name } : {}) });
            }
            for (const { hostAddress, port, family } of listeners.filter(listener => listener.ssh)) {
                const wildcard = hostAddress === '0.0.0.0' || hostAddress === '::';
                const boundInterfaces = wildcard ? Object.entries(interfaces).filter(([, entries]) =>
                    entries?.some(entry => !entry.internal && isIP(entry.address) === family)).map(([name]) => name)
                    : Object.entries(interfaces).filter(([, entries]) =>
                    entries?.some(entry => normalizedIp(entry.address) === normalizedIp(hostAddress))).map(([name]) => name);
                if (!wildcard && boundInterfaces.length !== 1) throw new MachineSetupEffectError('required_fact_unavailable');
                for (const interfaceName of boundInterfaces) {
                    if (!interfaces[interfaceName]?.some(entry =>
                        !entry.internal && isIP(entry.address) === family)) continue;
                    if (!retainedSshEndpoints.some(item => item.interfaceName === interfaceName && item.hostAddress === hostAddress && item.port === port)) {
                        retainedSshEndpoints.push({ interfaceName, hostAddress, port, sourceCidrs: [family === 4 ? '0.0.0.0/0' : '::/0'] });
                    }
                }
            }
            // A program can wait on an address family that no interface has; nobody reaches it there.
            const listeningOn = (listener: NativeTcpListener) => listener.interfaceName ? [listener.interfaceName] : Object.entries(interfaces)
                .filter(([, entries]) => entries?.some(entry => !entry.internal && isIP(entry.address) === listener.family
                    && (listener.hostAddress === '0.0.0.0' || listener.hostAddress === '::'
                        || normalizedIp(entry.address) === normalizedIp(listener.hostAddress)))).map(([name]) => name);
            const reachable = census ? listeners.filter(listener => listeningOn(listener).length) : undefined;
            let openPorts = reachable;
            const obsoleteSshEndpoints: SshEndpoint[] = [];
            if (state.table !== null && listeners.length) {
                requiredFact = 'retainedSshPolicy';
                const policy: unknown = JSON.parse(await output(nft, ['-j', 'list', 'table', 'inet', 'happier']));
                for (const endpoint of retainedSshEndpoints) {
                    const sources = readNativeFirewallSshSources(policy, endpoint);
                    if (sources === null) throw new MachineSetupEffectError('required_fact_unavailable');
                    endpoint.sourceCidrs = sources;
                }
                // Wildcard SSH used to produce one permit per interface,
                // including Docker bridges. A removed interface is no longer
                // a desired endpoint, but its old SSH permit still has an owner.
                const oldInterfaces = new Set([...state.table.matchAll(/^\s*iifname ("(?:[^"\\]|\\.)*") /gm)]
                    .map(match => String(JSON.parse(match[1]!))));
                for (const interfaceName of oldInterfaces) {
                    if (interfaces[interfaceName]?.length) continue;
                    for (const listener of listeners.filter(item => item.ssh
                        && (item.hostAddress === '0.0.0.0' || item.hostAddress === '::'))) {
                        const endpoint = { interfaceName, hostAddress: listener.hostAddress, port: listener.port };
                        const sourceCidrs = readNativeFirewallSshSources(policy, endpoint);
                        if (sourceCidrs !== null) obsoleteSshEndpoints.push({ ...endpoint, sourceCidrs });
                    }
                }
                // A permit for one of its addresses has no single source list, and still lets people in.
                openPorts = openPorts?.filter(listener => listeningOn(listener).some(interfaceName =>
                    readNativeFirewallSshSources(policy, { interfaceName, hostAddress: listener.hostAddress, port: listener.port }, listener.protocol)?.length !== 0));
            }
            if (state.table !== null && (step.id === nativeFirewallTransitionObservationStepId || step.id === nativeFirewallTransitionStepId)) {
                requiredFact = 'unrepresentedFirewallPermits';
                // Include retained workload declarations before a selected withdrawal:
                // those permits have an owner and can be deliberately removed.
                const carried = renderNativeFirewallTransitionStep(state.rules.kind === 'file'
                    ? readNativeFirewallCaddyBindings(state.rules.bytes!.toString('utf8')) ?? {} : {}, privateWorkloadBindings,
                    [...retainedSshEndpoints, ...obsoleteSshEndpoints], openedPorts, keptPorts);
                // Before opened-port declarations, the recipe expressed SSH
                // without an interface selector. Recognize that writer's
                // shape using the same port/source policy read from nft.
                const recipeSsh = legacyRecipeSshRules(retainedSshEndpoints);
                const uncarried = nativeFirewallUncarriedRules(state.table, [step.rules, carried.rules, ...recipeSsh]);
                if (uncarried === null || uncarried.length) {
                    return { fact: { status: 'unavailable', requiredFact }, privateScopeAvailable };
                }
            }
            return { fact: { status: 'available', externalInterfaces, privateInterfaces, retainedSshEndpoints,
                ...(openedPorts ? { openedPorts } : {}),
                ...(keptPorts ? { keptPorts } : {}),
                ...(privateWorkloadBindings.length ? { privateWorkloadBindings } : {}) }, privateScopeAvailable,
                ...(reachable ? { listeners: reachable } : {}),
                // These keep their connections, which they opened themselves; the firewall never cuts an established one.
                // Ports 68 and 546 only ask for this computer's own address, and the answers get through.
                ...(openPorts ? { openPorts: openPorts.filter(listener => listener.protocol !== 'udp'
                    || listener.name !== 'tailscaled' && listener.port !== 68 && listener.port !== 546 && !(listener.name === basename(process.execPath) && listener.port >= 32768)) } : {}) };
        } catch (error) {
            if (signal?.aborted) throw error;
            return { fact: { status: 'unavailable', requiredFact }, privateScopeAvailable };
        }
    };
    /** Root sees the computer's Docker; the daemon has said what its own one serves.
     * That stands in only for a Docker root could not read, and an empty answer only when it is a rootless one's.
     * What root did read and could not carry stays a refusal. */
    const observeCaddy = async ({ daemonBindings, daemonRootless, privateNetworks }: NonNullable<Firewall['caddyObservation']>): Promise<MachineCaddyFirewallObservationV1> => {
        const observed = await observeNativeCaddyFirewallBindings({ privateNetworks }, {
            run: command => run(command.executable, command.args, command.env), signal,
        });
        const rootSawNone = observed.status === 'ready' ? !readCaddyContainerFirewallExposures(observed.bindings).length
            : observed.details?.requiredFact === 'caddyContainer';
        return daemonBindings && rootSawNone && (daemonRootless || readCaddyContainerFirewallExposures(daemonBindings).length)
            ? { status: 'ready', bindings: daemonBindings } : observed;
    };
    // The recipe replaces its declaration, not other Happier writers' permits.
    // Both CHECK and APPLY consume this same candidate renderer. Unknown live
    // drift is still repairable; saved declarations retain their own lifecycle.
    const recipeCandidate = async (step: Firewall, state: Snapshot,
        transition: Awaited<ReturnType<typeof transitionFacts>>): Promise<Readonly<{ step: Firewall; closure?: MachineFirewallClosureReviewV1 }>> => {
        const opened = readMachineFirewallOpenedPortsV1(step.rules);
        if (!opened || !isRecipe(step)) return { step };
        if (transition.fact.status !== 'available') throw new MachineSetupEffectError('required_fact_unavailable', {
            kind: 'native_check_unavailable', reason: 'required_fact_unavailable', phase: 'apply', stepId: step.id,
            requiredFact: transition.fact.requiredFact,
        });
        const facts = transition.fact;
        const workloads = facts.privateWorkloadBindings ?? [];
        // The addresses served now decide. Turning the firewall on finds those
        // that came while it was off; never guess a scope.
        const observed = await observeCaddy(step.caddyObservation ?? { privateNetworks: [] });
        let caddy = observed.status === 'ready' ? observed.bindings : undefined;
        if (!caddy || !step.caddyObservation?.daemonBindings && !readCaddyContainerFirewallExposures(caddy).length) {
            // Only rules in force still say what was served when Caddy cannot be read,
            // or when root sees none and the daemon could not look in its own Docker.
            const saved = state.table !== null && state.rules.kind === 'file' ? state.rules.bytes!.toString('utf8') : undefined;
            caddy = (saved ? readNativeFirewallCaddyBindings(saved) : undefined) ?? caddy;
            if (!caddy && (!saved || !nativeFirewallRulesCarried(saved, [
                renderNativeFirewallTransitionStep({}, workloads, facts.retainedSshEndpoints, facts.openedPorts, facts.keptPorts).rules,
                ...legacyRecipeSshRules(facts.retainedSshEndpoints),
            ]))) throw new MachineSetupEffectError('required_fact_unavailable', {
                kind: 'native_check_unavailable', reason: 'required_fact_unavailable', phase: 'apply', stepId: step.id,
                requiredFact: 'caddyFirewall',
            });
        }
        // People reach a Home on this computer at any of its addresses. Whatever listens on
        // that port may be the Home, unless it is Happier's own Caddy, which closes with its last address.
        const served = readCaddyContainerFirewallExposures(caddy ?? {});
        const kept = state.table !== null ? facts.keptPorts : undefined;
        const listening = (protocol: 'tcp' | 'udp', keep: (listener: NativeTcpListener) => boolean) => [...new Set([...(kept?.[protocol] ?? []),
            ...(transition.listeners ?? []).filter(listener => listener.protocol === protocol && keep(listener)).map(listener => listener.port)])]
            .sort((left, right) => left - right);
        // SSH that anyone reaches at every address stays reachable on a network this computer joins later,
        // such as a private one. A scope someone narrowed stays as narrow as it is.
        const sshEverywhere = (port: number) => {
            const endpoints = facts.retainedSshEndpoints.filter(endpoint => endpoint.port === port);
            return endpoints.length > 0 && endpoints.every(({ hostAddress, sourceCidrs }) =>
                hostAddress === '0.0.0.0' && sourceCidrs.includes('0.0.0.0/0') || hostAddress === '::' && sourceCidrs.includes('::/0'));
        };
        const ssh = [...new Set((transition.listeners ?? []).filter(listener => listener.ssh && sshEverywhere(listener.port))
            .map(listener => listener.port))].sort((left, right) => left - right);
        const tcp = listening('tcp', listener => !listener.ssh
            && (step.caddyObservation?.homePorts?.includes(listener.port) || listener.name === homeServerProgram)
            && !served.some(exposure => exposure.hostPort === listener.port && isIP(exposure.hostAddress) === listener.family
                && (exposure.hostAddress === listener.hostAddress || ['0.0.0.0', '::'].includes(exposure.hostAddress))));
        const udp = listening('udp', listener => listener.name === wireGuard);
        const candidate = renderNativeFirewallTransition(caddy ?? {}, workloads, facts.retainedSshEndpoints, opened,
            tcp.length || udp.length || ssh.length ? { tcp, udp, ...(ssh.length ? { ssh } : {}) } : undefined);
        return { step: { ...step, rules: candidate.step.rules, exposures: [...(step.exposures ?? []), ...(candidate.step.exposures ?? [])] },
            ...(transition.openPorts ? { closure: reviewNativeFirewallClosure(candidate, transition.openPorts) } : {}) };
    };
    const observe = async (step: Firewall): Promise<MachineSetupStepObservationV1> => {
        try {
            candidateRules(step.rules);
            if (!await available()) return { stepId: step.id, status: 'unsupported', reason: 'required_fact_unavailable', facts: { requiredFact: 'systemNft' } };
            const caddy = step.caddyObservation && step.id === nativeFirewallTransitionObservationStepId
                ? await observeCaddy(step.caddyObservation) : undefined;
            if (caddy?.status === 'unavailable') return { stepId: step.id, status: 'unavailable',
                reason: 'required_fact_unavailable', facts: { firewallTransition: { status: 'unavailable',
                    requiredFact: caddy.details?.requiredFact ?? 'caddyFirewall',
                    ...(caddy.details ? { remedy: caddy.details.remedy } : {}), caddy } } };
            const observedStep = caddy?.status === 'ready' ? { ...step,
                rules: createMachineFirewallTransitionObservationStepV1({ caddy: caddy.bindings,
                    privateWorkloadBindings: readNativeFirewallPrivateWorkloads(step.rules)[0] }).rules,
                exposures: [...(step.exposures ?? []), ...readCaddyContainerFirewallExposures(caddy.bindings)] } : step;
            const state = await inspect(observedStep);
            if (step.operation === 'remove') return { stepId: step.id, status: satisfied(step, state) ? 'satisfied' : 'drifted', facts: {} };
            const transition = await transitionFacts(observedStep, state, isRecipe(step));
            const candidate = await recipeCandidate(step, state, transition);
            step = candidate.step;
            return { stepId: step.id, status: transition.privateScopeAvailable ? satisfied(step, state) ? 'satisfied' : 'drifted' : 'unavailable',
                ...(!transition.privateScopeAvailable ? { reason: 'required_fact_unavailable' as const } : {}), facts: {
                rulesDigest: state.rules.kind === 'file' ? state.rules.digest! : null,
                unitDigest: state.unit.kind === 'file' ? state.unit.digest! : null,
                ownedTableDigest: state.table === null ? null : nativeFileDigest(state.table),
                bootEnabled: state.boot.enabled, bootActive: state.boot.running,
                firewallTransition: { ...transition.fact, ...(caddy ? { caddy } : {}) },
                ...(candidate.closure ? { firewallClosure: candidate.closure } : {}),
            } };
        } catch (error) {
            if (signal?.aborted) throw error;
            return { stepId: step.id, status: isMissingNativeFile(error) ? 'unsupported' : 'unavailable',
                reason: error instanceof MachineSetupEffectError ? error.reasonCode : 'required_fact_unavailable',
                facts: error instanceof MachineSetupEffectError && error.failure?.requiredFact
                    ? { firewallTransition: { status: 'unavailable', requiredFact: error.failure.requiredFact } } : {} };
        }
    };
    const stage = async (step: Firewall): Promise<MachineSetupNativeStageV1> => {
        candidateRules(step.rules);
        if (!await available()) throw new MachineSetupEffectError('required_fact_unavailable');
        const previous = await inspect(step);
        if (step.operation === 'remove' && previous.rules.kind === 'file') {
            step = { ...step, rules: previous.rules.bytes!.toString('utf8') };
        }
        if (isRecipe(step)) {
            step = (await recipeCandidate(step, previous, await transitionFacts(step, previous, true))).step;
        }
        const restoration = restoreSteps(previous);
        const recovery = recoveryData(previous, restoration);
        if (satisfied(step, previous)) return {
            recovery,
            verify: async () => !signal?.aborted && satisfied(step, await inspect(step)),
            commit() {},
            async undo() {
                // A later constructor may have changed native state and then
                // failed its own undo before it could return a stage handle.
                // Resolve only when THIS captured original state is proved;
                // recovery must not inherit forward-operation cancellation.
                if (!satisfied(step, await inspect(step, recover))) throw new MachineSetupEffectError('required_fact_unavailable');
            },
        };
        if (previous.table !== null && step.id === nativeFirewallTransitionStepId && step.operation !== 'remove') {
            const transition = await transitionFacts(step, previous);
            if (transition.fact.status === 'unavailable') throw new MachineSetupEffectError('required_fact_unavailable', {
                kind: 'native_check_unavailable', reason: 'required_fact_unavailable', phase: 'apply', stepId: step.id,
                requiredFact: transition.fact.requiredFact,
            });
        }
        const created: string[] = [];
        let settled = false, mutationPossible = false;
        const ensureDirectory = async (path: string): Promise<void> => {
            await inspectNativeAncestors(path, true);
            try { const stat = await lstat(path); if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== 0 || (stat.mode & 0o022)) throw new MachineSetupEffectError('foreign_effect_conflict'); }
            catch (error) {
                if (!isMissingNativeFile(error)) throw error;
                await ensureDirectory(dirname(path)); await mkdir(path, { mode: 0o755 }); await chown(path, 0, 0); await chmod(path, 0o755); created.push(path);
            }
        };
        const restore = async (path: string, state: NativeFileState, mode: number) => {
            await assertProtectedNativeTarget(path, mode);
            const current = await inspectNativePath(path, false, true);
            const stagedBytes = path === rulesPath ? step.rules : nativeFirewallUnit;
            if (current.kind === 'file' && current.bytes!.toString('utf8') !== stagedBytes
                && (state.kind !== 'file' || !current.bytes!.equals(state.bytes!))) throw new MachineSetupEffectError('foreign_effect_conflict');
            if (state.kind === 'absent') { if (current.kind !== 'absent') await unlink(path); }
            else if (state.kind === 'file') await activateNativeFile({ path, bytes: state.bytes!, mode, owner: rootOwner,
                previous: current, protectedTarget: true });
            else throw new MachineSetupEffectError('foreign_effect_conflict');
        };
        const runRestoration = async (target: Snapshot, operations: readonly RestoreStep[], invoke: typeof run) => {
            const currentUnit = await inspectNativePath(unitPath, false, true);
            const unitCreated = target.unit.kind === 'absent' && currentUnit.kind === 'file';
            if (unitCreated && currentUnit.bytes!.toString('utf8') !== nativeFirewallUnit) throw new MachineSetupEffectError('foreign_effect_conflict');
            for (const operation of operations) {
                if (operation.kind === 'file') await restore(operation.path, operation.state, operation.mode);
                else {
                    if (operation.when === 'unitCreated' && !unitCreated) continue;
                    if (operation.when === 'tablePresent' && !await table(invoke)) continue;
                    await effect(invoke, operation.executable, operation.args, operation.input);
                }
            }
        };
        const undo = async () => {
            if (settled) return;
            if (!mutationPossible) {
                for (const path of created.reverse()) await rmdir(path);
                settled = true;
                return;
            }
            // Recovery stays in this same invocation and native owner, but must
            // not inherit the already-aborted forward-effect signal.
            await assertProtectedNativeTarget(nft, 0, true);
            const currentTable = await table(recover);
            if (currentTable !== null && !equivalentTable(currentTable, step.rules)
                && (previous.table === null || !equivalentTable(currentTable, previous.table))) {
                throw new MachineSetupEffectError('foreign_effect_conflict');
            }
            await runRestoration(previous, restoration, recover);
            const restoredTable = await table(recover), restoredBoot = await boot(recover);
            if ((previous.table === null) !== (restoredTable === null) || previous.table !== null && restoredTable !== null && !equivalentTable(previous.table, restoredTable)
                || restoredBoot.enabled !== previous.boot.enabled || restoredBoot.running !== previous.boot.running) throw new MachineSetupEffectError('required_fact_unavailable');
            for (const path of created.reverse()) await rmdir(path);
            settled = true;
        };
        try {
            if (step.operation === 'remove') {
                mutationPossible = true;
                await runRestoration(absentFirewall, restoreSteps(absentFirewall), run);
            } else {
                await ensureDirectory(dirname(rulesPath)); await ensureDirectory(dirname(unitPath));
                await activateNativeFile({ path: rulesPath, bytes: step.rules, mode: 0o600, owner: rootOwner, previous: previous.rules,
                    protectedTarget: true, signal, validate: async candidate => {
                        if ((await run(nft, ['-c', '-f', candidate], locale)).code !== 0) throw new MachineSetupEffectError('validation_failed');
                        mutationPossible = true;
                        await effect(run, nft, ['-f', candidate]);
                    } });
                await activateNativeFile({ path: unitPath, bytes: nativeFirewallUnit, mode: 0o644, owner: rootOwner, previous: previous.unit,
                    protectedTarget: true, signal });
                await effect(run, 'systemctl', ['daemon-reload']); await effect(run, 'systemctl', ['enable', '--', unit]);
                await effect(run, 'systemctl', ['start', '--', unit]);
            }
            const verify = async () => !signal?.aborted && satisfied(step, await inspect(step));
            if (!await verify()) throw new MachineSetupEffectError('required_fact_unavailable');
            return { recovery, verify, commit() {
                if (settled) return;
                // The interpreter verifies the FINAL current stage before
                // releasing this whole invocation's stack. An earlier stage
                // must not be re-required after a reviewed later replacement.
                settled = true;
            }, undo };
        } catch (error) { await undo(); throw error; }
    };
    return { isOn, observe, stage, async apply(step: Firewall) {
        const pending = await stage(step);
        try {
            if (!await pending.verify()) throw new MachineSetupEffectError('required_fact_unavailable');
            await pending.commit();
        } catch (error) { await pending.undo(); throw error; }
    } };
}
