import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createDecodedBudget, type DocumentArchive } from '../archive.js';
import type { Preview } from '../preview.js';
import { imageMime } from './image.js';

export function previewZip(archive: DocumentArchive): Preview {
    const byId = new Map(archive.entries.map((entry, index) => [String(index), entry]));
    return {
        parts: [...byId].map(([id, entry]) => ({ id, label: entry.name, kind: entry.kind })),
        async select(id, signal) {
            const entry = byId.get(id);
            if (!entry || entry.kind === 'folder') return { kind: 'unsupported' };
            try {
                const { bytes, truncated } = await archive.read(entry, createDecodedBudget(), signal);
                const image = entry.kind === 'file' ? imageMime(bytes) : undefined;
                if (image) return truncated ? { kind: 'unsupported', truncated } : {
                    kind: 'image', uri: `data:${image};base64,${encodeBase64(bytes, 'base64')}`,
                };
                const decoder = new TextDecoder('utf-8', { fatal: true });
                // A selected prefix may end halfway through the final UTF-8 character.
                const value = decoder.decode(bytes, { stream: truncated });
                return /[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(value)
                    ? { kind: 'unsupported', ...(truncated ? { truncated } : {}) }
                    : { kind: 'text', text: value, truncated };
            } catch {
                return { kind: 'unsupported' };
            }
        },
    };
}
