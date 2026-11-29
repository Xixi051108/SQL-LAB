// 真实模型录制三种作答；受控分歧单独标注，复用集成测试的本机响应服务。
import { chromium } from "@playwright/test";
import fs from "node:fs";
import assert from "node:assert/strict";
import { query, pool, json } from "../server/db.js";
import { knowledgeQuestions } from "../server/knowledge-fixtures.js";
import { createApp } from "../server/app.js";
import { config } from "../server/config.js";
import { processQueue } from "../server/exams.js";
import { startJudgeStub } from "../tests/ai-server.js";

const dir = "output/playwright/mixed";
fs.mkdirSync(dir, { recursive: true });
const run = String(Date.now()).slice(-8),
  examTitle = "五题混合测验 " + run;
const password = "DemoStudy2026!",
  users = [],
  questions = [],
  exams = [],
  numbers = [];
const evidence = { date: "2026-11-29", profiles: [], errors: [] };
const pause = (ms = 1800) => new Promise((r) => setTimeout(r, ms));
let browser, stub, replayServer, teacherState, sqlQuestion;
const activeContexts = new Set();
async function api(p, route, method = "GET", body) {
  const r = await p.request.fetch(new URL("/api" + route, p.url()).href, {
    method,
    ...(body === undefined ? {} : { data: body }),
  });
  const data = await r.json();
  assert(r.ok(), `${route}: ${JSON.stringify(data)}`);
  return data;
}
async function context(storageState) {
  const c = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    recordVideo: { dir, size: { width: 1440, height: 1000 } },
    storageState,
  });
  activeContexts.add(c);
  await c.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const el = document.createElement("div");
      el.id = "demo-caption";
      el.style.cssText =
        "position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:99999;width:max-content;max-width:95vw;padding:12px 24px;border-radius:7px;background:rgba(20,43,68,.97);color:#fff;font:500 19px Microsoft YaHei,sans-serif;pointer-events:none;box-shadow:0 3px 16px #0003";
      el.textContent = "SQL Lab · 五题混合卷演示";
      document.body.appendChild(el);
    });
  });
  const p = await c.newPage();
  p.on("pageerror", (e) => evidence.errors.push(e.message));
  return { c, p };
}
async function caption(p, text, ms = 2200) {
  await p.evaluate((text) => {
    document.querySelector("#demo-caption").textContent = text;
  }, text);
  await pause(ms);
}
async function close(c, p, name) {
  const video = p.video();
  await c.close();
  activeContexts.delete(c);
  await video.saveAs(`${dir}/${name}.webm`);
}
async function login(p, username, pass, base = "http://127.0.0.1:3000") {
  await p.goto(base);
  await p.getByLabel("学号/工号", { exact: true }).fill(username);
  await p.getByLabel("密码", { exact: true }).fill(pass);
  await p.getByRole("button", { name: "进入工作台", exact: true }).click();
  await p.locator(".user-panel strong").waitFor();
}
async function shot(p, name) {
  await p.screenshot({ path: `${dir}/${name}.png` });
}
async function createKnowledge(p, q) {
  await p.getByRole("button", { name: "创建题目", exact: true }).click();
  await p.getByRole("combobox", { name: /^题型/ }).selectOption(q.type);
  await p.getByLabel("题目标题", { exact: true }).fill(q.title + " " + run);
  await p.getByLabel("完整题干", { exact: true }).fill(q.prompt);
  if (q.type.endsWith("_choice")) {
    for (let i = 0; i < q.answer_spec.options.length; i++) {
      await p
        .getByLabel("选项 " + String.fromCharCode(65 + i), { exact: true })
        .fill(q.answer_spec.options[i]);
    }
    for (const k of q.answer_spec.correct_options)
      await p.getByLabel(k + "为正确答案", { exact: true }).check();
  } else if (q.type === "fill_blank") {
    for (let i = 0; i < q.answer_spec.blanks.length; i++) {
      if (i)
        await p.getByRole("button", { name: "添加空", exact: true }).click();
      await p
        .getByLabel("第 " + (i + 1) + " 空答案", { exact: true })
        .fill(q.answer_spec.blanks[i].answers.join(" | "));
    }
  } else {
    for (let i = 0; i < q.answer_spec.rubric.length; i++) {
      if (i)
        await p
          .getByRole("button", { name: "添加评分点", exact: true })
          .click();
      await p
        .getByLabel("评分点 " + (i + 1), { exact: true })
        .fill(q.answer_spec.rubric[i].point);
    }
    await p.getByLabel("参考答案", { exact: true }).fill(q.reference_sql);
  }
  await p.getByLabel("参考解析", { exact: true }).fill(q.explanation);
  await caption(
    p,
    q.type === "fill_blank"
      ? "教师端 · 填空逐空设置答案，每空独立计分"
      : q.type === "short_answer"
        ? "教师端 · 简答设置两个等权评分点，支持部分得分"
        : "教师端 · 单选、多选分别配置选项和标准答案",
  );
  await p.getByRole("button", { name: "保存草稿", exact: true }).click();
  const row = p.getByRole("row").filter({ hasText: q.title + " " + run });
  await row.waitFor();
  const created = (await api(p, "/questions")).find(
    (x) => x.title === q.title + " " + run,
  );
  questions.push(created.id);
  await row.getByRole("button", { name: "验证审核", exact: true }).click();
  await row.getByText("已审核", { exact: true }).waitFor();
  console.log("已录制题型：" + q.type);
}
async function waitResult(p) {
  const id = Number(p.url().split("/").pop());
  let data;
  for (let i = 0; i < 240; i++) {
    data = await api(p, "/attempts/" + id);
    if (["graded", "review", "error"].includes(data.status)) break;
    await pause(1000);
  }
  assert(
    ["graded", "review"].includes(data.status),
    "判题未完成：" + data.status,
  );
  await p.reload();
  await p.locator(".result-summary").waitFor();
  return data;
}
async function reviewPending(data, expected) {
  const { c, p } = await context(teacherState);
  await p.goto("http://127.0.0.1:3000/result/" + data.id);
  await p.locator(".result-summary").waitFor();
  for (let i = 0; i < data.questions.length; i++)
    if (data.questions[i].verdict === "review") {
      const card = p.locator(".result-question").nth(i);
      await card.scrollIntoViewIfNeeded();
      await caption(p, "教师端 · 真实模型结果待复核，核对评分依据后裁定");
      if (data.questions[i].type === "select")
        await card
          .getByLabel("复核结论")
          .selectOption(expected[i] ? "correct" : "wrong");
      else await card.getByLabel("复核得分").fill(String(expected[i]));
      await card
        .getByLabel("复核理由")
        .fill("逐项核对题干、参考答案及评分点后确认，按实际覆盖的评分点计分。");
      await card.getByRole("button", { name: "提交复核", exact: true }).click();
      await card.locator(".review-audit").waitFor();
    }
  await close(c, p, "real-review-" + data.id);
}
try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const { c, p } = await context();
  await login(p, "T2026001", process.env.TEACHER_PASSWORD || "Teacher123!");
  await caption(p, "教师端 · 工号登录，进入教学工作台");
  await p.getByRole("link", { name: "师生名册", exact: true }).click();
  for (const [i, name] of [
    "全对同学",
    "部分对同学",
    "全错同学",
    "复核同学",
  ].entries()) {
    const number = "D" + run + i;
    numbers.push(number);
    await p.getByRole("button", { name: "录入人员", exact: true }).click();
    await p.getByLabel("学号/工号", { exact: true }).fill(number);
    await p.getByLabel("姓名", { exact: true }).fill(name);
    await p.getByRole("button", { name: "保存", exact: true }).click();
    await p.getByRole("row").filter({ hasText: number }).waitFor();
  }
  await caption(p, "教师端 · 名册录入三种作答学生与复核演示学生");
  await p.getByRole("link", { name: "题库管理", exact: true }).click();
  for (const q of knowledgeQuestions) await createKnowledge(p, q);
  // 真实 DeepSeek 出题，人工核对后保存与审核。
  await p.getByRole("button", { name: "创建题目", exact: true }).click();
  await p
    .getByLabel("AI 出题要求", { exact: true })
    .fill(
      "生成简单SELECT题：查询计算机专业学生的id、name、age，按id升序。只查询students，不增加其他条件。",
    );
  await caption(p, "教师端 · DeepSeek 真实生成 SQL 草稿，保存前核对题意");
  await p.getByRole("button", { name: "生成草稿", exact: true }).click();
  await p.waitForFunction(
    () =>
      document.querySelector("textarea.code-input")?.value?.trim().length > 0,
    {},
    { timeout: 120000 },
  );
  await p.getByLabel("题目标题", { exact: true }).fill("SQL 查询 " + run);
  await caption(p, "教师端 · 核对生成的 SQL、题干和解析，完成验证审核", 3000);
  await p.getByRole("button", { name: "保存草稿", exact: true }).click();
  let row = p.getByRole("row").filter({ hasText: "SQL 查询 " + run });
  await row.waitFor();
  sqlQuestion = (await api(p, "/questions")).find(
    (x) => x.title === "SQL 查询 " + run,
  );
  questions.push(sqlQuestion.id);
  await row.getByRole("button", { name: "验证审核", exact: true }).click();
  await row.getByText("已审核", { exact: true }).waitFor({ timeout: 30000 });
  await row
    .getByRole("button", { name: "编辑 " + sqlQuestion.title, exact: true })
    .click();
  await p
    .getByLabel("参考解析", { exact: true })
    .fill(sqlQuestion.explanation + " 教师已核对筛选、输出列和排序要求。");
  await p.getByRole("button", { name: "保存草稿", exact: true }).click();
  await row.getByText("草稿", { exact: true }).waitFor();
  await caption(p, "教师端 · 修改后回到草稿，重新审核才能组卷");
  await row.getByRole("button", { name: "验证审核", exact: true }).click();
  await row.getByText("已审核", { exact: true }).waitFor({ timeout: 30000 });
  await shot(p, "questions");
  // 用独立临时题演示删除，已审核的五道组卷题保留到录制结束。
  const temp = await api(p, "/questions", "POST", {
    ...sqlQuestion,
    ordered: Boolean(sqlQuestion.ordered),
    title: "待删除临时题 " + run,
  });
  questions.push(temp.id);
  await p.reload();
  row = p.getByRole("row").filter({ hasText: "待删除临时题 " + run });
  await caption(p, "教师端 · 删除不再使用的临时题");
  p.once("dialog", (d) => d.accept());
  await row
    .getByRole("button", { name: "删除 待删除临时题 " + run, exact: true })
    .click();
  await row.waitFor({ state: "detached" });
  await p.getByRole("link", { name: "考试管理", exact: true }).click();
  await p.getByRole("button", { name: "创建考试", exact: true }).click();
  await p.getByLabel("考试名称", { exact: true }).fill(examTitle);
  const dt = (d) =>
    new Date(d.getTime() - d.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  await p
    .getByLabel("开始时间", { exact: true })
    .fill(dt(new Date(Date.now() - 60000)));
  await p
    .getByLabel("结束时间", { exact: true })
    .fill(dt(new Date(Date.now() + 3600000)));
  for (const title of [...knowledgeQuestions.map((q) => q.title), "SQL 查询"])
    await p
      .getByRole("checkbox", { name: new RegExp(title + " " + run) })
      .check();
  await p.getByRole("button", { name: "均分 100 分", exact: true }).click();
  await caption(p, "教师端 · 五题各 20 分，总分 100；设置统一考试时间", 3000);
  await p.getByRole("button", { name: "保存草稿", exact: true }).click();
  row = p.getByRole("row").filter({ hasText: examTitle });
  await row.waitFor();
  const exam = (await api(p, "/exams")).exams.find(
    (x) => x.title === examTitle,
  );
  exams.push(exam.id);
  p.once("dialog", (d) => d.accept());
  await row.getByRole("button", { name: "发布", exact: true }).click();
  await row.getByText("已发布", { exact: true }).waitFor();
  await caption(p, "教师端 · 发布后冻结题目、分值和时间");
  await shot(p, "exams");
  teacherState = await c.storageState();
  await close(c, p, "teacher-a");

  const profiles = [
    {
      name: "全对",
      student: "全对同学",
      single: "A",
      multi: ["A", "C"],
      blanks: ["WHERE", "GROUP BY"],
      short: knowledgeQuestions[3].reference_sql,
      sql: sqlQuestion.reference_sql,
      scores: [20, 20, 20, 20, 20],
    },
    {
      name: "部分对",
      student: "部分对同学",
      single: "A",
      multi: ["A"],
      blanks: ["WHERE", "ORDER BY"],
      short: "原子性：事务内的操作要么全部成功，要么全部失败并回滚。",
      sql: sqlQuestion.reference_sql,
      scores: [20, 0, 10, 10, 20],
    },
    {
      name: "全错",
      student: "全错同学",
      single: "B",
      multi: ["B"],
      blanks: ["HAVING", "ORDER BY"],
      short: "索引用于提高查询效率。",
      sql: "SELECT 1",
      scores: [0, 0, 0, 0, 0],
    },
  ];
  for (const [i, profile] of profiles.entries()) {
    const { c, p } = await context();
    await p.goto("http://127.0.0.1:3000");
    await caption(p, "学生端 · " + profile.name + "场景，使用名册身份注册");
    await p.getByRole("button", { name: "立即注册", exact: true }).click();
    await p.getByLabel("学号/工号", { exact: true }).fill(numbers[i]);
    await p.getByLabel("姓名", { exact: true }).fill(profile.student);
    await p.getByLabel("密码", { exact: true }).fill(password);
    await p.getByRole("button", { name: "注册并进入", exact: true }).click();
    await p.locator(".user-panel strong").waitFor();
    users.push(
      (await query("SELECT id FROM users WHERE username=?", [numbers[i]]))[0]
        .id,
    );
    await p.getByRole("button", { name: "退出登录", exact: true }).click();
    await login(p, numbers[i], password);
    await caption(p, "学生端 · 学号登录，姓名展示，进入限时考试");
    await p
      .locator(".exam-row")
      .filter({ hasText: examTitle })
      .getByRole("button", { name: "进入考试", exact: true })
      .click();
    await p.getByRole("radio", { name: /^A\./ }).waitFor();
    const initial = await api(p, "/attempts/" + p.url().split("/").pop());
    assert(!JSON.stringify(initial.questions).includes("correct_options"));
    assert(!JSON.stringify(initial.questions).includes("reference_sql"));
    await p
      .getByRole("radio", { name: new RegExp("^" + profile.single + "\\.") })
      .check();
    await caption(p, "学生端 · 单选题：" + profile.name + "作答");
    await p.getByRole("button", { name: "下一题", exact: true }).click();
    for (const k of profile.multi)
      await p
        .getByRole("checkbox", { name: new RegExp("^" + k + "\\.") })
        .check();
    await caption(p, "学生端 · 多选题，完全匹配标准选项才得分");
    await p.getByRole("button", { name: "下一题", exact: true }).click();
    for (let j = 0; j < 2; j++)
      await p
        .getByLabel("第 " + (j + 1) + " 空", { exact: true })
        .fill(profile.blanks[j]);
    await caption(
      p,
      i === 1
        ? "学生端 · 填空故意只答对一空，验证 10 / 20 分"
        : "学生端 · 填空题逐空作答",
    );
    await p.getByRole("button", { name: "下一题", exact: true }).click();
    await p.getByLabel("简答答案", { exact: true }).fill(profile.short);
    await caption(
      p,
      i === 1
        ? "学生端 · 只解释原子性，遗漏持久性评分点"
        : "学生端 · 简答题按评分点判断",
    );
    await p.getByRole("button", { name: "下一题", exact: true }).click();
    await p.getByLabel("SQL 答案", { exact: true }).fill(profile.sql);
    await p.getByRole("button", { name: "格式化", exact: true }).click();
    await p
      .locator(".editor-status")
      .filter({ hasText: /已保存/ })
      .waitFor({ timeout: 12000 });
    await caption(p, "学生端 · SQL 格式化与自动保存；刷新恢复答案");
    await p.reload();
    await p.getByRole("button", { name: "第 5 题", exact: true }).click();
    assert(
      (await p.getByLabel("SQL 答案", { exact: true }).inputValue()).trim(),
    );
    await caption(p, "学生端 · 交卷，真实 DeepSeek 独立评阅三次并核验答案");
    p.once("dialog", (d) => d.accept());
    await p
      .getByRole("button", { name: "交卷并查看结果", exact: true })
      .click();
    await p.waitForURL("**/result/*");
    const result = await waitResult(p);
    if (result.status === "review") await reviewPending(result, profile.scores);
    await p.reload();
    await p.locator(".result-summary").waitFor();
    const final = await api(p, "/attempts/" + result.id),
      expected = profile.scores.reduce((a, b) => a + b, 0);
    assert.equal(final.status, "graded");
    assert.equal(final.score, expected);
    assert.deepEqual(
      final.questions.map((q) => q.score),
      profile.scores,
    );
    await caption(
      p,
      `学生端 · ${profile.name}结果 ${final.score} / 100 分`,
      4000,
    );
    await shot(p, "student-" + i);
    for (const j of [2, 3, 4]) {
      await p.locator(".result-question").nth(j).scrollIntoViewIfNeeded();
      await caption(p, "学生端 · 对照我的答案、参考答案、得分和解析", 2500);
    }
    const teacher = await context(teacherState);
    await teacher.p.goto("http://127.0.0.1:3000/result/" + result.id);
    const detail = await api(teacher.p, "/attempts/" + result.id);
    assert(
      detail.questions.every(
        (q) =>
          q.judgement.votes.length === 3 &&
          q.judgement.votes.every((v) => v.verdict !== "error"),
      ),
    );
    evidence.profiles.push({
      profile: profile.name,
      attempt: result.id,
      score: final.score,
      questions: detail.questions.map((q) => ({
        type: q.type,
        score: q.score,
        verdict: q.verdict,
        votes: q.judgement.votes,
      })),
    });
    fs.writeFileSync(`${dir}/evidence.json`, JSON.stringify(evidence, null, 2));
    await teacher.c.close();
    activeContexts.delete(teacher.c);
    await close(c, p, "student-" + i);
    console.log(profile.name + "真实模型录制完成：" + final.score + "/100");
  }
  const t = await context(teacherState);
  await t.p.goto("http://127.0.0.1:3000/results");
  await caption(t.p, "教师端 · 成绩记录：全对 100、部分对 60、全错 0 分", 4000);
  await shot(t.p, "results");
  await t.p
    .getByRole("row")
    .filter({ hasText: "部分对同学" })
    .getByRole("link", { name: "查看答卷", exact: true })
    .click();
  await t.p.locator(".result-question").nth(3).scrollIntoViewIfNeeded();
  await caption(t.p, "教师端 · 简答三次 AI 各 10 分，逐评分点展示理由", 4500);
  await shot(t.p, "votes");
  await close(t.c, t.p, "teacher-b");

  // 独立端口的受控演示：仅此段使用模拟响应，正常 3000 服务始终使用真实模型。
  stub = await startJudgeStub();
  stub.setResponse((input) => ({
    verdict: input.round === 3 ? "wrong" : "correct",
    reason:
      input.round === 3
        ? "【受控模拟】第三次提出异议，演示人工复核。"
        : "【受控模拟】认为答案满足题干。",
  }));
  Object.assign(config.deepseek, { base: stub.base, key: "local-test-only" });
  config.port = 3102;
  replayServer = createApp().listen(3102, "127.0.0.1");
  await new Promise((r) => replayServer.once("listening", r));
  const r = await context();
  await login(
    r.p,
    "T2026001",
    process.env.TEACHER_PASSWORD || "Teacher123!",
    "http://127.0.0.1:3102",
  );
  const ex = await api(r.p, "/exams", "POST", {
    title: "人工复核（受控分歧演示）" + run,
    starts_at: new Date(Date.now() - 60000),
    ends_at: new Date(Date.now() + 3600000),
    questions: [{ id: sqlQuestion.id, points: 100 }],
  });
  exams.push(ex.id);
  await api(r.p, "/exams/" + ex.id + "/publish", "POST", {});
  const s = await context();
  await s.p.goto("http://127.0.0.1:3102");
  const registered = await api(s.p, "/auth/register", "POST", {
    username: numbers[3],
    name: "复核同学",
    password,
  });
  users.push(registered.user.id);
  const a = await api(s.p, "/exams/" + ex.id + "/start", "POST", {}),
    before = await api(s.p, "/attempts/" + a.id);
  await api(s.p, "/attempts/" + a.id + "/submit", "POST", {
    answers: [
      { question_id: before.questions[0].id, sql: sqlQuestion.reference_sql },
    ],
  });
  await processQueue();
  assert.equal((await api(s.p, "/attempts/" + a.id)).score, null);
  await s.p.goto("http://127.0.0.1:3102/result/" + a.id);
  await s.p.locator(".result-summary").waitFor();
  await caption(
    s.p,
    "受控分歧模拟 · 三次意见 2:1，学生总分留空，等待教师复核",
    4500,
  );
  await shot(s.p, "review-pending");
  await close(s.c, s.p, "review-student-a");
  await r.p.goto("http://127.0.0.1:3102/results");
  await caption(r.p, "受控分歧模拟 · 教师从成绩记录进入人工复核");
  await r.p
    .getByRole("row")
    .filter({ hasText: "人工复核（受控分歧演示）" + run })
    .getByRole("link", { name: "人工复核", exact: true })
    .click();
  await r.p.locator(".review-evidence").scrollIntoViewIfNeeded();
  await caption(r.p, "受控分歧模拟 · 两次正确、一次错误；不采用多数票", 4500);
  await shot(r.p, "review-votes");
  await r.p.getByLabel("复核结论").selectOption("correct");
  await r.p
    .getByLabel("复核理由")
    .fill(
      "人工核对输出字段、专业筛选和排序均满足题干，且两组 MySQL 执行验证通过，最终判定正确。",
    );
  await caption(
    r.p,
    "受控分歧模拟 · 教师填写结论与理由，留存复核人和时间",
    3500,
  );
  await r.p.getByRole("button", { name: "提交复核", exact: true }).click();
  await r.p.locator(".review-audit").waitFor();
  await caption(r.p, "受控分歧模拟 · 复核完成，公布最终总分 100 / 100", 4000);
  await shot(r.p, "review-final");
  const audited = await api(r.p, "/attempts/" + a.id);
  assert.equal(audited.score, 100);
  assert.equal(stub.calls.length, 3);
  evidence.controlledReview = {
    simulated: true,
    votes: ["correct", "correct", "wrong"],
    score: 100,
    reviewer: audited.questions[0].reviewer_name,
  };
  await close(r.c, r.p, "teacher-review");
  assert.deepEqual(evidence.errors, []);
  fs.writeFileSync(`${dir}/evidence.json`, JSON.stringify(evidence, null, 2));
  console.log("录制完成，页面无未捕获错误；受控分歧已单独标注。");
} catch (e) {
  console.error(e.stack);
  process.exitCode = 1;
} finally {
  for (const c of activeContexts) await c.close().catch(() => {});
  await browser?.close();
  if (replayServer) await new Promise((r) => replayServer.close(r));
  await stub?.close();
  // 清理本次录制创建的数据，不触碰原有题目、账号和成绩。
  for (const id of exams) {
    await query(
      "DELETE FROM answers WHERE attempt_id IN (SELECT id FROM attempts WHERE exam_id=?)",
      [id],
    );
    await query("DELETE FROM attempts WHERE exam_id=?", [id]);
    await query("DELETE FROM exams WHERE id=?", [id]);
  }
  for (const id of questions)
    await query("DELETE FROM questions WHERE id=?", [id]);
  for (const id of users) await query("DELETE FROM users WHERE id=?", [id]);
  for (const number of numbers)
    await query("DELETE FROM roster WHERE number=?", [number]);
  await pool.end();
}
