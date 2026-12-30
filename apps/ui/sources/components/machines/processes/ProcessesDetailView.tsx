import * as React from 'react';

import { MachineTabSubHead } from '@/components/machines/page/MachineTabSubHead';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { t } from '@/text';

import { ProcessDetail, type ProcessDetailInput } from './ProcessDetail';
import { describeProcessTitle } from './processOwnerIdentity';

/**
 * Process Detail as a page body: on the page's text edge, under its own head when it has a way back. A Collection's
 * peek draws the bare detail (its host owns the inset); a pane or page passes `contained` or `onBack`.
 */
export function ProcessesDetailView({ onBack, backLabel, notice, contained, head, ...detail }: ProcessDetailInput & Readonly<{
  onBack?: () => void;
  /** Where Back returns, named (a Session's Resources); a Machine page's Processes by default. */
  backLabel?: string;
  notice?: React.ReactNode;
  /** The body stands on the page's text edge without a head of its own (a side pane, whose band names the process). */
  contained?: boolean;
  /**
   * The pushed Session Resources page's title and the facts under it, which its body stands on one edge with (lab r3
   * `tab-detail`, 390). Machine tab details use the default subhead.
   */
  head?: Readonly<{ title: string; description?: string | null; facts?: React.ReactNode }>;
}>) {
  const body = <ProcessDetail {...detail} />;
  if (!onBack && !contained) return body;
  return (
    <>
      {onBack ? (
        <MachineTabSubHead title={head?.title ?? describeProcessTitle(detail.row)} description={head?.description ?? null}
          notice={notice} placement={head ? 'page' : 'tab'}
          back={{ label: backLabel ?? t('machineProcesses.phone.back'), onPress: onBack, testID: 'machine-processes-back' }}>
          {head?.facts}
        </MachineTabSubHead>
      ) : null}
      <ItemGroup surface="none" header="none">
        <ListPresentationProvider value="page" pageInsets="contained">
          {head ? <BareSectionContent>{body}</BareSectionContent> : body}
        </ListPresentationProvider>
      </ItemGroup>
    </>
  );
}
