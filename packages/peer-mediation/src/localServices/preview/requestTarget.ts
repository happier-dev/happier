/**
 * Fail-closed guard for the value spliced into a raw HTTP/1.1 request line. A canonical request
 * target never contains a control character or a space; either would terminate the request line
 * or its method/target/version split.
 */
export function isSafeLocalServiceRequestTarget(target: string): boolean {
    if (!target.startsWith("/")) return false;
    for (let index = 0; index < target.length; index += 1) {
        const code = target.charCodeAt(index);
        if (code <= 0x20 || code === 0x7f) return false;
    }
    return true;
}

/**
 * Fail-closed guard for a header name or value spliced into a raw HTTP/1.1 header line. Node's
 * own parser already rejects these upstream of the route handlers, so this keeps the invariant
 * local to the serializer that owns it rather than borrowing it from a caller.
 */
export function isSafeLocalServiceHeaderField(value: string): boolean {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code === 0x0d || code === 0x0a || code === 0x00) return false;
    }
    return true;
}
