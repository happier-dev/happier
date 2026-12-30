# Projects and Tasks Plugin Example

This maintained, public-only package demonstrates an Account Collection surface:
the cold manifest declares `projects`, `tasks`, and the bounded
`tasks.openByProject` UI query. The React Native surface consumes the mounted
Data client through `@happier-dev/plugin-ui/data`; its declarative fallback
binds that same admitted query through the host Collection List.

It is not an ordinary authoring template. Start a new plugin with
`hdev plugins create` and declare ordinary contributions through
`definePlugin(...)`; the canonical author build projects its cold manifest.

Current 0.3 development tooling can inspect a Collection's static declaration
through the public Collections entrypoint, using the same definition as the UI:

```ts
import { projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import { Tasks } from './src/collections.js';

const declaration = projectPluginAccountCollectionDeclaration('tasks', Tasks);
```

This projects schema and migration identities without migration callbacks;
the manifest parser continues to validate the resulting declaration.

The surface asks for an existing Project ID, opens each displayed row to read
its private title, and rereads a Task before marking it complete with that row's
current revision. Its public virtualized List keeps a last-known-good page visible with
error feedback when a refresh fails. Query paging, Account-change invalidation,
cancellation, freshness, and Account lifetime remain owned by the host Data
service.

When the native renderer is unavailable, the declarative fallback displays the
open tasks for its bounded `project-a` binding. It shows task IDs, due times, and
statuses from the query. The host Collection List owns its accessible loading, empty, and retryable
last-known-good error states without a daemon tunnel or a second query path.

The `./happier-plugin-ui/projects-tasks-native` export points to `./ui/panel.tsx`.
The SDK compiles it once as a universal CommonJS artifact and supplies the
configuration. There is no package-root bundler config or checked-in artifact. This source
package does not by itself prove empty-workspace installation,
daemon-offline behavior, or device rendering; those are separate loaded-runtime
validation gates on the existing development stack.
