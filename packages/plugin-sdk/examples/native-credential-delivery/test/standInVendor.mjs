/**
 * A stand-in for the sandbox vendor, in memory. It keeps the egress rules it is
 * given and applies them to the sandbox's own requests, so a test can compare
 * what the sandbox sends with what leaves the vendor's network.
 */
const encode = (value) => new TextEncoder().encode(JSON.stringify(value));

export function createStandInSandboxVendor(sandboxes) {
  const byId = new Map(sandboxes.map((sandbox) => [sandbox.id, { egressRules: [], ...sandbox }]));
  const requests = [];
  let failure = null;
  let readsFail = false;

  return {
    /** Every management request, bodies included. This is what the vendor itself receives. */
    requests,
    writes: () => requests.filter((request) => request.method !== 'GET'),
    /** 'echo' answers a write with an error that repeats the request; 'throw' drops the connection. */
    failWrites(mode) { failure = mode; },
    failReads(value) { readsFail = value; },
    async request(request) {
      const body = request.body?.length ? JSON.parse(new TextDecoder().decode(request.body)) : undefined;
      const method = request.method ?? 'GET';
      requests.push({ method, path: new URL(request.url).pathname, body });
      const reply = (status, value) => ({
        status, finalUrl: request.url, headers: { 'content-type': 'application/json' }, body: encode(value),
      });
      if (method !== 'GET' && failure === 'throw') throw new Error(`connection lost while sending ${JSON.stringify(body)}`);
      if (method !== 'GET' && failure === 'echo') return reply(422, { error: 'invalid rules', received: body });
      if (method === 'GET' && readsFail) return reply(503, { error: 'try later' });
      const [id, child] = new URL(request.url).pathname.split('/').slice(3);
      const sandbox = byId.get(id);
      if (!sandbox) return reply(404, { error: 'not found' });
      if (method === 'PUT' && child === 'egress-rules') sandbox.egressRules = body.rules;
      // Like a real vendor, name the rules and never return the injected values.
      return reply(200, {
        id: sandbox.id, name: sandbox.name, status: 'running',
        egressRules: sandbox.egressRules.map(({ id: ruleId, owner }) => ({ id: ruleId, owner })),
      });
    },
    /** One HTTPS request made inside the sandbox; returns the headers that reach the destination. */
    sendFromSandbox(id, { url, method, headers }) {
      const target = new URL(url);
      const rule = byId.get(id).egressRules.find((candidate) => candidate.host === target.host
        && candidate.path === target.pathname && candidate.methods.includes(method)
        && headers[candidate.when.header] === candidate.when.value);
      return { ...headers, ...rule?.set };
    },
  };
}
