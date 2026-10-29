# Postman

Two files to import:

| File | What it is |
|---|---|
| `esim-platform.openapi.json` | The API description (OpenAPI 3). Postman turns it into a collection. Generated from the code with `npm run docs:openapi`; regenerated at the end of every phase |
| `esim-platform.postman_environment.json` | Variables for your local API: `baseUrl`, `origin`, `username`, `password`, `totpCode`. No secrets: you fill in `password` (and `totpCode` when needed) in Postman |

The same documentation is browsable at <http://localhost:4000/api-docs> while the API runs in development
(`NODE_ENV=development`); it's switched off in any other mode. Each request's description lists who may call it
(session, role, permission module), its rate limit and its errors.

## Setup (once)

1. Start the API: `npm run db:up`, then `npm run start:dev` (see [docs/GETTING_STARTED.md](../docs/GETTING_STARTED.md)).
2. In Postman: **Import** → choose `postman/esim-platform.openapi.json` → import as a **Postman Collection**, and
   before confirming open **View Import Settings** and set:
   - **Parameter generation: Example**. The requests then use our examples: `Origin: {{origin}}` on every
     POST/PUT/PATCH/DELETE, `{{username}}`/`{{password}}` in the login body, `{{totpCode}}` in the 2FA step.
     (With the default, *Schema*, you get `<string>` placeholders instead.)
   - **Folder organization: Tags**. One folder per area: auth, users, staff-roles, resellers, …
3. **Import** `postman/esim-platform.postman_environment.json`, then select the environment **eSIM Platform (local)**
   (top right). Its `baseUrl` wins over the collection's own `baseUrl` variable.
4. In the environment, set `password` (and change `username` if your admin isn't `admin`). Keep the type
   *secret*; don't share or export the environment with a real password in it.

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
