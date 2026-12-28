import { App, Modal, Notice } from "obsidian";
import type {
  ActionStep,
  AssessmentSettings,
  FrameworkDefinition,
  NewActivityInput,
  NewSeriesInput,
} from "./types";
import { todayISO } from "./core";
import type { StepResource, StepResourceType } from "./types";
import { readProfile } from "./profile";
import { createActivity, createSeries, openFile, readText, syncAllRelations, writeText } from "./vault";
import {
  designGoalText,
  designStudentOverrides,
  designTargetKey,
  designTargetsRefs,
  generateProjectDesign,
  refineProjectDesign,
  targetRefFromDesign,
  type DesignActivity,
  type DesignLearner,
  type DesignTarget,
  type ProjectDesignBrief,
  type ProjectDesignDraft,
} from "./projectDesign";

type ProjectType = "项目" | "课程" | "其他";
type ActivityType = "课堂" | "行动" | "其他";

function lines(value: string): string[] {
  return value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
}

function lineText(value: string[]): string {
  return value.join("\n");
}

const STEP_TYPES: StepResourceType[] = ["图书", "视频", "学习单", "链接", "其他"];

function designResourceLines(step: ActionStep): string {
  return step.resources
    .map((resource) => [resource.type, resource.title, resource.path || resource.url || ""].filter(Boolean).join(" | "))
    .join("\n");
}

