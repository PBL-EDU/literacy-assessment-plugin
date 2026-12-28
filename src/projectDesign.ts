import type {
  ActionStep,
  AssessmentSettings,
  FrameworkDefinition,
  FrameworkRef,
  StudentTargetOverride,
  TargetRef,
  TargetSource,
} from "./types";
import { chatJson } from "./ai";
import { normalizeEvidenceDesign } from "./core";

export interface ProjectDesignBrief {
  title: string;
  studentWishes: string;
  studentConcerns: string;
  constraints: string;
  teacherIntent: string;
  ageOrGrade: string;
  duration: string;
  focusDirections: string;
  materials: string;
  desiredOutcome: string;
}

export interface DesignLearnerLevel {
  frameworkId: string;
  goalId?: string;
  goalTitle: string;
  level: string;
  updatedAt: string;
}

export interface DesignLearner {
  alias: string;
  name: string;
  grade: string;
  levels: DesignLearnerLevel[];
}

export interface DesignStudentSuggestion {
  alias: string;
  student: string;
  frameworkId: string;
  goalId: string;
  currentLevel?: string;
  expectedLevel?: string;
  reason: string;
  hasData: boolean;
}

export interface DesignTarget {
  frameworkId: string;
  source?: TargetSource;
  goalId: string;
  title: string;
  path: string;
  expectedLevel?: string;
  expectedText: string;
  rationale: string;
  role: "primary" | "supplementary";
}

export interface DesignActivity {
  title: string;
  type: "课堂" | "行动" | "其他";
  date: string;
  duration: string;
  goalIds: string[];
  steps: ActionStep[];
  flow: string[];
  teacherMoves: string[];
  studentTasks: string[];
  materials: string[];
  observationFocus: string[];
  evidencePlan: string[];
  differentiation: string[];
  risks: string[];
}

export interface ProjectDesignDraft {
  title: string;
  type: "项目" | "课程" | "其他";
  source: string;
  drivingQuestion: string;
  targets: DesignTarget[];
  studentSuggestions: DesignStudentSuggestion[];
  outcomes: string;
  duration: string;
  assessmentPlan: string;
  observationPlan: string;
  evidenceTypes: string[];
  evidenceNote: string;
  activities: DesignActivity[];
  warnings: string[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === "string") return value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  return [];
}

function targetKey(target: Pick<DesignTarget, "frameworkId" | "goalId" | "source">): string {
  return `${target.source ?? "tenant"}::${target.frameworkId}::${target.goalId}`;
}

function frameworkSource(framework: FrameworkDefinition): TargetSource {
  const source = framework.source ?? "tenant";
  return source === "personal" ? "personal" : source === "team" ? "team" : "tenant";
}

export function designTargetKey(target: Pick<DesignTarget, "frameworkId" | "goalId" | "source">): string {
  return targetKey(target);
}

function targetLabel(target: DesignTarget): string {
  const expected = (target.expectedText || target.expectedLevel || "待观察（尚未设置 level）").replace(/[；;]/g, "，");
  return `${target.goalId} ${target.title}（预期成果：${expected}）`;
}

export function targetRefFromDesign(target: DesignTarget): TargetRef {
  return {
    kind: "framework",
    source: target.source ?? "tenant",
    frameworkId: target.frameworkId,
    frameworkName: "",
    frameworkVersion: "",
    goalId: target.goalId,
    path: target.path || target.title,
    title: target.title,
    expectedLevel: target.expectedLevel,
  };
}

export function frameworkCatalog(frameworks: FrameworkDefinition[]): string {
  const lines: string[] = [];
  for (const framework of frameworks) {
    if (framework.errors.length) continue;
    lines.push(
      `## ${framework.name}（framework_id=${framework.id}，source=${frameworkSource(framework)}，version=${framework.version}）`,
    );
    for (const goal of framework.goals) {
      const levels = Object.entries(goal.levels)
        .map(([key, value]) => `${key}=${value}`)
        .join("；");
      lines.push(`- ${goal.id} | ${goal.title} | 路径：${goal.path || goal.title} | ${levels}`);
    }
  }
  return lines.join("\n") || "（当前没有可用框架）";
}

