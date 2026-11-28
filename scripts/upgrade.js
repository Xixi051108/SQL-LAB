import { pool } from "../server/db.js";
import { migrateJudging } from "../server/migrate.js";
try {
  await migrateJudging();
  console.log("三次 AI 评阅及人工复核字段已升级，原有成绩保留。");
} catch (e) {
  console.error("数据库升级失败：", e.code || e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
