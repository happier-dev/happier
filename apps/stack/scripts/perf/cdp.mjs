import { createCdpConnection } from '../../../ui/scripts/perf/agentBrowserUiPerfAudit.mjs';
import { readQaBrowserCdpTargets } from '../utils/dev_targets/qa_browser_cdp.mjs';

// Extend the existing UI audit transport with explicit Stack-owned page
// selection. Disconnecting this observer never closes that browser.
export async function connectPage(endpoint, pageId, signal) {
  const url = new URL(endpoint);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('CDP must use the Stack loopback forward');
  const pages = (await readQaBrowserCdpTargets(endpoint, { signal })).filter(target => target.type === 'page');
  const page = pageId ? pages.find(target => target.id === pageId) : pages.length === 1 ? pages[0] : null;
  if (!page) throw new Error('Select exactly one owned page with --page-id');
  return { ...await createCdpConnection(page.webSocketDebuggerUrl), pageId: page.id };
}

// Extra info carries the actual HTTP status even when Chrome serves a cached
// 200 representation after a 304. Match only the advertised hops in CDP order.
// The extra event can precede the request or arrive after loadingFinished.
export function trackNetworkResponseStatus(cdp) {
  const chains = new Map(), tracked = new WeakMap();
  const chainFor = requestId => {
    let chain = chains.get(requestId);
    if (!chain) {
      chain = { statuses: [], awaiting: new Map(), advertised: 0 };
      chains.set(requestId, chain);
    }
    return chain;
  };
  const advertise = ({ requestId }, hasExtraInfo) => {
    if (!hasExtraInfo) return;
    const chain = chainFor(requestId);
    const index = chain.advertised++;
    if (!chain.current) return;
    if (index < chain.statuses.length) chain.current.wireStatus = chain.statuses[index];
    else chain.awaiting.set(index, chain.current);
  };
  cdp.on('Network.requestWillBeSent', event => {
    if (event.redirectResponse) advertise(event, event.redirectHasExtraInfo);
    const chain = chains.get(event.requestId);
    if (!chain) return;
    if (chain.finished) chains.delete(event.requestId);
    else chain.current = undefined;
  });
  cdp.on('Network.responseReceived', event => advertise(event, event.hasExtraInfo));
  cdp.on('Network.responseReceivedExtraInfo', ({ requestId, statusCode }) => {
    const chain = chainFor(requestId);
    const index = chain.statuses.length;
    const status = Number.isInteger(statusCode) ? statusCode : undefined;
    chain.statuses.push(status);
    const response = chain.awaiting.get(index);
    if (response) {
      response.wireStatus = status;
      chain.awaiting.delete(index);
    }
    if (chain.finished && !chain.awaiting.size) chains.delete(requestId);
  });
  cdp.on('Network.loadingFinished', ({ requestId }) => {
    const chain = chains.get(requestId);
    if (!chain) return;
    if (chain.awaiting.size) chain.finished = true;
    else chains.delete(requestId);
  });
  cdp.on('Network.loadingFailed', ({ requestId }) => chains.delete(requestId));
  return {
    track(requestId, row) {
      const current = {};
      chainFor(requestId).current = current;
      tracked.set(row, current);
    },
    resolve(row) {
      const wireStatus = tracked.get(row)?.wireStatus;
      const status = wireStatus ?? row.status;
      return { wireStatus, emptyBody: row.method === 'HEAD' || status === 204 || status === 304 };
    },
    clearCompleted() {
      for (const [requestId, chain] of chains) {
        if (chain.finished || !chain.current) chains.delete(requestId);
      }
    },
  };
}
