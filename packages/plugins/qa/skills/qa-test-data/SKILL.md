---
name: qa-test-data
description: Write a project script that fills the app's database with the test data someone describes, for QA tests and suites.
---

The request says what the app should have, for example "3 accounts, 40 transactions from last month, an overdue split, an admin and a viewer". It may also name the script. Turn it into one project script that a test run can start on an empty database that already has the current schema.

**Read first.** Find the schema, the migrations and any script that already fills or resets data. Follow the project's own language, database client, factories and script names. Extend an existing script when it already does most of the work.

**Write the script.**

- Take the database address from the same environment variable the app uses. Never write an address, password or key into a file.
- Give the same rows on every run: fixed names, amounts and ids. Where ids are free text, start them with `qa-` so they never meet a real row. When the request speaks of "last month" or "overdue", count from the day of the run so it stays true. Work out and write each date in the same time zone, or the first of a month turns into the last day of the month before.
- Make a second run safe: insert your fixed rows, and update them when they are already there. It ends with the same rows, not with twice as many.
- Never delete, truncate or drop anything, also not "old test rows". Somebody may start the script on the wrong database one day.
- Leave the schema to the project's own migrations. When a table is missing, stop with an error that says so.
- Keep it short and plain. Write the rows down where you can, and use a loop only for the many similar ones.
- Invent every person, email and amount. Don't copy real data, also not from another database you can reach. Use `example.com` addresses.
- Print one line at the end that says what is there now, and exit with an error when a row could not be written.

**Declare it.** A test run starts a script by its name. Use the name from the request, otherwise `db:seed-qa`. If the project uses `package.json` scripts, add it there and point to it from `.happier/project.json`. Keep everything that is already in both files:

```json
{
  "version": 1,
  "scripts": {
    "db:seed-qa": {
      "source": { "kind": "native", "tool": "package_script", "file": "package.json", "target": "db:seed-qa" }
    }
  }
}
```

For any other project, use `"source": { "kind": "command", "command": "..." }` with the command as typed in the project folder.

**Try it.** Run it twice on a fresh local test database: one the project starts for tests, or a new one of your own in a temporary folder, set up with the project's migrations. Afterwards remove only the one you made. After each run, check the rows against every part of the request: how many, which roles, and that each date really lies where it was asked for. Never try it on a database that holds somebody's work. If no local test database can be started, say that the script has not run yet.

**Hand it over.** Leave the changed files in the working folder. Don't stage, commit, push or open a pull request: the person reviews the changes and chooses that. End with the script's name, the files you changed, what the data contains, whether both runs worked, and one check that shows the data is ready, such as "3 accounts exist".
