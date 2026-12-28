/**
 * 纯逻辑单元测试（不启动 Obsidian）。
 * 运行：node test/run.cjs
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "literacy-assessment-test-"));
process.on("exit", () => {
  try {
    fs.rmSync(outDir, { recursive: true, force: true });
  } catch {
    /* 临时目录清理失败不影响测试结果 */
  }
});

for (const file of ["types.ts", "core.ts", "targets.ts", "plan.ts", "prompt.ts", "report.ts", "http.ts", "ocr.ts", "asr.ts", "artifactLinksCore.ts", "participants.ts"]) {
  const source = fs.readFileSync(path.join(root, "src", file), "utf8");
  const out = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2018,
      esModuleInterop: true,
      moduleResolution: ts.ModuleResolutionKind.NodeJs,
    },
  }).outputText;
  fs.writeFileSync(path.join(outDir, file.replace(/\.ts$/, ".js")), out);
}

const core = require(path.join(outDir, "core.js"));
const prompt = require(path.join(outDir, "prompt.js"));
const targets = require(path.join(outDir, "targets.js"));
const plan = require(path.join(outDir, "plan.js"));
const report = require(path.join(outDir, "report.js"));
const ocr = require(path.join(outDir, "ocr.js"));
const asr = require(path.join(outDir, "asr.js"));
const artifactLinks = require(path.join(outDir, "artifactLinksCore.js"));
const participants = require(path.join(outDir, "participants.js"));

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  FAIL ${name}`);
    console.log(`       ${error && error.message}`);
  }
}

function expect(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label || "值"} 不匹配\n  实际: ${a}\n  期望: ${b}`);
}

function ok(value, label) {
  if (!value) throw new Error(label || "断言失败");
}

/* ---------------- 路径与分类 ---------------- */

