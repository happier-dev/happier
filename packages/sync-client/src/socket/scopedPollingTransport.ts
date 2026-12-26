import { Fetch } from 'socket.io-client';

type PollingFetch = (url: string, init: RequestInit) => Promise<Response>;

export function scopedPollingTransport(
  fetchPolling: PollingFetch,
): new (...args: ConstructorParameters<typeof Fetch>) => Fetch & { finishLocalClose(): void } {
  // Engine.IO owns polling packets, pauses, and the WebSocket upgrade. Use
  // the admitted fetch for its requests instead of NodeXHR's redirect path.
  return class ScopedPolling extends Fetch {
    private readonly pollLifetime = new AbortController();
    private sendingClosePacket = false;

    finishLocalClose(): void {
      this.close();
      // Engine.IO's Transport.close skips polling while it is pausing for an upgrade.
      if (!this.pollLifetime.signal.aborted) this.onClose();
    }

    override doClose(): void {
      // Engine.IO synchronously encodes its terminal close packet. Keep that
      // best-effort notification independent of the requests it is retiring.
      this.sendingClosePacket = true;
      try {
        super.doClose();
      } finally {
        this.sendingClosePacket = false;
      }
    }

    override doPoll(): void {
      const { signal } = this.pollLifetime;
      void this.request(signal).then(async response => {
        const data = await response.text();
        if (!signal.aborted) this.onData(data);
      }).catch(error => {
        if (!signal.aborted) this.onError('polling fetch read error', error);
      });
    }

    override doWrite(data: string, callback: () => void): void {
      const { signal } = this.pollLifetime;
      void this.request(this.sendingClosePacket ? undefined : signal, data).then(async response => {
        await response.body?.cancel();
        if (!signal.aborted) callback();
      }).catch(error => {
        if (!signal.aborted) this.onError('polling fetch write error', error);
      });
    }

    protected override onClose(details?: Parameters<Fetch['onClose']>[0]): void {
      this.pollLifetime.abort();
      super.onClose(details);
    }

    private async request(signal: AbortSignal | undefined, data?: string): Promise<Response> {
      signal?.throwIfAborted();
      const headers = new Headers(this.opts.extraHeaders);
      if (data !== undefined) headers.set('content-type', 'text/plain;charset=UTF-8');
      this.socket._cookieJar?.appendCookies(headers);
      const response = await fetchPolling(this.uri(), {
        method: data === undefined ? 'GET' : 'POST',
        signal,
        body: data,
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
