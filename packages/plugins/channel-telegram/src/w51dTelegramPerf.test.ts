import { describe, expect, it, vi } from 'vitest';
import { readTelegramUpdate } from './telegramBotApi.js';

describe('W51-D Telegram Bot API performance contracts', () => {
  it('selects largest-area photo in a single O(P) pass with 0 Array.prototype.sort calls and deduplicates attachments', () => {
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    try {
      const photos = [
        { file_id: 'small', file_unique_id: 'u-small', width: 90, height: 90, file_size: 1200 },
        { file_id: 'large', file_unique_id: 'u-large', width: 1280, height: 720, file_size: 98000 },
        { file_id: 'medium', file_unique_id: 'u-med', width: 640, height: 480, file_size: 45000 },
        { file_id: 'invalid', width: 0, height: 500 },
      ];
      const update = readTelegramUpdate({
        update_id: 1001,
        message: {
          message_id: 42,
          date: 1_700_000_000,
          chat: { id: 10, type: 'private' },
          from: { id: 10, is_bot: false, first_name: 'Ada' },
          caption: 'Screenshot',
          photo: photos,
          document: { file_id: 'large', file_unique_id: 'u-large', file_name: 'dup.jpg', mime_type: 'image/jpeg' },
          audio: { file_id: 'aud-1', file_unique_id: 'u-aud-1', file_name: 'clip.mp3', mime_type: 'audio/mpeg', file_size: 5000 },
        },
      });
      expect(update?.kind).toBe('message');
      expect(update?.message?.attachments).toEqual([
        { fileId: 'large', name: 'photo-42.jpg', mediaType: 'image/jpeg', byteLength: 98000 },
        { fileId: 'aud-1', name: 'clip.mp3', mediaType: 'audio/mpeg', byteLength: 5000 },
      ]);
      console.log(`[W51-D METRIC] telegram photo parse Array.prototype.sort calls=${sortSpy.mock.calls.length}`);
      expect(sortSpy).toHaveBeenCalledTimes(0);
    } finally {
      sortSpy.mockRestore();
    }
  });
});