function normalizeTargets(raw: unknown, frameworks: FrameworkDefinition[]): { targets: DesignTarget[]; warnings: string[] } {
  const warnings: string[] = [];
  const targets: DesignTarget[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const record = asRecord(item);
    const frameworkId = asString(record.frameworkId);
    const goalId = asString(record.goalId);
    if (!frameworkId || !goalId) {
      warnings.push(`跳过无效目标：${goalId || "缺少目标 ID"}`);
      continue;
    }
    let framework = frameworks.find((entry) => entry.id === frameworkId);
    if (!framework) {
      framework = frameworks.find((entry) => entry.goals.some((goal) => goal.id === goalId));
      if (framework) warnings.push(`框架 ID ${frameworkId} 不存在，已按目标 ${goalId} 修正为 ${framework.id}。`);
    }
    const goal = framework?.goals.find((entry) => entry.id === goalId);
    if (!framework || !goal) {
      warnings.push(`框架中找不到目标：${frameworkId}/${goalId}`);
      continue;
    }
    const expectedLevel = asString(record.expectedLevel);
    const validLevel = framework.levels.some((level) => level.key === expectedLevel) ? expectedLevel : undefined;
    if (!validLevel) warnings.push(`目标 ${goalId} 没有匹配的当前 level，目标 level 标记为待观察。`);
    targets.push({
      frameworkId,
      source: frameworkSource(framework),
      goalId,
      title: goal.title,
      path: goal.path || goal.title,
      expectedLevel: validLevel,
      expectedText: validLevel ? goal.levels[validLevel] ?? "" : "",
      rationale: asString(record.rationale),
      role: record.role === "supplementary" ? "supplementary" : "primary",
    });
  }
  if (!targets.length) warnings.push("AI 没有返回可用目标，请手动补充目标。");
  return { targets, warnings };
}

function currentLevelFor(
  learner: DesignLearner,
  target: DesignTarget,
): DesignLearnerLevel | undefined {
  return learner.levels.find(
    (level) =>
      (!level.frameworkId || level.frameworkId === target.frameworkId) &&
      (level.goalId === target.goalId ||
        level.goalTitle === target.title ||
        level.goalTitle.includes(target.title) ||
        target.title.includes(level.goalTitle)),
  );
}

function normalizeStudentSuggestions(
  raw: unknown,
  targets: DesignTarget[],
  learners: DesignLearner[],
  frameworks: FrameworkDefinition[],
): { suggestions: DesignStudentSuggestion[]; warnings: string[] } {
  const warnings: string[] = [];
  const suggestions: DesignStudentSuggestion[] = [];
  const byAlias = new Map(learners.map((learner) => [learner.alias, learner]));
  const map = asRecord(raw);
  for (const [alias, entries] of Object.entries(map)) {
    const learner = byAlias.get(alias);
    if (!learner) {
      warnings.push(`忽略未知学生标识：${alias}`);
      continue;
    }
    for (const item of Array.isArray(entries) ? entries : []) {
      const record = asRecord(item);
      const goalId = asString(record.goalId);
      const target = targets.find((entry) => entry.goalId === goalId);
      if (!target) {
        warnings.push(`${alias} 建议了不存在于项目目标中的 ${goalId}`);
        continue;
      }
      const current = currentLevelFor(learner, target);
      const expectedLevel = asString(record.expectedLevel);
      const framework = frameworks.find((entry) => entry.id === target.frameworkId);
      let valid = expectedLevel && framework?.levels.some((level) => level.key === expectedLevel)
        ? expectedLevel
        : undefined;
      if (expectedLevel && !valid) warnings.push(`${alias} ${goalId} 的 level 无效：${expectedLevel}`);
      if (valid && framework && current) {
        const currentIndex = framework.levels.findIndex((level) => level.key === current.level);
        const expectedIndex = framework.levels.findIndex((level) => level.key === valid);
        if (currentIndex >= 0 && expectedIndex > currentIndex + 1) {
          const capped = framework.levels[Math.min(currentIndex + 1, framework.levels.length - 1)]?.key;
          warnings.push(`${alias} ${goalId} 的 ${valid} 超过当前 level + 1，已调整为 ${capped || current.level}。`);
          valid = capped;
        }
      }
      suggestions.push({
        alias,
        student: learner.name,
        frameworkId: target.frameworkId,
        goalId,
        currentLevel: current?.level,
        expectedLevel: valid,
        reason: asString(record.reason),
        hasData: Boolean(current),
      });
    }
  }
  return { suggestions, warnings };
}

