import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { useDeviceType } from '@/utils/platform/responsive';
import { getStorage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { WorkflowRunContent, type WorkflowRunDetailView } from '@/components/workflows/run/WorkflowRunContent';

type SuiteInput = Parameters<typeof createWorkflowSuiteRunFixture>[0];

const TEN = ['Sign up', 'Sign in', 'Search', 'Product page', 'Checkout', 'Order history', 'Profile', 'Address book', 'Gift cards', 'Sign out'];

const SCENES = {
    mixed: { state: 'failed', errorCode: 'workflow_tests_failed', tests: [
        { id: 'search', name: 'Search', outcome: 'passed', seconds: 14 },
        { id: 'profile', name: 'Profile', outcome: 'not_set_up', stop: { code: 'command_failed', stderr: 'seed: connect ECONNREFUSED 127.0.0.1:5432' }, seconds: 3 },
        { id: 'checkout', name: 'Checkout', outcome: 'failed', stop: { code: 'browser_check_not_met', message: 'The page did not match the browser check.' }, seconds: 41 },
    ] },
    running: { state: 'running', tests: TEN.map((name, index) => ({ id: `t${index}`, name, seconds: 9 + index * 4,
        outcome: index < 3 || index === 4 ? 'passed' : index === 3 ? 'failed' : index < 7 ? 'running' : 'waiting' })) },
    passed: { state: 'succeeded', tests: TEN.slice(0, 5).map((name, index) => ({ id: `t${index}`, name, outcome: index === 3 ? 'flaky' : 'passed', seconds: 9 + index * 4 })) },
    setup: { state: 'failed', errorCode: 'workflow_not_set_up', sharedSetup: { stop: { code: 'command_failed', stderr: 'Error: port 4173 is already in use' } },
        tests: TEN.slice(0, 4).map((name, index) => ({ id: `t${index}`, name, outcome: 'not_run' })) },
    unmatched: { state: 'skipped', errorCode: 'no_matching_tests', skippedReason: 'no_matching_tests',
        selection: { request: { kind: 'changed_files', complete: true, paths: ['README.md'] }, testBlockIds: ['t0', 't1', 't2'], tests: [] },
        tests: TEN.slice(0, 3).map((name, index) => ({ id: `t${index}`, name, outcome: 'not_chosen' })) },
    cancelled: { state: 'cancelled', tests: TEN.slice(0, 6).map((name, index) => ({ id: `t${index}`, name, outcome: index < 2 ? 'passed' : 'not_run', seconds: 12 })) },
    stopped: { state: 'cancelled', tests: TEN.slice(0, 5).map((name, index) => ({ id: `t${index}`, name, seconds: 12 + index * 5,
        outcome: index < 2 ? 'passed' : index === 2 ? 'stopped' : 'not_run' })) },
    restarted: { state: 'outcome_uncertain', errorCode: 'outcome_uncertain', atEnd: { of: 'suite' }, tests: TEN.slice(0, 5).map((name, index) => ({ id: `t${index}`, name, seconds: 12 + index * 5,
        outcome: index < 2 ? 'passed' : index === 2 ? 'uncertain' : 'not_run' })) },
    pullRequest: { state: 'failed', errorCode: 'workflow_tests_failed', tests: TEN.slice(0, 4).map((name, index) => ({ id: `t${index}`, name, outcome: index === 1 ? 'failed' : 'passed', seconds: 12 + index * 5 })) },
    pullRequestNotPosted: { state: 'failed', errorCode: 'workflow_tests_failed', tests: TEN.slice(0, 4).map((name, index) => ({ id: `t${index}`, name, outcome: index === 1 ? 'failed' : 'passed', seconds: 12 + index * 5 })) },
    one: { state: 'succeeded', tests: [{ id: 'checkout', name: 'Checkout', outcome: 'passed', seconds: 41 }] },
    forty: { state: 'failed', errorCode: 'workflow_tests_failed', sharedSetup: {},
        tests: Array.from({ length: 40 }, (_, index) => ({ id: `t${index}`, name: `${TEN[index % 10]} · ${index < 10 ? 'desktop' : index < 20 ? 'phone' : index < 30 ? 'German' : 'dark'}`,
            outcome: index === 14 || index === 27 ? 'failed' : index === 31 ? 'not_set_up' : index === 8 ? 'flaky' : 'passed', seconds: 8 + (index * 7) % 50,
            ...(index === 31 ? { stop: { code: 'command_failed', stderr: 'seed: relation "customers" does not exist' } } : {}) })) },
    rows: { state: 'failed', errorCode: 'workflow_tests_failed',
        selection: { request: { kind: 'failed_in_run', runId: 'run-before' }, testBlockIds: ['pay', 'long', 'search', 'profile'], tests: [{ blockId: 'pay' }, { blockId: 'long' }] },
        tests: [
            { id: 'pay', name: 'Pay', outcome: 'failed', rows: [{ outcome: 'passed', seconds: 21 }, { outcome: 'failed', seconds: 38 }, { outcome: 'passed', seconds: 19 }] },
            { id: 'long', name: 'A returning customer changes the delivery address of an order that is already being packed and sees the new date', outcome: 'passed', seconds: 95 },
            { id: 'search', name: 'Search', outcome: 'not_chosen' },
            { id: 'profile', name: 'Profile', outcome: 'not_chosen' },
        ] },
    sizes: { state: 'failed', errorCode: 'workflow_tests_failed',
        sizes: [{ name: 'Phone', width: 412, height: 839 }, { name: 'Tablet', width: 712, height: 1138 }, { name: '900 × 700', width: 900, height: 700 }],
        tests: [
            { id: 'sign-in', name: 'Sign in', outcome: 'passed', rows: [{ outcome: 'passed', seconds: 14 }, { outcome: 'passed', seconds: 12 }, { outcome: 'passed', seconds: 11 }] },
            { id: 'checkout', name: 'Checkout', outcome: 'failed', rows: [{ outcome: 'failed', seconds: 41,
                stop: { code: 'browser_check_not_met', message: 'The page did not match the browser check.' } }, { outcome: 'passed', seconds: 33 }, { outcome: 'passed', seconds: 29 }] },
        ] },
    unanswered: { state: 'failed', errorCode: 'browser_request_unanswered', unanswered: 'Payments · POST https://api.payments.example/v1/charges',
        tests: TEN.slice(0, 3).map((name, index) => ({ id: `t${index}`, name, outcome: 'passed', seconds: 20 + index })) },
    answersGone: { state: 'failed', errorCode: 'workflow_not_set_up', tests: TEN.slice(0, 4).map((name, index) => ({ id: `t${index}`, name, seconds: 12 + index * 5,
        outcome: index === 1 ? 'not_set_up' : 'passed', ...(index === 1 ? { stop: { code: 'browser_request_rules_unsupported', message: null } } : {}) })) },
    pages: { state: 'failed', errorCode: 'workflow_tests_failed', tests: ([
        ['refused', 'Sign in', 'http://localhost:4173/sign-in', { nativeErrorCode: 'net::ERR_CONNECTION_REFUSED' }],
        ['unknown', 'Search', 'https://preview.shop.exmaple/search', { nativeErrorCode: 'net::ERR_NAME_NOT_RESOLVED' }],
        ['cut', 'Product page', 'https://preview.shop.example/products/42', { nativeErrorCode: 'net::ERR_CONNECTION_RESET' }],
        ['insecure', 'Checkout', 'https://preview.shop.example/checkout', { nativeErrorCode: 'net::ERR_CERT_AUTHORITY_INVALID' }],
        ['download', 'Order history', 'https://preview.shop.example/orders/export', { nativeErrorReason: 'navigation_download' }],
        ['slow', 'Profile', 'https://preview.shop.example/profile', { nativeErrorReason: 'navigation_timeout' }],
        ['other', 'Gift cards', 'https://preview.shop.example/gift-cards', { nativeErrorCode: 'net::ERR_TOO_MANY_REDIRECTS' }],
    ] as const).map(([id, name, url, native]) => ({ id, name, outcome: 'failed' as const, seconds: 4,
        check: { kind: 'action', id: 'check', name: 'Open the page', actionId: 'browser.navigate', input: {} } as WorkflowBlock,
        stop: { code: 'adapter_unavailable', message: 'Chromium could not load the requested website.',
            failureCause: { phase: 'browser.navigate', errorClass: 'Error' as const, errorCode: 'adapter_unavailable', httpStatus: null, ...native },
            execution: { kind: 'action' as const, localInputId: `open-${id}`, actionId: 'browser.navigate', actionRequestId: `open-${id}`,
                input: { kind: 'navigate', url } } } })) },
    locked: { state: 'failed', errorCode: 'workflow_not_set_up', tests: [{ id: 'checkout', name: 'Checkout', outcome: 'not_set_up' }] },
} satisfies Readonly<Record<string, SuiteInput>>;

export type WorkflowSuiteRunScene = keyof typeof SCENES;
export const isWorkflowSuiteRunScene = (scene: string | undefined): scene is WorkflowSuiteRunScene => scene !== undefined && scene in SCENES;

/** Dev-only: a suite's Run in each way it can end (QA lab "Nightly"), through the real Run owners. No RPC is issued. */
export function WorkflowSuiteRunSpecimen(props: Readonly<{ scene: WorkflowSuiteRunScene; initialView?: WorkflowRunDetailView }>) {
    const data = React.useMemo(() => createWorkflowSuiteRunFixture({ ...SCENES[props.scene] as SuiteInput, id: `run-suite-${props.scene}` }), [props.scene]);
    const scope = useActiveServerAccountScope(null);
    React.useLayoutEffect(() => {
        getStorage().getState().applyWorkflowRunInvocationPage({ runId: data.run.id, scope,
            invocations: data.invocations.map((index) => {
                const progress = data.progressById.get(index.id);
                return progress === undefined ? index : { ...index, opened: { index, progress, parentRevision: data.run.revision } };
            }),
            mode: 'replace', nextCursor: null, parentRevision: data.run.revision });
    }, [data, scope]);
    const [selected, setSelected] = React.useState<string | null>(null);
    const [view, setView] = React.useState<WorkflowRunDetailView>(props.initialView ?? 'flow');
    const phone = useDeviceType() === 'phone';
    const locked = props.scene === 'locked';
    return (
        // As in the signed-in App, whose wide window keeps the title and its actions on the page.
        <NavigationTitleChromeProvider showsTitle={phone}>
        <View testID="workflow-suite-run-specimen" style={styles.root}>
            <WorkflowRunContent
                active={false}
                run={data.run}
                title={locked ? null : 'Nightly'}
                machineName="MacBook Pro"
                machineReachable
                definition={locked ? null : data.definition}
                {...(locked ? { mapUnavailable: 'locked' as const } : { frozenChildren: data.frozenChildren,
                    suiteResults: { results: data.memberResults },
                    testBasis: props.scene.startsWith('pullRequest') ? { branch: null, commit: '9ae4f02', address: null, version: { branch: 'main', commit: '41c7be0' },
                        pullRequest: { title: '#128 Faster checkout', repository: 'acme/shop' },
                        ...(props.scene === 'pullRequest' ? {} : { publication: { phase: 'source' as const, code: 'sourceUnavailable' } }) } : { ...(data.selection ? { selection: data.selection } : {}), branch: 'checkout-redesign', commit: '9ae4f02', address: 'https://preview.shop.example' },
                    invocationProgressById: data.progressById })}
                invocations={data.invocations}
                invocationsLoaded
                invocationHistoryComplete
                firstFailedInvocationId={data.firstFailedInvocationId}
                firstFailedInvocationResolution="resolved"
                selectedInvocationId={selected}
                selectedInvocationProgress={selected === null ? null : data.progressById.get(selected) ?? null}
                onSelectInvocation={setSelected}
                onDeselectInvocation={() => setSelected(null)}
                view={view}
                onChangeView={setView}
                {...(props.scene.startsWith('pullRequest') ? {} : data.run.state === 'running' ? { onCancel: () => {}, onPause: () => {} } : { onRunAgain: () => {}, onRunFailedTests: () => {} })}
            />
        </View>
        </NavigationTitleChromeProvider>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
}));
