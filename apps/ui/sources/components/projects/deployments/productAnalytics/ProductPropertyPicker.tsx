import * as React from 'react';
import { View } from 'react-native';
import type { useCollectionConditionEditorLabels } from '@happier-dev/plugin-ui/components';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { telemetryCaptureFailure } from '../telemetryCaptureReads';
import type { ProductPropertySelection } from './productAnalyticsModel';
import type { ReadProductChoicePage, ReadProductPropertyChoices } from './productAnalyticsReads';

type Page = Awaited<ReturnType<ReadProductChoicePage>>;

export function useProductChoicePages(
  read: ReadProductChoicePage | undefined,
  selection?: object,
  key: string | null = null,
) {
  // Keep the open picker's page offsets tied to the same snapshot between pushes.
  const [request, setRequest] = React.useState({ read, selection, key, offset: 0 });
  if (request.selection !== selection || request.key !== key || Boolean(request.read) !== Boolean(read)) {
    setRequest({ read, selection, key, offset: 0 });
  }
  const [page, setPage] = React.useState<(Page & {
    request: typeof request;
    failure: string | null;
  }) | null>(null);
  const current = page && page.request.selection === selection && page.request.key === key ? page : null;
  const pending = read !== undefined && current?.request !== request;
  const nextOffset = current?.nextOffset;
  React.useEffect(() => {
    if (!request.read) return;
    const controller = new AbortController();
    request.read(request.offset, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setPage(previous => ({
        ...result,
        request,
        failure: null,
        choices: request.offset && previous ? [...previous.choices, ...result.choices] : result.choices,
      }));
    }, error => {
      if (controller.signal.aborted) return;
      setPage(previous => ({
        request,
        failure: telemetryCaptureFailure(error).code,
        choices: request.offset && previous ? previous.choices : [],
        nextOffset: request.offset,
      }));
    });
    return () => controller.abort();
  }, [request]);
  return {
    choices: current?.choices,
    pending,
    failure: current?.failure,
    retry: () => setRequest({ ...request }),
    loadMore: nextOffset == null ? undefined : () => setRequest({ ...request, offset: nextOffset }),
  };
}

export function ProductChoicePageAction({ pending, failure, retry, loadMore }: ReturnType<typeof useProductChoicePages>) {
  if (failure && !pending) {
    return <SurfaceStateCard kind="unavailable" size="line" title={t('deploymentTelemetry.product.unavailable')}
      diagnosticCode={failure} action={{ label: t('common.retry'), onPress: retry }} />;
  }
  return loadMore ? (
    <TextLinkButton label={pending ? t('common.loading') : t('common.loadMore')} disabled={pending} onPress={loadMore} />
  ) : null;
}

export function ProductPropertyPicker(props: Readonly<{
  read: ReadProductPropertyChoices;
  selection?: object;
  active: ProductPropertySelection | null;
  label: string;
  labels: Pick<ReturnType<typeof useCollectionConditionEditorLabels>, 'valueSearch' | 'noValues' | 'loadingValues'>;
  onSelect: (selection: ProductPropertySelection) => void;
  close: () => void;
  maxHeight?: number;
  testID: string;
}>) {
  const { active, read, labels, label, selection } = props;
  const [key, setKey] = React.useState<string | null>(null);
  const pages = useProductChoicePages((offset, signal) => read(key, offset, signal), selection, key);
  const choices = pages.choices ?? [];
  const step = (id: string, title: string, options: Page['choices']): SelectionListStep => ({
    id,
    title,
    inputPlaceholder: labels.valueSearch(title),
    emptyStateLabel: pages.pending ? labels.loadingValues : pages.failure ? '' : labels.noValues(title),
    sections: [{ kind: 'static', id, options }],
  });
  const root = step('properties', label, key === null ? choices : []);
  const values = key === null ? null : step('values', key, choices);
  return (
    <View>
      <SelectionList
        rootStep={root}
        syncActiveStep={values}
        onActiveStepChange={(step) => { if (step.id === root.id) setKey(null); }}
        selectedOptionId={active === null ? null : key === null ? active.key : active.key === key ? JSON.stringify(active.value) : null}
        onSelect={(id) => {
          if (key === null) {
            setKey(id);
          } else {
            const selection = choices.find(choice => choice.id === id)?.selection;
            if (selection) props.onSelect(selection);
          }
        }}
        listAccessibilityLabel={key ?? label}
        onRequestClose={props.close}
        heightBehavior="content"
        maxHeight={props.maxHeight}
        testID={props.testID}
      />
      <ProductChoicePageAction {...pages} />
    </View>
  );
}
