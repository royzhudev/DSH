import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { silentLogger } from "../../src/logger.js";
import { startServer } from "../../src/server/server.js";
import {
  loginTestUser,
  makeTempDir,
  makeTestConfig,
  setupTestAdmin,
  withCookie,
} from "../helpers.js";

function json(fetchImpl: typeof fetch, url: string, body: unknown, method = "POST"): Promise<Response> {
  return fetchImpl(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("账号管理：管理员查看用户与视频数、重置密码，用户自助改密", { timeout: 120_000 }, async (t) => {
  const dir = await makeTempDir();
  const app = await startServer(makeTestConfig(dir, { server: { port: 0 } }), silentLogger);
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const admin = await setupTestAdmin(app.url);
  const adminFetch = withCookie(admin.cookie);
  const created = await json(adminFetch, `${app.url}/api/users`, {
    username: "member1",
    displayName: "成员一",
    password: "member-password-1",
    role: "member",
  });
  assert.equal(created.status, 201, await created.clone().text());
  const createdUser = (await created.json()) as { user: { id: string } };

  // 管理员列表带每个账号的任务/成片数。
  const listResponse = await adminFetch(`${app.url}/api/users`);
  assert.equal(listResponse.status, 200);
  const list = (await listResponse.json()) as {
    users: Array<{ username: string; stats?: { jobs: number; videos: number } }>;
  };
  const memberRow = list.users.find((user) => user.username === "member1");
  assert.ok(memberRow);
  assert.deepEqual(memberRow.stats, { jobs: 0, videos: 0 });

  const member = await loginTestUser(app.url, "member1", "member-password-1");
  const memberFetch = withCookie(member.cookie);
  assert.equal((await memberFetch(`${app.url}/api/users`)).status, 403);

  // 当前密码错误 / 新密码过短 / 与旧密码相同，都不能改。
  const wrong = await json(memberFetch, `${app.url}/api/me/password`, {
    currentPassword: "not-the-password",
    password: "member-password-2",
  });
  assert.equal(wrong.status, 400);
  assert.equal(((await wrong.json()) as { error: { code: string } }).error.code, "PASSWORD_INCORRECT");
  const short = await json(memberFetch, `${app.url}/api/me/password`, {
    currentPassword: "member-password-1",
    password: "short",
  });
  assert.equal(short.status, 400);
  const same = await json(memberFetch, `${app.url}/api/me/password`, {
    currentPassword: "member-password-1",
    password: "member-password-1",
  });
  assert.equal(same.status, 400);

  const changed = await json(memberFetch, `${app.url}/api/me/password`, {
    currentPassword: "member-password-1",
    password: "member-password-2",
  });
  assert.equal(changed.status, 200, await changed.clone().text());
  // 修改自己的密码不踢掉当前会话。
  assert.equal((await memberFetch(`${app.url}/api/settings`)).status, 200);
  const oldLogin = await fetch(`${app.url}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "member1", password: "member-password-1" }),
  });
  assert.equal(oldLogin.status, 401);
  await loginTestUser(app.url, "member1", "member-password-2");

  // 管理员重置密码：旧会话失效，新密码可登录。
  const reset = await json(
    adminFetch,
    `${app.url}/api/users/${createdUser.user.id}`,
    { password: "reset-password-3" },
    "PATCH",
  );
  assert.equal(reset.status, 200, await reset.clone().text());
  assert.equal((await memberFetch(`${app.url}/api/settings`)).status, 401);
  await loginTestUser(app.url, "member1", "reset-password-3");
});
