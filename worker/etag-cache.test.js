import assert from "node:assert/strict";
import test from "node:test";

import worker, { resetGhFileCacheForTests } from "./worker.js";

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

// users.json은 매 요청 새로 확인하지만, 바뀌지 않았으면 304 응답으로 본문을 다시 받지 않는다.
test("unchanged users file is revalidated with If-None-Match and reused without a second body read", async () => {
  resetGhFileCacheForTests();
  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    seen.push({ url, ifNoneMatch: (init.headers && init.headers["If-None-Match"]) || null });
    if (!url.includes("/contents/users.json")) assert.fail(`Unexpected external call: ${url}`);
    const content = Buffer.from(JSON.stringify(users)).toString("base64");
    if (init.headers && init.headers["If-None-Match"] === '"etag-1"') {
      return new Response(null, { status: 304, headers: { ETag: '"etag-1"' } });
    }
    return Response.json({ sha: "sha-1", content, encoding: "base64" }, { headers: { ETag: '"etag-1"' } });
  };
  try {
    const first = await worker.fetch(new Request("https://worker.example/api/companies"), env);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { companies: ["협력사"] });
    assert.equal(seen[0].ifNoneMatch, null);

    const second = await worker.fetch(new Request("https://worker.example/api/companies"), env);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { companies: ["협력사"] });
    assert.equal(seen[1].ifNoneMatch, '"etag-1"');
  } finally {
    globalThis.fetch = originalFetch;
    resetGhFileCacheForTests();
  }
});

test("changed users file is read again and replaces the cached body", async () => {
  resetGhFileCacheForTests();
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
    const first = await worker.fetch(new Request("https://worker.example/api/companies"), env);
    assert.deepEqual(await first.json(), { companies: ["협력사"] });
    const second = await worker.fetch(new Request("https://worker.example/api/companies"), env);
    assert.deepEqual(await second.json(), { companies: ["다른협력사", "협력사"] });
  } finally {
    globalThis.fetch = originalFetch;
    resetGhFileCacheForTests();
  }
});
