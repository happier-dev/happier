import { DriverAdapterError } from "@prisma/driver-adapter-utils";
import type { PoolClient } from "pg";

/** Prisma may still own transaction cleanup after pg reports a terminal client error. */
export function retireDisconnectedPostgresCheckout(client: PoolClient, connectionLost: AbortController): void {
    const release = client.release;
    const onError = (error: Error) => {
        release(error);
        connectionLost.abort(new DriverAdapterError({
            kind: "ConnectionClosed",
            originalMessage: error.message,
            ...("code" in error && typeof error.code === "string" ? { originalCode: error.code } : {}),
        }));
    };

    client.release = error => {
        client.removeListener("error", onError);
        // The socket error already retired this client. Prisma may release again in its finally path.
        if (!connectionLost.signal.aborted) release(error);
    };
    client.once("error", onError);
}
