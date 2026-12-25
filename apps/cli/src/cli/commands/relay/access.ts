import { readAvailableRelayAccessDescriptors, showRelayAccessHelp } from './accessHelp';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';

import type { SshAuth } from '@/capabilities/systemTasks/ssh/sshTransport';
import type { RelayAccessConfig, RelayAccessExecutionContext, RelayAccessProviderId } from "@happier-dev/cli-common/relayAccess";
import type * as systemTasks from '@happier-dev/cli-common/systemTasks';
import type { FeatureId, SystemTaskJsonObject } from '@happier-dev/protocol';
import type { getActiveServerProfile } from '@/server/serverProfiles';
import type { ServerSelectionMutationMode } from '../backgroundServiceFollowUp';

let relayAccessRuntimePromise: Promise<Readonly<{
    jsonEnvelope: typeof import('@/cli/output/jsonEnvelope');
    agents: typeof import('@happier-dev/cli-common/agents');
    output: typeof import('@happier-dev/cli-common/output');
    relayAccess: typeof import('@happier-dev/cli-common/relayAccess');
    systemTasks: typeof import('@happier-dev/cli-common/systemTasks');
}>> | null = null;

function loadRelayAccessRuntime() {
    relayAccessRuntimePromise ??= Promise.all([
        import('@/cli/output/jsonEnvelope'),
        import('@happier-dev/cli-common/agents'),
        import('@happier-dev/cli-common/output'),
        import('@happier-dev/cli-common/relayAccess'),
        import('@happier-dev/cli-common/systemTasks'),
    ]).then(([jsonEnvelope, agents, output, relayAccess, systemTasksMod]) => ({
        jsonEnvelope,
        agents,
        output,
        relayAccess,
        systemTasks: systemTasksMod,
    }));
    return relayAccessRuntimePromise;
}

let relayAccessSshRuntimePromise: Promise<Readonly<{
    childProcess: typeof import('node:child_process');
    sshTransport: typeof import('@/capabilities/systemTasks/ssh/sshTransport');
    sshHostTrustPrompt: typeof import('@/cli/commands/sshHostTrustPrompt');
    promptInput: typeof import('@/terminal/prompts/promptInput');
    ssh: typeof import('@happier-dev/cli-common/ssh');
}>> | null = null;

function loadRelayAccessSshRuntime() {
    relayAccessSshRuntimePromise ??= Promise.all([
        import('node:child_process'),
        import('@/capabilities/systemTasks/ssh/sshTransport'),
        import('@/cli/commands/sshHostTrustPrompt'),
        import('@/terminal/prompts/promptInput'),
        import('@happier-dev/cli-common/ssh'),
    ]).then(([childProcess, sshTransport, sshHostTrustPrompt, promptInput, ssh]) => ({
        childProcess,
        sshTransport,
        sshHostTrustPrompt,
        promptInput,
        ssh,
    }));
    return relayAccessSshRuntimePromise;
}

type RelayAccessSubcommandOptions = Readonly<{
    selectionMutationMode?: ServerSelectionMutationMode;
}>;

type RelayAccessJsonResult = Readonly<{
    configured: boolean;
    providerId: RelayAccessProviderId | null;
    shareUrl: string | null;
    state: string;
}>;


function relayAccessTargetToJson(target: systemTasks.RelayAccessTaskTarget): SystemTaskJsonObject {
    if (target.kind === 'local') {
        return { kind: 'local' };
    }

    const ssh = target.ssh;
    return {
        kind: 'ssh',
        ssh: {
            target: ssh.target,
            auth: ssh.auth,
            ...(typeof ssh.port === 'number' ? { port: ssh.port } : {}),
            ...(ssh.identityFile ? { identityFile: ssh.identityFile } : {}),
            ...(ssh.sshConfigFile ? { sshConfigFile: ssh.sshConfigFile } : {}),
            ...(ssh.knownHostsPath ? { knownHostsPath: ssh.knownHostsPath } : {}),
        },
    };
}

function takeFlag(args: string[], flag: string): Readonly<{ present: boolean; rest: string[] }> {
    const rest: string[] = [];
    let present = false;

    for (const current of args) {
        if (current === flag) {
            present = true;
            continue;
        }
        rest.push(current);
    }

    return { present, rest };
}

