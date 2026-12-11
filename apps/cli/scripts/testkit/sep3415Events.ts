import { fileURLToPath } from 'node:url';

export { declareMachineMcpEvents } from '../../src/mcp/events/declaredMachineMcpEvents';
export { createMcpClientSep3415Transport, createSep3415EventObserverManager } from '../../src/mcp/events/sep3415EventObserver';

export const cliRoot = fileURLToPath(new URL('../../', import.meta.url));
