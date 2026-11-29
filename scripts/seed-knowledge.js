import { knowledgeQuestions } from "../server/knowledge-fixtures.js";
import { query, pool } from "../server/db.js";
import { validateSpec, referenceText } from "../server/question-types.js";
import { migrateJudging } from "../server/migrate.js";
try {
  await migrateJudging();
  const [teacher] = await query(
    "SELECT id FROM users WHERE role='teacher' ORDER BY id LIMIT 1",
  );
  if (!teacher) throw new Error("请先初始化教师账号");
  for (const q of knowledgeQuestions) {
    const s = validateSpec(q.type, q.answer_spec);
    const [exists] = await query(
      "SELECT id FROM questions WHERE title=? AND type=?",
      [q.title, q.type],
    );
    if (!exists)
      await query(
        "INSERT INTO questions(title,type,prompt,reference_sql,explanation,target_table,ordered,status,created_by,answer_spec) VALUES(?,?,?,?,?,'students',FALSE,'approved',?,?)",
        [
          q.title,
          q.type,
          q.prompt,
          q.type === "short_answer"
            ? q.reference_sql
            : referenceText(q.type, s),
          q.explanation,
          teacher.id,
          JSON.stringify(s),
        ],
      );
  }
  console.log("四种知识题样例已初始化，原题库保留。");
} finally {
  await pool.end();
}
