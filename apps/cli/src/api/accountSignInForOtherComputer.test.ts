import fastify from 'fastify';
import { expect, it, onTestFinished } from 'vitest';
import { EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';

import { prepareRequesterCredentials, requestOtherComputerSignIn } from './accountSignInForOtherComputer';

/** A sign-in as the Home signs it: the reader on this side only decodes it. */
const signIn = (id: string, machineId?: string) => `hdr.${Buffer.from(JSON.stringify({ sub: 'ada',
  extras: { sid: id, ...(machineId ? { otherComputer: { v: 1, machineId } } : {}) } })).toString('base64url')}.sig`;

async function serveHome(answer: Readonly<{ status: number; body: unknown }>) {
  const app = fastify();
  const asked: unknown[] = [];
  app.post(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, async (request, reply) => {
    asked.push({ bearer: request.headers.authorization, body: request.body });
    if (request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] && request.headers.authorization === `Bearer ${own.token}`) {
      return reply.code(403).send({ error: 'credential_scope_denied' });
    }
    return reply.code(answer.status).send(answer.body);
  });
  const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  onTestFinished(() => app.close());
  return { serverHttpBaseUrl, asked };
}

const own = { token: signIn('terminal'), encryption: null };

it('takes the Home’s sign-in to another person’s Machine and the person’s own to their own', async () => {
  const made = signIn('made', 'studio');
  const { serverHttpBaseUrl, asked } = await serveHome({ status: 200, body: { token: made } });
  expect(await prepareRequesterCredentials(own, { machineId: 'laptop', ownMachine: true, serverHttpBaseUrl })).toEqual({ token: own.token });
  expect(asked).toEqual([]);
  expect(await prepareRequesterCredentials(own, { machineId: 'studio', ownMachine: false, serverHttpBaseUrl })).toEqual({ token: made });
  expect(asked).toEqual([{ bearer: `Bearer ${own.token}`, body: { machineId: 'studio' } }]);
  // Work on the same computer can keep its sign-in.
  expect(await prepareRequesterCredentials({ token: made, encryption: null },
    { machineId: 'studio', ownMachine: false, serverHttpBaseUrl })).toEqual({ token: made });
  expect(asked).toHaveLength(1);
});

it('uses the ordinary sign-in without signed headers when its requester supplies a signer', async () => {
  const made = signIn('made', 'studio');
  const { serverHttpBaseUrl, asked } = await serveHome({ status: 200, body: { token: made } });
  await expect(requestOtherComputerSignIn(own.token, { machineId: 'studio', serverHttpBaseUrl,
    signOtherComputerSignIn: () => ({ [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'signature' }),
  })).resolves.toBe(made);
  expect(asked).toEqual([{ bearer: `Bearer ${own.token}`, body: { machineId: 'studio' } }]);
});

it('asks the Home before taking work from one other computer to another', async () => {
  const token = signIn('made', 'studio');
  const { serverHttpBaseUrl, asked } = await serveHome({ status: 403, body: { error: 'present_user_required' } });
  const refusal: unknown = await prepareRequesterCredentials({ token, encryption: null },
    { machineId: 'office', ownMachine: false, serverHttpBaseUrl }).then(() => null, (error: unknown) => error);
  expect(refusal).toMatchObject({ errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false });
  expect(asked).toEqual([{ bearer: `Bearer ${token}`, body: { machineId: 'office' } }]);
});

it.each([
  { name: 'its reason', answer: { status: 403, body: { error: 'present_user_required' } }, errorCode: 'present_user_required' },
  { name: 'no sign-in', answer: { status: 500, body: {} }, errorCode: 'requester_account_material_unavailable' },
])('ends the start when the Home answers with $name', async ({ answer, errorCode }) => {
  const { serverHttpBaseUrl } = await serveHome(answer);
  await expect(prepareRequesterCredentials(own, { machineId: 'studio', ownMachine: false, serverHttpBaseUrl }))
    .rejects.toMatchObject({ errorCode, effectAttempted: false });
});
