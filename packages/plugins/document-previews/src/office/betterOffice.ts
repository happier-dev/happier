import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';

export const betterOfficeDependencyId = 'betteroffice';
export const betterOfficeVersion = '0.2.0';
export const betterOfficeWordReaderId = 'betteroffice-word-reader';
export const betterOfficeAgentsVersion = '0.6.0';

const decoder = new TextDecoder();

function readEngineCode(output: string): string | undefined {
    for (const line of output.trim().split(/\r?\n/u).reverse()) {
        try {
            const result: unknown = JSON.parse(line);
            if (result && typeof result === 'object' && 'code' in result && typeof result.code === 'string') {
                return result.code;
            }
        } catch {
            // Diagnostics may precede the CLI's JSON refusal.
        }
    }
}

export async function acquireBetterOfficeExecutable(context: PluginInvocationContext, id: string): Promise<ManagedExecutableRef> {
    const { services, signal } = context;
    const runtime = await services.managedServices.dependencies.ensure(id, { signal });
    if (runtime.state !== 'ready' || !runtime.executable) {
        throw new PluginError({ code: 'office_engine_unavailable' });
    }
    return runtime.executable;
}

export async function acquireBetterOffice(context: PluginInvocationContext) {
    const { services, signal } = context;
    const executable = await acquireBetterOfficeExecutable(context, betterOfficeDependencyId);
    return async (args: readonly string[], input?: unknown): Promise<string> => {
        signal.throwIfAborted();
        const result = await services.exec.run({
            executable, args, ...(input === undefined ? {} : { stdin: new TextEncoder().encode(JSON.stringify(input)) }),
        }, { signal });
        signal.throwIfAborted();
        const stdout = decoder.decode(result.stdout);
        const observed = result.termination.observed;
        if (observed.kind !== 'exit' || observed.exitCode !== 0) {
            throw new PluginError({
                code: readEngineCode(decoder.decode(result.stderr)) ?? readEngineCode(stdout) ?? 'office_engine_failed',
            });
        }
        if (result.stdoutTruncated) throw new PluginError({ code: 'office_engine_incomplete' });
        return stdout;
    };
}

export type BetterOffice = Awaited<ReturnType<typeof acquireBetterOffice>>;
