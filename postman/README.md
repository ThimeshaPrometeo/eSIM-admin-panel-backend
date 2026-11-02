# Postman

Two collections and one environment:

| File | In Postman | What it is |
|---|---|---|
| `esim-platform.openapi.json` | Collection **eSIM Platform API (our backend)** | Our API (OpenAPI 3; Postman turns it into a collection). Generated from the code with `npm run docs:openapi`; regenerated at the end of every phase |
| `yesim-ocs.postman_collection.json` | Collection **Yesim OCS API** | Requests straight to Yesim's API, V1 only (D97): "0 Start here" (read-only discovery), "Read-only (safe)", "WRITES". Every Yesim ID is a collection variable |
| `esim.postman_environment.json` | Environment **eSIM local + Yesim test account** | The one environment both collections use. Template with empty secrets |
| `local/esim.local.postman_environment.json` (git-ignored) | Same environment, filled in | Written by `npm run postman:env` from your `.env`. Same name and id as the template, so importing it replaces the template rather than adding a second one |

The environment's variables:

| Variable | Used by | From `.env` |
|---|---|---|
| `baseUrl`, `origin` | eSIM Platform API | `PORT`, `APP_ORIGIN` |
| `username` | eSIM Platform API | `SEED_ADMIN_USERNAME` (default `admin`) |
| `password`, `totpCode` | eSIM Platform API | never: type them into *Current value* |
| `yesimUrl` | Yesim OCS API | `YESIM_URL` |
| `yesimToken` | Yesim OCS API | `YESIM_TOKEN` (type secret) |

Both point at the **same Yesim test account**: Postman's Yesim collection calls it directly, and our backend calls
it through the connection that `tenant:supplier` stores.

**One source for the values:** your local `.env`. For Yesim that's exactly two values, `YESIM_URL` and
`YESIM_TOKEN` (D98). Run `npm run postman:env` and import the file it writes to `postman/local/`. Never type real
values into the committed template files.

## Keep secrets out of "Initial value"

Postman variables have two columns. **Initial value** is saved with the environment and **syncs to Postman's
cloud** (and to everyone, if the workspace is shared). **Current value** stays on your computer. Importing a file
puts every value in *Initial value*, so after importing the generated environment:

1. open it, copy `yesimToken` (and any `password`) from *Initial value* to *Current value*;
2. empty the *Initial value* field and save.

Better still, keep the token in Postman's Vault and use `{{vault:yesim-token}}`, or generate the file with
`npm run postman:env -- --without-token` and type the token into *Current value* yourself. Never export or share an
environment with secrets in it. Yesim web-portal usernames and passwords are never stored in Postman at all (D96).

The same documentation is browsable at <http://localhost:4000/api-docs> while the API runs in development
(`NODE_ENV=development`); it's switched off in any other mode. Each request's description lists who may call it
(session, role, permission module), its rate limit and its errors.

## Setup (once)

