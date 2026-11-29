import test from "node:test";
import assert from "node:assert/strict";
import {
  validateSpec,
  objectiveGrade,
  validateResponse,
} from "../server/question-types.js";
import { knowledgeQuestions as bank } from "../server/knowledge-fixtures.js";
import { scoreCriteria } from "../shared/questions.js";
import { decideScores } from "../server/grading.js";
test("客观题标准核对：单选、多选完全匹配，填空按空计分及同义格式", () => {
  assert.equal(objectiveGrade(bank[0], '["A"]', 20).score, 20);
  assert.equal(objectiveGrade(bank[0], '["B"]', 20).score, 0);
  assert.equal(objectiveGrade(bank[1], '["C","A"]', 20).score, 20);
  assert.equal(objectiveGrade(bank[1], '["A"]', 20).score, 0);
  assert.equal(
    objectiveGrade(bank[2], '[" where ","GROUP   BY"]', 20).score,
    20,
  );
  assert.equal(objectiveGrade(bank[2], '["WHERE","ORDER BY"]', 20).score, 10);
  assert.equal(objectiveGrade(bank[3], "", 20).score, 0);
  assert.equal(scoreCriteria(20, [1, 2], [true, false]), 6.67);
});
test("知识题结构和答案校验拒绝无正确选项、错误空数、重复选项和负权重", () => {
  assert.throws(() =>
    validateSpec("single_choice", {
      options: ["a", "b"],
      correct_options: ["A", "B"],
    }),
  );
  assert.throws(() =>
    validateSpec("short_answer", { rubric: [{ point: "点", weight: 0 }] }),
  );
  assert.throws(() =>
    validateSpec("fill_blank", { blanks: [{ label: "第1空", answers: [] }] }),
  );
  assert.throws(() => validateResponse(bank[1], '["A","A"]'));
  assert.throws(() => validateResponse(bank[2], '["WHERE"]'));
  assert.throws(() => validateResponse(bank[0], '["Z"]'));
});
test("简答同分自动计分，分数不一致或与客观核对冲突进入复核", () => {
  const v = [1, 2, 3].map(() => ({
    score: 10,
    verdict: "partial",
    reason: "覆盖一半评分点",
  }));
  assert.equal(decideScores(null, v, 20).score, 10);
  assert.equal(
    decideScores(
      null,
      [...v.slice(0, 2), { score: 20, verdict: "correct" }],
      20,
    ).verdict,
    "review",
  );
  assert.equal(decideScores({ score: 0 }, v, 20).verdict, "review");
});