function takeFlagValue(args: string[], flag: string): Readonly<{ value: string | null; rest: string[] }> {
    const rest: string[] = [];
    let value: string | null = null;

    for (let index = 0; index < args.length; index += 1) {
        const current = String(args[index] ?? '');
        if (current === flag) {
            const next = String(args[index + 1] ?? '');
            if (!next || next.startsWith('--')) {
                throw new Error(`Missing value for ${flag}`);
            }
            value = next;
            index += 1;
            continue;
        }
        if (current.startsWith(`${flag}=`)) {
            const next = current.slice(`${flag}=`.length);
            if (!next) {
                throw new Error(`Missing value for ${flag}`);
            }
            value = next;
            continue;
        }
        rest.push(current);
    }

    return { value, rest };
}

function isRelayAccessFeatureEnabled(featureId: FeatureId): boolean {
    return resolveCliFeatureDecision({ featureId, env: process.env }).state === 'enabled';
}

function normalizeProviderId(value: string | null): RelayAccessProviderId {
    const raw = String(value ?? '').trim();
    if (!raw) throw new Error('Missing required flag: --provider');
    const descriptor = readAvailableRelayAccessDescriptors(isRelayAccessFeatureEnabled).find(candidate => candidate.id === raw);
    if (!descriptor) throw new Error('Invalid or unavailable relay access provider');
    return descriptor.id;
}

function ensureNonEmptyString(value: string | null, label: string): string {
    const text = String(value ?? "").trim();
    if (!text) throw new Error(`Missing required flag: ${label}`);
    if (text.includes("\n") || text.includes("\r")) {
        throw new Error(`Invalid ${label}: expected a single line`);
    }
    return text;
}

async function ensureCanonicalHttpUrl(value: string | null, label: string): Promise<string> {
    const { relayAccess } = await loadRelayAccessRuntime();
    const normalized = relayAccess.normalizeRelayAccessCanonicalPublicServerUrl(value);
    if (!normalized) {
        throw new Error(`Invalid ${label}: expected an http(s) URL`);
    }
    return normalized;
}

function resolveActiveLocalRelayUrl(
    active: Awaited<ReturnType<typeof getActiveServerProfile>> | null,
    isLocalishServerUrl: (url: string) => boolean,
): string | null {
    if (!active || active.id === 'cloud') return null;
    if (active.localServerUrl && isLocalishServerUrl(active.localServerUrl)) return active.localServerUrl;
    return isLocalishServerUrl(active.serverUrl) ? active.serverUrl : null;
}

async function resolveRelayAccessUpstreamUrl(explicitValue: string | null, target: systemTasks.RelayAccessTaskTarget): Promise<string> {
    if (explicitValue) {
        return await ensureCanonicalHttpUrl(explicitValue, '--upstream-url');
    }

    // The Home saved here is on this computer, not on the one reached over SSH.
    if (target.kind === 'ssh') {
        throw new Error('Missing required upstream URL: with --ssh, pass --upstream-url <url> with the address of the Home on that computer.');
    }

    const [{ getActiveServerProfile }, { isLocalishServerUrl }] = await Promise.all([
        import('@/server/serverProfiles'),
        import('@/server/serverUrlClassification'),
    ]);
    const activeProfile = await getActiveServerProfile().catch(() => null);
    const localRelayUrl = resolveActiveLocalRelayUrl(activeProfile, isLocalishServerUrl);
    if (localRelayUrl) {
        return await ensureCanonicalHttpUrl(localRelayUrl, 'active relay local URL');
    }

    throw new Error('Missing required upstream URL: pass --upstream-url <url> or activate a server profile with a local URL.');
}

async function parseConfigFromArgs(providerId: RelayAccessProviderId, args: string[]): Promise<RelayAccessConfig> {
    const { relayAccess } = await loadRelayAccessRuntime();
    const descriptor = relayAccess.getRelayAccessProviderDescriptor({ kind: 'builtin', id: providerId });
    const configArg = takeFlagValue(args, '--config');
    const refsArg = takeFlagValue(configArg.rest, '--credential-refs');
    let rest = refsArg.rest;
    const fields: Record<string, unknown> = {};
    const properties = descriptor.definition.configSchema.properties;
    if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
        for (const [name, schema] of Object.entries(properties)) {
            if (!schema || typeof schema !== 'object' || Array.isArray(schema) || schema.type !== 'string') continue;
            const field = takeFlagValue(rest, `--${name}`);
            rest = field.rest;
            if (field.value !== null) {
                if (configArg.value !== null) throw new Error('Use either --config or individual config fields');
                fields[name] = ensureNonEmptyString(field.value, `--${name}`);
            }
        }
    }
    // Never include unknown arguments: they may be obsolete raw credential flags.
    if (rest.length) throw new Error('Unknown relay access configure arguments');
    let config: unknown = fields;
    let credentialRefs: unknown = [];
    try {
        if (configArg.value !== null) config = JSON.parse(configArg.value);
        if (refsArg.value !== null) credentialRefs = JSON.parse(refsArg.value);
    } catch {
        throw new Error('Invalid relay access JSON');
    }
    const selection = relayAccess.parseRelayAccessConfig({ provider: descriptor.provider, config, credentialRefs });
    if (!selection) throw new Error('Invalid relay access selection');
    return selection;
}

