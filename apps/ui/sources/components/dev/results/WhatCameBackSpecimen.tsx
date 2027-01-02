import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ReturnedCheckV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import type { WorkerDeliverableReferenceV1, WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { ResultChecks } from '@/components/results/ResultChecks';
import { WorkerUpdateCard } from '@/components/sessions/work/WorkerUpdateCard';

const report = (workerId: string, headline: string, result: string, deliverables: WorkerDeliverableReferenceV1[]): WorkerUpdateV1 => ({
    v: 1, workerKind: 'session', workerId, ownerState: 'published', wake: 'published', headline, result, deliverables, canInspect: true,
    engine: { agentId: 'claude', modelId: 'claude-opus-5-6' }, transcriptPointer: { kind: 'session', sessionId: workerId },
});
const page: WorkerDeliverableReferenceV1 = { kind: 'artifact', artifactId: 'sale', bodyVersion: 1, title: 'Sale page', mime: 'text/html', sourcePath: 'site/sale/index.html' };

const checkedPage = (bodyVersion: number, checks: ReturnedCheckV1[]): WorkerDeliverableReferenceV1 => ({ ...page, bodyVersion, checks });
const EVERY_CHECK: ReturnedCheckV1[] = [
    { name: 'Opened on a phone and on a computer', outcome: 'passed' }, { name: 'Every link on the page opens', outcome: 'passed' },
    { name: 'Says 20%, 14 to 21 March, for everybody', outcome: 'passed' },
];
const FIRST_CHECKS: ReturnedCheckV1[] = [{ name: 'Opened on a computer', outcome: 'passed' }, { name: '2 links didn’t open yet', outcome: 'failed' }];
const LONG_CHECKS: ReturnedCheckV1[] = [
    { name: 'All twelve product prices, with and without the spring discount, match the price list from the first of March to the cent', outcome: 'passed' },
    { name: 'Printed on A4 paper', outcome: 'skipped' },
];
const LEFT_OUT: ReturnedCheckV1[] = [{ name: 'Sent to a real address', outcome: 'skipped' }, { name: 'Printed on A4 paper', outcome: 'skipped' }];

const REPORTS: readonly WorkerUpdateV1[] = [
    report('one', 'Spring sale page', 'The sale page is ready, with all twelve products and the new prices.', [page]),
    report('checked', 'Spring sale', 'Everything for the spring sale is ready. All four say 20% off, 14 to 21 March, for everybody.', [
        checkedPage(3, [{ name: 'Works on phone and computer', outcome: 'passed' }]),
        { kind: 'artifact', artifactId: 'email', bodyVersion: 2, title: 'Email to customers', mime: 'text/markdown', checks: [{ name: 'Matches the page', outcome: 'passed' }, { name: 'Links work', outcome: 'passed' }] },
        { kind: 'artifact', artifactId: 'help', bodyVersion: 1, title: 'Help article', mime: 'text/markdown', checks: FIRST_CHECKS },
        { kind: 'artifact', artifactId: 'prices', bodyVersion: 1, title: 'Spring prices', mime: 'text/plain', sourcePath: 'out/spring-prices.csv', checks: LONG_CHECKS },
        { kind: 'artifact', artifactId: 'pictures', bodyVersion: 1, title: '12 pictures for social media', mime: 'image/png' },
    ]),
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
    { v: 1, workerKind: 'execution_run', workerId: 'ended', ownerState: 'failed', wake: 'needs_you', headline: 'Check the delivery prices', canInspect: true,
        engine: { agentId: 'opencode' }, runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 0,
            code: 'agent_process_exit', source: 'agent_process_exit', agentId: 'opencode' } },
];

export function WhatCameBackSpecimen() {
    return <ScrollView style={styles.page} contentContainerStyle={styles.content}>
        {REPORTS.map(update => <AppSessionTranscriptSourceProvider key={update.workerId} sessionId="lead" serverId="specimen">
            <View><WorkerUpdateCard update={update} serverId="specimen" at={Date.now() - 3 * 60_000} /></View>
        </AppSessionTranscriptSourceProvider>)}
        {[EVERY_CHECK, FIRST_CHECKS, LONG_CHECKS].map((items, index) => <ResultChecks key={index} bodyVersion={3 - index} serverId="specimen"
            checks={{ by: index === 2 ? { kind: 'person', accountId: 'nora' } : { kind: 'agent', accountId: 'nora' }, at: 0, items }} />)}
        <ResultChecks checks={{ by: { kind: 'agent', accountId: 'nora' }, at: 0, items: LEFT_OUT }} bodyVersion={2} cameBack serverId="specimen" />
        <ResultChecks checks={undefined} bodyVersion={4} cameBack serverId="specimen" />
    </ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, backgroundColor: theme.colors.background.canvas },
    content: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: theme.space.s16, gap: theme.space.s16 },
}));
