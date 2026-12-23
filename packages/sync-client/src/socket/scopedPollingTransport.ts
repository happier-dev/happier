import { Fetch } from 'socket.io-client';

type PollingFetch = (url: string, init: RequestInit) => Promise<Response>;

export function scopedPollingTransport(fetchPolling: PollingFetch): typeof Fetch {
  // Engine.IO owns polling packets, pauses, and the WebSocket upgrade. Use
  // the admitted fetch for its requests instead of NodeXHR's redirect path.
  return class ScopedPolling extends Fetch {
    private readonly pollLifetime = new AbortController();

    override doPoll(): void {
      const { signal } = this.pollLifetime;
      void this.request().then(async response => {
        const data = await response.text();
        if (!signal.aborted) this.onData(data);
      }).catch(error => {
        if (!signal.aborted) this.onError('polling fetch read error', error);
      });
    }

    override doWrite(data: string, callback: () => void): void {
      void this.request(data).then(async response => {
        await response.body?.cancel();
        callback();
      }).catch(error => {
        if (this.readyState !== 'closed') this.onError('polling fetch write error', error);
      });
    }

    protected override onClose(details?: Parameters<Fetch['onClose']>[0]): void {
      this.pollLifetime.abort();
      super.onClose(details);
    }

    private async request(data?: string): Promise<Response> {
      const headers = new Headers(this.opts.extraHeaders);
      if (data !== undefined) headers.set('content-type', 'text/plain;charset=UTF-8');
      this.socket._cookieJar?.appendCookies(headers);
      const response = await fetchPolling(this.uri(), {
        method: data === undefined ? 'GET' : 'POST',
        ...(data === undefined ? { signal: this.pollLifetime.signal } : { body: data }),
        headers,
        credentials: this.opts.withCredentials ? 'include' : 'omit',
        redirect: 'error',
      });
      if (!response.ok || response.redirected) {
        await response.body?.cancel();
        throw new Error(`Home polling request refused (HTTP ${response.status})`);
      }
      this.socket._cookieJar?.parseCookies(response.headers.getSetCookie());
      return response;
    }
  };
}
