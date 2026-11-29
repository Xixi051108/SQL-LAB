<script setup>
import { isSQL, displayAnswer } from "../../shared/questions.js";
import { ref, computed, onMounted, onUnmounted } from "vue";
import { useRoute } from "vue-router";
import {
  CheckCircle2,
  XCircle,
  Clock3,
  ArrowLeft,
  RotateCw,
} from "lucide-vue-next";
import { api, notify, labels, state, statuses, dateTime } from "../state.js";
const route = useRoute(),
  attempt = ref(null),
  error = ref("");
const reviewForms = ref({}),
  reviewing = ref(null),
  reviewError = ref("");
const verdictLabel = (value) =>
  ({
    correct: "正确",
    wrong: "错误",
    blank: "未作答",
    error: "评阅异常",
    review: "待复核",
    partial: "部分正确",
  })[value] || value;
let timer;
const total = computed(
  () => attempt.value?.questions.reduce((n, q) => n + q.points, 0) || 0,
);
const correct = computed(
  () =>
    attempt.value?.questions.filter((q) => q.verdict === "correct").length || 0,
);
async function load() {
  try {
    attempt.value = await api(`/attempts/${route.params.id}`);
    for (const q of attempt.value.questions)
      if (q.verdict === "review" && !reviewForms.value[q.id])
        reviewForms.value[q.id] = isSQL(q)
          ? { verdict: "", note: "" }
          : { score: 0, note: "" };
    error.value = "";
    if (["graded", "error", "active"].includes(attempt.value.status))
      clearInterval(timer);
  } catch (e) {
    error.value = e.message;
    clearInterval(timer);
  }
}
async function review(q) {
  reviewing.value = q.id;
  reviewError.value = "";
  try {
    await api(`/attempts/${attempt.value.id}/questions/${q.id}/review`, {
      method: "POST",
      body: reviewForms.value[q.id],
    });
    await load();
    notify("复核结果已保存");
  } catch (e) {
    reviewError.value = e.message;
  } finally {
    reviewing.value = null;
  }
}
async function retry() {
  try {
    await api(`/attempts/${attempt.value.id}/retry`, {
      method: "POST",
      body: {},
    });
    await load();
    timer = setInterval(load, 2000);
  } catch (e) {
    notify(e.message, true);
  }
}
onMounted(() => {
  load();
  timer = setInterval(load, 2000);
});
onUnmounted(() => clearInterval(timer));
</script>
<template>
  <RouterLink to="/" class="back-link"
    ><ArrowLeft :size="16" />返回工作台</RouterLink
  >
  <div v-if="error" class="form-error" role="alert">{{ error }}</div>
  <div v-else-if="!attempt" class="empty-state">正在读取答卷…</div>
  <template v-else
    ><div class="page-heading">
      <div>
        <span class="eyebrow">EXAM RESULTS</span>
        <h1>{{ attempt.title }}</h1>
        <p>考试成绩与逐题反馈。</p>
      </div>
      <span
        :class="['badge', attempt.status === 'graded' ? 'green' : 'amber']"
        >{{ statuses[attempt.status] }}</span
      >
    </div>
    <div v-if="attempt.status === 'active'" class="info-banner">
      答卷尚未提交。<RouterLink :to="'/attempt/' + attempt.id"
        >返回作答</RouterLink
      >
    </div>
    <div
      v-else-if="!['graded', 'review'].includes(attempt.status)"
      class="panel grading-state"
    >
      <Clock3 :size="30" />
      <h2>
        {{
          attempt.status === "error" ? "判题暂未完成" : "答卷已提交，正在判题"
        }}
      </h2>
      <p>
        {{
          attempt.status === "error"
            ? attempt.error_message
            : "正在完成 SQL 执行验证和三次独立 AI 评阅，结果会自动更新。"
        }}
      </p>
      <button
        v-if="attempt.status === 'error' && state.user.role === 'teacher'"
        class="button"
        @click="retry"
      >
        <RotateCw :size="16" />重新判题
      </button>
    </div>
    <template v-if="['graded', 'review'].includes(attempt.status)"
      ><section class="result-summary">
        <div class="score-block">
          <span class="eyebrow">{{
            state.user.role === "teacher" ? "EXAM SCORE" : "YOUR SCORE"
          }}</span
          ><strong
            >{{ attempt.score ?? "—" }}<small>/ {{ total }}</small></strong
          ><span>{{
            attempt.status === "review" ? "复核完成后公布总分" : "考试总分"
          }}</span>
        </div>
        <div class="result-stat">
          <strong
            >{{ correct
            }}<small>/ {{ attempt.questions.length }}</small></strong
          ><span>通过题目</span>
        </div>
        <div class="result-summary-note">
          <component
            :is="attempt.status === 'review' ? Clock3 : CheckCircle2"
            :size="24"
          />
          <h3>
            {{
              attempt.status === "review" ? "等待教师复核" : "本次考试已完成"
            }}
          </h3>
          <p v-if="attempt.status === 'review'" class="muted small">
            {{ attempt.questions.filter((q) => q.verdict === "review").length }}
            道题待复核
          </p>
        </div>
      </section>
      <section
        v-for="q in attempt.questions"
        :key="q.id"
        class="panel result-question"
      >
        <div class="result-question-heading">
          <div>
            <component
              :is="
                q.verdict === 'review'
                  ? Clock3
                  : q.verdict === 'correct'
                    ? CheckCircle2
                    : XCircle
              "
              :size="21"
              :class="
                q.verdict === 'review'
                  ? 'muted'
                  : q.verdict === 'correct'
                    ? 'success-text'
                    : 'danger-text'
              "
            />
            <h2>{{ q.position }}. {{ q.title }}</h2>
            <span class="type-tag">{{ labels[q.type] }}</span>
            <span v-if="q.verdict === 'partial'" class="badge amber"
              >部分正确</span
            >
          </div>
          <strong>{{
            q.verdict === "review" ? "待复核" : `${q.score} / ${q.points} 分`
          }}</strong>
        </div>
        <p class="problem-text">{{ q.prompt }}</p>
        <p
          :class="[
            'verdict-line',
            q.verdict === 'review'
              ? 'muted'
              : q.verdict === 'correct'
                ? 'success-text'
                : 'danger-text',
          ]"
        >
          {{ q.feedback }}
        </p>
        <div class="answer-comparison">
          <div>
            <h4>
              {{ state.user.role === "teacher" ? "学生答案" : "我的答案" }}
            </h4>
            <pre>{{ displayAnswer(q, q.sql) || "未作答" }}</pre>
          </div>
          <div>
            <h4>参考答案</h4>
            <pre>{{ displayAnswer(q, q.reference_sql, true) }}</pre>
          </div>
        </div>
        <div class="explanation">
          <strong>解题思路</strong>
          <p>{{ q.explanation }}</p>
        </div>
        <section
          v-if="q.type === 'short_answer' && q.answer_spec?.rubric"
          class="explanation"
        >
          <strong>评分点</strong>
          <p v-for="(r, i) in q.answer_spec.rubric" :key="i">
            {{ i + 1 }}. {{ r.point }}（权重 {{ r.weight }}）
          </p>
        </section>
        <section
          v-if="state.user.role === 'teacher' && q.judgement"
          class="review-evidence"
        >
          <h3>判题依据</h3>
          <p>
            <strong
              >核验依据：{{
                q.judgement.program
                  ? verdictLabel(q.judgement.program.verdict)
                  : "按评分点评阅"
              }}</strong
            >
            ·
            {{
              q.judgement.program?.feedback ||
              "简答题由三次 AI 独立判断各评分点"
            }}
          </p>
          <div class="ai-votes">
            <article
              v-for="vote in q.judgement.votes"
              :key="vote.round"
              class="ai-vote"
            >
              <div>
                <strong>AI 评阅 {{ vote.round }}</strong
                ><span
                  :class="[
                    'badge',
                    vote.verdict === 'correct'
                      ? 'green'
                      : vote.verdict === 'error'
                        ? 'amber'
                        : 'gray',
                  ]"
                  >{{ verdictLabel(vote.verdict) }}</span
                >
              </div>
              <small class="muted">{{ vote.model }}</small>
              <small v-if="vote.score !== undefined"
                >{{ vote.score }} / {{ q.points }} 分</small
              >
              <p>{{ vote.reason }}</p>
              <small v-if="vote.awarded"
                >评分项：{{
                  vote.awarded
                    .map((ok, i) => i + 1 + (ok ? " ✓" : " ✗"))
                    .join(" · ")
                }}</small
              >
            </article>
          </div>
        </section>
        <form
          v-if="state.user.role === 'teacher' && q.verdict === 'review'"
          class="review-form"
          @submit.prevent="review(q)"
        >
          <h3>人工复核</h3>
          <label v-if="isSQL(q)"
            >复核结论<select
              v-model="reviewForms[q.id].verdict"
              required
              :disabled="reviewing !== null"
            >
              <option value="" disabled>请选择</option>
              <option value="correct">判为正确（{{ q.points }} 分）</option>
              <option value="wrong">判为错误（0 分）</option>
            </select></label
          >
          <label v-if="!isSQL(q)"
            >复核得分<input
              type="number"
              v-model.number="reviewForms[q.id].score"
              min="0"
              :max="q.points"
              step="0.01"
              required
              :disabled="reviewing !== null"
          /></label>
          <label
            >复核理由<textarea
              v-model="reviewForms[q.id].note"
              required
              maxlength="2000"
              rows="3"
              :disabled="reviewing !== null"
              placeholder="说明最终判定依据"
            />
          </label>
          <p v-if="reviewError" class="form-error" role="alert">
            {{ reviewError }}
          </p>
          <button class="button primary" :disabled="reviewing !== null">
            {{ reviewing === q.id ? "保存中…" : "提交复核" }}
          </button>
        </form>
        <p v-if="q.reviewed_at" class="muted small review-audit">
          已由 {{ q.reviewer_name || "教师" }} 于
          {{ dateTime(q.reviewed_at) }} 复核
        </p>
      </section></template
    ></template
  >
</template>
