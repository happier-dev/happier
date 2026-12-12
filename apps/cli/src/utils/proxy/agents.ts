import { HttpsProxyAgent } from 'https-proxy-agent';

// Cache by normalized proxy URL so we don't allocate new agents per request.
const httpsProxyAgentByProxyUrl = new Map<string, HttpsProxyAgent<string>>();

export function getHttpsProxyAgent(proxyUrl: string): HttpsProxyAgent<string> {
  const existing = httpsProxyAgentByProxyUrl.get(proxyUrl);
  if (existing) return existing;

  const proxy = new URL(proxyUrl);
  const headers: Record<string, string> = {};
  if (proxy.username || proxy.password) {
    const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    headers['Proxy-Authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`;
    // The agent logs the proxy URL when its debug namespace is enabled.
    proxy.username = '';
    proxy.password = '';
  }

  const agent = new HttpsProxyAgent(proxy, { headers });
  httpsProxyAgentByProxyUrl.set(proxyUrl, agent);
  return agent;
}

