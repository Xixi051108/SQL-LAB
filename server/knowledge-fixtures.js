export const knowledgeQuestions = [
  {
    type: "single_choice",
    title: "主键约束判断",
    prompt: "关系表中的主键应满足哪项要求？请选择一个正确答案。",
    answer_spec: {
      options: [
        "唯一且非空",
        "允许重复但非空",
        "必须为字符串",
        "只能由两列组成",
      ],
      correct_options: ["A"],
    },
    explanation: "主键用于唯一标识记录，值不能重复，也不能为 NULL。",
  },
  {
    type: "multiple_choice",
    title: "识别 SQL 聚合函数",
    prompt: "下列哪些是 SQL 聚合函数？请选择全部正确选项。",
    answer_spec: {
      options: ["COUNT", "WHERE", "SUM", "ORDER BY"],
      correct_options: ["A", "C"],
    },
    explanation: "COUNT 统计数量，SUM 计算总和；WHERE 和 ORDER BY 是查询子句。",
  },
  {
    type: "fill_blank",
    title: "查询关键字填空",
    prompt:
      "填写 SQL 关键字：第 1 空，用于在分组前筛选行的子句是____；第 2 空，用于将记录按指定列分组的子句是____。",
    answer_spec: {
      blanks: [
        { label: "第 1 空", answers: ["WHERE"] },
        { label: "第 2 空", answers: ["GROUP BY"] },
      ],
    },
    explanation: "WHERE 在分组前筛选行；GROUP BY 定义分组。每个空独立计分。",
  },
  {
    type: "short_answer",
    title: "事务的原子性与持久性",
    prompt: "分别解释数据库事务的原子性和持久性。",
    reference_sql:
      "原子性：一个事务的操作要么全部完成，要么全部不执行，失败时回滚。\n持久性：事务提交后，其结果应被永久保存，即使系统发生故障也不丢失。",
    answer_spec: {
      rubric: [
        {
          point: "解释原子性：事务中的操作要么全部成功，要么全部失败并回滚",
          weight: 1,
        },
        {
          point: "解释持久性：事务提交后结果永久保存，系统故障后仍能保留",
          weight: 1,
        },
      ],
    },
    explanation: "两个评分点权重相同，分别检查原子性与持久性是否解释正确。",
  },
];
