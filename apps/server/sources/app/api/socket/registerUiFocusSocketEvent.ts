import type { Socket } from "socket.io";
import { UiFocusStateV1Schema } from '@happier-dev/protocol/rpc/answeringClient';

/** Focus belongs to this live sync socket; disconnect removes it with the socket. */
export function registerUiFocusSocketEvent(socket: Socket, admission?: Promise<boolean>): void {
    socket.on("ui-focus", (input: unknown, ack?: (response: { ok: boolean }) => void) => {
        const apply = (admitted: boolean) => {
            const data = socket.data;
            const parsed = UiFocusStateV1Schema.safeParse(input);
            const allowed = admitted && socket.connected
                && data.clientType === "user-scoped" && data.clientPurpose === "sync";
            if (allowed && parsed.success) {
                const previous = data.uiFocus;
                if (parsed.data.focused && (!previous || previous.focused !== true)) data.uiLastFocusedAt = Date.now();
                data.uiFocus = { computer: parsed.data.computer, focused: parsed.data.focused };
                if (parsed.data.sessionIds !== undefined) data.uiSessionIds = parsed.data.sessionIds;
            }
            if (typeof ack === "function") ack({ ok: allowed && parsed.success });
        };
        if (admission) {
            void admission.then(apply, () => apply(false));
        } else {
            apply(true);
        }
    });
}
