import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import * as privacyKit from "privacy-kit";
import { io as connectSocket, type Socket as ClientSocket } from "socket.io-client";
import tweetnacl from "tweetnacl";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { startApi } from "@/app/api/api";
import { approveWhileSignedIn } from "@/app/auth/signIn/approveWhileSignedIn";
import { auth } from "@/app/auth/auth";
import { readSignIn } from "@/app/auth/signIn/signIn";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { initiateShutdown } from "@/utils/process/shutdown";

// Everything below goes through the running API, as the released app and CLI do. Nothing is mocked.

const WAIT_MS = 10_000;

type ApiResult = Readonly<{ status: number; body: any }>;
type Terminal = Readonly<{ publicKey: string; claimSecret: string }>;
type Computer = Readonly<{ token: string; machineId: string; terminal: Terminal }>;

let harness: LightSqliteHarness;
let baseUrl = "";
const openSockets: ClientSocket[] = [];

async function reservePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
        probe.once("error", reject);
        probe.listen(0, "127.0.0.1", resolve);
    });
    const address = probe.address();
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    if (!address || typeof address === "string") throw new Error("No free port");
    return address.port;
}

async function call(method: "GET" | "POST" | "DELETE", path: string, options: Readonly<{ token?: string; body?: unknown }> = {}): Promise<ApiResult> {
    const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
            ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
            ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
}

async function signInOwner(keys = tweetnacl.sign.keyPair()): Promise<string> {
    const challenge = new Uint8Array(randomBytes(32));
    const result = await call("POST", "/v1/auth", {
        body: {
            publicKey: privacyKit.encodeBase64(new Uint8Array(keys.publicKey)),
            challenge: privacyKit.encodeBase64(challenge),
            signature: privacyKit.encodeBase64(new Uint8Array(tweetnacl.sign.detached(challenge, keys.secretKey))),
        },
    });
    expect(result.status).toBe(200);
    return result.body.token;
}

async function requestPairing(): Promise<Terminal> {
    const secret = randomBytes(32);
    const terminal = {
        publicKey: privacyKit.encodeBase64(new Uint8Array(tweetnacl.box.keyPair().publicKey)),
        claimSecret: secret.toString("base64url"),
    };
    const requested = await call("POST", "/v1/auth/request", {
        body: {
            publicKey: terminal.publicKey,
            supportsV2: true,
            claimSecretHash: createHash("sha256").update(secret).digest("base64url"),
        },
    });
    expect(requested).toMatchObject({ status: 200, body: { state: "requested" } });
    return terminal;
}

async function approvePairing(terminal: Terminal, approverToken: string): Promise<void> {
    // The server relays the sealed answer without opening it.
    const approved = await call("POST", "/v1/auth/response", {
        token: approverToken,
        body: { publicKey: terminal.publicKey, response: "sealed-answer" },
    });
    expect(approved.status).toBe(200);
}

function collectPairing(terminal: Terminal): Promise<ApiResult> {
    return call("POST", "/v1/auth/request/claim", { body: terminal });
}

function registerMachine(token: string, machineId: string): Promise<ApiResult> {
    return call("POST", "/v1/machines", { token, body: { id: machineId, metadata: "encrypted-metadata" } });
}

async function pairComputer(ownerToken: string): Promise<Computer> {
    const terminal = await requestPairing();
    await approvePairing(terminal, ownerToken);
    const collected = await collectPairing(terminal);
    expect(collected).toMatchObject({ status: 200, body: { state: "authorized" } });
    const token: string = collected.body.token;
    const machineId = `machine-${randomUUID()}`;
    expect((await registerMachine(token, machineId)).status).toBe(200);
    return { token, machineId, terminal };
}

async function createSession(ownerToken: string, metadata: string): Promise<string> {
    const created = await call("POST", "/v1/sessions", { token: ownerToken, body: { tag: randomUUID(), metadata } });
    expect(created.status).toBe(200);
    return created.body.session.id;
}

function readSession(token: string, sessionId: string): Promise<ApiResult> {
    return call("GET", `/v2/sessions/${sessionId}`, { token });
}

function createSocket(token: string, scope: Readonly<{ machineId?: string; runtimeId?: string }> = {}): ClientSocket {
    const socket = connectSocket(baseUrl, {
        path: "/v1/updates",
        transports: ["websocket"],
        autoConnect: false,
        reconnection: false,
        auth: {
            token,
            clientType: scope.machineId ? "machine-scoped" : "user-scoped",
            ...(scope.machineId ? { machineId: scope.machineId } : {}),
            ...(scope.runtimeId ? { runtimeId: scope.runtimeId } : {}),
        },
    });
    openSockets.push(socket);
    return socket;
}