async function parsePersistedConfigFromJson(raw: string): Promise<RelayAccessConfig | null> {
    const { relayAccess } = await loadRelayAccessRuntime();
    try { return relayAccess.parseRelayAccessConfig(JSON.parse(raw), relayAccess.relayAccessProviderDescriptors.filter(descriptor =>
        descriptor.definition.targets.includes('homeRelay'))); }
    catch { return null; }
}

async function readPersistedConfig(): Promise<RelayAccessConfig | null> {
    const { agents, relayAccess } = await loadRelayAccessRuntime();
    const record = await relayAccess.readLocalRelayAccessConfig(agents.resolveHappyHomeDirFromEnvironment(process.env));
    return relayAccess.parseRelayAccessConfig(record?.selection, relayAccess.relayAccessProviderDescriptors.filter(descriptor =>
        descriptor.definition.targets.includes('homeRelay')));
}

function normalizeRelayAccessSshAuthValue(value: string | null, identityFile: string | null): systemTasks.SystemTaskSshConnectionConfig['auth'] {
    const raw = String(value ?? '').trim();
    if (raw === 'agent' || raw === 'keyfile' || raw === 'password') {
        return raw;
    }
    if (!raw) {
        return identityFile ? 'keyfile' : 'agent';
    }
    throw new Error(`Invalid SSH auth mode: ${raw}`);
}

async function resolveRelayAccessSshPassword(sshTarget: string): Promise<string> {
    const envPassword = String(process.env.HAPPIER_SSH_PASSWORD ?? '').trim();
    if (envPassword) {
        return envPassword;
    }
    const [{ isInteractiveTerminal }, { promptSecret }] = await Promise.all([
        import('@/terminal/prompts/promptInput'),
        import('@/terminal/prompts/promptSecret'),
    ]);
    if (!isInteractiveTerminal()) {
        throw new Error('Password SSH auth requires an interactive terminal or HAPPIER_SSH_PASSWORD.');
    }
    return (await promptSecret(`SSH password for ${sshTarget}: `)).trim();
}

async function resolveRelayAccessSshTarget(args: string[]): Promise<Readonly<{ target: systemTasks.RelayAccessTaskTarget; rest: string[] }>> {
    let rest = [...args];
    const ssh = takeFlagValue(rest, '--ssh');
    rest = ssh.rest;
    const sshPort = takeFlagValue(rest, '--ssh-port');
    rest = sshPort.rest;
    const sshConfigFile = takeFlagValue(rest, '--ssh-config-file');
    rest = sshConfigFile.rest;
    const sshAuth = takeFlagValue(rest, '--ssh-auth');
    rest = sshAuth.rest;
    const identityFile = takeFlagValue(rest, '--identity-file');
    rest = identityFile.rest;
    const knownHostsPath = takeFlagValue(rest, '--known-hosts-path');
    rest = knownHostsPath.rest;
    const trustedHostKey = takeFlagValue(rest, '--trusted-host-key');
    rest = trustedHostKey.rest;

    if (!ssh.value && (sshPort.value || sshConfigFile.value || sshAuth.value || identityFile.value || knownHostsPath.value || trustedHostKey.value)) {
        throw new Error('Missing required flag: --ssh (when using SSH-specific options).');
    }

    if (!ssh.value) {
        return {
            target: { kind: 'local' },
            rest,
        };
    }

    const normalizedTrustedHostKey = trustedHostKey.value?.trim() ?? '';
    if (normalizedTrustedHostKey && (normalizedTrustedHostKey.includes('\n') || normalizedTrustedHostKey.includes('\r'))) {
        throw new Error('Invalid --trusted-host-key: expected a single known_hosts line');
    }

    const auth = normalizeRelayAccessSshAuthValue(sshAuth.value, identityFile.value);
    const sshTarget = ensureNonEmptyString(ssh.value, '--ssh');
    const port = (() => {
        const raw = String(sshPort.value ?? '').trim();
        if (!raw) return null;
        const parsed = Number.parseInt(raw, 10);
        if (!Number.isInteger(parsed) || parsed <= 0) {
            throw new Error('Missing or invalid value for --ssh-port');
        }
        return parsed;
    })();
    const normalizedTarget: systemTasks.SystemTaskSshConnectionConfig = {
        target: sshTarget,
        auth,
        ...(typeof port === 'number' ? { port } : {}),
        ...(sshConfigFile.value?.trim() ? { sshConfigFile: sshConfigFile.value.trim() } : {}),
        ...(identityFile.value?.trim() ? { identityFile: identityFile.value.trim() } : {}),
        ...(knownHostsPath.value?.trim() ? { knownHostsPath: knownHostsPath.value.trim() } : {}),
        ...(normalizedTrustedHostKey ? { trustedHostKey: normalizedTrustedHostKey } : {}),
    };

    if (normalizedTrustedHostKey && !normalizedTarget.knownHostsPath) {
        throw new Error('Missing required flag: --known-hosts-path (when using --trusted-host-key).');
    }

    return {
        target: {
            kind: 'ssh',
            ssh: normalizedTarget,
        },
        rest,
    };
}

