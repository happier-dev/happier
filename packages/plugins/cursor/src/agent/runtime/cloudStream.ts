import { isRecord } from '@happier-dev/plugin-sdk';

/** Decode complete SSE records; transport chunks can split any UTF-8 byte or line ending. */
export async function* readCursorCloudFrames(chunks: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder();
  let remainder = '';
  for await (const chunk of chunks) {
    remainder += decoder.decode(chunk, { stream: true });
    for (;;) {
      const match = /(?:\r?\n){2}/u.exec(remainder);
      if (!match) break;
      const frame = remainder.slice(0, match.index);
      remainder = remainder.slice(match.index + match[0].length);
      let type: string | undefined;
      let id: string | undefined;
      const data: string[] = [];
      for (const line of frame.split(/\r?\n/u)) {
        const separator = line.indexOf(':');
        if (separator <= 0) continue;
        const field = line.slice(0, separator);
        const value = line.slice(separator + 1).replace(/^ /u, '');
        switch (field) {
          case 'event': type = value; break;
          case 'id': if (value && !value.includes('\0')) id = value; break;
          case 'data': data.push(value); break;
        }
      }
      if (!type || data.length === 0) continue;
      const payload: unknown = JSON.parse(data.join('\n'));
      if (isRecord(payload)) yield { type, id, payload };
    }
  }
}
