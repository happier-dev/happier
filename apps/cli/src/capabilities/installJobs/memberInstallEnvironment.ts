import {
  resolveAgentLaunchNativeEnvironment, resolveMemberAgentWritableInstallEnvironment,
} from '@/daemon/agentIsolation/agentLaunchRuntime';
import { buildMemberAgentExecutionPath } from './memberAgentExecutionPath';

export { buildMemberAgentExecutionPath } from './memberAgentExecutionPath';

/** Installers receive the native member's persistent roots, never daemon configuration. */
export function buildMemberAgentInstallEnvironment(home: string): Readonly<Record<string, string>> {
  return {
    HOME: home,
    PATH: buildMemberAgentExecutionPath({ HOME: home }),
    ...resolveMemberAgentWritableInstallEnvironment(home),
    ...resolveAgentLaunchNativeEnvironment(home),
  };
}
