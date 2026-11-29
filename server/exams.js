import { query, transaction, json } from "./db.js";
import { gradeAnswer } from "./grading.js";
import { isSQL, scoreVerdict } from "../shared/questions.js";
import { validateResponse } from "./question-types.js";
export const fail = (message, status = 400) =>
  Object.assign(new Error(message), { status });
export async function getAttempt(id, user) {
  const rows = await query(
    "SELECT a.*,e.title,e.starts_at,e.ends_at FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=?",
    [id],
  );
  const attempt = rows[0];
  if (!attempt) throw fail("答卷不存在", 404);
  if (user.role !== "teacher" && attempt.user_id !== user.id)
    throw fail("无权查看此答卷", 403);
  return attempt;
}
export async function finalize(id) {
  return transaction(async (cx) => {
    const [a] = await query(
      "SELECT a.*,e.ends_at FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=? FOR UPDATE",
      [id],
      cx,
    );
    if (!a) throw fail("答卷不存在", 404);
    if (a.status === "active") {
      const time = new Date(
        Math.min(Date.now(), new Date(a.ends_at).getTime()),
      );
      await query(
        "UPDATE attempts SET status='queued',submitted_at=? WHERE id=?",
        [time, id],
        cx,
      );
    }
    return id;
  });
}
export async function saveAnswers(id, user, answers) {
  if (!Array.isArray(answers) || answers.length > 50)
    throw fail("答案格式错误");
  let expired = false;
  await transaction(async (cx) => {
    const [a] = await query(
      "SELECT a.*,e.ends_at FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=? FOR UPDATE",
      [id],
      cx,
    );
    if (!a || a.user_id !== user.id) throw fail("无权操作此答卷", 403);
    if (a.status !== "active") throw fail("已经交卷，不能修改", 409);
    if (new Date(a.ends_at).getTime() <= Date.now()) {
      await query(
        "UPDATE attempts SET status='queued',submitted_at=? WHERE id=?",
        [a.ends_at, id],
        cx,
      );
      expired = true;
      return;
    }
    const questions = await query(
      "SELECT id,snapshot FROM exam_questions WHERE exam_id=?",
      [a.exam_id],
      cx,
    );
    const allowed = new Set(questions.map((q) => q.id));
    for (const answer of answers) {
      if (
        !allowed.has(Number(answer.question_id)) ||
        typeof answer.sql !== "string" ||
        answer.sql.length > 8000
      )
        throw fail("答案字段无效或不属于当前考试");
      validateResponse(
        json(
          questions.find((q) => q.id === Number(answer.question_id)).snapshot,
        ),
        answer.sql,
      );
      await query(
        "INSERT INTO answers(attempt_id,exam_question_id,sql_text,saved_at) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE sql_text=VALUES(sql_text),saved_at=VALUES(saved_at)",
        [id, answer.question_id, answer.sql, new Date()],
        cx,
      );
    }
  });
  if (expired) throw fail("考试已经截止，已按最后保存的答案交卷", 409);
}
let workerBusy = false;
export async function processQueue() {
  if (workerBusy) return;
  workerBusy = true;
  try {
    const pending = await query(
      "SELECT id FROM attempts WHERE status='queued' ORDER BY submitted_at,id LIMIT 10",
    );
    for (const { id } of pending) {
      const lock = await query(
        "UPDATE attempts SET status='grading',error_message=NULL WHERE id=? AND status='queued'",
        [id],
      );
      if (!lock.affectedRows) continue;
      try {
        const [a] = await query("SELECT exam_id FROM attempts WHERE id=?", [
          id,
        ]);
        const questions = await query(
          "SELECT eq.*,a.sql_text,a.judgement,a.verdict FROM exam_questions eq LEFT JOIN answers a ON a.exam_question_id=eq.id AND a.attempt_id=? WHERE eq.exam_id=? ORDER BY eq.position",
          [id, a.exam_id],
        );
        for (const q of questions) {
          // 已完成的评阅随题保存；重启或重试保留这三次结果，不重复请求模型。
          if (
            q.judgement &&
            ["correct", "wrong", "blank", "review", "partial"].includes(
              q.verdict,
            )
          )
            continue;
          const result = await gradeAnswer(
            json(q.snapshot),
            q.sql_text || "",
            q.points,
          );
          const points =
            result.verdict === "review"
              ? null
              : (result.score ?? (result.passed ? q.points : 0));
          await query(
            "INSERT INTO answers(attempt_id,exam_question_id,sql_text,saved_at,score,verdict,feedback,judgement) VALUES(?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE score=VALUES(score),verdict=VALUES(verdict),feedback=VALUES(feedback),judgement=VALUES(judgement)",
            [
              id,
              q.id,
              q.sql_text || "",
              new Date(),
              points,
              result.verdict,
              result.feedback,
              JSON.stringify(result.judgement),
            ],
          );
        }
        await transaction(async (cx) => {
          const [summary] = await query(
            "SELECT COUNT(*) AS n,SUM(verdict='review') AS pending,SUM(score) AS score FROM answers WHERE attempt_id=?",
            [id],
            cx,
          );
          if (summary.n !== questions.length)
            throw new Error("答卷题目结果不完整");
          await query(
            "UPDATE attempts SET status=?,score=?,error_message=NULL WHERE id=?",
            [
              Number(summary.pending) ? "review" : "graded",
              Number(summary.pending) ? null : Number(summary.score || 0),
              id,
            ],
            cx,
          );
        });
      } catch (e) {
        console.error("判题任务失败", id, e.code || e.name);
        await query(
          "UPDATE attempts SET status='error',score=NULL,error_message=? WHERE id=?",
          ["判题未完成，请教师检查判题环境后重试；本次未记零分。", id],
        );
      }
    }
  } finally {
    workerBusy = false;
  }
}
export async function reviewAnswer(
  attemptId,
  questionId,
  reviewerId,
  verdict,
  note,
  manualScore,
) {
  if (
    (manualScore === undefined && !["correct", "wrong"].includes(verdict)) ||
    typeof note !== "string" ||
    !note.trim() ||
    note.length > 2000
  )
    throw fail("请选择正确或错误，并填写不超过 2000 字的复核理由");
  return transaction(async (cx) => {
    const [attempt] = await query(
      "SELECT status FROM attempts WHERE id=? FOR UPDATE",
      [attemptId],
      cx,
    );
    if (!attempt) throw fail("答卷不存在", 404);
    if (attempt.status !== "review") throw fail("该答卷当前无需人工复核", 409);
    const [answer] = await query(
      "SELECT a.id,a.verdict,eq.points,eq.snapshot FROM answers a JOIN exam_questions eq ON eq.id=a.exam_question_id WHERE a.attempt_id=? AND a.exam_question_id=?",
      [attemptId, questionId],
      cx,
    );
    if (!answer) throw fail("题目不属于该答卷", 404);
    if (answer.verdict !== "review")
      throw fail("该题已完成判定，不能重复复核", 409);
    const sqlQuestion = isSQL(json(answer.snapshot));
    if (sqlQuestion && manualScore !== undefined)
      throw fail("SQL 编程题仍按正确或错误裁定");
    const score =
      manualScore === undefined
        ? verdict === "correct"
          ? answer.points
          : 0
        : manualScore;
    if (
      typeof score !== "number" ||
      !Number.isFinite(score) ||
      score < 0 ||
      score > answer.points ||
      Math.abs(score * 100 - Math.round(score * 100)) > 1e-6
    )
      throw fail("复核得分须在题目分值范围内，最多两位小数");
    await query(
      "UPDATE answers SET score=?,verdict=?,feedback=?,reviewed_by=?,reviewed_at=?,review_note=? WHERE id=?",
      [
        score,
        scoreVerdict(score, answer.points),
        `教师复核：${note.trim()}`,
        reviewerId,
        new Date(),
        note.trim(),
        answer.id,
      ],
      cx,
    );
    const [summary] = await query(
      "SELECT SUM(verdict='review') AS pending,SUM(score) AS score FROM answers WHERE attempt_id=?",
      [attemptId],
      cx,
    );
    const status = Number(summary.pending) ? "review" : "graded";
    await query(
      "UPDATE attempts SET status=?,score=? WHERE id=?",
      [
        status,
        Number(summary.pending) ? null : Number(summary.score || 0),
        attemptId,
      ],
      cx,
    );
    return { status };
  });
}
export async function expireAttempts() {
  await query(
    "UPDATE attempts a JOIN exams e ON e.id=a.exam_id SET a.status='queued',a.submitted_at=e.ends_at WHERE a.status='active' AND e.ends_at<=?",
    [new Date()],
  );
}
export async function recoverQueue() {
  await query("UPDATE attempts SET status='queued' WHERE status='grading'");
  await expireAttempts();
}
