import { daemonPost } from './controlHttp';

export async function listDaemonSessions(): Promise<unknown[]> {
  const result = await daemonPost('/list', undefined, { allowLocalSessionControl: true });
  if (result?.error) {
    throw new Error(String(result.error));
  }
  return result.children || [];
}
