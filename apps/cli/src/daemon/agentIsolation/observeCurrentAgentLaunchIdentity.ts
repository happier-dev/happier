import { isAbsolute } from 'node:path';

/**
 * Pure OS-identity comparison for the RunAs shim. Kept dependency-free so
 * `happier agent-launch` never loads plugin/protocol/setup graphs on startup.
 */
export function assertCurrentAgentIsolationLaunchIdentity(
  current: Readonly<{ username: string; uid: number; gid: number; homedir: string }>,
  expected?: Readonly<{ username: string; agentUid: number; agentGid: number; home: string }>,
  signal?: AbortSignal,
): Readonly<{ agentUid: number; agentGid: number; home: string }> {
  signal?.throwIfAborted();
  if (
    process.platform !== 'linux'
    || !Number.isSafeInteger(current.uid) || current.uid <= 0
    || !Number.isSafeInteger(current.gid) || current.gid <= 0
    || process.getuid?.() !== current.uid
  ) {
    throw Object.assign(new Error('agent_launch_identity_unavailable'), { code: 'agent_launch_identity_unavailable' });
  }
  if (current.username === 'happier-agent' && !expected) {
    if (!isAbsolute(current.homedir) || current.homedir.includes('\0')) {
      throw Object.assign(new Error('agent_launch_identity_unavailable'), { code: 'agent_launch_identity_unavailable' });
    }
    return { agentUid: current.uid, agentGid: current.gid, home: current.homedir };
  }
  const digest = /^\/var\/lib\/happier\/members\/([a-f0-9]{64})$/u.exec(current.homedir)?.[1];
  if (
    !expected || !digest || current.username !== `hpm-${digest.slice(0, 24)}`
    || current.username !== expected.username || current.uid !== expected.agentUid
    || current.gid !== expected.agentGid || current.homedir !== expected.home
  ) {
    throw Object.assign(new Error('agent_launch_identity_unavailable'), { code: 'agent_launch_identity_unavailable' });
  }
  return { agentUid: current.uid, agentGid: current.gid, home: current.homedir };
}
