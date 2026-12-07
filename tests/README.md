# Tests

| Suite | Command | Needs |
| --- | --- | --- |
| Unit | `npm test` | nothing |
| Integration | `npm run test:integration` | a MySQL or MariaDB server |
| Browser | `npm run test:e2e` | the integration environment (see below) |

All of them run in CI on every push (`.github/workflows/ci.yml`).

## Unit tests (`tests/unit`)

Pure logic, no database or server: billing rules, token checks, HTML
escaping, file-type checks, error masking and similar. They run in seconds:

    npm test
    npm run test:watch      # re-run on save

## Integration tests (`tests/integration`)

Real HTTP requests against the app in multi-tenant mode, with its own
throw-away environment that never touches development data:

- control database `saas_control_test`, workspace databases `ttest_*`
- workspaces `alpha.localhost` and `beta.localhost`, platform console on
  `platform.localhost`, signup on `app.localhost` (all resolved through the
  Host header, so no DNS or hosts-file setup is needed)
- server on port 3100 with its build in `.next-test`, so your own dev server
  on port 3000 can keep running
- files in the system temp folder (`crm-integration-files`)
- external services (Meta, Pusher, email, Sentry, Blob) blanked, even if
  your `.env` has real keys

Run everything (rebuilds the environment, starts the server, runs the tests,
stops the server):

    npm run test:integration

Options:

    npm run test:integration -- --no-prepare          # keep the existing test databases
    npm run test:integration -- -- privacy            # only files matching "privacy"
    npm run test:integration -- --build               # production build + next start (as CI)
    npm run test:integration -- --server=none         # a server is already running on 3100

Environment variables:

- `TEST_MYSQL_URL`: server-level URL of a user that may create and drop
  databases. Default `mysql://root@127.0.0.1:3306` (local XAMPP).
- `TEST_REDIS_URL`: a Redis instance for the test server. Default: none, so
  in-process rate limits are used.
- `TEST_PORT`: default 3100.

`npm run test:prepare` rebuilds only the environment. It drops
`saas_control_test` and every `ttest_*` database, and nothing else.

The server log is in `.next-test/server.log`.

### Writing a test

Use `tests/integration/helpers.ts`:

- `signIn(ALPHA)` returns a signed-in client for the alpha workspace.
- `new Client(host)` is an anonymous client.
- `sql(...)` and `sqlValue(...)` query the test databases directly. Always
  qualify table names, e.g. `` `${ALPHA.db}`.crm_forum_leads ``.
- `createLead(...)`, `platformSignIn()` and `uniqueTag()` cover common setup.

Tests in one file run in order and may build on each other. Files run one
after another. Keep tests re-runnable with `--no-prepare`: use `uniqueTag()`
in names, and undo settings changes in `afterAll`.