async function attemptConnect(socket: ClientSocket): Promise<"connected" | "refused"> {
    return await new Promise((resolve) => {
        socket.once("connect", () => resolve("connected"));
        socket.once("connect_error", () => resolve("refused"));
        socket.connect();
    });
}

/** Settles with the first matching event, or with "closed" as soon as the server ends the socket. */
async function untilOrClosed<T>(socket: ClientSocket, subscribe: (resolve: (value: T) => void) => void): Promise<T | "closed"> {
    return await new Promise<T | "closed">((resolve, reject) => {
        if (!socket.connected) return resolve("closed");
        const timer = setTimeout(() => reject(new Error("Neither the expected event nor a disconnect arrived")), WAIT_MS);
        const settle = (value: T | "closed") => {
            clearTimeout(timer);
            resolve(value);
        };
        socket.once("disconnect", () => settle("closed"));
        subscribe(settle);
    });
}

function nextSessionMetadata(socket: ClientSocket, marker: string): Promise<string | "closed"> {
    return untilOrClosed<string>(socket, (resolve) => {
        socket.on("update", (update: { body?: { t?: string; metadata?: unknown } }) => {
            if (update.body?.t === "new-session" && update.body.metadata === marker) resolve(marker);
        });
    });
}

/** A stale-version write changes nothing and returns the stored Session metadata. */
function readSessionOverSocket(socket: ClientSocket, sessionId: string): Promise<unknown> {
    return untilOrClosed<unknown>(socket, (resolve) => {
        socket.emit("update-metadata", { sid: sessionId, metadata: "ignored", expectedVersion: -1 },
            (answer: { metadata?: unknown }) => resolve(answer.metadata ?? answer));
    });
}

function ping(socket: ClientSocket): Promise<"answered" | "closed"> {
    return untilOrClosed<"answered">(socket, (resolve) => {
        socket.emit("ping", () => resolve("answered"));
    });
}

async function removeMachine(ownerToken: string, machineId: string): Promise<string> {
    const removed = await call("POST", `/v1/machines/${machineId}/revoke`, { token: ownerToken });
    expect(removed).toMatchObject({ status: 200, body: { machine: { id: machineId, revokedAt: expect.any(Number) } } });
    return removed.body.signIn;
}

async function readStatus(token: string): Promise<number> {
    return (await call("GET", "/v1/auth/ping", { token })).status;
}

async function untilDisconnected(socket: ClientSocket): Promise<"closed"> {
    return await untilOrClosed<never>(socket, () => {});
}

