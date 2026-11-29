import { formatSQL } from "./sql.js";
export const sqlTypes = [
  "select",
  "insert",
  "update",
  "delete",
  "create_table",
  "alter_table",
  "drop_table",
];
export const knowledgeTypes = [
  "single_choice",
  "multiple_choice",
  "fill_blank",
  "short_answer",
];
export const questionTypes = [...sqlTypes, ...knowledgeTypes];
export const isSQL = (q) =>
  sqlTypes.includes(typeof q === "string" ? q : q?.type);
export const specOf = (q) =>
  typeof q.answer_spec === "string"
    ? JSON.parse(q.answer_spec)
    : q.answer_spec || {};
export function readParts(value) {
  try {
    const p = JSON.parse(value);
    return Array.isArray(p) && p.every((x) => typeof x === "string") ? p : [];
  } catch {
    return [];
  }
}
export function scoreCriteria(points, weights, awarded) {
  const sum = weights.reduce((n, w) => n + w, 0);
  return (
    Math.round(
      (points *
        100 *
        weights.reduce((n, w, i) => n + (awarded[i] ? w : 0), 0)) /
        sum,
    ) / 100
  );
}
export const scoreVerdict = (score, points) =>
  score === points ? "correct" : score > 0 ? "partial" : "wrong";
export function criterionWeights(q) {
  const s = specOf(q);
  return q.type === "fill_blank"
    ? s.blanks.map(() => 1)
    : q.type === "short_answer"
      ? s.rubric.map((r) => r.weight)
      : [1];
}
export function displayAnswer(q, value, reference = false) {
  if (isSQL(q)) return formatSQL(value);
  if (reference) return value || "";
  if (q.type === "short_answer") return value || "未作答";
  const parts = readParts(value),
    s = specOf(q);
  if (q.type === "fill_blank")
    return s.blanks
      .map((b, i) => `${b.label}：${parts[i] || "未填写"}`)
      .join("\n");
  return (
    parts
      .map((k) => `${k}. ${s.options?.[k.charCodeAt(0) - 65] || ""}`)
      .join("\n") || "未作答"
  );
}
