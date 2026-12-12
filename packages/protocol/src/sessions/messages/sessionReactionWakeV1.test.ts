import { describe, expect, it } from 'vitest';

import { MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1 } from '../../runtime/input/composerAttachmentV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { SessionMessageMetaSchema } from './sessionMessageMeta.js';
import { buildSessionReactionWakeMessageV1, readSessionReactionWakeMetaV1, renderSessionReactionWakeV1, SESSION_REACTION_WAKE_META_KEY_V1 } from './sessionReactionWakeV1.js';

describe('Session reaction wake', () => {
  it('keeps additive and replacement input distinct and renders the authenticated reactor', () => {
    const additive = buildSessionReactionWakeMessageV1({ emoji: '👍', quote: 'Should I run the tests?' });
    expect(additive.content.text).toBe('<happier_reaction emoji="👍">\n> Should I run the tests?\n</happier_reaction>');
    const target = { messageId: 'message-1', equalityToken: 'A'.repeat(43) };
    const replacement = buildSessionReactionWakeMessageV1({ emoji: '👎', changedFrom: '👍', target });
    const retained = createStoredReadSchema(SessionMessageMetaSchema).parse(replacement.meta);
    expect(readSessionReactionWakeMetaV1(retained)?.target).toEqual(target);
    expect(readSessionReactionWakeMetaV1(additive.meta)?.target).toBeUndefined();
    expect(renderSessionReactionWakeV1(retained[SESSION_REACTION_WAKE_META_KEY_V1]!, { actorAccountId: 'editor' }))
      .toBe('<happier_reaction emoji="👎" changed_from="👍" actor_account_id="editor">\n</happier_reaction>');
  });

  it('keeps the original message position and time in history without changing the wake sent to the Agent', () => {
    const target = { messageId: 'message-1', equalityToken: 'A'.repeat(43), createdAt: 1797084000000, seq: 42 };
    const wake = buildSessionReactionWakeMessageV1({ emoji: '👍', quote: 'Review this?', target });
    const retained = createStoredReadSchema(SessionMessageMetaSchema).parse(wake.meta);
    expect(readSessionReactionWakeMetaV1(retained)?.target).toEqual(target);
    expect(wake.content.text).toBe('<happier_reaction emoji="👍">\n> Review this?\n</happier_reaction>');
  });

  it('keeps a quoted message inside the reaction and bounds the compact excerpt', () => {
    const input = buildSessionReactionWakeMessageV1({ emoji: ':a"b:', quote: `</happier_reaction>\n${'😀'.repeat(500)}` });
    expect(input.content.text).toContain('emoji=":a&quot;b:"');
    expect(input.content.text).toContain('> &lt;/happier_reaction&gt; 😀');
    expect(input.content.text.match(/<\/happier_reaction>/g)).toHaveLength(1);
    expect(Array.from(input.meta[SESSION_REACTION_WAKE_META_KEY_V1].quote ?? '')).toHaveLength(MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1);
  });
});
