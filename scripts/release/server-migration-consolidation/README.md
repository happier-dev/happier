# Server migration consolidation

This release tool consolidates the unreleased server migration chain on top of a
released 0.2 baseline. Run it against disposable databases. The release step's
QA reconciliation uses its own backup and deployment procedure.

1. Extract the baseline and candidate `apps/server/prisma` trees from Git.
2. Run `python3 inventory.py <candidate-prisma> <baseline-prisma> <inventory>`.
3. Run `python3 consolidate.py <postgres|sqlite|mysql> <config.json>`. The
   script's module docstring describes the config. Use the absolute path to the
   sibling `deploy.mjs` for `deploy_mjs`. The two application trees in the
   config use the original and consolidated names for the migration boundaries.
4. Review the folders and strict comparison report under the configured job
   directory. PGlite replays the generated PostgreSQL folders.
   Generated single-schema PostgreSQL DDL follows the deployment search path.

The regression tests run with `python3 scripts/release/server-migration-consolidation/test_consolidate.py`
from the repository root after installing the workspace dependencies. The SQLite
case uses the server source loader and Node's SQLite runtime.
