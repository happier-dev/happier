import { Client as SdkClient } from '@modelcontextprotocol/client';

export * from '@modelcontextprotocol/client';

/**
 * After a failed handshake the SDK closes the connection without awaiting it.
 * A server whose stop can't be proven rejects that close, and an unobserved
 * rejection would end the whole Session. The close counts as observed here;
 * callers that await it still receive its failure, and the process owner keeps
 * and logs the unproven stop.
 */
export class Client extends SdkClient {
  override close(): Promise<void> {
    const closing = super.close();
    void closing.catch(() => undefined);
    return closing;
  }
}
