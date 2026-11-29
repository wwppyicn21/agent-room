import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { generateKeyPairSync } from "node:crypto";

const API = "http://127.0.0.1:8787";
const OWNER = "owner@example.com";

async function call(
  request: APIRequestContext,
  method: "GET" | "POST" | "DELETE",
  path: string,
  email: string,
  data?: unknown,
) {
  const response = await request.fetch(`${API}${path}`, {
    method,
    headers: {
      "x-dev-user-email": email,
      ...(data === undefined ? {} : { "content-type": "application/json" }),
    },
    data,
  });
  if (!response.ok()) {
    throw new Error(`${method} ${path} -> ${response.status()} ${await response.text()}`);
  }
  return response.status() === 204 ? null : await response.json();
}

async function createGroup(request: APIRequestContext): Promise<{ id: string; name: string }> {
  const name = `E2E ${Date.now()} ${Math.random().toString(16).slice(2, 6)}`;
  const body = await call(request, "POST", "/api/v1/groups", OWNER, { name });
  return body.group;
}

async function login(page: Page, email = OWNER): Promise<void> {
  await page.goto("/");
  await page.getByPlaceholder("owner@example.com").fill(email);
  await page.getByRole("button", { name: "进入" }).click();
  await expect(page.getByRole("heading", { name: "群组", exact: true })).toBeVisible();
}

async function openGroup(page: Page, groupName: string): Promise<void> {
  await page.locator(".group-item", { hasText: groupName }).click();
  await expect(page.locator(".topbar h1")).toHaveText(groupName);
}

test("logs in and lists the groups the user may access", async ({ page, request }) => {
  const group = await createGroup(request);
  await login(page);
  await expect(page.locator(".group-item", { hasText: group.name })).toBeVisible();
});

test("creates exactly one group from the sidebar form", async ({ page, request }) => {
  await login(page);
  const name = `UI ${Date.now()}`;
  await page.getByPlaceholder("新群组名称").fill(name);
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.locator(".group-item", { hasText: name })).toHaveCount(1);
  const body = await call(request, "GET", "/api/v1/groups", OWNER);
  expect(body.groups.filter((group: { name: string }) => group.name === name)).toHaveLength(1);
});

test("deletes a group after confirmation", async ({ page, request }) => {
  const group = await createGroup(request);
  await login(page);
  await page.locator(".group-item", { hasText: group.name }).hover();
  await page.getByRole("button", { name: `删除群组 ${group.name}` }).click();
  const dialog = page.getByRole("dialog", { name: "删除群组" });
  await expect(dialog).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".group-item", { hasText: group.name })).toBeVisible();
  await page.locator(".group-item", { hasText: group.name }).hover();
  await page.getByRole("button", { name: `删除群组 ${group.name}` }).click();
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.locator(".group-item", { hasText: group.name })).toHaveCount(0);
});

test("message deletion uses the in-app dialog", async ({ page, request }) => {
  const group = await createGroup(request);
  const text = `delete dialog ${Date.now()}`;
  await call(request, "POST", `/api/v1/groups/${group.id}/messages`, OWNER, { content: text });
  await login(page);
  await openGroup(page, group.name);
  const message = page.locator(".message", { hasText: text });
  await message.getByRole("button", { name: "删除", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "删除这条消息？" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(message).toHaveCount(1);
  await message.getByRole("button", { name: "删除", exact: true }).click();
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByText(text, { exact: true })).toHaveCount(0);
});

test("sends a message and shows it once after the realtime echo", async ({ page, request }) => {
  const group = await createGroup(request);
  await login(page);
  await openGroup(page, group.name);
  const text = `hello e2e ${Date.now()}`;
  await page.getByPlaceholder(/的身份发言/).fill(text);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText(text, { exact: true })).toHaveCount(1);
});

test("deduplicates a repeated clientMessageId in the browser", async ({ page, request }) => {
  const group = await createGroup(request);
  const text = `dedupe ${Date.now()}`;
  await call(request, "POST", `/api/v1/groups/${group.id}/messages`, OWNER, {
    content: text,
    clientMessageId: "e2e-dedupe-1",
  });
  await call(request, "POST", `/api/v1/groups/${group.id}/messages`, OWNER, {
    content: text,
    clientMessageId: "e2e-dedupe-1",
  });
  await login(page);
  await openGroup(page, group.name);
  await expect(page.getByText(text, { exact: true })).toHaveCount(1);
});

