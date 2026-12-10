import type { DetectCliName, DetectCliRequest } from '../snapshots/cliSnapshot';
import type { CapabilitiesDetectContext } from '../service';
import type { CapabilityDetectRequest } from '../types';
import { detectCliSnapshotOnDaemonPath } from '../snapshots/cliSnapshot';
import type { AgentSessionFactorySource } from '@/agent/catalog/runtimeEntry';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

export const buildDetectContext = async (requests: CapabilityDetectRequest[], factorySource?: AgentSessionFactorySource,
    resolution?: DetectCliRequest['resolution'], environment: NodeJS.ProcessEnv = sessionProcessEnvironment(),
    cwd: string = sessionWorkingDirectory()): Promise<CapabilitiesDetectContext> => {
    // Execution Run protocol/catalog facts come from contributions, not local
    // executable discovery. Control preflight must not scan every Agent CLI.
    const wantsCliOrTmux = requests.some((r) =>
        r.id.startsWith('cli.')
        || r.id === 'tool.tmux'
        || r.id === 'tool.windowsTerminal'
    );
    const cliRequests = requests.filter((r): r is CapabilityDetectRequest & { id: `cli.${string}` } => r.id.startsWith('cli.'));
    const anyLogin = cliRequests.some((r) => Boolean((r.params ?? {}).includeLoginStatus));
    const requestedCliNames: DetectCliName[] = Array.from(new Set(
        cliRequests
            .map((r) => r.id.slice(4) as DetectCliName)
            .filter((value) => value.length > 0),
    ));
    const cloudReadinessAgentIds = new Set(cliRequests
        .filter(request => request.params?.sessionSource === 'cloud')
        .map(request => request.id.slice(4)));
    const verifyVersion = cliRequests.some((r) => Boolean((r.params ?? {}).verifyVersion));
    const omitVersion = !verifyVersion && cliRequests.length > 0
        && cliRequests.every((r) => r.params?.includeVersion === false);
    const bypassCache = requests.some((r) =>
        r.id.startsWith('cli.') && Boolean((r.params ?? {}).bypassCache)
    );
    const cliSnapshot = wantsCliOrTmux
        ? await detectCliSnapshotOnDaemonPath({
            ...(resolution ? { resolution } : {}),
            ...(anyLogin || cloudReadinessAgentIds.size > 0 ? { includeLoginStatus: true } : {}),
            ...(cloudReadinessAgentIds.size > 0 ? { cloudReadinessAgentIds } : {}),
            ...(omitVersion ? { includeVersion: false } : {}),
            ...(requestedCliNames.length > 0 ? { requestedCliNames } : {}),
            requestedTools: requests.flatMap(request => request.id === 'tool.tmux' ? ['tmux' as const]
                : request.id === 'tool.windowsTerminal' ? ['windowsTerminal' as const] : []),
            ...(bypassCache ? { bypassCache: true } : {}),
            ...(verifyVersion ? { verifyVersion: true } : {}),
        }, factorySource, environment, cwd)
        : null;

    return { cliSnapshot };
};
