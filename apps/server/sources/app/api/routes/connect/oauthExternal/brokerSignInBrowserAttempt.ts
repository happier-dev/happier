import { createHash, randomBytes } from "node:crypto";
import { z } from "zod/mini";

import type { ActionExecuteFailure } from "@happier-dev/protocol/actions/actionExecutionResult";
import type { OAuthFlowProvider } from "@/app/oauth/providers/types";
import { readValidOAuthStateAttempt, replaceValidOAuthStateAttemptValue } from "../connectRoutes.oauthStateAttempt";
import { buildRedirectUrl } from "./oauthExternalConfig";
import { brokerSignInBrowserAttemptSchema } from "./oauthExternalSchemas";

const browserCookie = "__Host-happier-broker-oauth";

/** The part of an OAuth or App installation attempt that binds the browser; its owner validates the rest. */
const browserBoundAttemptSchema = z.looseObject({
    provider: z.optional(z.string()),
    callbackProvider: z.optional(z.string()),
    brokerSignIn: z.optional(brokerSignInBrowserAttemptSchema),
});

type BrowserAttempt = z.output<typeof brokerSignInBrowserAttemptSchema>;

export class BrokerOAuthStartError extends Error {
    constructor(readonly status: number, failure: ActionExecuteFailure) {
        super(failure.errorCode ?? failure.error);
    }
}

function digest(value: string): string {
    return createHash("sha256").update(value).digest("base64url");
}

export async function startBrokerOAuthBrowserAttempt(input: Readonly<{
    broker: NonNullable<OAuthFlowProvider["brokerSignIn"]>;
    sid: string;
    state: string;
    signal: AbortSignal;
}>): Promise<Readonly<{ url: string; brokerSignIn: BrowserAttempt }>> {
    const { status, body } = await input.broker.start(input.signal);
    if (!body.ok) throw new BrokerOAuthStartError(status, body);

    const challenge = randomBytes(32).toString("base64url");
    return {
        url: buildRedirectUrl(input.broker.returnUrl, { sid: input.sid, browserStart: challenge }),
        brokerSignIn: {
            attemptDigest: body.attemptDigest,
            returnValue: body.returnValue,
            launch: {
                challengeDigest: digest(challenge),
                authorizationUrl: body.authorizationUrl,
                state: input.state,
            },
        },
    };
}

export async function claimBrokerOAuthBrowserLaunch(input: Readonly<{
    sid: string;
    challenge: string;
    /** Absent when the attempt's own key already names its callback. */
    callbackProvider?: string;
}>): Promise<Readonly<{ authorizationUrl: string; cookie: string }> | null> {
    const row = await readValidOAuthStateAttempt(input.sid);
    const attempt = row && parseStateAttempt(row.value);
    const broker = attempt?.brokerSignIn;
    const launch = broker?.launch;
    if (!row || !attempt || !broker || !launch
        || (attempt.callbackProvider ?? attempt.provider) !== input.callbackProvider
        || launch.challengeDigest !== digest(input.challenge)) return null;

    // Claim once before handing the signed Home state to the initiating browser.
    const claimed = await replaceValidOAuthStateAttemptValue(row, JSON.stringify({
        ...attempt,
        brokerSignIn: { ...broker, launch: null },
    }));
    if (!claimed) return null;
    const maxAge = Math.ceil((row.expiresAt.getTime() - Date.now()) / 1000);
    return {
        authorizationUrl: launch.authorizationUrl,
        cookie: serializeBrowserCookie(launch.state, maxAge),
    };
}

export function readBrokerOAuthBrowserState(cookieHeader: string | undefined): string | null {
    if (!cookieHeader) return null;
    const matches = cookieHeader.split(";").map((cookie) => cookie.trim())
        .filter((cookie) => cookie.startsWith(`${browserCookie}=`));
    if (matches.length !== 1) return null;
    try {
        return decodeURIComponent(matches[0]!.slice(browserCookie.length + 1));
    } catch {
        return null;
    }
}

function serializeBrowserCookie(state: string, maxAge: number): string {
    return `${browserCookie}=${encodeURIComponent(state)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearBrokerOAuthBrowserState(): string {
    return serializeBrowserCookie("", 0);
}

/** Keep other browsers' durable OAuth attempts available to their rightful owners. */
export function preservesBrokerOAuthBrowserAttempt(value: string, attemptDigest: string | undefined): boolean {
    const broker = parseStateAttempt(value)?.brokerSignIn;
    if (!broker) return attemptDigest !== undefined;
    return broker.launch !== null || broker.attemptDigest !== attemptDigest;
}

function parseStateAttempt(value: string): z.output<typeof browserBoundAttemptSchema> | null {
    try {
        const parsed = browserBoundAttemptSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}