function normalizeDesignStepResources(raw: unknown): ActionStep["resources"] {
  const types = new Set(["图书", "视频", "学习单", "链接", "其他"]);
  const out: ActionStep["resources"] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const record = asRecord(item);
    const title = asString(record.title);
    if (!title) continue;
    const typeRaw = asString(record.type, "其他");
    const type = types.has(typeRaw) ? (typeRaw as ActionStep["resources"][number]["type"]) : "其他";
    const path = asString(record.path);
    const url = asString(record.url);
    out.push({ type, title, ...(path ? { path } : {}), ...(url ? { url } : {}) });
  }
  return out;
}

function normalizeDesignSteps(
  raw: unknown,
  activityTitle: string,
  allowedGoalIds: Set<string>,
  fallbackFlow: string[],
): ActionStep[] {
  const out: ActionStep[] = [];
  for (const [index, item] of (Array.isArray(raw) ? raw : []).entries()) {
    const record = asRecord(item);
    const content = asString(record.content ?? record.title ?? record.text);
    if (!content) continue;
    const durationRaw = Number(record.duration);
    const goalRefs = asStringArray(record.goalRefs ?? record.goals).filter((id) => allowedGoalIds.has(id));
    const evidenceDesign = normalizeEvidenceDesign(record.evidenceDesign ?? record.evidence_design);
    out.push({
      id: asString(record.id) || `S${String(index + 1).padStart(2, "0")}`,
      order: index + 1,
      content,
      ...(Number.isFinite(durationRaw) && durationRaw > 0 ? { duration: Math.round(durationRaw) } : {}),
      resources: normalizeDesignStepResources(record.resources),
      goalRefs,
      ...(goalRefs.length && evidenceDesign ? { evidenceDesign } : {}),
    });
  }
  if (out.length) return out;

  // 兼容 AI 只给 flow 的情况：至少把流程变成步骤，避免行动没有步骤。
  const flow = fallbackFlow.length ? fallbackFlow : [`完成「${activityTitle}」`];
  return flow.map((content, index) => ({
    id: `S${String(index + 1).padStart(2, "0")}`,
    order: index + 1,
    content,
    resources: [],
    goalRefs: [],
  }));
}

function normalizeActivities(raw: unknown, targets: DesignTarget[]): DesignActivity[] {
  const allowedGoalIds = new Set(targets.map((target) => target.goalId));
  const activities: DesignActivity[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const record = asRecord(item);
    const title = asString(record.title);
    if (!title) continue;
    const typeRaw = asString(record.type);
    const type = typeRaw === "行动" || typeRaw === "其他" ? typeRaw : "课堂";
    const goalIds = asStringArray(record.goalIds ?? record.goals).filter((id) => allowedGoalIds.has(id));
    const effectiveGoalIds = (goalIds.length ? goalIds : targets[0] ? [targets[0].goalId] : []).slice(0, 2);
    const steps = normalizeDesignSteps(
      record.steps ?? record.actionSteps,
      title,
      new Set(targets.map((target) => target.goalId)),
      asStringArray(record.flow),
    );
    if (!steps.length) {
      steps.push({
        id: "S01",
        order: 1,
        content: `完成「${title}」`,
        resources: asStringArray(record.materials).map((material) => ({ type: "其他", title: material })),
        goalRefs: effectiveGoalIds,
      });
    }
    activities.push({
      title,
      type,
      date: asString(record.date),
      duration: asString(record.duration),
      goalIds: effectiveGoalIds,
      steps,
      flow: asStringArray(record.flow),
      teacherMoves: asStringArray(record.teacherMoves),
      studentTasks: asStringArray(record.studentTasks),
      materials: asStringArray(record.materials),
      observationFocus: asStringArray(record.observationFocus),
      evidencePlan: asStringArray(record.evidencePlan),
      differentiation: asStringArray(record.differentiation),
      risks: asStringArray(record.risks),
    });
  }
  return activities.slice(0, 8);
}

