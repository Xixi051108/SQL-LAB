import { pool } from "./db.js";

export async function migrateJudging(executor = pool) {
  const [attempts] = await executor.query(
    "SHOW COLUMNS FROM attempts LIKE 'status'",
  );
  if (!attempts[0].Type.includes("'review'"))
    await executor.query(
      "ALTER TABLE attempts MODIFY status ENUM('active','queued','grading','review','graded','error') NOT NULL DEFAULT 'active'",
    );
  const [columns] = await executor.query("SHOW COLUMNS FROM answers");
  if (!columns.find((c) => c.Field === "verdict").Type.includes("'review'"))
    await executor.query(
      "ALTER TABLE answers MODIFY verdict ENUM('correct','wrong','blank','error','review') NULL",
    );
  for (const [name, definition] of Object.entries({
    judgement: "JSON NULL",
    reviewed_by: "BIGINT UNSIGNED NULL",
    reviewed_at: "DATETIME(3) NULL",
    review_note: "TEXT NULL",
  }))
    if (!columns.some((c) => c.Field === name))
      await executor.query(
        `ALTER TABLE answers ADD COLUMN ${name} ${definition}`,
      );
  const [keys] = await executor.query(
    "SELECT CONSTRAINT_NAME FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='answers' AND CONSTRAINT_NAME='fk_answer_reviewer'",
  );
  if (!keys.length)
    await executor.query(
      "ALTER TABLE answers ADD CONSTRAINT fk_answer_reviewer FOREIGN KEY(reviewed_by) REFERENCES users(id) ON DELETE SET NULL",
    );
}
