import type { DesignRepoRef, DesignRepoSaveBasis } from '../../actions/designRepoContracts.js';
import { DesignIcon } from './designIcons.js';
import { say } from '../designText.js';

/** A repo-backed Work's checkout as Studio shows it (lab `design-studio-v2-1204` 7 · Repo-backed). */
export type DesignCheckoutChrome = Readonly<{
  ref: DesignRepoRef;
  basis: DesignRepoSaveBasis;
  status: 'saved' | 'saving' | 'unsaved';
  /** The save owner's acknowledged revision of the last write; absent, the opened manifest's. */
  revision?: string;
  /** The Project this checkout belongs to, when known. Ids are never shown. */
  projectName?: string;
  /** The name of the Machine with the checkout, when known. */
  machineName?: string;
  onOpenFile?: () => void;
}>;

/** The Work's folder: the directory holding its manifest (`<folder>/work.json`). */
const folderOf = (path: string) => { const parts = path.split('/').filter(Boolean); return parts.at(-2) ?? parts.at(-1) ?? path; };

/** The phone title's second line: the Project, then the design's folder. */
export function designCheckoutLine(checkout: DesignCheckoutChrome): string {
  const folder = folderOf(checkout.ref.path);
  return checkout.projectName ? `${checkout.projectName} · ${folder}` : folder;
}

function describeCheckout(checkout: DesignCheckoutChrome): string {
  const where = checkout.projectName ? `${checkout.projectName}, ${checkout.ref.path}` : checkout.ref.path;
  return checkout.machineName ? say('plugins.design.ui.on', '{where}, on {machineName}', { where, machineName: checkout.machineName }) : where;
}

/** The band's badge beside the title: which repository folder this Work is. */
export function DesignCheckoutIdentity({ checkout, machineOnly }: { checkout: DesignCheckoutChrome; machineOnly?: boolean }) {
  const description = describeCheckout(checkout);
  return <span className="dce-checkout-identity" role="note" aria-label={say('plugins.design.ui.inRepository', 'In repository: {description}', { description })} title={description}>
    <DesignIcon name="repo" size={14} />
    {!machineOnly && checkout.projectName ? <b>{checkout.projectName}</b> : null}
    {!machineOnly ? <code>/{folderOf(checkout.ref.path)}</code> : null}
    {checkout.machineName ? <span>{checkout.machineName}</span> : null}
  </span>;
}

/** Save state and revision come from the editor's acknowledged checkout basis, never Git or the manifest alone. */
export function DesignCheckoutStatus({ checkout }: { checkout: DesignCheckoutChrome }) {
  const files = [...Object.entries(checkout.basis.files), ...Object.entries(checkout.basis.systemFiles ?? {})]
    .map(([file, hash]) => `${file}: ${hash ?? 'absent'}`).join('\n');
  const label = checkout.status === 'saving' ? say('plugins.design.ui.saving', 'Saving…') : checkout.status === 'unsaved' ? say('plugins.design.ui.notSaved', 'Not saved') : say('plugins.design.ui.saved', 'Saved');
  return <span className="dce-checkout-status" data-state={checkout.status} role="status"
    title={`Manifest ${checkout.basis.manifestHash}${files ? `\n${files}` : ''}`}>
    {checkout.status === 'saving' ? null : <DesignIcon name={checkout.status === 'unsaved' ? 'warn' : 'check'} size={13} />}
    {label}{checkout.status === 'saved' ? <span className="dce-checkout-revision"> · <code>{(checkout.revision ?? checkout.basis.manifestHash).slice(0, 7)}</code></span> : null}
  </span>;
}

export function DesignCheckoutFile({ checkout, className = 'dce-ib' }: { checkout: DesignCheckoutChrome; className?: string }) {
  if (!checkout.onOpenFile) return null;
  const label = say('plugins.design.ui.openFile2', 'Open file · {path}', { path: checkout.ref.path });
  return <button type="button" className={className} aria-label={say('plugins.design.ui.openFile', 'Open file')} title={label} onClick={checkout.onOpenFile}>
    <DesignIcon name="file" />
  </button>;
}
