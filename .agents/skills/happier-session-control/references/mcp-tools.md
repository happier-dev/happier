## Happier's tools

Every tool runs a Happier Action. Most tool names use the Action id with underscores: `session.message.send` is `session_message_send`. Call it directly when you have it. Otherwise find it with `action_spec_search`, read its fields with `action_spec_get` and run it with `action_execute` (`actionId` and `input`). Read the fields before you use an Action the first time; don't invent any. `action_options_resolve` lists the valid values of a field, for example computers, folders and Agents.

| To do this | Action |
|---|---|
| Find a Session | `session.list` |
| Read its state and pending requests | `session.status.get` (`session_status_get`) |
| Show the person what one Session is waiting for, as a card | `session.status.get` (`session_request_show`) |
| Read what was said | `session.transcript.get` |
| Send a message and get the answer | `session.message.send` with `reply: "wait"` and `timeoutSeconds` |
| Wait without sending | `session.wait.idle` |
| Start a Session | `session.spawn_new`, after `machines.list` and `projects.list` when you need a computer or folder |
| Answer a question | `session.user_action.answer` |
| Respond to a native permission request | `session.permission.respond` via `action_execute` |
| Stop a Session, only when asked | `session.stop` |
| Give an Agent one bounded job and get its result | `execution.run.start`, then `execution.run.wait` |
| See what waits for approval | `approval.request.list` |

`session.message.send` with `reply: "none"` only delivers the message. For a longer job wait in several calls of about a minute, and tell the person that it still runs.

**When a call is refused**
- `approval_required`: Happier asked the person. Tell them to decide in Happier, in the Inbox. You can't approve it, and the same call again would only ask twice. Look at it later with `approval.request.get`.
- `present_user_required`: only the person can do this, in the Happier app.
- `credential_scope_denied`: this connection may not use the Action. The person can change that in Happier under Settings, API tokens.
- `e2ee_machine_required` or `client_required`: the content is encrypted. The answer says what is missing: the person's permission, or one of their own computers online.
- `retryWith: "machineId"`: choose a computer with `machines.list` and pass its id as `machineId`.
- `action_outcome_unknown`: it may have happened. Look before you try again.
