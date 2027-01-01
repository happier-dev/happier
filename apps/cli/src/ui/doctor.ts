/**
 * Doctor command implementation
 * 
 * Provides comprehensive diagnostics and troubleshooting information
 * for Happier CLI including configuration, daemon status, logs, and links
 */

import chalk from 'chalk'
import { banner, createStepPrinter, sectionTitle } from '@happier-dev/cli-common/output'
import { configuration } from '@/configuration'
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl'
import { OLDER_HOME_MESSAGE } from '@/features/serverFeaturesClient'
import { readSettings } from '@/persistence'
import { inspectDaemonRunningStateAndCleanupStaleState } from '@/daemon/controlClient'
import { readDaemonProcessesForDoctor } from '@/daemon/doctor'
import { readDaemonState } from '@/persistence'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import packageJson from '../../package.json' with { type: 'json' }
import { buildDoctorSnapshot, type DoctorSnapshot } from '@/ui/doctorSnapshot'
import { getEnvironmentInfo } from './getEnvironmentInfo'
import { DIAGNOSTIC_RECENT_DAEMON_LOG_COUNT, DIAGNOSTIC_RECENT_SESSION_LOG_COUNT } from '@/utils/logs/logRetention'
import { formatRelayAccountIdentity } from '@/auth/formatRelayAccountIdentity'
import { resolveActiveServerAuthReadiness } from '@/auth/resolveActiveServerAuthReadiness'
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload'
import {
    buildDoctorRuntimeDiagnostics,
    formatDoctorRuntimeLabel,
    formatDoctorSpawnPathLabel,
} from '@/ui/doctorRuntimeDiagnostics'
import { renderDoctorHappierRuntimeInventory } from '@/ui/doctorRuntimeInventory'
import { unregisteredMachineMessage } from '@/daemon/controlClientCore'
import { formatPublishedDaemonHomeRoute, readPublishedDaemonHomeRoute, readUnregisteredHomeCompatibility } from '@/daemon/homeRouteStatus'
import {
    redactDaemonStateForDisplay,
    redactDoctorDiagnosticText,
    redactDoctorProcessCommandForDisplay,
    redactSettingsForDisplay,
} from '@/ui/doctorRedaction'
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';
import { describeStoredSignIn } from '@/cli/commands/service/repair/sections/renderAuthentication';

export { redactDaemonStateForDisplay } from '@/ui/doctorRedaction'
export { getEnvironmentInfo } from './getEnvironmentInfo'

export function maskValue(value: string): string;
export function maskValue(value: string | undefined): string | undefined;
export function maskValue(value: string | undefined): string | undefined {
    if (value === undefined) return undefined;
    if (value.trim() === '') return '<empty>';

    // Treat ${VAR} templates as safe to display (they do not contain secrets themselves).
    if (/^\$\{[A-Z_][A-Z0-9_]*\}$/.test(value)) return value;

    // For templates with default values, preserve the template structure but mask the fallback.
    // Example: ${OPENAI_API_KEY:-sk-...} -> ${OPENAI_API_KEY:-<N chars>}
    const matchWithFallback = value.match(/^\$\{([A-Z_][A-Z0-9_]*)(:-|:=)(.*)\}$/);
    if (matchWithFallback) {
        const [, sourceVar, operator, fallback] = matchWithFallback;
        if (fallback === '') return `\${${sourceVar}${operator}}`;
        return `\${${sourceVar}${operator}${maskValue(fallback)}}`;
    }

    return `<${value.length} chars>`;
}

function getLogFiles(logDir: string): { file: string, path: string, modified: Date }[] {
    if (!existsSync(logDir)) {
        return [];
    }

    try {
        return readdirSync(logDir)
            .filter(file => file.endsWith('.log'))
            .map(file => {
                const path = join(logDir, file);
                const stats = statSync(path);
                return { file, path, modified: stats.mtime };
            })
            .sort((a, b) => b.modified.getTime() - a.modified.getTime());
    } catch {
        return [];
    }
}

/**
 * Run doctor command specifically for daemon diagnostics
 */
export async function runDoctorDaemon(): Promise<void> {
    return runDoctorCommand('daemon');
}

export function shouldShowGlobalProcessInventory(filter: 'all' | 'daemon'): boolean {
    return filter === 'all';
}

