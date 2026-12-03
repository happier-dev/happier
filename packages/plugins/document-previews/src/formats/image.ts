export function imageMime(bytes: Uint8Array): string | undefined {
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    const decoder = new TextDecoder();
    const signature = decoder.decode(bytes.subarray(0, 6));
    if (signature === 'GIF87a' || signature === 'GIF89a') return 'image/gif';
    if (signature.startsWith('RIFF') && decoder.decode(bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
}
