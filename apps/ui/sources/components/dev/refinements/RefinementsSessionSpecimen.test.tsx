import * as React from 'react';
import { Text } from 'react-native';
import { afterEach, describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { RefinementsSessionSpecimen } from './RefinementsSessionSpecimen';

afterEach(standardCleanup);

describe('RefinementsSessionSpecimen', () => {
    it('shows pool failover without attaching the fixture Session to live sync or actions', async () => {
        const screen = await renderScreen(<RefinementsSessionSpecimen frame="failover" />);
        const source = screen.root.findByType(SessionTranscriptSourceProvider).props.source;

        if (!source) throw new Error('Expected the specimen transcript source');

        const ConnectionState = () => <Text testID="connection">{source.useConnectionState()}</Text>;
        const connection = await renderScreen(<ConnectionState />);
        const connectionLabel = connection.findByTestId('connection');
        if (!connectionLabel) throw new Error('Expected the specimen connection label');
        expect(connectionLabel.props.children).toBe('static');
        expect(source.actions).toBeNull();
        expect(source.history.loadOlder).toBeNull();
        expect(screen.findByTestId('refinements-session-specimen')).not.toBeNull();
    });
});