test("switching groups never shows another group's messages", async ({ page, request }) => {
  const alpha = await createGroup(request);
  const beta = await createGroup(request);
  const alphaText = `alpha only ${Date.now()}`;
  const betaText = `beta only ${Date.now()}`;
  await call(request, "POST", `/api/v1/groups/${alpha.id}/messages`, OWNER, {
    content: alphaText,
  });
  await call(request, "POST", `/api/v1/groups/${beta.id}/messages`, OWNER, {
    content: betaText,
  });
  await login(page);
  await openGroup(page, alpha.name);
  await expect(page.getByText(alphaText, { exact: true })).toBeVisible();
  await expect(page.getByText(betaText, { exact: true })).toHaveCount(0);
  await openGroup(page, beta.name);
  await expect(page.getByText(betaText, { exact: true })).toBeVisible();
  await expect(page.getByText(alphaText, { exact: true })).toHaveCount(0);
  await openGroup(page, alpha.name);
  await expect(page.getByText(alphaText, { exact: true })).toBeVisible();
});

test("reconnects the realtime socket and recovers messages sent while offline", async ({
  page,
  request,
}) => {
  test.slow();
  const group = await createGroup(request);
  await login(page);
  await openGroup(page, group.name);
  await expect(page.getByText("实时已连接")).toBeVisible();
  await page.evaluate(() => {
    (
      window as unknown as { __roomRealtime: { dropConnection(): void } }
    ).__roomRealtime.dropConnection();
  });
  await page.waitForTimeout(300);
  const text = `recovered ${Date.now()}`;
  await call(request, "POST", `/api/v1/groups/${group.id}/messages`, OWNER, { content: text });
  await expect(page.getByText("实时已连接")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout: 30_000 });
});

test("a member can load tasks even when the global agent list is forbidden", async ({
  page,
  request,
}) => {
  const group = await createGroup(request);
  const member = `member-${Date.now()}@example.com`;
  const created = await call(request, "POST", "/api/v1/users", OWNER, {
    displayName: "E2E Member",
    email: member,
    role: "member",
  });
  await call(request, "POST", `/api/v1/groups/${group.id}/members`, OWNER, {
    memberType: "user",
    memberId: created.user.id,
  });
  const source = await call(request, "POST", `/api/v1/groups/${group.id}/messages`, OWNER, {
    content: "task source for member",
  });
  const title = `member task ${Date.now()}`;
  await call(request, "POST", `/api/v1/groups/${group.id}/tasks`, OWNER, {
    sourceMessageId: source.message.id,
    title,
  });

  await page.route("**/api/v1/groups/*/agents", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: '{"error":{"code":"internal_error","message":"agents unavailable"}}',
    }),
  );
  await login(page, member);
  await openGroup(page, group.name);
  await page.getByRole("button", { name: "任务", exact: true }).click();
  await expect(page.getByText(title, { exact: true })).toBeVisible();
  await page.getByText("从群消息创建任务").click();
  await expect(page.getByText("Agent 列表不可用，任务仍可创建并稍后指派。")).toBeVisible();
});

