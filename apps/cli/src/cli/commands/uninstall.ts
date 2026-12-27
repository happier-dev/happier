import { usage } from './uninstallHelp';
import type { CommandContext } from '@/cli/commandRegistry';
import { writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { resolveInvokerName } from '@/cli/runtime/resolveInvokerName';
import { cmd, ok, warn } from '@happier-dev/cli-common/output';

type UninstallFlags = Readonly<{
    json: boolean;
    yes: boolean;
    dryRun: boolean;
    keepService: boolean;
    help: boolean;
}>;



function parseFlags(args: readonly string[]): UninstallFlags {
    const flags = new Set(args.filter((arg) => arg.startsWith('-')));
    return {
        json: flags.has('--json'),
        yes: flags.has('--yes') || flags.has('-y'),
        dryRun: flags.has('--dry-run'),
        keepService: flags.has('--keep-service'),
        help: flags.has('--help') || flags.has('-h'),
    };
}

async function printJson(data: { ok: boolean } & Record<string, unknown>): Promise<void> {
    if (!data.ok) {
        process.exitCode = Math.max(Number(process.exitCode ?? 0), 1);
    }
    await writeJsonStdout(data);
}

function resolveProcessUid(): number | null {
    return typeof process.getuid === 'function' ? process.getuid() : null;
}

export async function handleUninstallCliCommand(context: CommandContext): Promise<void> {
    const flags = parseFlags(context.args.slice(1));
    if (flags.help) {
        process.stdout.write(`${usage()}\n`);
        return;
    }

    const {
        applyCliUninstallPlan,
        buildCliUninstallPlan,
        cliUninstallPlanRequiresRoot,
        discoverHappierInstallations,
        discoverHappierServices,
        parseUnsupportedInstallSourceFromInstallationId,
    } = await import('@happier-dev/cli-common/happierRuntime');
    const envInvokedPath = String(process.env.HAPPIER_CLI_INVOKED_PATH ?? '').trim();
    const invokedPath = envInvokedPath || process.argv[1] || null;
    const installations = await discoverHappierInstallations({
        processEnv: process.env,
        invokedPath,
        invokerName: resolveInvokerName(),
    });
    const servicesInventory = await discoverHappierServices({ processEnv: process.env });
    const selectedInstallation = installations.installations.find(
        (entry) => entry.id === installations.activeInvocation?.installationId,
    ) ?? null;
    const plan = buildCliUninstallPlan({
        selectedInstallation,
        inferredUnsupportedSource: parseUnsupportedInstallSourceFromInstallationId(
            installations.activeInvocation?.installationId ?? null,
        ),
        services: servicesInventory.services,
        keepService: flags.keepService,
    });

    if (plan.kind === 'unsupported-install-source') {
        if (flags.json) {
            await printJson({
                ok: false,
                error: 'unsupported_install_source',
                source: plan.source,
                manualCommands: plan.manualCommands,
            });
            return;
        }
        throw new Error(`Automatic uninstall is only supported for managed Happier CLI installs. Try: ${plan.manualCommands[0]}`);
    }

    if (plan.kind === 'active-installation-not-found') {
        if (flags.json) {
            await printJson({ ok: false, error: 'active_installation_not_found' });
            return;
        }
        throw new Error('Could not determine the active Happier installation to uninstall.');
    }

    const previewOnly = flags.dryRun || !flags.yes;
    if (previewOnly) {
        if (flags.json) {
            await printJson(plan.kind === 'npm-global-installation'
                ? {
                    ok: true,
                    executed: false,
                    installation: {
                        id: plan.installation.id,
                        source: plan.installation.source,
                        ring: plan.installation.ring,
                        path: plan.installation.path,
                    },
                    actions: [{
                        command: [plan.command.cmd, ...plan.command.args].join(' '),
                        reason: 'npm-global-installation',
                    }],
                }
                : {
                    ok: true,
                    executed: false,
                    installation: {
                        id: plan.installation.id,
                        source: plan.installation.source,
                        ring: plan.installation.ring,
                        path: plan.installation.path,
                    },
                    serviceTargets: plan.serviceTargets.map((service) => ({
                        id: service.id,
                        label: service.label,
                        ring: service.ring,
                        instanceId: service.instanceId,
                    })),
                });
            return;
        }
        process.stdout.write(`${usage()}\n`);
        process.stdout.write(`${warn(`Would uninstall ${plan.installation.path}`)}\n`);
        for (const service of plan.serviceTargets) {
            process.stdout.write(`${warn(`Would uninstall service ${service.label}`)}\n`);
        }
        if (!flags.dryRun) {
            process.stdout.write(`Re-run with ${cmd('--yes')} to apply.\n`);
        }
        return;
    }

    if (cliUninstallPlanRequiresRoot({ plan, uid: resolveProcessUid() })) {
        const invokerName = installations.activeInvocation?.invokerName?.trim() || resolveInvokerName() || 'happier';
        const manualCommand = `sudo ${invokerName} uninstall --yes`;
        if (flags.json) {
            await printJson({
                ok: false,
                error: 'root_privileges_required',
                manualCommands: [manualCommand],
            });
            return;
        }
        throw new Error(`Root privileges are required to uninstall system-scoped Happier services. Try: ${manualCommand}`);
    }

    let result;
    try {
        result = await applyCliUninstallPlan({
            plan,
            processEnv: process.env,
        });
    } catch (error) {
        if (!flags.json) throw error;
        await printJson({ ok: false, error: error instanceof Error ? error.message : String(error) });
        return;
    }

    if (flags.json) {
        await printJson({
            ok: true,
            executed: true,
            removedPaths: result.removedPaths,
            ...(plan.kind === 'npm-global-installation'
                ? { actions: result.actions ?? [] }
                : {
                    serviceTargets: plan.serviceTargets.map((service) => ({
                        id: service.id,
                        label: service.label,
                    })),
                }),
        });
        return;
    }

    process.stdout.write(`${ok('Happier CLI uninstalled.')}\n`);
}
