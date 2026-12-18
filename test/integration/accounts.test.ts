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

test("个人 ONE 首次连接、重新登录复用、角色与密钥按成员隔离",async t=>{
  const dir=await makeTempDir();
  const app=await startServer(makeTestConfig(dir,{server:{port:0},script:{apiKey:"platform-key"},videoGen:{apiKey:"platform-key"}}),silentLogger,{
    fetchImpl:async(url,init)=>{
      const auth=new Headers(init?.headers).get("authorization");
      if(auth!=="Bearer my-personal-key")return Response.json({},{status:401});
      if(String(url)==="https://one.airongce.com/v1/models")
        return Response.json({data:["qwen3-vl-plus","seedance2.0-mini","wan2.7-image","qwen-audio-3.1-tts-plus"].map(id=>({id}))});
      assert.equal(String(url),"https://one.airongce.com/v1/chat/completions");
      return Response.json({choices:[{message:{content:JSON.stringify([{scene:"客厅",narration:"你好",shot:"挥手"}])}}]});
    }
  });
  t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true})});
  const admin=withCookie((await setupTestAdmin(app.url)).cookie);
  const member=async(username:string)=>withCookie((await loginTestUser(app.url,username,"personal-password")).cookie);
  for(const username of ["alpha","bravo"]){
    const r=await json(admin,app.url+"/api/users",{username,password:"personal-password",role:"member",permissions:["settings","create","cast","jobs","materials"]});
    assert.equal(r.status,201);
  }
  const a=await member("alpha"),b=await member("bravo");
  const settings=async(f:typeof fetch)=>((await (await f(app.url+"/api/settings")).json()) as any).settings;
  assert.equal((await settings(a)).script.apiKeySet,false);
  const url=app.url+"/api/settings/one";
  assert.equal((await json(fetch,url,{apiKey:"mock"})).status,401);
  const save=await json(a,url,{apiKey:"my-personal-key"});
  assert.equal(save.status,200,await save.clone().text());
  assert.ok(!(await save.text()).includes("my-personal-key"));
  assert.equal((await json(a,url,{apiKey:"invalid"})).status,400);
  const caps=await json(a,app.url+"/api/settings/capabilities",{});
  assert.equal(caps.status,200,await caps.clone().text());
  assert.equal((await caps.json() as any).models.视频,"可见");
  const again=await member("alpha"),saved=await settings(again);
  for(const k of ["script","videoGen","tts","imageGen"])assert.equal(saved[k].apiKeySet,true,k);
  assert.equal(saved.videoGen.model,"seedance2.0-mini");
  assert.equal(saved.script.model,"qwen3-vl-plus");
  assert.equal(saved.tts.enabled,false);
  const body={action:"reference",mode:"motion",frames:Array(10).fill("data:image/jpeg;base64,/9j/AA=="),duration:5,topic:"挥手"};
  assert.equal((await json(again,app.url+"/api/continuity",body)).status,200);
  assert.equal((await json(b,app.url+"/api/continuity",body)).status,400);
  assert.equal((await settings(b)).videoGen.apiKeySet,false);
  const data=new FormData();
  data.append("name","小林");data.append("kind","character");
  const {generateTestImage}=await import("../helpers.js");
  await generateTestImage(dir+"/actor.jpg");
  data.append("file",new Blob([new Uint8Array(await fs.readFile(dir+"/actor.jpg"))]),"actor.jpg");
  const upload=await again(app.url+"/api/cast",{method:"POST",body:data});
  assert.equal(upload.status,201,await upload.clone().text());
  const image=((await upload.json()) as any).cast.imageUrl;
  assert.equal((await again(app.url+image)).status,200);
  assert.equal((await b(app.url+image)).status,404);
});
