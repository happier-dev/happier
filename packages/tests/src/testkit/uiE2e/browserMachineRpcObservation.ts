import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import type { Page } from '@playwright/test';

/** Observe Home socket RPC method names, and optionally their Machine, without retaining request bodies. */
export function observeBrowserMachineRpcCalls(
  page: Page,
  onCall?: (call: Readonly<{ machineId: string; method: string }>) => void,
): string[] {
  const methods: string[] = [];
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      const packet = /^42\d*(\[.*\])$/.exec(payload);
      if (!packet?.[1]) return;
      try {
        const [event, request] = JSON.parse(packet[1]);
        if (event !== SOCKET_RPC_EVENTS.CALL || typeof request?.method !== 'string') return;
        const separator = request.method.indexOf(':');
        if (separator === -1) return;
        const method = request.method.slice(separator + 1);
        methods.push(method);
        onCall?.({ machineId: request.method.slice(0, separator), method });
      } catch {
        // Ignore frames that are not Socket.IO JSON events.
      }
    });
  });
  return methods;
}
