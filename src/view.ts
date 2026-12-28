/**
 * 右侧栏：待办行动（按项目分组）+ 操作流程。
 */
import { actionNo } from "./core";
import { ItemView, WorkspaceLeaf } from "obsidian";
import type { ActivityRecord, ArtifactKind } from "./types";
import { SUBFOLDERS } from "./types";
import { kindLabel } from "./core";
import { findActionProcessReportPath, listArtifacts, pathExists } from "./vault";
import { listLocalStories } from "./reportDocs";
import type LiteracyAssessmentPlugin from "./main";

export const LITERACY_VIEW_TYPE = "literacy-assessment-view";

const ARCHIVED = "已归档";
const ORGANIZED_STATUSES = new Set(["已整理", "部分整理", "已生成报告"]);

export class LiteracyView extends ItemView {
  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: LiteracyAssessmentPlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return LITERACY_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "素养评估";
  }

  getIcon(): string {
    return "clipboard-check";
  }

  async onOpen(): Promise<void> {
    await this.render();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  async render(): Promise<void> {
    const container = this.contentEl;
    container.empty();
    container.addClass("la-view");

    this.renderHeader(container);

    const [activities, seriesRecords] = await Promise.all([
      this.plugin.getActivities(),
      this.plugin.getSeries(),
    ]);
    const activeActivities = activities.filter((activity) => activity.meta.status !== ARCHIVED);
    const projects = new Map<string, ActivityRecord[]>();
    for (const series of seriesRecords) {
      projects.set(series.meta.title, []);
    }
    for (const activity of activeActivities) {
      const project = activity.meta.series.trim() || "暂不归属";
      const list = projects.get(project) ?? [];
      list.push(activity);
      projects.set(project, list);
    }

    if (!projects.size) {
      const empty = container.createDiv({ cls: "la-empty" });
      empty.setText("还没有项目或行动。点「新建项目」创建项目，再新建行动。");
      return;
    }

    const projectNames = [...projects.keys()].sort((a, b) => {
      if (a === "暂不归属") return 1;
      if (b === "暂不归属") return -1;
      return a.localeCompare(b, "zh");
    });

    for (const [index, projectName] of projectNames.entries()) {
      await this.renderProject(container, projectName, projects.get(projectName) ?? [], index + 1);
    }
  }

  private renderHeader(container: HTMLElement): void {
    const header = container.createDiv({ cls: "la-header" });
    const titleBox = header.createDiv({ cls: "la-title-box" });
    titleBox.createDiv({ cls: "la-title", text: "素养评估" });
    titleBox.createDiv({ cls: "la-sub", text: "项目 → 行动 → 素材与报告" });

    const refresh = header.createEl("button", { cls: "la-icon-btn", text: "↻" });
    refresh.title = "刷新";
    refresh.onclick = () => void this.render();

    const toolbar = container.createDiv({ cls: "la-toolbar" });
    const actionGroup = this.createToolGroup(toolbar, "行动");
    const newProject = actionGroup.createEl("button", { cls: "la-btn", text: "新建项目" });
    newProject.onclick = () => this.plugin.openCreateSeries();
    const newAction = actionGroup.createEl("button", { cls: "la-btn primary", text: "新建行动" });
    newAction.onclick = () => this.plugin.openCreateActivity();
    const aiDesign = actionGroup.createEl("button", { cls: "la-btn", text: "✦ AI 设计项目" });
    aiDesign.onclick = () => void this.plugin.openAiProjectDesign();

    const peopleGroup = this.createToolGroup(toolbar, "人");
    const newGroup = peopleGroup.createEl("button", { cls: "la-btn", text: "新建小组" });
    newGroup.onclick = () => this.plugin.openCreateGroup();
    const newStudent = peopleGroup.createEl("button", { cls: "la-btn", text: "新建同学" });
    newStudent.disabled = Boolean(this.plugin.settings.orgRefreshToken);
    newStudent.title = newStudent.disabled ? "已加入组织：学生由组织后台录入" : "新建同学";
    newStudent.onclick = () => this.plugin.openCreateStudent();

    const manageGroup = this.createToolGroup(toolbar, "管理");
    const orgSync = manageGroup.createEl("button", { cls: "la-btn", text: "同步组织" });
    orgSync.onclick = () => void this.plugin.syncOrgData();
    const sync = manageGroup.createEl("button", { cls: "la-btn", text: "同步得到" });
    sync.onclick = () => void this.plugin.runGetnoteSync();
    const catalog = manageGroup.createEl("button", { cls: "la-btn", text: "查看导入" });
    catalog.onclick = () => void this.plugin.openGetnoteCatalog();
    const importAudio = manageGroup.createEl("button", { cls: "la-btn", text: "导入录音" });
    importAudio.onclick = () => this.plugin.openAudioImport();
    const reviewQueue = manageGroup.createEl("button", { cls: "la-btn", text: "待我审核" });
    reviewQueue.onclick = () => void this.plugin.openPendingReviews();
    const profiles = manageGroup.createEl("button", { cls: "la-btn", text: "素养档案" });
    profiles.onclick = () => void this.plugin.syncStudentProfiles();
    const termReport = manageGroup.createEl("button", { cls: "la-btn", text: "学期总报告" });
    termReport.onclick = () => void this.plugin.runTermOverview();

    container.createDiv({
      cls: "la-sub",
      text: "只显示进行中的行动；归档后从列表隐藏。",
    });
  }

  private createToolGroup(parent: HTMLElement, label: string): HTMLElement {
    const group = parent.createDiv({ cls: "la-tool-group" });
    group.createDiv({ cls: "la-tool-label", text: label });
    const buttons = group.createDiv({ cls: "la-tool-buttons" });
    return buttons;
  }

  private async renderProject(
    container: HTMLElement,
    projectName: string,
    activities: ActivityRecord[],
    projectIndex: number,
  ): Promise<void> {
    const section = container.createDiv({ cls: "la-project" });
    const header = section.createDiv({ cls: "la-project-header" });
    const titleBox = header.createDiv({ cls: "la-project-title-box" });
    const indexLabel = projectName === "暂不归属" ? "—" : String(projectIndex).padStart(2, "0");
    const collapsed = (this.plugin.settings.collapsedProjects ?? []).includes(projectName);
    const toggle = titleBox.createDiv({ cls: "la-project-toggle", text: collapsed ? "▸" : "▾" });
    titleBox.createDiv({ cls: "la-project-index", text: indexLabel });
    titleBox.createDiv({ cls: "la-project-title", text: projectName });
    titleBox.createDiv({
      cls: "la-project-meta",
      text: `${activities.length} 个进行中的行动`,
    });
    titleBox.onclick = () => {
      const list = this.plugin.settings.collapsedProjects ?? [];
      const next = list.includes(projectName)
        ? list.filter((name) => name !== projectName)
        : [...list, projectName];
      this.plugin.settings.collapsedProjects = next;
      toggle.setText(next.includes(projectName) ? "▸" : "▾");
      body.toggleClass("la-collapsed", next.includes(projectName));
      void this.plugin.saveSettings();
    };

    if (projectName !== "暂不归属") {
      const report = header.createEl("button", { cls: "la-btn", text: "项目成长报告" });
      report.onclick = () => void this.plugin.runSeriesReport(projectName);
      const projectReport = header.createEl("button", { cls: "la-btn", text: "项目报告" });
      projectReport.onclick = () => this.plugin.openProjectReport(projectName);
      const overview = header.createEl("button", { cls: "la-btn", text: "项目总览" });
      overview.onclick = () => void this.plugin.runProjectOverview(projectName);
    }

    const body = section.createDiv({ cls: "la-project-body" });
    if (collapsed) body.addClass("la-collapsed");
    for (const [index, activity] of activities.entries()) {
      await this.renderAction(body, activity, `${indexLabel}.${index + 1}`);
    }
  }

  private async renderAction(container: HTMLElement, activity: ActivityRecord, sequence: string): Promise<void> {
    const card = container.createDiv({ cls: "la-card la-action-card" });
    card.createDiv({ cls: "la-action-seq", text: sequence });
    const no = activity.meta.sequence
      ? actionNo(activity.meta.sequence)
      : `No.${String(Number(sequence.split(".").pop()) || 1).padStart(2, "0")}`;
    const title = card.createDiv({ cls: "la-card-title", text: `${no} ${activity.meta.title}` });
    title.onclick = () => void this.plugin.openActivity(activity);

    card.createDiv({
      cls: "la-meta",
      text: `${activity.meta.type} · ${activity.meta.date} · ${activity.meta.mentor || "未填导师"}`,
    });

    const artifacts = await listArtifacts(this.app, activity.folder);
    const stories = await listLocalStories(this.app, activity);
    const reportPath = (await findActionProcessReportPath(this.app, activity)) ?? "";
    const manifestPath = `${activity.folder}/素材清单.md`;
    const pdfMarkerPath = `${activity.folder}/${SUBFOLDERS.reports}/.pdf-exported`;
    const [hasProcess, hasManifest, pdfExported] = await Promise.all([
      Promise.resolve(Boolean(reportPath)),
      pathExists(this.app, manifestPath),
      pathExists(this.app, pdfMarkerPath),
    ]);

    const countByKind = new Map<ArtifactKind, number>();
    for (const artifact of artifacts) {
      countByKind.set(artifact.kind, (countByKind.get(artifact.kind) ?? 0) + 1);
    }
    const kindText = [...countByKind.entries()]
      .map(([kind, count]) => `${kindLabel(kind)} ${count}`)
      .join(" · ");

    const chips = card.createDiv({ cls: "la-chips" });
    if (activity.meta.groups.length) {
      chips.createSpan({ cls: "la-chip", text: `小组 ${activity.meta.groups.length}` });
    }
    chips.createSpan({ cls: "la-chip", text: `素材 ${artifacts.length}` });
    if (kindText) chips.createSpan({ cls: "la-chip", text: kindText });
    chips.createSpan({ cls: "la-chip", text: `同学 ${activity.meta.participants.length}` });
    chips.createSpan({ cls: "la-chip", text: `步骤 ${(activity.meta.steps ?? []).length}` });
    chips.createSpan({
      cls: hasProcess ? "la-chip ok" : "la-chip warn",
      text: hasProcess ? "行动记录 ✓" : "未生成行动记录",
    });
    if (pdfExported) chips.createSpan({ cls: "la-chip ok", text: "PDF ✓" });

    const hasMedia = artifacts.some((artifact) =>
      artifact.kind === "audio" || artifact.kind === "video" || artifact.kind === "image" || artifact.kind === "document",
    );
    const organized = ORGANIZED_STATUSES.has(activity.meta.status) || hasProcess;
    const canOrganize = hasManifest && hasMedia;
    const canReport = (activity.meta.steps ?? []).length > 0 && hasManifest && (!hasMedia || organized);

    const actions = card.createDiv({ cls: "la-row-actions" });
    this.addStepButton(actions, "1 查看", true, "打开行动笔记", () => void this.plugin.openActivity(activity));
    this.addStepButton(actions, "2 扫描", true, "扫描素材，生成素材清单", () => void this.plugin.runScan(activity));
    this.addStepButton(
      actions,
      "3 AI 整理",
      canOrganize,
      hasManifest ? (hasMedia ? "待整理素材" : "没有需要整理的素材") : "先完成第 2 步：扫描",
      () => void this.plugin.runOrganize(activity),
    );
    this.addStepButton(
      actions,
      hasProcess ? "4 查看记录" : "4 生成记录",
      hasProcess || canReport,
      hasProcess
        ? "打开行动过程记录"
        : !((activity.meta.steps ?? []).length)
          ? "先编辑行动步骤"
          : hasMedia && !organized
            ? "先完成第 3 步：AI 整理"
            : "生成面向家长的行动过程记录",
      () => {
        if (hasProcess) void this.plugin.openPath(reportPath);
        else void this.plugin.runActionProcessReport(activity);
      },
    );
    this.addStepButton(
      actions,
      "5 PDF",
      hasProcess,
      hasProcess ? "导出行动过程记录 PDF" : "先完成第 4 步：生成行动记录",
      () => {
        if (reportPath) void this.plugin.exportPdf(reportPath);
      },
    );
    this.addStepButton(
      actions,
      "6 归档",
      hasProcess && pdfExported,
      hasProcess && pdfExported ? "归档后从列表中隐藏" : !hasProcess ? "先完成第 4 步：生成行动记录" : "先导出 PDF",
      () => void this.plugin.archiveActivity(activity),
    );

    if ((activity.meta.steps ?? []).length) {
      const linkRow = card.createDiv({ cls: "la-row-assoc" });
      const linked = artifacts.filter((artifact) => artifact.stepId).length;
      const linkButton = linkRow.createEl("button", {
        cls: "la-btn la-btn-small",
        text: `素材 ↔ 步骤（${linked}/${artifacts.length}）`,
      });
      linkButton.disabled = !artifacts.length;
      linkButton.title = artifacts.length
        ? "把照片、学习单、录音关联到行动步骤"
        : "先把素材放进 素材/ 并扫描";
      if (artifacts.length) linkButton.onclick = () => void this.plugin.openArtifactLinks(activity);
    }

    const storyRow = card.createDiv({ cls: "la-row-assoc" });
    const writeStory = storyRow.createEl("button", { cls: "la-btn la-btn-small", text: "写学习故事" });
    writeStory.title = "记录一个 Aha 时刻、观察或孩子原话（可不带图片，不含 level）";
    writeStory.onclick = () => this.plugin.writeLearningStory(activity);
    const storyList = storyRow.createEl("button", {
      cls: "la-btn la-btn-small",
      text: `学习故事（${stories.length}）`,
    });
    storyList.disabled = !stories.length;
    storyList.title = stories.length ? "查看或编辑这条行动的学习故事" : "还没有学习故事";
    if (stories.length) storyList.onclick = () => this.plugin.openLearningStories(activity);

    const publicRow = card.createDiv({ cls: "la-row-assoc" });
    const publicButton = publicRow.createEl("button", {
      cls: "la-btn la-btn-small",
      text: "提交公开审核",
    });
    publicButton.disabled = !hasProcess;
    publicButton.title = hasProcess
      ? "提交组织管理员审核；通过后出现在团队主页"
      : "先生成第 4 步「行动过程记录」，再提交公开审核";
    if (hasProcess) publicButton.onclick = () => void this.plugin.submitActionProcess(activity);
  }

  private addStepButton(
    parent: HTMLElement,
    label: string,
    enabled: boolean,
    hint: string,
    onClick: () => void,
  ): void {
    const button = parent.createEl("button", { cls: "la-btn la-step", text: label });
    button.disabled = !enabled;
    button.title = hint;
    if (enabled) button.onclick = onClick;
  }
}
