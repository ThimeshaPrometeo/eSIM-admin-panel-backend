# eSIM admin panel backend

JSON API for the multi-tenant eSIM management platform: NestJS 11, Prisma 7, MySQL 8.0, one database per
tenant plus a platform database. Read [docs/CONVENTIONS.md](docs/CONVENTIONS.md) and
[docs/decisions.md](docs/decisions.md) first; requirements are in [BUILD_SPEC.md](BUILD_SPEC.md). New here? Start with
[docs/GETTING_STARTED.md](docs/GETTING_STARTED.md).

## Local setup (development runs fully locally, D89)

Needs Node.js 24+ and Docker.

```bash
npm install
cp .env.example .env                  # fill in JWT_SECRET, ENCRYPTION_KEY, SEED_*, YESIM_TOKEN (11 settings in all)
cp .env.scripts.example .env.scripts  # provisioner account: read only by the scripts, never by the API
npm run db:up                         # MySQL 8.0 in Docker (UTC, triggers allowed)
npm run db:setup                      # platform DB + migrations + permission catalogue + tenant 1
npm run start:dev                     # API on PORT (default 4000), base path /api/v1
```

`db:setup` uses `SEED_ADMIN_PASSWORD` for the first admin, or prints a one-time password; either must be changed at
the first login. Generate each secret with `openssl rand -base64 32`. Every other setting has a code default:
[docs/configuration.md](docs/configuration.md).

Yesim test account credentials go only in the local `.env` (D91), and calls to Yesim work only from the office network (D100). The
read-only check is `npm run yesim:smoke`; `npm run tenant:supplier -- --tenant 1 --from-env` stores the connection
(writes stay off, D92). Only `YESIM_URL` and `YESIM_TOKEN` are typed; the rest is discovered (D98).

## Tests

```bash
npm run db:up
npm test               # unit, MySQL verification (db) and end-to-end suites, one at a time
npm run test:unit      # no database needed
```

The db and e2e suites create and drop their own `esimverify_*` / `esimtest_*` databases on the local MySQL.
No test ever calls Yesim.

## Operations

| Command | Does |
|---|---|
| `npm run migrate:platform` | Platform database migrations |
| `npm run permissions:sync` | Writes the permission catalogue (deploy step) |
| `npm run migrate:tenants [-- --tenant N] [--dry-run]` | Tenant migrations: pre-flight, then one tenant at a time, stops at the first failure |
| `npm run tenant:provision -- --slug ... --name ... --currency EUR --admin-username ... --admin-email ...` | New tenant (`--resume N`, `--abort N`) |
| `npm run ops:reset-mfa -- --tenant N --user U --reason "..."` | Only-admin 2FA lockout (D61) |

Deploy order: `migrate:platform` -> `permissions:sync` -> `migrate:tenants` -> new code.
