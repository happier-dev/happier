import qrcode from 'qrcode-terminal';

export function renderTerminalQRCode(url: string): string | null {
  let output: string | null = null;
  try {
    qrcode.generate(url, { small: true }, (value) => { output = value; });
  } catch {
    return null;
  }
  return output;
}

export function printTerminalQRCode(qr: string | null, opts: Readonly<{ title?: string | null; framed?: boolean }> = {}): boolean {
  if (qr === null) {
    console.log('QR code unavailable. Use the link below.');
    return false;
  }
  const title = typeof opts.title === 'string' ? opts.title.trim() : '';
  const border = '='.repeat(80);
  if (opts.framed) console.log(border);
  if (title) console.log(title);
  if (opts.framed) {
    console.log(border);
    for (const line of qr.split('\n')) console.log(' '.repeat(10) + line);
    console.log(border);
  } else {
    console.log(qr);
  }
  return true;
}

export function displayQRCode(url: string, opts: Readonly<{ title?: string | null }> = {}): void {
  printTerminalQRCode(renderTerminalQRCode(url), { ...opts, framed: true });
}