export async function runDoctorCommand(filter?: 'all' | 'daemon'): Promise<void> {
    // Default to 'all' if no filter specified
    if (!filter) {
        filter = 'all';
    }
    
    console.log(`\n${banner(filter === 'daemon' ? 'Happier daemon' : 'Happier CLI doctor')}\n`);

    // For 'all' filter, show everything. For 'daemon', only show daemon-related info
    let snapshot: DoctorSnapshot | null = null;
    if (filter === 'all') {
        try {
            snapshot = await createStepPrinter().run('Inspecting this computer', () => buildDoctorSnapshot('terminal'), () => 'Inspected this computer');
        } catch {
            snapshot = null;
        }
        console.log('');

        // Version and basic info
        console.log(sectionTitle('Basic information'));
        console.log(`Happier CLI Version: ${chalk.green(packageJson.version)}`);
        console.log(`Platform: ${chalk.green(process.platform)} ${process.arch}`);
        const runtimeDiagnostics = buildDoctorRuntimeDiagnostics();
        console.log(`Runtime: ${chalk.green(formatDoctorRuntimeLabel(runtimeDiagnostics))}`);
        if (runtimeDiagnostics.runtime !== 'node' && runtimeDiagnostics.nodeCompatibilityVersion) {
            console.log(`Node compatibility: ${chalk.green(runtimeDiagnostics.nodeCompatibilityVersion)}`);
        }
        console.log('');

        // Actual executing runtime, not a guessed daemon-spawn tree.
        console.log(chalk.bold('🔧 CLI Runtime Diagnostics'));
        console.log(`Project Root: ${chalk.blue(runtimeDiagnostics.projectRoot)}`);
        console.log(`Wrapper Script: ${chalk.blue(formatDoctorSpawnPathLabel(runtimeDiagnostics.wrapperPath))}`);
        console.log(`CLI Entrypoint: ${chalk.blue(formatDoctorSpawnPathLabel(runtimeDiagnostics.cliEntrypointPath))}`);
        if (runtimeDiagnostics.wrapperExists !== null) {
            console.log(`Wrapper Exists: ${runtimeDiagnostics.wrapperExists ? chalk.green('✓ Yes') : chalk.red('❌ No')}`);
        }
        if (runtimeDiagnostics.cliEntrypointExists !== null) {
            console.log(`CLI Exists: ${runtimeDiagnostics.cliEntrypointExists ? chalk.green('✓ Yes') : chalk.red('❌ No')}`);
        }
        console.log('');

        // Configuration
        console.log(chalk.bold('⚙️  Configuration'));
        console.log(`Happier Home: ${chalk.blue(configuration.happyHomeDir)}`);
        console.log(`Relay URL: ${chalk.blue(redactDoctorDiagnosticText(configuration.serverUrl))}`);
        console.log(`Logs Dir: ${chalk.blue(configuration.logsDir)}`);

        // Environment
        console.log(chalk.bold('\n🌍 Environment Variables'));
        const env = getEnvironmentInfo();
        console.log(`HAPPIER_HOME_DIR: ${env.HAPPIER_HOME_DIR ? chalk.green(redactDoctorDiagnosticText(env.HAPPIER_HOME_DIR)) : chalk.gray('not set')}`);
        console.log(`HAPPIER_SERVER_URL: ${env.HAPPIER_SERVER_URL ? chalk.green(redactDoctorDiagnosticText(env.HAPPIER_SERVER_URL)) : chalk.gray('not set')}`);
        console.log(`DANGEROUSLY_LOG_TO_SERVER: ${env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING ? chalk.yellow('ENABLED') : chalk.gray('not set')}`);
        console.log(`DEBUG: ${env.DEBUG ? chalk.green(redactDoctorDiagnosticText(env.DEBUG)) : chalk.gray('not set')}`);
        console.log(`NODE_ENV: ${env.NODE_ENV ? chalk.green(redactDoctorDiagnosticText(env.NODE_ENV)) : chalk.gray('not set')}`);

        // Connections summary (server/account/server profiles)
        if (snapshot) {
            console.log(chalk.bold('\n🧭 Connections'));
            console.log(`Resolved Relay ID: ${chalk.green(snapshot.server.activeServerId)}`);
            console.log(`Resolved Relay URL: ${chalk.blue(redactDoctorDiagnosticText(snapshot.server.serverUrl))}`);
            if (snapshot.accountId) {
                console.log(`Account: ${chalk.green(snapshot.accountId)}`);
            } else {
                console.log(`Account: ${chalk.gray('(unknown)')}`);
            }

            const settingsActive = snapshot.settings.activeServerId;
            if (settingsActive && settingsActive !== snapshot.server.activeServerId) {
                console.log(chalk.yellow(`⚠️  settings.json activeServerId (${settingsActive}) differs from resolved server id (${snapshot.server.activeServerId})`));
            }

            if (snapshot.settings.servers.length > 0) {
                console.log('Configured relays:');
                for (const server of snapshot.settings.servers.slice(0, 12)) {
                    console.log(`  - ${server.name} (${server.id}) → ${redactDoctorDiagnosticText(server.serverUrl)}`);
                }
                if (snapshot.settings.servers.length > 12) {
                    console.log(`  … and ${snapshot.settings.servers.length - 12} more`);
                }
            } else {
                console.log(`Configured relays: ${chalk.gray('(none)')}`);
            }

        }

        // Settings
        try {
            const settings = await readSettings();
            console.log(chalk.bold('\n📄 Settings (settings.json):'));
            console.log(chalk.gray(JSON.stringify(redactSettingsForDisplay(settings), null, 2)));
        } catch (error) {
            console.log(chalk.bold('\n📄 Settings:'));
            console.log(chalk.red('❌ Failed to read settings'));
        }

        // Authentication status
        console.log(chalk.bold('\n🔐 Authentication'));
        const auth = snapshot?.daemonStatus?.auth;
        const signIn = describeStoredSignIn(auth?.credentialState);
        console.log(auth?.authenticated ? chalk.green(signIn) : chalk.yellow(signIn));
        if (snapshot?.accountId) {
            console.log(`  Account: ${chalk.green(snapshot.accountId)}`);
        }

        if (snapshot) {
            const runtimeInventory = renderDoctorHappierRuntimeInventory(snapshot);
            if (runtimeInventory.trim()) {
                console.log(`\n${runtimeInventory}`);
            }
        }
    }

    // Daemon status - shown for both 'all' and 'daemon' filters
    console.log(chalk.bold('\n🤖 Daemon Status'));
    try {
        const inspection = await inspectDaemonRunningStateAndCleanupStaleState();
        const state = 'state' in inspection ? inspection.state : await readDaemonState();
        const homeRoute = inspection.status === 'starting' || inspection.status === 'running'
            ? readPublishedDaemonHomeRoute(state?.homeRoute) : undefined;

        if (inspection.status === 'running') {
            const state = inspection.state;
            console.log(chalk.green('✓ Daemon is running'));
            // Name which relay and account this daemon serves, so a "connected but no machine"
            // state on another Home or account is explained by this one line.
            const auth = snapshot?.daemonStatus?.auth;
            const readiness = snapshot ? null : await resolveActiveServerAuthReadiness().catch(() => null);
            console.log(`  Configured Home: ${formatRelayAccountIdentity({
                serverUrl: configuration.publicServerUrl || configuration.serverUrl,
                accountLabel: auth?.accountLabel ?? readiness?.accountLabel ?? null,
                accountId: auth?.accountId ?? (readiness?.credentials?.token ? readAccountIdFromToken(readiness.credentials.token) : null),
            })}`);
            console.log(`  PID: ${state.pid}`);
            console.log(`  Started: ${new Date(state.startedAt).toLocaleString()}`);
            console.log(`  CLI Version: ${state.startedWithCliVersion}`);
            if (state.startedWithRuntimeEntrypoint) {
                console.log(`  Runtime: ${state.startedWithRuntimeEntrypoint}`);
                console.log(`  Runtime Built: ${state.startedWithRuntimeBuiltAt ?? '(unknown)'}`);
            }
            if (state.httpPort) {
                console.log(`  HTTP Port: ${state.httpPort}`);
            }
            const registrationBlocker = inspection.machineControlReady === false
                ? await readUnregisteredHomeCompatibility({
                    serverUrl: resolveServerHttpBaseUrl(), authenticated: auth?.authenticated ?? readiness?.authenticated ?? false,
                    homeRoute, signInRefusal: readiness?.machineRegistrationReason,
                }) : undefined;
            console.log(`  Machine RPCs: ${inspection.machineControlReady === true
                ? chalk.green('registered')
                : inspection.machineControlReady === false
                    ? chalk.red(registrationBlocker ? OLDER_HOME_MESSAGE : unregisteredMachineMessage)
                    : chalk.gray('(unknown — readiness unconfirmed)')}`);
        } else if (inspection.status === 'starting') {
            console.log(chalk.yellow('⚠️  Daemon is starting or control status is unknown'));
            console.log(`  PID: ${'pid' in inspection ? inspection.pid : inspection.state.pid}`);
        } else if (state) {
            console.log(chalk.yellow('⚠️  Daemon state exists but process not running (stale)'));
        } else {
            console.log(chalk.red('❌ Daemon is not running'));
        }

        if (homeRoute) console.log(`  Home connection: ${await formatPublishedDaemonHomeRoute(homeRoute)}`);

        // Show daemon state file
        if (state) {
            console.log(chalk.bold('\n📄 Daemon State:'));
            console.log(chalk.blue(`Location: ${configuration.daemonStateFile}`));
            console.log(chalk.gray(JSON.stringify(redactDaemonStateForDisplay(state), null, 2)));
        }

        if (shouldShowGlobalProcessInventory(filter)) {
            console.log(chalk.bold('\n🔍 Started by Happier'));
            if (inspection.status !== 'running') {
                console.log(chalk.gray('Process ownership is unavailable until the daemon answers.'));
            } else {
                const processes = await readDaemonProcessesForDoctor({ target: inspection.state });
                if (processes.status === 'unavailable') {
                    console.log(chalk.gray(`Process ownership is unavailable: ${processes.reason}`));
                } else {
                    for (const owner of processes.answer.owners) {
                        const identity = owner.owner.kind === 'session' ? owner.owner.sessionId
                            : owner.owner.kind === 'terminal' ? owner.owner.terminalId
                                : owner.owner.kind === 'service' ? owner.owner.serviceId
                                    : owner.owner.kind === 'run' ? owner.owner.runId : owner.owner.kind;
                        console.log(chalk.blue(`${owner.owner.kind}: ${identity} (${owner.totals.processCount} processes)`));
                        for (const row of owner.members) {
                            const label = row.level === 'proven' ? '' : ` · ${row.level === 'likely' ? 'Likely' : row.level === 'left_behind' ? 'Left behind' : 'Unknown'}`;
                            console.log(`  PID ${row.pid}: ${redactDoctorProcessCommandForDisplay(row.command ?? row.name)}${label}`);
                        }
                    }
                    if (processes.answer.leftBehind.length) {
                        console.log(chalk.yellow(`Left behind: ${processes.answer.leftBehind.length}`));
                        for (const row of processes.answer.leftBehind) {
                            console.log(`  PID ${row.pid}: ${redactDoctorProcessCommandForDisplay(row.command ?? row.name)} · Left behind`);
                        }
                        console.log(chalk.gray(`Review and clean up confirmed left-behind processes: ${readCliToolName()} doctor clean`));
                    }
                    console.log(`Happier in total: ${processes.answer.totals.happier.processCount} processes`);
                }
            }
        }
    } catch (error) {
        console.log(chalk.red('❌ Error checking daemon status'));
    }

    // Log files - only show for 'all' filter
    if (filter === 'all') {
        console.log(chalk.bold('\n📝 Log Files'));

        // Get ALL log files
        const allLogs = getLogFiles(configuration.logsDir);
        
        if (allLogs.length > 0) {
            // Separate daemon and regular logs
            const daemonLogs = allLogs.filter(({ file }) => file.includes('daemon'));
            const regularLogs = allLogs.filter(({ file }) => !file.includes('daemon'));

            // Show regular logs (max 10)
            if (regularLogs.length > 0) {
                console.log(chalk.blue('\nRecent Logs:'));
                const logsToShow = regularLogs.slice(0, DIAGNOSTIC_RECENT_SESSION_LOG_COUNT);
                logsToShow.forEach(({ file, path, modified }) => {
                    console.log(`  ${chalk.green(file)} - ${modified.toLocaleString()}`);
                    console.log(chalk.gray(`    ${path}`));
                });
                if (regularLogs.length > DIAGNOSTIC_RECENT_SESSION_LOG_COUNT) {
                    console.log(chalk.gray(`  ... and ${regularLogs.length - DIAGNOSTIC_RECENT_SESSION_LOG_COUNT} more log files`));
                }
            }

            // Show daemon logs (max 5)
            if (daemonLogs.length > 0) {
                console.log(chalk.blue('\nDaemon Logs:'));
                const daemonLogsToShow = daemonLogs.slice(0, DIAGNOSTIC_RECENT_DAEMON_LOG_COUNT);
                daemonLogsToShow.forEach(({ file, path, modified }) => {
                    console.log(`  ${chalk.green(file)} - ${modified.toLocaleString()}`);
                    console.log(chalk.gray(`    ${path}`));
                });
                if (daemonLogs.length > DIAGNOSTIC_RECENT_DAEMON_LOG_COUNT) {
                    console.log(chalk.gray(`  ... and ${daemonLogs.length - DIAGNOSTIC_RECENT_DAEMON_LOG_COUNT} more daemon log files`));
                }
            } else {
                console.log(chalk.yellow('\nNo daemon log files found'));
            }
        } else {
            console.log(chalk.yellow('No log files found'));
        }

        // Support and bug reports
        console.log(chalk.bold('\n🐛 Support & Bug Reports'));
        console.log(`Report issues: ${chalk.blue('https://github.com/happier-dev/happier/issues')}`);
        console.log(`Documentation: ${chalk.blue('https://cloud.happier.dev')}`);
    }

    console.log(chalk.green('\n✅ Doctor diagnosis complete!\n'));
}
