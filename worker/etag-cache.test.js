import assert from "node:assert/strict";
import test from "node:test";

import worker, { resetGhFileCacheForTests, resetUsersCacheForTests } from "./worker.js";

const env = {
  ADMIN_EMAILS: "admin@example.com",
  ALLOWED_ORIGIN: "https://example.com",
  GITHUB_BRANCH: "main",
  GITHUB_OWNER: "owner",
  GITHUB_REPO: "repo",
  GITHUB_TOKEN: "github-token",
  GOOGLE_CLIENT_ID: "google-client-id",
};

const users = {
  "vendor@example.com": { name: "Vendor", company: "협력사", org: "vendor", status: "approved" },
};

function companiesResponse() {
  return worker.fetch(new Request("https://worker.example/api/companies"), env);
}

// users.json은 1분 캐시되므로, 같은 순간의 반복 요청은 GitHub를 다시 부르지 않는다.
test("repeated reads inside the users cache window call GitHub once", async () => {
  resetUsersCacheForTests();
  const originalFetch = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async () => {
    reads += 1;
    return Response.json(
      { sha: "sha-1", content: Buffer.from(JSON.stringify(users)).toString("base64"), encoding: "base64" },
      { headers: { ETag: '"etag-1"' } }
    );
  };
  try {
    assert.deepEqual(await (await companiesResponse()).json(), { companies: ["협력사"] });
    assert.deepEqual(await (await companiesResponse()).json(), { companies: ["협력사"] });
    assert.equal(reads, 1);
  } finally {
    globalThis.fetch = originalFetch;
    resetUsersCacheForTests();
    resetGhFileCacheForTests();
  }
});

// 캐시가 비워진 뒤에는 ETag로 재검증하고, 바뀌지 않았으면 304 응답의 본문 없이 직전 값을 재사용한다.
test("cache expiry revalidates with If-None-Match and reuses the 304 body", async () => {
  resetUsersCacheForTests();
  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const ifNoneMatch = (init.headers && init.headers["If-None-Match"]) || null;
    seen.push({ url, ifNoneMatch });
    if (!url.includes("/contents/users.json")) assert.fail(`Unexpected external call: ${url}`);
    if (ifNoneMatch === '"etag-1"') return new Response(null, { status: 304, headers: { ETag: '"etag-1"' } });
    return Response.json(
      { sha: "sha-1", content: Buffer.from(JSON.stringify(users)).toString("base64"), encoding: "base64" },
      { headers: { ETag: '"etag-1"' } }
    );
  };
  try {
    assert.deepEqual(await (await companiesResponse()).json(), { companies: ["협력사"] });
    assert.equal(seen[0].ifNoneMatch, null);
    resetUsersCacheForTests();
    assert.deepEqual(await (await companiesResponse()).json(), { companies: ["협력사"] });
    assert.equal(seen[1].ifNoneMatch, '"etag-1"');
  } finally {
    globalThis.fetch = originalFetch;
    resetUsersCacheForTests();
    resetGhFileCacheForTests();
  }
});

// 파일이 바뀌면 sha·ETag가 달라져 200으로 본문이 다시 오고, 새 값이 반영된다.
test("changed users file replaces the cached body after the cache is cleared", async () => {
  resetUsersCacheForTests();
  const originalFetch = globalThis.fetch;
  let version = 0;
  globalThis.fetch = async () => {
    version += 1;
    const body = { ...users };
    if (version === 2) body["second@example.com"] = { name: "Second", company: "다른협력사", org: "vendor", status: "approved" };
    return Response.json(
      { sha: `sha-${version}`, content: Buffer.from(JSON.stringify(body)).toString("base64"), encoding: "base64" },
      { headers: { ETag: `"etag-${version}"` } }
    );
  };
  try {
    assert.deepEqual(await (await companiesResponse()).json(), { companies: ["협력사"] });
    resetUsersCacheForTests();
    assert.deepEqual(await (await companiesResponse()).json(), { companies: ["다른협력사", "협력사"] });
  } finally {
    globalThis.fetch = originalFetch;
    resetUsersCacheForTests();
    resetGhFileCacheForTests();
  }
});
