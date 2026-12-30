import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** For documents built without the App (a public page, an exported copy); the App says it in the viewer's language. */
export const SESSION_WORK_OUTSIDE_SESSION_MESSAGE = 'This page follows live work. You can see it only in its session.';

export const PluginUiSessionWorkReadReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  hostRead: z.literal('session.work.get'),
  input: z.strictObject({}),
}));

/** Whether a page's declared Resources ask to follow the Session's Work. */
export const declaresSessionWork = (resources: readonly unknown[] | undefined): boolean =>
  resources?.some(reference => PluginUiSessionWorkReadReferenceV1Schema.safeParse(reference).success) === true;
