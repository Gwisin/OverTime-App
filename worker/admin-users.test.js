import assert from "node:assert/strict";
import test from "node:test";

import worker, { resetGhFileCacheForTests, resetUsersCacheForTests } from "./worker.js";
import { signedToken, keysResponse } from "./test-support/google-token.js";

const admin = "admin@example.com";
const target = "target@example.com";
const other = "other@example.com";
const signaturePath = "signatures/target.png";
const env = {
  ADMIN_EMAILS: admin,
  ALLOWED_ORIGIN: "https://example.com",
  GITHUB_BRANCH: "main",
  GITHUB_OWNER: "owner",
  GITHUB_REPO: "repo",
  GITHUB_TOKEN: "github-token",
  GOOGLE_CLIENT_ID: "google-client-id",
};

function request(path, body, actor = admin) {
  return worker.fetch(new Request("https://worker.example/api/admin/users" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + signedToken(actor), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }), env);
}

async function withRepository(callback) {
  const originalFetch = globalThis.fetch;
  resetUsersCacheForTests();
  resetGhFileCacheForTests();
  const repo = {
    users: {
      [admin]: { status: "approved" },
      [target]: { name: "Target", status: "approved", signatureUrl: signaturePath },
      [other]: { name: "Other", status: "approved" },
    },
    version: 1,
    signatures: { [signaturePath]: "signature-sha-1" },
    calls: [],
    failUsersPut: false,
    beforeUsersPut: null,
    afterUsersPut: null,
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method || "GET";
    if (url.href === "https://www.googleapis.com/oauth2/v3/certs") return keysResponse();
    assert.equal(url.hostname, "api.github.com");
    const path = decodeURIComponent(url.pathname.split("/contents/")[1]);
    const body = init.body ? JSON.parse(init.body) : {};
    repo.calls.push({ method, path, sha: body.sha });
    if (path === "users.json") {
      if (method === "GET") return Response.json({
        sha: "users-sha-" + repo.version,
        content: Buffer.from(JSON.stringify(repo.users)).toString("base64"),
      });
      assert.equal(method, "PUT");
      if (repo.beforeUsersPut) {
        const hook = repo.beforeUsersPut;
        repo.beforeUsersPut = null;
        hook();
      }
      if (repo.failUsersPut || !body.sha) return Response.json({ message: "Invalid request" }, { status: 422 });
      if (body.sha !== "users-sha-" + repo.version) return Response.json({ message: "Conflict" }, { status: 409 });
      repo.users = JSON.parse(Buffer.from(body.content, "base64").toString());
      repo.version++;
      if (repo.afterUsersPut) repo.afterUsersPut();
      return Response.json({ content: { sha: "users-sha-" + repo.version } });
    }
    if (method === "GET") {
      return repo.signatures[path] ? Response.json({ sha: repo.signatures[path], content: "YWJj" }) : new Response(null, { status: 404 });
    }
    assert.equal(method, "DELETE");
    if (body.sha !== repo.signatures[path]) return Response.json({ message: "Conflict" }, { status: 409 });
    delete repo.signatures[path];
    return Response.json({ ok: true });
  };
  try {
    await callback(repo);
  } finally {
    globalThis.fetch = originalFetch;
    resetUsersCacheForTests();
    resetGhFileCacheForTests();
  }
}

test("cold status mutation sends the existing SHA and invalidates the users cache", async () => {
  await withRepository(async (repo) => {
    const response = await request("/status", { email: target, status: "suspended" });
    assert.equal(response.status, 200);
    assert.equal(repo.users[target].status, "suspended");
    assert.deepEqual(repo.calls.filter(c => c.path === "users.json"), [
      { method: "GET", path: "users.json", sha: undefined },
      { method: "PUT", path: "users.json", sha: "users-sha-1" },
    ]);
    const list = await (await request("")).json();
    assert.equal(list.users.find(user => user.email === target).status, "suspended");
    assert.equal((await request("/status", { email: target, status: "approved" })).status, 200);
    assert.equal(repo.users[target].status, "approved");
  });
});

