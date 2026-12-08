import { createHomeAdministrationRead } from '@/sync/engine/home/governance/homeAdministrationReads';
import { readHomePlansEditor } from '@/sync/ops/home/homePlansEditorOperations';

/**
 * A Home's plan limits as its owner edits them: the catalog's defaults, the limits live now, which of them the Home
 * overrides and a change waiting for its date. Kept through a failed read, so the Plans page shows the limits it last
 * read and says how old they are, and read again on a Home administration change, like the Home's other reads.
 */
export const homePlansEditorRead = createHomeAdministrationRead(({ scope, signal }) => readHomePlansEditor({ scope, signal }));
