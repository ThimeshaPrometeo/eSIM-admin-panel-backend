# Postman

| File | What it is |
|---|---|
| `esim-platform.openapi.json` | Our API's description (OpenAPI 3). Postman turns it into a collection. Generated from the code with `npm run docs:openapi`; regenerated at the end of every phase |
| `esim-platform.postman_environment.json` | Template of the variables for our API: `baseUrl`, `origin`, `username`, `password`, `totpCode`. Empty secrets |
| `yesim/Yesim_OCS_API.postman_collection.json` | Requests straight to the Yesim OCS API, V1 only (D97): "0 Start here" (read-only discovery), "Read-only (safe)", "WRITES". Every ID is a collection variable |
| `yesim/Yesim_test_account.postman_environment.json` | Template of the Yesim environment: just `yesimUrl` and `yesimToken`, empty |
| `local/` (git-ignored, generated) | Your filled-in environments, written by `npm run postman:env` from your `.env` |

**One source for the values:** your local `.env`. For Yesim that's exactly two values, `YESIM_URL` and
`YESIM_TOKEN` (D98). Run `npm run postman:env` and import the files it writes to `postman/local/`. Never type real
values into the committed template files.

## Keep secrets out of "Initial value"

Postman variables have two columns. **Initial value** is saved with the environment and **syncs to Postman's
cloud** (and to everyone, if the workspace is shared). **Current value** stays on your computer. Importing a file
puts every value in *Initial value*, so after importing a generated environment:

1. open it, copy `yesimToken` (and any `password`) from *Initial value* to *Current value*;
2. empty the *Initial value* field and save.

Better still, keep the token in Postman's Vault and use `{{vault:yesim-token}}`, or generate the file with
`npm run postman:env -- --without-token` and type the token into *Current value* yourself. Never export or share an
environment with secrets in it. Yesim web-portal usernames and passwords are never stored in Postman at all (D96).

The same documentation is browsable at <http://localhost:4000/api-docs> while the API runs in development
(`NODE_ENV=development`); it's switched off in any other mode. Each request's description lists who may call it
(session, role, permission module), its rate limit and its errors.

## Our API: setup (once)

1. Start the API: `npm run db:up`, then `npm run start:dev` (see [docs/GETTING_STARTED.md](../docs/GETTING_STARTED.md)).
2. In Postman: **Import** → choose `postman/esim-platform.openapi.json` → import as a **Postman Collection**, and
   before confirming open **View Import Settings** and set:
   - **Parameter generation: Example**. The requests then use our examples: `Origin: {{origin}}` on every
     POST/PUT/PATCH/DELETE, `{{username}}`/`{{password}}` in the login body, `{{totpCode}}` in the 2FA step.
     (With the default, *Schema*, you get `<string>` placeholders instead.)
   - **Folder organization: Tags**. One folder per area: auth, users, staff-roles, resellers, …
3. Run `npm run postman:env` and **import** `postman/local/esim-platform.local.postman_environment.json` (or the
   empty template `postman/esim-platform.postman_environment.json`), then select the environment
   **eSIM Platform (local)** (top right). Its `baseUrl` wins over the collection's own `baseUrl` variable.
4. In the environment, set `password` in the **Current value** column only (see above).

After an API change, run `npm run docs:openapi` and re-import the file (choose **Replace** for the collection).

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

`origin` must be one of the API's `CORS_ORIGINS` (default `http://localhost:3000`). Without it, or with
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

Platform owner routes (**platform** folder) need a platform owner account; the seeded tenant admin gets
`403 PRINCIPAL_KIND` there, as intended.

## Yesim OCS API collection

In short: **put `YESIM_URL` and `YESIM_TOKEN` in `.env`, connect the VPN, run `tenant:supplier`, then in Postman set
`yesimToken` (Current value) and run "0 Start here".**

The Yesim API has no login: every request is `POST {{yesimUrl}}?token={{yesimToken}}`, and Yesim only accepts
calls from our VPN's whitelisted IP (D90). There is no auth step in Postman. We use only V1 commands (D97).

1. Put `YESIM_URL` (the full endpoint, e.g. `https://ocs-api.yesim.app:7443/ocs-custo/as/v1`) and `YESIM_TOKEN` in
   section 0 of your `.env`. Nothing else: the IDs are discovered.
2. **Connect the VPN**, then `npm run tenant:supplier -- --tenant 1 --from-env` (it discovers and stores the
   account for our API; see [docs/GETTING_STARTED.md §2.10](../docs/GETTING_STARTED.md)).
3. `npm run postman:env`, then import `postman/yesim/Yesim_OCS_API.postman_collection.json` and
   `postman/local/Yesim_test_account.local.postman_environment.json` (just `yesimUrl` and `yesimToken`); select
   **Yesim test account (local)**.
4. Set `yesimToken` in the **Current value** column and clear its Initial value (see above).
5. Run the folder **0 Start here (read-only, in order)** (right-click → Run folder). Its scripts fill the
   collection variables: `resellerId` (getResellerInfo), `accountId` (listResellerAccount), `sponsorId`
   (listSponsor / listNetworkProfile), `networkProfileId` (listNetworkProfile) and a first `subscriberId`
   (listSubscriber). If there are several accounts or network profiles, the console lists them: set `accountId`
   or `networkProfileId` yourself (collection → **Variables**, Current value). Other IDs (`iccid`, `esimId`,
   `subsPackageId`, …) you set there as you go.
6. Then use the **Read-only (safe)** folders. **Don't run the WRITES folder**: it changes real data on the test
   account and can consume one of its 25 eSIMs; writes need a planned live-test session (D92,
   [docs/live-test-plan.md](../docs/live-test-plan.md)).

Without the VPN, requests fail to connect or Yesim answers code 9 (`SRC_IP_NOT_AUTHORISED`); the collection's
tests print "check the VPN connection / whitelisted IP".

| `.env` | Postman |
|---|---|
| `YESIM_URL` | environment `yesimUrl` |
| `YESIM_TOKEN` | environment `yesimToken` (type secret; Current value only) |
| (discovered) | collection variables `resellerId`, `accountId`, `sponsorId`, `networkProfileId`, `subscriberId`, … |
