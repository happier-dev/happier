import dns from 'node:dns/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';

const raw = process.env.HAPPIER_TEST_MCP_CLIENT_DOCUMENT;
if (!raw) throw new Error('Missing test-owned MCP client metadata');
const document = JSON.parse(raw);
const client = new URL(document.client_id);
const requireFromHome = createRequire(new URL('../../../../../apps/server/package.json', import.meta.url));
const { Agent, MockAgent } = requireFromHome('undici/index.js');
const clientMetadata = new MockAgent();
clientMetadata.disableNetConnect();
const clientDocument = clientMetadata.get(client.origin);
clientDocument.intercept({ method: 'GET', path: client.pathname }).reply(200, document).persist();

// Only the synthetic document's DNS and HTTP response are supplied by the test. Home still
// validates its URL, registered callback, document fields and the entire OAuth exchange.
const lookup = dns.lookup;
dns.lookup = (hostname, options) => hostname === client.hostname
    ? Promise.resolve([{ address: '93.184.216.34', family: 4 }])
    : lookup(hostname, options);
syncBuiltinESMExports();
const dispatch = Agent.prototype.dispatch;
Agent.prototype.dispatch = function dispatchHomeRequest(options, handler) {
    if (options?.origin && new URL(options.origin).origin === client.origin) {
        // Dispatch to the mock pool directly. MockAgent dispatch calls Agent again.
        return clientDocument.dispatch(options, handler);
    }
    return dispatch.call(this, options, handler);
};
