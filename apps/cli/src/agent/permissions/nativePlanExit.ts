import { resolveCanonicalToolNameAliasV2 } from '@happier-dev/protocol/tools/v2/aliases';

export function isNativePlanExit(toolName: string): boolean {
    const name = toolName.trim();
    return name.toLowerCase() === 'exitplanmode' || resolveCanonicalToolNameAliasV2(name, undefined) === 'ExitPlanMode';
}