function parseDesignResourceLines(text: string): StepResource[] {
  const out: StepResource[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split("|").map((part) => part.trim());
    const first = parts[0] || "";
    const second = parts[1] || "";
    const third = parts[2] || "";
    const known = STEP_TYPES.includes(first as StepResourceType);
    const type = known ? (first as StepResourceType) : "其他";
    const title = known ? second : first;
    if (!title) continue;
    const location = known ? third : second;
    const resource: StepResource = { type, title };
    if (location) {
      if (/^https?:\/\//i.test(location)) resource.url = location;
      else resource.path = location;
    }
    out.push(resource);
  }
  return out;
}

function newDesignStep(index: number): ActionStep {
  return {
    id: `S${String(index + 1).padStart(2, "0")}`,
    order: index + 1,
    content: "",
    resources: [],
    goalRefs: [],
  };
}

function targetText(target: DesignTarget): string {
  const level = target.expectedLevel ? `${target.expectedLevel} · ` : "";
  const expected = target.expectedText || "待观察（尚未设置 level）";
  return `${target.goalId} ${target.title}（${level}${expected}）`;
}

export class ProjectDesignModal extends Modal {
  private brief: ProjectDesignBrief;
  private draft: ProjectDesignDraft | null = null;
  private selectedTargetKeys = new Set<string>();
  private selectedStudents = new Set<string>();
  private learners: DesignLearner[] = [];
  private draftEl: HTMLElement | null = null;
  private busy = false;
  private briefEl: HTMLElement | null = null;
  private readonly onManual: () => void;
  private readonly onCreated: () => void;

  constructor(
    app: App,
    private readonly settings: AssessmentSettings,
    private readonly frameworks: FrameworkDefinition[],
    private readonly students: string[],
    private readonly defaultMentor: string,
    onManual: () => void,
    onCreated: () => void,
  ) {
    super(app);
    this.onManual = onManual;
    this.onCreated = onCreated;
    this.brief = {
      title: "",
      studentWishes: "",
      studentConcerns: "",
      constraints: "",
      teacherIntent: "",
      ageOrGrade: "",
      duration: "",
      focusDirections: "",
      materials: "",
      desiredOutcome: "",
    };
  }

  onOpen(): void {
    this.modalEl.addClass("la-design-modal");
    this.titleEl.setText("AI 设计项目");
    this.contentEl.empty();
    this.contentEl.createEl("p", {
      cls: "la-design-intro",
      text: "AI 是可选助手。你可以先写简报，让 AI 生成项目和行动草案，再逐项修改；也可以直接手动新建项目。",
    });
    this.briefEl = this.contentEl.createDiv({ cls: "la-design-brief" });
    this.renderBrief();
    this.draftEl = this.contentEl.createDiv({ cls: "la-design-draft" });
    this.renderDraft();
  }

  private renderBrief(): void {
    if (!this.briefEl) return;
    this.briefEl.empty();
    this.briefEl.createEl("h3", { text: "项目简报" });
    const fields: Array<[keyof ProjectDesignBrief, string, string]> = [
      ["title", "项目名称", "例如：社区小店里的职业"],
      ["studentWishes", "学生愿望/兴趣", "学生最近想做什么、关心什么"],
      ["studentConcerns", "学生担心/不希望发生的事", "可选；写学生原话，不做心理判断"],
      ["constraints", "现实限制", "可选；天气、家长同意、能否出校门、场地等"],
      ["teacherIntent", "教师希望", "你希望学生经历什么、发展什么"],
      ["ageOrGrade", "年龄/年级", "例如：五年级"],
      ["duration", "时间安排", "例如：4 周，每周 1 次，每次 90 分钟"],
      ["focusDirections", "希望重点关注的素养方向", "可不填；AI 会从框架中推荐"],
      ["materials", "材料/场地/条件", "例如：校内、手机、访谈记录本"],
      ["desiredOutcome", "期望成果", "例如：一次社区职业地图展览"],
    ];
    for (const [key, label, placeholder] of fields) {
      const row = this.briefEl.createDiv({ cls: "la-design-field" });
      row.createEl("label", { text: label });
      if (key === "title" || key === "ageOrGrade" || key === "duration") {
        const input = row.createEl("input", { type: "text", placeholder });
        input.value = this.brief[key];
        input.oninput = () => { this.brief[key] = input.value; };
      } else {
        const area = row.createEl("textarea", { placeholder });
        area.rows = key === "studentWishes" || key === "teacherIntent" ? 3 : 2;
        area.value = this.brief[key];
        area.oninput = () => { this.brief[key] = area.value; };
      }
    }
    const learnerBox = this.briefEl.createDiv({ cls: "la-design-learners" });
    learnerBox.createEl("h3", { text: "参考学生（可选）" });
    learnerBox.createEl("p", {
      cls: "la-design-note",
      text: "选择后，AI 会使用匿名学生编号和成长报告中的当前 level 推荐目标 level；不会发送学生姓名。",
    });
    if (this.students.length) {
      for (const student of this.students) {
        const label = learnerBox.createEl("label", { cls: "la-design-target" });
        const checkbox = label.createEl("input", { type: "checkbox" });
        checkbox.onchange = () => {
          if (checkbox.checked) this.selectedStudents.add(student);
          else this.selectedStudents.delete(student);
        };
        label.createSpan({ text: student });
      }
    } else {
      learnerBox.createEl("p", { cls: "la-design-note", text: "当前还没有学生记录；将只按年级参考生成。" });
    }

    const actions = this.briefEl.createDiv({ cls: "la-design-actions" });
    const generate = actions.createEl("button", { cls: "mod-cta", text: "AI 生成项目草案" });
    generate.onclick = () => void this.generate();
    const manual = actions.createEl("button", { text: "手动新建项目" });
    manual.onclick = () => {
      this.close();
      this.onManual();
    };
    actions.createEl("span", {
      cls: "la-design-note",
      text: "生成后可以继续和 AI 对话修改。AI 不会直接写文件，确认后才创建。",
    });
  }

  private async generate(): Promise<void> {
    if (this.busy) return;
    if (!this.brief.title.trim() && !this.brief.studentWishes.trim() && !this.brief.teacherIntent.trim()) {
      new Notice("至少填写项目名称、学生愿望或教师希望。");
      return;
    }
    this.busy = true;
    const notice = new Notice("AI 正在设计项目，请稍候……", 0);
    try {
      this.learners = await this.loadLearners();
      const draft = await generateProjectDesign(this.settings, this.frameworks, this.brief, this.learners);
      this.draft = draft;
      this.selectedTargetKeys = new Set(draft.targets.map((target) => designTargetKey(target)));
      this.renderDraft();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 10000);
    } finally {
      notice.hide();
      this.busy = false;
    }
  }

  private async loadLearners(): Promise<DesignLearner[]> {
    const learners: DesignLearner[] = [];
    let index = 0;
    for (const student of this.students) {
      if (!this.selectedStudents.has(student)) continue;
      const profile = await readProfile(this.app, this.settings, student);
      learners.push({
        alias: `S${index + 1}`,
        name: student,
        grade: this.brief.ageOrGrade,
        levels: profile.levels.map((level) => ({
          frameworkId: level.frameworkId,
          goalTitle: level.goal,
          level: level.level,
          updatedAt: level.updatedAt,
        })),
      });
      index += 1;
    }
    return learners;
  }

  private renderDraft(): void {
    if (!this.draftEl) return;
    this.draftEl.empty();
    if (!this.draft) return;
    const draft = this.draft;
    this.draftEl.createEl("h3", { text: "项目草案" });
    if (draft.warnings.length) {
      const warning = this.draftEl.createDiv({ cls: "la-design-warning" });
      warning.setText(draft.warnings.join("；"));
    }

    const project = this.draftEl.createDiv({ cls: "la-design-project" });
    const titleRow = project.createDiv({ cls: "la-design-field" });
    titleRow.createEl("label", { text: "项目名称" });
    const title = titleRow.createEl("input", { type: "text" });
    title.value = draft.title;
    title.oninput = () => { draft.title = title.value; };

    const meta = project.createDiv({ cls: "la-design-grid" });
    const typeRow = meta.createDiv({ cls: "la-design-field" });
    typeRow.createEl("label", { text: "项目类型" });
    const type = typeRow.createEl("select");
    for (const value of ["项目", "课程", "其他"] as ProjectType[]) type.createEl("option", { value, text: value });
    type.value = draft.type;
    type.onchange = () => { draft.type = type.value as ProjectType; };

    const durationRow = meta.createDiv({ cls: "la-design-field" });
    durationRow.createEl("label", { text: "时间安排" });
    const duration = durationRow.createEl("input", { type: "text" });
    duration.value = draft.duration;
    duration.placeholder = "例如：4 周，每周 1 次";
    duration.oninput = () => { draft.duration = duration.value; };

    const drivingRow = project.createDiv({ cls: "la-design-field" });
    drivingRow.createEl("label", { text: "驱动性问题" });
    const driving = drivingRow.createEl("textarea");
    driving.rows = 2;
    driving.value = draft.drivingQuestion;
    driving.oninput = () => { draft.drivingQuestion = driving.value; };

    const outcomesRow = project.createDiv({ cls: "la-design-field" });
    outcomesRow.createEl("label", { text: "项目成果" });
    const outcomes = outcomesRow.createEl("textarea");
    outcomes.rows = 2;
    outcomes.value = draft.outcomes;
    outcomes.oninput = () => { draft.outcomes = outcomes.value; };

    const evidenceBox = project.createDiv({ cls: "la-design-field" });
    evidenceBox.createEl("label", { text: "评估证据规划" });
    const evidenceTypesRow = evidenceBox.createDiv({ cls: "la-evidence-types" });
    const evidenceTypes = ["学习单", "作品", "分享展示", "观察记录"];
    draft.evidenceTypes ??= ["学习单", "分享展示"];
    for (const type of evidenceTypes) {
      const label = evidenceTypesRow.createEl("label", { cls: "la-evidence-type" });
      const checkbox = label.createEl("input", { type: "checkbox" });
      checkbox.checked = draft.evidenceTypes.includes(type);
      checkbox.onchange = () => {
        if (checkbox.checked) {
          if (!draft.evidenceTypes.includes(type)) draft.evidenceTypes.push(type);
        } else {
          draft.evidenceTypes = draft.evidenceTypes.filter((item) => item !== type);
        }
      };
      label.createSpan({ text: type });
    }
    const evidenceNote = evidenceBox.createEl("textarea");
    evidenceNote.rows = 2;
    evidenceNote.placeholder = "例如：每个关键步骤至少一份学习单；每个项目至少一次分享/展示";
    evidenceNote.value = draft.evidenceNote;
    evidenceNote.oninput = () => { draft.evidenceNote = evidenceNote.value; };

    this.draftEl.createEl("h3", { text: "项目目标" });
    const targets = this.draftEl.createDiv({ cls: "la-design-targets" });
    if (!draft.targets.length) {
      targets.createEl("p", { cls: "la-design-warning", text: "AI 没有返回有效目标。请先补充框架目标，或手动新建项目。" });
    }
    for (const target of draft.targets) {
      const key = designTargetKey(target);
      const label = targets.createEl("label", { cls: "la-design-target" });
      const checkbox = label.createEl("input", { type: "checkbox" });
      checkbox.checked = this.selectedTargetKeys.has(key);
      checkbox.onchange = () => {
        if (checkbox.checked) this.selectedTargetKeys.add(key);
        else this.selectedTargetKeys.delete(key);
        this.renderDraft();
      };
      label.createSpan({ text: targetText(target) });
      if (target.rationale) label.createEl("span", { cls: "la-design-rationale", text: target.rationale });
      for (const suggestion of draft.studentSuggestions.filter((item) => item.goalId === target.goalId)) {
        label.createDiv({
          cls: "la-design-student-level",
          text: `${suggestion.student}：${suggestion.hasData ? `当前 ${suggestion.currentLevel}` : "暂无当前 level"} → ${suggestion.expectedLevel || "待观察"}${suggestion.reason ? `（${suggestion.reason}）` : ""}`,
        });
      }
    }

    this.draftEl.createEl("h3", { text: `行动序列（${draft.activities.length}）` });
    const activities = this.draftEl.createDiv({ cls: "la-design-activities" });
    draft.activities.forEach((activity, index) => this.renderActivity(activities, activity, index));

    const add = this.draftEl.createEl("button", { text: "+ 添加行动" });
    add.onclick = () => {
      draft.activities.push({
        title: "新行动",
        type: "课堂",
        date: "",
        duration: "",
        goalIds: [],
        steps: [newDesignStep(0)],
        flow: [],
        teacherMoves: [],
        studentTasks: [],
        materials: [],
        observationFocus: [],
        evidencePlan: [],
        differentiation: [],
        risks: [],
      });
      this.renderDraft();
    };

    this.draftEl.createEl("h3", { text: "让 AI 修改" });
    const chat = this.draftEl.createDiv({ cls: "la-design-chat" });
    const instruction = chat.createEl("textarea");
    instruction.rows = 2;
    instruction.placeholder = "例如：第二次行动太难了，减少访谈任务；增加一次学生自主选择。";
    const send = chat.createEl("button", { text: "让 AI 修改草案" });
    send.onclick = () => void this.refine(instruction.value);

    const footer = this.draftEl.createDiv({ cls: "la-design-actions" });
    const create = footer.createEl("button", { cls: "mod-cta", text: "确认并创建项目" });
    create.onclick = () => void this.create();
    const cancel = footer.createEl("button", { text: "取消" });
    cancel.onclick = () => this.close();
  }

  private renderActivity(container: HTMLElement, activity: DesignActivity, index: number): void {
    const card = container.createDiv({ cls: "la-design-card" });
    const header = card.createDiv({ cls: "la-design-card-head" });
    header.createEl("strong", { text: `行动 ${index + 1}` });
    const remove = header.createEl("button", { text: "删除" });
    remove.onclick = () => {
      this.draft!.activities.splice(index, 1);
      this.renderDraft();
    };
    const up = header.createEl("button", { text: "上移" });
    up.disabled = index === 0;
    up.onclick = () => {
      const items = this.draft!.activities;
      [items[index - 1], items[index]] = [items[index], items[index - 1]];
      this.renderDraft();
    };
    const down = header.createEl("button", { text: "下移" });
    down.disabled = index === this.draft!.activities.length - 1;
    down.onclick = () => {
      const items = this.draft!.activities;
      [items[index + 1], items[index]] = [items[index], items[index + 1]];
      this.renderDraft();
    };

    const grid = card.createDiv({ cls: "la-design-grid" });
    const titleRow = grid.createDiv({ cls: "la-design-field" });
    titleRow.createEl("label", { text: "行动名称" });
    const title = titleRow.createEl("input", { type: "text" });
    title.value = activity.title;
    title.oninput = () => { activity.title = title.value; };

    const typeRow = grid.createDiv({ cls: "la-design-field" });
    typeRow.createEl("label", { text: "类型" });
    const type = typeRow.createEl("select");
    for (const value of ["课堂", "行动", "其他"] as ActivityType[]) type.createEl("option", { value, text: value });
    type.value = activity.type;
    type.onchange = () => { activity.type = type.value as ActivityType; };

    const dateRow = grid.createDiv({ cls: "la-design-field" });
    dateRow.createEl("label", { text: "计划日期" });
    const date = dateRow.createEl("input", { type: "date" });
    date.value = activity.date;
    date.oninput = () => { activity.date = date.value; };

    const durationRow = grid.createDiv({ cls: "la-design-field" });
    durationRow.createEl("label", { text: "时长" });
    const duration = durationRow.createEl("input", { type: "text" });
    duration.value = activity.duration;
    duration.oninput = () => { activity.duration = duration.value; };

    const goalBox = card.createDiv({ cls: "la-design-goals" });
    goalBox.createDiv({ cls: "la-design-label", text: `行动目标（从项目目标中选择，1–2 个；已选 ${activity.goalIds.length} 个）` });
    for (const target of this.draft!.targets) {
      if (!this.selectedTargetKeys.has(designTargetKey(target))) continue;
      const label = goalBox.createEl("label", { cls: "la-design-target" });
      const checkbox = label.createEl("input", { type: "checkbox" });
      checkbox.checked = activity.goalIds.includes(target.goalId);
      checkbox.onchange = () => {
        if (checkbox.checked) {
          if (activity.goalIds.length >= 2) {
            checkbox.checked = false;
            new Notice("每个行动最多聚焦 2 个目标。");
            return;
          }
          activity.goalIds.push(target.goalId);
        } else {
          activity.goalIds = activity.goalIds.filter((id) => id !== target.goalId);
        }
      };
      label.createSpan({ text: `${target.goalId} ${target.title}` });
    }

    this.renderActivitySteps(card, activity);
    this.renderListField(card, "材料建议", activity.materials, "所需材料");
    this.renderListField(card, "差异化支持", activity.differentiation, "对不同学生的支持");
    this.renderListField(card, "风险与替代", activity.risks, "可能的问题和替代方案");
  }

  private renderActivitySteps(container: HTMLElement, activity: DesignActivity): void {
    const box = container.createDiv({ cls: "la-design-steps" });
    box.createDiv({ cls: "la-design-label", text: `行动步骤（${activity.steps.length}）` });
    const lineList = (text: string): string[] => text.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);

    activity.steps.forEach((step, index) => {
      const row = box.createDiv({ cls: "la-design-step" });
      const head = row.createDiv({ cls: "la-design-step-head" });
      head.createSpan({ text: `步骤 ${index + 1}` });
      const remove = head.createEl("button", { cls: "la-btn la-btn-small", text: "删除" });
      remove.onclick = () => {
        if (activity.steps.length <= 1) {
          new Notice("每个行动至少保留一个步骤。");
          return;
        }
        activity.steps.splice(index, 1);
        activity.steps.forEach((item, i) => {
          item.order = i + 1;
        });
        this.renderDraft();
      };

      const contentRow = row.createDiv({ cls: "la-design-field" });
      contentRow.createEl("label", { text: "步骤内容（学生做什么）" });
      const content = contentRow.createEl("textarea");
      content.rows = 2;
      content.value = step.content;
      content.oninput = () => { step.content = content.value; };

      const grid = row.createDiv({ cls: "la-design-grid" });
      const durationRow = grid.createDiv({ cls: "la-design-field" });
      durationRow.createEl("label", { text: "预计时长（分钟）" });
      const duration = durationRow.createEl("input", { type: "number" });
      duration.min = "0";
      duration.value = step.duration ? String(step.duration) : "";
      duration.oninput = () => {
        const value = Number(duration.value);
        if (Number.isFinite(value) && value > 0) step.duration = Math.round(value);
        else delete step.duration;
      };
      const goalRow = grid.createDiv({ cls: "la-design-field" });
      goalRow.createEl("label", { text: "关联发展目标（可选）" });
      const goal = goalRow.createEl("input", { type: "text" });
      goal.placeholder = "CCD.3, SDU.1";
      goal.value = step.goalRefs.join(", ");

      const evidenceHint = row.createDiv({
        cls: "la-design-note",
        text: "关联发展目标后成为关键步骤，请补充学习单与证据设计。",
      });
      const evidenceBox = row.createDiv({ cls: "la-design-step-evidence" });
      const syncEvidence = (): void => {
        const isKey = step.goalRefs.length > 0;
        evidenceBox.style.display = isKey ? "" : "none";
        evidenceHint.style.display = isKey ? "none" : "";
      };
      goal.oninput = () => {
        step.goalRefs = goal.value.split(/[，,、;；\n]/).map((item) => item.trim()).filter(Boolean);
        syncEvidence();
      };

      const ensureDesign = (): NonNullable<ActionStep["evidenceDesign"]> => {
        step.evidenceDesign ??= {};
        return step.evidenceDesign;
      };
      evidenceBox.createEl("strong", { text: "学习单与证据（关键步骤）" });
      const worksheetTitleRow = evidenceBox.createDiv({ cls: "la-design-field" });
      worksheetTitleRow.createEl("label", { text: "学习单名称" });
      const worksheetTitle = worksheetTitleRow.createEl("input", { type: "text" });
      worksheetTitle.placeholder = "例如：桌游规则转化单";
      worksheetTitle.value = step.evidenceDesign?.worksheetTitle ?? "";
      worksheetTitle.oninput = () => { ensureDesign().worksheetTitle = worksheetTitle.value; };
      const worksheetTaskRow = evidenceBox.createDiv({ cls: "la-design-field" });
      worksheetTaskRow.createEl("label", { text: "思维可视化任务 / 核心问题" });
      const worksheetTask = worksheetTaskRow.createEl("textarea");
      worksheetTask.rows = 2;
      worksheetTask.placeholder = "例如：用“原规则 → 新规则”对照表，把一个游戏机制迁移到京西稻桌游";
      worksheetTask.value = step.evidenceDesign?.worksheetTask ?? "";
      worksheetTask.oninput = () => { ensureDesign().worksheetTask = worksheetTask.value; };
      const sharingRow = evidenceBox.createDiv({ cls: "la-design-field" });
      sharingRow.createEl("label", { text: "分享 / 展示方式" });
      const sharing = sharingRow.createEl("input", { type: "text" });
      sharing.placeholder = "例如：小组海报展示，其他组提出一个修改建议";
      sharing.value = step.evidenceDesign?.sharing ?? "";
      sharing.oninput = () => { ensureDesign().sharing = sharing.value; };
      const evidenceRow = evidenceBox.createDiv({ cls: "la-design-field" });
      evidenceRow.createEl("label", { text: "需要收集的证据材料（每行一条）" });
      const evidence = evidenceRow.createEl("textarea");
      evidence.rows = 2;
      evidence.placeholder = "学习单\n小组海报\n分享展示记录";
      evidence.value = (step.evidenceDesign?.evidence ?? []).join("\n");
      evidence.oninput = () => { ensureDesign().evidence = lineList(evidence.value); };
      const cueRow = evidenceBox.createDiv({ cls: "la-design-field" });
      cueRow.createEl("label", { text: "观察线索（可选）" });
      const cue = cueRow.createEl("textarea");
      cue.rows = 2;
      cue.placeholder = "只写本步骤特有的观察线索；通用标准来自目标量规";
      cue.value = (step.evidenceDesign?.observationCues ?? []).join("\n");
      cue.oninput = () => { ensureDesign().observationCues = lineList(cue.value); };
      syncEvidence();

      const more = row.createEl("details", { cls: "la-step-more" });
      more.createEl("summary", { text: "更多教学细节（可选）" });
      const resourceRow = more.createDiv({ cls: "la-design-field" });
      resourceRow.createEl("label", { text: "资源（输入材料）" });
      const resources = resourceRow.createEl("textarea");
      resources.rows = 2;
      resources.placeholder = "图书 | 《XXX》 | 素材/XXX.pdf";
      resources.value = designResourceLines(step);
      resources.oninput = () => { step.resources = parseDesignResourceLines(resources.value); };
      const supportRow = more.createDiv({ cls: "la-design-field" });
      supportRow.createEl("label", { text: "教师支持（可选）" });
      const support = supportRow.createEl("textarea");
      support.rows = 2;
      support.placeholder = "只写关键支架和关键提问，不重复步骤内容";
      support.value = (step.teacherMoves ?? []).join("\n");
      support.oninput = () => { step.teacherMoves = lineList(support.value); };
    });
    const add = box.createEl("button", { text: "+ 添加步骤" });
    add.onclick = () => {
      activity.steps.push(newDesignStep(activity.steps.length));
      this.renderDraft();
    };
  }

  private renderListField(
    container: HTMLElement,
    label: string,
    values: string[],
    placeholder: string,
  ): void {
    const row = container.createDiv({ cls: "la-design-field" });
    row.createEl("label", { text: label });
    const area = row.createEl("textarea");
    area.rows = 3;
    area.placeholder = placeholder;
    area.value = lineText(values);
    area.oninput = () => {
      const next = lines(area.value);
      values.splice(0, values.length, ...next);
    };
  }

  private async refine(instruction: string): Promise<void> {
    if (this.busy || !instruction.trim() || !this.draft) return;
    this.busy = true;
    const notice = new Notice("AI 正在修改项目草案……", 0);
    try {
      const next = await refineProjectDesign(this.settings, this.frameworks, this.brief, this.learners, this.draft, instruction);
      this.draft = next;
      this.selectedTargetKeys = new Set(next.targets.map((target) => designTargetKey(target)));
      this.renderDraft();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 10000);
    } finally {
      notice.hide();
      this.busy = false;
    }
  }

  private async appendProjectDesign(path: string): Promise<void> {
    if (!this.draft) return;
    const briefRows = [
      ["项目名称", this.brief.title],
      ["学生愿望", this.brief.studentWishes],
      ["学生担忧", this.brief.studentConcerns],
      ["限制条件", this.brief.constraints],
      ["教师希望", this.brief.teacherIntent],
      ["年级/年龄", this.brief.ageOrGrade],
      ["时长", this.brief.duration],
      ["重点方向", this.brief.focusDirections],
      ["可用材料", this.brief.materials],
      ["期望成果", this.brief.desiredOutcome],
    ].filter(([, value]) => value.trim());
    const inputSection = briefRows.length
      ? ["## 项目设计输入", "", ...briefRows.map(([label, value]) => `- ${label}：${value}`), ""]
      : [];
    const parts = [
      ...inputSection,
      "## 设计说明",
      "",
      this.draft.source ? `### 项目来源\n${this.draft.source}` : "",
      this.draft.drivingQuestion ? `### 驱动性问题\n${this.draft.drivingQuestion}` : "",
      this.draft.outcomes ? `### 项目成果\n${this.draft.outcomes}` : "",
      this.draft.assessmentPlan ? `### 评估计划\n${this.draft.assessmentPlan}` : "",
      this.draft.observationPlan ? `### 观察计划\n${this.draft.observationPlan}` : "",
    ].filter(Boolean);
    const markdown = await readText(this.app, path);
    await writeText(this.app, path, `${markdown.trimEnd()}\n\n${parts.join("\n\n")}\n`);
  }

  private async create(): Promise<void> {
    if (this.busy || !this.draft) return;
    const targets = this.draft.targets.filter((target) => this.selectedTargetKeys.has(designTargetKey(target)));
    if (!targets.length) {
      new Notice("至少保留一个项目目标。");
      return;
    }
    if (!this.draft.activities.length) {
      new Notice("至少保留一个行动。");
      return;
    }
    for (const [index, activity] of this.draft.activities.entries()) {
      if (!activity.steps.some((step) => step.content.trim())) {
        new Notice(`行动 ${index + 1} 还没有行动步骤。`);
        return;
      }
    }
    const missingEvidence = this.draft.activities.flatMap((activity) => activity.steps).filter((step) => {
      if (!step.goalRefs.length) return false;
      const design = step.evidenceDesign;
      return !design || (!design.worksheetTitle && !design.worksheetTask) || !design.sharing;
    }).length;
    if (missingEvidence) {
      new Notice(`有 ${missingEvidence} 个关键步骤还没有填写学习单或分享/展示设计；可以先创建，稍后在步骤里补充。`, 9000);
    }
    this.busy = true;
    const notice = new Notice("正在创建项目与行动草稿……", 0);
    try {
      const targetRefs = targets.map(targetRefFromDesign);
      const projectInput: NewSeriesInput = {
        title: this.draft.title.trim() || this.brief.title.trim() || "未命名项目",
        type: this.draft.type,
        mentor: this.defaultMentor,
        description: [this.draft.drivingQuestion, this.draft.outcomes].filter(Boolean).join("\n\n"),
        goalsText: designGoalText(targets, targets.map((target) => target.goalId)),
        framework_refs: designTargetsRefs(targets),
        targets: targetRefs,
        student_targets: designStudentOverrides(this.draft),
        evidence_types: this.draft.evidenceTypes ?? [],
        evidence_note: this.draft.evidenceNote ?? "",
      };
      const project = await createSeries(this.app, this.settings, projectInput);
      await this.appendProjectDesign(project.notePath);
      for (const [index, activity] of this.draft.activities.entries()) {
        const activityTargets = targets.filter((target) => activity.goalIds.includes(target.goalId));
        if (!activityTargets.length) {
          throw new Error(`行动 ${index + 1} 没有选择项目目标。`);
        }
        const input: NewActivityInput = {
          title: activity.title.trim() || `行动 ${index + 1}`,
          type: activity.type,
          date: activity.date || todayISO(),
          status: "计划中",
          startTime: "",
          endTime: "",
          mentor: this.defaultMentor,
          participantsText: "",
          goalsText: designGoalText(activityTargets, activity.goalIds),
          steps: activity.steps,
          design: {
            materials: activity.materials,
            differentiation: activity.differentiation,
            risks: activity.risks,
            flow: activity.flow,
          },
          series: project.meta.title,
          sequence: String(index + 1),
          groups: [],
          framework_refs: designTargetsRefs(activityTargets),
          targets: activityTargets.map(targetRefFromDesign),
          student_targets: designStudentOverrides(this.draft),
        };
        await createActivity(this.app, this.settings, input);
      }
      await syncAllRelations(this.app, this.settings);
      await openFile(this.app, project.notePath);
      this.onCreated();
      new Notice(`已创建项目「${project.meta.title}」和 ${this.draft.activities.length} 个行动草稿。`);
      this.close();
    } catch (error) {
      new Notice(`创建未完全成功：${error instanceof Error ? error.message : String(error)}`, 12000);
    } finally {
      notice.hide();
      this.busy = false;
    }
  }
}
