import type { HomeTargetInput } from '@happier-dev/cli-common/homeTarget';
import type { PersonalHomeCreateProgressReporter } from '@happier-dev/cli-common/systemTasks';
import { AUTHENTICATION_DECLINED_EXIT_CODE } from './auth/exitCodes';
import { RestrictedMachineRecoveryKeySignInError } from '@/auth/assertRecoveryKeySignInAllowed';
import { readMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { buildSetupHelpPage } from './setupHelp';
import type { StdioOptions } from 'node:child_process';
import { hostname } from 'node:os';

import type { CommandContext } from '@/cli/commandRegistry';
import { resolveRunnableInvoker } from '@/cli/runtime/resolveRunnableInvoker';
import { wantsJson, printJsonEnvelope } from '@/cli/output/jsonEnvelope';
import {
    cmd,
    createOutputBuilder,
    neutral,
    ok,
    createSetupChoicePrompt,
    renderSetupWelcome,
    renderHelpPage,
    warn,
    type HelpPageOptions,
} from '@happier-dev/cli-common/output';
import { isInteractiveTerminal, promptInput } from '@/terminal/prompts/promptInput';
import { promptMultipleChoice } from '@/terminal/prompts/promptMultipleChoice';
import type { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import type { PrivateHomeKeySignup, runCliAccountServiceSetupEntry } from '@/auth/accountService/cliAccountServiceSetupEntry';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { warnAboutPrivateHomeHttp } from '@/server/warnAboutPrivateHomeHttp';
import { isLoopbackServerHost } from '@/server/serverUrlClassification';
import { readSettings, readStoredCredentials } from '@/persistence';
import { resolveActiveServerAuthReadiness } from '@/auth/resolveActiveServerAuthReadiness';
import { certificateGatewayNeeded } from '@/auth/resolveCliHomeCertificateTarget';
import { configuration, reloadConfiguration } from '@/configuration';
import {
    applyResolvedServerSelectionNonFocusing,
    applyServerSelectionFromArgs,
    prepareServerSelectionFromArgs,
    resolveServerSelectionFromArgs,
    runWithResolvedServerSelection,
    runWithServerProfileSelection,
    type EphemeralResolvedServerSelection,
} from '@/server/serverSelection';
import { readSavedCliHomeProfile, resolveCliHomeTarget, resolveCurrentCliHomeTarget, resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';
import {
    parseCliHomeTargetArgs,
    projectCliHomeTargetToServerSelectionArgs,
} from '@/server/homeTargetCliArgs';
import { adoptServerProfileHomeConnectionDescriptor, useServerProfile } from '@/server/serverProfiles';
import {
    syncInstalledFirstPartyShims,
    writeDefaultManagedReleaseChannel,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { AGENTS_CORE } from '@happier-dev/agents/manifest';
import { getAgentCliSetupRecommendedIds } from '@happier-dev/agents/cli/runtime';
import { buildPosixShellCommand, buildPowerShellCommand, buildWindowsCmdCommand } from '@happier-dev/agents/process/shellCommand';
import { resolvePublicReleaseRingIdForLabel } from '@happier-dev/release-runtime/releaseRings';
import {
    buildSetupPlan,
    decideSetupReadiness,
} from './setupDecision';

import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import type {
    readBackgroundServiceSetupGuidance,
    BackgroundServiceSetupGuidance,
    BackgroundServiceSetupGuidanceCancellationReason,
} from '@happier-dev/cli-common/systemTasks';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';
import { describeAccountServiceKeyRequired } from './auth/serviceHelp';


function takeFlag(args: readonly string[], flag: string): Readonly<{ present: boolean; rest: string[] }> {
    const rest: string[] = [];
    let present = false;
    for (const arg of args) {
        if (arg === flag) {
            present = true;
            continue;
        }
        rest.push(arg);
    }
    return { present, rest };
}

function takeRepeatedFlagValues(args: readonly string[], flag: string): Readonly<{ values: string[]; rest: string[] }> {
    const rest: string[] = [];
    const values: string[] = [];
    for (let index = 0; index < args.length; index += 1) {
        const current = String(args[index] ?? '');
        if (current === flag) {
            const next = String(args[index + 1] ?? '');
            if (!next || next.startsWith('--')) {
                throw new Error(`Missing value for ${flag}`);
            }
            values.push(next);
            index += 1;
            continue;
        }
        rest.push(current);
    }
    return { values, rest };
}

function parseSetupExecutionOptions(args: readonly string[]): Readonly<{
    skipDaemon: boolean;
    skipProviders: boolean;
    providers: readonly string[];
    yes: boolean;
    replaceServices: boolean;
    switchChannel: boolean;
}> {
    const { present: skipDaemon, rest: withoutSkipDaemon } = takeFlag(args, '--skip-daemon');
    const { present: skipProviders, rest: withoutSkipProviders } = takeFlag(withoutSkipDaemon, '--skip-providers');
    const { values: providers, rest: remaining } = takeRepeatedFlagValues(withoutSkipProviders, '--provider');
    const { present: yes, rest: withoutYes } = takeFlag(remaining, '--yes');
    const { present: replaceServices, rest: withoutReplaceServices } = takeFlag(withoutYes, '--replace-services');
    const { present: switchChannel, rest: withoutSwitchChannel } = takeFlag(withoutReplaceServices, '--switch-channel');
    const { rest: withoutJson } = takeFlag(withoutSwitchChannel, '--json');
    const { rest: withoutNonInteractive } = takeFlag(withoutJson, '--non-interactive');
    if (withoutNonInteractive.length > 0) {
        throw new Error(`Unknown setup arguments: ${withoutNonInteractive.join(' ')}`);
    }
    return { skipDaemon, skipProviders, providers, yes, replaceServices, switchChannel };
}

function normalizeRelayUrl(raw: string): string {
    return raw.trim().replace(/\/+$/u, '');
}

/**
 * The active Home's local profile label. Setup names the Home it is acting on;
 * the canonical URL remains the fallback for a Home this computer has not saved
 * under a name.
 */
async function resolveActiveHomeLabel(
    readSettingsFn: typeof readSettings,
    fallbackUrl: string,
): Promise<string> {
    try {
        const settings = await readSettingsFn() as Readonly<{
            servers?: Readonly<Record<string, Readonly<{ name?: unknown }>>>;
        }> | null;
        const name = settings?.servers?.[configuration.activeServerId]?.name;
        return typeof name === 'string' && name.trim() ? name.trim() : fallbackUrl;
    } catch {
        return fallbackUrl;
    }
}

function createSetupSubmenuPrompt(options: Readonly<{
    question: string;
    description?: string;
    choices: Parameters<typeof createSetupChoicePrompt>[0]['choices'];
}>) {
    return createSetupChoicePrompt({
        machineName: '',
        subtitle: '',
        showWelcome: false,
        ...options,
    });
}

type AccountServiceEntryOutcome = Awaited<ReturnType<typeof runCliAccountServiceSetupEntry>>
    | Readonly<{ kind: 'failed'; refusal: CliAccountModeDowngradeUnverifiedError }>;

/**
 * One honest sentence per typed sign-in-service outcome. Every kind below keeps
 * the Create / Connect / Exit actions, so no typed outcome dead-ends.
 */
function describeAccountServiceEntryOutcome(result: AccountServiceEntryOutcome): string {
    if ('refusal' in result) return result.refusal.message;
    switch (result.kind) {
        case 'account_connected_no_homes':
            return 'No linked Homes were found.';
        case 'account_service_unavailable':
            return 'Your sign-in service is unavailable. You can still connect directly to a Home.';
        case 'home_unavailable':
            return 'The selected Home did not answer. You can still connect directly to a Home.';
        case RestrictedMachineRecoveryKeySignInError.code:
            return RestrictedMachineRecoveryKeySignInError.message;
        case 'key_required':
            return describeAccountServiceKeyRequired(result.service.endpoint);
        case 'signup-disabled':
            return 'This sign-in service does not allow creating an account with that method.';
        case 'account-not-found':
            return 'No account on that sign-in service uses this account key. Check the key, or connect directly to a Home.';
        case 'update_required':
            return 'This Happier version cannot complete sign-in with that service. Update Happier, or connect directly to a Home.';
        case 'identity_mismatch':
            return 'The sign-in service answered with a different identity than the one saved here. Check the address before signing in again.';
        case 'destination_mismatch':
            return 'The sign-in returned a credential for a different destination. Check the address before signing in again.';
        case 'timed_out':
            return 'Sign-in timed out before it completed. You can still connect directly to a Home.';
        case 'choose_home':
            return 'No Home was chosen. You can still connect directly to a Home.';
        case 'explicit_target_not_linked':
            return 'That Home is not linked to this account. Connect to that exact Home directly.';
        default:
            return 'Sign-in service setup did not complete. You can still connect directly to a Home.';
    }
}

async function promptForExistingHomeTargetArgs(
    promptInputFn: typeof promptInput,
): Promise<readonly string[] | null> {
    const connectionPrompt = createSetupSubmenuPrompt({
        question: 'How will you connect to the Home?',
        choices: [
            { id: 'saved', key: 's', label: 'Saved Home', isDefault: true },
            { id: 'https', key: 'h', label: 'Home address' },
            { id: 'descriptor', key: 'd', label: 'Home descriptor file', description: 'including Iroh-only Homes' },
            { id: 'exit', key: 'x', label: 'Exit' },
        ],
    });
    const connection = await promptMultipleChoice(
        connectionPrompt.message,
        [
            { id: 'saved', keys: ['s', 'saved', ''], short: 's' },
            { id: 'https', keys: ['h', 'https'], short: 'h' },
            { id: 'descriptor', keys: ['d', 'descriptor'], short: 'd' },
            { id: 'exit', keys: ['x', 'exit'], short: 'x' },
        ] as const,
        {
            defaultId: 'saved',
            maxAttempts: 3,
            promptInputFn,
            ...(connectionPrompt.renderMessage
                ? {
                    animate: connectionPrompt.animate === true,
                    renderMessage: connectionPrompt.renderMessage,
                    ...('intervalMs' in connectionPrompt && connectionPrompt.intervalMs !== undefined ? { intervalMs: connectionPrompt.intervalMs } : {}),
                }
                : {}),
        },
    );
    if (connection === 'exit') return null;

    const prompt = connection === 'saved'
        ? 'Saved Home name: '
        : connection === 'https'
            ? 'Home address: '
            : 'Home descriptor file: ';
    const value = (await promptInputFn(prompt)).trim();
    if (!value) return null;
    if (connection === 'saved') return ['--home', value];
    if (connection === 'https') return ['--home-url', value];
    return ['--home-descriptor-file', value];
}

async function runHappyCliStep(
    args: readonly string[],
    opts?: Readonly<{ env?: NodeJS.ProcessEnv; signal?: AbortSignal; stdio?: StdioOptions; onStderr?: (text: string) => void }>,
): Promise<number> {
    const { spawnHappyCLI } = await import('@/utils/spawnHappyCLI');
    const child = spawnHappyCLI([...args], {
        stdio: opts?.stdio ?? 'inherit',
        env: opts?.env,
        signal: opts?.signal,
        shell: false,
    });
    child.stderr?.setEncoding('utf8').on('data', (text: string) => opts?.onStderr?.(text));
    return await new Promise<number>((resolve) => {
        child.once('exit', (code) => { if (code === 0) resolve(0); });
        // A failure waits for the last of its output, which can come after 'exit'.
        child.once('close', (code) => resolve(typeof code === 'number' ? code : 1));
        child.once('error', () => resolve(1));
    });
}


/**
 * Agent CLIs from the resolved contribution catalog that actually resolve on
 * this computer. This is loaded at the finish line so setup does not create a
 * bundled-only second catalog or eagerly load the plugin/runtime graph.
 */
async function listInstalledAgentIds(): Promise<readonly string[]> {
    const [{ resolveMergedContributionRegistry }, { resolveAgentCliCommandForRuntime }] = await Promise.all([
        import('@/plugins/projection/registry/createResolvedContributionRegistry'),
        import('@happier-dev/cli-common/agents'),
    ]);
    const registry = await resolveMergedContributionRegistry({ happyHomeDir: configuration.happyHomeDir });
    return registry.agents.filter((agent) => {
        if (!agent.runtimeSpec) return false;
        try {
            return resolveAgentCliCommandForRuntime(agent.runtimeSpec, { processEnv: process.env }) !== null;
        } catch {
            // A resolver failure means "not usable here", which is what we asked.
            return false;
        }
    }).map((agent) => agent.id);
}

function isPlainSetupArgument(value: string): boolean {
    return /^[a-zA-Z0-9._:/-]+$/u.test(value);
}

function buildSetupRetryCommand(
    args: readonly string[],
    selection?: EphemeralResolvedServerSelection,
    profileId?: string | null,
): [invoker: string, ...args: string[]] {
    const targetId = profileId ?? selection?.homeTarget.profileId;
    const prefix = selection
        ? targetId
            ? ['--server', targetId]
            : ['--server-url', selection.serverUrl,
                ...(selection.localServerUrl ? ['--local-server-url', selection.localServerUrl] : []),
                ...(selection.webappUrlIsDefault ? [] : ['--webapp-url', selection.webappUrl])]
        : [];
    const target = !selection && targetId ? ['--home', targetId] : [];
    return [
        readCliToolName(), ...prefix, 'setup', ...target,
        ...args.filter(argument => !['--yes', '--json', '--non-interactive'].includes(argument)),
    ];
}

function renderSetupCommand(invoker: string, ...args: string[]): string {
    const argv = [invoker, ...args];
    if (argv.every(isPlainSetupArgument)) return cmd(argv.join(' '));
    if (process.platform !== 'win32') return cmd(buildPosixShellCommand(argv));
    return `PowerShell: ${cmd(buildPowerShellCommand(argv))} or cmd.exe: ${cmd(buildWindowsCmdCommand(argv))}`;
}

/**
 * Happier runs a coding agent and ships none, so a machine that finishes setup
 * without one is paired but unusable — and today that only surfaces later, as a
 * resolver error at the start of the first session. Say it here instead. It
 * never blocks: an agent can be installed afterwards, from this same shell.
 */
function printNoCodingAgentWarning(): void {
    const recommendedIds = getAgentCliSetupRecommendedIds();
    const happier = resolveRunnableInvoker();
    const out = createOutputBuilder();
    out.line(warn('No coding agent found on this computer.'));
    out.blank();
    out.line('Happier runs your coding agent; it does not ship one. Install at least one:');
    if (recommendedIds.length > 0) {
        out.blank();
        for (const agentId of recommendedIds) {
            out.line(`  ${renderSetupCommand(happier, 'agents', 'install', agentId)}`);
        }
    }
    out.blank();
    out.line(`  See them all with ${renderSetupCommand(happier, 'agents', 'list')}, or choose interactively with ${renderSetupCommand(happier, 'agents', 'setup')}.`);
    out.blank();
    out.line('This computer is connected, but you still need a coding agent before starting a session.');
    out.line('  App: Settings → Agents → CLI & Authentication');
    console.log(out.render());
}

async function printSetupAgentReadiness(
    listInstalledAgentIdsFn: () => Promise<readonly string[]>,
): Promise<void> {
    let installedAgentIds: readonly string[];
    try {
        installedAgentIds = await listInstalledAgentIdsFn();
    } catch {
        // Advisory, so a check that cannot run must not fail a setup that otherwise
        // succeeded — but it must not be silent either.
        const out = createOutputBuilder();
        out.line(neutral(`Could not check which coding agents are installed. Run ${renderSetupCommand(resolveRunnableInvoker(), 'agents', 'list')} to check.`));
        console.log(out.render());
        return;
    }
    if (installedAgentIds.length === 0) {
        printNoCodingAgentWarning();
        return;
    }
    const agentId = installedAgentIds[0]!;
    const cliSubcommand = (AGENTS_CORE as Readonly<Record<string, Readonly<{ cliSubcommand?: string }>>>)[agentId]?.cliSubcommand
        ?? agentId;
    const out = createOutputBuilder();
    out.blank();
    out.line(ok('Computer connected. Coding agent installed.'));
    out.line('Start your first session:');
    out.line(`  App: New session → this computer → choose a project`);
    out.line(`  CLI: ${renderSetupCommand(resolveRunnableInvoker(), cliSubcommand)}`);
    out.line('Agent installation and sign-in are separate. Manage both in the app:');
    out.line('  Settings → Agents → CLI & Authentication');
    console.log(out.render());
}

type SetupCommandDeps = Readonly<{
    readCredentialsFn?: typeof readStoredCredentials;
    readSettingsFn?: typeof readSettings;
    readMachineRegistrationFn?: typeof readMachineRegistration;
    isInteractiveTerminalFn?: typeof isInteractiveTerminal;
    promptInputFn?: typeof promptInput;
    runHappyCliStepFn?: typeof runHappyCliStep;
    applyServerSelectionFromArgs?: typeof applyServerSelectionFromArgs;
    prepareServerSelectionFromArgsFn?: typeof prepareServerSelectionFromArgs;
    applyResolvedServerSelectionNonFocusingFn?: typeof applyResolvedServerSelectionNonFocusing;
    resolveServerSelectionFromArgs?: typeof resolveServerSelectionFromArgs;
    readBackgroundServiceSetupGuidanceFn?: typeof readBackgroundServiceSetupGuidance;
    isUserServiceManagerAvailableFn?: () => boolean | Promise<boolean>;
    writeDefaultManagedReleaseChannelFn?: typeof writeDefaultManagedReleaseChannel;
    syncInstalledFirstPartyShimsFn?: typeof syncInstalledFirstPartyShims;
    listInstalledAgentIdsFn?: () => Promise<readonly string[]>;
    runAccountServiceHomeEntryFn?: typeof runCliAccountServiceSetupEntry;
    readHomeDescriptorTextFn?: (path: string) => Promise<string>;
    parseHomeTargetArgsFn?: typeof parseCliHomeTargetArgs;
    resolveHomeTargetFn?: typeof resolveCliHomeTarget;
    resolveCurrentHomeTargetFn?: typeof resolveCurrentCliHomeTarget;
    adoptHomeDescriptorFn?: typeof adoptServerProfileHomeConnectionDescriptor;
    useHomeProfileFn?: typeof useServerProfile;
    /** Suppresses successful presentation and child output for a composing JSON command. */
    quiet?: boolean;
    /** Trusted composition after Home creation has atomically committed authenticated credentials. */
    invocation?: 'authenticated-home-create-continuation';
    onHomeCreateProgress?: PersonalHomeCreateProgressReporter;
}>;

type SetupContinuationOutcome =
    | Readonly<{ kind: 'continued' }>
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'failed'; exitCode: number }>;

function describeBackgroundServiceGuidanceCancellation(
    reason: BackgroundServiceSetupGuidanceCancellationReason | null,
    retryCommand: string,
): string {
    if (reason === 'declined_manual_relay_takeover') {
        return `The temporary relay process was left running. Run ${retryCommand} and approve the takeover, or pass --skip-daemon to leave background services unchanged.`;
    }
    if (reason === 'declined_service_replacement') {
        return `Existing background services were left unchanged. Run ${retryCommand} and approve their replacement or pass --replace-services, or pass --skip-daemon to keep them as they are.`;
    }
    return `Background-service setup was cancelled. Run ${retryCommand}, or pass --skip-daemon to leave background services unchanged.`;
}

async function continueSetupForSelectedHome(input: Readonly<{
    serverUrl: string;
    relaySelectionChanged: boolean;
    includeAuth: boolean;
    forceWebAuthentication: boolean;
    recoverAccountMaterial: boolean;
    execution: ReturnType<typeof parseSetupExecutionOptions>;
    quiet: boolean;
    /** Prints the outcome as one JSON result instead of text. */
    json: boolean;
    authenticatedHomeCreateContinuation: boolean;
    isInteractiveTerminalFn: typeof isInteractiveTerminal;
    promptInputFn: typeof promptInput;
    runHappyCliStepFn: typeof runHappyCliStep;
    readBackgroundServiceSetupGuidanceFn: typeof readBackgroundServiceSetupGuidance;
    isUserServiceManagerAvailableFn: () => boolean | Promise<boolean>;
    writeDefaultManagedReleaseChannelFn: typeof writeDefaultManagedReleaseChannel;
    syncInstalledFirstPartyShimsFn: typeof syncInstalledFirstPartyShims;
    listInstalledAgentIdsFn: () => Promise<readonly string[]>;
    initialInstalledAgentIds?: readonly string[];
    onAuthCompleted?: () => Promise<void>;
    retryCommand: () => string;
    onHomeCreateProgress?: PersonalHomeCreateProgressReporter;
    signal?: AbortSignal;
}>): Promise<SetupContinuationOutcome> {
    const initialInstalledAgentIds = input.initialInstalledAgentIds
        ?? await input.listInstalledAgentIdsFn().catch(() => []);
    const plan = buildSetupPlan({
        serverUrl: input.serverUrl,
        includeAuth: input.includeAuth,
        forceWebAuthentication: input.forceWebAuthentication,
        includeDaemon: !input.execution.skipDaemon,
        skipProviders: input.execution.skipProviders,
        installedAgentIds: initialInstalledAgentIds,
        providers: input.execution.providers,
        assumeYes: input.execution.yes,
        recoverAccountMaterial: input.recoverAccountMaterial,
    });

    let daemonSteps: readonly Readonly<{ argv: readonly string[]; display: string }>[] = [];
    let startsWithoutService = false;
    let applyAcceptedBackgroundServiceGuidance = async (): Promise<void> => undefined;
    if (!input.execution.skipDaemon) {
        const guidance = await input.readBackgroundServiceSetupGuidanceFn({
            targetReleaseChannel: configuration.publicReleaseRing,
            targetServerUrl: input.serverUrl,
            serviceTarget: { targetMode: 'default-following', followedServerId: configuration.activeServerId },
        });

        const {
            resolveBackgroundServiceSetupGuidance,
            resolveBackgroundServiceSetupReconciliationDisposition,
        } = await import('@happier-dev/cli-common/systemTasks');
        // Creating a Home always passes --yes and still asks in a terminal before it replaces a service.
        const interactiveGuidance = input.isInteractiveTerminalFn()
            && (!input.execution.yes || input.authenticatedHomeCreateContinuation);
        const guidanceDecision = await resolveBackgroundServiceSetupGuidance({
            guidance,
            promptSwitchDefaultReleaseChannel: async () => interactiveGuidance
                ? await promptForSetupReleaseChannelSwitch({ promptInputFn: input.promptInputFn, guidance })
                : input.execution.switchChannel,
            promptTakeOverManualRelayRuntime: async () => interactiveGuidance
                ? await promptForSetupManualRelayTakeover({ promptInputFn: input.promptInputFn, guidance })
                : input.execution.replaceServices,
            promptReplaceExistingServices: async () => interactiveGuidance
                ? await promptForSetupServiceReplacement({ promptInputFn: input.promptInputFn, guidance })
                : input.execution.replaceServices,
        });

        if (guidanceDecision.cancelled) {
            const cancellationMessage = describeBackgroundServiceGuidanceCancellation(guidanceDecision.cancellationReason, input.retryCommand());
            if (input.authenticatedHomeCreateContinuation) {
                throw Object.assign(new Error(`Created Home service reconciliation was cancelled. ${cancellationMessage}`), {
                    code: 'home_create_reconciliation_failed',
                });
            }
            if (input.json) {
                await printJsonEnvelope({ ok: false, kind: 'setup', error: { code: 'service_reconciliation_declined', message: cancellationMessage } });
            } else {
                const out = createOutputBuilder();
                out.line(warn(cancellationMessage));
                console.log(out.render());
            }
            process.exitCode = 1;
            return { kind: 'cancelled' };
        }

        applyAcceptedBackgroundServiceGuidance = async () => {
            if (guidanceDecision.shouldSwitchDefaultReleaseChannel) {
                const targetReleaseChannelId: PublicReleaseRingId = resolvePublicReleaseRingIdForLabel(guidance.targetReleaseChannel);
                await input.writeDefaultManagedReleaseChannelFn({
                    processEnv: process.env,
                    releaseChannel: targetReleaseChannelId,
                });
                await input.syncInstalledFirstPartyShimsFn({
                    componentId: 'happier-cli',
                    channel: targetReleaseChannelId,
                    processEnv: process.env,
                });
            }
        };

        daemonSteps = resolveBackgroundServiceSetupReconciliationDisposition({
            guidance,
            // Creating a Home selects it before setup compares; a service that already runs still follows the Home before it.
            targetChanged: input.relaySelectionChanged
                || (input.authenticatedHomeCreateContinuation && guidance.exactDefaultServiceRunning),
            tookOverManualRelayRuntime: guidanceDecision.shouldTakeOverManualRelayRuntime,
            replacedExistingServices: guidanceDecision.shouldReplaceExistingServices,
        }).map((action) => {
            if (action.kind === 'restart') {
                return { argv: ['service', 'restart'], display: `${readCliToolName()} service restart` };
            }
            // Replacement is part of the install: the CLI removes exactly the conflict plan's
            // services for this target, never every service on the machine (R3-7).
            const argv = [
                'service',
                action.kind,
                ...(action.takeover ? ['--takeover'] : []),
                ...(action.kind === 'install' && action.replaceExisting ? ['--replace-existing=all', '--yes'] : []),
            ];
            return { argv, display: `${readCliToolName()} ${argv.join(' ')}` };
        });
        // A container or a Linux without systemd still runs Happier; it only can't start it again by itself.
        if (!await input.isUserServiceManagerAvailableFn()) {
            startsWithoutService = true;
            daemonSteps = [{ argv: ['daemon', 'start'], display: `${readCliToolName()} daemon start` }];
        }
    }

    const runSetupStep = async (step: Readonly<{
        id?: string;
        argv: readonly string[];
        display: string;
    }>): Promise<SetupContinuationOutcome | null> => {
        const display = step.display;
        let stderr = '';
        const exitCode = await input.runHappyCliStepFn(step.argv, {
            ...(input.signal ? { signal: input.signal } : {}),
            onStderr: (text) => { stderr += text; },
        });
        if (exitCode !== 0) {
            if (input.quiet || input.authenticatedHomeCreateContinuation) {
                throw Object.assign(new Error([
                    `Setup step failed (exit ${exitCode}): ${display}`, redactBugReportSensitiveText(stderr.trim()),
                ].filter(Boolean).join('\n')), {
                    code: 'home_create_reconciliation_failed',
                });
            }
            process.exitCode = exitCode;
            // The step already said what went wrong or that it was cancelled.
            if (input.json) {
                await printJsonEnvelope({ ok: false, kind: 'setup', error: { code: 'setup_failed', message: `${display} failed (exit ${exitCode}).` } });
            } else if (exitCode !== AUTHENTICATION_DECLINED_EXIT_CODE) {
                console.error(warn(`Setup is not finished. Run ${input.retryCommand()} to continue.`));
            }
            return { kind: 'failed', exitCode };
        }
        if (step.id === 'auth_login') {
            await input.onAuthCompleted?.();
        }
        return null;
    };

    for (const step of plan.steps) {
        if (step.id === 'daemon_install') {
            input.onHomeCreateProgress?.({ type: 'progress', stepId: step.id, tsMs: Date.now() });
            await applyAcceptedBackgroundServiceGuidance();
            for (const daemonStep of daemonSteps) {
                const outcome = await runSetupStep(daemonStep);
                if (outcome) return outcome;
            }
            continue;
        }
        if (step.id === 'daemon_start') continue;
        const outcome = await runSetupStep(step);
        if (outcome) return outcome;
    }

    if (input.json) {
        await printJsonEnvelope({ ok: true, kind: 'setup', data: { relayUrl: input.serverUrl } });
        return { kind: 'continued' };
    }
    const out = createOutputBuilder();
    out.line(ok('Setup complete.'));
    if (startsWithoutService) {
        out.line(neutral(`This computer can't start Happier by itself after a restart. Run ${renderSetupCommand(resolveRunnableInvoker(), 'daemon', 'start')} then.`));
    }
    if (!input.quiet) console.log(out.render());
    if (!input.quiet) {
        await printSetupAgentReadiness(
            plan.steps.some((step) => step.id === 'agents_setup')
                ? input.listInstalledAgentIdsFn
                : async () => initialInstalledAgentIds,
        );
    }
    return { kind: 'continued' };
}

function ensurePersistWhenServerUrlIsProvided(args: readonly string[]): string[] {
    const hasServerUrl = args.some((a) => a === '--server-url' || String(a).startsWith('--server-url='));
    const hasPersistMode = args.includes('--persist') || args.includes('--no-persist');
    if (!hasServerUrl || hasPersistMode) return [...args];

    const currentServerUrl = normalizeRelayUrl(configuration.serverUrl);
    for (let index = 0; index < args.length; index += 1) {
        const current = String(args[index] ?? '');
        if (current === '--server-url') {
            const next = String(args[index + 1] ?? '');
            if (next && !next.startsWith('--') && normalizeRelayUrl(next) === currentServerUrl) {
                return [...args];
            }
        }
        if (current.startsWith('--server-url=')) {
            const next = current.slice('--server-url='.length);
            if (next && normalizeRelayUrl(next) === currentServerUrl) {
                return [...args];
            }
        }
    }
    const copied = [...args];
    for (let index = 0; index < copied.length; index += 1) {
        const current = String(copied[index] ?? '');
        if (current === '--server-url') {
            const insertAt = Math.min(index + 2, copied.length);
            copied.splice(insertAt, 0, '--persist');
            return copied;
        }
        if (current.startsWith('--server-url=')) {
            copied.splice(index + 1, 0, '--persist');
            return copied;
        }
    }
    return [...copied, '--persist'];
}

export async function handleSetupCommand(
    args: string[],
    deps: SetupCommandDeps = {},
    signal?: AbortSignal,
    invocationSelection?: EphemeralResolvedServerSelection,
): Promise<void> {
    signal?.throwIfAborted();
    const readCredentialsFn = deps.readCredentialsFn ?? readStoredCredentials;
    const readSettingsFn = deps.readSettingsFn ?? readSettings;
    const isInteractiveTerminalFn = deps.isInteractiveTerminalFn ?? isInteractiveTerminal;
    const promptInputFn = deps.promptInputFn ?? promptInput;
    const quiet = deps.quiet === true;
    const authenticatedHomeCreateContinuation = deps.invocation === 'authenticated-home-create-continuation';
    const applyServerSelectionFromArgsFn = deps.applyServerSelectionFromArgs ?? applyServerSelectionFromArgs;
    const prepareServerSelectionFromArgsFn = deps.prepareServerSelectionFromArgsFn
        ?? (deps.applyServerSelectionFromArgs
            ? async (selectionArgs: string[]) => ({
                rest: await applyServerSelectionFromArgsFn(selectionArgs),
                profileId: null,
            })
            : prepareServerSelectionFromArgs);
    const applyResolvedServerSelectionNonFocusingFn = deps.applyResolvedServerSelectionNonFocusingFn
        ?? applyResolvedServerSelectionNonFocusing;
    const resolveServerSelectionFromArgsFn = deps.resolveServerSelectionFromArgs ?? resolveServerSelectionFromArgs;
    const readBackgroundServiceSetupGuidanceFn: typeof readBackgroundServiceSetupGuidance = deps.readBackgroundServiceSetupGuidanceFn
        ?? (async (params) => await (await import('@happier-dev/cli-common/systemTasks')).readBackgroundServiceSetupGuidance(params));
    const isUserServiceManagerAvailableFn = deps.isUserServiceManagerAvailableFn
        ?? (async () => (await import('@/daemon/service/apply')).isUserServiceManagerAvailable());
    const writeDefaultManagedReleaseChannelFn = deps.writeDefaultManagedReleaseChannelFn ?? writeDefaultManagedReleaseChannel;
    const syncInstalledFirstPartyShimsFn = deps.syncInstalledFirstPartyShimsFn ?? syncInstalledFirstPartyShims;
    const listInstalledAgentIdsFn = deps.listInstalledAgentIdsFn ?? listInstalledAgentIds;
    const runAccountServiceHomeEntryFn: typeof runCliAccountServiceSetupEntry = deps.runAccountServiceHomeEntryFn
        ?? (async (params) => await (await import('@/auth/accountService/cliAccountServiceSetupEntry')).runCliAccountServiceSetupEntry(params));
    const parseHomeTargetArgsFn = deps.parseHomeTargetArgsFn ?? parseCliHomeTargetArgs;
    const resolveHomeTargetFn = deps.resolveHomeTargetFn ?? resolveCliHomeTarget;
    const resolveCurrentHomeTargetFn = deps.resolveCurrentHomeTargetFn ?? resolveCurrentCliHomeTarget;
    const adoptHomeDescriptorFn = deps.adoptHomeDescriptorFn ?? adoptServerProfileHomeConnectionDescriptor;
    const useHomeProfileFn = deps.useHomeProfileFn ?? useServerProfile;

    const json = wantsJson(args);
    const wantsHelp = args.includes('--help') || args.includes('-h') || args.includes('help');
    if (wantsHelp) {
        console.log(renderHelpPage(buildSetupHelpPage(getAgentCliSetupRecommendedIds())));
        return;
    }

    const planMode = String(args[0] ?? '').trim() === 'plan';
    const kind = planMode ? 'setup_plan' : 'setup';
    const argsForRun = planMode ? args.slice(1) : args;
    const originalRetry = () => renderSetupCommand(...buildSetupRetryCommand(argsForRun, invocationSelection));
    const assumeYesFlag = argsForRun.includes('--yes');
    // Under --yes a step can't wait for an answer. With --json its output leaves stdout to the one JSON result.
    const stepStdio: StdioOptions = quiet ? ['ignore', 'ignore', 'pipe']
        : json ? ['ignore', 2, 2]
            : assumeYesFlag && !authenticatedHomeCreateContinuation ? ['ignore', 'inherit', 'inherit'] : 'inherit';
    const runHappyCliStepFn = deps.runHappyCliStepFn
        ?? (async (stepArgs, opts) => await runHappyCliStep(stepArgs, { ...opts, stdio: stepStdio }));
    const nonInteractiveEnv = ['1', 'true', 'yes', 'on'].includes(
        String(process.env.HAPPIER_NONINTERACTIVE ?? '').trim().toLowerCase(),
    );
    const forcedNonInteractive = argsForRun.includes('--non-interactive') || nonInteractiveEnv || (json && !planMode && !assumeYesFlag);

    // A create-nothing invocation must not open a descriptor file or block on
    // descriptor stdin merely to report that setup requires interaction.
    if (!planMode && forcedNonInteractive) {
        const out = createOutputBuilder();
        out.line(neutral(`Non-interactive setup changes nothing. Run ${originalRetry()} in a terminal, or name a Home and pass \`--yes\`.`));
        if (json) {
            await printJsonEnvelope({ ok: false, kind, error: { code: 'interactive_required', state: 'incomplete', mutated: false } });
        } else {
            console.log(out.render());
        }
        process.exitCode = 1;
        return;
    }

    if (!planMode && !assumeYesFlag && !isInteractiveTerminalFn()) {
        const out = createOutputBuilder();
        out.line(neutral(`Setup needs an interactive terminal and changed nothing. Re-run ${originalRetry()}, or name a Home and pass \`--yes\`.`));
        console.log(out.render());
        process.exitCode = 1;
        return;
    }

    let parsedHomeTargetArgs = await parseHomeTargetArgsFn(
        argsForRun,
        deps.readHomeDescriptorTextFn
            ? { readDescriptorText: async (source) => await deps.readHomeDescriptorTextFn!(source) }
            : undefined,
    );
    const prefixSelection = parsedHomeTargetArgs.target === null ? invocationSelection : undefined;
    const prefixTarget: HomeTargetInput | null = prefixSelection
        ? prefixSelection.homeTarget.profileId
            ? { kind: 'saved_profile', profileRef: prefixSelection.homeTarget.profileId }
            : { kind: 'https_url', url: prefixSelection.serverUrl }
        : null;
    if (prefixTarget) parsedHomeTargetArgs = { ...parsedHomeTargetArgs, target: prefixTarget };
    const currentRelayUrl = normalizeRelayUrl(configuration.serverUrl);

    // Settled before anything else mutates state, because credentials are stored
    // per relay profile: signing in first and pointing at a self-hosted relay
    // afterwards leaves two accounts rather than a moved one.
    const relayNamedOnCommandLine = parsedHomeTargetArgs.target !== null;
    let findLinkedHomes = false;
    let createPersonalHome = false;

    // `--yes` authorizes deterministic work, but it cannot choose the relay: a
    // wrong guess creates an account on the wrong server and cannot be migrated
    // by switching profiles afterwards.
    if (!planMode && assumeYesFlag && !relayNamedOnCommandLine) {
        const out = createOutputBuilder();
        out.line(warn('Setup needs you to choose a Home before it can continue.'));
        out.line(`Run ${originalRetry()} in a terminal, or name the Home explicitly and pass ${cmd('--yes')}.`);
        if (json) {
            await printJsonEnvelope({ ok: false, kind, error: { code: 'target_required', state: 'incomplete', mutated: false } });
        } else {
            console.log(out.render());
        }
        process.exitCode = 1;
        return;
    }

    let readiness = !planMode && !relayNamedOnCommandLine
        ? await resolveActiveServerAuthReadiness({
            readCredentialsFn,
            readMachineRegistrationFn: deps.readMachineRegistrationFn,
            ...(signal ? { signal } : {}),
        })
        : null;
    let initialDecision = readiness ? decideSetupReadiness({ ...readiness, hasExplicitTarget: false }) : null;
    // Setup identifies the Home it is acting on. A run that will not ask which
    // Home to use must not open with the "choose or create a Home" subtitle.
    const activeHomeLabel = !planMode && initialDecision !== null && initialDecision.kind !== 'select-home'
        ? await resolveActiveHomeLabel(readSettingsFn, currentRelayUrl)
        : currentRelayUrl;
    const activeHomeDisplay = activeHomeLabel === currentRelayUrl
        ? currentRelayUrl
        : `${activeHomeLabel} (${currentRelayUrl})`;
    let setupWelcomeRendered = false;
    if (!planMode && !assumeYesFlag && !quiet && !json && initialDecision?.kind !== 'select-home') {
        console.log(renderSetupWelcome({
            machineName: hostname(),
            subtitle: initialDecision === null
                ? 'Choose or create a Home. Your coding agents run here.'
                : `Checking this computer’s Home — ${activeHomeDisplay}.`,
        }));
        setupWelcomeRendered = true;
    }

    if (!planMode && initialDecision?.kind === 'home-unavailable') {
        const out = createOutputBuilder();
        out.line(warn(`Home ${activeHomeDisplay} did not answer.`));
        out.line(neutral('Stored sign-in was kept.'));
        console.log(out.render());
        const unavailablePrompt = createSetupSubmenuPrompt({
            question: 'What would you like to do?',
            choices: [
                { id: 'retry', key: 'r', label: 'Retry' },
                { id: 'choose', key: 'c', label: 'Choose another Home' },
                { id: 'exit', key: 'x', label: 'Exit and try later', isDefault: true },
            ],
        });
        const choice = await promptMultipleChoice(
            unavailablePrompt.message,
            [
                { id: 'retry', keys: ['r', 'retry'], short: 'r' },
                { id: 'choose', keys: ['c', 'choose'], short: 'c' },
                { id: 'exit', keys: ['x', 'exit'], short: 'x' },
            ] as const,
            {
                defaultId: 'exit',
                maxAttempts: 3,
                promptInputFn,
                ...(unavailablePrompt.renderMessage
                    ? {
                        animate: unavailablePrompt.animate === true,
                        renderMessage: unavailablePrompt.renderMessage,
                        ...('intervalMs' in unavailablePrompt && unavailablePrompt.intervalMs !== undefined ? { intervalMs: unavailablePrompt.intervalMs } : {}),
                    }
                    : {}),
            },
        );
        if (choice === 'retry') {
            readiness = await resolveActiveServerAuthReadiness({
                readCredentialsFn,
                readMachineRegistrationFn: deps.readMachineRegistrationFn,
                ...(signal ? { signal } : {}),
            });
            initialDecision = decideSetupReadiness({ ...readiness, hasExplicitTarget: false });
            if (initialDecision.kind === 'home-unavailable') {
                const retryOut = createOutputBuilder();
                retryOut.line(warn(`Home at ${currentRelayUrl} still did not answer.`));
                retryOut.line(neutral(`Stored sign-in was kept. Run ${originalRetry()} to retry later.`));
                console.log(retryOut.render());
                process.exitCode = 1;
                return;
            }
        } else if (choice === 'exit') {
            process.exitCode = 1;
            return;
        } else {
            initialDecision = { kind: 'select-home' };
        }
    }

    if (!planMode && !relayNamedOnCommandLine && !assumeYesFlag) {
        if (initialDecision?.kind === 'select-home') {
            const { canFindHomesThroughAccountService } = await import('@/auth/accountService/cliAccountServiceSetupTarget');
            const canFindHomes = await canFindHomesThroughAccountService();
            const firstChoice = {
                question: 'How would you like to set up this computer?',
                description: 'A Home keeps your Happier account, sessions, and settings together.',
                choices: [
                    ...(canFindHomes ? [
                        { id: 'find', key: 'f', label: 'Find my linked Homes (recommended)', description: 'Sign in through your sign-in service', isDefault: true },
                        { id: 'existing', key: 'e', label: 'Connect to an existing Home' },
                        { id: 'create', key: 'c', label: 'Create a Personal Home on this computer' },
                    ] : [
                        { id: 'create', key: 'c', label: 'Create a Personal Home on this computer (recommended)', isDefault: true },
                        { id: 'existing', key: 'e', label: 'Connect to an existing Home' },
                    ]),
                    { id: 'exit', key: 'x', label: 'Exit' },
                ],
            };
            const setupChoicePrompt = setupWelcomeRendered
                ? createSetupSubmenuPrompt(firstChoice)
                : createSetupChoicePrompt({
                    machineName: hostname(),
                    subtitle: 'Choose or create a Home. Your coding agents run here.',
                    ...firstChoice,
                });
            const choice = await promptMultipleChoice(
                setupChoicePrompt.message,
                [
                    ...(canFindHomes ? [{ id: 'find', keys: ['f', 'find', ''], short: 'f' }] as const : []),
                    { id: 'existing', keys: ['e', 'existing'], short: 'e' },
                    { id: 'create', keys: ['c', 'create', ...(canFindHomes ? [] : [''])], short: 'c' },
                    { id: 'exit', keys: ['x', 'exit'], short: 'x' },
                ] as const,
                {
                    defaultId: canFindHomes ? 'find' : 'create',
                    maxAttempts: 3,
                    promptInputFn,
                    ...('renderMessage' in setupChoicePrompt && setupChoicePrompt.renderMessage
                        ? {
                            animate: setupChoicePrompt.animate === true,
                            renderMessage: setupChoicePrompt.renderMessage,
                            ...('intervalMs' in setupChoicePrompt && setupChoicePrompt.intervalMs !== undefined ? { intervalMs: setupChoicePrompt.intervalMs } : {}),
                        }
                        : {}),
                },
            );
            if (choice === 'exit') {
                process.exitCode = 1;
                return;
            }
            if (choice === 'find') {
                findLinkedHomes = true;
            } else if (choice === 'create') {
                createPersonalHome = true;
            } else {
                const targetArgs = await promptForExistingHomeTargetArgs(promptInputFn);
                if (!targetArgs) {
                    process.exitCode = 1;
                    return;
                }
                parsedHomeTargetArgs = await parseHomeTargetArgsFn(
                    [...targetArgs, ...parsedHomeTargetArgs.rest],
                    deps.readHomeDescriptorTextFn
                        ? { readDescriptorText: async (source) => await deps.readHomeDescriptorTextFn!(source) }
                        : undefined,
                );
            }
        }
    }

    if (createPersonalHome) {
        const exitCode = await runHappyCliStepFn(['home', 'create'], signal ? { signal } : undefined);
        if (exitCode !== 0) process.exitCode = exitCode;
        return;
    }

    const directHomeOptions: { keySignup?: PrivateHomeKeySignup } = {};
    const onPrivateHomeKeySignup = (signup: PrivateHomeKeySignup) => { directHomeOptions.keySignup = signup; };
    let advertisedWebappUrl: string | undefined;
    const onHomeAdvertisedWebappUrl = (webappUrl: string) => { advertisedWebappUrl = webappUrl; };
    let accountServiceContinuationCompleted = false;
    let accountServiceHomeAuthRecoveryRequired = false;
    let committedHomeProfileId: string | null = null;
    const targetedAccountServiceContext = !findLinkedHomes
        && (parsedHomeTargetArgs.target?.kind === 'descriptor'
            || parsedHomeTargetArgs.target?.kind === 'https_url')
        ? { kind: 'explicit' as const, target: parsedHomeTargetArgs.target }
        : !findLinkedHomes && parsedHomeTargetArgs.target?.kind === 'saved_profile'
          ? { kind: 'selected' as const, target: parsedHomeTargetArgs.target }
          : null;
    if (!planMode && !assumeYesFlag && (findLinkedHomes || targetedAccountServiceContext)) {
        const accountServiceExecution = parseSetupExecutionOptions(
            parsedHomeTargetArgs.rest.filter((argument) => argument !== '--persist' && argument !== '--no-persist'),
        );
        if (findLinkedHomes) {
            console.log(neutral('Signing in through your sign-in service. This may link or create its Account.'));
        }
        let result: AccountServiceEntryOutcome = await runAccountServiceHomeEntryFn({
            context: targetedAccountServiceContext ?? { kind: 'none' },
            ...(prefixSelection ? { leaveHomeFocusUnchanged: true } : {}),
            ...(targetedAccountServiceContext
                ? {}
                : { intent: { kind: 'enter' as const, target: { kind: 'automatic' as const } } }),
            promptInputFn,
            onPrivateHomeKeySignup,
            onHomeAdvertisedWebappUrl,
            ...(signal ? { signal } : {}),
            continueMachineAndService: async ({ profileId }) => await runWithServerProfileSelection(profileId, async () => {
                const selectedServerUrl = normalizeRelayUrl(configuration.serverUrl);
                const continuation = await continueSetupForSelectedHome({
                    serverUrl: selectedServerUrl,
                    relaySelectionChanged: selectedServerUrl !== currentRelayUrl,
                    includeAuth: false,
                    forceWebAuthentication: false,
                    recoverAccountMaterial: false,
                    execution: accountServiceExecution,
                    quiet,
                    json,
                    authenticatedHomeCreateContinuation,
                    isInteractiveTerminalFn,
                    promptInputFn,
                    runHappyCliStepFn,
                    readBackgroundServiceSetupGuidanceFn,
                    isUserServiceManagerAvailableFn,
                    writeDefaultManagedReleaseChannelFn,
                    syncInstalledFirstPartyShimsFn,
                    listInstalledAgentIdsFn,
                    retryCommand: () => renderSetupCommand(...buildSetupRetryCommand(parsedHomeTargetArgs.rest, prefixSelection, profileId)),
                });
                if (continuation.kind === 'continued') {
                    accountServiceContinuationCompleted = true;
                    return continuation;
                }
                return { kind: continuation.kind === 'cancelled' ? 'cancelled' : 'failed' };
            }),
        }).catch(async (error: unknown) => {
            const { CliAccountModeDowngradeUnverifiedError } = await import('@/api/client/accountModeAdmission');
            if (!(error instanceof CliAccountModeDowngradeUnverifiedError)) throw error;
            return { kind: 'failed' as const, refusal: error };
        });
        if (result.kind === 'home_entered' && result.directoryAdoptionFailures?.length) {
            const out = createOutputBuilder();
            const failedHomes = result.directoryAdoptionFailures.map(({ label }) => label).join(', ');
            out.line(warn(`Setup completed for the selected Home, but ${failedHomes} could not be added from the sign-in service.`));
            console.log(out.render());
        }
        while (result.kind === 'failure'
            && result.stage === 'material'
            && result.homeCredentialCommitted
            && result.retry) {
            const retryPrompt = createSetupSubmenuPrompt({
                question: 'This Home is connected, but its encryption mode could not be checked.',
                choices: [
                    { id: 'retry', key: 'r', label: 'Retry the Home material check' },
                    { id: 'exit', key: 'x', label: 'Exit', isDefault: true },
                ],
            });
            const choice = await promptMultipleChoice(
                retryPrompt.message,
                [
                    { id: 'retry', keys: ['r', 'retry'], short: 'r' },
                    { id: 'exit', keys: ['x', 'exit'], short: 'x' },
                ] as const,
                {
                    defaultId: 'exit',
                    maxAttempts: 3,
                    promptInputFn,
                    ...(retryPrompt.renderMessage
                        ? {
                            animate: retryPrompt.animate === true,
                            renderMessage: retryPrompt.renderMessage,
                            ...('intervalMs' in retryPrompt && retryPrompt.intervalMs !== undefined ? { intervalMs: retryPrompt.intervalMs } : {}),
                        }
                        : {}),
                },
            );
            if (choice === 'exit') {
                if (result.profileId) {
                    const retry = renderSetupCommand(...buildSetupRetryCommand(parsedHomeTargetArgs.rest, prefixSelection, result.profileId));
                    console.log(neutral(`Stored sign-in was kept. Run ${retry} to retry.`));
                }
                process.exitCode = 1;
                return;
            }
            result = await result.retry();
        }
        // A Directory/Account Service failure before a Home credential is
        // committed is recoverable setup state, not a terminal setup error.
        // Keep the retry bounded to the disposition supplied by the shared
        // owner, then retain the existing direct-Home chooser as the fallback.
        if (result.kind === 'failure'
            && !result.homeCredentialCommitted
            && targetedAccountServiceContext === null) {
            if (result.recovery === 'retry_stage' && result.retry) {
                const recoveryPrompt = createSetupSubmenuPrompt({
                    question: 'Sign-in service setup failed. Retry the failed step or choose a Home directly.',
                    choices: [
                        { id: 'retry', key: 'r', label: 'Retry the failed step' },
                        { id: 'choose', key: 'h', label: 'Choose a Home directly' },
                        { id: 'exit', key: 'x', label: 'Exit', isDefault: true },
                    ],
                });
                const choice = await promptMultipleChoice(
                    recoveryPrompt.message,
                    [
                        { id: 'retry', keys: ['r', 'retry'], short: 'r' },
                        { id: 'choose', keys: ['h', 'choose'], short: 'h' },
                        { id: 'exit', keys: ['x', 'exit'], short: 'x' },
                    ] as const,
                    {
                        defaultId: 'exit',
                        maxAttempts: 3,
                        promptInputFn,
                        ...(recoveryPrompt.renderMessage
                            ? {
                                animate: recoveryPrompt.animate === true,
                                renderMessage: recoveryPrompt.renderMessage,
                                ...('intervalMs' in recoveryPrompt && recoveryPrompt.intervalMs !== undefined ? { intervalMs: recoveryPrompt.intervalMs } : {}),
                            }
                            : {}),
                    },
                );
                if (choice === 'exit') {
                    process.exitCode = 1;
                    return;
                }
                if (choice === 'retry') {
                    try {
                        result = await result.retry();
                    } catch {
                        // Keep the original typed failure so the existing
                        // direct-Home chooser remains available after an
                        // unsuccessful retry attempt.
                    }
                }
            }
        }
        if (result.kind === 'cancelled') {
            if (process.exitCode === undefined || process.exitCode === 0) {
                const out = createOutputBuilder();
                out.line('Aborted.');
                console.log(out.render());
                process.exitCode = 1;
            }
            return;
        }
        if (result.kind === 'invalid_arguments') {
            console.log(warn(result.message));
            process.exitCode = 1;
            return;
        }
        const targetedServiceFallback = targetedAccountServiceContext !== null
            && result.kind !== 'direct_home_selected'
            && result.kind !== 'home_entered'
            && result.kind !== 'home_material_required'
            && result.kind !== 'key_required'
            && !(result.kind === 'failure' && result.homeCredentialCommitted);
        if (result.kind === 'direct_home_selected' || targetedServiceFallback) {
            if ('refusal' in result) console.log(warn(result.refusal.message));
        } else if (result.kind === 'account_connected_no_homes'
            || result.kind === 'account_service_unavailable'
            || result.kind === 'home_unavailable'
            || result.kind === RestrictedMachineRecoveryKeySignInError.code
            || result.kind === 'key_required'
            || result.kind === 'account-not-found'
            || result.kind === 'signup-disabled'
            || result.kind === 'update_required'
            || result.kind === 'identity_mismatch'
            || result.kind === 'destination_mismatch'
            || result.kind === 'timed_out'
            || result.kind === 'failed'
            || result.kind === 'choose_home'
            || result.kind === 'explicit_target_not_linked'
            || (result.kind === 'failure' && !result.homeCredentialCommitted)) {
            advertisedWebappUrl = undefined;
            // §7.1's fourth action: the dual-role sign-in service is a Home too,
            // so a signed-in account with no linked Homes can enter that one.
            const availableCloudHomeUrl = result.kind === 'account_connected_no_homes'
                ? result.availableHome?.canonicalServerUrl ?? null
                : null;
            const recoveryPrompt = createSetupSubmenuPrompt({
                question: describeAccountServiceEntryOutcome(result),
                choices: [
                    ...(availableCloudHomeUrl
                        ? [{ id: 'cloud', key: 'u', label: 'Use an available Cloud Home', description: availableCloudHomeUrl }]
                        : []),
                    { id: 'create', key: 'c', label: 'Create a Personal Home on this computer' },
                    { id: 'connect', key: 'h', label: 'Connect to an existing Home' },
                    { id: 'exit', key: 'x', label: 'Exit', isDefault: true },
                ],
            });
            const choice = await promptMultipleChoice(
                recoveryPrompt.message,
                [
                    ...(availableCloudHomeUrl ? [{ id: 'cloud' as const, keys: ['u', 'cloud'], short: 'u' }] : []),
                    { id: 'create' as const, keys: ['c', 'create'], short: 'c' },
                    { id: 'connect' as const, keys: ['h', 'connect'], short: 'h' },
                    { id: 'exit' as const, keys: ['x', 'exit'], short: 'x' },
                ],
                {
                    defaultId: 'exit',
                    maxAttempts: 3,
                    promptInputFn,
                    ...(recoveryPrompt.renderMessage
                        ? {
                            animate: recoveryPrompt.animate === true,
                            renderMessage: recoveryPrompt.renderMessage,
                            ...('intervalMs' in recoveryPrompt && recoveryPrompt.intervalMs !== undefined ? { intervalMs: recoveryPrompt.intervalMs } : {}),
                        }
                        : {}),
                },
            );
            if (choice === 'cloud' && availableCloudHomeUrl) {
                parsedHomeTargetArgs = await parseHomeTargetArgsFn(
                    ['--home-url', availableCloudHomeUrl, ...parsedHomeTargetArgs.rest],
                    deps.readHomeDescriptorTextFn
                        ? { readDescriptorText: async (source) => await deps.readHomeDescriptorTextFn!(source) }
                        : undefined,
                );
            } else if (choice === 'create') {
                const exitCode = await runHappyCliStepFn(['home', 'create'], signal ? { signal } : undefined);
                if (exitCode !== 0) process.exitCode = exitCode;
                return;
            } else if (choice === 'connect') {
                const targetArgs = await promptForExistingHomeTargetArgs(promptInputFn);
                if (!targetArgs) {
                    process.exitCode = 1;
                    return;
                }
                parsedHomeTargetArgs = await parseHomeTargetArgsFn(
                    [...targetArgs, ...parsedHomeTargetArgs.rest],
                    deps.readHomeDescriptorTextFn
                        ? { readDescriptorText: async (source) => await deps.readHomeDescriptorTextFn!(source) }
                        : undefined,
                );
                const target = parsedHomeTargetArgs.target;
                if (target?.kind === 'https_url' && isPrivateHttpHomeApplicationUrl(target.url)) {
                    await runAccountServiceHomeEntryFn({
                        context: { kind: 'explicit', target },
                        directHomeOnly: true,
                        onPrivateHomeKeySignup,
                        onHomeAdvertisedWebappUrl,
                        ...(signal ? { signal } : {}),
                    });
                    signal?.throwIfAborted();
                }
            } else {
                // A step that already failed owns its exit code.
                if (process.exitCode === undefined || process.exitCode === 0) process.exitCode = 1;
                return;
            }
        } else if (result.kind === 'home_material_required') {
            parsedHomeTargetArgs = {
                target: { kind: 'saved_profile', profileRef: result.profileId },
                source: '--home',
                rest: parsedHomeTargetArgs.rest,
            };
            accountServiceHomeAuthRecoveryRequired = true;
        } else if (result.kind === 'failure' && result.homeCredentialCommitted && result.profileId) {
            // The Home credential is committed; only machine registration (or
            // its material check) is missing. Retarget that exact Home so the
            // direct path repairs it instead of re-running Home selection.
            committedHomeProfileId = result.profileId;
            const out = createOutputBuilder();
            out.line(warn('This Home is connected. Finishing machine registration for it now.'));
            console.log(out.render());
            parsedHomeTargetArgs = {
                target: { kind: 'saved_profile', profileRef: committedHomeProfileId },
                source: '--home',
                rest: parsedHomeTargetArgs.rest,
            };
            if (result.stage === 'material') accountServiceHomeAuthRecoveryRequired = true;
        } else if (result.kind !== 'home_entered') {
            if (process.exitCode === undefined || process.exitCode === 0) {
                const out = createOutputBuilder();
                out.line(warn('Setup could not enter a Home.'));
                console.log(out.render());
                process.exitCode = 1;
            }
            return;
        } else {
            if (accountServiceContinuationCompleted) return;
            const out = createOutputBuilder();
            const retry = renderSetupCommand(...buildSetupRetryCommand(parsedHomeTargetArgs.rest, prefixSelection, result.profileId));
            out.line(warn(`Setup entered the Home without completing machine and service setup. Run ${retry} to retry.`));
            console.log(out.render());
            process.exitCode = 1;
            return;
        }
    }

    const explicitHomeTarget = parsedHomeTargetArgs.target;
    const explicitRelayUrl = explicitHomeTarget?.kind === 'https_url' ? explicitHomeTarget.url : null;
    const explicitDescriptor = explicitHomeTarget?.kind === 'descriptor' ? explicitHomeTarget.descriptor : null;
    const explicitRelayUrlMatchesCurrent = explicitRelayUrl != null && normalizeRelayUrl(explicitRelayUrl) === currentRelayUrl;
    const hasRelaySelectionOverrides = explicitHomeTarget?.kind === 'saved_profile'
        || (explicitHomeTarget?.kind === 'https_url'
            && (explicitHomeTarget.localUrl !== undefined || explicitHomeTarget.webappUrl !== undefined));
    const hasSelectedHomeTarget = explicitHomeTarget !== null;

    let argsAfterServerSelection = parsedHomeTargetArgs.rest.filter(
        (argument) => argument !== '--persist' && argument !== '--no-persist',
    );
    // `setup plan` is a dry run, so it resolves the selection instead of applying it:
    // planning must never switch the active relay, persist a profile, or rewrite env.
    let plannedRelayUrl: string | null = null;
    let plannedHomeTarget: Awaited<ReturnType<typeof resolveCliHomeTarget>> | null = null;
    let plannedSelection: Parameters<typeof runWithResolvedServerSelection>[0] | null = null;
    let pendingHomeProfileId: string | null = null;
    if (prefixSelection && explicitHomeTarget === prefixTarget) {
        plannedRelayUrl = prefixSelection.serverUrl;
        plannedHomeTarget = prefixSelection.homeTarget;
    } else if (explicitDescriptor) {
        const descriptor = explicitDescriptor;
        const resolved = await resolveHomeTargetFn({
            kind: 'descriptor',
            descriptor,
            authority: 'trusted_enrollment',
        });
        if (planMode) {
            plannedRelayUrl = resolved.canonicalAuthUrl;
            plannedHomeTarget = resolved;
            const saved = await readSavedCliHomeProfile(descriptor.homeServerIdentityId);
            plannedSelection = {
                homeTarget: resolved,
                serverUrl: resolved.canonicalAuthUrl,
                localServerUrl: null,
                webappUrl: resolved.webappUrl,
                activeServerId: saved?.id ?? descriptor.homeServerIdentityId,
            };
        } else {
            const adopted = await adoptHomeDescriptorFn({
                descriptor,
                suggestedName: descriptor.homeServerIdentityId,
                ...(advertisedWebappUrl ? { advertisedWebappUrl } : {}),
                observation: 'exact',
                use: false,
            });
            await applyResolvedServerSelectionNonFocusingFn({
                homeTarget: resolved,
                serverUrl: resolved.canonicalAuthUrl,
                localServerUrl: null,
                webappUrl: advertisedWebappUrl ? adopted.profile.webappUrl : resolved.webappUrl,
                activeServerId: adopted.profile.id,
                application: { kind: 'ephemeralEnv' },
            });
            pendingHomeProfileId = adopted.profile.id;
            plannedRelayUrl = resolved.canonicalAuthUrl;
            plannedHomeTarget = resolved;
        }
    } else if (
        (explicitRelayUrl != null && !explicitRelayUrlMatchesCurrent)
        || hasRelaySelectionOverrides
    ) {
        const serverSelectionArgs = ensurePersistWhenServerUrlIsProvided(
            [
                ...projectCliHomeTargetToServerSelectionArgs(explicitHomeTarget!),
                ...parsedHomeTargetArgs.rest,
            ],
        );
        if (planMode) {
            const resolution = await resolveServerSelectionFromArgsFn(serverSelectionArgs);
            argsAfterServerSelection = [...resolution.rest];
            plannedRelayUrl = resolution.selection?.serverUrl ?? null;
            plannedHomeTarget = resolution.selection?.homeTarget ?? null;
            // A run that names a saved Home by its address keeps that entry's sign-in.
            const saved = resolution.selection && explicitRelayUrl
                ? await readSavedCliHomeProfile(resolution.selection.serverUrl)
                : null;
            plannedSelection = resolution.selection
                && { ...resolution.selection, activeServerId: saved?.id ?? resolution.selection.activeServerId };
        } else {
            const prepared = await prepareServerSelectionFromArgsFn(
                serverSelectionArgs,
                explicitHomeTarget?.kind === 'https_url' && !explicitHomeTarget.webappUrl ? advertisedWebappUrl : undefined,
            );
            argsAfterServerSelection = [...prepared.rest];
            pendingHomeProfileId = prepared.profileId;
        }
    }

    let relayUrl = normalizeRelayUrl(explicitRelayUrl ?? plannedRelayUrl ?? configuration.serverUrl);
    let relaySelectionChanged = relayUrl !== currentRelayUrl;

    const execution = parseSetupExecutionOptions(argsAfterServerSelection);
    const {
        skipDaemon,
        skipProviders,
        providers,
        yes: yesFlag,
    } = execution;

    deps.onHomeCreateProgress?.({ type: 'progress', stepId: 'personal_home.register_computer', tsMs: Date.now() });
    const retryProfileId = committedHomeProfileId ?? pendingHomeProfileId
        ?? (explicitHomeTarget?.kind === 'saved_profile' ? explicitHomeTarget.profileRef : null);
    const retryArgs = () => buildSetupRetryCommand(
        retryProfileId ? parsedHomeTargetArgs.rest : argsForRun, prefixSelection, retryProfileId,
    );
    const renderRetry = () => renderSetupCommand(...retryArgs());
    const readSelectedHomeReadiness = async () => await resolveActiveServerAuthReadiness({
        readCredentialsFn,
        readMachineRegistrationFn: deps.readMachineRegistrationFn,
        ...(planMode ? { preview: true } : {}),
        ...(signal ? { signal } : {}),
    });
    readiness = readiness && !relaySelectionChanged
        ? readiness
        : plannedSelection
            ? await runWithResolvedServerSelection(plannedSelection, readSelectedHomeReadiness)
            : await readSelectedHomeReadiness();
    if (readiness === null) throw new Error('Setup readiness was not resolved for the selected Home.');
    const readinessDecision = decideSetupReadiness({ ...readiness, hasExplicitTarget: hasSelectedHomeTarget });
    if (readinessDecision.kind === 'home-unavailable') {
        if (authenticatedHomeCreateContinuation) {
            throw Object.assign(new Error(`Created Home at ${relayUrl} did not answer during service reconciliation.`), {
                code: 'home_create_reconciliation_failed',
            });
        }
        if (json) {
            await printJsonEnvelope({ ok: false, kind, error: { code: 'server_unreachable', message: `Home at ${relayUrl} did not answer.` } });
            return;
        }
        const unavailable = createOutputBuilder();
        unavailable.line(warn(`Home at ${relayUrl} did not answer.`));
        unavailable.line(neutral(`Stored sign-in was kept. Run ${renderRetry()} to retry.`));
        console.log(unavailable.render());
        process.exitCode = 1;
        return;
    }
    let includeAuth = accountServiceHomeAuthRecoveryRequired
        || readinessDecision.kind === 'authenticate'
        || readinessDecision.kind === 'select-home';
    const selectedHomeTarget = plannedHomeTarget
        ?? await resolveCurrentHomeTargetFn().catch(() => null);

    const initialInstalledAgentIds = await listInstalledAgentIdsFn().catch(() => []);
    const plan = buildSetupPlan({
        serverUrl: relayUrl,
        includeAuth,
        // Descriptor-aware auth owns carrier acquisition and can offer mobile
        // approval even when the canonical URL is loopback. Only the legacy
        // URL-only path needs setup to constrain the method to same-machine web.
        forceWebAuthentication: selectedHomeTarget?.descriptor == null && isLoopbackServerHost(relayUrl),
        includeDaemon: !skipDaemon,
        skipProviders,
        installedAgentIds: initialInstalledAgentIds,
        providers,
        assumeYes: yesFlag,
        recoverAccountMaterial: accountServiceHomeAuthRecoveryRequired,
    });

    if (planMode) {
        if (json) {
            await printJsonEnvelope({
                ok: true,
                kind,
                data: {
                    relayUrl: plan.serverUrl,
                    steps: plan.steps.map((step) => ({
                        id: step.id,
                        command: step.display,
                        argv: step.argv,
                    })),
                },
            });
            return;
        }
        const out = createOutputBuilder();
        out.section('Setup plan', (section) => {
            section.definitionList([{ label: 'Home', value: plan.serverUrl }], { indent: '  ' });
            section.blank();
            section.numbered(plan.steps.map((step) => step.display));
        });
        console.log(out.render());
        return;
    }

    // Registering this computer needs no one; signing in does.
    if (yesFlag && !authenticatedHomeCreateContinuation && readiness.credentialState !== 'valid') {
        const selection = await resolveCurrentCliHomeTargetWithProfile().catch(() => null);
        const gateway = selection?.keptEnrollment?.kind === 'public_only' ? selection.keptEnrollment.gatewayUrl : undefined;
        const continuationArgs = retryArgs();
        const continuation = continuationArgs.every(isPlainSetupArgument) ? continuationArgs.join(' ')
            : process.platform === 'win32' ? buildPowerShellCommand(continuationArgs) : buildPosixShellCommand(continuationArgs);
        if (json) {
            await printJsonEnvelope({
                ok: false,
                kind,
                error: {
                    code: 'interactive_approval_required', state: 'incomplete', targetApplied: true, continuation,
                    ...(gateway ? { message: certificateGatewayNeeded(gateway) } : {}),
                },
            });
        } else {
            const out = createOutputBuilder();
            out.line(warn(gateway
                ? certificateGatewayNeeded(gateway)
                : 'Setup needs you for the last step — signing in has to be approved on a device.'));
            out.blank();
            out.line(`  ${renderRetry()}`);
            console.log(out.render());
        }
        process.exitCode = 1;
        return;
    }

    const privateHomeKeySignup = directHomeOptions.keySignup;
    if (includeAuth && privateHomeKeySignup) {
        warnAboutPrivateHomeHttp(privateHomeKeySignup.serverApiUrl);
        const choice = await promptMultipleChoice(
            [
                'How would you like to sign in to this Home?',
                '  c) Continue with a phone or browser',
                '  n) New here? Create an account key',
                '  x) Cancel',
            ].join('\n'),
            [
                { id: 'continue', keys: ['c', 'continue', ''], short: 'c' },
                { id: 'create', keys: ['n', 'new'], short: 'n' },
                { id: 'cancel', keys: ['x', 'cancel'], short: 'x' },
            ] as const,
            { defaultId: 'continue', maxAttempts: 3, promptInputFn },
        );
        if (choice === 'cancel') {
            process.exitCode = 1;
            return;
        }
        if (choice === 'create') {
            const { provisionHomeAccountWithRecoveryKey } = await import('./auth/nativeEmail');
            const failure = await provisionHomeAccountWithRecoveryKey(privateHomeKeySignup, signal);
            if (failure) {
                process.exitCode = 1;
                return;
            }
            includeAuth = false;
        }
    }

    let pendingHomeFocused = false;
    const focusPendingHome = async (): Promise<void> => {
        if (prefixSelection || !pendingHomeProfileId || pendingHomeFocused) return;
        await useHomeProfileFn(pendingHomeProfileId);
        reloadConfiguration();
        pendingHomeFocused = true;
    };
    if (!includeAuth) {
        await focusPendingHome();
    }

    await continueSetupForSelectedHome({
        serverUrl: relayUrl,
        relaySelectionChanged,
        includeAuth,
        forceWebAuthentication: selectedHomeTarget?.descriptor == null && isLoopbackServerHost(relayUrl),
        recoverAccountMaterial: accountServiceHomeAuthRecoveryRequired,
        execution,
        quiet,
        json,
        authenticatedHomeCreateContinuation,
        isInteractiveTerminalFn,
        promptInputFn,
        runHappyCliStepFn,
        readBackgroundServiceSetupGuidanceFn,
        isUserServiceManagerAvailableFn,
        writeDefaultManagedReleaseChannelFn,
        syncInstalledFirstPartyShimsFn,
        listInstalledAgentIdsFn,
        initialInstalledAgentIds,
        onAuthCompleted: focusPendingHome,
        retryCommand: renderRetry,
        onHomeCreateProgress: deps.onHomeCreateProgress,
        ...(signal ? { signal } : {}),
    });
}

export async function handleSetupCliCommand(context: CommandContext): Promise<void> {
    await handleSetupCommand(context.args.slice(1), {}, context.signal, context.explicitServerSelection);
}

async function promptForSetupReleaseChannelSwitch(params: Readonly<{
    promptInputFn: typeof promptInput;
    guidance: BackgroundServiceSetupGuidance;
}>): Promise<boolean> {
    const { formatBackgroundServiceReleaseChannelSwitchPrompt } = await import('@happier-dev/cli-common/systemTasks');
    const answer = (await params.promptInputFn(
        `${formatBackgroundServiceReleaseChannelSwitchPrompt(params.guidance)} [Y/n] `,
    )).trim().toLowerCase();
    return !answer.startsWith('n');
}

async function promptForSetupServiceReplacement(params: Readonly<{
    promptInputFn: typeof promptInput;
    guidance: BackgroundServiceSetupGuidance;
}>): Promise<boolean> {
    const { formatBackgroundServiceReplacementPrompt } = await import('@happier-dev/cli-common/systemTasks');
    const answer = (await params.promptInputFn(
        `${formatBackgroundServiceReplacementPrompt(params.guidance)} [Y/n] `,
    )).trim().toLowerCase();
    return !answer.startsWith('n');
}

async function promptForSetupManualRelayTakeover(params: Readonly<{
    promptInputFn: typeof promptInput;
    guidance: BackgroundServiceSetupGuidance;
}>): Promise<boolean> {
    const { formatBackgroundServiceManualRelayTakeoverPrompt } = await import('@happier-dev/cli-common/systemTasks');
    const answer = (await params.promptInputFn(
        `${formatBackgroundServiceManualRelayTakeoverPrompt(params.guidance)} [Y/n] `,
    )).trim().toLowerCase();
    return !answer.startsWith('n');
}