function normalizeDraft(
  raw: unknown,
  frameworks: FrameworkDefinition[],
  brief: ProjectDesignBrief,
  learners: DesignLearner[],
): ProjectDesignDraft {
  const root = asRecord(raw);
  const project = asRecord(root.project);
  const targetResult = normalizeTargets(project.targets, frameworks);
  const studentResult = normalizeStudentSuggestions(root.studentTargets, targetResult.targets, learners, frameworks);
  const typeRaw = asString(project.type);
  const type = typeRaw === "课程" || typeRaw === "其他" ? typeRaw : "项目";
  if (learners.length === 1) {
    for (const target of targetResult.targets) {
      const suggestion = studentResult.suggestions.find((item) => item.goalId === target.goalId);
      if (!suggestion?.expectedLevel) continue;
      target.expectedLevel = suggestion.expectedLevel;
      const framework = frameworks.find((entry) => entry.id === target.frameworkId);
      const goal = framework?.goals.find((entry) => entry.id === target.goalId);
      target.expectedText = goal?.levels[suggestion.expectedLevel] || target.expectedText;
    }
  }
  const activities = normalizeActivities(root.activities, targetResult.targets);
  return {
    title: asString(project.title, brief.title || "未命名项目"),
    type,
    source: asString(project.source, brief.studentWishes || brief.teacherIntent),
    drivingQuestion: asString(project.drivingQuestion),
    targets: targetResult.targets,
    studentSuggestions: studentResult.suggestions,
    outcomes: asString(project.outcomes),
    duration: asString(project.duration),
    assessmentPlan: asString(project.assessmentPlan),
    observationPlan: asString(root.observationPlan ?? project.observationPlan),
    evidenceTypes: (() => {
      const types = asStringArray(project.evidenceTypes ?? project.evidence_types);
      return types.length ? types : ["学习单", "分享展示"];
    })(),
    evidenceNote: asString(project.evidenceNote ?? project.evidence_note)
      || "关键步骤至少一份学习单；每个项目至少一次分享/展示",
    activities: activities.length
      ? activities
      : [
          {
            title: "第一次行动",
            type: "课堂",
            date: "",
            duration: "",
            goalIds: targetResult.targets[0] ? [targetResult.targets[0].goalId] : [],
            steps: [{
              id: "S01",
              order: 1,
              content: "完成第一次行动",
              resources: [],
              goalRefs: targetResult.targets[0] ? [targetResult.targets[0].goalId] : [],
            }],
            flow: [],
            teacherMoves: [],
            studentTasks: [],
            materials: [],
            observationFocus: [],
            evidencePlan: [],
            differentiation: [],
            risks: [],
          },
        ],
    warnings: [...targetResult.warnings, ...studentResult.warnings],
  };
}

function briefText(brief: ProjectDesignBrief): string {
  return [
    `项目名称：${brief.title}`,
    `学生愿望/兴趣：${brief.studentWishes}`,
    `学生担心/不希望发生的事：${brief.studentConcerns}`,
    `现实限制（天气/家长同意/出校门等）：${brief.constraints}`,
    `教师希望：${brief.teacherIntent}`,
    `年龄/年级：${brief.ageOrGrade}`,
    `时间：${brief.duration}`,
    `希望重点关注的素养方向：${brief.focusDirections}`,
    `材料/条件：${brief.materials}`,
    `期望成果：${brief.desiredOutcome}`,
  ].join("\n");
}

