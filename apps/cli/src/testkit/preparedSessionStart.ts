/** A complete `session.spawn_new` input. The Action executor fills in every choice before an operation observes the Start. */
export function createPreparedSessionStart(creationKey: string) {
  return { creationKey, executionTarget: { serverId: 'home', machineId: 'machine' },
    directory: { kind: 'path' as const, path: '/project' },
    agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
}