test("a warm users cache is revalidated before mutation and does not overwrite newer data", async () => {
  await withRepository(async (repo) => {
    assert.equal((await request("")).status, 200);
    repo.users[other].name = "Updated elsewhere";
    repo.version++;
    assert.equal((await request("/status", { email: target, status: "suspended" })).status, 200);
    assert.equal(repo.users[target].status, "suspended");
    assert.equal(repo.users[other].name, "Updated elsewhere");
    assert.equal(repo.calls.find(c => c.method === "PUT").sha, "users-sha-2");
  });
});

test("a conflicting users write is retried with the latest SHA and preserves the concurrent update", async () => {
  await withRepository(async (repo) => {
    repo.beforeUsersPut = () => {
      repo.users[other].name = "Concurrent edit";
      repo.version++;
    };
    assert.equal((await request("/status", { email: target, status: "suspended" })).status, 200);
    assert.equal(repo.users[target].status, "suspended");
    assert.equal(repo.users[other].name, "Concurrent edit");
    assert.deepEqual(repo.calls.filter(c => c.method === "PUT").map(c => c.sha), ["users-sha-1", "users-sha-2"]);
  });
});

test("deletion from a warm cache removes the account before its registered signature", async () => {
  await withRepository(async (repo) => {
    assert.equal((await request("")).status, 200);
    assert.equal((await request("/delete", { email: target })).status, 200);
    assert.equal(Object.hasOwn(repo.users, target), false);
    assert.equal(Object.hasOwn(repo.signatures, signaturePath), false);
    assert.equal(repo.users[other].name, "Other");
    assert.deepEqual(repo.calls.filter(c => c.method !== "GET"), [
      { method: "PUT", path: "users.json", sha: "users-sha-1" },
      { method: "DELETE", path: signaturePath, sha: "signature-sha-1" },
    ]);
  });
});

test("failed account deletion leaves the account and signature untouched", async () => {
  await withRepository(async (repo) => {
    repo.failUsersPut = true;
    const response = await request("/delete", { email: target });
    assert.equal(response.status, 500);
    assert.equal((await response.json()).code, "INTERNAL_ERROR");
    assert.equal(repo.users[target].status, "approved");
    assert.equal(repo.signatures[signaturePath], "signature-sha-1");
    assert.equal(repo.calls.some(c => c.method === "DELETE"), false);
  });
});

test("deletion retry uses the signature belonging to the latest account record", async () => {
  await withRepository(async (repo) => {
    const newPath = "signatures/new.png";
    repo.beforeUsersPut = () => {
      repo.users[target].signatureUrl = newPath;
      repo.signatures[newPath] = "new-signature-sha";
      repo.version++;
    };
    assert.equal((await request("/delete", { email: target })).status, 200);
    assert.equal(Object.hasOwn(repo.users, target), false);
    assert.equal(Object.hasOwn(repo.signatures, newPath), false);
    assert.equal(repo.signatures[signaturePath], "signature-sha-1");
    assert.deepEqual(repo.calls.filter(c => c.method === "DELETE"), [
      { method: "DELETE", path: newPath, sha: "new-signature-sha" },
    ]);
  });
});

test("signature replacement between account save and cleanup is not deleted", async () => {
  await withRepository(async (repo) => {
    repo.afterUsersPut = () => { repo.signatures[signaturePath] = "replacement-sha"; };
    assert.equal((await request("/delete", { email: target })).status, 200);
    assert.equal(repo.signatures[signaturePath], "replacement-sha");
  });
});

test("admin account and non-admin access protections remain in place", async () => {
  await withRepository(async (repo) => {
    assert.equal((await request("/status", { email: admin, status: "suspended" })).status, 403);
    assert.equal((await request("/delete", { email: admin })).status, 403);
    assert.equal((await request("/delete", { email: target }, other)).status, 403);
    assert.equal(repo.calls.some(c => c.method !== "GET"), false);
  });
});
