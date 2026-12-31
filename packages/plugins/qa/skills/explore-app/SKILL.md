---
name: explore-app
description: Explore a prepared app and report each distinct feature as you finish it.
---

Explore the running app with the assigned targets, roles, and the person's brief. Follow the Try it approval rules. Keep the checkout read-only. Keep credentials, private fields, and sensitive screens out of the report and its suggested pictures.

As soon as you finish a distinct feature, call `session.update.post` on your own Session. Send a short `summary` and one `appFeature`:

- `page` has a stable lower-case hyphenated `name`, a `title`, the steps in `way`, what you observed in `worksWhen`, and `tests: []`. Use the same name to correct a feature you already posted.
- Give `evidence: { requestId, targetId }` from a successful action on the feature. Use the same name as `scenarioId` in your final Try it report and include the actual request IDs in its steps.
- If you have a safe cover, include `picture: { kind: "request", requestId, crop: { x, y, width, height } }` in source-frame pixels with a 16:10 crop. Leave it out if you cannot show a safe moment.
- If you cannot reach a feature, send its name and title, `way: []`, `tests: []`, and a concrete `notReached` reason, with any known evidence. Do not claim a result or supply a picture.

Finish with the normal Try it report so Happier can resolve the posted request IDs to their recorded steps.