function learnerText(learners: DesignLearner[]): string {
  if (!learners.length) return "（未选择具体学生；只能按年级参考，目标 level 标记为待观察。）";
  return learners
    .map((learner) => {
      const levels = learner.levels.length
        ? learner.levels
            .map(
              (level) =>
                `${level.frameworkId}/${level.goalTitle}：${level.level}${level.updatedAt ? `（更新于 ${level.updatedAt}）` : ""}`,
            )
            .join("；")
        : "无当前 level 记录";
      return `${learner.alias}（${learner.grade || "年级未填"}）：${levels}`;
    })
    .join("\n");
}

const SYSTEM_PROMPT = `你是「白日梦行动」的项目设计助手，服务一线导师。
你的任务是把行动想法转成可执行的素养项目草案。

必须遵守：
1. 先理解学生愿望和教师意图，再设计行动；
2. 使用逆向设计：目标 → 具体行为表现 → 证据 → 行动；
3. 只能使用提供的框架目标 ID 和 level，不得编造；
4. 项目目标 2–4 个主目标，1–2 个补充目标；
5. 设计 3–6 个连续行动；每个行动聚焦 1–2 个项目目标；
6. 每个行动必须有 2–6 个行动步骤（steps）；每个行动聚焦项目目标，步骤只描述学生实际做什么、关键目标和对应证据，不写冗余的教师引导、学生任务、观察点等重复字段；
   步骤字段：content（学生做什么，必填）、duration、goalRefs（从行动目标 ID 中选择，可多个）、resources（可选）、evidenceDesign（关键步骤必填）；
   关键步骤 = goalRefs 非空的步骤。关键步骤的 evidenceDesign 必须包含：
   - worksheetTitle：学习单名称
   - worksheetTask：帮助学生思维可视化的任务/核心问题（如图表、对照表、KWL、访谈记录结构等，不能只写“完成任务”）
   - sharing：分享或展示活动
   - evidence：需要收集的证据材料数组（如 ["学习单", "小组海报", "分享展示记录"]）
   非关键步骤可以省略 evidenceDesign；不要把计划中的学习单当成已经收集到的实际证据；
   资源 type 只能是：图书、视频、学习单、链接、其他。
7. 观察点必须具体可执行，不写“观察合作能力”这类空话；
8. 不评价学生，不写学生姓名、负面标签或诊断；
9. 行动要符合给定年龄、时间、材料、安全与现实限制；
   学生明确说出的担心/不希望发生的事必须被尊重，不能为了目标强行安排；
10. 项目目标 level 必须参考学生年级和提供的当前 level：
    - 有当前 level 时，通常选择当前 level + 1；
    - 已经是最高 level 时，选择保持或在更复杂情境中应用，不虚构更高 level；
    - 没有当前 level 时，按年级参考，并标记待观察；
    - 不能只按年级统一拔高；
11. 对学生目标给出匿名学生标识（S1、S2...）的建议 level 和理由；
12. 不发送或生成学生真实姓名；
13. 只输出一个 JSON 对象，不要 Markdown 代码围栏。

JSON 结构：
{
  "project": {
    "title": "",
    "type": "项目|课程|其他",
    "source": "",
    "drivingQuestion": "",
    "targets": [
      {"frameworkId": "", "goalId": "", "expectedLevel": "", "rationale": "", "role": "primary|supplementary"}
    ],
    "outcomes": "",
    "duration": "",
    "assessmentPlan": "",
    "evidenceTypes": ["学习单", "分享展示"],
    "evidenceNote": "关键步骤至少一份学习单；每个项目至少一次分享/展示"
  },
  "studentTargets": {
    "S1": [{"goalId": "", "expectedLevel": "", "reason": ""}]
  },
  "activities": [
    {
      "title": "",
      "type": "课堂|行动|其他",
      "date": "",
      "duration": "",
      "goalIds": [],
      "steps": [
        {"content": "", "duration": 15, "resources": [], "goalRefs": ["目标ID"], "evidenceDesign": {"worksheetTitle": "", "worksheetTask": "", "sharing": "", "evidence": ["学习单"]}}
      ],
      "flow": [],
      "teacherMoves": [],
      "studentTasks": [],
      "materials": [],
      "observationFocus": [],
      "evidencePlan": [],
      "differentiation": [],
      "risks": []
    }
  ],
  "observationPlan": "",
  "studentSelfAssessment": ""
}`;

