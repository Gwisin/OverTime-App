# OverTime Cloudflare Worker

`worker.js` is the single source of truth for the production Cloudflare Worker. Do not create a new active source file for each release. Git commits and tags retain previous versions; `CHANGELOG.md` records release notes, and `DEPLOYMENTS.md` records what was actually copied to Cloudflare.

## Runtime data

The Worker uses a GitHub repository as its runtime data store:

- `users.json`: user profile, organization, approval status, and signature path
- `data/index.json`: plan summaries used by list requests
- `data/plans/{id}.json`: complete plan records
- `signatures/{email}.png`: current user signature images

Prefer a private data repository separate from this application source repository. Do not commit production data or secrets to this repository.

## Cloudflare configuration

Configure these values in Cloudflare rather than in source code:

- `GITHUB_TOKEN`: fine-grained token with only the required data-repository permissions
- `GITHUB_OWNER`: data-repository owner
- `GITHUB_REPO`: data-repository name
- `GITHUB_BRANCH`: data branch; defaults to `main`
- `GOOGLE_CLIENT_ID`: Google OAuth client ID used by the frontend
- `ALLOWED_ORIGIN`: required comma-separated list of deployed frontend origins; browser requests fail closed when omitted
- `SESSION_SECRET`: a cryptographically random secret of at least 32 bytes, stored as a Cloudflare Worker secret; required for the new frontend login flow. Keep it stable across deployments. Rotation invalidates all existing app sessions. Never reuse `GITHUB_TOKEN` or commit the secret.
- `ADMIN_EMAILS`: comma-separated administrator email addresses

The Worker accepts Google ID tokens and signed OverTime app sessions. Google ID tokens remain supported for existing API clients. It verifies RS256 signatures using Web Crypto and Google's rotating public keys from `https://www.googleapis.com/oauth2/v3/certs`. Only public keys are cached (following the response max-age); tokens are not cached. `users.json` is cached for 60 seconds per Worker instance to cut GitHub reads and latency, and the cache is cleared as soon as a write succeeds, so approvals, suspensions and role changes made in the app take effect on the next request. Changes made directly in the data repository can take up to 60 seconds (and, on another instance, up to 60 seconds more). Plan data is revalidated on every request — if the file is unchanged GitHub answers 304, which does not count against the API rate limit, and the previously read body is reused. The existing `GOOGLE_CLIENT_ID` configuration and email-keyed user records are retained. No new secrets, packages, build step, or data migration are needed. Remove any legacy `TEST_LOGIN_SECRET` setting from Cloudflare before deployment.

## Local checks

Run from the repository root:

```bash
node --check worker/worker.js
npm --prefix worker test
```

## Manual deployment rule

1. Make and review changes in `worker/worker.js`; do not edit the Cloudflare copy independently.
2. Run the local checks and commit the exact source to be deployed.
3. Copy the complete committed `worker/worker.js` into the Cloudflare editor and deploy it.
4. Perform login and API smoke tests.
5. Add the deployed commit, version, date, and result to `DEPLOYMENTS.md`.
6. If an emergency edit is made in Cloudflare, copy the complete deployed source back into `worker/worker.js`, test it, and commit it before starting other work.

## ADMIN vendor test mode

Approved vendors can use **조회 범위 → 전체 업체 조회** (or a company filter) to browse other companies' plans and open reference details. These responses include work content, manager names, and approval status, but omit emails, phone numbers, signature paths, rejection comments, and internal fields. Reference detail responses add `readOnly: true`; the frontend shows a reference notice and hides PDF output. Signature API access and all write permissions retain their existing restrictions. Same-company, author, Hyundai, and ADMIN full detail responses remain unchanged. No stored data is rewritten. Deploy both `index.html` and `worker/worker.js` for this behavior.

After Google login, ADMIN accounts can use **마이페이지 → 업체 사용자로 전환**. The frontend sends `X-OverTime-Test-Mode: vendor`; the Worker verifies the live approved account and `ADMIN_EMAILS` on each request, then applies vendor permissions for the fixed company `[테스트] 협력업체`. No user record, signature, or Google identity is replaced. Test plans use the normal production data store and the real ADMIN email as their author. Existing vendor rules apply, including read-only all-company lists and author access to their own plans.

The banner provides **ADMIN으로 돌아가기**. Reloading or logging out also clears the mode. Deploy both the frontend and Worker; the frontend refuses to enter test mode if the Worker does not explicitly confirm it. No additional secrets or environment settings are required.

## Login persistence until Sunday noon (Asia/Seoul)

The frontend exchanges a verified Google ID token with `POST /api/auth` using
`{ idToken, issueSession: true }`. The response retains the existing account-status
contract and adds `sessionToken` and `sessionExpiresAt` (Unix milliseconds).
Sessions are signed with HMAC-SHA256 using `SESSION_SECRET`, bound to
`GOOGLE_CLIENT_ID`, and expire at the next Sunday 12:00 in Asia/Seoul (UTC+09:00).
Restoration sends the session as `idToken` without `issueSession`; it does not
renew or extend the session. A login at or after Sunday noon expires the following Sunday.
Previously issued daily sessions keep their original expiry and cannot cross Sunday noon;
logging in again issues a weekly session. Session tokens cannot be exchanged for new sessions.
No expired Google token is accepted to issue a session.

The browser stores the app session in first-party localStorage (`overtimeSession`)
and uses the existing Authorization Bearer header, avoiding third-party cookies
and silent Google sign-in. This retains the existing script-readable bearer-token
storage model; protect the frontend against XSS. Same browser/profile/origin is
required. Private browsing and clearing site data can remove the session.

The frontend checks expiry on boot, API requests, a Sunday noon timer, and browser
focus/pageshow/visibility restoration. Background browsers cannot be forced to
execute at Sunday noon, but the server rejects the session from Sunday noon onward and
the UI clears it when resumed. Transient network/5xx failures preserve the stored
session and offer retry. Logout clears local state and propagates to other tabs;
this stateless design does not individually revoke copied tokens on the server.
The existing live account-status and authorization checks remain in force on every
protected request; suspension blocks access even before Sunday noon. Session payloads
do not contain stored roles, signature paths or contact data. No data migration or
session database is required.

Deployment order: configure `SESSION_SECRET`, deploy the Worker, then deploy
`index.html`. Old frontends keep working with Google tokens; new frontends require
the upgraded Worker and fail with a setup message if the secret is missing. Valid
legacy stored Google tokens are exchanged once; expired ones require Google login.
After Sunday noon the app shows the Google login button and does not silently sign
back in. Run the complete regression suite plus Safari/Chromium checks for refresh,
closing/reopening, mobile background return, network recovery, logout and Sunday noon.

Detailed Korean deployment steps: [DEPLOY-LOGIN-KO.md](DEPLOY-LOGIN-KO.md).