async function resolveRelayAccessSshAuth(ssh: systemTasks.SystemTaskSshConnectionConfig): Promise<SshAuth> {
    if (ssh.auth === 'agent') {
        return { mode: 'agent' };
    }
    if (ssh.auth === 'keyfile') {
        const identityFile = String(ssh.identityFile ?? '').trim();
        if (!identityFile) {
            throw new Error('SSH keyfile auth requires an identity file.');
        }
        return { mode: 'keyFile', privateKeyPath: identityFile };
    }
    const password = await resolveRelayAccessSshPassword(ssh.target);
    return { mode: 'password', password };
}

type RelayAccessSshRunner = Readonly<{
    runRemoteText: (remoteCommand: string) => Promise<Readonly<{ status: number; stdout: string; stderr: string }>>;
}>;

async function createRelayAccessSshRunner(params: Readonly<{
    ssh: systemTasks.SystemTaskSshConnectionConfig;
    auth: SshAuth;
    assumeYes: boolean;
}>): Promise<RelayAccessSshRunner> {
    const [{ systemTasks: systemTasksMod }, sshRuntime] = await Promise.all([
        loadRelayAccessRuntime(),
        loadRelayAccessSshRuntime(),
    ]);
    const interactive = sshRuntime.promptInput.isInteractiveTerminal();
    const ssh = params.ssh;
    const knownHostsPath = String(ssh.knownHostsPath ?? '').trim();
    const knownHostsMode: 'app' | 'system' = knownHostsPath ? 'app' : 'system';

    const ensureTrustedHostKey = () => {
        if (knownHostsMode !== 'app') return;
        const trustedHostKey = String(ssh.trustedHostKey ?? '').trim();
        if (!trustedHostKey) return;
        sshRuntime.ssh.writeKnownHostsTextSync(knownHostsPath, existing => {
            if (existing.includes(trustedHostKey)) return existing;
            const suffix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
            return `${existing}${suffix}${trustedHostKey}`;
        });
    };

    function resolveSshEndpointForKeyscan(): Readonly<{ host: string; port?: number }> {
        const parsedTarget = systemTasksMod.parseSshTarget(ssh.target);
        const explicitPort = typeof ssh.port === 'number' && Number.isFinite(ssh.port) && ssh.port > 0
            ? Math.floor(ssh.port)
            : undefined;
        const baselinePort = explicitPort;

        const sshConfigFile = String(ssh.sshConfigFile ?? '').trim();
        if (!sshConfigFile) {
            return {
                host: parsedTarget.host,
                ...(typeof baselinePort === 'number' ? { port: baselinePort } : {}),
            };
        }

        const result = sshRuntime.childProcess.spawnSync('ssh', ['-G', '-F', sshConfigFile, ssh.target], { encoding: 'utf8', windowsHide: true });
        if (result.error) {
            throw result.error;
        }
        if ((result.status ?? 1) !== 0) {
            const stderr = String(result.stderr ?? '').trim();
            const stdout = String(result.stdout ?? '').trim();
            const detail = stderr || stdout;
            throw new Error(detail ? `SSH config resolution failed: ${detail}` : 'SSH config resolution failed');
        }

        const values = new Map<string, string>();
        for (const line of String(result.stdout ?? '').split(/\r?\n/u)) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const splitIndex = trimmed.indexOf(' ');
            if (splitIndex < 0) continue;
            const key = trimmed.slice(0, splitIndex).trim().toLowerCase();
            const value = trimmed.slice(splitIndex + 1).trim();
            if (key && value) {
                values.set(key, value);
            }
        }

        const resolvedPort = Number(values.get('port') ?? '');
        return {
            host: values.get('hostname')?.trim() || parsedTarget.host,
            ...(explicitPort
                ? { port: explicitPort }
                : (Number.isFinite(resolvedPort) && resolvedPort > 0
                    ? { port: Math.floor(resolvedPort) }
                    : (typeof baselinePort === 'number' ? { port: baselinePort } : {}))),
        };
    }

    const ensureHostTrusted = (() => {
        let resolved = false;
        return async () => {
            if (resolved) return;
            if (knownHostsMode !== 'app') {
                resolved = true;
                return;
            }
            if (ssh.trustedHostKey) {
                ensureTrustedHostKey();
                resolved = true;
                return;
            }

            const parsedTarget = systemTasksMod.parseSshTarget(ssh.target);
            const host = parsedTarget.host.trim();
            if (!host) {
                throw new Error('Missing required SSH host.');
            }

            const endpoint = resolveSshEndpointForKeyscan();
            const scannedOutput = sshRuntime.ssh.sshKeyscanSync({
                host: endpoint.host,
                ...(typeof endpoint.port === 'number' ? { port: endpoint.port } : {}),
                timeoutSec: 10,
            });
            const scanned = systemTasksMod.extractFirstScannedSshKnownHostLine(scannedOutput);
            const trust = systemTasksMod.resolveSshKnownHostTrust({
                knownHostsText: sshRuntime.ssh.readKnownHostsTextSync(knownHostsPath),
                scannedHostKeyLine: scanned.line,
            });

            if (trust.status === 'rejected') {
                throw new Error(trust.message);
            }

            if (trust.status === 'prompt') {
                if (!params.assumeYes && !interactive) {
                    throw new Error('Non-interactive mode requires --yes for SSH host trust prompts.');
                }
                const answer = await sshRuntime.sshHostTrustPrompt.answerSshHostTrustPrompt({
                    prompt: {
                        kind: trust.promptKind,
                        data: {
                            host: trust.scanned.host,
                            keyType: trust.scanned.keyType,
                            fingerprint: trust.scanned.fingerprint,
                            ...(trust.existingFingerprint ? { existingFingerprint: trust.existingFingerprint } : {}),
                        },
                    },
                    assumeYes: params.assumeYes,
                    interactive,
                    confirm: async (message) => /^y(?:es)?$/i.test(
                        (await sshRuntime.promptInput.promptInput(`${message}\nTrust this host key? [y/N]: `)).trim(),
                    ),
                });
                if (!answer.trusted) {
                    throw new Error('SSH host trust was declined.');
                }

                systemTasksMod.persistSshKnownHostTrust({ knownHostsPath, trust });
                resolved = true;
                return;
            }

            systemTasksMod.persistSshKnownHostTrust({ knownHostsPath, trust });
            resolved = true;
        };
    })();

    return {
        runRemoteText: async (remoteCommand: string) => {
            await ensureHostTrusted();
            return await sshRuntime.ssh.runOpenSshRemoteCommand({
                sshBin: 'ssh',
                target: ssh.target,
                remoteCommand: ['bash', '-lc', sshRuntime.sshTransport.safeBashSingleQuote(remoteCommand)],
                knownHostsMode,
                ...(knownHostsMode === 'app' ? { knownHostsPath } : {}),
                auth: params.auth,
                port: ssh.port,
                connectTimeoutSec: 10,
                serverAliveIntervalSec: 15,
                serverAliveCountMax: 3,
                ...(ssh.sshConfigFile ? { sshConfigFile: ssh.sshConfigFile } : {}),
                rejectOnNonZero: false,
                errorPrefix: 'Relay access SSH command failed',
            });
        },
    };
}

