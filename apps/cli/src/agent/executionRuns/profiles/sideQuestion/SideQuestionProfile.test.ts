import { expect, it } from 'vitest';

import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';
import { SideQuestionProfile } from './SideQuestionProfile';

it('masks a credential in the answer', () => {
  const release = registerTranscriptSecret('fixture-side-key-0001');
  try {
    const answer = `Use ${TRANSCRIPT_SECRET_REDACTED} there.`;
    expect(SideQuestionProfile.onBoundedComplete({ rawText: 'Use fixture-side-key-0001 there.' } as Parameters<typeof SideQuestionProfile.onBoundedComplete>[0]))
      .toMatchObject({ status: 'succeeded', summary: answer, toolResultOutput: answer });
  } finally { release(); }
});
