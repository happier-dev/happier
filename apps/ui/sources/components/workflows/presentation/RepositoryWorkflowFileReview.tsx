import * as React from 'react';
import type { WorkflowRepositoryDefinitionGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { t } from '@/text';

/** The Workflow files a person's yes covers: which file, whether it is approved, and exactly what it says. */
export function RepositoryWorkflowFileReview(props: Readonly<{
  files: readonly Pick<WorkflowRepositoryDefinitionGetResultV1, 'workflow' | 'path' | 'consent' | 'yaml'>[];
  /** The surface around it already names what this is. */
  untitled?: boolean;
}>): React.ReactElement {
  const waiting = props.files.filter(file => file.consent !== 'trusted').length;
  return <ItemGroup {...(props.untitled ? { header: 'none' as const } : { title: t('workflows.destination.repository.title'),
    footer: waiting === 0 ? undefined
      : t(waiting === 1 ? 'workflows.destination.repository.approveFileNote' : 'workflows.destination.repository.approveFilesNote') })}>
    {props.files.map(file => <React.Fragment key={file.workflow}>
      <Item title={file.path} subtitle={t(`workflows.destination.repository.${file.consent}`)} />
      <SectionContentRow continuesRow>
        <CodeBlockView code={file.yaml} language="yaml" wrap showCopyButton />
      </SectionContentRow>
    </React.Fragment>)}
  </ItemGroup>;
}
