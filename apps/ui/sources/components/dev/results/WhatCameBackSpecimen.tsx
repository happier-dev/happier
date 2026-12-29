import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { WorkerDeliverableReferenceV1, WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { WorkerUpdateCard } from '@/components/sessions/work/WorkerUpdateCard';

const report = (workerId: string, headline: string, result: string, deliverables: WorkerDeliverableReferenceV1[]): WorkerUpdateV1 => ({
    v: 1, workerKind: 'session', workerId, ownerState: 'published', wake: 'published', headline, result, deliverables, canInspect: true,
    engine: { agentId: 'claude', modelId: 'claude-opus-5-6' }, transcriptPointer: { kind: 'session', sessionId: workerId },
});
const page: WorkerDeliverableReferenceV1 = { kind: 'artifact', artifactId: 'sale', bodyVersion: 1, title: 'Sale page', mime: 'text/html', sourcePath: 'site/sale/index.html' };

const REPORTS: readonly WorkerUpdateV1[] = [
    report('one', 'Spring sale page', 'The sale page is ready, with all twelve products and the new prices.', [page]),
    report('several', 'Spring sale', 'Page, prices and pictures are done. The change is up for review.', [
        page,
        { kind: 'artifact', artifactId: 'prices', bodyVersion: 1, mime: 'text/plain', sourcePath: 'out/spring-prices.csv' },
        { kind: 'screenshot', artifactId: 'shot', bodyVersion: 1, title: 'How it looks on a phone', mime: 'image/png', sourcePath: 'shots/phone.png' },
        { kind: 'pull_request', url: 'https://github.com/littlekiln/shop/pull/48' },
        { kind: 'check_outcome', name: 'Checkout tests', outcome: 'passed' },
        { kind: 'check_outcome', name: 'Links', outcome: 'failed' },
    ]),
    report('trouble', 'Delivery notes', 'The notes are written. One file lies outside my folder.', [
        { kind: 'artifact', artifactId: 'notes', bodyVersion: 1, title: 'Delivery notes for the spring catalogue and everything that changed since the last one', mime: 'text/markdown' },
        { kind: 'workspace_file', sessionId: 'trouble', path: '../shared/addresses.xlsx', notKept: { code: 'artifact_source_forbidden' } },
        { kind: 'workspace_file', sessionId: 'trouble', path: 'notes/old.md', notKept: { code: 'ENOENT' } },
    ]),
];

export function WhatCameBackSpecimen() {
    return <ScrollView style={styles.page} contentContainerStyle={styles.content}>
        {REPORTS.map(update => <AppSessionTranscriptSourceProvider key={update.workerId} sessionId="lead" serverId="specimen">
            <View><WorkerUpdateCard update={update} serverId="specimen" at={Date.now() - 3 * 60_000} /></View>
        </AppSessionTranscriptSourceProvider>)}
    </ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, backgroundColor: theme.colors.background.canvas },
    content: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: theme.space.s16, gap: theme.space.s16 },
}));
