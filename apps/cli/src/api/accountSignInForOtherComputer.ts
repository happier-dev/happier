import {
  ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
  AccountSignInForOtherComputerOutputSchema,
} from '@happier-dev/protocol/auth/accountSignIns';
import { readOtherComputerSignIn } from '@happier-dev/protocol/auth/authToken';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionFailureCauseV1AnswerSchema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';

import axios from '@/api/client/credentialAxios';
import { readServerRefusalCode } from '@/api/client/httpStatusError';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';

/** Whether the Home made this sign-in for another person's computer. The Home verifies it on every use. */
export function isOtherComputerSignIn(token: string): boolean {
  return readOtherComputerSignIn(decodeJwtPayload(token)) !== null;
}

type TargetMachine = Readonly<{
  machineId: string;
  serverHttpBaseUrl: string;
  signal?: AbortSignal;
  signOtherComputerSignIn?(body: Readonly<{ machineId: string }>): Readonly<Record<string, string>>;
}>;

/**
 * The sign-in the Home makes for work on another person's Machine, or the Home's reason, which ends the
 * start. Reuse an existing sign-in only on the computer it was made for.
 */
export async function requestOtherComputerSignIn(token: string, target: TargetMachine): Promise<string> {
  if (readOtherComputerSignIn(decodeJwtPayload(token))?.machineId === target.machineId) return token;
  const body = { machineId: target.machineId };
  const signedHeaders = isOtherComputerSignIn(token) ? target.signOtherComputerSignIn?.(body) : undefined;
  const response = await axios.post<unknown>(
    `${normalizeServerHttpBaseUrl(target.serverHttpBaseUrl)}${ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1}`,
    body,
    { headers: { ...signedHeaders, Authorization: `Bearer ${token}` }, validateStatus: () => true,
      ...(target.signal ? { signal: target.signal } : {}) });
  const made = response.status === 200 ? AccountSignInForOtherComputerOutputSchema.safeParse(response.data) : null;
  if (made?.success) return made.data.token;
  const errorCode = readServerRefusalCode(response.data) ?? 'requester_account_material_unavailable';
  const failureCause = ActionFailureCauseV1AnswerSchema.safeParse(isRecord(response.data) ? response.data.failureCause : undefined).data
    ?? { phase: 'dispatch.other_computer_sign_in', errorClass: 'HttpStatusError', errorCode, httpStatus: response.status } as const;
  throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, effectAttempted: false, failureCause });
}

/** What a requester's work takes to a Machine. The person's own Machine gets the sign-in used here. */
export async function prepareRequesterCredentials(
  credentials: StoredCredentials, target: TargetMachine & Readonly<{ ownMachine: boolean }>,
): ReturnType<typeof encodeRequesterCredentials> {
  const encoded = await encodeRequesterCredentials(credentials);
  return target.ownMachine ? encoded : { ...encoded, token: await requestOtherComputerSignIn(credentials.token, target) };
}
