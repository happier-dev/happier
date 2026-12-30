/** What the table on /features/agents shows for one agent contribution of a bundled plugin manifest. */
export function capabilitiesOf(agent: object): Record<'fork' | 'steer' | 'plan' | 'back' | 'compact' | 'todo' | 'cloud', boolean>;
export function readAgentCapabilities(): Record<string, ReturnType<typeof capabilitiesOf>>;
