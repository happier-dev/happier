const TASK_ORIGIN_UTF8_DECODER = new TextDecoder();
import * as React from 'react';
import { Button, Row, Stack, Status, Text, usePluginHostApi, usePluginTranslation, usePluginUiDataClientOrNull, useSurfaceContext } from '@happier-dev/plugin-ui';
import { internalTaskAddressFromRefV1 } from '@happier-dev/plugin-sdk/protocol';
import type { TaskResourceAddressV1 } from '../../internalTasks/identity.js';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_TASK_ORIGIN_RESOURCE_LOCAL_ID_V1, TriageTaskOriginResourceResultV1Schema,
  type TriageTaskOriginErrorV1Schema } from '../../actions/taskOriginProtocol.js';
import type { TriageTaskOriginReviewV1 } from '../../actions/taskReviewProtocol.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import { isHostCancellation } from '../../hostCancellation.js';
import { diagnoseTriageMountedUiActionFailure, presentTriageMountedUiActionFailure } from '../mountedActions.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { useTriagePluralCount } from '../pluralCount.js';

type OriginError = ReturnType<typeof TriageTaskOriginErrorV1Schema.parse>;

/** Drafts and saved tasks use the same exact-entry navigation owner. */
export function TriageTaskOriginLink({ origin }: Readonly<{ origin: OriginError }>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const [failed, setFailed] = React.useState(false);
  return <Stack gap="small" align="flex-start">
    <Button variant="plain" size="small" title={text('plugins.triage.tasks.origin.label', 'From error: {title}', { title: origin.display.title })}
      onPress={async () => {
        const result = await openTriageLinkedEntry(host, origin.entryRef);
        setFailed(result.kind === 'refused');
        if (result.kind === 'refused' && result.reason === 'unavailable') await presentTriageMountedUiActionFailure(host, result.error, text);
      }} />
    {!failed ? null : <Status tone="warning" label={text('plugins.triage.tasks.origin.openFailed', 'The origin error could not be opened. Try the link again.')} />}
  </Stack>;
}

/** Review context stays reference-only in both the draft and the saved Task. */
export function TriageTaskReviewOriginLink({ origin, task }: Readonly<{ origin: TriageTaskOriginReviewV1; task?: TaskResourceAddressV1 }>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const pluralCount = useTriagePluralCount();
  return <Stack gap="small" align="flex-start">
    <Button variant="plain" size="small" title={text('plugins.triage.tasks.review.origin', 'From Review')}
      onPress={async () => {
        try { await host.openResource({ kind: 'artifact', artifactId: origin.reviewId, ...(task === undefined ? {} : { task }) }); }
        catch (error: unknown) { await presentTriageMountedUiActionFailure(host, error, text); }
      }} />
    <Text variant="meta" tone="secondary" value={pluralCount('tasks.review.findings', origin.findingIds.length, {
      one: '{count} finding · decisions stay on the Review', other: '{count} findings · decisions stay on the Review',
    })} />
  </Stack>;
}

/** One relationship read per opened task, and on explicit refresh; no provider mirror or polling. */
export function TriageTaskOrigin(props: Readonly<{ entryRef: TriageEntryRefV1; refreshGeneration?: number }>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const data = usePluginUiDataClientOrNull();
  const viewerAccountId = useSurfaceContext().accountScope?.accountId ?? '';
  const [origin, setOrigin] = React.useState<OriginError | null>(null);
  const [reviewOrigin, setReviewOrigin] = React.useState<Readonly<{ origin: TriageTaskOriginReviewV1; task: TaskResourceAddressV1 | null }> | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [retry, setRetry] = React.useState(0);
  const pressedRetry = React.useRef(false);
  const key = triageEntryRowKey(props.entryRef);
  const reportReadFailure = React.useEffectEvent(async (error: unknown, pressed: boolean) => {
    if (pressed) await presentTriageMountedUiActionFailure(host, error, text);
    else diagnoseTriageMountedUiActionFailure(host, error);
  });
  React.useEffect(() => {
    const pressed = pressedRetry.current;
    pressedRetry.current = false;
    const controller = new AbortController();
    setOrigin(null);
    setReviewOrigin(null);
    setFailed(false);
    const input = { v: 1, entryRef: props.entryRef };
    void host.readResource(TRIAGE_TASK_ORIGIN_RESOURCE_LOCAL_ID_V1, { input, signal: controller.signal })
      .then(content => TriageTaskOriginResourceResultV1Schema.parse(JSON.parse(TASK_ORIGIN_UTF8_DECODER.decode(content.bytes))))
      .then(({ originError, originReview }) => {
        if (!controller.signal.aborted) { setOrigin(originError); setReviewOrigin(originReview === null ? null : { origin: originReview, task: internalTaskAddressFromRefV1(input.entryRef, viewerAccountId) }); }
      })
      .catch(async (error: unknown) => {
        if (isHostCancellation(error, controller.signal)) return;
        setFailed(true);
        await reportReadFailure(error, pressed);
      });
    return () => controller.abort();
  }, [host, key, props.refreshGeneration, retry, viewerAccountId]);
  // A read lost with the connection is asked again when the Home answers: the Account's Tasks then change without naming one.
  React.useEffect(() => {
    if (!failed || data === null) return;
    const controller = new AbortController();
    void data.watchAccountData({ kind: 'internalTasks' }, change => {
      if (change === undefined && !controller.signal.aborted) setRetry(value => value + 1);
    }, { signal: controller.signal }).then(watch => { if (controller.signal.aborted) watch.dispose(); }, () => undefined);
    return () => controller.abort();
  }, [data, failed]);
  // Whether it came from an error or a Review is what couldn't be read, so this names neither.
  if (failed) return <Row align="center" wrap>
    <Text variant="meta" tone="secondary" value={text('plugins.triage.tasks.origin.readFailed', 'Couldn’t read where this came from.')} />
    <Button variant="plain" size="small" title={text('plugins.triage.tasks.origin.retry', 'Try again')} onPress={() => {
      pressedRetry.current = true;
      setRetry(value => value + 1);
    }} />
  </Row>;
  if (origin === null && reviewOrigin === null) return null;
  return <Stack gap="small" align="flex-start">
    {origin === null ? null : <TriageTaskOriginLink origin={origin} />}
    {reviewOrigin === null ? null : <TriageTaskReviewOriginLink origin={reviewOrigin.origin} {...(reviewOrigin.task === null ? {} : { task: reviewOrigin.task })} />}
  </Stack>;
}