async function runSshCapture(
    runner: RelayAccessSshRunner,
    remoteCommand: string,
): Promise<Readonly<{ status: number; stdout: string; stderr: string }>> {
    return runner.runRemoteText(remoteCommand);
}

async function readRelayAccessConfig(params: Readonly<{ target: systemTasks.RelayAccessTaskTarget; runner?: RelayAccessSshRunner }>): Promise<RelayAccessConfig | null> {
    if (params.target.kind === 'ssh') {
        if (!params.runner) {
            throw new Error('Missing SSH runner for relay access config read');
        }
        const result = await runSshCapture(
            params.runner,
            "test -f ~/.happier/relay/access/local.json && cat ~/.happier/relay/access/local.json || true",
        );
        if (result.status !== 0) {
            throw new Error(result.stderr.trim() || 'SSH command failed');
        }
        const raw = result.stdout.trim();
        if (!raw) return null;
        return await parsePersistedConfigFromJson(raw);
    }

    return await readPersistedConfig();
}

async function writeRelayAccessConfig(params: Readonly<{ target: systemTasks.RelayAccessTaskTarget; config: RelayAccessConfig | null; runner?: RelayAccessSshRunner }>): Promise<void> {
    if (params.target.kind === 'ssh') {
        if (!params.runner) {
            throw new Error('Missing SSH runner for relay access config write');
        }
        if (!params.config) {
            const result = await runSshCapture(
                params.runner,
                'rm -f ~/.happier/relay/access/local.json',
            );
            if (result.status !== 0) {
                throw new Error(result.stderr.trim() || 'SSH command failed');
            }
            return;
        }

        const payload = `${JSON.stringify(params.config, null, 2)}\n`;
        const remoteCommand = [
            'mkdir -p ~/.happier/relay/access',
            'chmod 700 ~/.happier/relay/access || true',
            "cat > ~/.happier/relay/access/local.json <<'HAPPIER_RELAY_ACCESS_EOF'",
            payload.trimEnd(),
            'HAPPIER_RELAY_ACCESS_EOF',
            'chmod 600 ~/.happier/relay/access/local.json || true',
        ].join('\n');
        const result = await runSshCapture(
            params.runner,
            remoteCommand,
        );
        if (result.status !== 0) {
            throw new Error(result.stderr.trim() || 'SSH command failed');
        }
        return;
    }

    const { agents, relayAccess } = await loadRelayAccessRuntime();
    await relayAccess.writeLocalRelayAccessConfig(agents.resolveHappyHomeDirFromEnvironment(process.env),
        params.config ? { selection: params.config } : null);
}

