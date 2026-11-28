import { gradeAnswer } from "../server/grading.js";
import { seedQuestions } from "../server/fixtures.js";
import { pool } from "../server/db.js";
import assert from "node:assert/strict";
try {
  const q = seedQuestions[0];
  const result = await gradeAnswer(q, q.reference_sql);
  assert.equal(result.judgement.votes.length, 3);
  assert(
    result.judgement.votes.every((v) => v.verdict !== "error"),
    "存在 AI 调用失败，请检查服务配置",
  );
  assert(["correct", "review"].includes(result.verdict));
  console.log(
    "真实 DeepSeek 三次独立评阅完成：" +
      result.judgement.votes
        .map((v) => `第 ${v.round} 次 ${v.verdict}`)
        .join("；") +
      "。最终状态：" +
      result.verdict +
      "；MySQL：" +
      result.judgement.program.verdict +
      "。",
  );
} catch (e) {
  console.error("AI 判题检查未通过：" + e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
