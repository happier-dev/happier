import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { connectPage } from '../cdp.mjs';

const execute = promisify(execFile);

export async function bindJourneyBrowser(cdp, pageId) {
  const browser = async args => {
    try {
      await execute('agent-browser', ['--session', `perf-${pageId}`, '--cdp', cdp, '--pin-tab', ...args], {
        env: { ...process.env, AGENT_BROWSER_RESTORE_SAVE: 'never' },
      });
    } catch (error) {
      // The command's output and arguments can contain private fixture data.
      throw new Error(`Browser ${args[0]} failed (${error.code ?? 'interrupted'})`);
    }
  };
  await browser(['tab', pageId]);
  return browser;
}

async function downloadWithKeyboard(step, { browser, cdp, pageId, signal, waitMs }) {
  signal ??= AbortSignal.timeout(waitMs);
  const page = await connectPage(cdp, pageId, signal);
  const { promise: finished, resolve } = Promise.withResolvers();
  const interrupt = () => resolve('interrupted');
  let downloadId;
  try {
    signal.throwIfAborted();
    await page.send('Page.enable');
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: step.directory });
    page.on('Page.downloadWillBegin', event => {
      if (event.suggestedFilename === step.filename) downloadId = event.guid;
    });
    page.on('Page.downloadProgress', event => {
      if (event.guid !== downloadId || event.state === 'inProgress') return;
      resolve(event.state === 'completed' && event.receivedBytes > 0 ? 'completed' : 'failed');
    });
    await browser(['focus', step.selector]);
    signal.throwIfAborted();
    signal.addEventListener('abort', interrupt, { once: true });
    const [outcome] = await Promise.all([
      Promise.race([finished, page.disconnected.then(() => 'disconnected')]),
      browser(['press', 'Enter']),
    ]);
    if (outcome !== 'completed') throw new Error(`Browser download ${outcome}: ${step.filename}`);
  } finally {
    signal.removeEventListener('abort', interrupt);
    try { await page.send('Page.setDownloadBehavior', { behavior: 'default' }); }
    catch { console.error('Browser download destination reset failed'); }
    finally { page.close(); }
  }
}

export async function runBrowserJourneyStep(step, context) {
  const { url, browser } = context;
  if (step.op === 'browser') {
    await browser(step.args);
    return true;
  }
  if (step.op === 'download') {
    await downloadWithKeyboard(step, context);
    return true;
  }
  if (step.op !== 'open') return false;
  const base = new URL(url);
  const destination = step.path ? new URL(step.path, base) : base;
  if (destination.origin !== base.origin) throw new Error('Journey route left the QA UI origin');
  if (base.searchParams.has('server')) destination.searchParams.set('server', base.searchParams.get('server'));
  await browser(['open', destination.href]);
  return true;
}
