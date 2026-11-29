import {
  specOf,
  readParts,
  scoreCriteria,
  scoreVerdict,
} from "../shared/questions.js";
const invalid = (message) => Object.assign(new Error(message), { status: 400 });
function str(v, max = 2000) {
  if (typeof v !== "string" || !v.trim() || v.length > max)
    throw invalid("题目选项、答案或评分点无效");
  return v.trim();
}
export function validateSpec(type, input) {
  let s;
  try {
    s = typeof input === "string" ? JSON.parse(input) : input;
  } catch {
    throw invalid("题目答案规则不是有效 JSON");
  }
  if (!s || typeof s !== "object" || Array.isArray(s))
    throw invalid("请填写该题型的答案与评分规则");
  if (type === "single_choice" || type === "multiple_choice") {
    if (
      !Array.isArray(s.options) ||
      s.options.length < 2 ||
      s.options.length > 8
    )
      throw invalid("选择题须有 2–8 个选项");
    const options = s.options.map((x) => str(x));
    if (
      !Array.isArray(s.correct_options) ||
      !s.correct_options.length ||
      new Set(s.correct_options).size !== s.correct_options.length ||
      s.correct_options.some(
        (x) =>
          typeof x !== "string" ||
          x.length !== 1 ||
          x < "A" ||
          x >= String.fromCharCode(65 + options.length),
      ) ||
      (type === "single_choice" && s.correct_options.length !== 1)
    )
      throw invalid("请设置有效的正确选项，单选题只能有一个正确答案");
    return { options, correct_options: [...s.correct_options].sort() };
  }
  if (type === "fill_blank") {
    if (!Array.isArray(s.blanks) || !s.blanks.length || s.blanks.length > 20)
      throw invalid("填空题须有 1–20 个空");
    return {
      blanks: s.blanks.map((b, i) => {
        if (
          !Array.isArray(b.answers) ||
          !b.answers.length ||
          b.answers.length > 10
        )
          throw invalid("每空须填写 1–10 个可接受答案");
        return {
          label: str(b.label || `第 ${i + 1} 空`, 80),
          answers: b.answers.map((x) => str(x, 500)),
        };
      }),
    };
  }
  if (type === "short_answer") {
    if (!Array.isArray(s.rubric) || !s.rubric.length || s.rubric.length > 20)
      throw invalid("简答题须有 1–20 个评分点");
    return {
      rubric: s.rubric.map((r) => {
        if (!Number.isInteger(r.weight) || r.weight < 1 || r.weight > 100)
          throw invalid("评分点权重须为 1–100 的整数");
        return { point: str(r.point), weight: r.weight };
      }),
    };
  }
  throw invalid("题型无效");
}
export function referenceText(type, s) {
  const result =
    type === "fill_blank"
      ? s.blanks.map((b) => `${b.label}：${b.answers.join(" / ")}`).join("\n")
      : s.correct_options
          .map((k) => `${k}. ${s.options[k.charCodeAt(0) - 65]}`)
          .join("\n");
  if (result.length > 8000) throw invalid("参考答案不能超过 8000 字符");
  return result;
}
const norm = (s) =>
  s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export function objectiveGrade(q, answer, points) {
  if (q.type === "short_answer")
    return answer.trim()
      ? null
      : { score: 0, passed: false, verdict: "blank", feedback: "未作答" };
  const s = specOf(q),
    parts = readParts(answer);
  let awarded;
  if (q.type === "fill_blank")
    awarded = s.blanks.map((b, i) =>
      b.answers.some((a) => norm(a) === norm(parts[i] || "")),
    );
  else
    awarded = [
      parts.length === s.correct_options.length &&
        new Set(parts).size === parts.length &&
        parts.every((k) => s.correct_options.includes(k)),
    ];
  const score = scoreCriteria(
    points,
    awarded.map(() => 1),
    awarded,
  );
  return {
    score,
    passed: score === points,
    verdict: !answer.trim() ? "blank" : scoreVerdict(score, points),
    feedback:
      q.type === "fill_blank"
        ? `${awarded.filter(Boolean).length}/${awarded.length} 个空匹配参考答案`
        : "已核对标准选项",
    awarded,
  };
}
export function validateResponse(q, answer) {
  if (
    ["single_choice", "multiple_choice", "fill_blank"].includes(q.type) &&
    answer.trim()
  ) {
    let parts;
    try {
      parts = JSON.parse(answer);
    } catch {
      throw invalid("答案格式无效");
    }
    const s = specOf(q);
    if (
      !Array.isArray(parts) ||
      parts.some((x) => typeof x !== "string" || x.length > 500)
    )
      throw invalid("答案格式无效");
    if (q.type === "fill_blank") {
      if (parts.length !== s.blanks.length) throw invalid("填空数量不符");
    } else if (
      (q.type === "single_choice" && parts.length > 1) ||
      new Set(parts).size !== parts.length ||
      parts.some(
        (k) =>
          k.length !== 1 ||
          k < "A" ||
          k >= String.fromCharCode(65 + s.options.length),
      )
    )
      throw invalid("所选选项无效");
  }
}
