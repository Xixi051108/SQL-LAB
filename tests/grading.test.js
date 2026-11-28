import test from "node:test";
import assert from "node:assert/strict";
import { decideJudgement } from "../server/grading.js";
import { judgeAnswer } from "../server/ai.js";
import { config } from "../server/config.js";
import { seedQuestions } from "../server/fixtures.js";
import { startJudgeStub } from "./ai-server.js";

test("三次评阅须全体一致且与执行判定一致，否则进入人工复核", () => {
  for (const [passed, opinions, expected] of [
    [true, ["correct", "correct", "correct"], "correct"],
    [false, ["wrong", "wrong", "wrong"], "wrong"],
    [true, ["correct", "correct", "wrong"], "review"],
    [false, ["correct", "correct", "correct"], "review"],
    [true, ["wrong", "wrong", "wrong"], "review"],
    [true, ["correct", "error", "correct"], "review"],
    [true, ["correct", "correct"], "review"],
    [true, ["unknown", "unknown", "unknown"], "review"],
  ]) {
    const result = decideJudgement(
      { passed, verdict: passed ? "correct" : "wrong", feedback: "程序依据" },
      opinions.map((verdict) => ({ verdict })),
    );
    assert.equal(result.verdict, expected);
  }
  assert.equal(
    decideJudgement(
      { passed: false, verdict: "blank", feedback: "未作答" },
      Array.from({ length: 3 }, () => ({ verdict: "wrong" })),
    ).verdict,
    "blank",
  );
});

test("三次独立 HTTP 请求使用独立编号和上下文，不包含其他 AI 或程序结论", async () => {
  const stub = await startJudgeStub(),
    previous = { ...config.deepseek };
  Object.assign(config.deepseek, { base: stub.base, key: "test-only" });
  try {
    const votes = await Promise.all(
      [1, 2, 3].map((round) =>
        judgeAnswer(seedQuestions[0], seedQuestions[0].reference_sql, round),
      ),
    );
    assert.equal(votes.length, 3);
    assert.equal(stub.calls.length, 3);
    assert.equal(new Set(stub.calls.map((c) => c.input.evaluation_id)).size, 3);
    assert.deepEqual(stub.calls.map((c) => c.input.round).sort(), [1, 2, 3]);
    for (const c of stub.calls) {
      assert.equal(c.request.messages.length, 2);
      assert(!("program" in c.input));
      assert(!("votes" in c.input));
      assert.equal(c.input.student_sql, seedQuestions[0].reference_sql);
    }
  } finally {
    Object.assign(config.deepseek, previous);
    await stub.close();
  }
});

test("AI 不接受不完整结论、任意分值或 HTTP 错误", async () => {
  const stub = await startJudgeStub(),
    previous = { ...config.deepseek };
  Object.assign(config.deepseek, { base: stub.base, key: "test-only" });
  try {
    for (const response of [
      { verdict: "correct", reason: "" },
      { verdict: "maybe", reason: "不确定" },
      { score: 10, reason: "给分" },
      { httpError: 503 },
    ]) {
      stub.setResponse(() => response);
      await assert.rejects(judgeAnswer(seedQuestions[0], "SELECT 1", 1));
    }
    config.deepseek.key = "";
    await assert.rejects(judgeAnswer(seedQuestions[0], "SELECT 1", 1));
  } finally {
    Object.assign(config.deepseek, previous);
    await stub.close();
  }
});

test("AI 请求超时会终止，后续请求仍可正常执行", async () => {
  const stub = await startJudgeStub(),
    previous = { ...config.deepseek };
  Object.assign(config.deepseek, {
    base: stub.base,
    key: "test-only",
    judgeTimeout: 100,
  });
  stub.setResponse(
    () =>
      new Promise((resolve) =>
        setTimeout(
          () => resolve({ verdict: "correct", reason: "延迟响应" }),
          300,
        ),
      ),
  );
  try {
    await assert.rejects(
      judgeAnswer(seedQuestions[0], "SELECT 1", 1),
      (e) => e.name === "TimeoutError",
    );
    stub.setResponse(() => ({ verdict: "wrong", reason: "正常恢复" }));
    config.deepseek.judgeTimeout = 1000;
    assert.equal(
      (await judgeAnswer(seedQuestions[0], "SELECT 1", 2)).verdict,
      "wrong",
    );
  } finally {
    Object.assign(config.deepseek, previous);
    await stub.close();
  }
});
