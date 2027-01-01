import { expect, it } from 'vitest';

import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

import { createClaudeSDKMetadataPublisher } from './metadataPublisher';

it('uses the background catalog before live initialization and keeps live commands authoritative afterward', () => {
    let metadata = createTestMetadata({
        flavor: 'claude',
        slashCommands: ['previous'],
        slashCommandDetails: [{ command: 'previous' }],
    });
    const publisher = createClaudeSDKMetadataPublisher({
        updateMetadata: (update) => { metadata = update(metadata); },
    });
    publisher.publishProbe({ slashCommands: ['before-first-message'] });
    expect(metadata.slashCommands).toEqual(['before-first-message']);
    expect(metadata.slashCommandDetails).toBeUndefined();

    publisher.publishLive({ slashCommands: [], slashCommandDetails: [] }, () => null);
    publisher.publishProbe({ slashCommands: ['late-probe'], tools: ['read'] });
    expect(metadata.slashCommands).toEqual([]);
    expect(metadata.slashCommandDetails).toEqual([]);
    expect(metadata.tools).toEqual(['read']);
});
