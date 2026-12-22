/** Normalize native Node/Bun peer representations once; unavailable capture is not HTTP failure. */
export function readTlsLeafFacts(fingerprint: unknown, validFrom: unknown, validTo: unknown) {
    if (typeof fingerprint !== 'string' || !/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(fingerprint)
        || typeof validFrom !== 'string' || typeof validTo !== 'string') return;
    const notBefore = Date.parse(validFrom);
    const notAfter = Date.parse(validTo);
    if (!Number.isFinite(notBefore) || !Number.isFinite(notAfter) || notAfter <= notBefore) return;
    return Object.freeze({ fingerprint256: fingerprint, notBefore, notAfter });
}
