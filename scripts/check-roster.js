import mysql from "mysql2/promise";
import fs from "node:fs";
import assert from "node:assert/strict";
import { config } from "../server/config.js";
import { migrateRoster } from "../server/roster.js";
import { migrateJudging } from "../server/migrate.js";
const database = "sql_exam_check_" + Date.now();
const cx = await mysql.createConnection({ ...config.db, database: undefined });
try {
  await cx.query(
    `CREATE DATABASE ${mysql.escapeId(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
  );
  await cx.query(`USE ${mysql.escapeId(database)}`);
  const schema = fs.readFileSync("db/schema.sql", "utf8");
  for (const statement of schema
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await cx.query(statement);
  await migrateRoster(cx);
  assert.equal(
    (await cx.query("SELECT COUNT(*) AS n FROM roster"))[0][0].n,
    10,
  );
  // 在本次独立临时库中恢复旧 users 结构，验证升级不改变主键与历史关联。
  await cx.query("ALTER TABLE users DROP FOREIGN KEY fk_user_roster");
  await cx.query(
    "INSERT INTO users(id,username,name,password_hash,role) VALUES(11,'teacher','旧教师','unchanged-hash','teacher'),(12,'student','旧学生','unchanged-hash','student')",
  );
  await cx.query(
    "INSERT INTO questions(title,type,prompt,reference_sql,explanation,target_table,created_by) VALUES('迁移检查','select','题干','SELECT id FROM students','解析','students',11)",
  );
  await migrateRoster(cx);
  const [rows] = await cx.query(
    "SELECT id,username,name,password_hash FROM users ORDER BY id",
  );
  assert.deepEqual(rows, [
    {
      id: 11,
      username: "T2026001",
      name: "陈明",
      password_hash: "unchanged-hash",
    },
    {
      id: 12,
      username: "2026001001",
      name: "王宁",
      password_hash: "unchanged-hash",
    },
  ]);
  assert.equal(
    (await cx.query("SELECT created_by FROM questions"))[0][0].created_by,
    11,
  );
  await assert.rejects(
    cx.query(
      "INSERT INTO users(username,name,password_hash,role) VALUES('UNKNOWN','未知','hash','student')",
    ),
    (e) => e.code === "ER_NO_REFERENCED_ROW_2",
  );
  await migrateRoster(cx);
  assert.equal(
    (await cx.query("SELECT COUNT(*) AS n FROM roster"))[0][0].n,
    10,
  );
  await cx.query(
    "INSERT INTO exams(id,title,starts_at,ends_at,status,created_by) VALUES(27,'升级检查',NOW(),DATE_ADD(NOW(),INTERVAL 1 HOUR),'published',11)",
  );
  await cx.query(
    "INSERT INTO exam_questions(id,exam_id,question_id,position,points,snapshot) VALUES(37,27,1,1,10,'{}')",
  );
  await cx.query(
    "INSERT INTO attempts(id,exam_id,user_id,status,started_at,score) VALUES(47,27,12,'graded',NOW(),10)",
  );
  await cx.query(
    "INSERT INTO answers(id,attempt_id,exam_question_id,sql_text,saved_at,score,verdict) VALUES(57,47,37,'SELECT id FROM students',NOW(),10,'correct')",
  );
  await cx.query("ALTER TABLE answers DROP FOREIGN KEY fk_answer_reviewer");
  await cx.query(
    "ALTER TABLE answers DROP COLUMN judgement,DROP COLUMN reviewed_by,DROP COLUMN reviewed_at,DROP COLUMN review_note",
  );
  await cx.query(
    "ALTER TABLE attempts MODIFY status ENUM('active','queued','grading','graded','error') NOT NULL DEFAULT 'active'",
  );
  await cx.query(
    "ALTER TABLE answers MODIFY verdict ENUM('correct','wrong','blank','error') NULL",
  );
  await migrateJudging(cx);
  await migrateJudging(cx);
  assert.deepEqual(
    (await cx.query("SELECT status,score FROM attempts WHERE id=47"))[0],
    [{ status: "graded", score: 10 }],
  );
  assert.deepEqual(
    (
      await cx.query(
        "SELECT sql_text,score,verdict,judgement FROM answers WHERE id=57",
      )
    )[0],
    [
      {
        sql_text: "SELECT id FROM students",
        score: 10,
        verdict: "correct",
        judgement: null,
      },
    ],
  );
  console.log(
    "独立临时库验证通过：新建七张业务表、10 人名册、旧账号迁移、密码及题目关联保留、外键拒绝未知学工号；旧版判题字段可重复升级，历史答案及成绩保留。",
  );
} finally {
  if (!/^sql_exam_check_\d+$/.test(database)) throw new Error("临时库名称无效");
  await cx.query(`DROP DATABASE ${mysql.escapeId(database)}`);
  await cx.end();
}
