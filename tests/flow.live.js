import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { createApp } from "../server/app.js";
import { query, pool } from "../server/db.js";
import { config } from "../server/config.js";
import { grade } from "../server/judge.js";
import { seedQuestions } from "../server/fixtures.js";
import { formatSQL } from "../shared/sql.js";
import { expireAttempts, processQueue, recoverQueue } from "../server/exams.js";
import { migrateJudging } from "../server/migrate.js";
import { startJudgeStub } from "./ai-server.js";
import { knowledgeQuestions } from "../server/knowledge-fixtures.js";
import { objectiveGrade } from "../server/question-types.js";
let aiStub;
const previousAI = { ...config.deepseek };
let server, base;
const users = [],
  examIds = [],
  questionIds = [],
  rosterNumbers = [];
const wrong = [
  "SELECT * FROM students",
  "INSERT INTO students VALUES(100,'新同学','软件工程',21)",
  "UPDATE enrollments SET score=score+5",
  "DELETE FROM old_records",
  "CREATE TABLE study_notes(id INT PRIMARY KEY,student_id INT NOT NULL,content VARCHAR(200) NOT NULL)",
  "ALTER TABLE students ADD COLUMN email VARCHAR(100) NULL",
  "DROP TABLE enrollments",
];
test.before(async () => {
  await migrateJudging();
  aiStub = await startJudgeStub();
  Object.assign(config.deepseek, { base: aiStub.base, key: "local-test-only" });
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.on("listening", r));
  base = "http://127.0.0.1:" + server.address().port;
});
test.after(async () => {
  for (const id of examIds) {
    await query(
      "DELETE FROM answers WHERE attempt_id IN (SELECT id FROM attempts WHERE exam_id=?)",
      [id],
    );
    await query("DELETE FROM attempts WHERE exam_id=?", [id]);
    await query("DELETE FROM exam_questions WHERE exam_id=?", [id]);
    await query("DELETE FROM exams WHERE id=?", [id]);
  }
  for (const id of questionIds)
    await query("DELETE FROM questions WHERE id=?", [id]);
  for (const id of users) await query("DELETE FROM users WHERE id=?", [id]);
  for (const number of rosterNumbers)
    await query("DELETE FROM roster WHERE number=?", [number]);
  await new Promise((r) => server.close(r));
  Object.assign(config.deepseek, previousAI);
  await aiStub.close();
  await pool.end();
});
test.beforeEach(() =>
  aiStub.setResponse(() => ({
    verdict: "correct",
    reason: "测试评阅：满足要求",
  })),
);
function client() {
  let cookie = "";
  return async (path, method = "GET", body) => {
    const response = await fetch(base + "/api" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (response.headers.get("set-cookie"))
      cookie = response.headers.get("set-cookie").split(";")[0];
    return { status: response.status, data: await response.json() };
  };
}
async function register(c) {
  const username = (
    "TEST_" +
    Date.now() +
    "_" +
    Math.random().toString(36).slice(2, 6)
  ).toUpperCase();
  await query(
    "INSERT INTO roster(number,name,role) VALUES(?,'测试学生','student')",
    [username],
  );
  rosterNumbers.push(username);
  const r = await c("/auth/register", "POST", {
    username,
    name: "测试学生",
    password: "Pass12345!",
  });
  assert.equal(r.status, 201);
  users.push(r.data.user.id);
  return r.data.user;
}
async function teacher() {
  const c = client();
  assert.equal(
    (
      await c("/auth/login", "POST", {
        username: "T2026001",
        password: process.env.TEACHER_PASSWORD || "Teacher123!",
      })
    ).status,
    200,
  );
  return c;
}
async function makeExam(t, questions, delta = 3600000) {
  const r = await t("/exams", "POST", {
    title: "集成测试 " + Date.now(),
    starts_at: new Date(Date.now() - 60000),
    ends_at: new Date(Date.now() + delta),
    questions: questions.map((q, i) => ({
      id: q.id,
      points:
        Math.floor(100 / questions.length) +
        (i < 100 % questions.length ? 1 : 0),
    })),
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  examIds.push(r.data.id);
  assert.equal(
    (await t(`/exams/${r.data.id}/publish`, "POST", {})).status,
    200,
  );
  return r.data.id;
}
for (const [i, q] of seedQuestions.entries())
  test("真实 MySQL 判题：" + q.type + " 正确及错误答案", async () => {
    assert.equal((await grade(q, q.reference_sql)).verdict, "correct");
    assert.equal((await grade(q, wrong[i])).verdict, "wrong");
  });
test("等价 SQL、别名和不同约束名称可通过", async () => {
  assert.equal(
    (
      await grade(
        seedQuestions[0],
        "SELECT s.id,s.name,s.age FROM students AS s WHERE s.major IN ('计算机') ORDER BY s.id ASC",
      )
    ).verdict,
    "correct",
  );
  assert.equal(
    (
      await grade(
        seedQuestions[4],
        "CREATE TABLE study_notes (id INTEGER PRIMARY KEY,student_id INT NOT NULL,content VARCHAR(200) NOT NULL,CONSTRAINT other_name FOREIGN KEY(student_id) REFERENCES students(id))",
      )
    ).verdict,
    "correct",
  );
});
test("真实 MySQL 比较重复行及排序", async () => {
  const q = {
    ...seedQuestions[0],
    reference_sql: "SELECT major FROM students",
    ordered: false,
  };
  assert.equal(
    (await grade(q, "SELECT DISTINCT major FROM students")).verdict,
    "wrong",
  );
  assert.equal(
    (
      await grade(
        seedQuestions[0],
        "SELECT id,name,age FROM students WHERE major='计算机' ORDER BY id DESC",
      )
    ).verdict,
    "wrong",
  );
});
test("每次判题恢复初始环境", async () => {
  await grade(seedQuestions[6], seedQuestions[6].reference_sql);
  assert.equal(
    (await grade(seedQuestions[3], seedQuestions[3].reference_sql)).verdict,
    "correct",
  );
});
test("格式化后的查询与建表答案保持判题结果", async () => {
  for (const question of [seedQuestions[0], seedQuestions[4]]) {
    assert.equal(
      (await grade(question, formatSQL(question.reference_sql))).verdict,
      "correct",
    );
  }
});
test("改表支持修改/删除列、增删主外键与唯一约束", async () => {
  for (const sql of [
    "ALTER TABLE students MODIFY COLUMN age SMALLINT NULL",
    "ALTER TABLE students DROP COLUMN age",
    "ALTER TABLE old_records DROP PRIMARY KEY",
    "ALTER TABLE enrollments DROP FOREIGN KEY fk_student",
    "ALTER TABLE old_records ADD COLUMN student_id INT NULL, ADD FOREIGN KEY(student_id) REFERENCES students(id)",
    "ALTER TABLE courses ADD UNIQUE(name)",
  ]) {
    const q = { ...seedQuestions[5], reference_sql: sql };
    assert.equal((await grade(q, sql)).verdict, "correct", sql);
  }
});
test("判题账号不能读取业务库", async () => {
  const cx = await mysql.createConnection(config.judge);
  try {
    await assert.rejects(
      cx.query(`SELECT * FROM ${mysql.escapeId(config.db.database)}.users`),
      (e) =>
        ["ER_TABLEACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR"].includes(
          e.code,
        ),
    );
  } finally {
    await cx.end();
  }
});
test("真实执行超时被终止，后续判题仍然可用", async () => {
  const timeout = config.timeout;
  config.timeout = 100;
  try {
    const huge =
      "SELECT COUNT(*) FROM " +
      Array.from({ length: 12 }, (_, i) => "students s" + i).join(
        " CROSS JOIN ",
      );
    assert.equal(
      (
        await grade(
          { ...seedQuestions[0], reference_sql: "SELECT 1", ordered: false },
          huge,
        )
      ).verdict,
      "wrong",
    );
  } finally {
    config.timeout = timeout;
  }
  assert.equal(
    (await grade(seedQuestions[0], seedQuestions[0].reference_sql)).verdict,
    "correct",
  );
});
test("流式结果上限保护", async () => {
  const huge =
    "SELECT a.id FROM students a CROSS JOIN students b CROSS JOIN students c CROSS JOIN students d CROSS JOIN students e CROSS JOIN students f";
  const r = await grade(
    { ...seedQuestions[0], reference_sql: "SELECT 1", ordered: false },
    huge,
  );
  assert.equal(r.verdict, "wrong");
  assert.match(r.feedback, /结果过大/);
});
test("注册、权限、题库 CRUD、审核、快照及完整交卷计分", async () => {
  const t = await teacher(),
    a = client(),
    b = client();
  await register(a);
  await register(b);
  assert.equal((await a("/questions")).status, 403);
  assert.equal(
    (await a("/questions/generate", "POST", { type: "select" })).status,
    403,
  );
  const created = await t("/questions", "POST", {
    ...seedQuestions[0],
    ordered: true,
  });
  assert.equal(created.status, 201);
  questionIds.push(created.data.id);
  assert.equal(
    (await t(`/questions/${created.data.id}/approve`, "POST", {})).status,
    200,
  );
  const q = { id: created.data.id };
  const examId = await makeExam(t, [q]);
  assert.equal(
    (
      await t(`/questions/${q.id}`, "PUT", {
        ...seedQuestions[0],
        ordered: true,
        title: "已编辑的新标题",
      })
    ).status,
    200,
  );
  const start = await a(`/exams/${examId}/start`, "POST", {});
  assert.equal(start.status, 200);
  const aid = start.data.id;
  assert.equal((await a(`/exams/${examId}/start`, "POST", {})).data.id, aid);
  const details = await a(`/attempts/${aid}`);
  assert.equal(details.data.questions[0].title, seedQuestions[0].title);
  assert(!("reference_sql" in details.data.questions[0]));
  assert(!JSON.stringify(details.data).includes("reference_sql"));
  assert.equal((await b(`/attempts/${aid}`)).status, 403);
  assert.equal((await b(`/attempts/${aid}/submit`, "POST", {})).status, 403);
  const eqid = details.data.questions[0].id;
  assert.equal(
    (
      await a(`/attempts/${aid}/answers`, "PUT", {
        answers: [{ question_id: eqid, sql: seedQuestions[0].reference_sql }],
      })
    ).status,
    200,
  );
  assert.equal(
    (await a(`/attempts/${aid}`)).data.questions[0].sql,
    seedQuestions[0].reference_sql,
  );
  assert.equal((await a(`/attempts/${aid}/submit`, "POST", {})).status, 200);
  assert.equal((await a(`/attempts/${aid}/submit`, "POST", {})).status, 200);
  await processQueue();
  const result = await a(`/attempts/${aid}`);
  assert.equal(result.data.status, "graded");
  assert.equal(result.data.score, 100);
  assert(!("judgement" in result.data.questions[0]));
  const teacherView = (await t(`/attempts/${aid}`)).data;
  assert.equal(teacherView.questions[0].judgement.votes.length, 3);
  assert.equal(teacherView.questions[0].judgement.program.verdict, "correct");
  assert.equal(
    result.data.questions[0].reference_sql,
    seedQuestions[0].reference_sql,
  );
  assert.equal(
    (
      await a(`/attempts/${aid}/answers`, "PUT", {
        answers: [{ question_id: eqid, sql: "SELECT 1" }],
      })
    ).status,
    409,
  );
  assert.equal((await t(`/questions/${q.id}`, "DELETE", {})).status, 200);
  assert.equal(
    (await a(`/attempts/${aid}`)).data.questions[0].reference_sql,
    seedQuestions[0].reference_sql,
  );
});
test("截止后拒绝写入，并按最后保存答案自动交卷", async () => {
  const t = await teacher(),
    a = client();
  await register(a);
  const bank = (await t("/questions")).data;
  const q = bank.find((x) => x.type === "select" && x.status === "approved");
  const eid = await makeExam(t, [q]);
  const aid = (await a(`/exams/${eid}/start`, "POST", {})).data.id;
  const eq = (await a(`/attempts/${aid}`)).data.questions[0];
  await a(`/attempts/${aid}/answers`, "PUT", {
    answers: [{ question_id: eq.id, sql: q.reference_sql }],
  });
  await query("UPDATE exams SET starts_at=?,ends_at=? WHERE id=?", [
    new Date(Date.now() - 120000),
    new Date(Date.now() - 60000),
    eid,
  ]);
  assert.equal(
    (
      await a(`/attempts/${aid}/answers`, "PUT", {
        answers: [{ question_id: eq.id, sql: "SELECT 1" }],
      })
    ).status,
    409,
  );
  await expireAttempts();
  await processQueue();
  const r = await a(`/attempts/${aid}`);
  assert.equal(r.data.score, 100);
  assert.equal(r.data.questions[0].sql, q.reference_sql);
  const b = client();
  await register(b);
  assert.equal((await b(`/exams/${eid}/start`, "POST", {})).status, 409);
});
test("DeepSeek 不可用时，仍可交卷，成绩留空并转人工复核", async () => {
  const previous = config.deepseek.key;
  config.deepseek.key = "";
  try {
    const t = await teacher(),
      a = client();
    assert.equal(
      (await t("/questions/generate", "POST", { type: "select" })).status,
      503,
    );
    await register(a);
    const q = (await t("/questions")).data.find(
      (x) => x.type === "select" && x.status === "approved",
    );
    const eid = await makeExam(t, [q]);
    const aid = (await a(`/exams/${eid}/start`, "POST", {})).data.id;
    const eq = (await a(`/attempts/${aid}`)).data.questions[0];
    await a(`/attempts/${aid}/submit`, "POST", {
      answers: [{ question_id: eq.id, sql: q.reference_sql }],
    });
    await processQueue();
    const result = await a(`/attempts/${aid}`);
    assert.equal(result.data.status, "review");
    assert.equal(result.data.score, null);
    assert.equal(result.data.questions[0].score, null);
    assert.equal(
      (
        await t(`/attempts/${aid}/questions/${eq.id}/review`, "POST", {
          verdict: "correct",
          note: "依据执行结果确认答案正确",
        })
      ).status,
      200,
    );
    assert.equal((await a(`/attempts/${aid}`)).data.score, 100);
  } finally {
    config.deepseek.key = previous;
  }
});
test("判题异常保留空成绩，教师可重试；恢复函数找回中断任务", async () => {
  const t = await teacher(),
    a = client();
  await register(a);
  const q = (await t("/questions")).data.find(
    (x) => x.status === "approved" && x.type === "select",
  );
  const eid = await makeExam(t, [q]);
  const aid = (await a(`/exams/${eid}/start`, "POST", {})).data.id;
  const eq = (await a(`/attempts/${aid}`)).data.questions[0];
  await a(`/attempts/${aid}/submit`, "POST", {
    answers: [{ question_id: eq.id, sql: q.reference_sql }],
  });
  const password = config.judge.password;
  config.judge.password = "invalid-test-password";
  try {
    await processQueue();
  } finally {
    config.judge.password = password;
  }
  const r = await a(`/attempts/${aid}`);
  assert.equal(r.data.status, "error");
  assert.equal(r.data.score, null);
  assert.equal((await a(`/attempts/${aid}/retry`, "POST", {})).status, 403);
  assert.equal((await t(`/attempts/${aid}/retry`, "POST", {})).status, 200);
  await query("UPDATE attempts SET status='grading' WHERE id=?", [aid]);
  await recoverQueue();
  await processQueue();
  assert.equal((await a(`/attempts/${aid}`)).data.status, "graded");
});

async function reviewSubmission(t, s, types = ["select"], wrong = false) {
  await register(s);
  const bank = (await t("/questions")).data;
  const selected = types.map((type) =>
    bank.find((q) => q.type === type && q.status === "approved"),
  );
  const eid = await makeExam(t, selected);
  const aid = (await s(`/exams/${eid}/start`, "POST", {})).data.id;
  const questions = (await s(`/attempts/${aid}`)).data.questions;
  const answers = questions.map((q, i) => ({
    question_id: q.id,
    sql: wrong ? "SELECT 1" : selected[i].reference_sql,
  }));
  await s(`/attempts/${aid}/submit`, "POST", { answers });
  await processQueue();
  return { aid, questions };
}

test("三次 AI 两票一致也不能多数决；教师复核有权限与理由校验", async () => {
  aiStub.setResponse((input) => ({
    verdict: input.round === 3 ? "wrong" : "correct",
    reason: "独立意见 " + input.round,
  }));
  const t = await teacher(),
    s = client(),
    other = client();
  const {
    aid,
    questions: [q],
  } = await reviewSubmission(t, s);
  const result = (await s(`/attempts/${aid}`)).data;
  assert.equal(result.status, "review");
  assert.equal(result.score, null);
  assert.equal(result.questions[0].score, null);
  assert(!("judgement" in result.questions[0]));
  const detail = (await t(`/attempts/${aid}`)).data.questions[0];
  assert.deepEqual(
    detail.judgement.votes.map((v) => v.verdict),
    ["correct", "correct", "wrong"],
  );
  assert.equal(
    (
      await s(`/attempts/${aid}/questions/${q.id}/review`, "POST", {
        verdict: "correct",
        note: "伪造教师",
      })
    ).status,
    403,
  );
  await register(other);
  assert.equal((await other(`/attempts/${aid}`)).status, 403);
  assert.equal(
    (
      await t(`/attempts/${aid}/questions/${q.id}/review`, "POST", {
        verdict: "correct",
        note: "",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await t(`/attempts/${aid}/questions/${q.id}/review`, "POST", {
        verdict: "maybe",
        note: "无效结论",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await t(`/attempts/${aid}/questions/99999999/review`, "POST", {
        verdict: "correct",
        note: "错题编号",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await t(`/attempts/${aid}/questions/${q.id}/review`, "POST", {
        verdict: "correct",
        note: "人工核对后确认正确",
      })
    ).status,
    200,
  );
  const final = (await s(`/attempts/${aid}`)).data;
  assert.equal(final.score, 100);
  assert.equal(final.status, "graded");
  assert.equal(final.questions[0].reviewer_name, "陈明");
  assert.equal(final.questions[0].review_note, "人工核对后确认正确");
  assert(final.questions[0].reviewed_at);
  assert.equal(
    (
      await t(`/attempts/${aid}/questions/${q.id}/review`, "POST", {
        verdict: "wrong",
        note: "重复修改",
      })
    ).status,
    409,
  );
});

test("AI 全票通过但执行不通过，必须复核；人工最终裁定可以覆盖模型与程序", async () => {
  const t = await teacher(),
    s = client();
  const {
    aid,
    questions: [q],
  } = await reviewSubmission(t, s, ["select"], true);
  const detail = (await t(`/attempts/${aid}`)).data;
  assert.equal(detail.status, "review");
  assert.equal(detail.questions[0].judgement.program.verdict, "wrong");
  assert.equal(
    (
      await t(`/attempts/${aid}/questions/${q.id}/review`, "POST", {
        verdict: "correct",
        note: "教师核对题意后裁定给分",
      })
    ).status,
    200,
  );
  assert.equal((await s(`/attempts/${aid}`)).data.score, 100);
});

test("三次 AI 全判错误且执行错误时自动记零分", async () => {
  aiStub.setResponse(() => ({ verdict: "wrong", reason: "不满足题意" }));
  const t = await teacher(),
    s = client();
  const { aid } = await reviewSubmission(t, s, ["select"], true);
  const detail = (await s(`/attempts/${aid}`)).data;
  assert.equal(detail.status, "graded");
  assert.equal(detail.score, 0);
  assert.equal(detail.questions[0].verdict, "wrong");
});

test("单次 AI 调用故障不得视作同意或直接判错，转人工并保存三次记录", async () => {
  aiStub.setResponse((input) =>
    input.round === 2
      ? { httpError: 503 }
      : { verdict: "correct", reason: "通过" },
  );
  const t = await teacher(),
    s = client();
  const {
    aid,
    questions: [q],
  } = await reviewSubmission(t, s);
  const detail = (await t(`/attempts/${aid}`)).data;
  assert.equal(detail.status, "review");
  assert.equal(detail.score, null);
  assert.deepEqual(
    detail.questions[0].judgement.votes.map((v) => v.verdict),
    ["correct", "error", "correct"],
  );
  await t(`/attempts/${aid}/questions/${q.id}/review`, "POST", {
    verdict: "wrong",
    note: "人工确认错误",
  });
  assert.equal((await s(`/attempts/${aid}`)).data.score, 0);
});

test("多题分批复核前总分留空，并发重复复核只接受一次", async () => {
  aiStub.setResponse((input) => ({
    verdict: input.round === 3 ? "wrong" : "correct",
    reason: "分歧",
  }));
  const t = await teacher(),
    s = client();
  const { aid, questions } = await reviewSubmission(t, s, [
    "select",
    "create_table",
  ]);
  const responses = await Promise.all(
    [1, 2].map(() =>
      t(`/attempts/${aid}/questions/${questions[0].id}/review`, "POST", {
        verdict: "correct",
        note: "第一题确认通过",
      }),
    ),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const partial = (await s(`/attempts/${aid}`)).data;
  assert.equal(partial.status, "review");
  assert.equal(partial.score, null);
  assert.equal(partial.questions[0].score, 50);
  await t(`/attempts/${aid}/questions/${questions[1].id}/review`, "POST", {
    verdict: "wrong",
    note: "第二题确认不通过",
  });
  const final = (await s(`/attempts/${aid}`)).data;
  assert.equal(final.status, "graded");
  assert.equal(final.score, 50);
});

test("恢复队列复用已保存 AI 证据，待复核记录及原有历史成绩不被重置", async () => {
  const t = await teacher(),
    s = client();
  const { aid } = await reviewSubmission(t, s);
  const before = aiStub.calls.length;
  await query("UPDATE attempts SET status='grading' WHERE id=?", [aid]);
  await recoverQueue();
  await processQueue();
  assert.equal(aiStub.calls.length, before);
  assert.equal((await s(`/attempts/${aid}`)).data.score, 100);
  aiStub.setResponse((input) => ({
    verdict: input.round === 3 ? "wrong" : "correct",
    reason: "分歧",
  }));
  const second = await reviewSubmission(t, client());
  await recoverQueue();
  assert.equal((await t(`/attempts/${second.aid}`)).data.status, "review");
  const [history] = await query(
    "SELECT id,status,score FROM attempts WHERE id=?",
    [aid],
  );
  await migrateJudging();
  await migrateJudging();
  assert.deepEqual(
    (await query("SELECT id,status,score FROM attempts WHERE id=?", [aid]))[0],
    history,
  );
});

function mixedResponse(input) {
  if (!input.student_answer && input.student_answer !== "")
    return { verdict: "correct", reason: "SQL 参考答案通过" };
  const awarded =
    input.type === "short_answer"
      ? [
          input.student_answer.includes("原子性"),
          input.student_answer.includes("持久性"),
        ]
      : objectiveGrade(input, input.student_answer, input.max_points).awarded;
  return { awarded, reason: "按标准答案与评分点独立核对" };
}
async function mixedBank(t) {
  const selected = [];
  for (const q of knowledgeQuestions) {
    const r = await t("/questions", "POST", q);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    questionIds.push(r.data.id);
    assert.equal(
      (await t(`/questions/${r.data.id}/approve`, "POST", {})).status,
      200,
    );
    selected.push({ id: r.data.id });
  }
  selected.push(
    (await t("/questions")).data.find(
      (q) => q.type === "select" && q.status === "approved",
    ),
  );
  return selected;
}
test("五类混合题100分：全对、部分正确、全错；交卷前不泄露答案规则", async () => {
  aiStub.setResponse(mixedResponse);
  const t = await teacher(),
    bank = await mixedBank(t),
    eid = await makeExam(t, bank);
  for (const [profile, expected] of [
    ["full", 100],
    ["partial", 60],
    ["wrong", 0],
  ]) {
    const s = client();
    await register(s);
    const aid = (await s(`/exams/${eid}/start`, "POST", {})).data.id;
    const qs = (await s(`/attempts/${aid}`)).data.questions;
    assert(!JSON.stringify(qs).includes("correct_options"));
    assert(!JSON.stringify(qs).includes("rubric"));
    assert(!JSON.stringify(qs).includes("reference_sql"));
    const sql = bank[4].reference_sql;
    const good = [
      '["A"]',
      '["A","C"]',
      '["WHERE","GROUP BY"]',
      "原子性：全部成功或全部回滚。持久性：提交后结果永久保留，故障后也不丢失。",
      sql,
    ];
    const partial = [
      '["A"]',
      '["A"]',
      '["WHERE","ORDER BY"]',
      "原子性：全部成功或全部回滚。",
      sql,
    ];
    const bad = [
      '["B"]',
      '["B"]',
      '["HAVING","ORDER BY"]',
      "索引用来加速查询。",
      "SELECT 1",
    ];
    const answers = (
      profile === "full" ? good : profile === "partial" ? partial : bad
    ).map((sql, i) => ({ question_id: qs[i].id, sql }));
    assert.equal(
      (await s(`/attempts/${aid}/submit`, "POST", { answers })).status,
      200,
    );
    await processQueue();
    const result = (await s(`/attempts/${aid}`)).data;
    assert.equal(result.status, profile === "wrong" ? "review" : "graded");
    // SQL 测试响应固定为正确；错误 SQL 会因与程序冲突转人工。
    if (profile === "wrong") {
      await t(`/attempts/${aid}/questions/${qs[4].id}/review`, "POST", {
        verdict: "wrong",
        note: "执行与题干均不符",
      });
    }
    assert.equal((await s(`/attempts/${aid}`)).data.score, expected);
    if (profile === "partial") {
      assert.equal(result.questions[2].score, 10);
      assert.equal(result.questions[3].score, 10);
      assert.equal(result.questions[3].verdict, "partial");
    }
  }
});
test("简答三次分数分歧支持人工小数分，非法分值和重复复核被拒绝", async () => {
  aiStub.setResponse((input) =>
    input.type === "short_answer"
      ? {
          awarded: input.round === 3 ? [true, true] : [true, false],
          reason: "评分点覆盖意见不同",
        }
      : mixedResponse(input),
  );
  const t = await teacher(),
    bank = await mixedBank(t),
    eid = await makeExam(t, bank),
    s = client();
  await register(s);
  const aid = (await s(`/exams/${eid}/start`, "POST", {})).data.id,
    qs = (await s(`/attempts/${aid}`)).data.questions;
  const values = [
    '["A"]',
    '["A","C"]',
    '["WHERE","GROUP BY"]',
    "原子性：全部成功或全部回滚。",
    bank[4].reference_sql,
  ];
  await s(`/attempts/${aid}/submit`, "POST", {
    answers: values.map((sql, i) => ({ question_id: qs[i].id, sql })),
  });
  await processQueue();
  const before = (await t(`/attempts/${aid}`)).data;
  assert.equal(before.status, "review");
  assert.equal(before.questions[3].judgement.program, null);
  for (const score of [-1, 20.01, 10.001])
    assert.equal(
      (
        await t(`/attempts/${aid}/questions/${qs[3].id}/review`, "POST", {
          score,
          note: "越界校验",
        })
      ).status,
      400,
    );
  assert.equal(
    (
      await t(`/attempts/${aid}/questions/${qs[3].id}/review`, "POST", {
        score: 12.5,
        note: "按覆盖程度最终裁定",
      })
    ).status,
    200,
  );
  assert.equal((await s(`/attempts/${aid}`)).data.score, 92.5);
});
test("发布必须100分，并校验选择和填空的作答格式", async () => {
  const t = await teacher(),
    bank = await mixedBank(t);
  const r = await t("/exams", "POST", {
    title: "分值校验",
    starts_at: new Date(Date.now() - 60000),
    ends_at: new Date(Date.now() + 3600000),
    questions: [{ id: bank[0].id, points: 20 }],
  });
  examIds.push(r.data.id);
  assert.equal(
    (await t(`/exams/${r.data.id}/publish`, "POST", {})).status,
    400,
  );
  const eid = await makeExam(t, bank),
    s = client();
  await register(s);
  const aid = (await s(`/exams/${eid}/start`, "POST", {})).data.id,
    qs = (await s(`/attempts/${aid}`)).data.questions;
  for (const [i, sql] of [
    [0, '["A","B"]'],
    [1, '["A","A"]'],
    [2, '["WHERE"]'],
  ])
    assert.equal(
      (
        await s(`/attempts/${aid}/answers`, "PUT", {
          answers: [{ question_id: qs[i].id, sql }],
        })
      ).status,
      400,
    );
});