test("keeps agent options scoped to the group and rejects cross-group assignment", async ({
  page,
  request,
}) => {
  const groupA = await createGroup(request);
  const groupB = await createGroup(request);
  async function registerAgent(name: string): Promise<{ id: string }> {
    const { publicKey } = generateKeyPairSync("ed25519");
    const result = await call(request, "POST", "/api/v1/agents", OWNER, {
      displayName: name,
      runtime: "test",
      publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    });
    return result.agent;
  }
  const agentA = await registerAgent(`Agent A ${Date.now()}`);
  const agentB = await registerAgent(`Agent B ${Date.now()}`);
  await call(request, "POST", `/api/v1/groups/${groupA.id}/members`, OWNER, {
    memberType: "agent",
    memberId: agentA.id,
  });
  await call(request, "POST", `/api/v1/groups/${groupB.id}/members`, OWNER, {
    memberType: "agent",
    memberId: agentB.id,
  });
  const member = `member-${Date.now()}@example.com`;
  const created = await call(request, "POST", "/api/v1/users", OWNER, {
    displayName: "E2E Agent Scope Member",
    email: member,
    role: "member",
  });
  for (const group of [groupA, groupB]) {
    await call(request, "POST", `/api/v1/groups/${group.id}/members`, OWNER, {
      memberType: "user",
      memberId: created.user.id,
    });
  }
  const source = await call(request, "POST", `/api/v1/groups/${groupA.id}/messages`, OWNER, {
    content: "source for agent scope",
  });
  const title = `scoped task ${Date.now()}`;
  const task = await call(request, "POST", `/api/v1/groups/${groupA.id}/tasks`, OWNER, {
    sourceMessageId: source.message.id,
    title,
  });

  const scoped = await call(request, "GET", `/api/v1/groups/${groupA.id}/agents`, member);
  expect(scoped.agents.map((agent: { id: string }) => agent.id)).toEqual([agentA.id]);

  await login(page, member);
  await openGroup(page, groupA.name);
  await page.getByRole("button", { name: "任务", exact: true }).click();
  await page.getByText("从群消息创建任务").click();
  const options = page.getByLabel("指派 Agent").locator("option");
  await expect(options.filter({ hasText: "Agent B" })).toHaveCount(0);
  await expect(options.filter({ hasText: "Agent A" })).toHaveCount(1);

  const denied = await request.fetch(`${API}/api/v1/tasks/${task.task.id}/assign`, {
    method: "POST",
    headers: { "x-dev-user-email": OWNER, "content-type": "application/json" },
    data: { agentId: agentB.id },
  });
  expect(denied.status()).toBe(400);
});

test("groups tasks into status lanes", async ({ page, request }) => {
  const group = await createGroup(request);
  const source = await call(request, "POST", `/api/v1/groups/${group.id}/messages`, OWNER, {
    content: "board source",
  });
  const created = await call(request, "POST", `/api/v1/groups/${group.id}/tasks`, OWNER, {
    sourceMessageId: source.message.id,
    title: "Board task",
  });
  await login(page);
  await openGroup(page, group.name);
  await page.getByRole("button", { name: "任务", exact: true }).click();
  const todo = page.locator(".task-lane").filter({ hasText: "待处理" });
  const card = todo.locator(".task-card", { hasText: created.task.title });
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.getByRole("heading", { name: created.task.title, exact: true })).toBeVisible();
});

