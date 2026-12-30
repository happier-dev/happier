import { printProvidersHelp } from './providers/help';
import { errorFrame } from '@happier-dev/cli-common/output';

import type { CommandContext } from '@/cli/commandRegistry';
import { printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { ProviderCliError } from './providers/types';
import { hasFlag, readFlag } from './providers/args';
import { hasSessionMcpContext } from '@/mcp/runtime/sessionMcpLocalContext';
import type { resolveProviderCliDependencies } from './providers/deps';



export async function handleProvidersCliCommand(
    context: CommandContext,
    resolveDependencies: typeof resolveProviderCliDependencies = async (options) => (
        await import('./providers/deps')
    ).resolveProviderCliDependencies(options),
): Promise<void> {
    const args = context.args.slice(1);
    const json = hasFlag(args, '--json');
    // `--json` is a machine-output contract: stdout carries the versioned
    // envelope and nothing else. Help is a RESULT of the invocation, so in JSON
    // mode it travels inside that envelope instead of being printed beside it.
    const emitHelp = async (): Promise<void> => printProvidersHelp(json);
    try {
        const subcommand = String(args[0] ?? '').trim();
        if (!subcommand || ['help', '--help', '-h'].includes(subcommand)) {
            await emitHelp();
            return;
        }
        if (['install', 'setup', 'status'].includes(subcommand)) {
            throw new ProviderCliError(
                'legacy_agent_command_moved',
                `Agent setup moved to 'happier agents ${subcommand}'; 'happier providers' now manages model providers`,
            );
        }
        const result = await (async () => {
            if (subcommand === 'enable' && hasSessionMcpContext() && readFlag(args.slice(1), '--machine')) {
                const { executeProviderCliSetEnabled } = await import('./providers/index');
                const [{ createProviderCliActionMethods }, { executeAgentShellAction }] = await Promise.all([
                    import('./providers/actionDependencies'), import('@/session/actions/agentShellAction'),
                ]);
                const deps = createProviderCliActionMethods(async (actionId, input) =>
                    await executeAgentShellAction(actionId, input, { signal: context.signal })
                    ?? { ok: false, errorCode: 'session_unavailable', error: 'The Session is unavailable.' });
                return executeProviderCliSetEnabled(args, subcommand, deps);
            }
            const deps = json || context.signal
                ? await resolveDependencies({ signal: context.signal, ...(json ? { promptOutput: 'stderr' } : {}) })
                : await resolveDependencies();
            const { executeProvidersCommand } = await import('./providers/index');
            return executeProvidersCommand(args, deps, context.signal ? { signal: context.signal } : {});
        })();
        if (!result.ok) {
            throw new ProviderCliError(result.error.code, result.error.message, result.error.details);
        }
        if (result.kind === 'providers_help') {
            await emitHelp();
            return;
        }
        if (json) {
            await printJsonEnvelope(result);
            return;
        }
        await writeJsonStdout(result.data, { pretty: true });
    } catch (error) {
        const cliError = error instanceof ProviderCliError
            ? error
            : new ProviderCliError('operation_failed', error instanceof Error ? error.message : 'Unknown provider operation failure');
        const { tryHandleApprovalRequestCreated } = await import('@/cli/commands/session/shared/tryHandleApprovalRequestCreated');
        if (await tryHandleApprovalRequestCreated({ envelopeKind: `providers_${String(args[0] ?? 'unknown').replaceAll('-', '_')}`,
            json, result: cliError.details })) return;
        const { isSessionWithoutRequesterSignInCauseV1 } = await import('@happier-dev/protocol/auth/restrictedMachineCredentialScope');
        const restrictedEnable = args[0] === 'enable' && isSessionWithoutRequesterSignInCauseV1(cliError.failureCause);
        const message = restrictedEnable
            ? (await import('@/cli/commands/session/shared/projectCliActionFailure')).PROVIDER_ENABLE_FROM_OWN_ACCOUNT_MESSAGE
            : cliError.message;
        if (json) {
            const { describeProviderRefusalV1, readProviderRefusalV1 } = await import('@happier-dev/protocol/providers/refusalTextV1');
            const refusal = readProviderRefusalV1({ error: cliError.message, errorCode: cliError.code, details: cliError.details });
            await printJsonEnvelope({
                ok: false,
                kind: `providers_${String(args[0] ?? 'unknown').replaceAll('-', '_')}`,
                error: { code: cliError.code, message: refusal ? describeProviderRefusalV1(refusal, undefined, { cliOwnComputer: true }) : message,
                    ...(cliError.details === undefined ? {} : { details: cliError.details }) },
            }, { exitCode: 1 });
            return;
        }
        // A typed Provider refusal already names its recovery action. Render it
        // through the canonical presenter so the direct CLI path keeps the same
        // guidance the other Provider surfaces show instead of a bare code.
        const [{ ProviderErrorV1Schema }, { describeProviderRefusalV1 }, { presentProviderCliRefusal }] = await Promise.all([
            import('@happier-dev/protocol/providers/errors'),
            import('@happier-dev/protocol/providers/refusalTextV1'),
            import('@/providers/lifecycle/presentProviderCliRefusal'),
        ]);
        const typed = ProviderErrorV1Schema.safeParse(cliError.details);
        console.error(typed.success
            // The described sentence names the Provider, the computer and the command; the other lines are its context.
            ? errorFrame('The provider refused the request', [describeProviderRefusalV1(typed.data, undefined, { cliOwnComputer: true }),
                ...presentProviderCliRefusal(typed.data).slice(2)])
            : errorFrame(message));
        process.exitCode = 1;
    }
}
