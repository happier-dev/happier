# Server migration consolidation

This release tool consolidates the unreleased server migration chain on top of a
released 0.2 baseline, `server-v0.2.29`. Generate the set again whenever the
candidate gains a migration; never edit the output. Run it against disposable
databases. The folder names must sort after the newest released migration.

1. Extract the released baseline and the candidate `apps/server/prisma`
   trees from Git. Use the candidate revision immediately before consolidation
   for the single-migration inputs. Add any newer database changes to that
   input tree before regenerating. The consolidated tree is the output.
2. Run `python3 inventory.py <candidate-prisma> <baseline-prisma> <inventory>`.
3. Generate all three sets from the repository root with this command. Set
   `config_dir` to the directory containing `config-sqlite.json`,
   `config-postgres.json`, and `config-mysql.json` for the same inventory and disposable database instances.

   ```sh
   (set -e; for provider in sqlite postgres mysql; do
     python3 scripts/release/server-migration-consolidation/consolidate.py "$provider" "$config_dir/config-$provider.json"
   done)
   ```

   The script's module docstring describes the config. Use the absolute path to
   the sibling `deploy.mjs` for `deploy_mjs`. The two application trees in the
   config use the original and consolidated names for the migration boundaries.
   The first folder starts with `released-rows/<provider>.sql`. It converts the
   released rows that 0.3 does not take and refuses, before any change, the ones
   0.2 cannot make. Add new cases there, not as a check inside a later step.
4. Review the folders and strict comparison report under the configured job
   directory. PGlite replays the generated PostgreSQL folders.
   Generated single-schema PostgreSQL DDL follows the deployment search path.

The regression tests run with `python3 scripts/release/server-migration-consolidation/test_consolidate.py`
from the repository root after installing the workspace dependencies. The SQLite
case uses the server source loader and Node's SQLite runtime.

## Databases that already ran the single migrations

The first consolidated folder fails on such a database. SQLite and PostgreSQL
leave the database unchanged. Run
`python3 reconcile.py <config.json> <stack> <sqlite|postgres> <source> <copy|live>`
before it starts a build that carries them. The step deploys the remaining
single migrations, removes the old Voice lease trigger, adds one PostgreSQL
index the single migrations left out, compares the schema with a new
consolidated database, and adds the consolidated names to the migration ledger.
It stops without a change to the ledger when the schema differs. It deletes no data. `copy` works on a
private copy; `live` takes a backup first and needs the writers stopped.
