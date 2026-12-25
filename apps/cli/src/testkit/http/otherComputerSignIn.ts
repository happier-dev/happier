import {
  ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
  AccountSignInForOtherComputerInputSchema,
  AccountSignInForOtherComputerOutputSchema,
} from '@happier-dev/protocol/auth/accountSignIns';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';

import type { FastifyInstance } from 'fastify';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

/** The sign-in a Home makes for one Account's work on another person's Machine; deterministic per Machine. */
export function createOtherComputerSignInToken(accountId: string, machineId: string): string {
  return `e30.${Buffer.from(JSON.stringify({ sub: accountId, extras: { sid: `other-computer-${machineId}`,
    provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' }),
    tokenEpoch: 0, otherComputer: { v: 1, machineId } } })).toString('base64url')}.signature`;
}

/** A Home fixture's answer to a request for that sign-in; undefined for any other request. */
export function answerOtherComputerSignIn(url: string, body: unknown,
  config?: Readonly<{ headers?: unknown }>): Readonly<{ status: 200; data: unknown }> | undefined {
  if (!URL.canParse(url) || new URL(url).pathname !== ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1) return undefined;
  const bearer = new Headers(config?.headers as ConstructorParameters<typeof Headers>[0]).get('authorization')?.replace(/^Bearer /, '') ?? '';
  const { machineId } = AccountSignInForOtherComputerInputSchema.parse(typeof body === 'string' ? JSON.parse(body) : body);
  // A fixture bearer that names no Account still gets the sign-in of the one requester it stands for.
  return { status: 200, data: AccountSignInForOtherComputerOutputSchema.parse({
    token: createOtherComputerSignInToken(readAccountIdFromToken(bearer) ?? bearer, machineId) }) };
}

/** The same answer from a Fastify Home fixture. */
export function registerOtherComputerSignInRoute(app: FastifyInstance): void {
  app.post(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, async request =>
    answerOtherComputerSignIn(`http://home.invalid${request.url}`, request.body, request)?.data);
}
