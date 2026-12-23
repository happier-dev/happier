import { runQaBrowserSigninPage } from './qa_browser_signin_page.mjs';
import { formatDevAuthKeyBackup, normalizeDevAuthKeyInputToBytes } from '../auth/dev_key.mjs';
import { requireSessionName } from './qa_browser_retirement.mjs';

export async function writeQaBrowserSigninResult(result) {
  const receipt = JSON.stringify(result);
  const stdout = process.stdout;
  try {
    await new Promise((resolve, reject) => {
      // A failed write emits an error even when it also calls the callback.
      stdout.once('error', reject);
      stdout.write(`${receipt}\n`, error => {
        if (error) return reject(error);
        stdout.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    if (error.code !== 'EPIPE') throw error;
    // The browser has already settled. Preserve its sanitized receipt when
    // the downstream reader closes, without attempting sign-in again.
    console.error(receipt);
  }
}

/** Normalize stdin once; Stack-info owns endpoint discovery, the page driver owns CDP. */
export async function runQaBrowserSignin({ sessionName, stackName, rootDir, uiUrl, homeUrl, cdpHttpUrl, targetId, confirmHomeAliasUrl, input = process.stdin }, boundaries = {}) {
  const controller = new AbortController();
  const signalSource = boundaries.signalSource ?? process;
  const cancel = () => { controller.abort(); input.destroy(); };
  signalSource.once('SIGINT', cancel);
  signalSource.once('SIGTERM', cancel);
  let key = '';
  try {
    requireSessionName(sessionName);
    if (input.isTTY) return { ok: false, reason: 'stdin_required' };
    for await (const chunk of input) key += chunk;
    if (controller.signal.aborted) return { ok: false, reason: 'cancelled' };
    const bytes = normalizeDevAuthKeyInputToBytes(key);
    key = '';
    if (!bytes) return { ok: false, reason: 'invalid_key' };
    key = formatDevAuthKeyBackup(Buffer.from(bytes).toString('base64url'));
    if (!cdpHttpUrl) return { ok: false, reason: 'cdp_required' };
    const { readStackInfoSnapshot } = await import('../../stack/stack_info_snapshot.mjs');
    const info = await readStackInfoSnapshot({ rootDir, stackName });
    const pending = runQaBrowserSigninPage({ urls: info.urls, uiUrl, homeUrl, cdpHttpUrl, targetId, key, confirmHomeAliasUrl, signal: controller.signal }, boundaries);
    key = '';
    return await pending;
  } catch {
    // Discovery errors must never export exception text or credential input.
    return { ok: false, reason: controller.signal.aborted ? 'cancelled' : 'browser_unavailable' };
  } finally {
    key = '';
    signalSource.removeListener('SIGINT', cancel);
    signalSource.removeListener('SIGTERM', cancel);
  }
}
