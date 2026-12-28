import { expect, it } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';

import { serializeTranscript } from './serializeTranscript';

it.each(['happier', 'happierMedia'])('exports stored image references under %s', (key) => {
    const image = { role: 'input', category: 'attachment', mediaKind: 'image', mimeType: 'image/png', origin: { source: 'user-upload' } };
    const message: Message = {
        kind: 'agent-text', id: 'message', localId: null, createdAt: 1, text: 'Two pictures.',
        meta: { [key]: { kind: 'session_media.v1', payload: {
            media: [{ ...image, id: 'kept', name: 'kept.png', path: '.happier/uploads/kept.png', sizeBytes: 1 }],
            failures: [{ ...image, index: 1, code: 'invalid_source_file', name: 'gone.png' }],
        } } },
    };

    const markdown = serializeTranscript([message], 'markdown');
    expect(markdown).toContain('- "kept.png" (".happier/uploads/kept.png")');
    expect(markdown).toMatch(/- "gone\.png"$/m);
    const [record] = JSON.parse(serializeTranscript([message], 'json'));
    expect(record.attachments).toEqual([
        { name: 'kept.png', path: '.happier/uploads/kept.png' },
        { name: 'gone.png' },
    ]);
});
