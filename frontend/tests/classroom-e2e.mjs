import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const base = process.env.CLASSROOM_E2E_URL || "http://127.0.0.1:3310";
const course = "/api/classroom/courses/software-engineering";
const teacherPassword = process.env.CLASSROOM_E2E_TEACHER || "local-demo-teacher";
const studentPassword = process.env.CLASSROOM_E2E_STUDENT || "classroom-e2e-only";
const browser = await chromium.launch({
  ...(process.env.PLAYWRIGHT_CHROME_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } : {}),
});
const student = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const teacher = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const errors = [];

async function signIn(context, login, password) {
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(base + "/classroom");
  await page.getByLabel("账号", { exact: true }).fill(login);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("heading", { name: "软件工程基础", exact: true }).waitFor();
  return page;
}

async function request(context, path) {
  const response = await context.request.get(base + path);
  assert.ok(response.ok(), `${path}: HTTP ${response.status()} ${await response.text()}`);
  return response.json();
}

try {
  const teacherPage = await signIn(teacher, "demo-teacher", teacherPassword);
  await teacherPage.getByRole("heading", { name: "班级学情看板" }).waitFor();
  const suffix = randomUUID().slice(0, 8);
  const studentLogin = "e2e-" + suffix;
  const studentName = "验收学生 " + suffix;
  const enrolled = await teacher.request.post(base + course + "/students", {
    data: { login: studentLogin, name: studentName, password: studentPassword },
  });
  assert.equal(enrolled.status(), 201, await enrolled.text());
  const page = await signIn(student, studentLogin, studentPassword);
  assert.equal((await student.request.get(base + course + "/dashboard")).status(), 403);
  assert.equal((await student.request.get(base + "/api/v2/courses")).status(), 403);
  await page.goto(base + "/v2");
  await page.waitForURL("**/classroom");

  const video = page.locator("video");
  await video.waitFor();
  await video.evaluate(async element => { element.muted = true; await element.play(); });
  await page.waitForFunction(() => document.querySelector("video").currentTime > 3);
  await video.evaluate(element => element.pause());
  await page.waitForFunction(() => /有效观看 [1-9]/.test(document.body.innerText));
  await page.getByRole("button", { name: "知识图谱", exact: true }).click();
  await page.getByRole("button", { name: "验证（Verification）", exact: true }).click();
  await page.getByRole("heading", { name: "验证（Verification）" }).waitFor();
  await page.getByRole("button", { name: "查看关联练习" }).click();
  await page.getByText(/关于「验证/).first().waitFor();

  await page.getByRole("button", { name: "围绕此知识点提问" }).click();
  await page.getByLabel("问题", { exact: true }).fill("验证和确认是一样的吗？");
  await page.getByRole("button", { name: "发送问题" }).click();
  await page.getByText("课程资料摘录", { exact: true }).waitFor();
  const citation = await page.getByRole("link", { name: /第 . 页/ }).first().getAttribute("href");
  assert.match(citation, /#page=\d+/);
  const handout = await student.request.get(base + citation.split("#")[0]);
  assert.equal(handout.headers()["content-type"], "application/pdf");

  await page.getByRole("button", { name: "单元测验", exact: true }).click();
  await page.getByRole("button", { name: "开始或继续" }).click();
  await page.getByText(/剩余/).waitFor();
  await page.getByRole("button", { name: "课程助教", exact: true }).click();
  await page.getByLabel("问题", { exact: true }).fill("验证是什么意思？");
  await page.getByRole("button", { name: "发送问题" }).click();
  await page.getByRole("alert").filter({ hasText: "测验进行中" }).waitFor();
  await page.getByRole("button", { name: "单元测验", exact: true }).click();
  await page.getByRole("button", { name: "开始或继续" }).click();
  const questions = page.locator("fieldset");
  await questions.nth(0).getByRole("radio").nth(1).check();
  await questions.nth(1).getByRole("checkbox").nth(1).check();
  await questions.nth(2).getByRole("radio", { name: "正确", exact: true }).check();
  await questions.nth(3).getByRole("textbox").fill("实际需要");
  await page.getByRole("button", { name: "提交测验" }).click();
  await page.getByText("得分 37.5 / 100", { exact: true }).waitFor();
  await page.getByText("查看解析", { exact: true }).first().click();
  await page.getByRole("button", { name: "查看诊断与复习路径" }).click();
  await page.getByText(/验证与确认混淆/).first().waitFor();
  const profile = await request(student, course + "/profile");
  assert.equal(profile.path.at(-1).topic, "verification");
  await teacherPage.getByRole("button", { name: "刷新看板" }).click();
  await teacherPage.getByLabel("学生", { exact: true }).selectOption({ label: `${studentName} · ${studentLogin}` });
  assert.ok((await request(teacher, course + "/dashboard")).distribution["0–59"] >= 1);
  await teacherPage.getByRole("heading", { name: "个人学习轨迹" }).waitFor();
  await teacherPage.getByRole("button", { name: "使用推荐路径草拟" }).click();
  await teacherPage.getByLabel("复习建议", { exact: true }).fill("请复习课件第 2 页，并比较两个例子的依据。");
  await teacherPage.getByRole("button", { name: "确认并发送给该学生" }).click();
  await teacherPage.getByText("已保存。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "刷新诊断" }).click();
  await page.getByRole("button", { name: "标记已读" }).click();
  await page.getByRole("button", { name: "已读", exact: true }).waitFor();

  const events = await request(student, course + "/events");
  for (const verb of ["played", "paused", "viewed", "asked", "started", "answered", "graded", "submitted",
    "read_explanation", "intervention_acknowledged"]) {
    assert.ok(events.some(event => event.verb === verb), verb);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 391));
  if (process.env.CLASSROOM_E2E_SCREENSHOT) await page.screenshot({ path: process.env.CLASSROOM_E2E_SCREENSHOT, fullPage: true });
  assert.deepEqual(errors, []);
  console.log("PASS student video, graph, cited assistant, protected timed quiz, diagnosis, path, teacher dashboard and acknowledged intervention");
} finally {
  await browser.close();
}