test("sanitizeName 去掉非法字符并保留中文", () => {
  const name = core.sanitizeName('a/b:c*d?"e<f>g|h#i^j[k]');
  ok(!/[\\/:*?"<>|#^[\]]/.test(name), `仍含非法字符: ${name}`);
  expect(core.sanitizeName("  "), "未命名");
  expect(core.sanitizeName("职业探索课"), "职业探索课");
});

test("activityNotePath 用行动名称作为文件名", () => {
  expect(core.activityNotePath("白日梦行动/01_系列/项目/行动/2026-11-06_调研", "社区调研"), "白日梦行动/01_系列/项目/行动/2026-11-06_调研/社区调研.md");
  expect(core.activityNotePath("白日梦行动/01_系列/项目/行动/2026-11-06_调研"), "白日梦行动/01_系列/项目/行动/2026-11-06_调研/行动.md");
});

test("行动报告标题和文件名包含项目 · 行动", () => {
  const meta = core.normalizeActivityMeta(
    { title: "社区小店调研", series: "社区小店调研项目" },
    "2026-11-06_社区小店调研",
  );
  expect(core.activityReportTitle(meta), "行动成长报告（社区小店调研项目 · 社区小店调研）");
  expect(core.activityReportFileName(meta), "行动成长报告（社区小店调研项目 · 社区小店调研）.md");
});

test("renderOverviewReport R1 版式", () => {
  const overview = core.normalizeOverviewAssessment(
    {
      overview: "项目整体稳步推进。",
      highlights: ["两位同学开始主动承担角色。"],
      goal_progress: [{ goal: "协作", level: "L5", evidence_summary: "多次分工", trend: "进步" }],
      students: [
        { student: "张三", summary: "从等待分工到主动协调。", highlights: ["主动协调"], evidence: [] },
      ],
      suggestions: ["继续做真实项目"],
      missing_evidence: ["缺家庭场景"],
      evidence_photos: ["白日梦行动/素材/a.jpg"],
    },
    "project_overview",
    "社区小店调研项目",
    "2026 秋",
    "test-model",
    ["张三"],
    2,
  );
  const md = report.renderOverviewReport(overview);
  ok(md.includes("# 项目总报告（社区小店调研项目）"), "缺项目总报告标题");
  ok(md.includes("> [!summary]"), "缺摘要 callout");
  ok(md.includes("## 四、同学成长"), "缺同学成长");
  ok(md.includes("![[白日梦行动/素材/a.jpg]]"), "缺证据照片");
});

test("seriesRoots 同时支持 01_项目 与旧 01_系列", () => {
  expect(core.seriesRoots({ dataRoot: "白日梦行动" }), [
    "白日梦行动/01_项目课程",
    "白日梦行动/01_项目",
    "白日梦行动/01_系列",
  ]);
});

test("activityFolderName 用 No.XX 前缀", () => {
  expect(core.actionNo(1), "No.01");
  expect(core.actionNo(10), "No.10");
  expect(core.activityFolderName(1, "社区小店调研"), "No.01_社区小店调研");
});

test("classifyFile 分类", () => {
  expect(core.classifyFile("a.m4a"), "audio");
  expect(core.classifyFile("a.MP4"), "video");
  expect(core.classifyFile("a.JPG"), "image");
  expect(core.classifyFile("a.md"), "text");
  expect(core.classifyFile("a.pdf"), "document");
  expect(core.classifyFile("a.zip"), "other");
});

test("formatTimestamp", () => {
  expect(core.formatTimestamp(0), "00:00:00");
  expect(core.formatTimestamp(750), "00:12:30");
  expect(core.formatTimestamp(3661), "01:01:01");
});

/* ---------------- 解析 ---------------- */

test("extractJson 支持代码围栏与嵌套", () => {
  expect(core.extractJson('```json\n{"a":1}\n```'), { a: 1 });
  expect(core.extractJson('说明：{"a":{"b":2},"c":"}"} 完毕'), { a: { b: 2 }, c: "}" });
  expect(core.extractJson("完全不是 JSON"), null);
});

test("splitFrontmatter", () => {
  const parsed = core.splitFrontmatter("---\ntitle: 测试\n---\n\n正文");
  expect(parsed.frontmatter, "title: 测试");
  expect(parsed.body.replace(/\r/g, ""), "\n正文");
});

test("parseParticipants / parseGoals", () => {
  expect(core.parseParticipants("张三、李四\n王五, 张三"), ["张三", "李四", "王五"]);
  expect(core.parseGoals("1. 能说出价值\n2. 能完成分工；能复盘"), ["能说出价值", "能完成分工", "能复盘"]);
});

/* ---------------- 上下文预算 ---------------- */

test("buildContext 按优先级并截断", () => {
  const blocks = [
    { label: "低优先", text: "L".repeat(100), priority: 9 },
    { label: "高优先", text: "H".repeat(100), priority: 1 },
  ];
  const built = core.buildContext(blocks, 150);
  ok(built.text.indexOf("高优先") < built.text.indexOf("低优先"), "高优先应排在前面");
  ok(built.text.length <= 150, `上下文超限: ${built.text.length}`);
  ok(built.truncated, "应有截断标记");
  ok(built.text.includes("中间省略"), "应包含省略标记");
});

/* ---------------- 归一化 ---------------- */

test("normalizeActivityAssessment 补齐参与者并限制置信度", () => {
  const meta = {
    action_id: "act_1",
    title: "测试活动",
    type: "课堂",
    date: "2026-11-06",
    mentor: "李老师",
    participants: ["张三", "李四"],
    goals: ["能完成分工"],
    framework: "",
    status: "收集中",
  };
  const raw = {
    overview: "整体",
    goal_analysis: [{ goal: "能完成分工", coverage: "部分", comment: "有证据" }],
    students: [
      {
        student: "张三",
        summary: "具体表现",
        evidence: [
          {
            goal: "能完成分工",
            dimension: "CCD.3",
            level: "l4",
            quote: "我来做记录",
            source: "转写/a.md @ 00:01:00",
            confidence: 2,
            origin: "推断",
          },
        ],
      },
    ],
  };
  const normalized = core.normalizeActivityAssessment(raw, meta, "test-model");
  expect(normalized.students.length, 2);
  const zhang = normalized.students.find((s) => s.student === "张三");
  ok(zhang, "应有张三");
  expect(zhang.evidence.length, 1);
  expect(zhang.evidence[0].level, "L4");
  expect(zhang.evidence[0].confidence, 1);
  expect(zhang.evidence[0].origin, "推断");
  const li = normalized.students.find((s) => s.student === "李四");
  ok(li, "应补齐李四");
  expect(li.evidence.length, 0);
  ok(li.missing_evidence.length > 0, "李四应有待补证据");
});

test("normalizeActivityMeta 支持时间与系列字段", () => {
  const meta = core.normalizeActivityMeta(
    {
      title: "第二次课",
      type: "课程",
      date: "2026-11-06",
      start_time: "10:00",
      end_time: "11:30",
      series: "社区小店项目",
      sequence: 2,
      groups: ["A组"],
      getnote_ids: ["note_1"],
    },
    "2026-11-06_第二次课",
  );
  expect(meta.type, "课程");
  expect(meta.start_time, "10:00");
  expect(meta.series, "社区小店项目");
  expect(meta.sequence, 2);
  expect(meta.groups, ["A组"]);
  expect(meta.getnote_ids, ["note_1"]);
  ok(meta.series_id.startsWith("series_"), "应生成 series_id");
});

test("matchNoteToActions 按时间与学员命中", () => {
  const action = core.normalizeActivityMeta(
    {
      title: "社区小店调研",
      type: "课堂",
      date: "2026-11-06",
      start_time: "10:00",
      end_time: "11:30",
      participants: ["张三", "李四"],
      goals: ["能说出小店为谁提供了什么价值"],
    },
    "2026-11-06_社区小店调研",
  );
  const matches = core.matchNoteToActions(
    {
      title: "社区小店调研 课堂录音",
      transcript: "张三说这家店帮邻居省时间，李四问店主为什么不去超市。",
      createdAt: "2026-11-06T10:15:00",
      durationSec: 3600,
    },
    [action],
    { windowHours: 6 },
  );
  expect(matches.length, 1);
  ok(matches[0].score >= 6, `匹配分数过低: ${matches[0].score}`);
  ok(core.decideActionMatch(matches).confident, "应判定为可靠匹配");
});

test("matchNoteToActions 按系列名部分命中", () => {
  const action = core.normalizeActivityMeta(
    {
      title: "青少年概念图项目 设计讨论",
      type: "课堂",
      date: "2026-11-07",
      series: "青少年概念图项目",
      participants: ["沈达"],
      goals: [],
    },
    "2026-11-07_青少年概念图项目 设计讨论",
  );
  const matches = core.matchNoteToActions(
    {
      title: "概念图项目商讨--沈达＆石头1",
      transcript: "沈达和石头讨论概念图项目的设计。",
      createdAt: "2026-11-03T19:41:56",
      durationSec: 1800,
    },
    [action],
    { windowHours: 6 },
  );
  expect(matches.length, 1);
  ok(matches[0].score >= 6, `系列名部分命中分数过低: ${matches[0].score}`);
  ok(matches[0].reasons.some((reason) => reason.includes("系列名")), "应记录系列名命中");
});

test("groupActionsBySeries 按系列分组", () => {
  const a = core.normalizeActivityMeta({ title: "第一次", date: "2026-11-01", series: "项目A" }, "a");
  const b = core.normalizeActivityMeta({ title: "第二次", date: "2026-11-02", series: "项目A" }, "b");
  const c = core.normalizeActivityMeta({ title: "独立", date: "2026-11-03" }, "c");
  const groups = core.groupActionsBySeries([a, b, c]);
  expect(groups.length, 1);
  expect(groups[0].name, "项目A");
  expect(groups[0].actions.length, 2);
});

test("normalizeSeriesMeta / normalizeGroupMeta", () => {
  const series = core.normalizeSeriesMeta(
    { title: "项目A", series_type: "课程", goals: ["目标1"], mentor: "李老师" },
    "项目A",
  );
  expect(series.title, "项目A");
  expect(series.type, "课程");
  expect(series.goals, ["目标1"]);
  const group = core.normalizeGroupMeta(
    { name: "A组", members: ["张三", "李四"], series: "项目A" },
    "A组",
  );
  expect(group.name, "A组");
  expect(group.members, ["张三", "李四"]);
  ok(group.group_id.startsWith("group_"), "应生成 group_id");
});

test("renderActivityReport 带证据照片", () => {
  const assessment = sampleAssessment();
  assessment.students[0].evidence[0].photo = "白日梦行动/素材/课堂.jpg";
  assessment.evidence_photos = ["白日梦行动/素材/课堂.jpg"];
  const md = report.renderActivityReport(assessment);
  ok(md.includes("![[白日梦行动/素材/课堂.jpg]]"), "缺证据照片嵌入");
  ok(md.includes("## 附：证据照片"), "缺照片附件区");
});

test("normalizeStageAssessment", () => {
  const stage = core.normalizeStageAssessment(
    {
      overview: "阶段",
      goal_progress: [{ goal: "CCD.3", level: "L5", evidence_summary: "多次协作", trend: "进步" }],
      evidence: [{ quote: "我来协调", source: "活动A @ 00:02:00", confidence: 1.5 }],
      strengths: ["主动协调"],
    },
    "张三",
    "2026 秋",
    "test-model",
  );
  expect(stage.student, "张三");
  expect(stage.goal_progress[0].level, "L5");
  expect(stage.evidence[0].confidence, 1);
});

/* ---------------- 报告渲染 ---------------- */

function sampleAssessment() {
  return core.normalizeActivityAssessment(
    {
      overview: "孩子们完成了小店调研。",
      goal_analysis: [{ goal: "能说出价值", coverage: "部分", comment: "两名同学说出了受益者" }],
      students: [
        {
          student: "张三",
          summary: "主动承担记录。",
          evidence: [
            {
              goal: "能说出价值",
              dimension: "CCD.1",
              level: "L3",
              quote: "这家店帮邻居修东西",
              source: "转写/课堂.m4a.md @ 00:05:00",
              confidence: 0.8,
              origin: "原文",
            },
          ],
          strengths: ["能举具体例子"],
          next_steps: ["下一次让他采访一位顾客"],
          missing_evidence: ["还缺他自己的复盘"],
        },
      ],
      mentor_suggestions: ["下次提前分组"],
      missing_evidence: ["缺学习单照片"],
    },
    {
      action_id: "act_1",
      title: "社区小店调研",
      type: "课堂",
      date: "2026-11-06",
      mentor: "李老师",
      participants: ["张三"],
      goals: ["能说出价值"],
      framework: "",
      status: "收集中",
    },
    "test-model",
  );
}

test("renderActivityReport 包含关键区块与证据", () => {
  const md = report.renderActivityReport(sampleAssessment());
  ok(md.includes("# 行动成长报告（社区小店调研）"), "缺标题");
  ok(md.includes("## 一、行动概览"), "缺概览");
  ok(md.includes("## 三、同学观察"), "缺学员观察");
  ok(md.includes("这家店帮邻居修东西"), "缺证据引文");
  ok(md.includes("00:05:00"), "缺时间戳");
  ok(md.includes("没有证据的地方写「未观察到」") || md.includes("未观察到"), "缺免责声明");
  ok(md.includes("type: activity-report"), "缺 frontmatter");
});

test("renderStageReport 包含目标进展", () => {
  const stage = core.normalizeStageAssessment(
    {
      overview: "阶段概述",
      goal_progress: [{ goal: "CCD.3", level: "L5", evidence_summary: "多次协作", trend: "进步" }],
      evidence: [{ quote: "我来协调", source: "活动A @ 00:02:00", confidence: 1 }],
      strengths: ["主动协调"],
      suggestions: ["继续做项目"],
      missing_evidence: ["缺家庭场景"],
    },
    "张三",
    "2026 秋",
    "test-model",
  );
  const md = report.renderStageReport(stage);
  ok(md.includes("# 阶段性成长报告（2026 秋 · 张三）"), "缺标题");
  ok(md.includes("## 二、素养目标进展"), "缺目标进展");
  ok(md.includes("CCD.3"), "缺目标");
  ok(md.includes("进步"), "缺趋势");
});

test("renderStageReport 支持项目报告标题", () => {
  const stage = core.normalizeStageAssessment(
    {
      overview: "系列概述",
      goal_progress: [{ goal: "CCD.3", level: "L5", evidence_summary: "多次协作", trend: "进步" }],
    },
    "张三",
    "社区小店项目",
    "test-model",
  );
  stage.report_kind = "series";
  stage.report_title = "项目成长报告";
  const md = report.renderStageReport(stage);
  ok(md.includes("# 项目成长报告（社区小店项目 · 张三）"), "缺项目标题");
  ok(md.includes("**项目**：社区小店项目"), "缺项目标签");
});

/* ---------------- 提示词 ---------------- */

test("buildActivityMessages 包含目标、参与者与 JSON 要求", () => {
  const messages = prompt.buildActivityMessages({
    meta: {
      action_id: "act_1",
      title: "测试活动",
      type: "课堂",
      date: "2026-11-06",
      mentor: "李老师",
      participants: ["张三"],
      goals: ["能完成分工"],
      framework: "",
      status: "收集中",
    },
    framework: "CCD.3 与他人协作",
    context: "--- 来源：观察/a.md ---\n张三主动分工。",
    contextTruncated: false,
    photos: ["白日梦行动/素材/课堂.jpg"],
  });
  const all = messages.map((m) => m.content).join("\n");
  ok(all.includes("能完成分工"), "缺目标");
  ok(all.includes("张三"), "缺参与者");
  ok(all.includes("JSON"), "缺 JSON 要求");
  ok(all.includes("未观察到"), "缺未观察到规则");
  ok(all.includes("白日梦行动/素材/课堂.jpg"), "缺可用照片列表");
  ok(all.includes("photo"), "缺 photo 字段");
});

test("buildStageMessages 包含阶段与活动", () => {
  const messages = prompt.buildStageMessages({
    student: "张三",
    period: "2026 秋",
    framework: "CCD.3",
    context: "活动A 证据",
    activityTitles: ["活动A（2026-11-01）"],
  });
  const all = messages.map((m) => m.content).join("\n");
  ok(all.includes("张三"), "缺学员");
  ok(all.includes("2026 秋"), "缺阶段");
  ok(all.includes("活动A"), "缺活动");
});

/* ---------------- v0.4.0 评估审核 ---------------- */

test("normalizeLevel 支持自定义 level，不再硬编码 L1-L7", () => {
  expect(core.normalizeLevel("A"), "A");
  expect(core.normalizeLevel("L5"), "L5");
  expect(core.normalizeLevel("3"), "3");
  expect(core.normalizeLevel("初阶"), "初阶");
  expect(core.normalizeLevel("未判断"), "未判断");
  expect(core.normalizeLevel("L1-L7"), "未判断");
});

test("normalizeFrameworkRefs 解析主/补充框架", () => {
  expect(core.normalizeFrameworkRefs([
    { id: "a", role: "primary" },
    { id: "b", role: "supplementary" },
  ]), [
    { id: "a", role: "primary" },
    { id: "b", role: "supplementary" },
  ]);
});

test("normalizeActivityAssessment 保留质量摘要与 level 建议", () => {
  const meta = core.normalizeActivityMeta({ title: "活动A", participants: ["张三"] }, "a");
  const a = core.normalizeActivityAssessment({
    overview: "ok",
    quality_summary: { source_count: 2, goal_count: 1, gaps: ["缺观察"] },
    level_proposals: [{
      student: "张三", framework_id: "f1", framework_name: "框架", goal: "CCD.3", goal_title: "协作",
      current_level: "L3", proposed_level: "L4", confidence: 0.8, met: "true", evidence_refs: ["x"],
      reason: "两次观察", context_note: "课堂",
    }],
    teaching_feedback: { leading: ["多给提示"], evidence_collection: ["补观察"], next_observation: ["看协作"] },
  }, meta, "test-model");
  expect(a.quality_summary.source_count, 2);
  expect(a.level_proposals[0].proposed_level, "L4");
  expect(a.teaching_feedback.leading[0], "多给提示");
});

test("renderActivityReport 写入审核状态与框架", () => {
  const meta = core.normalizeActivityMeta({ title: "活动A", participants: ["张三"] }, "a");
  const a = core.normalizeActivityAssessment({ overview: "ok", students: [] }, meta, "test-model");
  a.framework_refs = [{ id: "f1", role: "primary" }];
  a.framework_versions = ["f1@1"];
  const md = report.renderActivityReport(a);
  ok(md.includes("review_status: \"pending_review\""), "缺审核状态");
  ok(md.includes("framework_refs:"), "缺框架");
  ok(md.includes("framework_versions:"), "缺框架版本");
});

test("normalizeActivityMeta 读取结构化目标", () => {
  const meta = core.normalizeActivityMeta({
    title: "目标测试",
    participants: ["张三"],
    targets: [{ frameworkId: "f1", frameworkName: "框架", frameworkVersion: "1", goalId: "g1", path: "一级/二级", title: "目标" }],
  }, "a");
  expect(meta.targets.length, 1);
  expect(meta.targets[0].goalId, "g1");
  expect(meta.targets[0].path, "一级/二级");
});

test("renderActivityReport 写入结构化目标", () => {
  const meta = core.normalizeActivityMeta({ title: "目标测试", participants: ["张三"] }, "a");
  const a = core.normalizeActivityAssessment({ overview: "ok", students: [] }, meta, "test-model");
  a.targets = [{ frameworkId: "f1", frameworkName: "框架", frameworkVersion: "1", goalId: "g1", path: "一级/二级", title: "目标" }];
  const md = report.renderActivityReport(a);
  ok(md.includes("targets:"), "缺 targets");
  ok(md.includes("path: \"一级/二级\""), "缺目标路径");
});

test("标准计划 Markdown 解析框架目标和自定义目标", () => {
  const source = `---
type: literacy-action-plan
plan_id: plan-demo
title: 测试行动
project: 测试项目
mentor: 林老师
date: 2026-11-28
---

## 目标

| 类型 | 来源 | 框架ID | 目标ID | 目标 | 路径 | 期望level |
| --- | --- | --- | --- | --- | --- | --- |
| framework | team | fw-team | G-1 | 目标一 | 一级/目标一 | L2 |
| custom |  |  |  | 完成访谈 |  | 完成一次访谈 |
`;
  const parsed = plan.parsePlanMarkdown(source);
  expect(parsed.kind, "action");
  expect(parsed.planId, "plan-demo");
  expect(parsed.targets.length, 2);
  expect(parsed.targets[0].source, "team");
  expect(parsed.targets[0].expectedLevel, "L2");
  expect(parsed.targets[1].kind, "custom");
  expect(parsed.errors, []);
});

test("目标支持期望 level、来源和自定义目标", () => {
  const parsed = core.normalizeTargets([
    { kind: "framework", source: "team", frameworkId: "fw", goalId: "g1", path: "一级/目标", title: "目标", expectedLevel: "L2" },
    { kind: "custom", id: "custom-1", title: "完成访谈", expectedLevelText: "完成一次" },
  ]);
  expect(parsed.length, 2);
  expect(parsed[0].source, "team");
  expect(parsed[0].expectedLevel, "L2");
  expect(parsed[1].kind, "custom");
  expect(parsed[1].title, "完成访谈");
});

test("target YAML 写出来源和期望 level", () => {
  const yaml = targets.targetYamlLines({ kind: "framework", source: "tenant", frameworkId: "f", frameworkName: "框架", frameworkVersion: "1", goalId: "g", path: "一级/目标", title: "目标", expectedLevel: "L3" });
  ok(yaml.join("\n").includes("expectedLevel: L3"));
  ok(yaml.join("\n").includes("source: tenant"));
});

/* ---------------- DeepSeek 官方接口 ---------------- */

test("ocrEndpoint 支持 /tools/ocr 拼接", () => {
  expect(ocr.ocrEndpoint({ ocrBaseUrl: "https://api.deepseek.com/v1" }), "https://api.deepseek.com/v1/tools/ocr");
  expect(ocr.ocrEndpoint({ ocrBaseUrl: "https://api.deepseek.com/v1/tools/ocr" }), "https://api.deepseek.com/v1/tools/ocr");
});

test("parseOcrResponse 保留分页并去掉引用标签", () => {
  const result = ocr.parseOcrResponse(JSON.stringify({
    page_count: 2,
    pages: [
      { index: 0, text: "<｜ref｜>标题<｜/ref｜><｜box｜>[[1,2,3,4]]<｜/box｜>第一页", finish_reason: "stop" },
      { index: 1, text: "第二页", finish_reason: "length" },
    ],
  }), "text_recognition");
  expect(result.pageCount, 2);
  expect(result.pages[0].text, "标题第一页");
  ok(result.text.includes("## 第 1 页"), "缺少页标题");
  ok(result.text.includes("可能不完整"), "缺少截断提示");
});

test("deepseekAsrEndpoint 与结果解析", () => {
  expect(asr.deepseekAsrEndpoint({ asrBaseUrl: "https://api.deepseek.com/v1" }), "https://api.deepseek.com/v1/tools/asr");
  const result = asr.parseDeepSeekAsrResult(Buffer.from(JSON.stringify({ text: "你好", duration_ms: 3200 })));
  expect(result.text, "你好");
  expect(result.duration, 3.2);
  expect(result.model, "deepseek-asr");
  expect(result.segments, []);
});

/* ---------------- 行动步骤 ---------------- */

test("normalizeActionSteps keeps order, duration, resources and optional goals", () => {
  const steps = core.normalizeActionSteps([
    {
      id: "S02",
      order: 2,
      content: "讨论",
      duration: "15",
      goalRefs: ["CCD.3"],
      resources: [{ type: "学习单", title: "记录单", path: "素材/a.pdf" }],
      teacherMoves: ["追问"],
      studentTasks: ["记录事实"],
      observationFocus: ["能说明原因"],
      evidencePlan: ["访谈记录"],
    },
    {
      id: "S01",
      order: 1,
      content: "导入",
      duration: 10,
      resources: [{ type: "未知类型", title: "视频", url: "https://example.com/a" }],
    },
    { id: "S03", order: 3, content: "   " },
  ]);
  expect(steps.length, 2);
  expect(steps[0].id, "S01");
  expect(steps[0].order, 1);
  expect(steps[0].content, "导入");
  expect(steps[0].duration, 10);
  expect(steps[0].resources[0].type, "其他");
  expect(steps[0].resources[0].url, "https://example.com/a");
  expect(steps[1].goalRefs, ["CCD.3"]);
  expect(steps[1].resources[0].path, "素材/a.pdf");
  expect(steps[1].teacherMoves, ["追问"]);
  expect(steps[1].studentTasks, ["记录事实"]);
  expect(steps[1].observationFocus, ["能说明原因"]);
  expect(steps[1].evidencePlan, ["访谈记录"]);
});

test("normalizeActivityMeta parses steps frontmatter", () => {
  const meta = core.normalizeActivityMeta(
    {
      title: "步骤测试",
      steps: [
        { id: "S01", order: 1, content: "共读", duration: 20, goalRefs: ["SDU.1"] },
      ],
    },
    "2026-12-09_步骤测试",
  );
  expect(meta.steps.length, 1);
  expect(meta.steps[0].content, "共读");
  expect(meta.steps[0].goalRefs, ["SDU.1"]);
  expect(meta.steps_status, "ready");

  const legacy = core.normalizeActivityMeta({ title: "legacy action" }, "2026-12-09_legacy");
  expect(legacy.steps.length, 0);
  expect(legacy.steps_status, "needs_review");
});

/* ---------------- 素材关联 ---------------- */

test("artifact link paths and store normalize", () => {
  expect(artifactLinks.relativeArtifactPath("01_项目/行动", "01_项目/行动/素材/a.jpg"), "素材/a.jpg");
  const store = artifactLinks.normalizeArtifactLinkStore({
    version: 1,
    links: {
      "素材/a.jpg": { stepId: "S01", relatedStepIds: ["S02", "S02", "S01"] },
      "素材/b.pdf": { relatedStepIds: ["S03"] },
    },
  });
  expect(store.links["素材/a.jpg"].stepId, "S01");
  expect(store.links["素材/a.jpg"].relatedStepIds, ["S02"]);
  expect(store.links["素材/b.pdf"].stepId, undefined);
});

test("artifact links apply to artifacts and filter suggestions", () => {
  const store = { version: 1, links: { "素材/a.jpg": { stepId: "S01", relatedStepIds: ["S02"] } } };
  const artifacts = artifactLinks.applyArtifactLinks(
    [{ path: "01_项目/行动/素材/a.jpg", relativePath: "素材/a.jpg", name: "a.jpg", stem: "a", kind: "image", size: 1, mtime: 0, hasTranscript: false, hasDescription: false }],
    store,
  );
  expect(artifacts[0].stepId, "S01");
  expect(artifacts[0].relatedStepIds, ["S02"]);

  const suggestions = artifactLinks.normalizeSuggestedLinks(
    { links: [
      { artifact: "素材/a.jpg", stepId: "S01", relatedStepIds: ["S02"], confidence: 2, reason: "ok" },
      { artifact: "素材/missing.jpg", stepId: "S01" },
      { artifact: "素材/b.pdf", stepId: "S99" },
    ] },
    ["素材/a.jpg", "素材/b.pdf"],
    ["S01", "S02"],
  );
  expect(suggestions.length, 1);
  expect(suggestions[0].confidence, 1);
  expect(suggestions[0].relatedStepIds, ["S02"]);
});

/* ---------------- 结果 ---------------- */

test("inferParticipantsFromText 从姓名栏识别已知学生", () => {
  const text = "学习单标题为“桌游 DNA 解密”，上方“姓名”栏手写了四个名字（可辨认出“韩梓萱”“黄铭晗”“吕若曦”等，最后一个名字部分字迹不清）。设计小组填为“stand out”。";
  expect(participants.inferParticipantsFromText(text, ["韩梓萱", "黄铭晗", "王一"]), ["韩梓萱", "黄铭晗"]);
  expect(participants.inferParticipantsFromText("画面中没有出现学生姓名。", ["韩梓萱"]), []);
  expect(participants.inferParticipantsFromText("韩梓萱完成了作品。", ["韩梓萱"]), []);
});

test("normalizeActionSteps 保留学习单与证据设计", () => {
  const steps = core.normalizeActionSteps([
    {
      id: "S01",
      content: "小组完成桌游规则转化单",
      duration: 20,
      goalRefs: ["CCD.1"],
      evidenceDesign: {
        worksheetTitle: "桌游规则转化单",
        worksheetTask: "用原规则→新规则对照表迁移一个机制",
        sharing: "小组海报展示",
        evidence: ["学习单", "小组海报"],
      },
    },
    { id: "S02", content: "整理材料" },
  ]);
  expect(steps.length, 2);
  expect(steps[0].evidenceDesign.worksheetTitle, "桌游规则转化单");
  expect(steps[0].evidenceDesign.sharing, "小组海报展示");
  expect(steps[0].evidenceDesign.evidence, ["学习单", "小组海报"]);
  expect(steps[1].evidenceDesign, undefined);
});

test("normalizeSeriesMeta 保留项目评估证据规划", () => {
  const meta = core.normalizeSeriesMeta(
    {
      series_id: "s1",
      title: "桌游设计",
      evidence_types: ["学习单", "分享展示"],
      evidence_note: "关键步骤至少一份学习单",
    },
    "01_项目课程/桌游设计",
  );
  expect(meta.evidence_types, ["学习单", "分享展示"]);
  expect(meta.evidence_note, "关键步骤至少一份学习单");
});

console.log("");
console.log(`通过 ${passed} 项，失败 ${failures.length} 项。`);
if (failures.length) {
  process.exitCode = 1;
}