function userPrompt(
  brief: ProjectDesignBrief,
  frameworks: FrameworkDefinition[],
  learners: DesignLearner[],
  current?: ProjectDesignDraft,
  instruction?: string,
): string {
  return [
    "【项目简报】",
    briefText(brief),
    "",
    "【学生当前水平（匿名）】",
    learnerText(learners),
    "",
    "【可用框架与目标】",
    frameworkCatalog(frameworks),
    current ? "\n【当前草案】\n" + JSON.stringify(current, null, 2) : "",
    instruction ? "\n【导师修改要求】\n" + instruction : "",
    "",
    "请生成完整项目草案。目标必须来自上面的框架 ID；每个行动选择 1–2 个项目目标。",
    "每个行动必须有 2–6 个行动步骤，步骤按真实活动顺序排列，含预计时长和资源。",
    "请按学生当前 level 给出 project.targets 的 expectedLevel 和 studentTargets。",
  ].join("\n");
}

export async function generateProjectDesign(
  settings: AssessmentSettings,
  frameworks: FrameworkDefinition[],
  brief: ProjectDesignBrief,
  learners: DesignLearner[] = [],
): Promise<ProjectDesignDraft> {
  const raw = await chatJson(
    settings,
    [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt(brief, frameworks, learners) },
    ],
    { temperature: 0.35, maxTokens: 8000 },
  );
  return normalizeDraft(raw, frameworks, brief, learners);
}

export async function refineProjectDesign(
  settings: AssessmentSettings,
  frameworks: FrameworkDefinition[],
  brief: ProjectDesignBrief,
  learners: DesignLearner[],
  current: ProjectDesignDraft,
  instruction: string,
): Promise<ProjectDesignDraft> {
  const raw = await chatJson(
    settings,
    [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt(brief, frameworks, learners, current, instruction) },
    ],
    { temperature: 0.3, maxTokens: 8000 },
  );
  const next = normalizeDraft(raw, frameworks, brief, learners);
  next.warnings = [...current.warnings, ...next.warnings];
  return next;
}

export function designTargetsRefs(targets: DesignTarget[]): FrameworkRef[] {
  const refs: FrameworkRef[] = [];
  for (const target of targets) {
    if (refs.some((ref) => ref.id === target.frameworkId && ref.source === target.source)) continue;
    refs.push({
      id: target.frameworkId,
      role: refs.length ? "supplementary" : "primary",
      source: target.source,
    });
  }
  return refs;
}

export function designGoalText(targets: DesignTarget[], goalIds: string[]): string {
  const selected = new Set(goalIds);
  return targets
    .filter((target) => selected.has(target.goalId))
    .map((target) => targetLabel(target))
    .join("\n");
}

export function designStudentOverrides(draft: ProjectDesignDraft): Record<string, StudentTargetOverride[]> {
  const result: Record<string, StudentTargetOverride[]> = {};
  for (const suggestion of draft.studentSuggestions) {
    if (!suggestion.expectedLevel) continue;
    const target = draft.targets.find((item) => item.goalId === suggestion.goalId);
    if (!target) continue;
    const key = targetKey(target);
    const row: StudentTargetOverride = {
      targetKey: key,
      expectedLevel: suggestion.expectedLevel,
      reason: suggestion.reason,
    };
    (result[suggestion.student] ||= []).push(row);
  }
  return result;
}
