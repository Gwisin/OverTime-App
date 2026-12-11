# Changelog

Notable application and Worker changes are recorded here. Worker versions describe the Worker source; actual production deployments are recorded separately in `DEPLOYMENTS.md`.

## [Unreleased]

### 화면 테마: 밝게 / 다크 / 기기 설정 따르기

- 헤더에 테마 버튼을 추가하고 밝게·다크·기기 설정 따르기 세 가지를 고를 수 있게 함. 고른 값은 그 기기의 `localStorage`에 저장되며, 첫 화면을 그리기 전에 적용해 깜빡임이 없음.
- 다크 색상은 기존 밝은 화면의 색상 변수를 그대로 두고 `html[data-theme="dark"]`에서 값만 바꿈. 본문 대비는 밝은 화면과 비슷한 수준(약 14:1)을 유지.
- 서명 입력·서명 표시 칸은 검은 잉크로 그리므로 테마와 무관하게 밝게 유지하고, PDF 출력은 인쇄용 밝은 색을 그대로 사용.
- 저장 데이터·API·로그인·권한에는 영향 없음.

### 자정까지 로그인 유지

- Google 로그인 후 발급한 앱 세션으로 한국 시간 자정까지 로그인 유지. 새로고침·브라우저 재실행 후 복원하며 만료 시각은 연장하지 않음.
- 일시적인 통신·서버 오류에서는 세션을 유지하고 재시도 제공. 자정 타이머, 화면 복귀 및 API 요청에서 만료 처리.
- 기존 Google 인증·계정 상태·권한·저장 데이터 유지. 서버의 `SESSION_SECRET` 설정과 Worker → 프론트엔드 순서 배포 필요. 운영 배포 미수행.


### Changed

- Add an ADMIN-only vendor test mode using the existing Google identity; apply vendor permissions on every Worker request without changing the stored account.

- Allow ADMIN accounts to delete approved and rejected plans from the detail view; preserve existing deletion permissions for other accounts.

- Measure frontend route/API/export durations locally and expose Worker operation durations and call counts through `Server-Timing`.
- Parallelize independent plan-form reads; skip company lookup for vendor forms; reuse short-lived company and manager directory requests with account isolation and invalidation after writes.
- Load PDF/ZIP libraries only when exporting, with shared loads, timeouts and retries.
- Verify Google ID-token signatures inside the Worker with cached rotating Google public keys; continue checking live account status on every protected request and preserve email-keyed stored records.
- Reuse the authorized plan read during submission instead of fetching the same plan again.

- Generate single and batch plan PDFs with selectable Korean text and vector tables; retain signature images and per-plan ZIP downloads.
- Limit batch downloads to one inclusive calendar month, show progress, prevent concurrent downloads, and reuse font and manager-directory loads.

- Avoid a second `users.json` read/write cycle when registration includes a signature.
- Remove duplicated version-history headers from `index.html` and `worker/worker.js`; Git history and this changelog are the version record.
- Remove the stale duplicate account-status test that referenced a retired versioned Worker source, restoring the documented Worker test command.

### Security

- Remove the production test-login bypass and its frontend controls so all authentication uses Google token verification.
- Prevent registration from overwriting any existing account or signature record.
- Require configured frontend origins for browser API requests and reject untrusted origins before external calls.
- Limit JSON request sizes, validate plan and registration field lengths and formats, and persist only allowed plan fields.
- Hide internal GitHub and Worker error details behind traceable generic error responses.
- Escape server-provided values in the home plan list, company filter, and plan detail view.
- Escape existing plan, company, and manager values rendered in the plan edit form.
- Escape user identity and company values rendered in the header, registration, my-page, and pending-user approval views.
- Replace plan-ID inline event handlers in those views with programmatically bound listeners.
- Replace plan-ID inline save handlers in the edit form with programmatically bound listeners.
- Replace pending-user email inline approval handlers with index-based bound listeners.
- Replace ADMIN user-row and edit-form inline handlers with index-based bound listeners.
- Restrict plan status CSS classes to known status values.
- Restrict ADMIN user status CSS classes to known status values.

## [1.4.1] - 2026-10-02

### Fixed

- Centralized account-status classification so login and protected APIs apply the same approval rule.
- Reject missing, malformed, or role-like account status values instead of reporting a successful login that later receives API 403 responses.

### Compatibility

- No API endpoint or stored field was removed.
- Valid `pending`, `rejected`, `suspended`, and `approved` behavior is preserved.
- Existing records with values such as `status: "hyundai"` require a read-only audit and explicit correction after their real approval state is confirmed; the Worker does not auto-approve them.

## [1.4.0] - 2026-10-01

### Added

- Defined vendor, Hyundai, and Hyundai ADMIN authorization tiers.
- Applied server-side restrictions for plan creation, editing, submission, approval, rejection, and deletion.

### Fixed

- Rejected unsafe plan IDs that could manipulate GitHub data paths.
- Prevented clients from overwriting server-managed plan fields.
- Restored simultaneous user name and phone updates.

## [1.3.0] - 2026-09-30

### Changed

- Allowed Hyundai users to delete draft and pending plans while retaining the approved-plan deletion restriction.

## [1.2.0] - 2026-09-29

### Added

- Added `scope=all` and `company` plan-list filters while retaining role-based defaults.

## [1.1.0] - 2026-09-29

### Fixed

- Ensured ADMIN accounts receive the full plan list regardless of their stored company.
- Made company renaming safer and repeatable by updating plans before user records.
