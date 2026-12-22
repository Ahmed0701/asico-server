# Frontend contract

What a frontend needs to build against this API: the conventions every route shares, how signing in and the refresh cookie work, and then each resource's fields, filters, sorts, request bodies and error codes. The route list is in [api.md](api.md), the permissions in [permissions.md](permissions.md), every error code in [errors.md](errors.md), the spreadsheets in [imports-exports.md](imports-exports.md), and the safe-retry rules in [write-safety.md](write-safety.md).

This page is checked against the code by `tests/docs/contract.docs.test.ts`: the fields of every response type, the filters of every list, the fields of every body, the sort lists and enum values, the example shapes, the error codes of every resource and the refresh cookie are compared with the source, and a difference fails the build. Types are written as TypeScript does; `string | null` is a JSON string or `null`.

## Contents

- [Conventions](#conventions)
- [Signing in](#signing-in)
- [Users and permissions](#users-and-permissions)
- [Areas](#areas), [civil engineers](#civil-engineers), [electrical engineers](#electrical-engineers), [electrical phases](#electrical-phases), [contractors](#contractors)
- [Villas](#villas), [phase progress](#phase-progress), [documents](#villa-documents)
- [Open works](#open-works), [daily reports](#daily-reports), [daily small works](#daily-small-works), [site reports](#site-reports), [daily labour](#daily-labour)
- [Dashboard](#dashboard)
- [Audit log](#audit-log)
- [Health](#health)
- [The UTC day](#the-utc-day)

## Conventions

### Requests

| Topic          | Rule                                                                                                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base path      | `/api/v1`. JSON in, JSON out (`Content-Type: application/json`), except the file routes.                                                                                                                                    |
| Sign-in        | `Authorization: Bearer <accessToken>` on every route that is not `public` in [api.md](api.md).                                                                                                                              |
| Language       | `Accept-Language: ar` or `en` (default `en`). Error messages, validation messages and audit labels follow it. Exports and documents are always English.                                                                     |
| Ids            | UUIDs, as strings.                                                                                                                                                                                                          |
| Calendar days  | `YYYY-MM-DD`, meaning that day in UTC (see [The UTC day](#the-utc-day)). A filter on a day is inclusive at both ends.                                                                                                       |
| Times          | ISO 8601 instants in UTC, e.g. `2026-03-01T09:30:00.000Z`.                                                                                                                                                                  |
| Money          | A budget is an integer in the smallest unit of its currency (`budgetMinor`) with its currency code (`KWD` unless another is sent; three decimals, so `1250500` is 1,250.500 KWD). It is a JSON number, safe up to 2^53 - 1. |
| Body size      | A JSON body over the limit (100 KB unless configured) answers `413 PAYLOAD_TOO_LARGE`. An unknown field in a body is refused (400); an unknown query parameter is ignored.                                                  |
| Text           | Surrounding spaces are trimmed. A text filter is a case-insensitive "contains"; `%`, `_` and `\` in it match themselves.                                                                                                    |
| Rate limits    | A busy client gets `429 TOO_MANY_REQUESTS` with `Retry-After` and the standard `RateLimit` headers. Limits are per client IP, and for imports and exports per user ([operations.md](operations.md#rate-limits)).            |
| `X-Request-Id` | Every response carries one, and so does every error body. Quote it in a bug report.                                                                                                                                         |

### Responses

A success is `{ "data": ... }`. A list adds `meta`:

```json
{ "data": [], "meta": { "page": 1, "limit": 20, "total": 0, "totalPages": 1 } }
```

#### `PageMeta`

| Field        | Type     | Notes                                                                 |
| ------------ | -------- | --------------------------------------------------------------------- |
| `page`       | `number` | The page asked for.                                                   |
| `limit`      | `number` | The page size.                                                        |
| `total`      | `number` | Records matching the filters, over all pages.                         |
| `totalPages` | `number` | `ceil(total / limit)`, and at least 1 (an empty list is page 1 of 1). |

- A create answers `201` with the new record; a read, a change and an action answer `200` with the record; a delete answers `204` with no body.
- A single record also carries its version as an `ETag` header (`"3"`), on reads and on changes. **Use it for `If-Match` on the next change, not as a cache key.** The version moves only when that record is written, while a detail also shows what other records decide (a villa's phases and progress, a contractor's or area's `villaCount`, the names of linked records, `overdue`). So these responses are sent with `Cache-Control: private, no-store` and are never answered `304`: a request with `If-None-Match` or `If-Modified-Since` still gets `200` and the current body. Do not cache a record by its ETag or version; read it again when you need it fresh (for example, `GET /villas/:id` after changing a phase's progress shows the new phases and `progress`, while the villa's own `version` and `ETag` stay the same).
- Two routes are not wrapped: the health check (`/health`), and the file routes (an export, an import template, a download), whose body is the file.

### Errors

Every failure is the same shape; branch on `code` (and the status), never on `message`.

```json
{
  "code": "VALIDATION_ERROR",
  "message": "Validation failed",
  "details": [{ "path": "villaNumber", "message": "Enter between 1 and 50 characters" }],
  "requestId": "0c5f2f4e-6a52-4a6b-9f3a-1c1f7b7a1d10"
}
```

#### `ErrorDetail`

| Field     | Type      | Notes                                                                                                                                      |
| --------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `path`    | `string`  | The field (dots for nested ones), or `version`.                                                                                            |
| `message` | `string`  | In the language of the request.                                                                                                            |
| `value`   | `unknown` | A machine-readable value for the client, when the message alone is not enough (the current version of a record that someone else changed). |

- `VALIDATION_ERROR` (400): `details` has one entry per invalid field, `path` being the field (dots for a nested one) and `message` in the language of the request. Show each message next to its field.
- `VERSION_CONFLICT` (409): `details` is `[{ "path": "version", "message": "...", "value": 4 }]`, `value` being the current version.
- `401 TOKEN_EXPIRED`: refresh the access token and repeat the request once. Any other 401: go to the sign-in page.
- `403 FORBIDDEN`: the user lacks the permission. Hide or disable the action: the permissions are on `GET /me`.
- Codes raised for any route and described once here: `UNAUTHORIZED`, `FORBIDDEN`, `BAD_REQUEST`, `NOT_FOUND` and `VALIDATION_ERROR`; the others, each with its status, are in [errors.md](errors.md). The **Errors** line under a resource lists the codes its own routes can add.

### Lists

Every list takes `page` and `limit`, plus the filters and the sort of its resource.

- `page` starts at 1 and `limit` is 1 to 1,000 (default 20). A value out of range, or not a number, answers 400: it is never clamped.
- `sort` is a field of the resource's list, `field` or `field:asc` / `field:desc`. An unknown field answers 400. Each list has a default sort, given below. Rows that tie on the sort field are ordered by id, so a page never repeats or skips a row.
- A filter that is sent and invalid answers 400; a filter that matches nothing answers an empty list, not an error.
- An export takes the same filters and sort, without `page` and `limit` ([imports-exports.md](imports-exports.md)).

### Changing safely

- **`Idempotency-Key`**: send a fresh one (a UUID) with a create or an action and repeat the request with the same key if the answer was lost; the first answer comes back, and nothing is done twice. See [write-safety.md](write-safety.md). It is **required** for the seven imports.
- **`If-Match`**: send the version you read (`"3"`) with a change or a delete. If someone else changed the record meanwhile the answer is `409 VERSION_CONFLICT` with the current version; reload and decide. Without the header the change goes through. Every record that people edit has a `version`.

## Signing in

A session is an **access token** (a JWT, 15 minutes by default, kept in memory and sent as `Authorization: Bearer`) and a **refresh token** (7 days by default, kept by the browser in an HttpOnly cookie that scripts cannot read). The access token is renewed with `POST /auth/refresh`, which needs only the cookie. The refresh token **rotates**: every refresh sets a new cookie and the old one stops working.

#### `LoginDto`

| Field         | Type      | Notes               |
| ------------- | --------- | ------------------- |
| `accessToken` | `string`  |                     |
| `expiresIn`   | `number`  |                     |
| `user`        | `UserDto` | The signed-in user. |

#### `UserDto`

| Field       | Type      | Notes                                                                          |
| ----------- | --------- | ------------------------------------------------------------------------------ |
| `id`        | `string`  | uuid                                                                           |
| `name`      | `string`  |                                                                                |
| `email`     | `string`  | The sign-in email.                                                             |
| `role`      | `Role`    | `ADMIN` or `EMPLOYEE`.                                                         |
| `isActive`  | `boolean` | false: cannot sign in.                                                         |
| `version`   | `number`  | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite. |
| `createdAt` | `string`  | ISO 8601 instant, UTC.                                                         |

#### `MeDto`

| Field           | Type              | Notes                                                                                                                                                         |
| --------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`            | `string`          | uuid                                                                                                                                                          |
| `name`          | `string`          |                                                                                                                                                               |
| `email`         | `string`          | The sign-in email.                                                                                                                                            |
| `role`          | `Role`            |                                                                                                                                                               |
| `isActive`      | `boolean`         |                                                                                                                                                               |
| `version`       | `number`          | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                                                                                |
| `createdAt`     | `string`          | ISO 8601 instant, UTC.                                                                                                                                        |
| `permissions`   | `string[]`        | Permission codes (see permissions.md). An ADMIN gets all of them.                                                                                             |
| `engineerScope` | `true` (optional) | Only for a user linked to an electrical engineer: it sees only that engineer's villas, never a villa's budget or the payments owed. Absent for everyone else. |

#### `AccessTokenDto`

| Field         | Type     | Notes                                            |
| ------------- | -------- | ------------------------------------------------ |
| `accessToken` | `string` | Send as `Authorization: Bearer <token>`.         |
| `expiresIn`   | `number` | Seconds the access token lives (900 by default). |

### The calls

| Call                         | Body                                   | Answer                                                                                                                                                             |
| ---------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /auth/login`           | `{ "email", "password" }`              | `200` `{ data: LoginDto }` and the refresh cookie.                                                                                                                 |
| `POST /auth/refresh`         | none (the cookie)                      | `200` `{ data: AccessTokenDto }` and a new cookie.                                                                                                                 |
| `POST /auth/logout`          | none (the cookie)                      | `204`; the token is revoked and the cookie removed. Always `204`, even without a cookie.                                                                           |
| `POST /auth/signup`          | `{ "name", "email", "password" }`      | `201` `{ data: { user: UserDto, message } }`. The account is an **inactive EMPLOYEE**: it cannot sign in until an administrator activates it (`ACCOUNT_INACTIVE`). |
| `POST /auth/forgot-password` | `{ "email" }`                          | `200` `{ data: { message } }`, the same whether or not the address is registered. At most one email a minute per user.                                             |
| `POST /auth/reset-password`  | `{ "token", "password" }`              | `200` `{ data: { message } }`. Signs every session of the user out and removes the cookie.                                                                         |
| `POST /auth/change-password` | `{ "currentPassword", "newPassword" }` | `200` `{ data: { message } }`. Every other session is signed out; this one stays.                                                                                  |
| `GET /me`                    | none                                   | `200` `{ data: MeDto }`: the profile and the permission codes.                                                                                                     |
| `PATCH /me`                  | `{ "name" }`                           | `200` `{ data: UserDto }`.                                                                                                                                         |

The auth routes are limited to 10 calls per 15 minutes per client (each route has its own count), and refresh to 30 a minute ([operations.md](operations.md#rate-limits)).

**Login** `POST /auth/login`

<!-- body: loginSchema -->

| Field      | Required | Type               | Notes                         |
| ---------- | -------- | ------------------ | ----------------------------- |
| `email`    | Yes      | email, lower-cased | Any case (it is lower-cased). |
| `password` | Yes      | text               |                               |

**Sign up** `POST /auth/signup`

Only while public sign-up is on (`AUTH_SIGNUP_ENABLED`; unset, it is off in production). Otherwise `403 SIGNUP_DISABLED`, before the body is read: hide the sign-up link and tell the person to ask an administrator.

<!-- body: signupSchema -->

| Field      | Required | Type                      | Notes                                   |
| ---------- | -------- | ------------------------- | --------------------------------------- |
| `name`     | Yes      | text, 1 to 100 characters |                                         |
| `email`    | Yes      | email, lower-cased        | Already registered gives `EMAIL_TAKEN`. |
| `password` | Yes      | text, 8 to 72 bytes       |                                         |

**Forgot password** `POST /auth/forgot-password`

<!-- body: forgotPasswordSchema -->

| Field   | Required | Type               | Notes |
| ------- | -------- | ------------------ | ----- |
| `email` | Yes      | email, lower-cased |       |

**Reset password** `POST /auth/reset-password`

<!-- body: resetPasswordSchema -->

| Field      | Required | Type                       | Notes                          |
| ---------- | -------- | -------------------------- | ------------------------------ |
| `token`    | Yes      | text (from the email link) | The token of the emailed link. |
| `password` | Yes      | text, 8 to 72 bytes        |                                |

**Change password** `POST /auth/change-password`

<!-- body: changePasswordSchema -->

| Field             | Required | Type                | Notes |
| ----------------- | -------- | ------------------- | ----- |
| `currentPassword` | Yes      | text                |       |
| `newPassword`     | Yes      | text, 8 to 72 bytes |       |

**Change your name** `PATCH /me`

<!-- body: updateMeSchema -->

| Field  | Required | Type                      | Notes          |
| ------ | -------- | ------------------------- | -------------- |
| `name` | Yes      | text, 1 to 100 characters | Your own name. |

The `data` of a successful login:

<!-- shape: LoginDto -->

```json
{
  "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expiresIn": 900,
  "user": {
    "id": "6f1c1c1e-3a52-4c0e-9d57-2a3a3f0f9a11",
    "name": "Mona Adel",
    "email": "mona@example.com",
    "role": "EMPLOYEE",
    "isActive": true,
    "version": 3,
    "createdAt": "2026-02-01T08:00:00.000Z"
  }
}
```

### The refresh cookie

| Attribute  | Value                                                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| Name       | `refresh_token`                                                                                                            |
| Path       | `/api/v1/auth`: the browser sends it only to the auth routes, never to the rest of the API.                                |
| `HttpOnly` | Always. A script cannot read it.                                                                                           |
| `Secure`   | On, except when the server runs with `NODE_ENV=development` (then plain HTTP works). `REFRESH_COOKIE_SECURE` overrides it. |
| `SameSite` | `Strict` by default. `REFRESH_COOKIE_SAMESITE` sets `strict`, `lax` or `none` (`none` needs `Secure`).                     |
| `Domain`   | Not set (the cookie belongs to the API's own host) unless `REFRESH_COOKIE_DOMAIN` is.                                      |
| Expires    | With the refresh token (7 days after the last login or refresh).                                                           |

How it behaves, and what the frontend does:

- **Set** on login and on every successful refresh. **Removed** by logout and by a password reset.

**The cookie is removed after** `INVALID_REFRESH_TOKEN`, `ACCOUNT_INACTIVE`, `REFRESH_TOKEN_REUSED`: the server has judged it dead, so the browser forgets it and the user must sign in again.

- **`REFRESH_CONFLICT` (409) keeps the cookie.** Two tabs (or a retry) refreshed at the same moment and the other won. Wait a moment and call refresh again; the cookie the winner set is already in the browser. Treat it as a retry, not a logout.
- **`REFRESH_TOKEN_REUSED` signs the user out everywhere.** A token that was already spent came back (it may have been copied), so every refresh token of the user is revoked.
- **`TOKEN_EXPIRED` (401) on any other route**: call `POST /auth/refresh` once, then repeat the request with the new access token. Refresh before it expires, on a timer, to avoid the failed request.
- **Send credentials**: `fetch(url, { credentials: "include" })` (or `withCredentials` in axios) on the auth calls, or the cookie is neither sent nor stored.
- **Same site, or `SameSite=None`.** With the default `Strict` the frontend and the API must be on the same site (for example `app.example.com` and `api.example.com`; `Domain` can be left unset). On different sites, the server needs `REFRESH_COOKIE_SAMESITE=none` (and HTTPS) and `CORS_ORIGINS` listing the frontend's origin; the API answers CORS with credentials allowed.
- **The browser may read** `ETag`, `Retry-After`, `Idempotent-Replayed`, `X-Request-Id` and `Content-Disposition` on a cross-origin call (the server lists them in `Access-Control-Expose-Headers`); every other response header is visible to a script only on the same origin. `Content-Disposition` carries the file name of a download (`elecico-<resource>-<date>.<format>`) and `X-Request-Id` the id to quote in a report; the error body repeats `requestId`.
- **A deactivated user** is signed out at once: the next request with the old access token answers `401 UNAUTHORIZED`, and the next refresh `403 ACCOUNT_INACTIVE`.

<!-- modules: auth -->

**Errors:** `ACCOUNT_INACTIVE`, `EMAIL_TAKEN`, `INVALID_CREDENTIALS`, `INVALID_CURRENT_PASSWORD`, `INVALID_REFRESH_TOKEN`, `INVALID_RESET_TOKEN`, `REFRESH_CONFLICT`, `REFRESH_TOKEN_REUSED`, `SIGNUP_DISABLED`

## Users and permissions

Users are created by an administrator (or someone with `users:create`), who chooses the first password. The permissions of an EMPLOYEE are granted one by one; an ADMIN has all of them ([permissions.md](permissions.md)).

- A **list item** is a `UserDto`; one user, and the answer to a create, is a `MeDto` (it carries the permission codes). A change, an activation and a deactivation answer a `UserDto`.
- **Deactivating** a user signs them out at once and cannot be done to an ADMIN or to yourself. **Reset password** emails the user a link and signs every session out; if the email cannot be sent the answer is `502 EMAIL_DELIVERY_FAILED` (the sessions are already signed out).
- `PUT /users/:id/permissions` replaces the whole list. It cannot touch an ADMIN or the caller's own permissions.

**List** `GET /users`. Default sort: `createdAt` descending.

<!-- query: listUsersQuerySchema -->

| Parameter  | Type                                            | Notes                           |
| ---------- | ----------------------------------------------- | ------------------------------- |
| `page`     | integer, 1 or more (default 1)                  |                                 |
| `limit`    | integer, 1 to 1,000 (default 20)                |                                 |
| `sort`     | `field`, `field:asc` or `field:desc`: see Sorts |                                 |
| `role`     | `ADMIN` or `EMPLOYEE`                           |                                 |
| `isActive` | `true` or `false`                               | Active or deactivated accounts. |
| `search`   | text, up to 100 characters                      | Matches the name or the email.  |

**Sorts**

<!-- list: USER_SORT_FIELDS -->

`name`, `email`, `createdAt`, `role`

**Create** `POST /users`

<!-- body: createUserSchema -->

| Field         | Required | Type                                       | Notes                                                                                                                                                     |
| ------------- | -------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | Yes      | text, 1 to 100 characters                  |                                                                                                                                                           |
| `email`       | Yes      | email, lower-cased                         |                                                                                                                                                           |
| `password`    | Yes      | text, 8 to 72 bytes                        | The user's first password. It is never returned.                                                                                                          |
| `role`        | No       | `ADMIN` or `EMPLOYEE` (default `EMPLOYEE`) | `EMPLOYEE` is an engineer. Only an ADMIN may create an ADMIN (`ROLE_ADMIN_ONLY`); an ADMIN's permissions are implied, so `permissions` is ignored for it. |
| `isActive`    | No       | `true` or `false` (default `true`)         | false makes an account that cannot sign in yet.                                                                                                           |
| `permissions` | No       | array of permission codes                  | Needs `permissions:assign` as well as `users:create` when not empty. Omit for none.                                                                       |

**Role** `PATCH /users/:id/role` (`If-Match` optional, needs `users:update`, and the caller must be an ADMIN: `ROLE_ADMIN_ONLY`) makes a user an ADMIN or an EMPLOYEE (an engineer), so there can be more than one ADMIN. Answers the `MeDto`. Never on yourself (`USER_ROLE_SELF`), so an ADMIN is always left. The account of an electrical engineer cannot be an ADMIN (`USER_IS_ENGINEER_ACCOUNT`): unlink it first. An ADMIN keeps no stored permissions; a user made an EMPLOYEE starts with none. The same role changes nothing. An ADMIN cannot be deactivated or deleted: make it an EMPLOYEE first.

<!-- body: setUserRoleSchema -->

| Field  | Required | Type                  | Notes |
| ------ | -------- | --------------------- | ----- |
| `role` | Yes      | `ADMIN` or `EMPLOYEE` |       |

**Change** `PATCH /users/:id` (`If-Match` optional)

<!-- body: updateUserSchema -->

| Field   | Required | Type                      | Notes                                     |
| ------- | -------- | ------------------------- | ----------------------------------------- |
| `name`  | No       | text, 1 to 100 characters |                                           |
| `email` | No       | email, lower-cased        | Another user's email gives `EMAIL_TAKEN`. |

**Permissions** `PUT /users/:id/permissions`

<!-- body: replacePermissionsSchema -->

| Field         | Required | Type                      | Notes                                                                            |
| ------------- | -------- | ------------------------- | -------------------------------------------------------------------------------- |
| `permissions` | Yes      | array of permission codes | The whole list replaces the old one. An ADMIN's cannot be changed, nor your own. |

#### `UserPermissionsDto`

| Field         | Type       | Notes                                        |
| ------------- | ---------- | -------------------------------------------- |
| `userId`      | `string`   |                                              |
| `permissions` | `string[]` | Permission codes granted (an EMPLOYEE only). |

#### `PermissionGroupDto`

| Field         | Type       | Notes                                           |
| ------------- | ---------- | ----------------------------------------------- |
| `resource`    | `string`   | `villas`, `open-works`, ...                     |
| `permissions` | `string[]` | The codes of that resource, e.g. `villas:read`. |

`GET /permissions` answers an array of `PermissionGroupDto`, one per resource, to build the checkbox list. Roles are `ADMIN` and `EMPLOYEE`.

A user who is the account of an electrical engineer that still has villas cannot be deleted (`USER_ENGINEER_HAS_VILLAS`, the message names the engineer and the count): move the villas to another engineer first. An electrical or civil engineer with villas cannot be deleted either (`ELECTRICAL_ENGINEER_IN_USE`, `CIVIL_ENGINEER_HAS_VILLAS`).

<!-- modules: users, permissions -->

**Errors:** `ADMIN_ACCOUNT_PROTECTED`, `ADMIN_CANNOT_BE_DEACTIVATED`, `ADMIN_CANNOT_BE_DELETED`, `ADMIN_PERMISSIONS_IMMUTABLE`, `CANNOT_DEACTIVATE_SELF`, `CANNOT_DELETE_SELF`, `CANNOT_MODIFY_OWN_PERMISSIONS`, `EMAIL_DELIVERY_FAILED`, `EMAIL_TAKEN`, `PERMISSION_ASSIGN_REQUIRED`, `ROLE_ADMIN_ONLY`, `USER_ENGINEER_HAS_VILLAS`, `USER_HAS_RECORDS`, `USER_IS_ENGINEER_ACCOUNT`, `USER_NOT_FOUND`, `USER_ROLE_SELF`

## Areas

A place villas are built in: a name within a city. Used to group and filter villas.

- `GET /areas/options` answers every area (up to 1,000), by name, as `AreaOptionDto`: for a picker.
- An area with villas cannot be deleted (`AREA_HAS_VILLAS`). Deleting is a `204`.

#### `AreaDto`

| Field        | Type     | Notes                                                                          |
| ------------ | -------- | ------------------------------------------------------------------------------ |
| `id`         | `string` | uuid                                                                           |
| `name`       | `string` |                                                                                |
| `city`       | `string` |                                                                                |
| `villaCount` | `number` | How many villas are in the area.                                               |
| `version`    | `number` | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite. |
| `createdAt`  | `string` | ISO 8601 instant, UTC.                                                         |
| `updatedAt`  | `string` | ISO 8601 instant, UTC.                                                         |

#### `AreaOptionDto`

| Field  | Type     | Notes |
| ------ | -------- | ----- |
| `id`   | `string` | uuid  |
| `name` | `string` |       |
| `city` | `string` |       |

**List** `GET /areas`. Default sort: `name` ascending.

<!-- query: listAreasQuerySchema -->

| Parameter | Type                                            | Notes                         |
| --------- | ----------------------------------------------- | ----------------------------- |
| `page`    | integer, 1 or more (default 1)                  |                               |
| `limit`   | integer, 1 to 1,000 (default 20)                |                               |
| `sort`    | `field`, `field:asc` or `field:desc`: see Sorts |                               |
| `search`  | text, up to 100 characters                      | Matches the name or the city. |

**Sorts**

<!-- list: AREA_SORT_FIELDS -->

`name`, `city`, `villaCount`, `createdAt`

**Create** `POST /areas`, **change** `PATCH /areas/:id` (at least one field; `If-Match` optional)

<!-- body: createAreaSchema -->

| Field  | Required | Type                      | Notes                                                            |
| ------ | -------- | ------------------------- | ---------------------------------------------------------------- |
| `name` | Yes      | text, 1 to 100 characters | Name and city together are unique, ignoring case (`AREA_TAKEN`). |
| `city` | Yes      | string, min 1, max 100    |                                                                  |

<!-- body: updateAreaSchema -->

| Field  | Required | Type                      | Notes |
| ------ | -------- | ------------------------- | ----- |
| `name` | No       | text, 1 to 100 characters |       |
| `city` | No       | string, min 1, max 100    |       |

<!-- modules: areas -->

**Errors:** `AREA_HAS_VILLAS`, `AREA_NOT_FOUND`, `AREA_TAKEN`

## Civil engineers

The engineer responsible for a villa (every villa has one). Contact details for the people who build it.

- `GET /civil-engineers/options` answers the **active** engineers only (up to 1,000), by name, as `CivilEngineerOptionDto`.
- An inactive engineer stays in the list and in the villas that already have it, but cannot be given to a villa (`CIVIL_ENGINEER_INACTIVE`).
- An engineer with villas cannot be deleted (`CIVIL_ENGINEER_HAS_VILLAS`): move them to another engineer, or deactivate instead.
- **Moving every villa to another engineer.** `POST /civil-engineers/:id/transfer-villas` with `{ "toEngineerId": "<uuid>" }` (needs `villas:update`) gives every villa of the engineer to another, active, one, all at once, and answers `{ "data": { "moved": 3, "to": { "id": "...", "name": "..." } } }`. Afterwards the engineer can be deleted. The same engineer is `TRANSFER_SAME_ENGINEER`, an inactive one `CIVIL_ENGINEER_INACTIVE`. A user linked to an electrical engineer cannot do it (`403 FORBIDDEN`).
- `email` is optional and is not unique.

#### `CivilEngineerDto`

| Field        | Type               | Notes                                                                                         |
| ------------ | ------------------ | --------------------------------------------------------------------------------------------- |
| `id`         | `string`           | uuid                                                                                          |
| `name`       | `string`           |                                                                                               |
| `phone`      | `string`           | As typed: 5 to 20 characters, digits, spaces and dashes, an optional leading `+`.             |
| `email`      | `string \| null`   | null when there is none.                                                                      |
| `status`     | `PartyStatusValue` | `ACTIVE` or `INACTIVE`. An inactive record stays, but cannot be given to a villa or a record. |
| `villaCount` | `number`           | How many villas use it, counted when read.                                                    |
| `version`    | `number`           | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                |
| `createdAt`  | `string`           | ISO 8601 instant, UTC.                                                                        |
| `updatedAt`  | `string`           | ISO 8601 instant, UTC.                                                                        |

#### `CivilEngineerOptionDto`

| Field  | Type     | Notes |
| ------ | -------- | ----- |
| `id`   | `string` | uuid  |
| `name` | `string` |       |

**List** `GET /civil-engineers`. Default sort: `name` ascending.

<!-- query: listCivilEngineersQuerySchema -->

| Parameter | Type                                            | Notes                                     |
| --------- | ----------------------------------------------- | ----------------------------------------- |
| `page`    | integer, 1 or more (default 1)                  |                                           |
| `limit`   | integer, 1 to 1,000 (default 20)                |                                           |
| `sort`    | `field`, `field:asc` or `field:desc`: see Sorts |                                           |
| `search`  | text, up to 100 characters                      | Matches the name, the phone or the email. |
| `status`  | `ACTIVE`, `INACTIVE`                            | Filter by status.                         |

**Sorts**

<!-- list: CIVIL_ENGINEER_SORT_FIELDS -->

`name`, `createdAt`

**Create** `POST /civil-engineers`, **change** `PATCH /civil-engineers/:id` (at least one field)

<!-- body: createCivilEngineerSchema -->

| Field    | Required | Type                                                                             | Notes |
| -------- | -------- | -------------------------------------------------------------------------------- | ----- |
| `name`   | Yes      | text, 1 to 100 characters                                                        |       |
| `phone`  | Yes      | text, 5 to 20 characters: digits, spaces, dashes, a leading `+`                  |       |
| `email`  | No       | email, lower-cased (a party's is optional: `null` or empty for none; not unique) |       |
| `status` | No       | `ACTIVE` or `INACTIVE`                                                           |       |

<!-- body: updateCivilEngineerSchema -->

| Field    | Required | Type                                                                             | Notes |
| -------- | -------- | -------------------------------------------------------------------------------- | ----- |
| `name`   | No       | text, 1 to 100 characters                                                        |       |
| `phone`  | No       | text, 5 to 20 characters: digits, spaces, dashes, a leading `+`                  |       |
| `email`  | No       | email, lower-cased (a party's is optional: `null` or empty for none; not unique) |       |
| `status` | No       | `ACTIVE` or `INACTIVE`                                                           |       |

<!-- modules: civil-engineers -->

**Errors:** `CIVIL_ENGINEER_HAS_VILLAS`, `CIVIL_ENGINEER_INACTIVE`, `CIVIL_ENGINEER_NOT_FOUND`, `TRANSFER_SAME_ENGINEER`

## Electrical engineers

As civil engineers, but optional on a villa.

- `GET /electrical-engineers/options` answers the **active** ones only, as `ElectricalEngineerOptionDto`.
- An inactive engineer cannot be given to a villa (`ELECTRICAL_ENGINEER_INACTIVE`); one with villas cannot be deleted (`ELECTRICAL_ENGINEER_IN_USE`).
- **Moving every villa to another engineer.** `POST /electrical-engineers/:id/transfer-villas` with `{ "toEngineerId": "<uuid>" }` (needs `villas:update`) gives every villa of the engineer to another, active, one, all at once, and answers `{ "data": { "moved": 3, "to": { "id": "...", "name": "..." } } }`. Afterwards the engineer can be deleted. The same engineer is `TRANSFER_SAME_ENGINEER`, an inactive one `ELECTRICAL_ENGINEER_INACTIVE`. A user linked to an electrical engineer cannot do it (`403 FORBIDDEN`).
- **The engineer's user account.** `userId` links one user to the engineer. Signed in, that user sees only the villas of its engineer, everywhere: every list, count, page, picker and dashboard card about villas or what hangs off them (open works, small works, site reports, labour, materials, payments, documents, images...), and the daily reports the engineer prepared. Another engineer's villa answers as not found, and cannot be written to. An ADMIN is never limited and cannot be linked (`ENGINEER_USER_ADMIN`); A villa that engineer adds without an engineer goes to it; naming another engineer, on adding or changing a villa, is `VILLA_ENGINEER_OUT_OF_SCOPE`. It never sees a villa's budget or the Monthly Payments: `GET /villa-finance`, `GET` and `PUT /villas/:villaId/finance` `GET /monthly-progress` and every `progress-payments` route (a villa's payment history, its export, paying, entering or importing earlier payments, undoing one) are `403 FORBIDDEN` for it; it still adds variation orders to its villas, and their files, even without `villas:update` (`POST /villas/:villaId/variation-orders` and `POST /variation-orders/:id/files`); what it adds is always `PENDING` (a `status` it sends is ignored). Changing, marking paid or deleting one still needs `villas:update`. That user changes its villas but never deletes one: `DELETE /villas/:id` is `403 FORBIDDEN` for it whatever it was granted, and `GET /auth/me` leaves `villas:delete` out of its permissions; a user linked to another engineer is `ENGINEER_USER_TAKEN`; an unknown one `USER_NOT_FOUND`. `null` unlinks.
- `GET /electrical-engineers/user-options` (needs `electrical-engineers:update`) answers the users the form can link, as `ElectricalEngineerUserOptionDto[]`: every user but the ADMINs, with the engineer each is linked to now.

#### `ElectricalEngineerDto`

| Field        | Type                          | Notes                                                                                         |
| ------------ | ----------------------------- | --------------------------------------------------------------------------------------------- |
| `id`         | `string`                      | uuid                                                                                          |
| `name`       | `string`                      |                                                                                               |
| `phone`      | `string`                      | As typed: 5 to 20 characters, digits, spaces and dashes, an optional leading `+`.             |
| `email`      | `string \| null`              | null when there is none.                                                                      |
| `status`     | `PartyStatusValue`            | `ACTIVE` or `INACTIVE`. An inactive record stays, but cannot be given to a villa or a record. |
| `user`       | `{ id, name, email } \| null` | The linked user account; null when none.                                                      |
| `villaCount` | `number`                      | How many villas have this engineer.                                                           |
| `version`    | `number`                      | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                |
| `createdAt`  | `string`                      | ISO 8601 instant, UTC.                                                                        |
| `updatedAt`  | `string`                      | ISO 8601 instant, UTC.                                                                        |

#### `ElectricalEngineerUserOptionDto`

| Field      | Type                   | Notes                             |
| ---------- | ---------------------- | --------------------------------- |
| `id`       | `string`               | uuid                              |
| `name`     | `string`               |                                   |
| `email`    | `string`               |                                   |
| `isActive` | `boolean`              | An inactive user cannot sign in.  |
| `engineer` | `{ id, name } \| null` | The engineer it is linked to now. |

#### `ElectricalEngineerOptionDto`

| Field  | Type     | Notes |
| ------ | -------- | ----- |
| `id`   | `string` | uuid  |
| `name` | `string` |       |

**List** `GET /electrical-engineers`. Default sort: `name` ascending.

<!-- query: listElectricalEngineersQuerySchema -->

| Parameter | Type                                            | Notes                                     |
| --------- | ----------------------------------------------- | ----------------------------------------- |
| `page`    | integer, 1 or more (default 1)                  |                                           |
| `limit`   | integer, 1 to 1,000 (default 20)                |                                           |
| `sort`    | `field`, `field:asc` or `field:desc`: see Sorts |                                           |
| `search`  | text, up to 100 characters                      | Matches the name, the phone or the email. |
| `status`  | `ACTIVE`, `INACTIVE`                            | Filter by status.                         |

**Sorts**

<!-- list: ELECTRICAL_ENGINEER_SORT_FIELDS -->

`name`, `createdAt`

**Create** `POST /electrical-engineers`, **change** `PATCH /electrical-engineers/:id`

<!-- body: createElectricalEngineerSchema -->

| Field    | Required | Type                                                                             | Notes                                                                     |
| -------- | -------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `name`   | Yes      | text, 1 to 100 characters                                                        |                                                                           |
| `phone`  | Yes      | text, 5 to 20 characters: digits, spaces, dashes, a leading `+`                  |                                                                           |
| `email`  | No       | email, lower-cased (a party's is optional: `null` or empty for none; not unique) |                                                                           |
| `status` | No       | `ACTIVE` or `INACTIVE`                                                           |                                                                           |
| `userId` | No       | uuid, or `null`                                                                  | The user account to link: signed in, it sees only this engineer's villas. |

<!-- body: updateElectricalEngineerSchema -->

| Field    | Required | Type                                                                             | Notes                                                                     |
| -------- | -------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `name`   | No       | text, 1 to 100 characters                                                        |                                                                           |
| `phone`  | No       | text, 5 to 20 characters: digits, spaces, dashes, a leading `+`                  |                                                                           |
| `email`  | No       | email, lower-cased (a party's is optional: `null` or empty for none; not unique) |                                                                           |
| `status` | No       | `ACTIVE` or `INACTIVE`                                                           |                                                                           |
| `userId` | No       | uuid, or `null`                                                                  | The user account to link: signed in, it sees only this engineer's villas. |

<!-- modules: electrical-engineers -->

**Errors:** `ELECTRICAL_ENGINEER_INACTIVE`, `ELECTRICAL_ENGINEER_IN_USE`, `ELECTRICAL_ENGINEER_NOT_FOUND`, `ENGINEER_USER_ADMIN`, `ENGINEER_USER_TAKEN`, `TRANSFER_SAME_ENGINEER`, `USER_NOT_FOUND`

## Electrical phases

The stages every villa's progress is tracked in (ceiling piping, box fixing, ...), in a fixed order. A villa's progress in a phase is read from its **open works**: the progress of the villa's open work filed under that phase, or 0 when it has none (the phase progress set with `PATCH /villas/:villaId/phases/:elecPhaseId` does not count). A villa's overall progress moves only when a phase is **done**: once the villa's open work for an **active** phase reaches 100, the phase adds its whole `progressRatio` (0 to 100) to the villa, and before that it adds nothing. The ratios are added up and the villa never goes past 100, so a schedule of ratios that adds up to 100 makes a villa with every phase done exactly 100.

- The list is always in `sortOrder`. There is no `sort` and no `search`.
- `GET /elec-phases/options` answers the **active** phases in order, as `ElecPhaseOptionDto`.
- `PUT /elec-phases/order` takes every phase's id once, in the new order, and answers the phases in that order (an array, no `meta`). A list that misses a phase or names one twice is `409 ELEC_PHASES_CHANGED`: reload and reorder again.
- A phase that a villa has progress in cannot be deleted (`ELEC_PHASE_IN_USE`): make it `INACTIVE` instead. The progress of an inactive phase cannot be changed (`ELEC_PHASE_INACTIVE`).
- A new phase shows at 0 in every villa; deactivating one takes it out of the averages.

#### `ElecPhaseDto`

| Field           | Type                   | Notes                                                                                                  |
| --------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `id`            | `string`               | uuid                                                                                                   |
| `name`          | `string`               |                                                                                                        |
| `sortOrder`     | `number`               | Position in the list, from 1.                                                                          |
| `status`        | `ElecPhaseStatusValue` | `ACTIVE` phases take part in a villa's progress; `INACTIVE` ones do not.                               |
| `progressRatio` | `number`               | 0 to 100: what the phase adds to a villa's overall progress once the villa's open work for it is done. |
| `version`       | `number`               | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                         |
| `createdAt`     | `string`               | ISO 8601 instant, UTC.                                                                                 |
| `updatedAt`     | `string`               | ISO 8601 instant, UTC.                                                                                 |

#### `ElecPhaseOptionDto`

| Field  | Type     | Notes |
| ------ | -------- | ----- |
| `id`   | `string` | uuid  |
| `name` | `string` |       |

**Statuses**

<!-- list: ELEC_PHASE_STATUSES -->

`ACTIVE`, `INACTIVE`

**List** `GET /elec-phases`

<!-- query: listElecPhasesQuerySchema -->

| Parameter | Type                             | Notes             |
| --------- | -------------------------------- | ----------------- |
| `page`    | integer, 1 or more (default 1)   |                   |
| `limit`   | integer, 1 to 1,000 (default 20) |                   |
| `status`  | `ACTIVE`, `INACTIVE`             | Filter by status. |

**Create** `POST /elec-phases`, **change** `PATCH /elec-phases/:id`, **reorder** `PUT /elec-phases/order`

<!-- body: createElecPhaseSchema -->

| Field           | Required | Type                      | Notes                                                               |
| --------------- | -------- | ------------------------- | ------------------------------------------------------------------- |
| `name`          | Yes      | text, 1 to 100 characters | Unique, ignoring case (`ELEC_PHASE_NAME_TAKEN`).                    |
| `status`        | No       | `ACTIVE` or `INACTIVE`    | Default `ACTIVE`.                                                   |
| `progressRatio` | No       | integer, 0 to 100         | Default 0. How much the phase counts in a villa's overall progress. |

<!-- body: updateElecPhaseSchema -->

| Field           | Required | Type                      | Notes |
| --------------- | -------- | ------------------------- | ----- |
| `name`          | No       | text, 1 to 100 characters |       |
| `status`        | No       | `ACTIVE` or `INACTIVE`    |       |
| `progressRatio` | No       | integer, 0 to 100         |       |

<!-- body: reorderElecPhasesSchema -->

| Field | Required | Type                                               | Notes                                                           |
| ----- | -------- | -------------------------------------------------- | --------------------------------------------------------------- |
| `ids` | Yes      | array of uuid: every phase, once, in the new order | Must name every phase exactly once, else `ELEC_PHASES_CHANGED`. |

<!-- modules: elec-phases -->

**Errors:** `ELEC_PHASES_CHANGED`, `ELEC_PHASE_IN_USE`, `ELEC_PHASE_NAME_TAKEN`, `ELEC_PHASE_NOT_FOUND`

## Contractors

The firms that build villas. A villa has at most one contractor, and the records written for a villa name only that contractor.

- `GET /contractors/options` answers the **active** contractors only (up to 1,000), as `ContractorOptionDto`.
- An inactive contractor cannot be given to a villa or a record (`CONTRACTOR_INACTIVE`). One linked to villas or records cannot be deleted (`CONTRACTOR_HAS_VILLAS`).
- `GET /contractors/:id/summary` answers the contractor, the figures of their work in the other resources and one page of their villas (`ContractorSummaryDto` and `meta`, with `page`, `limit` and `sort` below); `GET /contractors/:id/summary/export` is its spreadsheet or PDF. Each figures section needs the read permission of its resource and is `null` without it: see the table below. Hide a `null` section; do not show it as zero.
- The contractors can be imported from a spreadsheet ([imports-exports.md](imports-exports.md)).
- **Every import answers the same report**, `{ ok, total, imported, skipped, errors, truncated }`: `skipped` counts the rows left out on purpose (only the open works import skips, the automatic items of an exported file) and is `0` everywhere else. A file that was exported can be imported again as it is, on another environment; it is not an update in place ([imports-exports.md](imports-exports.md#exporting-and-importing-again)).
- **Templates contain dropdowns; the server still validates.** `GET /<resource>/import/template` (same URL and permission) is built when it is downloaded and has dropdowns on the columns that name a record (area, engineer, contractor, villa number) or take a fixed list (status, phase, priority, weather, type, rating, currency), from a hidden last sheet `Lists` that the import never reads. Do not rely on them: every row is checked on upload, and a pasted value is a row error as before. The choices are the texts the import resolves to exactly one record (the villas export's text: the name, `Name, City` or the phone when a name is shared), for active records only, so show the template as built for the moment of download; fetch it again, do not cache it. The columns, the Instructions sheet and the header are unchanged. Anyone with `<resource>:import` sees those names, the phone of a party whose name is shared, and every villa number in the file ([imports-exports.md](imports-exports.md#dropdowns-in-the-template)).

#### `ContractorDto`

| Field        | Type               | Notes                                                                                                 |
| ------------ | ------------------ | ----------------------------------------------------------------------------------------------------- |
| `id`         | `string`           | uuid                                                                                                  |
| `name`       | `string`           |                                                                                                       |
| `phone`      | `string`           | As typed: 5 to 20 characters, digits, spaces and dashes, an optional leading `+`.                     |
| `email`      | `string \| null`   | null when there is none.                                                                              |
| `civilId`    | `string \| null`   | The Kuwaiti Civil ID, 12 digits; null until entered.                                                  |
| `fullName`   | `string \| null`   | The full name, written on the Payment Application form; null until entered (it then writes the name). |
| `status`     | `PartyStatusValue` | `ACTIVE` or `INACTIVE`. An inactive record stays, but cannot be given to a villa or a record.         |
| `villaCount` | `number`           | How many villas use it, counted when read.                                                            |
| `version`    | `number`           | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                        |
| `createdAt`  | `string`           | ISO 8601 instant, UTC.                                                                                |
| `updatedAt`  | `string`           | ISO 8601 instant, UTC.                                                                                |

#### `ContractorOptionDto`

| Field  | Type     | Notes |
| ------ | -------- | ----- |
| `id`   | `string` | uuid  |
| `name` | `string` |       |

#### `ContractorVillaDto`

| Field         | Type             | Notes            |
| ------------- | ---------------- | ---------------- |
| `id`          | `string`         | uuid             |
| `villaNumber` | `string`         |                  |
| `area`        | `string`         | The area's name. |
| `block`       | `string`         |                  |
| `plot`        | `string`         |                  |
| `startDate`   | `string \| null` |                  |
| `targetDate`  | `string \| null` |                  |

#### `ContractorSummaryDto`

| Field          | Type                                                                                                                                                 | Notes                                                                                                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `contractor`   | `{ id: string; name: string; phone: string }`                                                                                                        | The contractor.                                                                                                                                                                                                                      |
| `villaCount`   | `number`                                                                                                                                             | All the contractor's villas, not just this page.                                                                                                                                                                                     |
| `openWorks`    | `{ total: number; byStatus: { NOT_STARTED: number; IN_PROGRESS: number; DELAYED: number; DONE: number }; delayed: number; overdue: number } \| null` | The open works that name this contractor, on any villa (open-works:read). `total` is the sum of `byStatus`; `delayed` is `byStatus.DELAYED`; `overdue` is the open works list's own rule (end date before today, UTC, and not done). |
| `smallWorks`   | `{ total: number; pending: number; done: number; overdue: number; dueSoon: number } \| null`                                                         | The small works of this contractor (small-works:read). `overdue` and `dueSoon` are the small works' deadline rules, in the application time zone, and count pending works only.                                                      |
| `dailyReports` | `{ count: number; lastReportDate: string \| null } \| null`                                                                                          | The daily reports of this contractor (daily-reports:read): how many, and the latest report date (`YYYY-MM-DD`, null with none).                                                                                                      |
| `labour`       | `{ entries: number; totalLabour: number; lastLabourDate: string \| null } \| null`                                                                   | The daily labour rows of this contractor (daily-labour:read): how many rows, the labourers added up over them, and the latest labour date (null with none).                                                                          |
| `villas`       | `ContractorVillaDto[]`                                                                                                                               | One page of the contractor's villas.                                                                                                                                                                                                 |

Every number counts the rows that **name the contractor** (a daily report, a small work and a labour row each carry the contractor; an open work carries it when one was chosen), whatever the villa. A contractor with no work of a kind has zeros and a `null` date, not a `null` section. The administrator sees all four sections; an employee sees the ones whose read permission they hold. `contractors:summary` alone shows the contractor and the villas only.

**List** `GET /contractors`. Default sort: `name` ascending.

<!-- query: listContractorsQuerySchema -->

| Parameter | Type                                            | Notes                                     |
| --------- | ----------------------------------------------- | ----------------------------------------- |
| `page`    | integer, 1 or more (default 1)                  |                                           |
| `limit`   | integer, 1 to 1,000 (default 20)                |                                           |
| `sort`    | `field`, `field:asc` or `field:desc`: see Sorts |                                           |
| `search`  | text, up to 100 characters                      | Matches the name, the phone or the email. |
| `status`  | `ACTIVE`, `INACTIVE`                            | Filter by status.                         |

**Sorts**

<!-- list: CONTRACTOR_SORT_FIELDS -->

`name`, `createdAt`

**Summary** `GET /contractors/:id/summary`. Default sort: `villaNumber` ascending.

<!-- query: contractorSummaryQuerySchema -->

| Parameter | Type                                            | Notes |
| --------- | ----------------------------------------------- | ----- |
| `page`    | integer, 1 or more (default 1)                  |       |
| `limit`   | integer, 1 to 1,000 (default 20)                |       |
| `sort`    | `field`, `field:asc` or `field:desc`: see Sorts |       |

**Summary sorts**

<!-- list: SUMMARY_SORT_FIELDS -->

`villaNumber`, `startDate`, `targetDate`

**Create** `POST /contractors`, **change** `PATCH /contractors/:id`

<!-- body: createContractorSchema -->

| Field      | Required | Type                                                                                              | Notes |
| ---------- | -------- | ------------------------------------------------------------------------------------------------- | ----- |
| `name`     | Yes      | text, 1 to 100 characters                                                                         |       |
| `phone`    | Yes      | text, 5 to 20 characters: digits, spaces, dashes, a leading `+`                                   |       |
| `email`    | No       | email, lower-cased (a party's is optional: `null` or empty for none; not unique)                  |       |
| `civilId`  | No       | text, exactly 12 digits (the Kuwaiti Civil ID); `null` or empty clears it                         |       |
| `fullName` | No       | text, at most 200 characters (written on the Payment Application form); `null` or empty clears it |       |
| `status`   | No       | `ACTIVE` or `INACTIVE`                                                                            |       |

<!-- body: updateContractorSchema -->

| Field      | Required | Type                                                                                              | Notes |
| ---------- | -------- | ------------------------------------------------------------------------------------------------- | ----- |
| `name`     | No       | text, 1 to 100 characters                                                                         |       |
| `phone`    | No       | text, 5 to 20 characters: digits, spaces, dashes, a leading `+`                                   |       |
| `email`    | No       | email, lower-cased (a party's is optional: `null` or empty for none; not unique)                  |       |
| `civilId`  | No       | text, exactly 12 digits (the Kuwaiti Civil ID); `null` or empty clears it                         |       |
| `fullName` | No       | text, at most 200 characters (written on the Payment Application form); `null` or empty clears it |       |
| `status`   | No       | `ACTIVE` or `INACTIVE`                                                                            |       |

<!-- modules: contractors -->

**Errors:** `CONTRACTOR_HAS_VILLAS`, `CONTRACTOR_NOT_FOUND`, `NO_FILE_PROVIDED`

## Villas

The centre of the system: everything else (open works, reports, labour, progress, documents) belongs to a villa.

- A villa has an **area, block and plot** (together unique), a **number** (unique), a civil engineer, optionally an electrical engineer, a contractor, an owner, dates and a budget.
- **Progress is derived, never stored.** `progress` is what the villa's done active phases add up to: each phase whose open work on the villa is at 100 adds its `progressRatio`, at most 100 in all. It is set phase by phase ([phase progress](#phase-progress)).
- Deleting a villa removes everything that belongs to it, in one transaction: its open works, small works, site reports, labour, material deliveries and orders, owner notes, foreman missions, payments, progress payments, variation orders, additional expenses, documents, images, MEW inspection report, phase progress and budget, with their files on disk and their notifications. Daily reports belong to contractors, not to villas, and stay. The audit entry records how many of each went (`before.removed`). Before confirming, `GET /villas/:id/deletion-impact` (needs `villas:delete`) answers `{ data: VillaDeletionImpactDto }`: how many of each would go (`openWorks`, `smallWorks`, `siteReports`, `labour`, `deliveries`, `materialOrders`, `ownerNotes`, `foremanMissions`, `payments`, `progressPayments`, `variationOrders`, `overheadExpenses`, `documents`, `images`, `inspectionReports`).
- `GET /villas/options` answers every villa (up to 1,000) as `VillaOptionDto`, by number, for a picker; `mewFree=true` keeps only the villas not on MEW follow up, not in MEW inspection and not passed (the picker of the MEW Follow up page). `GET /villas/filters` answers the area names, the blocks and the engineers the filters offer.
- One villa (`GET /villas/:id`) is the **detail** (`VillaDetailDto`): it adds the parties' phone numbers, who created it, and the phases with their progress. It needs `villas:detail`, not `villas:read` ([permissions.md](permissions.md)).
- **Villas can be loaded from a spreadsheet** with `villas:import`: `GET /villas/import/template` gives the file and `POST /villas/import` (multipart field `file`, `Idempotency-Key` required, `?dryRun=true` to only check) saves it. The columns are, exactly and in any order, `Villa Number`, `Owner Name`, `Area`, `Block`, `Plot`, `Contractor`, `Electrical Engineer`, `Civil Engineer`, `Start Date`, `Target Date`, `Budget` and `Currency` (the one a file may leave out: without it every budget is in KWD); the villa number, area, block, plot and civil engineer are required. They are the columns of the villas export, so an exported file imports as it is: its `Progress`, `Ready`, `Ready Date` and `Created (UTC)` columns are allowed and ignored. A file is saved whole or not at all, up to 2,000 villas, each as a villa created by hand would be: the same progress rows (one per phase) and the same audit entry. The columns, what each takes and the row errors are in [imports-exports.md](imports-exports.md#villas): numbers typed into the villa number, block, plot or owner are read as text, an area, a contractor or an engineer is found by name (an engineer or contractor also by phone) and never created or guessed, and the budget is in the currency of the `Currency` column (`1234.567` in `KWD`, the default, `1250000.50` in `EGP` or `USD`), saved as `budgetMinor` with that `currency`.

#### `VillaListItemDto`

| Field                       | Type                       | Notes                                                                                                                                                                                                                               |
| --------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | `string`                   | uuid                                                                                                                                                                                                                                |
| `villaNumber`               | `string`                   |                                                                                                                                                                                                                                     |
| `ownerName`                 | `string \| null`           |                                                                                                                                                                                                                                     |
| `workOrderNumber`           | `string \| null`           | The work order (or contract) number, digits only; null until entered.                                                                                                                                                               |
| `villaType`                 | `VillaTypeValue \| null`   | How the villa is built: `ACICO_SYSTEM` or `CONVENTIONAL`. null when it has not been set.                                                                                                                                            |
| `area`                      | `string`                   | The area's name, with its id beside it.                                                                                                                                                                                             |
| `areaId`                    | `string`                   | The area's id.                                                                                                                                                                                                                      |
| `block`                     | `string`                   |                                                                                                                                                                                                                                     |
| `plot`                      | `string`                   |                                                                                                                                                                                                                                     |
| `location`                  | `string`                   | "<area> . <block> . <plot>", as the list shows and sorts it.                                                                                                                                                                        |
| `civilEngineer`             | `Party`                    | `{ id, name }`.                                                                                                                                                                                                                     |
| `electricalEngineer`        | `Party \| null`            | `{ id, name }`, or null.                                                                                                                                                                                                            |
| `contractor`                | `Party \| null`            | `{ id, name }`, or null while none is set.                                                                                                                                                                                          |
| `startDate`                 | `string \| null`           | Calendar days, YYYY-MM-DD.                                                                                                                                                                                                          |
| `targetDate`                | `string \| null`           |                                                                                                                                                                                                                                     |
| `budgetMinor`               | `number \| null`           | The budget in minor units (an integer) with its ISO 4217 currency; both null when there is no budget.                                                                                                                               |
| `currency`                  | `string \| null`           |                                                                                                                                                                                                                                     |
| `progress`                  | `number`                   | Overall progress, 0 to 100: the progress ratios of the active phases whose open work on the villa is done (100) added up, never more than 100 (0 when none is done). Derived on read, never stored.                                 |
| `mewFollowUp`               | `VillaMarkDto \| null`     | Set only by a person (POST /villas/:id/mew-follow-up). null: not on the MEW follow-up list.                                                                                                                                         |
| `mewInspection`             | `VillaMarkDto \| null`     | Set only by a person (POST /villas/:id/mew-inspection). null: not on the MEW inspection list.                                                                                                                                       |
| `mewInspectionPassed`       | `VillaMarkDto \| null`     | Set only by a person (POST /villas/:id/mew-inspection-passed). null: has not passed the MEW inspection.                                                                                                                             |
| `mewAcState`                | `MewStateValue`            | Where the villa's file stands with MEW: NOT_SUBMITTED, RUNNING or APPROVED (PATCH /villas/:id/mew-states).                                                                                                                          |
| `mewElecState`              | `MewStateValue`            |                                                                                                                                                                                                                                     |
| `mewInspectionDate`         | `string \| null`           | The day MEW is to inspect the villa, YYYY-MM-DD; null until it is picked (PATCH /villas/:id/mew-states).                                                                                                                            |
| `electricityConnectionDate` | `string \| null`           | The day MEW connected the villa's electricity, YYYY-MM-DD; null until it is set (PATCH /villas/:id/mew-states, on the MEW inspection passed page). Cleared with the other MEW details when the villa leaves the MEW follow-up list. |
| `workStop`                  | `VillaWorkStopDto \| null` | Set by a person with `villas:stop` (POST /villas/:id/work-stop). null: the villa is working. While set, no work or payment can be added to it (409 VILLA_WORK_STOPPED).                                                             |
| `version`                   | `number`                   | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                                                                                                                                                      |
| `createdAt`                 | `string`                   | ISO 8601 instant, UTC.                                                                                                                                                                                                              |
| `updatedAt`                 | `string`                   | ISO 8601 instant, UTC.                                                                                                                                                                                                              |

#### `VillaDetailDto`

| Field                       | Type                                  | Notes                                                                                                                                                                                                                               |
| --------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | `string`                              | uuid                                                                                                                                                                                                                                |
| `villaNumber`               | `string`                              |                                                                                                                                                                                                                                     |
| `ownerName`                 | `string \| null`                      |                                                                                                                                                                                                                                     |
| `workOrderNumber`           | `string \| null`                      | The work order (or contract) number, digits only; null until entered.                                                                                                                                                               |
| `villaType`                 | `VillaTypeValue \| null`              | `ACICO_SYSTEM` or `CONVENTIONAL`, or null.                                                                                                                                                                                          |
| `area`                      | `string`                              | The area's name, with its id beside it.                                                                                                                                                                                             |
| `areaId`                    | `string`                              |                                                                                                                                                                                                                                     |
| `block`                     | `string`                              |                                                                                                                                                                                                                                     |
| `plot`                      | `string`                              |                                                                                                                                                                                                                                     |
| `location`                  | `string`                              | "<area> . <block> . <plot>", as the list shows and sorts it.                                                                                                                                                                        |
| `startDate`                 | `string \| null`                      | Calendar days, YYYY-MM-DD.                                                                                                                                                                                                          |
| `targetDate`                | `string \| null`                      |                                                                                                                                                                                                                                     |
| `budgetMinor`               | `number \| null`                      | The budget in minor units (an integer) with its ISO 4217 currency; both null when there is no budget.                                                                                                                               |
| `currency`                  | `string \| null`                      |                                                                                                                                                                                                                                     |
| `progress`                  | `number`                              | Overall progress, 0 to 100: the progress ratios of the active phases whose open work on the villa is done (100) added up, never more than 100 (0 when none is done). Derived on read, never stored.                                 |
| `mewFollowUp`               | `VillaMarkDto \| null`                | Set only by a person (POST /villas/:id/mew-follow-up). null: not on the MEW follow-up list.                                                                                                                                         |
| `mewInspection`             | `VillaMarkDto \| null`                | Set only by a person (POST /villas/:id/mew-inspection). null: not on the MEW inspection list.                                                                                                                                       |
| `mewInspectionPassed`       | `VillaMarkDto \| null`                | Set only by a person (POST /villas/:id/mew-inspection-passed). null: has not passed the MEW inspection.                                                                                                                             |
| `mewAcState`                | `MewStateValue`                       | Where the villa's file stands with MEW: NOT_SUBMITTED, RUNNING or APPROVED (PATCH /villas/:id/mew-states).                                                                                                                          |
| `mewElecState`              | `MewStateValue`                       |                                                                                                                                                                                                                                     |
| `mewInspectionDate`         | `string \| null`                      | The day MEW is to inspect the villa, YYYY-MM-DD; null until it is picked (PATCH /villas/:id/mew-states).                                                                                                                            |
| `electricityConnectionDate` | `string \| null`                      | The day MEW connected the villa's electricity, YYYY-MM-DD; null until it is set (PATCH /villas/:id/mew-states, on the MEW inspection passed page). Cleared with the other MEW details when the villa leaves the MEW follow-up list. |
| `workStop`                  | `VillaWorkStopDto \| null`            | Set by a person with `villas:stop` (POST /villas/:id/work-stop). null: the villa is working. While set, no work or payment can be added to it (409 VILLA_WORK_STOPPED).                                                             |
| `version`                   | `number`                              | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                                                                                                                                                      |
| `createdAt`                 | `string`                              | ISO 8601 instant, UTC.                                                                                                                                                                                                              |
| `updatedAt`                 | `string`                              | ISO 8601 instant, UTC.                                                                                                                                                                                                              |
| `civilEngineer`             | `Party & { phone: string }`           | `{ id, name, phone }`.                                                                                                                                                                                                              |
| `electricalEngineer`        | `(Party & { phone: string }) \| null` | `{ id, name, phone }`, or null.                                                                                                                                                                                                     |
| `contractor`                | `(Party & { phone: string }) \| null` | `{ id, name, phone }`, or null.                                                                                                                                                                                                     |
| `createdBy`                 | `{ id: string; name: string }`        | `{ id, name }`.                                                                                                                                                                                                                     |
| `phaseCount`                | `number`                              | How many active phases the progress is averaged over.                                                                                                                                                                               |
| `phases`                    | `VillaPhaseDto[]`                     | The active phases, in display order, each with the villa's progress in it and its latest change.                                                                                                                                    |

#### `VillaMarkDto`

| Field | Type            | Notes                                            |
| ----- | --------------- | ------------------------------------------------ |
| `at`  | `string`        | ISO 8601 instant when the mark was put on.       |
| `by`  | `Party \| null` | Who marked it, or null if that user was deleted. |

#### `VillaWorkStopDto`

| Field    | Type            | Notes                                              |
| -------- | --------------- | -------------------------------------------------- |
| `at`     | `string`        | ISO 8601 instant when the work was stopped.        |
| `by`     | `Party \| null` | Who stopped it, or null if that user was deleted.  |
| `reason` | `string`        | Why, as written when stopping it (1 to 500 chars). |

#### `VillaOptionDto`

| Field         | Type     | Notes |
| ------------- | -------- | ----- |
| `id`          | `string` | uuid  |
| `villaNumber` | `string` |       |

#### `VillaFiltersDto`

| Field                 | Type       | Notes                                                                     |
| --------------------- | ---------- | ------------------------------------------------------------------------- |
| `areas`               | `string[]` | The distinct area names.                                                  |
| `blocks`              | `string[]` | The distinct blocks.                                                      |
| `civilEngineers`      | `Party[]`  | The civil engineers with at least one villa, active or not, by name.      |
| `electricalEngineers` | `Party[]`  | The electrical engineers with at least one villa, active or not, by name. |

A villa as the list shows it (the `data` of one item):

<!-- shape: VillaListItemDto -->

```json
{
  "id": "3b0f6c1e-8a46-4f0e-9a37-0c7c2f6d51aa",
  "villaNumber": "V-014",
  "ownerName": "Karim Fawzy",
  "workOrderNumber": "10786",
  "villaType": "ACICO_SYSTEM",
  "area": "New Cairo",
  "areaId": "9d1a52f0-2b7e-4d6a-8c1f-5b3e7a90c412",
  "block": "B2",
  "plot": "14",
  "location": "New Cairo . B2 . 14",
  "civilEngineer": { "id": "c1c0b0a0-1111-4a2b-8c3d-4e5f60718293", "name": "Eng. Mona Adel" },
  "electricalEngineer": { "id": "d2d1c1b1-2222-4b3c-9d4e-5f6071829304", "name": "Eng. Hamdy Salah" },
  "contractor": { "id": "e3e2d2c2-3333-4c4d-8e5f-607182930415", "name": "Nile Contracting" },
  "startDate": "2026-01-15",
  "targetDate": "2026-09-30",
  "budgetMinor": 1250500,
  "currency": "KWD",
  "progress": 42.5,
  "mewFollowUp": {
    "at": "2026-03-05T11:00:00.000Z",
    "by": { "id": "6f1c1c1e-3a52-4c0e-9d57-2a3a3f0f9a11", "name": "Mona Adel" }
  },
  "mewInspection": {
    "at": "2026-03-06T09:00:00.000Z",
    "by": { "id": "6f1c1c1e-3a52-4c0e-9d57-2a3a3f0f9a11", "name": "Mona Adel" }
  },
  "mewInspectionPassed": {
    "at": "2026-03-07T10:00:00.000Z",
    "by": { "id": "6f1c1c1e-3a52-4c0e-9d57-2a3a3f0f9a11", "name": "Mona Adel" }
  },
  "mewAcState": "RUNNING",
  "mewElecState": "NOT_SUBMITTED",
  "mewInspectionDate": "2026-12-01",
  "electricityConnectionDate": null,
  "workStop": {
    "at": "2026-03-10T09:00:00.000Z",
    "by": { "id": "6f1c1c1e-3a52-4c0e-9d57-2a3a3f0f9a11", "name": "Mona Adel" },
    "reason": "The owner has not paid the third payment"
  },
  "version": 3,
  "createdAt": "2026-01-10T08:00:00.000Z",
  "updatedAt": "2026-03-01T09:30:00.000Z"
}
```

In this example `1250500` is 1,250.500 KWD: the dinar has three decimals, so `budgetMinor` counts fils, 1,000 to the dinar.

**List** `GET /villas`. Default sort: `location` ascending. Villas without a target date come last when sorting by it.

<!-- query: listVillasQuerySchema -->

| Parameter              | Type                                            | Notes                                                                                                                                    |
| ---------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `page`                 | integer, 1 or more (default 1)                  |                                                                                                                                          |
| `limit`                | integer, 1 to 1,000 (default 20)                |                                                                                                                                          |
| `sort`                 | `field`, `field:asc` or `field:desc`: see Sorts |                                                                                                                                          |
| `area`                 | text, up to 50 characters                       | An area's name (any case) or its id. `areaId` is the exact form.                                                                         |
| `areaId`               | uuid                                            |                                                                                                                                          |
| `block`                | text, up to 50 characters                       |                                                                                                                                          |
| `plot`                 | text, up to 50 characters                       |                                                                                                                                          |
| `civilEngineerId`      | uuid                                            |                                                                                                                                          |
| `electricalEngineerId` | uuid                                            |                                                                                                                                          |
| `contractorId`         | uuid                                            |                                                                                                                                          |
| `mewFollowUp`          | `true` or `false`                               | `true`: on the MEW follow-up list. `false`: not on it.                                                                                   |
| `mewInspection`        | `true` or `false`                               | `true`: on the MEW inspection list. `false`: not on it.                                                                                  |
| `mewInspectionPassed`  | `true` or `false`                               | `true`: passed the MEW inspection. `false`: not passed. The MEW inspection page asks for `mewInspection=true&mewInspectionPassed=false`. |
| `villaType`            | `ACICO_SYSTEM` or `CONVENTIONAL`                | Only villas of this type.                                                                                                                |
| `startFrom`            | date `YYYY-MM-DD`                               | Villas whose start date is on or after this day.                                                                                         |
| `startTo`              | date `YYYY-MM-DD`                               | On or before this day.                                                                                                                   |
| `targetFrom`           | date `YYYY-MM-DD`                               | Villas whose target date is on or after this day.                                                                                        |
| `targetTo`             | date `YYYY-MM-DD`                               | On or before this day.                                                                                                                   |
| `search`               | text, up to 100 characters                      | Matches the villa number, the owner, or the name of the civil or the electrical engineer.                                                |

**Sorts**

<!-- list: VILLA_SORT_FIELDS -->

`location`, `targetDate`, `villaNumber`, `progress`, `createdAt`

**Create** `POST /villas`, **change** `PATCH /villas/:id` (at least one field; `If-Match` optional)

<!-- body: createVillaSchema -->

| Field                  | Required | Type                                                                               | Notes                                                                                                                              |
| ---------------------- | -------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `villaNumber`          | Yes      | string, min 1, max 50                                                              | Unique (`VILLA_NUMBER_TAKEN`).                                                                                                     |
| `ownerName`            | No       | text, 1 to 120 characters, or `null`                                               |                                                                                                                                    |
| `villaType`            | No       | `ACICO_SYSTEM` or `CONVENTIONAL`, or `null`                                        | How the villa is built. Missing or null: not set.                                                                                  |
| `areaId`               | Yes      | uuid                                                                               |                                                                                                                                    |
| `block`                | Yes      | string, min 1, max 50                                                              |                                                                                                                                    |
| `plot`                 | Yes      | string, min 1, max 50                                                              | Area, block and plot together are unique (`VILLA_PLOT_TAKEN`).                                                                     |
| `civilEngineerId`      | Yes      | uuid                                                                               | Must be an active civil engineer.                                                                                                  |
| `electricalEngineerId` | No       | uuid, or `null`                                                                    | Must be an active electrical engineer.                                                                                             |
| `contractorId`         | No       | uuid, or `null`                                                                    | Must be an active contractor.                                                                                                      |
| `startDate`            | No       | date `YYYY-MM-DD`, or `null`                                                       |                                                                                                                                    |
| `targetDate`           | No       | date `YYYY-MM-DD`, or `null`                                                       | Not before the start date.                                                                                                         |
| `budgetMinor`          | No       | integer 0 to 9,007,199,254,740,991 (minor units), or `null`                        | The budget in minor units (fils for KWD, piastres for EGP, cents for USD). `budgetMinor` and `currency` are both set or both null. |
| `currency`             | No       | ISO 4217 code, 3 capital letters (default `KWD` when a budget is sent without one) |                                                                                                                                    |

<!-- body: updateVillaSchema -->

| Field                  | Required | Type                                                                               | Notes                                       |
| ---------------------- | -------- | ---------------------------------------------------------------------------------- | ------------------------------------------- |
| `villaNumber`          | No       | string, min 1, max 50                                                              |                                             |
| `ownerName`            | No       | text, 1 to 120 characters, or `null`                                               |                                             |
| `villaType`            | No       | `ACICO_SYSTEM` or `CONVENTIONAL`, or `null`                                        |                                             |
| `areaId`               | No       | uuid                                                                               |                                             |
| `block`                | No       | string, min 1, max 50                                                              |                                             |
| `plot`                 | No       | string, min 1, max 50                                                              |                                             |
| `civilEngineerId`      | No       | uuid                                                                               |                                             |
| `electricalEngineerId` | No       | uuid, or `null`                                                                    |                                             |
| `contractorId`         | No       | uuid, or `null`                                                                    | The villa's own contractor; must be active. |
| `startDate`            | No       | date `YYYY-MM-DD`, or `null`                                                       |                                             |
| `targetDate`           | No       | date `YYYY-MM-DD`, or `null`                                                       |                                             |
| `budgetMinor`          | No       | integer 0 to 9,007,199,254,740,991 (minor units), or `null`                        |                                             |
| `currency`             | No       | ISO 4217 code, 3 capital letters (default `KWD` when a budget is sent without one) |                                             |

<!-- modules: villas -->

**Errors:** `AREA_NOT_FOUND`, `CIVIL_ENGINEER_INACTIVE`, `CIVIL_ENGINEER_NOT_FOUND`, `CONTRACTOR_INACTIVE`, `CONTRACTOR_NOT_FOUND`, `ELECTRICAL_ENGINEER_INACTIVE`, `ELECTRICAL_ENGINEER_NOT_FOUND`, `IMPORT_DATA_CHANGED`, `NO_FILE_PROVIDED`, `VILLA_ALREADY_MEW_FOLLOW_UP`, `VILLA_ALREADY_MEW_INSPECTION`, `VILLA_ALREADY_MEW_INSPECTION_PASSED`, `VILLA_ALREADY_WORK_STOPPED`, `VILLA_ENGINEER_OUT_OF_SCOPE`, `VILLA_MEW_NOT_APPROVED`, `VILLA_NOT_FOUND`, `VILLA_NOT_MEW_FOLLOW_UP`, `VILLA_NOT_MEW_INSPECTION`, `VILLA_NOT_MEW_INSPECTION_PASSED`, `VILLA_NOT_WORK_STOPPED`, `VILLA_NUMBER_TAKEN`, `VILLA_PLOT_TAKEN`, `VILLA_VARIATION_ORDERS_PENDING`

### Phase progress

How far a villa has got in one electrical phase. `PATCH /villas/:villaId/phases/:elecPhaseId` sets it and answers the new state with the villa's overall progress.

- The row has its **own** version: `If-Match` carries `PhaseProgressDto.version` (from the villa detail's `phases`), not the villa's version.
- A phase at 100 is done (`state: DONE`); moving it back below 100 reopens it. A change above 0 creates (and later keeps in step) the automatic open work of that villa and phase (`source: PHASE`), see [open works](#open-works).
- The progress of an inactive phase cannot be changed (`ELEC_PHASE_INACTIVE`). It needs `villas:progress`.

#### `PhaseProgressDto`

| Field         | Type            | Notes                                                                |
| ------------- | --------------- | -------------------------------------------------------------------- |
| `elecPhaseId` | `string`        | The electrical phase.                                                |
| `name`        | `string`        | The phase's name.                                                    |
| `order`       | `number`        | The phase's place in the list (its sortOrder).                       |
| `progress`    | `number`        | 0 to 100.                                                            |
| `state`       | `ProgressState` | `NOT_STARTED` at 0, `DONE` at 100, `IN_PROGRESS` between.            |
| `version`     | `number`        | The version of the progress row: what the update's If-Match carries. |

#### `VillaPhaseDto`

| Field         | Type                         | Notes                                                                                                                                                                                                         |
| ------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `elecPhaseId` | `string`                     | The electrical phase.                                                                                                                                                                                         |
| `name`        | `string`                     | The phase's name.                                                                                                                                                                                             |
| `order`       | `number`                     | The phase's place in the list (its sortOrder).                                                                                                                                                                |
| `progress`    | `number`                     | 0 to 100, from the villa's open works under the phase.                                                                                                                                                        |
| `state`       | `ProgressState`              | `NOT_STARTED` at 0, `DONE` at 100, `IN_PROGRESS` between.                                                                                                                                                     |
| `version`     | `number`                     | The version of the progress row: what the update's If-Match carries.                                                                                                                                          |
| `lastChange`  | `PhaseLastChangeDto \| null` | The latest progress change of the villa's open works under the phase (set on create, import, and an edit that changes the progress or moves the work to another phase). Null when the phase has no open work. |

#### `PhaseLastChangeDto`

| Field | Type                   | Notes                                          |
| ----- | ---------------------- | ---------------------------------------------- |
| `at`  | `string`               | ISO 8601 instant of the change.                |
| `by`  | `{ id, name } \| null` | Who made it, or null if that user was deleted. |

#### `PhaseProgressUpdateDto`

| Field           | Type            | Notes                                                                  |
| --------------- | --------------- | ---------------------------------------------------------------------- |
| `elecPhaseId`   | `string`        | The electrical phase.                                                  |
| `name`          | `string`        | The phase's name.                                                      |
| `order`         | `number`        | The phase's place in the list (its sortOrder).                         |
| `progress`      | `number`        | 0 to 100.                                                              |
| `state`         | `ProgressState` | `NOT_STARTED` at 0, `DONE` at 100, `IN_PROGRESS` between.              |
| `version`       | `number`        | The version of the progress row: what the update's If-Match carries.   |
| `villaProgress` | `number`        | The villa's overall progress after the change (0 to 100, one decimal). |
| `phaseCount`    | `number`        | How many active phases it is averaged over.                            |

**States**

<!-- list: PROGRESS_STATES -->

`NOT_STARTED`, `IN_PROGRESS`, `DONE`

**Set** `PATCH /villas/:villaId/phases/:elecPhaseId`

<!-- body: updatePhaseProgressSchema -->

| Field      | Required | Type              | Notes                                                                |
| ---------- | -------- | ----------------- | -------------------------------------------------------------------- |
| `progress` | Yes      | integer, 0 to 100 | A move to 100 marks the phase done; a move away from 100 reopens it. |

<!-- modules: villa-progress -->

**Errors:** `ELEC_PHASE_INACTIVE`, `ELEC_PHASE_NOT_FOUND`, `VILLA_NOT_FOUND`

### Villa documents

PDF files attached to a villa (a contract, a permit). `POST /villas/:villaId/documents` takes `multipart/form-data` with one file in the field `file`; `GET /villas/:villaId/documents` answers an array of `VillaDocumentDto` (no `meta`); `GET /villa-documents/:id/download` answers the PDF as an attachment; `DELETE /villa-documents/:id` answers `204`.

- Only PDF is accepted, decided by the file's first bytes, not its name or its declared type (`INVALID_FILE_TYPE`).
- At most 25 MB a file (`FILE_TOO_LARGE`, 413) and 10 documents per villa (`VILLA_DOCUMENT_LIMIT`), unless the server is configured otherwise ([operations.md](operations.md#environment)).
- Only one file per request (`TOO_MANY_FILES`), and a request with none is `NO_FILE_PROVIDED`.

#### `VillaDocumentDto`

| Field          | Type                           | Notes                               |
| -------------- | ------------------------------ | ----------------------------------- |
| `id`           | `string`                       | uuid                                |
| `villaId`      | `string`                       | The villa it belongs to.            |
| `originalName` | `string`                       | The file's name as it was uploaded. |
| `sizeBytes`    | `number`                       | Size of the PDF in bytes.           |
| `mimeType`     | `string`                       | `application/pdf`.                  |
| `uploadedBy`   | `{ id: string; name: string }` | `{ id, name }`.                     |
| `createdAt`    | `string`                       | ISO 8601 instant, UTC.              |

<!-- modules: villa-documents -->

**Errors:** `FILE_LINK_INVALID`, `FILE_NOT_FOUND`, `FILE_TOO_LARGE`, `INVALID_FILE_TYPE`, `NO_FILE_PROVIDED`, `TOO_MANY_FILES`, `VILLA_DOCUMENT_LIMIT`, `VILLA_NOT_FOUND`

### Villa important notes

Short notes about a villa that everyone opening it should see (the Important Notes section of the villa page). `GET /villas/:villaId/notes` (`villas:detail`) answers an array of `VillaNoteDto`, the newest first (no `meta`). `POST /villas/:villaId/notes` takes `{ text }` and answers `201` with the note; `PATCH /villa-notes/:id` takes `{ text }`; `DELETE /villa-notes/:id` answers `204`. The three changes need `villas:update`.

- `text` is trimmed, 1 to 2000 characters (`validation.villaNoteTextLength`).
- A note goes with its villa when the villa is deleted.

#### `VillaNoteDto`

| Field       | Type                                   | Notes                                             |
| ----------- | -------------------------------------- | ------------------------------------------------- |
| `id`        | `string`                               | uuid                                              |
| `villaId`   | `string`                               | The villa it belongs to.                          |
| `text`      | `string`                               | The note.                                         |
| `createdBy` | `{ id: string; name: string } \| null` | Who added it; null when that user was deleted.    |
| `createdAt` | `string`                               | ISO 8601 instant, UTC.                            |
| `updatedAt` | `string`                               | ISO 8601 instant, UTC; changes when it is edited. |

<!-- modules: villa-notes -->

**Errors:** `VILLA_NOT_FOUND`, `VILLA_NOTE_NOT_FOUND`

### To-dos

The team's to-dos (the To-dos and Done To-dos pages). `GET /todos` answers a page of `TodoDto` and `meta` (`search` looks in the text and the villa number; `done=false` is the open list, `done=true` the done one; `villaId`, `priority`, `overdue=true`; `sort` one of `createdAt`, `dueDate`, `priority`, `text`, `doneAt`, the soonest due first by default). `PATCH /todos/:id` also checks a to-do as done (`done: true`) and back (`done: false`). Never by a user linked to an electrical engineer.

<!-- body: createTodoSchema -->

| Field      | Required | Type                       | Notes                                         |
| ---------- | -------- | -------------------------- | --------------------------------------------- |
| `text`     | Yes      | text, 1 to 4000 characters |                                               |
| `villaId`  | No       | uuid, or `null`            | The villa it is about; none: a general to-do. |
| `dueDate`  | No       | `YYYY-MM-DD`, or `null`    |                                               |
| `priority` | No       | `LOW`, `MEDIUM` or `HIGH`  | `MEDIUM` when left out.                       |

<!-- body: updateTodoSchema -->

| Field      | Required | Type                       | Notes                       |
| ---------- | -------- | -------------------------- | --------------------------- |
| `text`     | No       | text, 1 to 4000 characters |                             |
| `villaId`  | No       | uuid, or `null`            |                             |
| `dueDate`  | No       | `YYYY-MM-DD`, or `null`    |                             |
| `priority` | No       | `LOW`, `MEDIUM` or `HIGH`  |                             |
| `done`     | No       | boolean                    | Checks it as done, or back. |

#### `TodoDto`

| Field       | Type                                                            | Notes                                                          |
| ----------- | --------------------------------------------------------------- | -------------------------------------------------------------- |
| `id`        | `string`                                                        | uuid                                                           |
| `text`      | `string`                                                        |                                                                |
| `villa`     | `{ id: string; villaNumber: string; location: string } \| null` | null: a general to-do.                                         |
| `dueDate`   | `string \| null`                                                | `YYYY-MM-DD`.                                                  |
| `priority`  | `string`                                                        | `LOW`, `MEDIUM` or `HIGH`.                                     |
| `done`      | `boolean`                                                       |                                                                |
| `doneAt`    | `string \| null`                                                | ISO 8601 instant, UTC.                                         |
| `overdue`   | `boolean`                                                       | Not done, and its due day is before today (in `APP_TIMEZONE`). |
| `createdBy` | `{ id: string; name: string } \| null`                          | null when that user was deleted.                               |
| `version`   | `number`                                                        | Send it back as `If-Match`.                                    |
| `createdAt` | `string`                                                        | ISO 8601 instant, UTC.                                         |
| `updatedAt` | `string`                                                        | ISO 8601 instant, UTC.                                         |

<!-- modules: todos -->

**Errors:** `TODO_NOT_FOUND`, `VILLA_NOT_FOUND`

### Villa site images

`GET /villas/:villaId/images` answers `{ data: VillaImageDto[] }`, the newest first. `POST /villas/:villaId/images` takes photos (multipart, each named `file`, up to 20; JPEG or PNG, told by the content; up to 200 on a villa) and answers the villa's images (201). `GET /villa-images/:id/file` sends one image inline (the app fetches it with the session and shows it). `DELETE /villa-images/:id` removes one (204). They need the villa documents' permissions: `villa-documents:download`, `:upload` and `:delete`.

#### `VillaImageDto`

| Field        | Type                   | Notes                                          |
| ------------ | ---------------------- | ---------------------------------------------- |
| `id`         | `string`               | UUID.                                          |
| `villaId`    | `string`               | The villa.                                     |
| `name`       | `string`               | The file name.                                 |
| `mime`       | `string`               | `image/jpeg` or `image/png`.                   |
| `size`       | `number`               | Size in bytes.                                 |
| `uploadedBy` | `{ id, name } \| null` | Who added it; null when that user was deleted. |
| `uploadedAt` | `string`               | ISO 8601 instant, UTC.                         |

<!-- modules: villa-images -->

**Errors:** `INVALID_FILE_TYPE`, `NO_FILE_PROVIDED`, `VILLA_IMAGE_LIMIT`, `VILLA_IMAGE_NOT_FOUND`, `VILLA_NOT_FOUND`

### MEW inspection report

A villa's MEW inspection report, uploaded from the MEW Inspection list: one PDF per villa, a new upload replaces it.

- `GET /mew-inspection-reports?villaIds=a,b,c` (needs `villas:read`) answers `{ data: MewReportDto[] }`: the reports of those villas (up to 200 ids), a villa without one is simply missing.
- `GET /villas/:villaId/mew-inspection-report/file` (needs `villas:read`) sends the PDF inline; none is `MEW_REPORT_NOT_FOUND`.
- `POST /villas/:villaId/mew-inspection-report` (needs `villas:inspection`) takes the PDF (multipart, named `file`; told by its content, anything else is `INVALID_FILE_TYPE`) and answers `{ data: MewReportDto }` (201). The old file is removed.
- `DELETE /villas/:villaId/mew-inspection-report` (needs `villas:inspection`) removes it (204).

#### `MewReportDto`

| Field        | Type                   | Notes                                             |
| ------------ | ---------------------- | ------------------------------------------------- |
| `villaId`    | `string`               | The villa.                                        |
| `name`       | `string`               | The file name.                                    |
| `size`       | `number`               | Size in bytes.                                    |
| `uploadedBy` | `{ id, name } \| null` | Who uploaded it; null when that user was deleted. |
| `uploadedAt` | `string`               | ISO 8601 instant, UTC.                            |

<!-- modules: mew-inspection-reports -->

**Errors:** `INVALID_FILE_TYPE`, `MEW_REPORT_NOT_FOUND`, `NO_FILE_PROVIDED`, `VILLA_NOT_FOUND`

### Villa budget

`GET /villas/:villaId/finance` and `PUT /villas/:villaId/finance` answer `{ data: VillaFinanceDto }` with the row's version in `ETag`. The PUT takes any of `budgetMinor` (the villa's own budget, saved in KWD; it moves the villa's version on), `workOrderMinor`, `materialsMinor`, `pettyCashMinor` (KWD fils, 0 or more), `workOrderNumber` (the villa's work order or contract number, digits only, 1 to 20 of them, for the Payment Application form; it is kept on the villa and moves the villa's version on, like the budget), `salaryShareBp` (the villa's share of the Department Overhead monthly salaries in hundredths of a percent, 0 to 10000; all villas together at most 10000, or `SALARY_SHARE_OVER_LIMIT`); null clears one; at least one. The salaries are not typed: `salariesMinor` is worked out from the share. Before the first save the version is 0 and the PUT is sent without If-Match; two first saves at once answer the second `VERSION_CONFLICT`.

#### `VillaFinanceDto`

| Field                   | Type                   | Notes                                                                                                                  |
| ----------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `villaId`               | `string`               | The villa.                                                                                                             |
| `budgetMinor`           | `number \| null`       | The villa's budget (edited with the villa).                                                                            |
| `currency`              | `string \| null`       | The budget's currency.                                                                                                 |
| `variationOrdersMinor`  | `number`               | Every variation order of the villa added up (pending and paid), KWD fils; 0 when none.                                 |
| `totalBudgetMinor`      | `number \| null`       | Budget plus variation orders; null when there is neither, or the budget is not in KWD.                                 |
| `workOrderMinor`        | `number \| null`       | Work order value, KWD fils; null when not entered.                                                                     |
| `workOrderNumber`       | `string \| null`       | The villa's work order (or contract) number, digits only; null when not entered.                                       |
| `salaryShareBp`         | `number \| null`       | The villa's share of the Department Overhead monthly salaries, hundredths of a percent (2500 = 25%); null without one. |
| `overheadSalariesMinor` | `number`               | The Department Overhead monthly salaries added up (every employee).                                                    |
| `salariesMinor`         | `number \| null`       | Salaries, KWD fils: the share of the overhead salaries, rounded to the fils; null without a share.                     |
| `materialsMinor`        | `number \| null`       | Material values, KWD fils.                                                                                             |
| `pettyCashMinor`        | `number \| null`       | Petty cash, KWD fils.                                                                                                  |
| `expensesMinor`         | `number`               | The villa's additional expenses (Department Overhead) added up, KWD fils; 0 when none.                                 |
| `totalCostsMinor`       | `number`               | The five costs added up (those not entered count as 0).                                                                |
| `remainingMinor`        | `number \| null`       | Total budget minus the costs (negative when over); null without a total budget.                                        |
| `version`               | `number`               | The finance row's version, 0 before the first save.                                                                    |
| `updatedAt`             | `string \| null`       | When it was last saved.                                                                                                |
| `updatedBy`             | `{ id, name } \| null` | Who saved it last.                                                                                                     |

`GET /villa-finance` answers `{ data: VillaFinanceListItemDto[], meta, summary: VillaFinanceSummaryDto }` (page, `search` in the villa number and the location, `sort` of `villaNumber` (default), `totalBudget`, `totalCosts` or `remaining` with `:asc` or `:desc`; villas without the figure go last).

#### `VillaFinanceListItemDto`

The fields of `VillaFinanceDto`, and the villa.

| Field                   | Type                            | Notes                                                                                                                  |
| ----------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `villa`                 | `{ id, villaNumber, location }` | The villa.                                                                                                             |
| `villaId`               | `string`                        | The villa's id.                                                                                                        |
| `budgetMinor`           | `number \| null`                | The villa's budget.                                                                                                    |
| `currency`              | `string \| null`                | Its currency.                                                                                                          |
| `variationOrdersMinor`  | `number`                        | Its variation orders added up.                                                                                         |
| `totalBudgetMinor`      | `number \| null`                | Budget plus variation orders.                                                                                          |
| `workOrderMinor`        | `number \| null`                | Work order value.                                                                                                      |
| `workOrderNumber`       | `string \| null`                | The villa's work order (or contract) number, digits only; null when not entered.                                       |
| `salaryShareBp`         | `number \| null`                | The villa's share of the Department Overhead monthly salaries, hundredths of a percent (2500 = 25%); null without one. |
| `overheadSalariesMinor` | `number`                        | The Department Overhead monthly salaries added up (every employee).                                                    |
| `salariesMinor`         | `number \| null`                | Salaries (the share of the overhead salaries).                                                                         |
| `materialsMinor`        | `number \| null`                | Material values.                                                                                                       |
| `pettyCashMinor`        | `number \| null`                | Petty cash.                                                                                                            |
| `expensesMinor`         | `number`                        | Additional expenses.                                                                                                   |
| `totalCostsMinor`       | `number`                        | The five costs added up.                                                                                               |
| `remainingMinor`        | `number \| null`                | Total budget minus the costs.                                                                                          |
| `version`               | `number`                        | The finance row's version (0 before the first save).                                                                   |
| `updatedAt`             | `string \| null`                | When it was last saved.                                                                                                |
| `updatedBy`             | `{ id, name } \| null`          | Who saved it last.                                                                                                     |

#### `VillaFinanceSummaryDto`

| Field                   | Type     | Notes                                                                                                 |
| ----------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `villaCount`            | `number` | Villas the search matches (all pages).                                                                |
| `budgetMinor`           | `number` | Their budgets added up (KWD ones).                                                                    |
| `variationOrdersMinor`  | `number` | Their variation orders added up.                                                                      |
| `totalBudgetMinor`      | `number` | Their total budgets added up.                                                                         |
| `totalCostsMinor`       | `number` | Their costs added up.                                                                                 |
| `remainingMinor`        | `number` | Their remainders added up.                                                                            |
| `overBudgetCount`       | `number` | Villas whose costs are over their total budget.                                                       |
| `overheadSalariesMinor` | `number` | The Department Overhead monthly salaries added up.                                                    |
| `allocatedShareBp`      | `number` | The salary shares of every villa added up (all villas, not only the search), hundredths of a percent. |

<!-- modules: villa-finance -->

**Errors:** `SALARY_SHARE_OVER_LIMIT`, `VILLA_NOT_FOUND`

### Department overhead

`GET /overhead-employees` answers `{ data: OverheadEmployeeDto[], meta, totals: OverheadTotalsDto }` (page, `search` in the name and the role, `sort` of `name` (default), `role`, `salary` or `createdAt` with `:asc` or `:desc`). `GET`, `POST` and `PATCH /overhead-employees/:id` answer `{ data: OverheadEmployeeDto }` with the version in `ETag`. `POST` takes `name` (1 to 120 characters), `role` (one of `ENGINEER`, `FOREMAN`, `WORKER`, `DRIVER`, `OTHER`; the page shows it translated) and `salaryMinor` (the monthly salary in KWD fils, a whole number, 0 or more); `PATCH` takes any of them. Every route needs its own `overhead:*` permission.

#### `OverheadEmployeeDto`

| Field         | Type     | Notes                                                                       |
| ------------- | -------- | --------------------------------------------------------------------------- |
| `id`          | `string` | UUID.                                                                       |
| `name`        | `string` | The employee's name.                                                        |
| `role`        | `string` | `ENGINEER`, `FOREMAN`, `WORKER`, `DRIVER` or `OTHER`, picked from the list. |
| `salaryMinor` | `number` | Monthly salary, KWD fils (1 KWD = 1000).                                    |
| `version`     | `number` | Row version, for If-Match.                                                  |
| `createdAt`   | `string` | ISO 8601 instant, UTC.                                                      |
| `updatedAt`   | `string` | ISO 8601 instant, UTC.                                                      |

#### `OverheadTotalsDto`

| Field                | Type     | Notes                                      |
| -------------------- | -------- | ------------------------------------------ |
| `count`              | `number` | Employees the search matches (all pages).  |
| `monthlySalaryMinor` | `number` | Their monthly salaries added up, KWD fils. |

<!-- modules: overhead -->

**Errors:** `OVERHEAD_EMPLOYEE_NOT_FOUND`

### Additional expenses

`GET /overhead-expenses` answers `{ data: OverheadExpenseDto[], meta, totals: OverheadExpenseTotalsDto }` (page, `search` in the description, the invoice number and the villa number, `villaId`, `type`, `sort` of `expenseDate` (default, newest first), `amount`, `villaNumber` or `createdAt` with `:asc` or `:desc`). `GET`, `POST` and `PATCH /overhead-expenses/:id` answer `{ data: OverheadExpenseDto }` with the version in `ETag`. `POST` takes `villaId`, `type` (`INVOICE`, `PURCHASE`, `TRANSPORT` or `OTHER`), `description` (1 to 500 characters), `amountMinor` (KWD fils, a whole number, 0 or more), `expenseDate` (YYYY-MM-DD) and `invoiceNumber` (optional, up to 60 characters; empty or null is none); `PATCH` takes any of them. `POST /overhead-expenses/:id/files` takes PDF, JPEG or PNG files (multipart, each named `file`, up to 10 on one expense; the type is told by the content) and answers the expense. A villa's expenses add up to `expensesMinor` of its `VillaFinanceDto`, and deleting a villa deletes its expenses. Every route needs an `overhead:*` permission.

#### `OverheadExpenseDto`

| Field           | Type                  | Notes                                          |
| --------------- | --------------------- | ---------------------------------------------- |
| `id`            | `string`              | UUID.                                          |
| `villa`         | `{ id, villaNumber }` | The villa it is for.                           |
| `type`          | `string`              | `INVOICE`, `PURCHASE`, `TRANSPORT` or `OTHER`. |
| `description`   | `string`              | What it was.                                   |
| `amountMinor`   | `number`              | KWD fils (1 KWD = 1000).                       |
| `expenseDate`   | `string`              | YYYY-MM-DD.                                    |
| `invoiceNumber` | `string \| null`      | The invoice number, if any.                    |
| `files`         | `ExpenseFileDto[]`    | The invoice files, oldest first.               |
| `version`       | `number`              | Row version, for If-Match.                     |
| `createdAt`     | `string`              | ISO 8601 instant, UTC.                         |
| `updatedAt`     | `string`              | ISO 8601 instant, UTC.                         |

#### `ExpenseFileDto`

| Field        | Type     | Notes                                                      |
| ------------ | -------- | ---------------------------------------------------------- |
| `id`         | `string` | UUID; `GET /overhead-expenses/:id/files/:fileId` shows it. |
| `name`       | `string` | The file name.                                             |
| `mime`       | `string` | `application/pdf`, `image/jpeg` or `image/png`.            |
| `size`       | `number` | Size in bytes.                                             |
| `uploadedAt` | `string` | ISO 8601 instant, UTC.                                     |

#### `OverheadExpenseTotalsDto`

| Field         | Type     | Notes                                   |
| ------------- | -------- | --------------------------------------- |
| `count`       | `number` | Expenses the filters match (all pages). |
| `amountMinor` | `number` | Their amounts added up, KWD fils.       |

<!-- modules: overhead-expenses -->

**Errors:** `INVALID_FILE_TYPE`, `NO_FILE_PROVIDED`, `OVERHEAD_EXPENSE_FILE_LIMIT`, `OVERHEAD_EXPENSE_FILE_NOT_FOUND`, `OVERHEAD_EXPENSE_NOT_FOUND`, `VILLA_NOT_FOUND`

### Villa vendors

`GET /villas/:villaId/vendors` answers `{ data: VillaVendorsDto }` for one villa, on the list or not (`listedAt` null when not), with its version in `ETag` (needs `materials:read`). The list holds only the villas added to it by hand. `GET /material-vendors/available` answers `{ data: { id, villaNumber }[] }`: the villas not on it yet, in natural order. `POST /villas/:villaId/vendors` adds one (`VILLA_ALREADY_IN_VENDORS` when it is there) and answers `{ data: VillaVendorsDto }` (201); `DELETE /villas/:villaId/vendors` takes one off, with its assigned factories and finishing fittings (204, the villa's version as If-Match). Both need `materials:update`; assigning factories to a villa not on the list is `VILLA_NOT_IN_VENDORS`.

`GET /material-vendors` answers `{ data: VillaVendorsDto[], meta, summary: VillaVendorsSummaryDto }` (needs `materials:read`). `search` looks in the villa number, the location and the assigned factory names; `factoryId` keeps the villas that factory is assigned to; `missing` (`SWITCHGEAR` or `CABLE`) keeps the villas with no factory of that type yet; `fittings` (`BY_OWNER`, `BY_COMPANY` or `NONE`) keeps the villas whose finishing fittings are by the owner, by the company, or not chosen yet; `sort` is `villaNumber` (natural order) with `:asc` (default) or `:desc`.

`PUT /villas/:villaId/vendors` takes any of `switchgearFactoryId` and `cableFactoryId` (a factory of that type; null takes it off) and `finishingFittings` (`BY_OWNER` or `BY_COMPANY`: who supplies the finishing fittings; null takes it off), at least one, with the villa's version as If-Match, and answers `{ data: VillaVendorsDto }` with the new version in `ETag` (the villa's version moves on). Needs `materials:update`. A factory assigned to villas is not deleted, nor moved to the other type (`FACTORY_ASSIGNED`).

#### `VillaVendorsDto`

| Field               | Type                            | Notes                                                                                   |
| ------------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| `villa`             | `{ id, villaNumber, location }` | The villa.                                                                              |
| `switchgear`        | `{ id, name } \| null`          | The assigned switchgear factory; null while none.                                       |
| `cable`             | `{ id, name } \| null`          | The assigned cable factory.                                                             |
| `finishingFittings` | `string \| null`                | Who supplies the finishing fittings: `BY_OWNER` or `BY_COMPANY`; null while not chosen. |
| `version`           | `number`                        | The villa's version, for If-Match.                                                      |
| `listedAt`          | `string                         | null`                                                                                   | When the villa was added to the list, ISO 8601 instant, UTC; null when it is not on it. |

#### `VillaVendorsSummaryDto`

| Field               | Type     | Notes                                                                                                   |
| ------------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| `villaCount`        | `number` | Villas the filters match (all pages).                                                                   |
| `withSwitchgear`    | `number` | Of them, those with a switchgear factory assigned.                                                      |
| `withCable`         | `number` | Those with a cable factory assigned.                                                                    |
| `fittingsByOwner`   | `number` | Those whose finishing fittings are by the owner.                                                        |
| `fittingsByCompany` | `number` | Those whose finishing fittings are by the company.                                                      |
| `withNone`          | `number` | Every villa of the project, on the list or not, with no factory assigned at all (whatever the filters). |

<!-- modules: material-vendors -->

**Errors:** `FACTORY_NOT_FOUND`, `FACTORY_WRONG_TYPE`, `VILLA_ALREADY_IN_VENDORS`, `VILLA_NOT_FOUND`, `VILLA_NOT_IN_VENDORS`

### Material orders

The Orders tab of Materials. `GET /material-orders` answers `{ data: MaterialOrderDto[], meta, summary: MaterialOrdersSummaryDto }` (needs `materials:read`): every villa twice, once for switchgear and once for cables, with the dates of its material request (MR), purchase order (PO) and when the materials are due, and whether everything it needs of that type came.

- `search` looks in the villa number; `type` is `SWITCHGEAR` or `CABLE`; `status` is `DELIVERED`, `PARTIAL`, `NOT_DELIVERED` or `NOT_REQUIRED`; `overdue=true` keeps the rows whose due date has passed with materials still to come; `sort` is `villaNumber` (default) or `dueDate` (empty last), with `:asc` or `:desc`.
- `PUT /villas/:villaId/material-orders/:type` sets the three dates of one villa and type (needs `materials:update`). Body: `mrDate`, `poDate`, `dueDate`, each `YYYY-MM-DD` or `null` (all three are sent). A PO date before the MR date is `MATERIAL_ORDER_DATES_INVALID`. Answers `{ data: MaterialOrderDto }`.
- The status comes from the balance: `DELIVERED` when every material of that type the villa needs came in full, `PARTIAL` when some of it came, `NOT_DELIVERED` when nothing came, `NOT_REQUIRED` when it needs none of that type. A row whose due date is before today (APP_TIMEZONE) with `PARTIAL` or `NOT_DELIVERED` is `overdue`.

#### `MaterialOrderDto`

| Field              | Type                   | Notes                                                            |
| ------------------ | ---------------------- | ---------------------------------------------------------------- |
| `villa`            | `{ id, villaNumber }`  | The villa.                                                       |
| `type`             | `string`               | `SWITCHGEAR` or `CABLE`.                                         |
| `factory`          | `{ id, name } \| null` | The factory assigned to the villa for this type (Vendors).       |
| `mrDate`           | `string \| null`       | `YYYY-MM-DD`, as entered.                                        |
| `poDate`           | `string \| null`       | `YYYY-MM-DD`, as entered.                                        |
| `dueDate`          | `string \| null`       | `YYYY-MM-DD`, as entered.                                        |
| `deliveryMrDate`   | `string \| null`       | The earliest MR date on the villa's delivery notes of this type. |
| `deliveryPoDate`   | `string \| null`       | The earliest PO date on the villa's delivery notes of this type. |
| `lastDeliveryDate` | `string \| null`       | The day of its latest delivery of this type.                     |
| `requiredItems`    | `number`               | The materials of this type it needs.                             |
| `completeItems`    | `number`               | Of them, those that came in full.                                |
| `status`           | `string`               | `DELIVERED`, `PARTIAL`, `NOT_DELIVERED` or `NOT_REQUIRED`.       |
| `overdue`          | `boolean`              | The due date has passed and not everything came.                 |

#### `MaterialOrdersSummaryDto`

| Field          | Type     | Notes                               |
| -------------- | -------- | ----------------------------------- |
| `total`        | `number` | Rows the filters match (all pages). |
| `delivered`    | `number` | Of them, `DELIVERED`.               |
| `partial`      | `number` | Of them, `PARTIAL`.                 |
| `notDelivered` | `number` | Of them, `NOT_DELIVERED`.           |
| `overdue`      | `number` | Of them, overdue.                   |

<!-- modules: material-orders -->

**Errors:** `MATERIAL_ORDER_DATES_INVALID`, `VILLA_NOT_FOUND`

### Monthly progress

The Monthly Payments page. `GET /monthly-progress` answers `{ data: MonthlyProgressItemDto[], meta, summary: MonthlyProgressSummaryDto }` (needs `villas:read`): each villa's progress now (worked out from its open works with the active phases' ratios), when its open works last changed, its last payment, and what its contractor is owed month by month (`months`): each payment pays the progress finished in one month. A villa's progress at the end of each month (in `APP_TIMEZONE`; the current month as of now) is rebuilt from its open works' history; from the month of its last payment (its `workMonth`, or the month it was paid in for an older or hand-entered one; the month the villa was added before any), every month whose end is above the progress paid so far owes the step up, times the villa's Work Order Value. Up to 24 months back; older unpaid work counts in the first of them. The months are paid one by one, the oldest first, and each payment records its month in `workMonth`.

- `search` looks in the villa number, the location and the contractor's name; `owed=true` keeps the villas with unpaid progress; `contractorId` keeps one contractor's villas; `sort` is `villaNumber` (default, natural order), `current`, `unpaid` or `due`, with `:asc` or `:desc`.
- `GET /monthly-progress/months` is what is owed grouped by the month the work was finished in (needs `villas:read`, never for a user linked to an electrical engineer): `{ data: OwedByMonthDto }`, the months oldest first, each with its villas by villa number and its total. `search` and `contractorId` work as on the list; it is not paged. Only a villa's oldest owed month is `payableNow`: paying the villa pays that one, the later ones after it.
- `GET /villas/:villaId/progress-payments` is the villa's payment history (needs `payments:read`): `{ data: VillaPaymentHistoryItemDto[], summary: VillaPaymentHistorySummaryDto }`, every payment, the latest first. No such villa is `VILLA_NOT_FOUND`.
- `POST /villas/:villaId/progress-payments` pays the villa's contractor for the oldest month it is owed (needs `payments:create`): the progress finished in that month, recorded with `workMonth` and answers `{ data: ProgressPaymentDto }` (201). The payment records the progress paid up to, so the next amount owed starts from it. Nothing owed is `NOTHING_TO_PAY`; a villa without a Work Order Value is `WORK_ORDER_MISSING`.
- `POST /villas/:villaId/progress-payments/manual` enters a payment made before the system (needs `payments:create`) and answers `{ data: ProgressPaymentDto }` (201) with `manual: true`. Body: `paidOn` (`YYYY-MM-DD`, not after today, else `PAID_DATE_IN_FUTURE`), `ratio` (the progress it paid up to, 0.1 to 100, one decimal), `amountMinor` (KWD fils), optional `contractorId` (the villa's contractor when left out, `null` for none; an unknown one is `CONTRACTOR_NOT_FOUND`) and optional `note` (up to 2000 characters). By date it must fit between the villa's payments: more than the ratio of the one before it and less than the one after it, else `PAID_RATIO_OUT_OF_ORDER`. A villa without a Work Order Value is `WORK_ORDER_MISSING`.
- `GET /progress-payments/import/template` and `POST /progress-payments/import` import payments made before the system for any villas from Excel (needs `payments:create`; the import rules, report and `Idempotency-Key` of every import). Columns: `Villa Number`, `Paid On`, `Paid Up To (%)`, `Amount (KWD)`, optional `Contractor` (empty: the villa's) and optional `Note`. For each villa the ratios must rise with the dates, against the payments already stored too; each row is saved like one entered by hand (`manual: true`).
- `DELETE /progress-payments/:id` takes back a payment (needs `payments:delete`, 204): one the system recorded only while it is the villa's latest (an older one is `PROGRESS_PAYMENT_NOT_LATEST`), one entered by hand at any time. Deleting a villa deletes its payments.

#### `MonthlyProgressItemDto`

| Field             | Type                            | Notes                                                                                                                |
| ----------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `villa`           | `{ id, villaNumber, location }` | The villa.                                                                                                           |
| `contractor`      | `{ id, name } \| null`          | Its contractor now.                                                                                                  |
| `currentProgress` | `number`                        | 0 to 100 now, one decimal.                                                                                           |
| `lastUpdatedAt`   | `string \| null`                | When one of its open works last changed; null when it has none.                                                      |
| `lastPayment`     | `ProgressPaymentDto \| null`    | Its latest payment; null before the first.                                                                           |
| `paidProgress`    | `number`                        | The progress paid up to (the last payment's), 0 without one.                                                         |
| `unpaidProgress`  | `number`                        | The progress not paid yet, all owed months together; 0 when none.                                                    |
| `workOrderMinor`  | `number \| null`                | The villa's Work Order Value, KWD fils; null when not entered.                                                       |
| `dueMinor`        | `number`                        | What the contractor is owed, all months together, KWD fils; 0 without a Work Order Value.                            |
| `months`          | `OwedMonthDto[]`                | What is owed month by month, the oldest first.                                                                       |
| `workStopped`     | `boolean`                       | The villa's work is stopped: nothing can be paid on it until it is started again; left out of the contractors' dues. |

#### `ProgressPaymentDto`

| Field            | Type                   | Notes                                                                                                                                    |
| ---------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `id`             | `string`               | UUID.                                                                                                                                    |
| `workMonth`      | `string \| null`       | The month whose finished work it paid for, `YYYY-MM`; null for older and hand-entered payments (they count in the month they were paid). |
| `ratio`          | `number`               | The progress paid up to, 0 to 100, one decimal.                                                                                          |
| `amountMinor`    | `number`               | What was paid, KWD fils.                                                                                                                 |
| `workOrderMinor` | `number`               | The Work Order Value it was worked out with, KWD fils.                                                                                   |
| `paidAt`         | `string`               | ISO 8601 instant, UTC.                                                                                                                   |
| `contractor`     | `{ id, name } \| null` | The contractor paid; null when it was deleted.                                                                                           |
| `paidBy`         | `{ id, name } \| null` | Who recorded it; null when that user was deleted.                                                                                        |
| `manual`         | `boolean`              | Entered by hand (a payment made before the system).                                                                                      |
| `note`           | `string \| null`       | The note given with it.                                                                                                                  |

#### `OwedMonthDto`

| Field       | Type     | Notes                                                                                           |
| ----------- | -------- | ----------------------------------------------------------------------------------------------- |
| `month`     | `string` | `YYYY-MM`.                                                                                      |
| `fromRatio` | `number` | The progress paid before it (the month before's, or the last payment's).                        |
| `toRatio`   | `number` | The progress at the end of the month (now, for the current month): what its payment pays up to. |
| `dueMinor`  | `number` | The step up times the Work Order Value, KWD fils; 0 without one.                                |

#### `VillaPaymentHistoryItemDto`

| Field            | Type             | Notes                                                                                           |
| ---------------- | ---------------- | ----------------------------------------------------------------------------------------------- |
| `id`             | `string`         | UUID.                                                                                           |
| `fromRatio`      | `number`         | The progress it was paid from: the payment before it's ratio, 0 for the first.                  |
| `workMonth`      | `string \| null` | The month whose finished work it paid for, `YYYY-MM`; null for older and hand-entered payments. |
| `ratio`          | `number`         | The progress paid up to, 0 to 100, one decimal.                                                 |
| `amountMinor`    | `number`         | What was paid, KWD fils.                                                                        |
| `workOrderMinor` | `number`         | The Work Order Value it was worked out with, KWD fils.                                          |
| `paidAt`         | `string`         | ISO 8601 instant, UTC.                                                                          |
| `contractor`     | `{ id, name }    | null`                                                                                           | The contractor paid; null when it was deleted.    |
| `paidBy`         | `{ id, name }    | null`                                                                                           | Who recorded it; null when that user was deleted. |
| `manual`         | `boolean`        | Entered by hand (a payment made before the system).                                             |
| `note`           | `string \| null` | The note given with it.                                                                         |

#### `VillaPaymentHistorySummaryDto`

| Field             | Type             | Notes                                                          |
| ----------------- | ---------------- | -------------------------------------------------------------- |
| `count`           | `number`         | How many payments.                                             |
| `totalPaidMinor`  | `number`         | Every payment together, KWD fils.                              |
| `paidProgress`    | `number`         | The progress paid up to (the latest payment's), 0 without one. |
| `currentProgress` | `number`         | 0 to 100 now, one decimal.                                     |
| `unpaidProgress`  | `number`         | The progress not paid yet, all owed months together.           |
| `workOrderMinor`  | `number \| null` | The villa's Work Order Value, KWD fils; null when not entered. |
| `dueMinor`        | `number`         | What the contractor is owed, all months together, KWD fils.    |
| `months`          | `OwedMonthDto[]` | What is owed month by month, the oldest first.                 |

#### `MonthlyProgressSummaryDto`

| Field                   | Type                        | Notes                                                                                            |
| ----------------------- | --------------------------- | ------------------------------------------------------------------------------------------------ |
| `villaCount`            | `number`                    | Villas the filters match (all pages).                                                            |
| `owedCount`             | `number`                    | Of them, those with unpaid progress.                                                             |
| `totalDueMinor`         | `number`                    | What is owed for them all together, KWD fils.                                                    |
| `missingWorkOrderCount` | `number`                    | Villas with unpaid progress but no Work Order Value.                                             |
| `contractors`           | `MonthlyContractorDueDto[]` | Each contractor with something owed, the most first; villas without a contractor together, last. |

#### `OwedByMonthDto`

| Field           | Type                  | Notes                                             |
| --------------- | --------------------- | ------------------------------------------------- |
| `months`        | `OwedMonthGroupDto[]` | The months with something owed, the oldest first. |
| `totalDueMinor` | `number`              | Every month together, KWD fils.                   |

#### `OwedMonthGroupDto`

| Field        | Type                  | Notes                        |
| ------------ | --------------------- | ---------------------------- |
| `month`      | `string`              | `YYYY-MM`.                   |
| `villaCount` | `number`              | Villas owed for this month.  |
| `dueMinor`   | `number`              | Their total, KWD fils.       |
| `rows`       | `OwedByMonthRowDto[]` | The villas, by villa number. |

#### `OwedByMonthRowDto`

| Field            | Type                            | Notes                                                                                             |
| ---------------- | ------------------------------- | ------------------------------------------------------------------------------------------------- |
| `villa`          | `{ id, villaNumber, location }` | The villa.                                                                                        |
| `contractor`     | `{ id, name } \| null`          | Its contractor.                                                                                   |
| `fromRatio`      | `number`                        | The progress paid before this month.                                                              |
| `toRatio`        | `number`                        | The progress at the end of the month (now, for the current month).                                |
| `dueMinor`       | `number`                        | What the month is worth, KWD fils; 0 without a Work Order Value.                                  |
| `workOrderMinor` | `number \| null`                | The villa's Work Order Value, KWD fils; null when not entered.                                    |
| `payableNow`     | `boolean`                       | The villa's oldest owed month, on a villa that is not stopped: the one paying the villa pays now. |
| `workStopped`    | `boolean`                       | The villa's work is stopped: none of its months can be paid until it is started again.            |

#### `MonthlyContractorDueDto`

| Field        | Type                   | Notes                                            |
| ------------ | ---------------------- | ------------------------------------------------ |
| `contractor` | `{ id, name } \| null` | The contractor; null for the villas without one. |
| `villaCount` | `number`               | Its villas with unpaid progress.                 |
| `dueMinor`   | `number`               | What it is owed for them, KWD fils.              |

<!-- modules: monthly-progress -->

**Errors:** `CONTRACTOR_NOT_FOUND`, `NO_FILE_PROVIDED`, `NOTHING_TO_PAY`, `PAID_DATE_IN_FUTURE`, `PAID_RATIO_OUT_OF_ORDER`, `PROGRESS_PAYMENT_NOT_FOUND`, `PROGRESS_PAYMENT_NOT_LATEST`, `TOO_MANY_APPLICATIONS`, `VILLA_NOT_FOUND`, `WORK_ORDER_MISSING`

## Records of a villa

Open works, small works, site reports and daily labour are written **for a villa**: the body carries `villaId`, the list filters by `villaId`, and each row shows `villa: { id, villaNumber, location }`. The villa cannot be changed afterwards (it is not in the change body); delete the record and make a new one. A list item and the single record are the same shape. Each of the four can be exported and imported ([imports-exports.md](imports-exports.md)).

**Daily reports are not records of a villa.** A daily report belongs to a **contractor** and to the **electrical engineer** who prepared it ([Daily reports](#daily-reports)): it has no `villaId` in its body, no `villa` in its answer, and the list refuses the old `villaId` filter. See [the villa's daily reports tab](#the-villa-detail-daily-reports-tab) for what the villa page does instead.

Where an open work or a labour row names a **contractor**, it must be the villa's own contractor, and active: another contractor answers `422 CONTRACTOR_NOT_ON_VILLA`, an inactive one `400 CONTRACTOR_INACTIVE`, and a contractor that does not exist `404 CONTRACTOR_NOT_FOUND`. (A small work takes any active contractor; a daily report takes any active contractor, with no villa to compare with.)

A date written for a record may be at most **tomorrow (UTC)**; a later one answers `400 VALIDATION_ERROR` on that field.

#### The villa detail daily reports tab

The villa detail page used to list `GET /daily-reports?villaId=<id>`. **That call now answers `400 VALIDATION_ERROR`** on the field `villaId` ("A daily report no longer belongs to a villa. Filter by contractorId or preparedByEngineerId instead"): the filter is refused, never ignored, so a page that still sends it fails loudly instead of showing every report as if they were the villa's. There is **no villa-scoped endpoint** for daily reports. For the tab, use the villa's contractor, which the villa already carries (`contractor.id` in `VillaDetailDto`):

- `GET /daily-reports?contractorId=<villa.contractor.id>` lists that contractor's reports, newest first (add `reportFrom`, `reportTo`, `weather` or `preparedByEngineerId` as needed). Those are the contractor's reports on **all** its villas, not only this one: say so in the tab's title ("Daily reports of the contractor ..."), or drop the tab from the villa page and link to the daily reports page filtered by contractor.
- A villa with **no contractor** has no daily reports to show: do not call the list without a filter for it.
- The same applies to the dashboard (`dailyReports.today` counts all reports of the day) and to the contractor summary (`dailyReports.count`).

## Open works

The work still to be done on a villa, **filed under one electrical phase**: a status, a priority, a progress and a window of dates. An open work has no title or description of its own: the phase says what it is, and the audit log calls it `<phase name> - <villa number>`.

- **Every open work is added by hand.** The system makes none and changes none: the electrical phase progress does not reach the open works. **A villa has at most one open work per electrical phase**: a second one is `409 OPEN_WORK_PHASE_TAKEN` (on `elecPhaseId`), whether it is added or an existing one is moved onto that phase; edit the one the villa has instead.
- **The electrical phase is required** for a manual item (`elecPhaseId`, by id; fetch the choices from `GET /elec-phases/options`, which needs `elec-phases:read`). It must exist (`404 ELEC_PHASE_NOT_FOUND`) and be active (`409 ELEC_PHASE_INACTIVE`) when it is chosen. A manual item can be moved to another active phase with a `PATCH`; an automatic item cannot (it follows its phase). A phase that open works are filed under cannot be deleted (`ELEC_PHASE_IN_USE`): switch it off instead.
- **Status and progress agree.** `DONE` needs 100, `NOT_STARTED` needs 0 (`WORK_STATUS_PROGRESS_MISMATCH`, 422). Leave the status out and the progress decides it: 0 `NOT_STARTED`, 1 to 99 `IN_PROGRESS`, 100 `DONE`.
- **`overdue`** is derived: the end date is before today **in `APP_TIMEZONE`** (the zone the small works use too) and the work is not done, so a work becomes overdue at local midnight after its end date. `overdueDays` is how many whole days late it is (0 when it is not overdue). The `overdue` filter, the dashboard and the contractor summary use the same rule.
- **Alerts:** once an open work is overdue, the hourly job raises one `OPEN_WORK_OVERDUE` [notification](#notifications) for every administrator and every user with `open-works:read`. A moved end date that is late again raises a new one. These are in-app only: they are not in the digest email.
- The default sort is `location` ascending (the villa's area, block and plot, in natural order), then the phase's place in the phases list.
- **Removed in this version:** `title` and the kind of work `phase` (`FOUNDATION`, `STRUCTURE`, `MEP`, `FINISHING`, `EXTERNAL`) are gone from the answer, the bodies, the filters, the sorts, the import and the export. A body that still carries them is refused as an unknown field; a `phase` query parameter is ignored like any unknown one (it no longer filters), so remove it from the page.

#### `OpenWorkDto`

| Field         | Type                                                    | Notes                                                                          |
| ------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `id`          | `string`                                                | uuid                                                                           |
| `villa`       | `{ id: string; villaNumber: string; location: string }` | `{ id, villaNumber, location }`.                                               |
| `elecPhase`   | `{ id: string; name: string }`                          | `{ id, name }` of the electrical phase it is filed under. Always present.      |
| `status`      | `WorkStatusValue`                                       | `NOT_STARTED`, `IN_PROGRESS`, `DELAYED` or `DONE`.                             |
| `priority`    | `PriorityValue`                                         | `LOW`, `MEDIUM` or `HIGH`.                                                     |
| `progress`    | `number`                                                | 0 to 100.                                                                      |
| `contractor`  | `{ id: string; name: string } \| null`                  | `{ id, name }`, or null.                                                       |
| `startDate`   | `string \| null`                                        | `YYYY-MM-DD`, or null.                                                         |
| `endDate`     | `string \| null`                                        | `YYYY-MM-DD`, or null.                                                         |
| `overdue`     | `boolean`                                               | The end date is before today (APP_TIMEZONE) and the work is not done.          |
| `overdueDays` | `number`                                                | How many days past the end date the work is; 0 when it is not overdue.         |
| `createdBy`   | `{ id: string; name: string } \| null`                  | Who made it; null for the system or a user who has since been deleted.         |
| `version`     | `number`                                                | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite. |
| `createdAt`   | `string`                                                | ISO 8601 instant, UTC.                                                         |
| `updatedAt`   | `string`                                                | ISO 8601 instant, UTC.                                                         |

**Statuses**

<!-- list: WORK_STATUSES -->

`NOT_STARTED`, `IN_PROGRESS`, `DELAYED`, `DONE`

**Priorities**

<!-- list: PRIORITIES -->

`LOW`, `MEDIUM`, `HIGH`

**List** `GET /open-works`

<!-- query: listOpenWorksQuerySchema -->

| Parameter      | Type                                            | Notes                                                                                                                                                         |
| -------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page`         | integer, 1 or more (default 1)                  |                                                                                                                                                               |
| `limit`        | integer, 1 to 1,000 (default 20)                |                                                                                                                                                               |
| `sort`         | `field`, `field:asc` or `field:desc`: see Sorts |                                                                                                                                                               |
| `villaId`      | uuid                                            |                                                                                                                                                               |
| `elecPhaseId`  | uuid                                            | The electrical phase the work is filed under.                                                                                                                 |
| `status`       | `NOT_STARTED`, `IN_PROGRESS`, `DELAYED`, `DONE` | Filter by status.                                                                                                                                             |
| `priority`     | `LOW`, `MEDIUM`, `HIGH`                         |                                                                                                                                                               |
| `contractorId` | uuid                                            |                                                                                                                                                               |
| `overdue`      | `true` or `false`                               | `true`: end date before today (APP_TIMEZONE) and not done. `false`: the rest.                                                                                 |
| `done`         | `true` or `false`                               | `true`: only the done works (status `DONE`, progress 100), what the Done Works page lists. `false`: only the ones still open, what the open works page lists. |
| `startFrom`    | date `YYYY-MM-DD`                               | Start date on or after this day.                                                                                                                              |
| `startTo`      | date `YYYY-MM-DD`                               | Start date on or before this day.                                                                                                                             |
| `endFrom`      | date `YYYY-MM-DD`                               | End date on or after this day.                                                                                                                                |
| `endTo`        | date `YYYY-MM-DD`                               | End date on or before this day.                                                                                                                               |
| `search`       | text, up to 100 characters                      | Matches the villa number, the electrical phase's name or the contractor's name.                                                                               |

**Sorts**

<!-- list: OPEN_WORK_SORT_FIELDS -->

`location`, `villaNumber`, `elecPhaseName`, `status`, `priority`, `progress`, `startDate`, `endDate`

**Create** `POST /open-works`, **change** `PATCH /open-works/:id` (at least one field)

<!-- body: createOpenWorkSchema -->

| Field          | Required | Type                         | Notes                                                                                                                                                         |
| -------------- | -------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `villaId`      | Yes      | uuid                         |                                                                                                                                                               |
| `elecPhaseId`  | Yes      | uuid                         | An active electrical phase: `404 ELEC_PHASE_NOT_FOUND`, `409 ELEC_PHASE_INACTIVE`.                                                                            |
| `status`       | No       | `ACTIVE` or `INACTIVE`       | Left out: `progress` decides (0 `NOT_STARTED`, 1 to 99 `IN_PROGRESS`, 100 `DONE`). `DONE` needs 100, `NOT_STARTED` needs 0 (`WORK_STATUS_PROGRESS_MISMATCH`). |
| `priority`     | No       | `LOW`, `MEDIUM`, `HIGH`      | Default `MEDIUM`.                                                                                                                                             |
| `progress`     | No       | integer, 0 to 100            | Default 0 (100 when the status is `DONE`).                                                                                                                    |
| `contractorId` | No       | uuid, or `null`              | Must be the villa's own active contractor (`CONTRACTOR_NOT_ON_VILLA`, `CONTRACTOR_INACTIVE`).                                                                 |
| `startDate`    | No       | date `YYYY-MM-DD`, or `null` |                                                                                                                                                               |
| `endDate`      | No       | date `YYYY-MM-DD`, or `null` | Not before the start date.                                                                                                                                    |

<!-- body: updateOpenWorkSchema -->

| Field          | Required | Type                         | Notes                                                                                        |
| -------------- | -------- | ---------------------------- | -------------------------------------------------------------------------------------------- |
| `elecPhaseId`  | No       | uuid                         | A manual item only (an automatic one follows its phase); an active phase; cannot be cleared. |
| `status`       | No       | `ACTIVE` or `INACTIVE`       |                                                                                              |
| `priority`     | No       | `LOW`, `MEDIUM`, `HIGH`      |                                                                                              |
| `progress`     | No       | integer, 0 to 100            |                                                                                              |
| `contractorId` | No       | uuid, or `null`              |                                                                                              |
| `startDate`    | No       | date `YYYY-MM-DD`, or `null` |                                                                                              |
| `endDate`      | No       | date `YYYY-MM-DD`, or `null` |                                                                                              |

<!-- modules: open-works -->

**Errors:** `CONTRACTOR_INACTIVE`, `CONTRACTOR_NOT_FOUND`, `CONTRACTOR_NOT_ON_VILLA`, `ELEC_PHASE_INACTIVE`, `ELEC_PHASE_NOT_FOUND`, `IMPORT_DATA_CHANGED`, `NO_FILE_PROVIDED`, `OPEN_WORK_PHASE_TAKEN`, `VILLA_NOT_FOUND`, `WORK_ITEM_NOT_FOUND`, `WORK_STATUS_PROGRESS_MISMATCH`

## Daily reports

What one contractor's site did on one day, as written by an electrical engineer: the weather, the workers and free notes. **A daily report belongs to a contractor and to the electrical engineer who prepared it. It does not belong to a villa** (see [the villa detail tab](#the-villa-detail-daily-reports-tab)).

- **One report per contractor per day** (`DAILY_REPORT_EXISTS`, 409). Changing the date or the contractor to a pair that already has a report is the same error.
- **`contractorId` and `preparedByEngineerId` are both required**, by id. The contractor must exist (`404 CONTRACTOR_NOT_FOUND`) and be active (`400 CONTRACTOR_INACTIVE`); the engineer must exist (`404 ELECTRICAL_ENGINEER_NOT_FOUND`) and be active (`400 ELECTRICAL_ENGINEER_INACTIVE`). A report whose contractor or engineer was switched off afterwards can still be read and changed in its other fields; only choosing that party again is refused. Neither can be cleared.
- The old free-text `preparedBy`, the `workDone` text and the `villaId` are gone. The old `issues` text is now **`notes`** (up to 5,000 characters, or null).
- **`villaId` is refused in the list query** with `400 VALIDATION_ERROR` on the field `villaId` (never ignored): use `contractorId`.
- The default sort is `reportDate` descending. The search looks in the notes only.

#### `DailyReportDto`

| Field          | Type                                   | Notes                                                                          |
| -------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| `id`           | `string`                               | uuid                                                                           |
| `reportDate`   | `string`                               | YYYY-MM-DD                                                                     |
| `weather`      | `WeatherValue`                         | `HOT`, `SUNNY`, `WINDY`, `RAINY` or `DUSTY`.                                   |
| `workersCount` | `number`                               | 0 to 100,000.                                                                  |
| `notes`        | `string \| null`                       | Up to 5,000 characters, or null.                                               |
| `contractor`   | `{ id: string; name: string }`         | `{ id, name }` of the contractor the report is about. Always present.          |
| `preparedBy`   | `{ id: string; name: string }`         | `{ id, name }` of the electrical engineer who prepared it. Always present.     |
| `createdBy`    | `{ id: string; name: string } \| null` | Who made it; null for the system or a user who has since been deleted.         |
| `version`      | `number`                               | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite. |
| `createdAt`    | `string`                               | ISO 8601 instant, UTC.                                                         |
| `updatedAt`    | `string`                               | ISO 8601 instant, UTC.                                                         |

**Weather**

<!-- list: WEATHERS -->

`HOT`, `SUNNY`, `WINDY`, `RAINY`, `DUSTY`

**List** `GET /daily-reports`

<!-- query: listDailyReportsQuerySchema -->

| Parameter              | Type                                            | Notes                                                                         |
| ---------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- |
| `page`                 | integer, 1 or more (default 1)                  |                                                                               |
| `limit`                | integer, 1 to 1,000 (default 20)                |                                                                               |
| `sort`                 | `field`, `field:asc` or `field:desc`: see Sorts |                                                                               |
| `villaId`              | (retired)                                       | Any value answers `400 VALIDATION_ERROR` on `villaId`: a report has no villa. |
| `contractorId`         | uuid                                            |                                                                               |
| `preparedByEngineerId` | uuid                                            | The electrical engineer who prepared the report.                              |
| `weather`              | `HOT`, `SUNNY`, `WINDY`, `RAINY`, `DUSTY`       |                                                                               |
| `reportFrom`           | date `YYYY-MM-DD`                               | Report date on or after this day.                                             |
| `reportTo`             | date `YYYY-MM-DD`                               | Report date on or before this day.                                            |
| `search`               | text, up to 100 characters                      | Matches the notes.                                                            |

**Sorts**

<!-- list: DAILY_REPORT_SORT_FIELDS -->

`reportDate`, `contractorName`, `preparedByName`, `weather`, `createdAt`

**Create** `POST /daily-reports`, **change** `PATCH /daily-reports/:id` (at least one field)

<!-- body: createDailyReportSchema -->

| Field                  | Required | Type                                          | Notes                                                                                                   |
| ---------------------- | -------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `contractorId`         | Yes      | uuid                                          | An active contractor: `404 CONTRACTOR_NOT_FOUND`, `400 CONTRACTOR_INACTIVE`.                            |
| `preparedByEngineerId` | Yes      | uuid                                          | An active electrical engineer: `404 ELECTRICAL_ENGINEER_NOT_FOUND`, `400 ELECTRICAL_ENGINEER_INACTIVE`. |
| `reportDate`           | Yes      | date `YYYY-MM-DD`                             | One report per contractor per day (`DAILY_REPORT_EXISTS`). At most tomorrow (UTC).                      |
| `weather`              | Yes      | `HOT`, `SUNNY`, `WINDY`, `RAINY`, `DUSTY`     |                                                                                                         |
| `workersCount`         | Yes      | integer, 0 to 100,000                         |                                                                                                         |
| `notes`                | No       | text, up to 5,000 characters, or `null`/empty |                                                                                                         |

<!-- body: updateDailyReportSchema -->

| Field                  | Required | Type                                          | Notes                             |
| ---------------------- | -------- | --------------------------------------------- | --------------------------------- |
| `contractorId`         | No       | uuid                                          | Cannot be cleared; only replaced. |
| `preparedByEngineerId` | No       | uuid                                          | Cannot be cleared; only replaced. |
| `reportDate`           | No       | date `YYYY-MM-DD`                             |                                   |
| `weather`              | No       | `HOT`, `SUNNY`, `WINDY`, `RAINY`, `DUSTY`     |                                   |
| `workersCount`         | No       | integer, 0 to 100,000                         |                                   |
| `notes`                | No       | text, up to 5,000 characters, or `null`/empty |                                   |

<!-- modules: daily-reports -->

**Errors:** `CONTRACTOR_INACTIVE`, `CONTRACTOR_NOT_FOUND`, `DAILY_REPORT_EXISTS`, `DAILY_REPORT_NOT_FOUND`, `ELECTRICAL_ENGINEER_INACTIVE`, `ELECTRICAL_ENGINEER_NOT_FOUND`, `IMPORT_DATA_CHANGED`, `NO_FILE_PROVIDED`

## Daily small works

A small job to do on a villa by a contractor, between a start date and an end date. It has a description only: no quantity and no unit. The end date is the deadline: a pending work becomes **overdue** when its end date has passed, and **due soon** in the last hours before that.

- There is no natural key: the same text may be written twice.
- There is no quantity and no unit any more (`qty` and `unit` were removed from the answer, the bodies, the sorts, the import and the export; a body that still carries them is refused as an unknown field).
- The default sort is `endDate` descending.
- **The contractor is required** and is sent by id: any **active** contractor (the villa does not have to be the contractor's). An unknown id is `404 CONTRACTOR_NOT_FOUND`; one that is switched off is `400 CONTRACTOR_INACTIVE`. A work whose contractor has been switched off since can still be read, changed in its other fields and listed; only choosing that contractor again is refused.
- **Both dates are required** and are plain days (`YYYY-MM-DD`). An end date before the start date is `422 SMALL_WORK_DATE_RANGE_INVALID`; a date more than 10 years from today is a 400 on that field. There is no "not in the future" rule: the dates are planned ahead. A `PATCH` that sends only one of the two is checked against the one stored.
- **`overdue`, `dueSoon` and `deadlineAt` are worked out by the server and never sent.** The deadline is the **end of the end date in the application time zone** (`APP_TIMEZONE`, `Asia/Kuwait` by default; see [operations.md](operations.md#small-work-deadlines-and-alerts)), and `deadlineAt` is that instant. A work is `overdue` when it is `PENDING` and `deadlineAt` has passed; `dueSoon` when it is `PENDING`, not overdue, and `deadlineAt` is less than `SMALL_WORKS_ALERT_HOURS_BEFORE` hours away (8 by default). A `DONE` work is neither. They are never both `true`. Use them for badges; do not compute them from the dates in the browser, whose clock and zone may differ.
- Everything else that depends on "today" in this API is still the **UTC day** ([below](#the-utc-day)); this is the one exception, and it only affects these two flags, their filters, the dashboard's small works figures and the alerts.
- **Alerts:** when a pending work becomes due soon, and when it becomes overdue, every administrator and every user with `small-works:read` gets one [notification](#notifications), and the administrators get one digest email per hourly run. See [Notifications](#notifications).
- Import, export and the template have the same columns as the list: see [imports-exports.md](imports-exports.md#small-works).

#### `SmallWorkDto`

| Field         | Type                                                    | Notes                                                                                                                       |
| ------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `id`          | `string`                                                | uuid                                                                                                                        |
| `villa`       | `{ id: string; villaNumber: string; location: string }` | `{ id, villaNumber, location }`.                                                                                            |
| `contractor`  | `{ id: string; name: string }`                          | The contractor doing the work: `{ id, name }`. Always present.                                                              |
| `startDate`   | `string`                                                | YYYY-MM-DD                                                                                                                  |
| `endDate`     | `string`                                                | YYYY-MM-DD, on or after `startDate`. The last day of the work: the deadline is the end of this day.                         |
| `deadlineAt`  | `string`                                                | ISO 8601 instant, UTC: the start of the day after `endDate` in the application time zone. From then on the work is overdue. |
| `overdue`     | `boolean`                                               | Derived: `PENDING` and past `deadlineAt`. Always `false` for a `DONE` work.                                                 |
| `dueSoon`     | `boolean`                                               | Derived: `PENDING`, not overdue, and within the alert hours of `deadlineAt`. Always `false` for a `DONE` work.              |
| `description` | `string`                                                | Up to 500 characters.                                                                                                       |
| `status`      | `SmallWorkStatusValue`                                  | `PENDING` or `DONE`.                                                                                                        |
| `createdBy`   | `{ id: string; name: string } \| null`                  | Who made it; null for the system or a user who has since been deleted.                                                      |
| `version`     | `number`                                                | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                                              |
| `createdAt`   | `string`                                                | ISO 8601 instant, UTC.                                                                                                      |
| `updatedAt`   | `string`                                                | ISO 8601 instant, UTC.                                                                                                      |

**Statuses**

<!-- list: SMALL_WORK_STATUSES -->

`PENDING`, `DONE`

**List** `GET /small-works`

<!-- query: listSmallWorksQuerySchema -->

| Parameter      | Type                                            | Notes                                                                    |
| -------------- | ----------------------------------------------- | ------------------------------------------------------------------------ |
| `page`         | integer, 1 or more (default 1)                  |                                                                          |
| `limit`        | integer, 1 to 1,000 (default 20)                |                                                                          |
| `sort`         | `field`, `field:asc` or `field:desc`: see Sorts |                                                                          |
| `villaId`      | uuid                                            |                                                                          |
| `contractorId` | uuid                                            | Only this contractor's works.                                            |
| `status`       | `PENDING`, `DONE`                               | Filter by status.                                                        |
| `startFrom`    | date `YYYY-MM-DD`                               | Start date on or after this day.                                         |
| `startTo`      | date `YYYY-MM-DD`                               | Start date on or before this day. Before `startFrom` is a 400.           |
| `endFrom`      | date `YYYY-MM-DD`                               | End date on or after this day.                                           |
| `endTo`        | date `YYYY-MM-DD`                               | End date on or before this day. Before `endFrom` is a 400.               |
| `overdue`      | `true`, `false`                                 | `true`: only the works whose `overdue` is true. `false`: all the others. |
| `dueSoon`      | `true`, `false`                                 | `true`: only the works whose `dueSoon` is true. `false`: all the others. |
| `search`       | text, up to 100 characters                      | Matches the description, the contractor's name, or the villa number.     |

**Sorts**

<!-- list: SMALL_WORK_SORT_FIELDS -->

`startDate`, `endDate`, `villaNumber`, `contractorName`, `status`, `createdAt`

**Create** `POST /small-works`, **change** `PATCH /small-works/:id`

<!-- body: createSmallWorkSchema -->

| Field          | Required | Type                   | Notes                                                                        |
| -------------- | -------- | ---------------------- | ---------------------------------------------------------------------------- |
| `villaId`      | Yes      | uuid                   |                                                                              |
| `contractorId` | Yes      | uuid                   | An active contractor: 404 `CONTRACTOR_NOT_FOUND`, 400 `CONTRACTOR_INACTIVE`. |
| `startDate`    | Yes      | date `YYYY-MM-DD`      | Within 10 years of today.                                                    |
| `endDate`      | Yes      | date `YYYY-MM-DD`      | On or after `startDate` (else 422); within 10 years of today.                |
| `description`  | Yes      | string, min 1, max 500 |                                                                              |
| `status`       | No       | `PENDING` or `DONE`    | Default `PENDING`.                                                           |

<!-- body: updateSmallWorkSchema -->

| Field          | Required | Type                   | Notes                                |
| -------------- | -------- | ---------------------- | ------------------------------------ |
| `contractorId` | No       | uuid                   | Cannot be cleared; only replaced.    |
| `startDate`    | No       | date `YYYY-MM-DD`      | Checked against the stored end date. |
| `endDate`      | No       | date `YYYY-MM-DD`      | Checked against the stored start.    |
| `description`  | No       | string, min 1, max 500 |                                      |
| `status`       | No       | `PENDING` or `DONE`    |                                      |

The villa cannot be changed after the work is made (`villaId` in a `PATCH` is refused as an unknown field). Moving a work back from `DONE` to `PENDING`, or giving it a later end date, makes the alerts possible again for the new situation.

<!-- modules: small-works -->

**Errors:** `CONTRACTOR_INACTIVE`, `CONTRACTOR_NOT_FOUND`, `IMPORT_DATA_CHANGED`, `NO_FILE_PROVIDED`, `SMALL_WORK_DATE_RANGE_INVALID`, `SMALL_WORK_NOT_FOUND`, `VILLA_NOT_FOUND`

## Store

The company store: wires, boxes and other materials, with the stock of each. The stock changes only by a movement: a receipt (`RECEIVE`), an issue to a villa or to a person (`ISSUE`), or a correction to a count (`ADJUST`). The store is company-wide; an issue to a villa is shown on the villa as store material, separate from the factory deliveries.

- An item's name is unique, whatever its case. The stock never goes below zero: an issue of more than is left is refused with `STORE_STOCK_INSUFFICIENT`, whose message says how much is left.
- Only an item's last movement can be taken back (`DELETE /store/movements/:id`); its stock goes back to what it was. `latest` marks it in the list.
- An item whose stock has moved cannot be deleted; deactivate it (`active: false`). An inactive item cannot be moved and is left out of the options.
- `low` is true for an active item with a minimum whose stock is at or below it. `GET /store/items` answers `{ data: StoreItemDto[], meta, summary: StoreSummaryDto }`; `summary` counts over every active item, whatever the filters. The sidebar count of low items is `GET /store/items?low=true&limit=1` and its `meta.total`.
- The default sort of the items is `name`; the movements come newest first.
- **One store, Mutlaa** (Khitan was merged into it: its stock and movements are Mutlaa's). The server still keeps stores as a list (`GET /store/warehouses` answers `{ data: StoreWarehouseDto[] }`). The items are one list; each item has its own stock in each store (`stocks`). Every movement is in a store (`warehouseId`) and its `balanceAfter` is that store's stock. A `TRANSFER` takes stock out of `warehouseId` into `toWarehouseId` in one step: it is two movements, one in each store, each naming the other store in `transfer`; taking either back takes both back. An item's minimum applies in each store: it is low in a store where its stock is at or below it (a store with none of it counts). The list's `warehouseId` picks the store `quantity`, `low`, the sort by quantity, `low=true` and the summary are about; without it they are about all the stores together (low in any store, out of stock in all).
- `POST /store/import?warehouseId=` (`store:import`, Idempotency-Key required, `dryRun=true` only checks) loads items and stock from a spreadsheet into one store: a row names an item; one not in the list is added (it needs its category, and the factory of a wire); the `Quantity` is received into the store. The same file is loaded once per store. See [imports-exports.md](imports-exports.md) for the report.
- A wire comes from one of the wire factories (`factoryId`); a box and anything else have none. The wire factories KWT Wires and Gulf Wires are there from the start; box factories are added with `POST /store/factories`. The factory is checked when an item is added and when its category or factory changes, so an item added before factories existed is edited without one. Changing an item to `BOX` or `OTHER` drops its factory. A factory that items come from is not deleted (`STORE_FACTORY_IN_USE`).

#### `StoreItemDto`

| Field            | Type                                   | Notes                                                                                                           |
| ---------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `id`             | `string`                               | uuid                                                                                                            |
| `name`           | `string`                               | Up to 120 characters, unique whatever its case.                                                                 |
| `category`       | `StoreCategoryValue`                   | `WIRE`, `BOX` or `OTHER`.                                                                                       |
| `unit`           | `string`                               | Up to 20 characters (`m`, `pcs`, `roll`...).                                                                    |
| `factory`        | `{ id: string; name: string } \| null` | Where a wire comes from; null for a box or anything else, or an item added before factories existed.            |
| `quantity`       | `number`                               | The stock in the store the list asked for (`warehouseId`), or in all the stores together; two decimals at most. |
| `minQuantity`    | `number \| null`                       | The minimum; at or below it the item is low. Null: no minimum.                                                  |
| `unitPriceMinor` | `number                                | null`                                                                                                           | The price of one unit, KWD fils; null when not priced.   |
| `valueMinor`     | `number                                | null`                                                                                                           | `quantity` at the price, KWD fils; null when not priced. |
| `low`            | `boolean`                              | Low in the store the list asked for, or in any store.                                                           |
| `stocks`         | `StoreStockDto[]`                      | Its stock in every store, in the stores' order.                                                                 |
| `active`         | `boolean`                              | False: kept for its history, no longer moved.                                                                   |
| `notes`          | `string \| null`                       | Up to 1,000 characters.                                                                                         |
| `lastMovementAt` | `string \| null`                       | ISO 8601 instant of the last movement; null when it never moved.                                                |
| `version`        | `number`                               | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite.                                  |
| `createdAt`      | `string`                               | ISO 8601 instant, UTC.                                                                                          |
| `updatedAt`      | `string`                               | ISO 8601 instant, UTC.                                                                                          |

#### `StoreItemNameDto`

| Field       | Type                          | Notes                                                               |
| ----------- | ----------------------------- | ------------------------------------------------------------------- |
| `id`        | `string`                      | uuid                                                                |
| `name`      | `string`                      | Up to 120 characters, unique within its category whatever its case. |
| `category`  | `StoreCategoryValue`          | `WIRE`, `BOX` or `OTHER`.                                           |
| `factory`   | `{ id: string; name: string } | null`                                                               | A wire's factory (one of the wire factories); null for anything else. |
| `unit`      | `string`                      | The unit an item added from it is counted in.                       |
| `createdAt` | `string`                      | ISO 8601 instant, UTC.                                              |

The items reference list, so adding an item picks it from the list (its name, category, factory and unit) instead of typing them: `GET /store/item-names` answers `{ data: StoreItemNameDto[] }`, by category and name. An item's name is still checked only for being unique; a name that leaves the list stays on the items named with it.

**Add a name** `POST /store/item-names`

<!-- body: createStoreItemNameSchema -->

| Field       | Required | Type                   | Notes                                                                 |
| ----------- | -------- | ---------------------- | --------------------------------------------------------------------- |
| `name`      | Yes      | string, min 1, max 120 |                                                                       |
| `category`  | Yes      | `WIRE`, `BOX`, `OTHER` |                                                                       |
| `factoryId` | No       | uuid or `null`         | Needed for a wire: one of the wire factories. None for anything else. |
| `unit`      | No       | string, min 1, max 20  | Default `Pcs`.                                                        |

**Change an item of the list** `PATCH /store/item-names/:id` (`store:update`): the items already added from it keep what they were given.

<!-- body: updateStoreItemNameSchema -->

| Field       | Required | Type                   | Notes                                         |
| ----------- | -------- | ---------------------- | --------------------------------------------- |
| `name`      | No       | string, min 1, max 120 |                                               |
| `category`  | No       | `WIRE`, `BOX`, `OTHER` | Moving to `BOX` or `OTHER` drops the factory. |
| `factoryId` | No       | uuid or `null`         | Needed for a wire: one of the wire factories. |
| `unit`      | No       | string, min 1, max 20  |                                               |

#### `StoreWarehouseDto`

| Field  | Type     | Notes     |
| ------ | -------- | --------- |
| `id`   | `string` | uuid      |
| `name` | `string` | `Mutlaa`. |

#### `StoreStockDto`

| Field       | Type                | Notes                                                  |
| ----------- | ------------------- | ------------------------------------------------------ |
| `warehouse` | `StoreWarehouseDto` | The store.                                             |
| `quantity`  | `number`            | The item's stock there (0 when it has none).           |
| `low`       | `boolean`           | Active, with a minimum, and this stock at or below it. |

#### `StoreSupplierDto`

| Field          | Type             | Notes                                           |
| -------------- | ---------------- | ----------------------------------------------- |
| `id`           | `string`         | uuid                                            |
| `name`         | `string`         | Up to 120 characters, unique whatever its case. |
| `phone`        | `string \| null` |                                                 |
| `notes`        | `string \| null` |                                                 |
| `receiptCount` | `number`         | How many receipts name it.                      |
| `createdAt`    | `string`         | ISO 8601 instant, UTC.                          |

`GET /store/suppliers` answers `{ data: StoreSupplierDto[] }`, by name. A deleted supplier's receipts stay, with its name in `party`.

**Add a supplier** `POST /store/suppliers`

<!-- body: createStoreSupplierSchema -->

| Field   | Required | Type                                          | Notes                     |
| ------- | -------- | --------------------------------------------- | ------------------------- |
| `name`  | Yes      | string, min 1, max 120                        | Unique whatever its case. |
| `phone` | No       | text, up to 40 characters, or `null`/empty    |                           |
| `notes` | No       | text, up to 1,000 characters, or `null`/empty |                           |

**Change a supplier** `PATCH /store/suppliers/:id` (`store:update`): only the fields sent.

<!-- body: updateStoreSupplierSchema -->

| Field   | Required | Type                                          | Notes                     |
| ------- | -------- | --------------------------------------------- | ------------------------- |
| `name`  | No       | string, min 1, max 120                        | Unique whatever its case. |
| `phone` | No       | text, up to 40 characters, or `null`/empty    |                           |
| `notes` | No       | text, up to 1,000 characters, or `null`/empty |                           |

#### `StoreFactoryDto`

| Field       | Type                   | Notes                                                              |
| ----------- | ---------------------- | ------------------------------------------------------------------ |
| `id`        | `string`               | uuid                                                               |
| `name`      | `string`               | Up to 80 characters, unique within its category whatever its case. |
| `category`  | `StoreFactoryCategory` | `WIRE` or `BOX`.                                                   |
| `itemCount` | `number`               | How many items come from it; it is deleted only at 0.              |
| `createdAt` | `string`               | ISO 8601 instant, UTC.                                             |

`GET /store/factories` answers `{ data: StoreFactoryDto[] }`, wires first, then by name.

**Add a factory** `POST /store/factories`

<!-- body: createStoreFactorySchema -->

| Field      | Required | Type                  | Notes |
| ---------- | -------- | --------------------- | ----- |
| `name`     | Yes      | string, min 1, max 80 |       |
| `category` | Yes      | `WIRE`                |       |

**Rename a factory** `PATCH /store/factories/:id` (`store:update`): its category stays.

<!-- body: updateStoreFactorySchema -->

| Field  | Required | Type                  | Notes                                          |
| ------ | -------- | --------------------- | ---------------------------------------------- |
| `name` | Yes      | string, min 1, max 80 | Unique within its category, whatever its case. |

<!-- list: STORE_FACTORY_CATEGORIES -->

`WIRE`, `BOX`

#### `StoreSummaryDto`

| Field        | Type     | Notes                                                                                             |
| ------------ | -------- | ------------------------------------------------------------------------------------------------- |
| `itemCount`  | `number` | Active items.                                                                                     |
| `lowCount`   | `number` | Active items at or below their minimum.                                                           |
| `outCount`   | `number` | Active items with no stock.                                                                       |
| `valueMinor` | `number` | The value of the stock at the items' prices, KWD fils (an item with no price counts for nothing). |

#### `StoreMovementDto`

| Field            | Type                                                                                                           | Notes                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `id`             | `string`                                                                                                       | uuid                                                                                                            |
| `item`           | `{ id: string; name: string; unit: string; category: StoreCategoryValue; factory: { id: string; name: string } | null }`                                                                                                         | The item moved, with a wire's factory.                                    |
| `warehouse`      | `StoreWarehouseDto`                                                                                            | The store whose stock it changed.                                                                               |
| `kind`           | `StoreMovementKindValue`                                                                                       | `RECEIVE`, `ISSUE`, `ADJUST` or `TRANSFER`.                                                                     |
| `change`         | `number`                                                                                                       | Signed: more than zero came in, less than zero went out.                                                        |
| `quantity`       | `number`                                                                                                       | The size of the change, never negative.                                                                         |
| `balanceAfter`   | `number`                                                                                                       | The store's stock right after it.                                                                               |
| `unitPriceMinor` | `number                                                                                                        | null`                                                                                                           | The item's price when it was made, KWD fils; null when the item had none. |
| `valueMinor`     | `number                                                                                                        | null`                                                                                                           | Its quantity at that price, KWD fils.                                     |
| `transfer`       | `{ id: string; warehouse: StoreWarehouseDto } \| null`                                                         | For a transfer, the other store; null otherwise.                                                                |
| `villa`          | `{ id: string; villaNumber: string } \| null`                                                                  | The villa an issue went to; null otherwise, or when the villa was deleted.                                      |
| `supplier`       | `{ id: string; name: string } \| null`                                                                         | The supplier a receipt came from; null otherwise, or when the supplier was deleted (its name stays in `party`). |
| `party`          | `string \| null`                                                                                               | The supplier of a receipt, or the person an issue went to.                                                      |
| `reference`      | `string \| null`                                                                                               | An invoice or delivery note number, up to 60 characters.                                                        |
| `note`           | `string \| null`                                                                                               | Up to 1,000 characters.                                                                                         |
| `movedOn`        | `string`                                                                                                       | YYYY-MM-DD, the day it happened.                                                                                |
| `createdBy`      | `{ id: string; name: string } \| null`                                                                         | Who recorded it; null for a user who has since been deleted.                                                    |
| `createdAt`      | `string`                                                                                                       | ISO 8601 instant, UTC, when it was recorded.                                                                    |
| `latest`         | `boolean`                                                                                                      | The item's last movement in its store (for a transfer, in both): the one that can be taken back.                |

**Categories**

<!-- list: STORE_CATEGORIES -->

`WIRE`, `BOX`, `OTHER`

**Movement kinds**

<!-- list: STORE_MOVEMENT_KINDS -->

`RECEIVE`, `ISSUE`, `ADJUST`, `TRANSFER`

**List the items** `GET /store/items`

<!-- query: listStoreItemsQuerySchema -->

| Parameter     | Type                                            | Notes                                                                                    |
| ------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `page`        | integer, 1 or more (default 1)                  |                                                                                          |
| `limit`       | integer, 1 to 1,000 (default 20)                |                                                                                          |
| `warehouseId` | uuid                                            | The store `quantity`, `low`, the sort by quantity, `low=true` and the summary are about. |
| `sort`        | `field`, `field:asc` or `field:desc`: see Sorts |                                                                                          |
| `search`      | text, up to 100 characters                      | Matches the name or the notes.                                                           |
| `category`    | `WIRE`, `BOX`, `OTHER`                          |                                                                                          |
| `factoryId`   | uuid                                            | The items of this factory.                                                               |
| `low`         | `true` or `false`                               | `true`: only the active items at or below their minimum.                                 |
| `active`      | `true` or `false`                               | Only the active, or only the inactive, items. Missing: all.                              |

**Sorts**

<!-- list: STORE_ITEM_SORT_FIELDS -->

`name`, `category`, `quantity`, `createdAt`

**Add an item** `POST /store/items`

<!-- body: createStoreItemSchema -->

| Field                | Required | Type                                          | Notes                                                                          |
| -------------------- | -------- | --------------------------------------------- | ------------------------------------------------------------------------------ |
| `name`               | Yes      | string, min 1, max 120                        | Unique whatever its case.                                                      |
| `category`           | Yes      | `WIRE`, `BOX`, `OTHER`                        |                                                                                |
| `unit`               | Yes      | string, min 1, max 20                         |                                                                                |
| `minQuantity`        | No       | number, 0 or more, two decimals, or `null`    |                                                                                |
| `unitPriceMinor`     | No       | integer, 0 or more, or `null`                 | The price of one unit, KWD fils.                                               |
| `factoryId`          | No       | uuid or `null`                                | Needed for a wire: one of the wire factories. None for a box or anything else. |
| `notes`              | No       | text, up to 1,000 characters, or `null`/empty |                                                                                |
| `openingQuantity`    | No       | number, 0 or more, two decimals               | The stock already there, recorded as a first receipt.                          |
| `openingWarehouseId` | No       | uuid                                          | The store the opening stock is in; needed with an `openingQuantity` above 0.   |

**Change an item** `PATCH /store/items/:id` (never its stock: that is a movement)

<!-- body: updateStoreItemSchema -->

| Field            | Required | Type                                          | Notes                                                                          |
| ---------------- | -------- | --------------------------------------------- | ------------------------------------------------------------------------------ |
| `name`           | No       | string, min 1, max 120                        |                                                                                |
| `category`       | No       | `WIRE`, `BOX`, `OTHER`                        |                                                                                |
| `unit`           | No       | string, min 1, max 20                         |                                                                                |
| `minQuantity`    | No       | number, 0 or more, two decimals, or `null`    |                                                                                |
| `unitPriceMinor` | No       | integer, 0 or more, or `null`                 | A new price values the stock from now on; past movements keep theirs.          |
| `factoryId`      | No       | uuid or `null`                                | Needed for a wire: one of the wire factories. None for a box or anything else. |
| `notes`          | No       | text, up to 1,000 characters, or `null`/empty |                                                                                |
| `active`         | No       | boolean                                       | `false` deactivates.                                                           |

**List the movements** `GET /store/movements`

<!-- query: listStoreMovementsQuerySchema -->

| Parameter     | Type                                     | Notes                                                                          |
| ------------- | ---------------------------------------- | ------------------------------------------------------------------------------ |
| `page`        | integer, 1 or more (default 1)           |                                                                                |
| `limit`       | integer, 1 to 1,000 (default 20)         |                                                                                |
| `warehouseId` | uuid                                     | The movements of this store.                                                   |
| `itemId`      | uuid                                     |                                                                                |
| `villaId`     | uuid                                     | The issues to this villa.                                                      |
| `kind`        | `RECEIVE`, `ISSUE`, `ADJUST`, `TRANSFER` |                                                                                |
| `from`        | date `YYYY-MM-DD`                        | Moved on or after this day.                                                    |
| `to`          | date `YYYY-MM-DD`                        | Moved on or before this day.                                                   |
| `search`      | text, up to 100 characters               | Matches the item name, the villa number, the party, the reference or the note. |

**Move stock** `POST /store/movements` answers `201 { data: StoreMovementDto }`

<!-- body: createStoreMovementSchema -->

| Field           | Required | Type                                          | Notes                                                                                            |
| --------------- | -------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `itemId`        | Yes      | uuid                                          | An active item.                                                                                  |
| `warehouseId`   | Yes      | uuid                                          | The store it happens in (for a transfer, the store it leaves).                                   |
| `toWarehouseId` | No       | uuid or `null`                                | Only for a `TRANSFER`, and needed for one: the other store.                                      |
| `kind`          | Yes      | `RECEIVE`, `ISSUE`, `ADJUST`, `TRANSFER`      |                                                                                                  |
| `quantity`      | Yes      | number, two decimals                          | `RECEIVE`, `ISSUE`, `TRANSFER`: how much, more than zero. `ADJUST`: the count, 0 or more.        |
| `villaId`       | No       | uuid or `null`                                | Only for an `ISSUE`. An issue needs `villaId` or `party`.                                        |
| `party`         | No       | text, up to 120 characters, or `null`/empty   | The supplier, or who received it.                                                                |
| `supplierId`    | No       | uuid or `null`                                | Only for a `RECEIVE`: a supplier from the list. Its name goes in `party` unless `party` is sent. |
| `reference`     | No       | text, up to 60 characters, or `null`/empty    |                                                                                                  |
| `note`          | No       | text, up to 1,000 characters, or `null`/empty |                                                                                                  |
| `movedOn`       | No       | date `YYYY-MM-DD`                             | Default today, in `APP_TIMEZONE`.                                                                |

`GET /store/villas/:villaId/value` (`store:read`) answers `{ data: { valueMinor, unpriced } }`: what the store issued to the villa, at the price each issue was made at (KWD fils), and how many of those issues had no price.

**Usage reports** (`store:read`): `GET /store/reports/items` answers `{ data: StoreUsageItemDto[] }` (the items received or issued in the period, most issued value first) and `GET /store/reports/villas` answers `{ data: StoreUsageVillaDto[] }` (the villas issued to, most value first). Values are at the price each movement was made at; a movement without a price is counted in `unpriced` and not in the value.

<!-- query: storeReportQuerySchema -->

| Parameter     | Type              | Notes                        |
| ------------- | ----------------- | ---------------------------- |
| `warehouseId` | uuid              | One store; missing: both.    |
| `from`        | date `YYYY-MM-DD` | Moved on or after this day.  |
| `to`          | date `YYYY-MM-DD` | Moved on or before this day. |

#### `StoreUsageItemDto`

| Field                | Type             | Notes                      |
| -------------------- | ---------------- | -------------------------- |
| `itemId`             | `string`         | uuid                       |
| `name`               | `string`         |                            |
| `unit`               | `string`         |                            |
| `factory`            | `string \| null` | A wire's factory.          |
| `received`           | `number`         | Received in the period.    |
| `issued`             | `number`         | Issued in the period.      |
| `receivedValueMinor` | `number`         | KWD fils.                  |
| `issuedValueMinor`   | `number`         | KWD fils.                  |
| `unpriced`           | `number`         | Movements without a price. |

#### `StoreUsageVillaDto`

| Field              | Type     | Notes                              |
| ------------------ | -------- | ---------------------------------- |
| `villaId`          | `string` | uuid                               |
| `villaNumber`      | `string` |                                    |
| `issues`           | `number` | Issues to the villa in the period. |
| `issuedValueMinor` | `number` | KWD fils.                          |
| `unpriced`         | `number` | Issues without a price.            |

**Count a whole store** `POST /store/counts` (`store:update`) answers `201 { data: { adjusted, unchanged } }`: every item whose stock in the store differs from what was counted gets a count movement (`ADJUST`), the others are left; all in one transaction.

<!-- body: createStoreCountSchema -->

| Field         | Required | Type                                                              | Notes                               |
| ------------- | -------- | ----------------------------------------------------------------- | ----------------------------------- |
| `warehouseId` | Yes      | uuid                                                              | The store counted.                  |
| `movedOn`     | No       | date `YYYY-MM-DD`                                                 | Default today, in `APP_TIMEZONE`.   |
| `note`        | No       | text, up to 1,000 characters, or `null`/empty                     | Default "Stock count".              |
| `lines`       | Yes      | `{ itemId: uuid; counted: number }[]`, 1 to 5,000, each item once | `counted`: 0 or more, two decimals. |

<!-- modules: store -->

**Errors:** `NO_FILE_PROVIDED`, `STORE_ADJUST_NO_CHANGE`, `STORE_FACTORY_IN_USE`, `STORE_FACTORY_NAME_TAKEN`, `STORE_FACTORY_NOT_FOUND`, `STORE_FACTORY_REQUIRED`, `STORE_FACTORY_WRONG_CATEGORY`, `STORE_ITEM_HAS_MOVEMENTS`, `STORE_ITEM_INACTIVE`, `STORE_ITEM_NAME_TAKEN`, `STORE_ITEM_NOT_FOUND`, `STORE_LIST_NAME_NOT_FOUND`, `STORE_LIST_NAME_TAKEN`, `STORE_MOVEMENT_NOT_FOUND`, `STORE_MOVEMENT_NOT_LATEST`, `STORE_STOCK_INSUFFICIENT`, `STORE_SUPPLIER_NAME_TAKEN`, `STORE_SUPPLIER_NOT_FOUND`, `STORE_WAREHOUSE_NOT_FOUND`, `VILLA_NOT_FOUND`

## Notifications

What the server raises for the signed-in user. There are eight kinds: two about a small work, `SMALL_WORK_DUE_SOON` (a pending work entered its last hours before the deadline) and `SMALL_WORK_OVERDUE` (a pending work passed its deadline), one about an open work, `OPEN_WORK_OVERDUE` (an open work that is not done passed its end date, in `APP_TIMEZONE`), and `OWNER_NOTE_REMINDER`: once a day (in `APP_TIMEZONE`) for every owner note not checked as done, to every active administrator and every active user with `owner-notes:read`. `FOREMAN_MISSION_REMINDER` is the same for every foreman mission not checked as done, to the users with `foreman-missions:read`. `PAYMENT_OVERDUE` comes once a day for every pending payment to a contractor past its due date, to the users with `payments:read`, until it is marked paid. Owner note, foreman mission and payment reminders are in the app only, never emailed. An open work's notification goes to every active administrator and every active user holding `open-works:read`, once per end date, and is never emailed. `STORE_LOW_STOCK` comes once a day for every active store item at or below its minimum in a store, to the users with `store:read`, until it is restocked: the item's name is in `villaNumber`, the low stores with their stock in `description` ("Mutlaa 4, Khitan 0"), its minimum in `contractorName`; `entity` is `{ type: "STORE_ITEM", id: <the item>, villaId: "" }`. It is in the app only, never emailed. `TODO_OVERDUE` comes once a day for every to-do not checked as done whose due date has passed (in `APP_TIMEZONE`), to every active administrator and every active user with `todos:read` who is not linked to an electrical engineer, until it is checked as done: `villaNumber` is `-` for a to-do about no villa, `description` is the start of its text, `contractorName` is `-`, `endDate` is the day it was due; `entity` is `{ type: "TODO", id: <the to-do>, villaId: <its villa, or empty> }`. It is in the app only, never emailed.

- **Own notifications only.** Every call is scoped to the caller; there is no way to read or mark someone else's. A notification that is not yours is `404 NOTIFICATION_NOT_FOUND`, the same as one that does not exist. No permission code is needed beyond being signed in.
- **Who gets them:** every active administrator and every active user holding `small-works:read`, at the moment the hourly job (and once at startup) finds the work in that situation. One notification per work, per situation and per end date: a work that stays due soon does not raise it again at every run. Giving the work a later end date, or moving it from `DONE` back to `PENDING`, is a new situation and can raise it again. A work that is marked `DONE` raises nothing.
- **Read state is per user.** `read` and `readAt` are the caller's own; marking a notification read does not change it for anyone else.
- **Both languages are in the answer** (`title` and `body` are `{ en, ar }`), so the client can switch language without asking again. The text is kept as it was when the notification was raised (`data`), so it does not change when the work is edited later. Use `entity` to open the work.
- The list is newest first. `meta.unreadCount` is the caller's unread notifications over the **whole** list, not only this page or filter: use it for the badge.
- A notification whose subject is finished is left out of the list and of `meta.unreadCount`: a small work or an open work that is done, an owner note, a foreman mission or a to-do marked done, a payment paid. It is hidden, not deleted: reopening the subject brings it back. Refresh the badge after a change that may finish one.
- **Poll** `GET /notifications?unread=true&limit=1` (about once a minute is enough) and read `meta.unreadCount`; there is no push channel.
- The administrators also get one digest email per run that raised something: a single message, English first and then Arabic (right to left), listing the works that became due soon or overdue.

#### `NotificationDto`

| Field       | Type                                                                                                                                             | Notes                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`        | `string`                                                                                                                                         | uuid                                                                                                                                                                                                                                                                                                                                            |
| `kind`      | `NotificationKindValue`                                                                                                                          | `SMALL_WORK_DUE_SOON`, `SMALL_WORK_OVERDUE`, `OPEN_WORK_OVERDUE`, `OWNER_NOTE_REMINDER`, `FOREMAN_MISSION_REMINDER`, `PAYMENT_OVERDUE`, `STORE_LOW_STOCK` or `TODO_OVERDUE`.                                                                                                                                                                    |
| `title`     | `{ en: string; ar: string }`                                                                                                                     | The headline, in both languages.                                                                                                                                                                                                                                                                                                                |
| `body`      | `{ en: string; ar: string }`                                                                                                                     | The sentence, in both languages.                                                                                                                                                                                                                                                                                                                |
| `entity`    | `{ type: "SMALL_WORK" \| "OPEN_WORK" \| "OWNER_NOTE" \| "FOREMAN_MISSION" \| "PAYMENT" \| "STORE_ITEM" \| "TODO"; id: string; villaId: string }` | What to open. `id` is the small work's, the open work's, the owner note's, the foreman mission's or the payment's id (`villaId` is empty for a payment with no villa).                                                                                                                                                                          |
| `data`      | `{ villaNumber: string; description: string; contractorName: string; endDate: string }`                                                          | The facts of the alert as they were when it was raised. `endDate` is YYYY-MM-DD. For an open work, `description` is its electrical phase and `contractorName` is `-` when it has none. For an owner note or a foreman mission, `description` is the start of its text, `contractorName` the owner's name and `endDate` the day of the reminder. |
| `read`      | `boolean`                                                                                                                                        | Whether the caller has read it.                                                                                                                                                                                                                                                                                                                 |
| `readAt`    | `string \| null`                                                                                                                                 | ISO 8601 instant, UTC, or null while unread.                                                                                                                                                                                                                                                                                                    |
| `createdAt` | `string`                                                                                                                                         | ISO 8601 instant, UTC: when the alert was raised.                                                                                                                                                                                                                                                                                               |

**Kinds**

<!-- list: NOTIFICATION_KINDS -->

`SMALL_WORK_DUE_SOON`, `SMALL_WORK_OVERDUE`, `OPEN_WORK_OVERDUE`, `OWNER_NOTE_REMINDER`, `FOREMAN_MISSION_REMINDER`, `PAYMENT_OVERDUE`, `STORE_LOW_STOCK`, `TODO_OVERDUE`

**List** `GET /notifications`

<!-- query: listNotificationsQuerySchema -->

| Parameter | Type                             | Notes                                                                                   |
| --------- | -------------------------------- | --------------------------------------------------------------------------------------- |
| `page`    | integer, 1 or more (default 1)   |                                                                                         |
| `limit`   | integer, 1 to 1,000 (default 20) |                                                                                         |
| `unread`  | `true`, `false`                  | `true`: only the notifications the caller has not read. `false` or absent: all of them. |

The answer is `{ data: NotificationDto[], meta }`, where `meta` is the usual page meta plus `unreadCount` (a number).

**Mark one read** `POST /notifications/:id/read`: answers the `NotificationDto` with `read: true`. Doing it twice is harmless and keeps the first `readAt`. No body, no `Idempotency-Key`.

**Mark all read** `POST /notifications/read-all`: answers `{ data: { updated: number } }`, the number of notifications that were unread. No body.

<!-- modules: notifications -->

**Errors:** `NOTIFICATION_NOT_FOUND`

## Site reports

A visit to a villa by an inspector: what was found and what to do, with a rating from 1 to 5.

- No natural key: a villa may have several visits on a day.
- The default sort is `visitDate` descending.

#### `SiteReportDto`

| Field             | Type                                                    | Notes                                                                          |
| ----------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `id`              | `string`                                                | uuid                                                                           |
| `villa`           | `{ id: string; villaNumber: string; location: string }` | `{ id, villaNumber, location }`.                                               |
| `visitDate`       | `string`                                                | YYYY-MM-DD                                                                     |
| `title`           | `string`                                                | Up to 150 characters.                                                          |
| `inspector`       | `string`                                                | Up to 100 characters.                                                          |
| `type`            | `SiteReportTypeValue`                                   | `INSPECTION`, `SAFETY`, `PROGRESS` or `QUALITY`.                               |
| `rating`          | `number`                                                | 1 to 5                                                                         |
| `findings`        | `string`                                                | Up to 5,000 characters.                                                        |
| `recommendations` | `string \| null`                                        | Up to 5,000 characters, or null.                                               |
| `createdBy`       | `{ id: string; name: string } \| null`                  | Who made it; null for the system or a user who has since been deleted.         |
| `version`         | `number`                                                | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite. |
| `createdAt`       | `string`                                                | ISO 8601 instant, UTC.                                                         |
| `updatedAt`       | `string`                                                | ISO 8601 instant, UTC.                                                         |

**Types**

<!-- list: SITE_REPORT_TYPES -->

`INSPECTION`, `SAFETY`, `PROGRESS`, `QUALITY`

**List** `GET /site-reports`

<!-- query: listSiteReportsQuerySchema -->

| Parameter   | Type                                            | Notes                                                  |
| ----------- | ----------------------------------------------- | ------------------------------------------------------ |
| `page`      | integer, 1 or more (default 1)                  |                                                        |
| `limit`     | integer, 1 to 1,000 (default 20)                |                                                        |
| `sort`      | `field`, `field:asc` or `field:desc`: see Sorts |                                                        |
| `villaId`   | uuid                                            |                                                        |
| `type`      | `INSPECTION`, `SAFETY`, `PROGRESS`, `QUALITY`   |                                                        |
| `rating`    | integer, 1 to 5                                 | Exactly this rating.                                   |
| `visitFrom` | date `YYYY-MM-DD`                               | Visit date on or after this day.                       |
| `visitTo`   | date `YYYY-MM-DD`                               | Visit date on or before this day.                      |
| `search`    | text, up to 100 characters                      | Matches the title, the inspector, or the villa number. |

**Sorts**

<!-- list: SITE_REPORT_SORT_FIELDS -->

`visitDate`, `villaNumber`, `rating`, `type`, `createdAt`

**Create** `POST /site-reports`, **change** `PATCH /site-reports/:id`

<!-- body: createSiteReportSchema -->

| Field             | Required | Type                                          | Notes                   |
| ----------------- | -------- | --------------------------------------------- | ----------------------- |
| `villaId`         | Yes      | uuid                                          |                         |
| `title`           | Yes      | string, min 1, max 150                        |                         |
| `visitDate`       | Yes      | date `YYYY-MM-DD`                             | At most tomorrow (UTC). |
| `inspector`       | Yes      | string, min 1, max 100                        |                         |
| `type`            | Yes      | `INSPECTION`, `SAFETY`, `PROGRESS`, `QUALITY` |                         |
| `rating`          | Yes      | integer, 1 to 5                               |                         |
| `findings`        | Yes      | string, min 1, max 5000                       |                         |
| `recommendations` | No       | text, up to 5,000 characters, or `null`/empty |                         |

<!-- body: updateSiteReportSchema -->

| Field             | Required | Type                                          | Notes |
| ----------------- | -------- | --------------------------------------------- | ----- |
| `title`           | No       | string, min 1, max 150                        |       |
| `visitDate`       | No       | date `YYYY-MM-DD`                             |       |
| `inspector`       | No       | string, min 1, max 100                        |       |
| `type`            | No       | `INSPECTION`, `SAFETY`, `PROGRESS`, `QUALITY` |       |
| `rating`          | No       | integer, 1 to 5                               |       |
| `findings`        | No       | string, min 1, max 5000                       |       |
| `recommendations` | No       | text, up to 5,000 characters, or `null`/empty |       |

<!-- modules: site-reports -->

**Errors:** `IMPORT_DATA_CHANGED`, `NO_FILE_PROVIDED`, `SITE_REPORT_NOT_FOUND`, `VILLA_NOT_FOUND`

## Daily labour

How many workers a contractor had on a villa on a day.

- **One row per villa, contractor and day** (`DAILY_LABOUR_EXISTS`, 409).
- The contractor must be the villa's own and active, as for every record of a villa.
- The default sort is `labourDate` descending.

#### `DailyLabourDto`

| Field         | Type                                                    | Notes                                                                          |
| ------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `id`          | `string`                                                | uuid                                                                           |
| `villa`       | `{ id: string; villaNumber: string; location: string }` | `{ id, villaNumber, location }`.                                               |
| `labourDate`  | `string`                                                | YYYY-MM-DD                                                                     |
| `contractor`  | `{ id: string; name: string }`                          | `{ id, name }`.                                                                |
| `labourCount` | `number`                                                | Workers the contractor had on site, 0 to 100,000.                              |
| `notes`       | `string \| null`                                        | Up to 500 characters, or null.                                                 |
| `createdBy`   | `{ id: string; name: string } \| null`                  | Who made it; null for the system or a user who has since been deleted.         |
| `version`     | `number`                                                | Counts the changes, from 1. Send it back as `If-Match` to refuse an overwrite. |
| `createdAt`   | `string`                                                | ISO 8601 instant, UTC.                                                         |
| `updatedAt`   | `string`                                                | ISO 8601 instant, UTC.                                                         |

**List** `GET /daily-labour`

<!-- query: listDailyLabourQuerySchema -->

| Parameter      | Type                                            | Notes                                                          |
| -------------- | ----------------------------------------------- | -------------------------------------------------------------- |
| `page`         | integer, 1 or more (default 1)                  |                                                                |
| `limit`        | integer, 1 to 1,000 (default 20)                |                                                                |
| `sort`         | `field`, `field:asc` or `field:desc`: see Sorts |                                                                |
| `villaId`      | uuid                                            |                                                                |
| `contractorId` | uuid                                            |                                                                |
| `labourFrom`   | date `YYYY-MM-DD`                               | Labour date on or after this day.                              |
| `labourTo`     | date `YYYY-MM-DD`                               | Labour date on or before this day.                             |
| `search`       | text, up to 100 characters                      | Matches the villa number, the contractor's name, or the notes. |

**Sorts**

<!-- list: DAILY_LABOUR_SORT_FIELDS -->

`labourDate`, `villaNumber`, `contractorName`, `labourCount`, `createdAt`

**Create** `POST /daily-labour`, **change** `PATCH /daily-labour/:id`

<!-- body: createDailyLabourSchema -->

| Field          | Required | Type                                        | Notes                                                                                  |
| -------------- | -------- | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `villaId`      | Yes      | uuid                                        |                                                                                        |
| `labourDate`   | Yes      | date `YYYY-MM-DD`                           | One row per villa, contractor and day (`DAILY_LABOUR_EXISTS`). At most tomorrow (UTC). |
| `contractorId` | Yes      | uuid, or `null`                             | Must be the villa's own active contractor.                                             |
| `labourCount`  | Yes      | integer, 0 to 100,000                       |                                                                                        |
| `notes`        | No       | text, up to 500 characters, or `null`/empty |                                                                                        |

<!-- body: updateDailyLabourSchema -->

| Field          | Required | Type                                        | Notes |
| -------------- | -------- | ------------------------------------------- | ----- |
| `labourDate`   | No       | date `YYYY-MM-DD`                           |       |
| `contractorId` | No       | uuid, or `null`                             |       |
| `labourCount`  | No       | integer, 0 to 100,000                       |       |
| `notes`        | No       | text, up to 500 characters, or `null`/empty |       |

<!-- modules: daily-labour -->

**Errors:** `CONTRACTOR_INACTIVE`, `CONTRACTOR_NOT_FOUND`, `CONTRACTOR_NOT_ON_VILLA`, `DAILY_LABOUR_EXISTS`, `DAILY_LABOUR_NOT_FOUND`, `IMPORT_DATA_CHANGED`, `NO_FILE_PROVIDED`, `VILLA_NOT_FOUND`

## Dashboard

`GET /dashboard/summary` answers the figures of the home page as one object. It needs `dashboard:read`, and then shows only the **cards** the caller may see ([permissions.md](permissions.md#the-dashboard)).

- **Every key is always present.** A key is `null` when the caller lacks the permission of its card, and its figures are not even worked out. Hide a `null` card; do not show it as zero.
- **A card with nothing to count is not `null`:** it holds zeros, an empty list, and a `null` average where there is nothing to average.
- The **villas card** is seven keys that are all present or all `null` together: `villas`, `progress`, `overdue`, `upcoming`, `mewFollowUp`, `mewInspection`, `byArea`.
- `progress` counts villas **derived from the phase progress**: not started (0 in every active phase), done (100 in every one of them, and there is at least one), in progress otherwise. The three add up to `villas.total`; `average` is the mean overall progress, one decimal.
- `overdue` and `upcoming` look at the villas' **target date**: overdue is before today, upcoming is from today to 30 days ahead (a villa due today is upcoming). `mewFollowUp.count` is the villas on the MEW follow-up list, put there by a person, never derived from the progress, that have not passed the MEW inspection (a passed villa leaves the list; taking the pass back returns it). `mewInspection.count` is the villas on the MEW inspection list that have not passed it yet.
- `maintenance` (`maintenance:read`) counts the maintenance villas still `open` and the ones checked as `solved`.
- `ownerNotes` (`owner-notes:read`) counts the owner notes still `open` (reminded daily) and the ones checked as `done`.
- `todos` (`todos:read`, and never for a user linked to an electrical engineer) counts the to-dos still `open`, of them the ones `overdue` (due before today in `APP_TIMEZONE`), and the ones checked as `done`.
- `foremanMissions` (`foreman-missions:read`) counts the foreman missions still `open` (reminded daily) and the ones checked as `done`.
- `payments` (`payments:read`) adds up the payments to contractors in KWD fils: still `pending` (`pendingCount` of them), `overdue` (pending past their due date, `APP_TIMEZONE`), and paid this month by paid date.
- `byArea` lists up to 50 areas, `topContractors` the 10 contractors with the most villas.
- The daily figures (`dailyReports`, `labour`) are `today` and `last7Days` (today and the six days before it). `dailyReports` counts every contractor's reports (a report belongs to a contractor, not to a villa); `labour` adds up the workers. "Today" is the **UTC day** ([below](#the-utc-day)).
- `openWorks.total`, `smallWorks.total`, `smallWorks.pending` and `siteReports` are over all time; `totalLabour` is per UTC day (today and yesterday). `smallWorks.dueSoon`, `smallWorks.overdue`, `delayedSmallWorks.dueSoon` and `delayedSmallWorks.overdue` count the pending works by the deadline rules of [Daily small works](#daily-small-works) (so they follow the application time zone and `SMALL_WORKS_ALERT_HOURS_BEFORE`, not the UTC day), and `smallWorks.urgent` lists up to 5 of those, earliest end date first (so the overdue ones come before the due soon ones), then the oldest. `delayedSmallWorks` is the same overdue and due soon counts as `smallWorks`, for a dedicated dashboard card.

#### `DashboardSummaryDto`

| Field               | Type                                                                                                                                                                                     | Notes                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `villas`            | `{ total: number } \| null`                                                                                                                                                              | The villas card (villas:read): villas, progress, overdue, upcoming, mewFollowUp and byArea.                                                                                                                                                                                                                                                                                              |
| `progress`          | `{ average: number; notStarted: number; inProgress: number; done: number } \| null`                                                                                                      | Derived on read from the phase progress, each phase read from the villa's open works. A villa is not started when it is at 0 in every active phase, done when it is at 100 in every one of them (and there is at least one), in progress otherwise. The three add up to the total. `average` is the mean of the villas' overall progress, with one decimal (0 with no villas or phases). |
| `overdue`           | `{ count: number } \| null`                                                                                                                                                              | Overdue and upcoming look at the target date of every villa.                                                                                                                                                                                                                                                                                                                             |
| `upcoming`          | `{ count: number } \| null`                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                                                                                          |
| `mewInspection`     | `{ count: number } \| null`                                                                                                                                                              | Villas on the MEW inspection list that have not passed it yet.                                                                                                                                                                                                                                                                                                                           |
| `mewFollowUp`       | `{ count: number } \| null`                                                                                                                                                              | Villas on the MEW follow-up list (put there by a person).                                                                                                                                                                                                                                                                                                                                |
| `byArea`            | `AreaCountsDto[] \| null`                                                                                                                                                                | Villas per area; an empty list with no villas.                                                                                                                                                                                                                                                                                                                                           |
| `topContractors`    | `ContractorCountsDto[] \| null`                                                                                                                                                          | The contractors with the most villas (up to 10, busiest first).                                                                                                                                                                                                                                                                                                                          |
| `openWorks`         | `{ total: number; delayed: number; byStatus: { NOT_STARTED: number; IN_PROGRESS: number; DELAYED: number; DONE: number }; overdue: number; overdueList: OverdueOpenWorkDto[]; } \| null` | Open works (open-works:read). `total` is all of them (the sum of `byStatus`); `delayed` is the ones whose status is `DELAYED` (the same number as `byStatus.DELAYED`). Overdue is the open-works list's own rule: an end date before today in `APP_TIMEZONE`, and not done. `overdueList` is up to 5 of those, the earliest end date first.                                              |
| `dailyReports`      | `DailyFiguresDto \| null`                                                                                                                                                                | Daily reports (daily-reports:read): how many were written for today, and for the last 7 days.                                                                                                                                                                                                                                                                                            |
| `smallWorks`        | `{ total: number; pending: number; dueSoon: number; overdue: number; urgent: UrgentSmallWorkDto[] } \| null`                                                                             | Daily small works (small-works:read): all of them (`total`, whatever the status); the ones still pending, over all time; how many of those are due soon and overdue (the rules of Daily small works, in the application time zone); and up to 5 of the most urgent of the latter two, earliest end date first.                                                                           |
| `siteReports`       | `{ count: number; averageRating: number \| null } \| null`                                                                                                                               | Site reports (site-reports:read): over all time. The average has one decimal and is null when there is no report.                                                                                                                                                                                                                                                                        |
| `labour`            | `DailyFiguresDto \| null`                                                                                                                                                                | Daily labour (daily-labour:read): the number of labourers, added up over the rows of today and of the last 7 days.                                                                                                                                                                                                                                                                       |
| `totalLabour`       | `{ today: number; yesterday: number } \| null`                                                                                                                                           | Workers on the labour daily reports of today, and of yesterday (UTC days).                                                                                                                                                                                                                                                                                                               | Total labour (daily-reports:read): the `workersCount` of every labour daily report added up, all time (not the number of reports). |
| `maintenance`       | `{ open: number; solved: number } \| null`                                                                                                                                               | Maintenance villas (maintenance:read): the ones still open, and the ones checked as solved.                                                                                                                                                                                                                                                                                              |
| `ownerNotes`        | `{ open: number; done: number } \| null`                                                                                                                                                 | Owner notes still open, and checked as done.                                                                                                                                                                                                                                                                                                                                             |
| `foremanMissions`   | `{ open: number; done: number } \| null`                                                                                                                                                 | Foreman missions still open, and checked as done.                                                                                                                                                                                                                                                                                                                                        |
| `payments`          | `{ pendingCount: number; pendingMinor: number; overdueCount: number; overdueMinor: number; paidThisMonthMinor: number } \| null`                                                         | Payments to contractors, KWD fils (1 KWD = 1000).                                                                                                                                                                                                                                                                                                                                        |
| `store`             | `{ itemCount: number; lowCount: number; outCount: number }                                                                                                                               | null`                                                                                                                                                                                                                                                                                                                                                                                    | The store (`store:read`), over the active items: how many, low in some store, and with no stock at all.                            |
| `todos`             | `{ open: number; overdue: number; done: number } \| null`                                                                                                                                | To-dos still open, of them past their due date, and checked as done.                                                                                                                                                                                                                                                                                                                     |
| `delayedSmallWorks` | `DelayedSmallWorksDto \| null`                                                                                                                                                           | Delayed small works (small-works:read): pending works that are overdue or due soon (same rules as notifications). Not the open-works `DELAYED` status.                                                                                                                                                                                                                                   |
| `generatedAt`       | `string`                                                                                                                                                                                 | ISO 8601 instant when the summary was worked out.                                                                                                                                                                                                                                                                                                                                        |

#### `DelayedSmallWorksDto`

| Field     | Type     | Notes                                                                      |
| --------- | -------- | -------------------------------------------------------------------------- |
| `overdue` | `number` | Pending works whose end date is before today in `APP_TIMEZONE`.            |
| `dueSoon` | `number` | Pending works due soon (`SMALL_WORKS_ALERT_HOURS_BEFORE` before deadline). |

#### `AreaCountsDto`

| Field    | Type     | Notes               |
| -------- | -------- | ------------------- |
| `areaId` | `string` | The area's id.      |
| `area`   | `string` | The area's name.    |
| `city`   | `string` |                     |
| `total`  | `number` | Villas in the area. |

#### `ContractorCountsDto`

| Field   | Type     | Notes                     |
| ------- | -------- | ------------------------- |
| `id`    | `string` | uuid                      |
| `name`  | `string` |                           |
| `total` | `number` | Villas of the contractor. |

#### `UrgentSmallWorkDto`

| Field         | Type                                  | Notes                                                 |
| ------------- | ------------------------------------- | ----------------------------------------------------- |
| `id`          | `string`                              | The small work's id.                                  |
| `villa`       | `{ id: string; villaNumber: string }` |                                                       |
| `description` | `string`                              |                                                       |
| `contractor`  | `{ id: string; name: string }`        |                                                       |
| `endDate`     | `string`                              | YYYY-MM-DD                                            |
| `deadlineAt`  | `string`                              | ISO 8601 instant, UTC: when the work becomes overdue. |
| `alert`       | `"overdue" \| "dueSoon"`              | Which of the two it is now.                           |

#### `OverdueOpenWorkDto`

| Field         | Type                                  | Notes                                               |
| ------------- | ------------------------------------- | --------------------------------------------------- |
| `id`          | `string`                              | The open work's id.                                 |
| `villa`       | `{ id: string; villaNumber: string }` |                                                     |
| `elecPhase`   | `{ name: string }`                    | The electrical phase it is filed under.             |
| `contractor`  | `{ name: string } \| null`            | null when the work has no contractor.               |
| `endDate`     | `string`                              | YYYY-MM-DD                                          |
| `overdueDays` | `number`                              | Whole days since the end date (1 the day after it). |

#### `DailyFiguresDto`

| Field       | Type     | Notes                            |
| ----------- | -------- | -------------------------------- |
| `today`     | `number` | For the UTC day.                 |
| `last7Days` | `number` | For the 7 UTC days ending today. |

An administrator's answer:

<!-- shape: DashboardSummaryDto -->

```json
{
  "villas": { "total": 120 },
  "progress": { "average": 42.5, "notStarted": 10, "inProgress": 90, "done": 20 },
  "overdue": { "count": 7 },
  "upcoming": { "count": 12 },
  "mewFollowUp": { "count": 5 },
  "mewInspection": { "count": 3 },
  "byArea": [
    { "areaId": "9d1a52f0-2b7e-4d6a-8c1f-5b3e7a90c412", "area": "New Cairo", "city": "Cairo", "total": 80 }
  ],
  "topContractors": [
    { "id": "e3e2d2c2-3333-4c4d-8e5f-607182930415", "name": "Nile Contracting", "total": 14 }
  ],
  "openWorks": {
    "total": 68,
    "delayed": 6,
    "byStatus": { "NOT_STARTED": 3, "IN_PROGRESS": 41, "DELAYED": 6, "DONE": 18 },
    "overdue": 4,
    "overdueList": [
      {
        "id": "0b6f2d4e-7a1c-4e9b-8d3f-5a2c1e0f9b84",
        "villa": { "id": "7c2e9b10-4a5d-4e3f-8a1b-9d6c0e2f4a58", "villaNumber": "P-014" },
        "elecPhase": { "name": "Wiring" },
        "contractor": { "name": "Nile Contracting" },
        "endDate": "2026-02-20",
        "overdueDays": 9
      }
    ]
  },
  "dailyReports": { "today": 31, "last7Days": 188 },
  "smallWorks": {
    "total": 30,
    "pending": 9,
    "dueSoon": 2,
    "overdue": 1,
    "urgent": [
      {
        "id": "5f0c7a52-1d3b-4a8e-9b6c-2e4d8f10a3b7",
        "villa": { "id": "7c2e9b10-4a5d-4e3f-8a1b-9d6c0e2f4a58", "villaNumber": "P-014" },
        "description": "Repair the garden wall",
        "contractor": { "id": "e3e2d2c2-3333-4c4d-8e5f-607182930415", "name": "Nile Contracting" },
        "endDate": "2026-02-27",
        "deadlineAt": "2026-02-27T21:00:00.000Z",
        "alert": "overdue"
      }
    ]
  },
  "siteReports": { "count": 64, "averageRating": 4.2 },
  "labour": { "today": 412, "last7Days": 2810 },
  "totalLabour": { "today": 412, "yesterday": 388 },
  "delayedSmallWorks": { "overdue": 1, "dueSoon": 2 },
  "maintenance": { "open": 4, "solved": 9 },
  "ownerNotes": { "open": 3, "done": 12 },
  "foremanMissions": { "open": 3, "done": 12 },
  "payments": {
    "pendingCount": 4,
    "pendingMinor": 5250500,
    "overdueCount": 1,
    "overdueMinor": 1250000,
    "paidThisMonthMinor": 9800000
  },
  "store": { "itemCount": 42, "lowCount": 3, "outCount": 1 },
  "todos": { "open": 6, "overdue": 2, "done": 14 },
  "generatedAt": "2026-03-01T09:30:00.000Z"
}
```

An employee who holds only `dashboard:read`, `villas:read` and `daily-reports:read`:

<!-- shape-top: DashboardSummaryDto -->

```json
{
  "villas": { "total": 120 },
  "progress": { "average": 42.5, "notStarted": 10, "inProgress": 90, "done": 20 },
  "overdue": { "count": 7 },
  "upcoming": { "count": 12 },
  "mewFollowUp": { "count": 5 },
  "mewInspection": { "count": 3 },
  "byArea": [
    { "areaId": "9d1a52f0-2b7e-4d6a-8c1f-5b3e7a90c412", "area": "New Cairo", "city": "Cairo", "total": 80 }
  ],
  "topContractors": null,
  "openWorks": null,
  "dailyReports": { "today": 31, "last7Days": 188 },
  "smallWorks": null,
  "siteReports": null,
  "labour": null,
  "totalLabour": { "today": 96, "yesterday": 120 },
  "delayedSmallWorks": null,
  "maintenance": null,
  "ownerNotes": null,
  "foremanMissions": null,
  "payments": null,
  "store": null,
  "todos": null,
  "generatedAt": "2026-03-01T09:30:00.000Z"
}
```

`GET /dashboard/recent-activity` answers the latest audit entries, newest first, as an array of `AuditLogListItemDto` (see [Audit log](#audit-log)); it is in the language of the request.

<!-- query: recentActivityQuerySchema -->

| Parameter | Type                          | Notes             |
| --------- | ----------------------------- | ----------------- |
| `limit`   | integer, 1 to 50 (default 20) | How many entries. |

### Charts

`GET /dashboard/charts` answers `{ data: DashboardChartsDto }`, cut chart by chart like the summary (see [permissions.md](permissions.md#the-dashboard)): a chart the caller may not see is `null`.

- `progressTrend`: the last 6 months (APP_TIMEZONE), oldest first. Each is the villas' average overall progress at the month's end (now for the current month), rebuilt from the open works' history like the monthly progress; the current month counts every villa there is.
- `phaseStatus`: every active electrical phase in display order, with its open works by status.
- `labourByDay`: the last 14 UTC days, oldest first, today included; a day without labour is 0.
- `paymentsByMonth`: the last 6 months, oldest first, by paid date; a month without a payment is 0.

#### `DashboardChartsDto`

| Field             | Type                              | Notes                                   |
| ----------------- | --------------------------------- | --------------------------------------- |
| `progressTrend`   | `ProgressTrendPointDto[] \| null` | Needs `villas:read`.                    |
| `phaseStatus`     | `PhaseStatusRowDto[] \| null`     | Needs `open-works:read`.                |
| `labourByDay`     | `LabourDayDto[] \| null`          | Needs `daily-labour:read`.              |
| `paymentsByMonth` | `PaymentMonthDto[] \| null`       | Needs `payments:read`.                  |
| `generatedAt`     | `string`                          | ISO 8601 instant the figures were read. |

#### `ProgressTrendPointDto`

| Field     | Type     | Notes                                            |
| --------- | -------- | ------------------------------------------------ |
| `month`   | `string` | YYYY-MM.                                         |
| `average` | `number` | Average overall progress, 0 to 100, one decimal. |
| `done`    | `number` | Villas at 100.                                   |
| `villas`  | `number` | Villas counted.                                  |

#### `PhaseStatusRowDto`

| Field         | Type     | Notes                   |
| ------------- | -------- | ----------------------- |
| `elecPhaseId` | `string` | The phase.              |
| `name`        | `string` | Its name.               |
| `notStarted`  | `number` | Open works not started. |
| `inProgress`  | `number` | In progress.            |
| `delayed`     | `number` | Delayed.                |
| `done`        | `number` | Done.                   |

#### `LabourDayDto`

| Field     | Type     | Notes                                             |
| --------- | -------- | ------------------------------------------------- |
| `day`     | `string` | YYYY-MM-DD (UTC).                                 |
| `workers` | `number` | Workers on the daily labour that day, all villas. |

#### `PaymentMonthDto`

| Field       | Type     | Notes                      |
| ----------- | -------- | -------------------------- |
| `month`     | `string` | YYYY-MM.                   |
| `paidMinor` | `number` | Paid that month, KWD fils. |

<!-- modules: dashboard, dashboard-charts -->

**Errors:** none of its own

## Audit log

An append-only record of who changed what: every create, change, delete, sign-in, import and export writes an entry in the same transaction as the change, and an entry can never be edited or deleted. It needs `audit:read`. The only change an entry ever undergoes is its `actor` becoming `null` when that user is deleted.

- A list item says **what happened** with a code and a label: `action` is the stable code (`villa.create`, what the `action` filter takes) and `actionLabel` is its meaning in the language of the request (`Accept-Language`). An action this version has no label for shows its code as the label.
- It says **what it was about** with `entity` (the label of the kind of record, translated), `entityCode` (the stable code, what the `entity` filter takes), `entityId`, `entityName` and `entityDetail`:
  - `entityName` is the record's name: a villa's number, a contractor's, engineer's or user's name, a file's original name. It is filled **also when the record has been deleted since**, from the entry's own snapshot, and is `null` only when no name can be found.
  - `entityDetail` is a second line that tells two of the same name apart: for a user it is the email, for every other entity `null`.
- **Filters need codes, not labels.** `GET /audit-logs/filters` gives the lists for the dropdowns: `actions` and `entities` are the codes, `actionLabels` and `entityLabels` map each code to its label in the language of the request, and `actors` are the users that appear in the log. The lists hold every action and entity the application knows, whether or not an entry exists for it yet, plus any only the log holds (an old one). Show the label, send the code.
- `search` matches the action and the entity **codes**, not the labels.
- Entries written before the villa rename carry the old codes; the `action` and `entity` filters match those as well.
- The detail (`GET /audit-logs/:id`) adds `before` and `after`, the record as it was and as it became (JSON, secrets removed), either of which is `null` when it does not apply.
- The default and only sort is `createdAt`, newest first.

#### `AuditActorDto`

| Field   | Type     | Notes                                               |
| ------- | -------- | --------------------------------------------------- |
| `id`    | `string` | uuid                                                |
| `name`  | `string` | The name now; the entry keeps pointing at the user. |
| `email` | `string` | The user's email now.                               |

#### `AuditLogListItemDto`

| Field          | Type                    | Notes                                                                                                                                                                                                                                           |
| -------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`           | `string`                | uuid                                                                                                                                                                                                                                            |
| `actor`        | `AuditActorDto \| null` | Who did it; null for the system, or when the user has since been deleted.                                                                                                                                                                       |
| `action`       | `string`                | The stable code that is stored (what the `action` filter takes), e.g. `villa.create`.                                                                                                                                                           |
| `actionLabel`  | `string`                | What the action means, in the language of the request. The code itself for an action this version has no label for.                                                                                                                             |
| `entity`       | `string`                | The entity's label in the language of the request, e.g. `Villa` / `فيلا`.                                                                                                                                                                       |
| `entityCode`   | `string`                | The stable code the entity is stored under (what the `entity` filter takes), e.g. `Villa`.                                                                                                                                                      |
| `entityId`     | `string \| null`        | The id of the record the entry is about; null when none.                                                                                                                                                                                        |
| `entityName`   | `string \| null`        | What the entry is about, by name: a villa's number, a contractor's, engineer's or user's name, a file's original name. null when none can be found. Present for a record that has since been deleted too (taken from the entry's own snapshot). |
| `entityDetail` | `string \| null`        | A second line that tells two of the same name apart: a user's email. null for every other entity.                                                                                                                                               |
| `ip`           | `string \| null`        | null for a system action.                                                                                                                                                                                                                       |
| `userAgent`    | `string \| null`        | null for a system action.                                                                                                                                                                                                                       |
| `requestId`    | `string \| null`        | The `X-Request-Id` of the request that made the change.                                                                                                                                                                                         |
| `createdAt`    | `string`                | ISO 8601 instant, UTC.                                                                                                                                                                                                                          |

#### `AuditLogDetailDto`

| Field          | Type                    | Notes                                                                   |
| -------------- | ----------------------- | ----------------------------------------------------------------------- |
| `id`           | `string`                | uuid                                                                    |
| `actor`        | `AuditActorDto \| null` | As in the list.                                                         |
| `action`       | `string`                | As in the list.                                                         |
| `actionLabel`  | `string`                | As in the list.                                                         |
| `entity`       | `string`                | As in the list.                                                         |
| `entityCode`   | `string`                | As in the list.                                                         |
| `entityId`     | `string \| null`        | As in the list.                                                         |
| `entityName`   | `string \| null`        | As in the list.                                                         |
| `entityDetail` | `string \| null`        | As in the list.                                                         |
| `ip`           | `string \| null`        | As in the list.                                                         |
| `userAgent`    | `string \| null`        | As in the list.                                                         |
| `requestId`    | `string \| null`        | As in the list.                                                         |
| `createdAt`    | `string`                | ISO 8601 instant, UTC.                                                  |
| `before`       | `Json \| null`          | The record before the change (JSON), or null. Secrets are never stored. |
| `after`        | `Json \| null`          | The record after the change (JSON), or null.                            |

#### `AuditFiltersDto`

| Field          | Type                             | Notes                                                                                   |
| -------------- | -------------------------------- | --------------------------------------------------------------------------------------- |
| `actions`      | `string[]`                       | Every action code the application knows, plus any that only the log holds (an old one). |
| `actionLabels` | `Record<string, string>`         | Object: action code to its label, in the language of the request.                       |
| `entities`     | `string[]`                       | Every entity code, as `actions`.                                                        |
| `entityLabels` | `Record<string, string>`         | Object: entity code to its label, in the language of the request.                       |
| `actors`       | `{ id: string; name: string }[]` | Users who appear in the log (at most 100), for a picker.                                |

A list item, in Arabic (`Accept-Language: ar` would translate `actionLabel` and `entity`):

<!-- shape: AuditLogListItemDto -->

```json
{
  "id": "0b8e2f4c-5d3a-4a1e-b6c7-9e8d7c6b5a40",
  "actor": { "id": "6f1c1c1e-3a52-4c0e-9d57-2a3a3f0f9a11", "name": "Mona Adel", "email": "mona@example.com" },
  "action": "user.deactivate",
  "actionLabel": "Deactivate user",
  "entity": "User",
  "entityCode": "User",
  "entityId": "7a2d3e4f-6b5c-4d8e-9f01-a2b3c4d5e6f7",
  "entityName": "Karim Fawzy",
  "entityDetail": "karim@example.com",
  "ip": "203.0.113.5",
  "userAgent": "Mozilla/5.0",
  "requestId": "0c5f2f4e-6a52-4a6b-9f3a-1c1f7b7a1d10",
  "createdAt": "2026-03-01T09:30:00.000Z"
}
```

The filters answer:

<!-- shape-top: AuditFiltersDto -->

```json
{
  "actions": ["user.activate", "user.deactivate", "villa.create"],
  "actionLabels": {
    "user.activate": "Activate user",
    "user.deactivate": "Deactivate user",
    "villa.create": "Create villa"
  },
  "entities": ["User", "Villa"],
  "entityLabels": { "User": "User", "Villa": "Villa" },
  "actors": [{ "id": "6f1c1c1e-3a52-4c0e-9d57-2a3a3f0f9a11", "name": "Mona Adel" }]
}
```

**List** `GET /audit-logs`

<!-- query: listAuditLogsQuerySchema -->

| Parameter  | Type                                            | Notes                                                                                      |
| ---------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `page`     | integer, 1 or more (default 1)                  |                                                                                            |
| `limit`    | integer, 1 to 1,000 (default 20)                |                                                                                            |
| `sort`     | `field`, `field:asc` or `field:desc`: see Sorts |                                                                                            |
| `actorId`  | uuid                                            | One user's actions.                                                                        |
| `action`   | text, up to 100 characters                      | An action code. Entries written before the villa rename are matched by their old code too. |
| `entity`   | text, up to 100 characters                      | An entity code, e.g. `Villa`. Old codes match too.                                         |
| `entityId` | text, up to 100 characters                      | One record's history.                                                                      |
| `from`     | `YYYY-MM-DD` or an ISO 8601 instant             | A day alone starts at 00:00:00.000 UTC.                                                    |
| `to`       | `YYYY-MM-DD` or an ISO 8601 instant             | A day alone ends at 23:59:59.999 UTC. Not before `from` (400).                             |
| `search`   | text, up to 100 characters                      | Matches the action or the entity code.                                                     |

**Sorts**

<!-- list: AUDIT_SORT_FIELDS -->

`createdAt`

<!-- modules: audit -->

**Errors:** `AUDIT_LOG_NOT_FOUND`

## Health

`GET /health` needs no sign-in and has no `data` wrapper: `200 { "status": "ok" }`, or `503 { "status": "degraded" }` when the database does not answer. Use it for a load balancer or an uptime check.

#### `HealthStatusDto`

| Field    | Type                 | Notes                                                                           |
| -------- | -------------------- | ------------------------------------------------------------------------------- |
| `status` | `"ok" \| "degraded"` | `ok`, or `degraded` when the database does not answer (the status is then 503). |

## The UTC day

**Every date in the API is a UTC day, and "today" is the UTC day.** A calendar day travels as `YYYY-MM-DD` and is stored exactly as sent: the API never shifts it for a time zone. What the **server** works out from "now" is cut at UTC midnight:

- the dashboard's `today` and `last7Days` figures, `overdue` and `upcoming`;
- an open work's `overdue` flag and the `overdue` filter;
- the latest day a record may be dated (tomorrow, in UTC).

A site in Egypt is two hours ahead of UTC (three in summer time), so for the first two or three hours after local midnight the server still believes it is yesterday: a report written at 01:00 local on the 5th still counts toward the 4th's `today` figures, an item due on the 4th is not yet `overdue`, and a record dated the 6th (local tomorrow) is refused as too far ahead until UTC midnight passes. From then on the figures are right. A time (`createdAt`, `generatedAt`, an audit time) is an ISO 8601 instant: convert it to local time for display, and send `from` and `to` in the audit filters as instants if a local day is wanted. This is a known limit of the design, not a bug to work around: a frontend should send the day the user picked, and show the times it receives in local time.