function createRelayAccessExecutionContext(params: Readonly<{ target: systemTasks.RelayAccessTaskTarget; upstreamUrl: string | null; runner?: RelayAccessSshRunner }>): RelayAccessExecutionContext {
    if (params.target.kind !== 'ssh') {
        return {
            env: process.env,
            upstreamUrl: params.upstreamUrl ?? null,
        };
    }

    return {
        env: { NODE_ENV: process.env.NODE_ENV },
        upstreamUrl: params.upstreamUrl ?? null,
        runCommand: async (request) => {
            const { sshTransport } = await loadRelayAccessSshRuntime();
            const command = String(request.command ?? '').trim();
            const args = Array.isArray(request.args) ? request.args.map((value) => String(value)) : [];
            const shellCommand = [command, ...args].map((token) => sshTransport.safeBashSingleQuote(token)).join(' ');
            if (!params.runner) {
                throw new Error('Missing SSH runner for relay access remote execution');
            }
            const result = await runSshCapture(params.runner, shellCommand);
            const exitCode = result.status;
            if (exitCode !== 0) {
                throw new Error(result.stderr.trim() || `Remote command failed: ${command}`);
            }
            return {
                command,
                args,
                exitCode,
                stdout: result.stdout,
                stderr: result.stderr,
            };
        },
        resolveCommandOnPath: async (command) => {
            const { sshTransport } = await loadRelayAccessSshRuntime();
            const name = String(command ?? '').trim();
            if (!name) return null;
            if (!params.runner) {
                throw new Error('Missing SSH runner for relay access remote resolution');
            }
            const result = await runSshCapture(
                params.runner,
                `command -v ${sshTransport.safeBashSingleQuote(name)} || true`,
            );
            if (result.status !== 0) return null;
            const resolved = result.stdout.trim().split(/\r?\n/u)[0]?.trim() ?? '';
            return resolved || null;
        },
    };
}