1. Put `YESIM_URL` and `YESIM_TOKEN` in your `.env` (they're probably there already), then run
   `npm run postman:env`.
2. In Postman, **Import** the environment `postman/local/esim.local.postman_environment.json` and select
   **eSIM local + Yesim test account** (top right). Move `yesimToken` to *Current value* and type your `password`
   there (see above). Its `baseUrl` wins over the eSIM Platform collection's own `baseUrl` variable.
3. **Import** `postman/esim-platform.openapi.json` as a **Postman Collection** (it appears as
   **eSIM Platform API (our backend)**). Before confirming, open **View Import Settings** and set:
   - **Parameter generation: Example**. The requests then use our examples: `Origin: {{origin}}` on every
     POST/PUT/PATCH/DELETE, `{{username}}`/`{{password}}` in the login body, `{{totpCode}}` in the 2FA step.
     (With the default, *Schema*, you get `<string>` placeholders instead.)
   - **Folder organization: Tags**. One folder per area: auth, users, staff-roles, resellers, …
4. **Import** `postman/yesim-ocs.postman_collection.json` (it appears as **Yesim OCS API**).

If you imported earlier versions, delete their collections and environments first ("Yesim test account",
"eSIM Platform (local)", "… – test account", "… – localhost").

After an API change, run `npm run docs:openapi` and re-import `esim-platform.openapi.json` (choose **Replace** for the collection).

## How our authentication works in Postman

**Login sets a cookie, and Postman keeps it.** `POST /api/v1/auth/login` answers with a `Set-Cookie: esim_session=…`
header. Postman stores it for `localhost` and sends it with every later request automatically. There's no
token to copy. To start fresh, call **logout** or delete the cookie (**Cookies** link under the Send button).

**Every POST, PUT, PATCH and DELETE needs an `Origin` header** (our CSRF protection). Imported with
*Parameter generation: Example*, every such request already sends `Origin: {{origin}}`. If you imported with other
settings, or add your own requests, set it once for the whole collection: collection → **Scripts** →
**Pre-request**:

```js
pm.request.headers.upsert({ key: 'Origin', value: pm.environment.get('origin') });
```

`origin` must be the API's `APP_ORIGIN` (default `http://localhost:3000`). Without it, or with
another value: `403 ORIGIN_NOT_ALLOWED`.

**Two-step login with 2FA.** If the account has 2FA on, login answers `{"mfaRequired": true, …}` and sets a
short-lived `esim_mfa` cookie instead of the session. Within 5 minutes, put the current 6-digit code from your
authenticator app in `totpCode` and send **auth → Second login step** (`POST /api/v1/auth/mfa/verify`). It answers
`{"ok": true}` and the session cookie is set. A recovery code (`xxxxx-xxxxx`) works in place of the code, once.

**Limits to keep in mind**
- Login is limited to 5 attempts per 15 minutes per username, successful ones included (`429 RATE_LIMITED`).
  Restarting the local API resets it.
- A freshly seeded admin must change the password first: everything except `me`, `logout` and
  `change-password` answers `403 PASSWORD_CHANGE_REQUIRED` until then.
- Sessions last 8 hours (`JWT_TTL`).

## First run: order of requests

All in the imported collection; the folder is the tag name.

| # | Request | Expect |
|---|---|---|
| 1 | **health** → `GET /health` | `{"status":"ok","db":"up",…}` (no login needed) |
| 2 | **auth** → `POST /api/v1/auth/login` (body uses `{{username}}`, `{{password}}`) | `{"mfaRequired": false}`, or `true` if 2FA is on → step 3 |
| 3 | **auth** → `POST /api/v1/auth/mfa/verify` (body uses `{{totpCode}}`) | `{"ok": true}` (only with 2FA) |
| 4 | **auth** → `POST /api/v1/auth/change-password` | Only the first time, with the one-time password from `db:setup`: `{"ok": true}`. Then set the new password in the environment |
| 5 | **auth** → `GET /api/v1/auth/me` | You, your tenant and your effective permissions |
| 6 | **auth** → `POST /api/v1/auth/mfa/totp/setup`, then `POST /api/v1/auth/mfa/totp/enable` with a code | Optional: turns 2FA on; keep the 10 recovery codes |
| 7 | **permissions** → `GET /api/v1/permissions/modules` | What you may do |
| 8 | **users** → `GET /api/v1/users` | Admin and staff accounts |
| 9 | **staff-roles** → `POST /api/v1/staff-roles`, then **users** → `POST /api/v1/users` with `role: staff` and its `staffRoleId` | A staff account (its set-password link is printed in the API console) |
| 10 | **resellers** → `POST /api/v1/resellers`, then `GET /api/v1/resellers` | A reseller with its owner account |
| 11 | **settings** → `GET /api/v1/settings` | Tenant settings with defaults |
| 12 | **audit log** → `GET /api/v1/audit-logs` | Everything you just changed |
| 13 | **auth** → `POST /api/v1/auth/logout` | `{"ok": true}`; the cookie is gone |

To call our API, start it first: `npm run db:up`, then `npm run start:dev` (see
[docs/GETTING_STARTED.md](../docs/GETTING_STARTED.md)).

Platform owner routes (**platform** folder) need a platform owner account; the seeded tenant admin gets
`403 PRINCIPAL_KIND` there, as intended.

## Yesim OCS API collection

The Yesim API has no login: every request is `POST {{yesimUrl}}?token={{yesimToken}}`, and Yesim only accepts
calls from our **office network's** IP, which Yesim has whitelisted (D100). So Postman's Yesim requests work only
from the office. There's no auth step. We use only V1 commands (D97).

Once our backend should use the account too, run `npm run tenant:supplier -- --tenant 1 --from-env` (it discovers
and stores the same test account; see [docs/GETTING_STARTED.md §2.10](../docs/GETTING_STARTED.md)). Postman doesn't
need that step.

1. Run the folder **0 Start here (read-only, in order)** (right-click → Run folder). Its scripts fill the
   collection variables: `resellerId` (getResellerInfo), `accountId` (listResellerAccount), `sponsorId`
   (listSponsor / listNetworkProfile), `networkProfileId` (listNetworkProfile) and a first `subscriberId`
   (listSubscriber). If there are several accounts or network profiles, the console lists them: set `accountId`
   or `networkProfileId` yourself (collection → **Variables**, Current value). Other IDs (`iccid`, `esimId`,
   `subsPackageId`, …) you set there as you go.
2. Then use the **Read-only (safe)** folders. **Don't run the WRITES folder**: it changes real data on the test
   account and can consume one of its 25 eSIMs; writes need a planned live-test session (D92,
   [docs/live-test-plan.md](../docs/live-test-plan.md)).

Away from the office network, requests fail to connect or Yesim answers code 9 (`SRC_IP_NOT_AUTHORISED`); the
collection's tests print "check you are on the office network".

| `.env` | Postman |
|---|---|
| `YESIM_URL` | environment `yesimUrl` |
| `YESIM_TOKEN` | environment `yesimToken` (type secret; Current value only) |
| (discovered) | collection variables `resellerId`, `accountId`, `sponsorId`, `networkProfileId`, `subscriberId`, … |
