import type { AxiosInstance, AxiosRequestConfig } from 'axios';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';

/**
 * Answers Home's Account encryption currentness question in the credentialed HTTP client, so the
 * real readers, observation and parser run above it. Without an answer the request goes on to the
 * fixture's own HTTP boundary, like every other request.
 *
 * Use it as the factory of `vi.mock('@/api/client/credentialAxios')`; replacing a reader's export
 * instead stops answering as soon as a consumer reads through another module.
 */
export function answerAccountEncryptionCurrentness<T extends Readonly<{ default: AxiosInstance }>>(
  original: T, answer: (url: string, config?: AxiosRequestConfig) => unknown,
): T {
  const client = original.default;
  const get = async (url: string, config?: AxiosRequestConfig) => {
    const target = new URL(url);
    const data = target.pathname.endsWith(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) && !target.search ? await answer(url, config) : undefined;
    return data === undefined ? await client.get(url, config) : { status: 200, data, headers: {} };
  };
  return { ...original, default: new Proxy(client, {
    get: (target, key, receiver): unknown => key === 'get' ? get : Reflect.get(target, key, receiver),
  }) };
}
