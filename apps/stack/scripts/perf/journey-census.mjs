import { createCensusRecorder, createPrivateCensusRouteKey, projectCensusObservation } from './request-census.mjs';
import { assertSameWholeFlowRuntime, joinWholeFlow } from './whole-flow.mjs';

// For an action the runner already owns. The runner supplies a dedicated CDP
// session for its mounted page and detaches it when it finishes all windows.
export async function createJourneyCensus({ cdp, serverOrigin, sampleRequests, routeTemplates = [], publicOrigins = {} } = {}) {
  if (!cdp && !sampleRequests) throw new Error('A journey census requires a CDP session or a Stack request sampler');
  const home = cdp ? httpOrigin(serverOrigin) : undefined;
  const origins = new Map(home ? [[home, 'home']] : []);
  for (const [label, url] of Object.entries(publicOrigins)) {
    const origin = httpOrigin(url);
    if (!cdp || origins.has(origin) || label === 'home' || !isCode(label)) throw new Error('Expected distinct public origins with code labels');
    origins.set(origin, label);
  }
  const recorder = cdp && createCensusRecorder(cdp, home, {
    observedOrigins: origins, includeRequests: true, sqlHeader: 'x-happier-sql-stats',
  });
  const [initial] = await Promise.all([
    sampleRequests ? Promise.resolve().then(() => sampleRequests({ startMs: Date.now() })).catch(() => null) : undefined,
    cdp?.send('Network.enable'),
  ]);
  let active;

  return {
    async start(flow) {
      if (active) throw new Error('Stop the previous journey window before starting another');
      if (!isCode(flow)) throw new Error('Expected a code label for the journey');
      active = { flow, startMs: Date.now() };
      await recorder?.start(flow);
    },
    setPhase(phase) { recorder?.setPhase(phase); },
    async stop() {
      if (!active) throw new Error('Start a journey window before stopping');
      const { flow, startMs } = active;
      let joined;
      let sampleFailure = sampleRequests && !initial ? 'stack-sample-unavailable' : undefined;
      const collect = async (window, browserEvidence) => {
        if (!initial) return;
        let snapshot;
        try { snapshot = await sampleRequests(window); }
        catch { sampleFailure = 'stack-sample-unavailable'; return; }
        try { assertSameWholeFlowRuntime(initial, snapshot, initial.daemon ? ['server', 'daemon'] : ['server']); }
        catch { sampleFailure = 'stack-runtime-changed'; return; }
        const result = joinWholeFlow(snapshot.logs.records, window, { browser: Boolean(cdp), browserEvidence });
        const homeLog = !snapshot.logs.homeLogAvailable ? 'unobserved' : result.unmeasuredHomeRequests ? 'incomplete' : 'observed';
        joined = { ...result, homeLog, window };
        return joined;
      };
      const routeKey = () => {
        const homeRoute = createPrivateCensusRouteKey([...routeTemplates, ...(joined?.serverTimeline.http ?? []).map(row => row.url)]);
        const externalRoutes = new Map([...origins].filter(([origin]) => origin !== home)
          .map(([origin, label]) => [origin, createPrivateCensusRouteKey([], label)]));
        return (method, url) => (externalRoutes.get(new URL(url, 'http://relative.invalid').origin) ?? homeRoute)(method, url);
      };
      try {
        const endMs = Date.now();
        if (!recorder) await collect({ startMs, endMs });
        const { uiWebSocket = 'unobserved', observedOrigins, ...census } = recorder
          ? await recorder.stop((_, window, evidence) => collect(window, evidence), routeKey)
          : projectCensusObservation(flow, { ...joined, wholeFlow: true, includeRequestIds: false, routeKey: routeKey(), windowMs: endMs - startMs });
        const spans = joined?.daemonTimeline;
        const unjoinedHomeRequests = joined?.unjoinedHomeRequests ?? [];
        return {
          ...census,
          ...(!cdp && (!joined || joined.homeLog === 'unobserved') ? { status: 'not-run' } : {}),
          coverage: {
            uiNetwork: cdp ? 'observed' : 'unobserved', uiWebSocket, reactProbe: 'unobserved',
            ...(observedOrigins ? { uiNetworkOrigins: observedOrigins } : {}),
            homeLog: joined?.homeLog ?? 'unobserved',
            daemonSpans: spans?.spans.length || spans?.freezes.length ? 'observed' : 'unobserved',
            sessionLogSpans: spans?.cliSpans.length ? 'observed' : 'unobserved',
            cliTransport: 'unobserved',
          },
          ...(unjoinedHomeRequests.length ? { unjoinedHome: projectCensusObservation(flow,
            { requests: unjoinedHomeRequests, wholeFlow: true, includeRequestIds: false, routeKey: routeKey() }) } : {}),
          ...(spans ? {
            wholeFlow: { status: joined.homeLog === 'observed' && !unjoinedHomeRequests.length ? 'captured' : 'incomplete',
              source: 'stack', unmeasuredHomeRequests: joined.unmeasuredHomeRequests, ...joined.window },
            daemonTimeline: { ...spans, spans: redactSpanIds(spans.spans), cliSpans: redactSpanIds(spans.cliSpans),
              longSpans: redactSpanIds(spans.longSpans) },
          } : sampleFailure ? { wholeFlow: { status: 'incomplete', source: 'stack', reason: sampleFailure } } : {}),
        };
      } finally { active = undefined; }
    },
  };
}

const redactSpanIds = spans => spans.map(({ requestId, ...span }) => span);
const isCode = value => typeof value === 'string' && /^[a-z][a-z0-9-]*$/iu.test(value);
function httpOrigin(value) {
  const { origin, protocol } = new URL(value);
  if (protocol !== 'https:' && protocol !== 'http:') throw new Error('Expected an HTTP or HTTPS origin');
  return origin;
}
