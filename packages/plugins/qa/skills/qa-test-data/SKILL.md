---
name: qa-test-data
description: Write a project script that fills the app's database with the test data someone describes, for QA tests and suites.
---

The request says what the app should have, for example "3 accounts, 40 transactions from last month, an overdue split, an admin and a viewer". It may also name the script. Turn it into one project script that a test run can start on an empty database that already has the current schema.

**Read first.** Find the schema, the migrations and any script that already fills or resets data. Follow the project's own language, database client, factories and script names. Extend an existing script when it already does most of the work.

**Write the script.**

- Take the database address from the same environment variable the app uses. Never write an address, password or key into a file.
- Give the same rows on every run: fixed ids, names and amounts. When the request speaks of "last month" or "overdue", count from the day of the run so it stays true.
- Make a second run safe. It ends with the same rows, not with twice as many.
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

**Try it.** Run it twice on a fresh local test database, one you started for this or one the project starts for tests. Count the rows after each run. Never try it on a database that holds somebody's work. If no local test database can be started, say that the script has not run yet.

**Hand it over.** Leave the changed files in the working folder. Don't stage, commit, push or open a pull request: the person reviews the changes and chooses that. End with the script's name, the files you changed, what the data contains, whether both runs worked, and one check that shows the data is ready, such as "3 accounts exist".