async function cmdStatus(args: string[]): Promise<void> {
    const { jsonEnvelope, output, relayAccess, systemTasks: systemTasksMod } = await loadRelayAccessRuntime();
    let rest = [...args];
    const jsonFlag = takeFlag(rest, '--json');
    rest = jsonFlag.rest;
    const yesFlag = takeFlag(rest, '--yes');
    rest = yesFlag.rest;
    const assumeYes = yesFlag.present;
    const json = jsonFlag.present || jsonEnvelope.wantsJson(args);
    const resolvedTarget = await resolveRelayAccessSshTarget(rest);
    const target = resolvedTarget.target;
    rest = resolvedTarget.rest;
    if (rest.length > 0) {
        throw new Error(`Unknown relay access status arguments: ${rest.join(' ')}`);
    }
    const sshAuth = target.kind === 'ssh' ? await resolveRelayAccessSshAuth(target.ssh) : null;
    const sshRunner = target.kind === 'ssh'
        ? await createRelayAccessSshRunner({ ssh: target.ssh, auth: sshAuth ?? { mode: 'agent' }, assumeYes })
        : null;

    const kind = systemTasksMod.createRelayAccessStatusTaskKind({
        readConfig: async (params) => await readRelayAccessConfig({ ...params, ...(sshRunner ? { runner: sshRunner } : {}) }),
        getProvider: (providerId) => relayAccess.getRelayAccessProvider(providerId),
        createExecutionContext: (params) => createRelayAccessExecutionContext({ ...params, ...(sshRunner ? { runner: sshRunner } : {}) }),
    });

    const snapshot = await kind.run({
        params: { target: relayAccessTargetToJson(target) },
        emit: () => {},
        prompt: async () => {
            throw new Error('Relay access status should not prompt.');
        },
    });

    if (!snapshot.configured) {
        const payload: RelayAccessJsonResult = { configured: false, providerId: null, shareUrl: null, state: "disabled" };
        if (json) {
            await jsonEnvelope.printJsonEnvelope({ ok: true, kind: "relay_access_status", data: payload });
            return;
        }
        console.log(output.sectionTitle("Relay access"));
        console.log(output.warn("No relay access method configured."));
        return;
    }

    const payload: RelayAccessJsonResult = {
        configured: snapshot.configured,
        providerId: snapshot.providerId,
        shareUrl: snapshot.status.shareUrl,
        state: snapshot.status.state,
    };
    if (json) {
        await jsonEnvelope.printJsonEnvelope({
            ok: true,
            kind: "relay_access_status",
            data: {
                ...payload,
                ...(snapshot.selection ? { config: snapshot.selection } : {}),
                ...(snapshot.status.details ? { details: snapshot.status.details } : {}),
            },
        });
        return;
    }

    console.log(output.sectionTitle("Relay access"));
    console.log(output.definitionList(
        [
            { label: "Method", value: snapshot.providerId ?? '' },
            { label: "State", value: snapshot.status.state },
            ...(snapshot.status.shareUrl ? [{ label: "Share URL", value: snapshot.status.shareUrl }] : []),
        ],
        { indent: "  " },
    ));
}

async function cmdConfigure(args: string[]): Promise<void> {
    const { jsonEnvelope, output, relayAccess, systemTasks: systemTasksMod } = await loadRelayAccessRuntime();
    let rest = [...args];
    const jsonFlag = takeFlag(rest, '--json');
    rest = jsonFlag.rest;
    const yesFlag = takeFlag(rest, '--yes');
    rest = yesFlag.rest;
    const assumeYes = yesFlag.present;
    const json = jsonFlag.present || jsonEnvelope.wantsJson(args);
    const resolvedTarget = await resolveRelayAccessSshTarget(rest);
    const target = resolvedTarget.target;
    rest = resolvedTarget.rest;
    const sshAuth = target.kind === 'ssh' ? await resolveRelayAccessSshAuth(target.ssh) : null;
    const sshRunner = target.kind === 'ssh'
        ? await createRelayAccessSshRunner({ ssh: target.ssh, auth: sshAuth ?? { mode: 'agent' }, assumeYes })
        : null;

    const upstream = takeFlagValue(rest, '--upstream-url');
    rest = upstream.rest;
    const provider = takeFlagValue(rest, "--provider");
    rest = provider.rest;
    const providerId = normalizeProviderId(provider.value);

    const config = await parseConfigFromArgs(providerId, rest);
    const descriptor = relayAccess.getRelayAccessProviderDescriptor(config.provider);
    const upstreamUrl = descriptor.requiresUpstreamUrl
        ? await resolveRelayAccessUpstreamUrl(upstream.value, target)
        : null;
    const kind = systemTasksMod.createRelayAccessConfigureTaskKind({
        writeConfig: async (params) => {
            await writeRelayAccessConfig({ target: params.target, config: params.config, ...(sshRunner ? { runner: sshRunner } : {}) });
        },
        getProvider: (providerIdInner) => relayAccess.getRelayAccessProvider(providerIdInner),
        createExecutionContext: (params) => createRelayAccessExecutionContext({ ...params, ...(sshRunner ? { runner: sshRunner } : {}) }),
    });

    const snapshot = await kind.run({
        params: {
            target: relayAccessTargetToJson(target),
            upstreamUrl,
            config,
        },
        emit: () => {},
        prompt: async () => {
            throw new Error('Relay access configure should not prompt.');
        },
    });

    const payload: RelayAccessJsonResult = {
        configured: snapshot.configured,
        providerId: snapshot.providerId,
        shareUrl: snapshot.status.shareUrl,
        state: snapshot.status.state,
    };

    if (json) {
        await jsonEnvelope.printJsonEnvelope({
            ok: true,
            kind: "relay_access_configure",
            data: {
                ...payload,
                ...(snapshot.selection ? { config: snapshot.selection } : {}),
                ...(snapshot.status.details ? { details: snapshot.status.details } : {}),
            },
        });
        return;
    }

    console.log(output.ok(`Saved relay access method: ${providerId}`));
    if (snapshot.status.shareUrl) {
        console.log(`  ${snapshot.status.shareUrl}`);
    } else {
        console.log(output.warn("Share URL not available yet. Complete the required setup and retry `happier relay access status`."));
    }

}

