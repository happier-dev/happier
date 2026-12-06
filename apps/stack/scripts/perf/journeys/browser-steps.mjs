import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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

export async function runBrowserJourneyStep(step, { url, browser }) {
  if (step.op === 'browser') {
    await browser(step.args);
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