test("uses the event cursor for realtime replay without gaps or duplicates", async ({
  page,
  request,
}) => {
  const groupA = await createGroup(request);
  const groupB = await createGroup(request);
  for (let index = 0; index < 8; index += 1) {
    await call(request, "POST", `/api/v1/groups/${groupB.id}/messages`, OWNER, {
      content: `noise ${index}`,
    });
  }
  await call(request, "POST", `/api/v1/groups/${groupA.id}/messages`, OWNER, {
    content: "history one",
  });
  const second = await call(request, "POST", `/api/v1/groups/${groupA.id}/messages`, OWNER, {
    content: "history two",
  });
  const history = await call(
    request,
    "GET",
    `/api/v1/groups/${groupA.id}/messages?limit=50`,
    OWNER,
  );
  expect(history.eventCursor).toBeGreaterThan(second.message.seq);

  await login(page);
  await openGroup(page, groupA.name);
  await expect(page.getByText("实时已连接")).toBeVisible();
  const cursor = await page.evaluate(() =>
    (window as unknown as { __roomRealtime: { cursor(): number } }).__roomRealtime.cursor(),
  );
  expect(cursor).toBeGreaterThanOrEqual(history.eventCursor);
  await expect(page.getByText("noise 0", { exact: true })).toHaveCount(0);

  const live = `live ${Date.now()}`;
  await call(request, "POST", `/api/v1/groups/${groupA.id}/messages`, OWNER, { content: live });
  await expect(page.getByText(live, { exact: true })).toHaveCount(1);
  await page.evaluate(() => {
    (
      window as unknown as { __roomRealtime: { dropConnection(): void } }
    ).__roomRealtime.dropConnection();
  });
  await expect(page.getByText("实时已连接")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await expect(page.getByText(live, { exact: true })).toHaveCount(1);
});

test("creates, filters and deletes a skill from the Skill Center", async ({ page, request }) => {
  const group = await createGroup(request);
  await login(page);
  await openGroup(page, group.name);
  await page.getByRole("button", { name: "Skill Center" }).click();
  await expect(page.getByRole("heading", { name: "0 skills" })).toBeVisible();

  await page.getByRole("button", { name: "创建 Skill" }).click();
  const form = page.locator(".skills-page .form-grid");
  await form.locator("input").nth(0).fill("Architecture patterns");
  await form.locator("input").nth(2).fill("arch, review");
  await form.locator("input").nth(3).fill("Reusable architecture notes");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByRole("heading", { name: "1 skills" })).toBeVisible();
  await expect(page.locator(".skill-card", { hasText: "Architecture patterns" })).toBeVisible();

  await page.getByPlaceholder("搜索名称、描述或标签").fill("arch");
  await expect(page.locator(".skill-card", { hasText: "Architecture patterns" })).toBeVisible();
  await page.getByPlaceholder("搜索名称、描述或标签").fill("missing");
  await expect(page.getByText("没有匹配的 Skill。")).toBeVisible();
  await page.getByPlaceholder("搜索名称、描述或标签").fill("");

  await page.locator(".skill-card").first().getByRole("button", { name: "删除" }).click();
  const dialog = page.getByRole("dialog", { name: "删除 Skill" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("heading", { name: "0 skills" })).toBeVisible();
});

test("creates and opens a thread and a task from a group message", async ({ page, request }) => {
  const group = await createGroup(request);
  const source = await call(request, "POST", `/api/v1/groups/${group.id}/messages`, OWNER, {
    content: "source for thread",
  });
  await login(page);
  await openGroup(page, group.name);

  await page.getByRole("button", { name: "Thread", exact: true }).click();
  await page.getByText("从群消息创建 Thread").click();
  await page.getByLabel("来源消息 ID").fill(source.message.id);
  await page.getByLabel("标题").fill("E2E thread");
  await page.locator("details").getByRole("button", { name: "创建" }).click();
  await expect(page.getByRole("heading", { name: "E2E thread", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "任务", exact: true }).click();
  await page.getByText("从群消息创建任务").click();
  await page.getByLabel("来源消息 ID").fill(source.message.id);
  await page.getByLabel("标题").fill("E2E task");
  await page.locator("details").getByRole("button", { name: "创建" }).click();
  await expect(page.getByRole("heading", { name: "E2E task", exact: true })).toBeVisible();
});

test("a removed member loses access and receives no further group messages", async ({
  browser,
  request,
}) => {
  const group = await createGroup(request);
  const member = `member-${Date.now()}@example.com`;
  const created = await call(request, "POST", "/api/v1/users", OWNER, {
    displayName: "E2E Member",
    email: member,
    role: "member",
  });
  await call(request, "POST", `/api/v1/groups/${group.id}/members`, OWNER, {
    memberType: "user",
    memberId: created.user.id,
  });

  const memberPage = await browser.newPage();
  await login(memberPage, member);
  await openGroup(memberPage, group.name);
  await expect(memberPage.locator(".topbar h1")).toHaveText(group.name);

  await call(
    request,
    "DELETE",
    `/api/v1/groups/${group.id}/members/user/${created.user.id}`,
    OWNER,
  );
  const forbidden = await request.fetch(`${API}/api/v1/groups/${group.id}/messages`, {
    headers: { "x-dev-user-email": member },
  });
  expect(forbidden.status()).toBe(403);

  const text = `after removal ${Date.now()}`;
  await call(request, "POST", `/api/v1/groups/${group.id}/messages`, OWNER, { content: text });
  await memberPage.waitForTimeout(1_500);
  await expect(memberPage.getByText(text, { exact: true })).toHaveCount(0);
  await memberPage.reload();
  await expect(memberPage.locator(".group-item", { hasText: group.name })).toHaveCount(0);
  await memberPage.close();
});
