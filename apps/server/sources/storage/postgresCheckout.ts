import { DriverAdapterError } from "@prisma/driver-adapter-utils";
import type { Client, ClientConfig, Connection, PoolClient } from "pg";

// pg@8's Client.cancel convenience method uses plaintext. Its existing wire encoder
// also supports a CancelRequest after a TLS handshake, with the original client settings.
type CancellationConnection = Connection & {
    connect(port: number, host: string): void;
    connect(path: string): void;
    requestSsl(): void;
    cancel(processId: number, secretKey: number): void;
};

export async function cancelPostgresCheckout(client: PoolClient, ClientConstructor: typeof Client,
    config: ClientConfig, connectionTimeoutMs: number): Promise<void> {
    if (!("processID" in client) || typeof client.processID !== "number"
        || !("secretKey" in client) || typeof client.secretKey !== "number") return;
    const processId = client.processID;
    const secretKey = client.secretKey;
    const requester = new ClientConstructor(config);
    const connection = requester.connection as CancellationConnection;
    return new Promise(resolve => {
        const finish = () => {
            clearTimeout(timeout);
            connection.stream.destroy();
            resolve();
        };
        const timeout = setTimeout(finish, connectionTimeoutMs);
        timeout.unref();
        connection.once("end", finish);
        connection.on("error", finish);
        connection.once("errorMessage", finish);
        const send = () => connection.cancel(processId, secretKey);
        if (requester.ssl) {
            connection.once("sslconnect", send);
            if (!("sslNegotiation" in requester) || requester.sslNegotiation !== "direct") {
                connection.once("connect", () => connection.requestSsl());
            }
        } else {
            connection.once("connect", send);
        }
        try {
            if (requester.host.startsWith("/")) connection.connect(`${requester.host}/.s.PGSQL.${requester.port}`);
            else connection.connect(requester.port, requester.host);
        } catch {
            finish();
        }
    });
}

/** Prisma may still own transaction cleanup after pg reports a terminal client error. */
export function retireDisconnectedPostgresCheckout(client: PoolClient, connectionLost: AbortController,
    cancellation?: Readonly<{ signal: AbortSignal; cancel: () => Promise<void> }>): void {
    const release = client.release;
    const signal = cancellation?.signal;
    const onAbort = () => {
        // Keep this checkout out of the pool until its CancelRequest has settled.
        connectionLost.abort(signal?.reason);
        const error = new Error("PostgreSQL read snapshot cancelled");
        const retire = () => {
            client.removeListener("error", onError);
            release(error);
        };
        void cancellation?.cancel().then(retire, retire);
    };
    const onError = (error: Error) => {
        signal?.removeEventListener("abort", onAbort);
        if (connectionLost.signal.aborted) return;
        release(error);
        connectionLost.abort(new DriverAdapterError({
            kind: "ConnectionClosed",
            originalMessage: error.message,
            ...("code" in error && typeof error.code === "string" ? { originalCode: error.code } : {}),
        }));
    };

    client.release = error => {
        signal?.removeEventListener("abort", onAbort);
        // A terminal socket error or the CancelRequest owns releasing this client.
        if (connectionLost.signal.aborted) return;
        client.removeListener("error", onError);
        release(error);
    };
    client.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
}