async function cmdDisable(args: string[]): Promise<void> {
    const { jsonEnvelope, output, relayAccess, systemTasks: systemTasksMod } = await loadRelayAccessRuntime();
    let rest = [...args];
    const jsonFlag = takeFlag(rest, '--json');
    rest = jsonFlag.rest;
    const yesFlag = takeFlag(rest, '--yes');
    rest = yesFlag.rest;
    const assumeYes = yesFlag.present;
    const json = jsonFlag.present || jsonEnvelope.wantsJson(args);
    const resolvedTarget = await resolveRelayAccessSshTarget(rest);
    const target = resolvedTarget.target;
    rest = resolvedTarget.rest;
    const sshAuth = target.kind === 'ssh' ? await resolveRelayAccessSshAuth(target.ssh) : null;
    const sshRunner = target.kind === 'ssh'
        ? await createRelayAccessSshRunner({ ssh: target.ssh, auth: sshAuth ?? { mode: 'agent' }, assumeYes })
        : null;
    if (rest.length > 0) {
        throw new Error(`Unknown relay access disable arguments: ${rest.join(' ')}`);
    }

    const kind = systemTasksMod.createRelayAccessDisableTaskKind({
        readConfig: async (params) => await readRelayAccessConfig({ ...params, ...(sshRunner ? { runner: sshRunner } : {}) }),
        writeConfig: async (params) => {
            await writeRelayAccessConfig({ target: params.target, config: params.config, ...(sshRunner ? { runner: sshRunner } : {}) });
        },
        getProvider: (providerId) => relayAccess.getRelayAccessProvider(providerId),
        createExecutionContext: (params) => createRelayAccessExecutionContext({ ...params, ...(sshRunner ? { runner: sshRunner } : {}) }),
    });

    await kind.run({
        params: { target: relayAccessTargetToJson(target) },
        emit: () => {},
        prompt: async () => {
            throw new Error('Relay access disable should not prompt.');
        },
    });

    if (json) {
        const payload: RelayAccessJsonResult = { configured: false, providerId: null, shareUrl: null, state: "disabled" };
        await jsonEnvelope.printJsonEnvelope({ ok: true, kind: "relay_access_disable", data: payload });
        return;
    }
    console.log(output.ok("Relay access disabled."));
}

export async function runRelayAccessSubcommand(
    args: string[],
    options: RelayAccessSubcommandOptions = {},
): Promise<boolean> {
    const sub = String(args[0] ?? "").trim();
    const wantsHelp = args.includes('--help') || args.includes('-h');
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h' || wantsHelp) {
        showRelayAccessHelp(isRelayAccessFeatureEnabled);
        process.exitCode = 0;
        return true;
    }

    const rest = args.slice(1);
    switch (sub) {
        case "status":
            await cmdStatus(rest);
            return true;
        case "configure":
            await cmdConfigure(rest);
            return true;
        case "disable":
            await cmdDisable(rest);
            return true;
        default:
            showRelayAccessHelp(isRelayAccessFeatureEnabled);
            throw new Error(`Unknown relay access subcommand: ${sub}`);
    }
}
