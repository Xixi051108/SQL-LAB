import { pool } from "./db.js";
import { questionTypes } from "../shared/questions.js";

export async function migrateJudging(executor = pool) {
  const [questionColumns] = await executor.query("SHOW COLUMNS FROM questions");
  if (
    !questionColumns
      .find((c) => c.Field === "type")
      .Type.includes("'short_answer'")
  )
    await executor.query(
      `ALTER TABLE questions MODIFY type ENUM(${questionTypes.map((t) => `'${t}'`).join(",")}) NOT NULL`,
    );
  if (!questionColumns.some((c) => c.Field === "answer_spec"))
    await executor.query(
      "ALTER TABLE questions ADD COLUMN answer_spec JSON NULL",
    );
  const [attempts] = await executor.query(
    "SHOW COLUMNS FROM attempts LIKE 'status'",
  );
  if (!attempts[0].Type.includes("'review'"))
    await executor.query(
      "ALTER TABLE attempts MODIFY status ENUM('active','queued','grading','review','graded','error') NOT NULL DEFAULT 'active'",
    );
  const [columns] = await executor.query("SHOW COLUMNS FROM answers");
  if (!columns.find((c) => c.Field === "verdict").Type.includes("'partial'"))
    await executor.query(
      "ALTER TABLE answers MODIFY verdict ENUM('correct','wrong','blank','error','review','partial') NULL",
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
  for (const table of ["answers", "attempts"]) {
    const [score] = await executor.query(
      `SHOW COLUMNS FROM ${table} LIKE 'score'`,
    );
    if (!score[0].Type.startsWith("decimal"))
      await executor.query(
        `ALTER TABLE ${table} MODIFY score DECIMAL(6,2) UNSIGNED NULL`,
      );
  }
}