describe("removing a Machine ends that computer's sign-in", () => {
    beforeAll(async () => {
        const port = await reservePort();
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-machine-removal-sign-in-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            env: {
                PORT: String(port),
                HAPPIER_SERVER_HOST: "127.0.0.1",
                HAPPIER_SOCKET_ADAPTER: "memory",
                AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            },
        });
        baseUrl = `http://127.0.0.1:${port}`;
        await startApi();
    }, 180_000);

    afterEach(() => {
        for (const socket of openSockets.splice(0)) socket.disconnect();
    });

    afterAll(async () => {
        await initiateShutdown("test-complete");
        await harness.close();
    });

    it("refuses the removed computer over HTTP and its open sockets, and leaves another computer signed in", async () => {
        const owner = await signInOwner();
        const removed = await pairComputer(owner);
        const kept = await pairComputer(owner);
        const oldMetadata = `old-${randomUUID()}`;
        const sessionId = await createSession(owner, oldMetadata);

        const removedSocket = createSocket(removed.token);
        const removedDaemon = createSocket(removed.token, { machineId: removed.machineId });
        const keptSocket = createSocket(kept.token);
        for (const socket of [removedSocket, removedDaemon, keptSocket]) {
            expect(await attemptConnect(socket)).toBe("connected");
        }

        // Before the removal the computer can read: otherwise a later refusal would prove nothing.
        expect(await readSession(removed.token, sessionId)).toMatchObject({ status: 200, body: { session: { metadata: oldMetadata } } });
        expect(await readSessionOverSocket(removedSocket, sessionId)).toBe(oldMetadata);
        expect(await ping(removedDaemon)).toBe("answered");

        await removeMachine(owner, removed.machineId);

        const http = await readSession(removed.token, sessionId);
        expect.soft({ status: http.status, metadata: http.body?.session?.metadata }, "existing Session over HTTP")
            .toEqual({ status: 401, metadata: undefined });

        expect.soft(await readSessionOverSocket(removedSocket, sessionId), "existing Session over the open socket").toBe("closed");

        const newMetadata = `new-${randomUUID()}`;
        const onRemoved = nextSessionMetadata(removedSocket, newMetadata);
        const onKept = nextSessionMetadata(keptSocket, newMetadata);
        await createSession(owner, newMetadata);
        expect(await onKept).toBe(newMetadata);
        expect.soft(await onRemoved, "Session created after the removal, pushed to the open socket").toBe("closed");

        expect.soft(await ping(removedDaemon), "open daemon socket").toBe("closed");
        expect.soft(await attemptConnect(createSocket(removed.token)), "new socket").toBe("refused");

        // The released CLI answers a removed Machine id by registering a fresh one.
        expect.soft((await registerMachine(removed.token, removed.machineId)).status, "same Machine id again").toBe(401);
        expect.soft((await registerMachine(removed.token, `machine-${randomUUID()}`)).status, "fresh Machine id").toBe(401);

        expect((await readSession(kept.token, sessionId)).status).toBe(200);
        expect(await readSessionOverSocket(keptSocket, sessionId)).toBe(oldMetadata);
        expect((await readSession(owner, sessionId)).status).toBe(200);
    });

    it("gives no working sign-in to a pairing that was approved but not collected before the removal", async () => {
        const owner = await signInOwner();
        const removed = await pairComputer(owner);
        const metadata = `uncollected-${randomUUID()}`;
        const sessionId = await createSession(owner, metadata);

        // Control: a pairing approved by this computer normally collects a working sign-in.
        const control = await requestPairing();
        await approvePairing(control, removed.token);
        const controlCollected = await collectPairing(control);
        expect(controlCollected.status).toBe(200);
        expect((await readSession(controlCollected.body.token, sessionId)).status).toBe(200);

        const waiting = await requestPairing();
        await approvePairing(waiting, removed.token);

        await removeMachine(owner, removed.machineId);

        const readAfterCollecting = async (terminal: Terminal): Promise<string> => {
            const collected = await collectPairing(terminal);
            if (typeof collected.body?.token !== "string") return "refused";
            const read = await readSession(collected.body.token, sessionId);
            return read.status === 200 ? `read ${read.body.session.metadata}` : "refused";
        };
        expect.soft(await readAfterCollecting(waiting), "pairing approved by the removed computer").toBe("refused");
        expect.soft(await readAfterCollecting(removed.terminal), "the removed computer's own pairing, collected again").toBe("refused");
    });

    it("ends the sign-in of a computer that was paired before sign-ins were linked, once its daemon has connected", async () => {
        const owner = await signInOwner();
        const computer = await pairComputer(owner);
        // A computer paired on an older server has no link until it talks to this one.
        await db.terminalSignInMachine.deleteMany({ where: { machineId: computer.machineId } });

        const daemon = createSocket(computer.token, { machineId: computer.machineId });
        expect(await attemptConnect(daemon)).toBe("connected");
        const closed = untilDisconnected(daemon);

        expect(await removeMachine(owner, computer.machineId)).toBe("ended");
        expect(await closed).toBe("closed");
        expect(await readStatus(computer.token)).toBe(401);
    });

    it("says it can't tell when the Machine was used by a sign-in it can't name", async () => {
        const owner = await signInOwner();
        const unpaired = `machine-${randomUUID()}`;
        expect((await registerMachine(owner, unpaired)).status).toBe(200);
        expect(await removeMachine(owner, unpaired)).toBe("unknown");
        expect(await readStatus(owner)).toBe(200);

        const both = await pairComputer(owner);
        expect((await registerMachine(owner, both.machineId)).status).toBe(200);
        expect(await removeMachine(owner, both.machineId)).toBe("unknown");
        expect(await readStatus(both.token)).toBe(401);
    });

    it("keeps a computer signed in while the Machine that replaced the removed one still uses the sign-in", async () => {
        const owner = await signInOwner();
        const computer = await pairComputer(owner);
        const currentMachineId = `machine-${randomUUID()}`;
        expect((await registerMachine(computer.token, currentMachineId)).status).toBe(200);
        await db.machine.update({ where: { id: computer.machineId }, data: { replacedByMachineId: currentMachineId, replacementSource: "automatic" } });

        expect(await removeMachine(owner, computer.machineId)).toBe("replaced");
        expect(await readStatus(computer.token)).toBe(200);

        expect(await removeMachine(owner, currentMachineId)).toBe("ended");
        expect(await readStatus(computer.token)).toBe(401);
        expect(await removeMachine(owner, computer.machineId)).toBe("ended");
    });

    it("ends the sign-in once both entries are removed, even when each says the other replaced it", async () => {
        const owner = await signInOwner();
        const computer = await pairComputer(owner);
        const otherMachineId = `machine-${randomUUID()}`;
        expect((await registerMachine(computer.token, otherMachineId)).status).toBe(200);
        await db.machine.update({ where: { id: computer.machineId }, data: { replacedByMachineId: otherMachineId, replacementSource: "automatic" } });
        await db.machine.update({ where: { id: otherMachineId }, data: { replacedByMachineId: computer.machineId, replacementSource: "automatic" } });

        expect(await removeMachine(owner, computer.machineId)).toBe("replaced");
        expect(await removeMachine(owner, otherMachineId)).toBe("ended");
        expect(await readStatus(computer.token)).toBe(401);
    });

    it("doesn't let a paired computer remove a Machine or sign everyone out", async () => {
        const owner = await signInOwner();
        const computer = await pairComputer(owner);
        const other = await pairComputer(owner);
        // Registering the other Machine's id must not make it this computer's own.
        expect((await registerMachine(computer.token, other.machineId)).status).toBe(200);

        for (const path of [`/v1/machines/${other.machineId}/revoke`, "/v1/auth/sign-out-everywhere"]) {
            expect((await call("POST", path, { token: computer.token })).status).toBe(403);
        }
        expect(await readStatus(other.token)).toBe(200);
        expect(await readStatus(owner)).toBe(200);
    });

    it("counts a replacement only when the computer proved it, not when it was set by hand", async () => {
        const owner = await signInOwner();
        const computer = await pairComputer(owner);
        const otherMachineId = `machine-${randomUUID()}`;
        expect((await registerMachine(computer.token, otherMachineId)).status).toBe(200);
        await db.machine.update({ where: { id: computer.machineId }, data: { replacedByMachineId: otherMachineId, replacementSource: "manual" } });

        expect(await removeMachine(owner, computer.machineId)).toBe("ended");
        expect(await readStatus(computer.token)).toBe(401);
    });

    it("doesn't let a stolen computer make the owner's live computer look like its replacement", async () => {
        const owner = await signInOwner();
        const stolen = await pairComputer(owner);
        const live = await pairComputer(owner);
        expect(await attemptConnect(createSocket(live.token, { machineId: live.machineId, runtimeId: "live-runtime" }))).toBe("connected");

        // Claiming the live computer's Machine is refused, and must leave no trace of this sign-in on it.
        expect(await attemptConnect(createSocket(stolen.token, { machineId: live.machineId, runtimeId: "stolen-runtime" }))).toBe("refused");
        const verified = await auth.verifyToken(stolen.token);
        if (!verified) throw new Error("The fixture token must verify");
        const stolenSignIn = readSignIn(verified).terminalSignInId;
        expect.soft(await db.terminalSignInMachine.findFirst({ where: { machineId: live.machineId, terminalSignInId: stolenSignIn ?? "" } }),
            "link left by the refused socket").toBeNull();

        const replacementPath = `/v1/machines/${encodeURIComponent(stolen.machineId)}/replacement`;
        const setByComputer = await call("POST", replacementPath, {
            token: stolen.token,
            body: { replacementMachineId: live.machineId, confirmActiveOldMachine: true },
        });
        expect.soft(setByComputer.status, "replacement set by a computer").toBe(403);
        expect.soft((await call("DELETE", replacementPath, { token: stolen.token })).status, "replacement cleared by a computer").toBe(403);

        expect.soft(await removeMachine(owner, stolen.machineId), "removal result").toBe("ended");
        expect.soft(await readStatus(stolen.token), "stolen computer after the removal").toBe(401);
        expect(await readStatus(live.token)).toBe(200);
    });

    it("ends what a computer approved when that computer is removed, and lets it link no app", async () => {
        const owner = await signInOwner();
        const computer = await pairComputer(owner);
        const sessionId = await createSession(owner, "metadata");

        // A computer may still pair another computer, as `happier auth approve` and pair-remote do.
        const child = await requestPairing();
        await approvePairing(child, computer.token);
        const childToken: string = (await collectPairing(child)).body.token;
        expect((await readSession(childToken, sessionId)).status).toBe(200);

        // An app sign-in has no pairing to end, so it would outlive the computer and could sign everyone out.
        const appKey = privacyKit.encodeBase64(new Uint8Array(tweetnacl.box.keyPair().publicKey));
        expect((await call("POST", "/v1/auth/account/request", { body: { publicKey: appKey } })).body).toMatchObject({ state: "requested" });
        expect.soft(await call("POST", "/v1/auth/account/response", { token: computer.token, body: { publicKey: appKey, response: "sealed" } }),
            "app link approved by a computer").toMatchObject({ status: 403, body: { error: "computer_sign_in_not_allowed" } });
        expect.soft((await call("POST", "/v1/auth/account/request", { body: { publicKey: appKey } })).body?.token, "app token").toBeUndefined();

        expect(await removeMachine(owner, computer.machineId)).toBe("ended");
        expect.soft(await readStatus(childToken), "computer paired by the removed computer").toBe(401);
    });

    it("also signs out a computer the removed one paired, even once it has a Machine of its own", async () => {
        const owner = await signInOwner();
        const laptop = await pairComputer(owner);
        // `happier auth approve` or pair-remote on the laptop pairs a dev box, which registers itself.
        const devBox = await requestPairing();
        await approvePairing(devBox, laptop.token);
        const devBoxToken: string = (await collectPairing(devBox)).body.token;
        const devBoxMachineId = `machine-${randomUUID()}`;
        expect((await registerMachine(devBoxToken, devBoxMachineId)).status).toBe(200);

        // Otherwise a stolen computer could approve itself a second sign-in, register it, and keep it.
        expect(await readStatus(devBoxToken)).toBe(200);
        expect(await removeMachine(owner, laptop.machineId)).toBe("ended");
        expect(await readStatus(laptop.token)).toBe(401);
        expect.soft(await readStatus(devBoxToken), "computer paired by the removed one").toBe(401);
    });

    it("lets a computer approve a pairing only while its sign-in is tied to a Machine", async () => {
        const owner = await signInOwner();
        const computer = await pairComputer(owner);
        // A computer paired on an older server has no link until its daemon connects.
        await db.terminalSignInMachine.deleteMany({ where: { machineId: computer.machineId } });
        const child = await requestPairing();
        const approve = () => call("POST", "/v1/auth/response", { token: computer.token, body: { publicKey: child.publicKey, response: "sealed-answer" } });

        expect.soft(await approve(), "approval before the daemon connected").toMatchObject({ status: 403, body: { error: "computer_sign_in_not_allowed" } });
        expect(await attemptConnect(createSocket(computer.token, { machineId: computer.machineId }))).toBe("connected");
        expect((await approve()).status).toBe(200);
    });

    it("signs out every other device and computer, and keeps the one that asked", async () => {
        const keys = tweetnacl.sign.keyPair();
        const asking = await signInOwner(keys);
        const otherDevice = await signInOwner(keys);
        const computer = await pairComputer(asking);
        const stranger = await signInOwner();
        const sessionId = await createSession(asking, "metadata");
        expect((await call("POST", "/v1/push-tokens", { token: otherDevice, body: { token: "ExponentPushToken[other]" } })).status).toBe(200);

        const waiting = await requestPairing();
        await approvePairing(waiting, computer.token);
        const sockets = [createSocket(otherDevice), createSocket(computer.token, { machineId: computer.machineId })];
        for (const socket of sockets) expect(await attemptConnect(socket)).toBe("connected");
        const closed = Promise.all(sockets.map(untilDisconnected));

        const signedOut = await call("POST", "/v1/auth/sign-out-everywhere", { token: asking });
        expect(signedOut).toMatchObject({ status: 200, body: { token: expect.any(String) } });
        const kept: string = signedOut.body.token;

        expect(await closed).toEqual(["closed", "closed"]);
        for (const token of [asking, otherDevice, computer.token]) {
            expect(await readStatus(token)).toBe(401);
            expect(await attemptConnect(createSocket(token))).toBe("refused");
        }
        expect((await collectPairing(waiting)).body.token).toBeUndefined();

        expect((await readSession(kept, sessionId)).status).toBe(200);
        expect(await attemptConnect(createSocket(kept))).toBe("connected");
        expect((await call("GET", "/v1/push-tokens", { token: kept })).body.tokens).toEqual([]);
        expect(await readStatus(stranger)).toBe(200);

        // Signing in and pairing again work, and so does a second round.
        const again = await pairComputer(await signInOwner(keys));
        expect(await readStatus(again.token)).toBe(200);
        expect((await call("POST", "/v1/auth/sign-out-everywhere", { token: kept })).status).toBe(200);
        expect(await readStatus(again.token)).toBe(401);
    });

    it("drops an approval that was already on its way when the approver was signed out", async () => {
        const owner = await signInOwner();
        const computer = await pairComputer(owner);
        const verified = await auth.verifyToken(computer.token);
        if (!verified) throw new Error("The fixture token must verify");
        await removeMachine(owner, computer.machineId);

        let approved = false;
        expect(await approveWhileSignedIn(readSignIn(verified), async () => { approved = true; return true; })).toBe("signed-out");
        expect(approved).toBe(false);
    });
});
