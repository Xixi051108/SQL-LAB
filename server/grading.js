import { grade } from "./judge.js";
import { judgeAnswer } from "./ai.js";
import { config } from "./config.js";
import { isSQL } from "../shared/questions.js";
import { objectiveGrade } from "./question-types.js";

export function decideJudgement(program, votes) {
  const unanimous =
    votes.length === 3 &&
    votes.every(
      (v) =>
        ["correct", "wrong"].includes(v.verdict) &&
        v.verdict === votes[0].verdict,
    );
  if (unanimous && (votes[0].verdict === "correct") === program.passed)
    return {
      ...program,
      feedback: `三次 AI 评阅与执行判定一致。${program.feedback}`,
    };
  const feedback = votes.some((v) => v.verdict === "error")
    ? "AI 评阅未全部完成，等待教师复核。"
    : unanimous
      ? "AI 评阅与执行判定存在分歧，等待教师复核。"
      : "三次 AI 评阅结论不一致，等待教师复核。";
  return { verdict: "review", passed: false, feedback };
}

export async function gradeAnswer(question, answer, points = 100) {
  const program = isSQL(question)
    ? await grade(question, answer)
    : objectiveGrade(question, answer, points);
  const model = config.deepseek.model;
  const votes = await Promise.all(
    [1, 2, 3].map(async (round) => {
      try {
        return {
          round,
          model,
          ...(await judgeAnswer(question, answer, round, points)),
        };
      } catch (e) {
        // 仅保留受控错误说明，不将供应商响应或请求头写入判题记录。
        const reason =
          /^(未配置 DeepSeek 判题服务|DeepSeek 判题 HTTP \d{3}|AI 判题返回格式无效|AI 判题返回字段无效)$/.test(
            e.message,
          )
            ? e.message
            : "AI 判题连接失败或超时";
        return { round, model, verdict: "error", reason };
      }
    }),
  );
  return {
    ...(isSQL(question)
      ? decideJudgement(program, votes)
      : decideScores(program, votes, points)),
    judgement: { program, votes, completed_at: new Date().toISOString() },
  };
}
export function decideScores(program, votes, points) {
  const agreed =
    votes.length === 3 &&
    votes.every(
      (v) =>
        Number.isFinite(v.score) &&
        v.score >= 0 &&
        v.score <= points &&
        v.score === votes[0].score,
    );
  if (agreed && (!program || program.score === votes[0].score))
    return {
      score: votes[0].score,
      passed: votes[0].score === points,
      verdict: program?.verdict === "blank" ? "blank" : votes[0].verdict,
      feedback: `三次 AI 得分一致${program ? "，且与标准答案核对一致" : ""}。${votes[0].reason}`,
    };
  return {
    score: null,
    passed: false,
    verdict: "review",
    feedback:
      "三次 AI 得分有分歧、与标准答案核对不符或评阅异常，等待教师复核。",
  };
}
