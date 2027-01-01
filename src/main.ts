/**
 * 素养评估 · Obsidian 插件入口。
 */
import { MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf, normalizePath } from "obsidian";
import type { ActivityRecord, AssessmentSettings, NewActivityInput, NewSeriesInput, SeriesRecord } from "./types";
import { ACTIONS_SUBFOLDER, DEFAULT_SETTINGS, FOLDERS } from "./types";
import {
  createActivity,
  createGroup,
  createSeries,
  createStudentProfile,
  ensureDataStructure,
  findActionProcessReportPath,
  findActivityReportPath,
  findStudentNote,
  listActivities,
  listArtifacts,
  listGroups,
  listSeriesRecords,
  normalizeActionNumbers,
  normalizeEntityFilenames,
  openFile,
  pathExists,
  readActivity,
  readText,
  syncAllRelations,
  updateActivityStatus,
  walkFiles,
  updateActivitySteps,
  writeText,
} from "./vault";
import { organizeActivity, scanActivity } from "./organize";
import { assessActivity } from "./assess";
import { generateActionProcessReport } from "./actionProcess";
import {
  generateProjectOverviewReport,
  generateSeriesReport,
  generateStageReport,
  generateTermOverviewReport,
  listStudents,
} from "./stage";
import { LiteracyView, LITERACY_VIEW_TYPE } from "./view";
import { LiteracySettingTab } from "./settings";
import {
  ConfirmUploadModal,
  EditActivityStepsModal,
  NewActivityModal,
  NewGroupModal,
  NewSeriesModal,
  NewStudentModal,
  OverviewReportModal,
  PlanFileSuggestModal,
  PlanImportPreviewModal,
  ProgressModal,
  SeriesReportModal,
  StageReportModal,
  type ActivityFormOptions,
} from "./modal";
import { testConnection } from "./ai";
import { resolveVisionModel } from "./modelPolicy";
import { canOcrFile } from "./ocr";
import { listFrameworks, syncOrganizationFrameworks as syncOrgFrameworks, syncTeamFrameworks } from "./framework";
import { FrameworkDiagnosticsModal, frameworkDiagnostics, importFrameworkMarkdown } from "./frameworkLibrary";
import { parsePlanMarkdown, resolvePlanTargets } from "./plan";
import { ensureLiteracyProfile } from "./profile";
import { installBundleFromVault } from "./frameworkBundle";
import { configureOrgClient, initOrgSession, joinOrganization, leaveOrganization, loginWithEmail, loginWithPhone, orgPublishTeamFramework, orgStatus, refreshOrgSession, requestEmailLoginCode, requestPhoneLoginCode, type PhoneLoginResult } from "./org";
import { readMentorProfile, writeMentorProfile } from "./mentorProfile";
import { syncOrganizationData } from "./orgSync";
import { orgSetReportStatus } from "./org";
import { ProjectDesignModal } from "./projectDesignModal";
import { openStudentDirectory, syncStudentSummariesToOrg } from "./studentDirectory";
import { openPublicReview, prepareActionProcessPublicReport, preparePublicReport, prepareStudentPublicReport } from "./publicReport";
import { ArtifactLinkModal } from "./artifactLinkModal";
import { AudioImportModal } from "./audioImportModal";
import { LearningStoriesModal, LearningStoryModal, ProjectReportModal } from "./reportDocsModal";
import { syncReportDocuments } from "./reportDocs";
import { suggestArtifactLinks, writeArtifactSuggestions } from "./artifactLinks";
import { approveReport, isApproved, readReview, requestChanges } from "./review";
import { PendingReviewsModal, ReviewModal, type PendingReviewItem } from "./reviewModal";
import { writeExternalReport } from "./external";
import { groupActionsBySeries, LEGACY_ACTIONS_SUBFOLDER, LEGACY_PROJECT_FOLDER, LEGACY_SERIES_FOLDER, todayISO } from "./core";
import { importGetnoteRecordings } from "./ingest";
import { testGetnoteConnection as testGetnote } from "./getnote";

function targetFrameworkRefs(targets: import("./types").TargetRef[]): import("./types").FrameworkRef[] {
  const refs: import("./types").FrameworkRef[] = [];
  for (const target of targets) {
    if (!target.frameworkId) continue;
    if (!refs.some((ref) => ref.id === target.frameworkId && ref.source === target.source)) {
      refs.push({ id: target.frameworkId, role: refs.length ? "supplementary" : "primary", source: target.source });
    }
  }
  return refs;
}

export default class LiteracyAssessmentPlugin extends Plugin {
  settings: AssessmentSettings = { ...DEFAULT_SETTINGS };
  private initialized = false;
  private getnoteSyncRunning = false;

  async onload(): Promise<void> {
    await this.loadSettings();
    configureOrgClient(this.settings, () => this.saveSettings());
    void initOrgSession(this.settings).then(async () => {
      await writeMentorProfile(this.app, this.settings);
      if (this.organizationStatus().status === "active") {
        await syncOrgFrameworks(this.app, this.settings).catch(() => []);
        await syncTeamFrameworks(this.app, this.settings).catch(() => []);
        void syncOrganizationData(this.app, this.settings, () => this.saveSettings()).catch(() => undefined);
      }
      this.refreshViews();
    });
    this.addSettingTab(new LiteracySettingTab(this.app, this));
    this.registerView(LITERACY_VIEW_TYPE, (leaf) => new LiteracyView(leaf, this));

    this.addRibbonIcon("clipboard-check", "打开素养评估", () => void this.activateView());

    this.addCommand({ id: "open-panel", name: "打开素养评估面板", callback: () => void this.activateView() });
    this.addCommand({ id: "create-series", name: "新建项目", callback: () => this.openCreateSeries() });
    this.addCommand({ id: "ai-design-project", name: "AI 设计项目", callback: () => void this.openAiProjectDesign() });
    this.addCommand({ id: "import-plan", name: "从标准 Markdown 导入项目/行动", callback: () => this.openImportPlan() });
    this.addCommand({ id: "create-group", name: "新建小组", callback: () => this.openCreateGroup() });
    this.addCommand({ id: "create-student", name: "新建同学", callback: () => this.openCreateStudent() });
    this.addCommand({ id: "create-activity", name: "新建行动", callback: () => this.openCreateActivity() });
    this.addCommand({ id: "import-audio", name: "导入录音到行动", callback: () => this.openAudioImport() });
    this.addCommand({
      id: "edit-action-steps",
      name: "编辑当前行动的步骤",
      callback: () => void this.runOnActive((record) => this.openEditSteps(record)),
    });
    this.addCommand({
      id: "link-artifacts",
      name: "关联当前行动的素材与步骤",
      callback: () => void this.runOnActive((record) => this.openArtifactLinks(record)),
    });
    this.addCommand({
      id: "scan-active",
      name: "扫描当前行动的素材",
      callback: () => void this.runOnActive((record) => this.runScan(record)),
    });
    this.addCommand({
      id: "organize-active",
      name: "AI 整理当前行动（转写/图像说明）",
      callback: () => void this.runOnActive((record) => this.runOrganize(record)),
    });
    this.addCommand({
      id: "report-active",
      name: "生成当前行动的成长报告",
      callback: () => void this.runOnActive((record) => this.runReport(record)),
    });
    this.addCommand({
      id: "action-process",
      name: "生成当前行动的过程记录",
      callback: () => void this.runOnActive((record) => this.runActionProcessReport(record)),
    });
    this.addCommand({
      id: "submit-action-process",
      name: "提交行动过程记录给管理员审核",
      callback: () => void this.runOnActive((record) => this.submitActionProcess(record)),
    });
    this.addCommand({ id: "stage-report", name: "生成阶段性成长报告", callback: () => void this.runStageReport() });
    this.addCommand({ id: "series-report", name: "生成项目报告", callback: () => void this.runSeriesReport() });
    this.addCommand({ id: "term-overview", name: "生成学期/学年总报告", callback: () => void this.runTermOverview() });
    this.addCommand({ id: "getnote-sync", name: "同步得到录音", callback: () => void this.runGetnoteSync() });
    this.addCommand({
      id: "getnote-catalog",
      name: "查看得到导入",
      callback: () => void this.openGetnoteCatalog(),
    });
    this.addCommand({ id: "review-pending", name: "待我审核", callback: () => void this.openPendingReviews() });
    this.addCommand({ id: "sync-profiles", name: "补建/同步学生素养档案", callback: () => void this.syncStudentProfiles() });
    this.addCommand({ id: "export-pdf", name: "导出当前报告为 PDF", callback: () => void this.exportActiveReportPdf() });
    this.addCommand({ id: "sync-links", name: "同步双链关系", callback: () => void this.syncRelations() });
    this.addCommand({
      id: "sync-org-data",
      name: "同步组织数据",
      callback: () => void this.syncOrgData(),
    });
    this.addCommand({
      id: "submit-synced-report",
      name: "提交当前同步报告审核",
      callback: () => void this.submitSyncedReport(),
    });
    this.addCommand({
      id: "open-sync-conflicts",
      name: "查看同步冲突",
      callback: () => void this.openSyncConflicts(),
    });
    this.addCommand({
      id: "normalize-filenames",
      name: "规范化实体文件名（旧库迁移）",
      callback: () => void this.normalizeFilenames(),
    });
    this.addCommand({
      id: "normalize-action-numbers",
      name: "规范化行动编号（No.01）",
      callback: () => void this.normalizeActionSequences(),
    });
    this.addCommand({ id: "create-folders", name: "创建数据目录结构", callback: () => void this.createDataStructure() });
    this.addCommand({ id: "test-ai", name: "测试 AI 连接", callback: () => void this.testAiConnectionNotice() });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile)) return;
        if (this.isReportPath(file.path)) {
          menu.addItem((item) =>
            item
              .setTitle("素养评估：导出为 PDF")
              .setIcon("file-down")
              .onClick(() => void this.exportPdf(file.path)),
          );
        }
        const folder = this.activityFolderOfPath(file.path);
        if (!folder) return;
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle("素养评估：关联素材与步骤")
            .setIcon("link")
            .onClick(() => void this.runFolder(folder, (record) => this.openArtifactLinks(record))),
        );
        menu.addItem((item) =>
          item
            .setTitle("素养评估：编辑行动步骤")
            .setIcon("list-ordered")
            .onClick(() => void this.runFolder(folder, (record) => this.openEditSteps(record))),
        );
        menu.addItem((item) =>
          item
            .setTitle("素养评估：扫描素材")
            .setIcon("scan")
            .onClick(() => void this.runFolder(folder, (record) => this.runScan(record))),
        );
        menu.addItem((item) =>
          item
            .setTitle("素养评估：AI 整理")
            .setIcon("sparkles")
            .onClick(() => void this.runFolder(folder, (record) => this.runOrganize(record))),
        );
        menu.addItem((item) =>
          item
            .setTitle("素养评估：提交行动过程记录审核")
            .setIcon("send")
            .onClick(() => void this.runFolder(folder, (record) => this.submitActionProcess(record))),
        );
        menu.addItem((item) =>
          item
            .setTitle("素养评估：生成行动过程记录")
            .setIcon("file-text")
            .onClick(() => void this.runFolder(folder, (record) => this.runActionProcessReport(record))),
        );
        menu.addItem((item) =>
          item
            .setTitle("素养评估：生成行动成长报告")
            .setIcon("file-text")
            .onClick(() => void this.runFolder(folder, (record) => this.runReport(record))),
        );
      }),
    );

    this.app.workspace.onLayoutReady(() => {
      if (this.initialized) return;
      this.initialized = true;
      void this.createDataStructure(true);
    });
  }

  onunload(): void {
    // Obsidian restores registered views to their previous location. Do not
    // detach leaves here; detaching resets user-moved leaves.
  }

  async loadSettings(): Promise<void> {
    const data = (await this.loadData()) as Partial<AssessmentSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(data ?? {}) };
    // 旧配置没有模型策略字段：默认自动；只有用户曾手动改过非默认模型时才保留为手动模式。
    if (!data?.aiModelMode) {
      const customText = Boolean(data?.aiModel && data.aiModel !== DEFAULT_SETTINGS.aiModel);
      const customVision = Boolean(
        data?.visionModel
        && data.visionModel !== DEFAULT_SETTINGS.visionModel
        && data.visionModel !== "deepseek-chat",
      );
      this.settings.aiModelMode = customText || customVision ? "custom" : "auto";
    }
    // 旧版本默认值 deepseek-chat 不能看图；升级后自动切到官方视觉模型。
    if (this.settings.visionModel === "deepseek-chat") {
      this.settings.visionModel = "deepseek-flash";
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /* ---------------- 视图 ---------------- */

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(LITERACY_VIEW_TYPE)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) {
        new Notice("无法打开右侧栏。");
        return;
      }
      await leaf.setViewState({ type: LITERACY_VIEW_TYPE, active: true });
    }
    workspace.setActiveLeaf(leaf, { focus: true });
  }

  refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(LITERACY_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof LiteracyView) void view.render();
    }
  }

  async getActivities(): Promise<ActivityRecord[]> {
    return listActivities(this.app, this.settings);
  }
  async getSeries(): Promise<SeriesRecord[]> {
    return listSeriesRecords(this.app, this.settings);
  }

  async openActivity(record: ActivityRecord): Promise<void> {
    await openFile(this.app, record.notePath);
  }

  openAudioImport(): void {
    new AudioImportModal(this.app, this.settings, () => this.refreshViews()).open();
  }

  async openArtifactLinks(record: ActivityRecord): Promise<void> {
    const modal = new ArtifactLinkModal(this.app, this.settings, record, () => {
      this.refreshViews();
    });
    modal.open();
  }

  async openEditSteps(record: ActivityRecord): Promise<void> {
    const modal = new EditActivityStepsModal(
      this.app,
      record.meta.title,
      record.meta.steps ?? [],
      (steps) => {
        void (async () => {
          try {
            await updateActivitySteps(this.app, record.folder, steps);
            await syncAllRelations(this.app, this.settings);
            new Notice("行动步骤已保存。");
            this.refreshViews();
          } catch (error) {
            new Notice(`保存行动步骤失败：${error instanceof Error ? error.message : String(error)}`, 8000);
          }
        })();
      },
    );
    modal.open();
  }

  async openPath(path: string): Promise<void> {
    await openFile(this.app, path);
  }

  openLearningStories(record: ActivityRecord): void {
    new LearningStoriesModal(this.app, this.settings, record, () => this.refreshViews()).open();
  }

  writeLearningStory(record: ActivityRecord): void {
    new LearningStoryModal(this.app, this.settings, record, null, () => this.refreshViews()).open();
  }

  openProjectReport(projectName: string): void {
    void (async () => {
      const project = (await listSeriesRecords(this.app, this.settings)).find((item) => item.meta.title === projectName);
      if (!project) {
        new Notice("找不到这个项目。");
        return;
      }
      new ProjectReportModal(this.app, this.settings, project, () => this.refreshViews()).open();
    })();
  }

  openImportPlan(): void {
    const picker = new PlanFileSuggestModal(this.app, (file) => {
      void this.previewImportedPlan(file);
    });
    picker.open();
  }

  private async previewImportedPlan(file: TFile): Promise<void> {
    try {
      const text = await readText(this.app, file.path);
      const plan = parsePlanMarkdown(text);
      const frameworks = await listFrameworks(this.app, this.settings);
      const resolved = resolvePlanTargets(plan, frameworks);
      const seriesRecords = await listSeriesRecords(this.app, this.settings);
      const activities = await listActivities(this.app, this.settings);
      const errors = [...plan.errors, ...resolved.errors];
      if (plan.kind === "action" && !plan.project) {
        errors.push("行动计划缺少所属项目 project。");
      }
      if (plan.kind === "action" && plan.project) {
        const project = seriesRecords.find(
          (item) => item.meta.title === plan.project || item.meta.series_id === plan.project,
        );
        if (!project) errors.push(`找不到所属项目：${plan.project}`);
        if (project) {
          const projectKeys = new Set(
            (project.meta.targets ?? [])
              .filter((target) => target.kind !== "custom")
              .map((target) => `${target.source ?? "tenant"}::${target.frameworkId}::${target.goalId}`),
          );
          for (const target of resolved.targets) {
            if (target.kind === "custom") continue;
            const key = `${target.source ?? "tenant"}::${target.frameworkId}::${target.goalId}`;
            if (!projectKeys.has(key)) errors.push(`行动目标不在所属项目中：${target.goalId}`);
          }
        }
      }
      if (seriesRecords.some((item) => item.meta.plan_id === plan.planId) ||
          activities.some((item) => item.meta.plan_id === plan.planId)) {
        errors.push(`plan_id 已导入：${plan.planId}`);
      }
      new PlanImportPreviewModal(this.app, plan, resolved.targets, errors, async () => {
        if (plan.kind === "project") {
          const refs = targetFrameworkRefs(resolved.targets);
          const input: NewSeriesInput = {
            title: plan.title,
            type: "项目",
            mentor: plan.mentor,
            description: plan.description,
            goalsText: "",
            framework_refs: refs,
            targets: resolved.targets,
            plan_id: plan.planId,
          };
          const record = await createSeries(this.app, this.settings, input);
          new Notice(`已导入项目：${record.meta.title}`);
          await syncAllRelations(this.app, this.settings);
          await openFile(this.app, record.notePath);
          return;
        }
        const project = (await listSeriesRecords(this.app, this.settings)).find(
          (item) => item.meta.title === plan.project || item.meta.series_id === plan.project,
        );
        if (!project) throw new Error(`找不到所属项目：${plan.project}`);
        if ((await listSeriesRecords(this.app, this.settings)).some((item) => item.meta.plan_id === plan.planId) ||
            (await listActivities(this.app, this.settings)).some((item) => item.meta.plan_id === plan.planId)) {
          throw new Error(`plan_id 已导入：${plan.planId}`);
        }
        const input: NewActivityInput = {
          title: plan.title,
          type: "行动",
          date: plan.date || todayISO(),
          startTime: "",
          endTime: "",
          mentor: plan.mentor,
          participantsText: "",
          goalsText: resolved.targets
            .map((target) => target.kind === "custom" ? target.title : `${target.path}（${target.goalId}）`)
            .join("\n"),
          series: project.meta.title,
          sequence: String(activities.filter((item) => item.meta.series_id === project.meta.series_id).length + 1),
          groups: [],
          framework_refs: targetFrameworkRefs(resolved.targets),
          targets: resolved.targets,
          plan_id: plan.planId,
        };
        const record = await createActivity(this.app, this.settings, input);
        new Notice(`已导入行动：${record.meta.title}`);
        await syncAllRelations(this.app, this.settings);
        await openFile(this.app, record.notePath);
      }).open();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 9000);
    }
  }

  async openAiProjectDesign(): Promise<void> {
    const [frameworks, students] = await Promise.all([
      listFrameworks(this.app, this.settings),
      listStudents(this.app, this.settings),
    ]);
    const defaultMentor = await readMentorProfile(this.app, this.settings);
    new ProjectDesignModal(
      this.app,
      this.settings,
      frameworks,
      students,
      defaultMentor,
      () => this.openCreateSeries(),
      () => this.refreshViews(),
    ).open();
  }

  openCreateSeries(): void {
    void (async () => {
      const frameworks = await listFrameworks(this.app, this.settings);
      const defaultMentor = await readMentorProfile(this.app, this.settings);
      new NewSeriesModal(this.app, frameworks, (input) => {
        void (async () => {
          try {
            const record = await createSeries(this.app, this.settings, input);
            new Notice(`已创建项目：${record.meta.title}`);
            await syncAllRelations(this.app, this.settings);
            await openFile(this.app, record.notePath);
            this.refreshViews();
          } catch (error) {
            new Notice(`创建项目失败：${error instanceof Error ? error.message : String(error)}`, 8000);
          }
        })();
      }, defaultMentor).open();
    })();
  }

  openCreateGroup(): void {
    void (async () => {
      const series = await listSeriesRecords(this.app, this.settings);
      const students = await listStudents(this.app, this.settings);
      const defaultMentor = await readMentorProfile(this.app, this.settings);
      new NewGroupModal(
        this.app,
        series.map((item) => item.meta.title),
        students,
        (input) => {
          void (async () => {
            try {
              const record = await createGroup(this.app, this.settings, input);
              for (const student of record.meta.members) {
                await ensureLiteracyProfile(this.app, this.settings, student);
              }
              new Notice(`已创建小组：${record.meta.name}`);
              await syncAllRelations(this.app, this.settings);
              await openFile(this.app, record.notePath);
              this.refreshViews();
            } catch (error) {
              new Notice(`创建小组失败：${error instanceof Error ? error.message : String(error)}`, 8000);
            }
          })();
        },
        defaultMentor,
      ).open();
    })();
  }

  openCreateStudent(): void {
    if (this.settings.orgRefreshToken) {
      new Notice("已加入组织：学生由组织后台录入，插件端暂不支持新建学生。", 8000);
      return;
    }
    new NewStudentModal(this.app, (name, aliases) => {
      void (async () => {
        try {
          const folder = await createStudentProfile(this.app, this.settings, name, aliases);
          await ensureLiteracyProfile(this.app, this.settings, name);
          const notePath = await findStudentNote(this.app, folder);
          new Notice(`已创建同学：${name}`);
          if (notePath) await openFile(this.app, notePath);
          this.refreshViews();
        } catch (error) {
          new Notice(`创建同学失败：${error instanceof Error ? error.message : String(error)}`, 8000);
        }
      })();
    }).open();
  }

  openCreateActivity(): void {
    void (async () => {
      const options = await this.buildActivityOptions();
      new NewActivityModal(this.app, options, (input: NewActivityInput) => {
        void (async () => {
          try {
            const record = await createActivity(this.app, this.settings, input);
            for (const student of record.meta.participants) {
              await ensureLiteracyProfile(this.app, this.settings, student);
            }
            new Notice(`已创建：${record.meta.title}`);
            await syncAllRelations(this.app, this.settings);
            await this.openActivity(record);
            this.refreshViews();
          } catch (error) {
            new Notice(`创建失败：${error instanceof Error ? error.message : String(error)}`, 8000);
          }
        })();
      }).open();
    })();
  }

  private async buildActivityOptions(): Promise<ActivityFormOptions> {
    const [seriesRecords, groupRecords, students, activities, frameworks] = await Promise.all([
      listSeriesRecords(this.app, this.settings),
      listGroups(this.app, this.settings),
      listStudents(this.app, this.settings),
      this.getActivities(),
      listFrameworks(this.app, this.settings),
    ]);
    const series = seriesRecords.map((item) => ({
      name: item.meta.title,
      count: activities.filter((activity) => activity.meta.series === item.meta.title).length,
    }));
    for (const activity of activities) {
      if (activity.meta.series && !series.some((item) => item.name === activity.meta.series)) {
        series.push({ name: activity.meta.series, count: 1 });
      }
    }
    return {
      series,
      seriesTargets: Object.fromEntries(seriesRecords.map((item) => [item.meta.title, item.meta.targets ?? []])),
      groups: groupRecords.map((item) => ({ name: item.meta.name, members: item.meta.members })),
      students,
      frameworks,
      settings: this.settings,
      defaultFrameworkRefs: frameworks.length ? [{ id: frameworks[0].id, role: "primary" as const }] : [],
      defaultMentor: await readMentorProfile(this.app, this.settings),
    };
  }

  /* ---------------- 行动操作 ---------------- */

  async runScan(record: ActivityRecord): Promise<void> {
    try {
      const summary = await scanActivity(this.app, this.settings, record);
      new Notice(`扫描完成：${summary.total} 个文件，已转写 ${summary.transcribed}，已说明 ${summary.described}。`);
      this.refreshViews();
    } catch (error) {
      new Notice(`扫描失败：${error instanceof Error ? error.message : String(error)}`, 8000);
    }
  }

  async runOrganize(record: ActivityRecord): Promise<void> {
    const artifacts = await listArtifacts(this.app, record.folder);
    const media = artifacts.filter(
      (a) => a.kind === "audio" || a.kind === "video" || a.kind === "image" || a.kind === "document",
    );
    if (!media.length) {
      new Notice("素材/ 里没有可整理的录音、视频、图片或 PDF/Word。");
      return;
    }

    const needsAsr = artifacts.filter(
      (artifact) => (artifact.kind === "audio" || artifact.kind === "video") && !artifact.hasTranscript,
    );
    const needsVision = artifacts.filter(
      (artifact) => (artifact.kind === "image" || artifact.kind === "video") && !artifact.hasDescription,
    );
    const needsOcr = artifacts.filter(
      (artifact) => artifact.kind === "document" && !artifact.hasTranscript && canOcrFile(artifact.name),
    );
    if (needsOcr.length && this.settings.ocrEnabled && !this.settings.ocrApiKey.trim() && !this.settings.aiApiKey.trim()) {
      new Notice(
        `检测到 ${needsOcr.length} 个待 OCR 的 PDF/Word，但还没有配置 DeepSeek API Key。请到 设置 → 素养评估 → AI 服务填写 Key，或在 OCR 设置里关闭 OCR。`,
        12_000,
      );
    }

    if (needsAsr.length && this.settings.asrEnabled && !this.settings.asrApiKey.trim()) {
      new Notice(
        `检测到 ${needsAsr.length} 个待转写录音/视频，但还没有配置「语音转写」的 API Key。\n\n长课堂录音的默认做法：用得到录音卡/录音台录制，等待得到生成转写，再点侧栏「同步得到」。\n\n短音频如需插件内转写，可在 设置 → 素养评估 → 语音转写 配置 DeepSeek 官方；DeepSeek 文本 Key 不能替代转写 Key。`,
        15_000,
      );
      return;
    }
    if (needsAsr.length && !this.settings.asrEnabled) {
      new Notice(`语音转写已关闭，${needsAsr.length} 个录音/视频会跳过；需要转写就到设置里开启并填 Key。`, 9_000);
    }
    if (needsVision.length) {
      if (!this.settings.visionEnabled) {
        new Notice(`图像理解已关闭，${needsVision.length} 张图片/视频画面会跳过。`, 8_000);
      } else {
        const visionModel = resolveVisionModel(this.settings);
        if (/deepseek-chat|deepseek-reasoner/i.test(visionModel)) {
          new Notice(
            `注意：当前视觉模型是 ${visionModel}，DeepSeek 文本模型通常不支持图片输入。图片/视频画面如果失败，请换成视觉模型，或关闭图像理解。`,
            12_000,
          );
        }
      }
    }

    const ok = await this.confirm(
      `本次将把 ${media.length} 个录音/视频/图片/文档发送到 AI 服务。${this.settings.orgRefreshToken ? `组织模式下，请求会先经过组织服务器（${this.settings.orgServerUrl}）再转发到组织配置的 AI 服务，组织会记录用量。` : `个人模式下，素材从你的电脑直接发往设置的服务（${this.settings.aiBaseUrl}）。`}`,
    );
    if (!ok) return;

    await this.withProgress("AI 整理素材", async (progress) => {
      const summary = await organizeActivity(this.app, this.settings, record, progress);
      new Notice(
        `整理完成：转写 ${summary.transcribed}，OCR ${summary.ocr}，图像/视频说明 ${summary.described}，跳过 ${summary.skipped}，失败 ${summary.failed}。`,
        8000,
      );
    });
    this.refreshViews();

    if ((record.meta.steps ?? []).length) {
      try {
        const artifacts = await listArtifacts(this.app, record.folder);
        if (artifacts.length) {
          const suggestions = await suggestArtifactLinks(this.settings, record, artifacts);
          await writeArtifactSuggestions(this.app, record.folder, suggestions);
          if (suggestions.length) {
            new Notice(`AI 已给出 ${suggestions.length} 条素材与步骤关联建议，请在行动卡片点「素材 ↔ 步骤」确认。`, 7000);
          }
        }
      } catch {
        // 关联建议是增强项；失败不阻塞整理。
      }
    }
  }

  async runActionProcessReport(record: ActivityRecord): Promise<void> {
    const ok = await this.confirm(
      "将根据行动步骤、素材关联、转写/图像说明和观察复盘，生成面向家长的行动过程记录。\n\n这是过程性记录，不做素养评估，不出现 level、评分或评估结论。",
    );
    if (!ok) return;
    let reportPath = "";
    await this.withProgress("生成行动过程记录", async (progress) => {
      progress.status("整理步骤、素材和导师复盘……");
      const result = await generateActionProcessReport(this.app, this.settings, record);
      reportPath = result.reportPath;
    });
    await syncAllRelations(this.app, this.settings);
    this.refreshViews();
    if (reportPath && this.settings.autoOpenReport) await openFile(this.app, reportPath);
    new Notice("行动过程记录已生成。");
  }

  async submitActionProcess(record: ActivityRecord): Promise<void> {
    await prepareActionProcessPublicReport(this.app, this.settings, record);
  }

  async runReport(record: ActivityRecord): Promise<void> {
    const ok = await this.confirm(
      "本次将把行动笔记、导师观察、转写与图像说明发送到设置里的 AI 服务，生成证据、level 建议、总体评估和建议报告。生成后需要你在「审核报告」里审核 level 和总体结论；批准前 PDF 不可导出。",
    );
    if (!ok) return;

    let reportPath = "";
    await this.withProgress("生成行动成长报告", async (progress) => {
      const result = await assessActivity(this.app, this.settings, record, progress);
      reportPath = result.reportPath;
    });
    await syncAllRelations(this.app, this.settings);
    this.refreshViews();
    if (reportPath && this.settings.autoOpenReport) {
      await openFile(this.app, reportPath);
    }
  }

  async syncStudentProfiles(): Promise<void> {
    const students = await listStudents(this.app, this.settings);
    for (const student of students) {
      await ensureLiteracyProfile(this.app, this.settings, student);
    }
    new Notice(`已同步 ${students.length} 位同学的素养档案。`);
    this.refreshViews();
  }

  async joinOrganization(input: { serverUrl: string; code: string; displayName: string; deviceName: string }): Promise<void> {
    await joinOrganization(this.settings, input);
    await writeMentorProfile(this.app, this.settings);
    const frameworks = await syncOrgFrameworks(this.app, this.settings).catch(() => []);
    const teamFrameworks = await syncTeamFrameworks(this.app, this.settings).catch(() => []);
    new Notice(`已加入组织：${this.settings.orgName}；组织框架 ${frameworks.length} 份，团队框架 ${teamFrameworks.length} 份`);
    this.refreshViews();
  }

  async requestEmailCode(input: { serverUrl: string; email: string }): Promise<void> {
    await requestEmailLoginCode(this.settings, input);
  }

  async loginWithEmail(input: { serverUrl: string; email: string; code: string; deviceName?: string }): Promise<PhoneLoginResult> {
    const result = await loginWithEmail(this.settings, input);
    if (result.status === "active") {
      await writeMentorProfile(this.app, this.settings);
      await syncOrgFrameworks(this.app, this.settings).catch(() => []);
      await syncTeamFrameworks(this.app, this.settings).catch(() => []);
    }
    return result;
  }

  async requestPhoneCode(input: { serverUrl: string; phone: string; joinCode?: string; displayName?: string }): Promise<void> {
    await requestPhoneLoginCode(this.settings, input);
  }

  async loginWithPhone(input: { serverUrl: string; phone: string; code: string; deviceName?: string }): Promise<PhoneLoginResult> {
    const result = await loginWithPhone(this.settings, input);
    if (result.status === "active") {
      await writeMentorProfile(this.app, this.settings);
      await syncOrgFrameworks(this.app, this.settings).catch(() => []);
      await syncTeamFrameworks(this.app, this.settings).catch(() => []);
    }
    return result;
  }

  async leaveOrganization(): Promise<void> {
    await leaveOrganization();
    new Notice("已退出组织；AI 调用将使用个人 Key。");
    this.refreshViews();
  }

  async reconnectOrganization(): Promise<void> {
    await refreshOrgSession();
    await writeMentorProfile(this.app, this.settings);
    const frameworks = await syncOrgFrameworks(this.app, this.settings).catch(() => []);
    const teamFrameworks = await syncTeamFrameworks(this.app, this.settings).catch(() => []);
    new Notice(`组织连接正常：${this.settings.orgName}；组织框架 ${frameworks.length} 份，团队框架 ${teamFrameworks.length} 份`);
    this.refreshViews();
  }

  organizationStatus(): ReturnType<typeof orgStatus> {
    return orgStatus();
  }

  async syncOrganizationFrameworks(): Promise<void> {
    const frameworks = await syncOrgFrameworks(this.app, this.settings);
    const teamFrameworks = await syncTeamFrameworks(this.app, this.settings).catch(() => []);
    new Notice(frameworks.length || teamFrameworks.length
      ? `组织框架 ${frameworks.length} 份，团队框架 ${teamFrameworks.length} 份`
      : "组织/团队还没有发布框架");
    this.refreshViews();
  }

  openPublishTeamFramework(): void {
    if (!this.organizationStatus().teamLead) {
      new Notice("只有团队负责人可以发布团队框架。", 8000);
      return;
    }
    new PlanFileSuggestModal(this.app, (file) => {
      void (async () => {
        try {
          const markdown = await readText(this.app, file.path);
          await orgPublishTeamFramework(markdown);
          const synced = await syncTeamFrameworks(this.app, this.settings).catch(() => []);
          new Notice(`团队框架已发布；当前团队框架 ${synced.length} 份`);
          this.refreshViews();
        } catch (error) {
          new Notice(error instanceof Error ? error.message : String(error), 9000);
        }
      })();
    }, "选择要发布的团队框架 Markdown").open();
  }

  async syncStudentSummaries(): Promise<void> {
    if (!this.settings.studentSyncEnabled) {
      new Notice("先在设置中开启「同步同学结构化摘要」。", 8000);
      return;
    }
    try {
      const count = await syncStudentSummariesToOrg(this.app, this.settings);
      new Notice(`已同步 ${count} 名同学的结构化摘要`);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 9000);
    }
  }

  async showStudentDirectory(): Promise<void> {
    try {
      await openStudentDirectory(this.app);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 9000);
    }
  }

  async publishPublicReport(): Promise<void> {
    try {
      await preparePublicReport(this.app, this.settings);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 9000);
    }
  }

  async publishStudentReport(): Promise<void> {
    try {
      await prepareStudentPublicReport(this.app, this.settings);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 9000);
    }
  }

  async reviewPublicReports(): Promise<void> {
    try {
      await openPublicReview(this.app);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 9000);
    }
  }

  async importFrameworkBundle(path: string): Promise<string> {
    const installed = await installBundleFromVault(this.app, this.settings, path);
    this.refreshViews();
    return installed;
  }

  openFrameworkDiagnostics(): void {
    void frameworkDiagnostics(this.app, this.settings)
      .then((items) => new FrameworkDiagnosticsModal(this.app, items).open())
      .catch((error) => new Notice(error instanceof Error ? error.message : String(error), 9000));
  }

  openImportFramework(): void {
    new PlanFileSuggestModal(this.app, (file) => {
      void (async () => {
        try {
          const framework = await importFrameworkMarkdown(this.app, this.settings, file.path);
          new Notice(`已导入框架：${framework.name}（${framework.goals.length} 个目标）`);
          this.openFrameworkDiagnostics();
          this.refreshViews();
        } catch (error) {
          new Notice(error instanceof Error ? error.message : String(error), 9000);
        }
      })();
    }, "选择素养框架 Markdown").open();
  }

  async openReview(record: ActivityRecord): Promise<void> {
    const reportPath = await findActivityReportPath(this.app, record);
    if (!reportPath) {
      new Notice("这份行动还没有报告，先点「生成报告」。");
      return;
    }
    const review = await readReview(this.app, reportPath);
    if (!review) {
      new Notice("这份报告是旧版本，没有审核记录；重新生成后会进入审核。");
      return;
    }
    new ReviewModal(
      this.app,
      review,
      `${record.meta.title} · 行动成长报告`,
      async (decisions, notes) => {
        await approveReport(this.app, this.settings, reportPath, decisions, {
          reviewer: "本地导师",
          notes,
          actionTitle: record.meta.title,
          projectTitle: record.meta.series,
        });
        await updateActivityStatus(this.app, record.folder, "已批准");
        try {
          const internal = await readText(this.app, reportPath);
          const dir = reportPath.split("/").slice(0, -1).join("/");
          const externalName = reportPath.split("/").pop()?.replace(/\.md$/i, "") + "_对外.md";
          await writeExternalReport(this.app, this.settings, internal, dir, record.meta.participants, externalName);
        } catch (error) {
          new Notice(`报告已批准，但对外版生成失败：${error instanceof Error ? error.message : String(error)}`, 9000);
        }
        new Notice("报告已批准；level 已写入素养档案，PDF 和对外版已开放。");
        this.refreshViews();
      },
      async (notes) => {
        await requestChanges(this.app, reportPath, "本地导师", notes);
        await updateActivityStatus(this.app, record.folder, "需修改");
        new Notice("已退回修改。");
        this.refreshViews();
      },
    ).open();
  }

  async openReviewPath(reportPath: string, title: string): Promise<void> {
    const review = await readReview(this.app, reportPath);
    if (!review) {
      new Notice("这份报告没有审核记录；旧报告可以直接导出 PDF，新报告请重新生成。");
      return;
    }
    new ReviewModal(
      this.app,
      review,
      title,
      async (decisions, notes) => {
        await approveReport(this.app, this.settings, reportPath, decisions, {
          reviewer: "本地导师",
          notes,
        });
        if (review.participants?.length) {
          try {
            const internal = await readText(this.app, reportPath);
            const dir = reportPath.split("/").slice(0, -1).join("/");
            const externalName = reportPath.split("/").pop()?.replace(/\.md$/i, "") + "_对外.md";
            await writeExternalReport(this.app, this.settings, internal, dir, review.participants, externalName);
          } catch (error) {
            new Notice(`对外版生成失败：${error instanceof Error ? error.message : String(error)}`, 8000);
          }
        }
        new Notice("报告已批准；level 已写入素养档案，PDF 已开放。");
        this.refreshViews();
      },
      async (notes) => {
        await requestChanges(this.app, reportPath, "本地导师", notes);
        new Notice("已退回修改。");
        this.refreshViews();
      },
    ).open();
  }

  async openPendingReviews(): Promise<void> {
    const activities = await this.getActivities();
    const items: PendingReviewItem[] = [];
    const seen = new Set<string>();
    for (const activity of activities) {
      const reportPath = await findActivityReportPath(this.app, activity);
      if (!reportPath || seen.has(reportPath)) continue;
      const review = await readReview(this.app, reportPath);
      if (!review || review.status !== "pending_review") continue;
      seen.add(reportPath);
      items.push({
        title: activity.meta.title,
        subtitle: `${activity.meta.series || "暂不归属"} · ${activity.meta.date}`,
        open: () => void this.openReview(activity),
      });
    }
    // 项目/学期阶段报告：按审核 sidecar 扫描
    for (const file of this.app.vault.getFiles()) {
      if (!file.path.endsWith(".md") || seen.has(file.path) || !this.isReportPath(file.path)) continue;
      const review = await readReview(this.app, file.path);
      if (!review || review.status !== "pending_review") continue;
      seen.add(file.path);
      items.push({
        title: file.basename,
        subtitle: "项目 / 阶段 / 学期报告",
        open: () => void this.openReviewPath(file.path, file.basename),
      });
    }
    new PendingReviewsModal(this.app, items).open();
  }

  async runStageReport(): Promise<void> {
    const students = await listStudents(this.app, this.settings);
    if (!students.length) {
      new Notice("还没有同学。先在「新建行动」里填写参与同学，或运行「创建数据目录结构」。");
      return;
    }
    new StageReportModal(this.app, students, (student, period) => {
      void (async () => {
        const ok = await this.confirm(
          `将为「${student}」汇总跨行动证据并发送到 AI 服务，生成阶段性成长报告。`,
        );
        if (!ok) return;
        let reportPath = "";
        await this.withProgress("生成阶段性成长报告", async (progress) => {
          const result = await generateStageReport(this.app, this.settings, student, period, progress);
          reportPath = result.reportPath;
        });
        await syncAllRelations(this.app, this.settings);
        this.refreshViews();
        if (reportPath && this.settings.autoOpenReport) {
          await openFile(this.app, reportPath);
        }
      })();
    }).open();
  }

  async runSeriesReport(presetSeries?: string): Promise<void> {
    const activities = await this.getActivities();
    const allGroups = groupActionsBySeries(activities.map((activity) => activity.meta));
    const groups = presetSeries
      ? allGroups.filter((group) => group.name === presetSeries)
      : allGroups;
    if (!groups.length) {
      new Notice("还没有可生成报告的项目。先给行动选择归属项目，或新建项目。");
      return;
    }
    const students = await listStudents(this.app, this.settings);
    if (!students.length) {
      new Notice("还没有学生。先在行动笔记里填写 participants，或新建同学。");
      return;
    }
    new SeriesReportModal(
      this.app,
      groups.map((group) => ({ id: group.id, name: group.name, count: group.actions.length })),
      students,
      (series, student) => {
        void (async () => {
          const ok = await this.confirm(
            `将把「${series}」中 ${student} 的多次行动证据发送到 AI 服务，生成项目报告。`,
          );
          if (!ok) return;
          let reportPath = "";
          await this.withProgress("生成项目报告", async (progress) => {
            const result = await generateSeriesReport(this.app, this.settings, series, student, progress);
            reportPath = result.reportPath;
          });
          await syncAllRelations(this.app, this.settings);
          this.refreshViews();
          if (reportPath && this.settings.autoOpenReport) {
            await openFile(this.app, reportPath);
          }
        })();
      },
      presetSeries,
    ).open();
  }

  async runProjectOverview(projectName: string): Promise<void> {
    const ok = await this.confirm(
      `将把「${projectName}」全部同学、全部行动的证据汇总成项目总报告，并生成内部版与对外版。`,
    );
    if (!ok) return;
    let reportPath = "";
    await this.withProgress("生成项目总报告", async (progress) => {
      const result = await generateProjectOverviewReport(this.app, this.settings, projectName, "", progress);
      reportPath = result.reportPath;
    });
    await syncAllRelations(this.app, this.settings);
    this.refreshViews();
    if (reportPath && this.settings.autoOpenReport) await openFile(this.app, reportPath);
  }

  async runTermOverview(): Promise<void> {
    new OverviewReportModal(this.app, (period) => {
      void (async () => {
        const ok = await this.confirm(
          `将把「${period}」全部项目、全部同学的行动证据汇总成总报告，并生成内部版与对外版。`,
        );
        if (!ok) return;
        let reportPath = "";
        await this.withProgress("生成学期/学年总报告", async (progress) => {
          const result = await generateTermOverviewReport(this.app, this.settings, period, progress);
          reportPath = result.reportPath;
        });
        await syncAllRelations(this.app, this.settings);
        this.refreshViews();
        if (reportPath && this.settings.autoOpenReport) await openFile(this.app, reportPath);
      })();
    }).open();
  }

  async runGetnoteSync(): Promise<void> {
    if (this.getnoteSyncRunning) {
      new Notice("得到同步正在进行中，请等这次完成。");
      return;
    }
    if (!this.settings.getnoteApiKey.trim() || !this.settings.getnoteClientId.trim()) {
      new Notice(
        "还没有配置得到大脑 API Key / Client ID。\n设置 → 素养评估 → 得到大脑；OpenAPI 需要得到大脑会员。",
        10_000,
      );
      return;
    }
    this.getnoteSyncRunning = true;
    try {
      await this.withProgress("同步得到录音", async (progress) => {
        const summary = await importGetnoteRecordings(this.app, this.settings, progress);
        const errors = summary.errors.slice(0, 3);
        const detail = errors.length ? `\n\n${errors.join("\n")}` : "";
        new Notice(
          `得到同步完成：读取 ${summary.fetched}，暂存 ${summary.staged}，匹配 ${summary.matched}，待匹配 ${summary.pending}，失败 ${summary.failed}。${detail}`,
          30_000,
        );
        if (summary.pending) {
          new Notice("未匹配的笔记留在 05_导入/得到/，可补行动信息后再同步。", 10_000);
        }
        if (summary.failed) {
          new Notice("失败明细已写入 05_导入/得到/上次同步错误.md。", 10_000);
        }
      });
      await syncAllRelations(this.app, this.settings);
      this.refreshViews();
    } finally {
      this.getnoteSyncRunning = false;
    }
  }

  async testGetnoteConnection(): Promise<number> {
    return testGetnote(this.settings);
  }

  async openGetnoteCatalog(): Promise<void> {
    const path = `${this.settings.dataRoot}/${FOLDERS.imports}/得到/00_得到导入总目录.md`;
    if (!(await pathExists(this.app, path))) {
      new Notice("还没有得到导入总目录；先点一次「同步得到」。");
      return;
    }
    await openFile(this.app, path);
  }

  private isReportPath(path: string): boolean {
    if (/教学反馈|审核\.json/.test(path)) return false;
    return /\/报告\//.test(path) || /\/学期报告\//.test(path) || /行动成长报告|项目成长报告|系列成长报告|阶段成长报告|总报告/.test(path);
  }

  async exportActiveReportPdf(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file || !this.isReportPath(file.path)) {
      new Notice("先打开一份行动/项目/阶段成长报告，再导出 PDF。");
      return;
    }
    await this.exportPdf(file.path);
  }

  async exportPdf(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile)) {
      new Notice("找不到这份报告文件。");
      return;
    }
    const review = await readReview(this.app, path);
    if (review && !isApproved(review)) {
      new Notice("这份报告还没有通过本地导师审核，PDF 暂不可导出。请先点「审核报告」。", 8000);
      return;
    }
    await openFile(this.app, file.path);
    await new Promise((resolve) => window.setTimeout(resolve, 500));
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) {
      new Notice("请先以 Markdown 视图打开报告，再导出 PDF。");
      return;
    }
    const commands = (this.app as unknown as { commands: { executeCommandById(id: string): boolean } }).commands;
    const ok = commands.executeCommandById("workspace:export-pdf");
    if (!ok) {
      new Notice("Obsidian 没有找到「导出为 PDF」命令；请确认版本支持。", 8000);
      return;
    }
    const reportFolder = normalizePath(path).split("/").slice(0, -1).join("/");
    await writeText(this.app, `${reportFolder}/.pdf-exported`, `${new Date().toISOString()}\n`);
    this.refreshViews();
  }

  async archiveActivity(record: ActivityRecord): Promise<void> {
    const reportPath = await findActionProcessReportPath(this.app, record);
    if (!reportPath) {
      new Notice("还没有生成行动过程记录，不能归档。", 8000);
      return;
    }
    const ok = await this.confirm(
      `归档「${record.meta.title}」后，它会从右侧列表消失；行动文件和报告仍保留在目录里。`,
    );
    if (!ok) return;
    await updateActivityStatus(this.app, record.folder, "已归档");
    new Notice(`已归档：${record.meta.title}`);
    this.refreshViews();
  }

  async createDataStructure(silent = false): Promise<void> {
    try {
      await ensureDataStructure(this.app, this.settings);
      await syncAllRelations(this.app, this.settings);
      if (!silent) new Notice("目录结构已准备好，双链关系已同步。");
    } catch (error) {
      new Notice(`初始化目录失败：${error instanceof Error ? error.message : String(error)}`, 8000);
    }
  }

  async submitSyncedReport(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("请先打开一份报告。");
      return;
    }
    const entityId = this.settings.syncReportIds?.[file.path];
    if (!entityId) {
      new Notice("当前文件没有同步报告记录，请先运行「同步组织数据」。");
      return;
    }
    try {
      const result = await orgSetReportStatus(entityId, "submitted");
      new Notice(`报告已提交审核，revision ${result.revision}。`);
    } catch (error) {
      new Notice(`提交失败：${error instanceof Error ? error.message : String(error)}`, 9000);
    }
  }

  async openSyncConflicts(): Promise<void> {
    const files = (await walkFiles(this.app, this.settings.dataRoot))
      .filter((path) => /同步冲突_\d+\.json$/.test(path))
      .sort();
    const latest = files.pop();
    if (!latest) {
      new Notice("没有同步冲突文件。");
      return;
    }
    await openFile(this.app, latest);
  }

  async syncOrgData(): Promise<void> {
    try {
      const summary = await syncOrganizationData(this.app, this.settings, () => this.saveSettings());
      let docs = { pushed: 0, pulled: 0 };
      try {
        docs = await syncReportDocuments(this.app, this.settings);
      } catch (error) {
        new Notice(`学习故事/项目报告同步失败：${error instanceof Error ? error.message : String(error)}`, 8000);
      }
      await syncAllRelations(this.app, this.settings);
      new Notice(
        `组织数据同步完成：学生 ${summary.students}，项目 ${summary.projects}，行动 ${summary.actions}，小组 ${summary.groups}，报告 ${summary.reports}，冲突 ${summary.conflicts}；学习故事/项目报告 上传 ${docs.pushed}、拉取 ${docs.pulled}。`,
        12000,
      );
      this.refreshViews();
    } catch (error) {
      new Notice(`组织数据同步失败：${error instanceof Error ? error.message : String(error)}`, 10000);
    }
  }

  async syncRelations(): Promise<void> {
    try {
      await syncAllRelations(this.app, this.settings);
      new Notice("双链关系已同步。");
      this.refreshViews();
    } catch (error) {
      new Notice(`同步双链失败：${error instanceof Error ? error.message : String(error)}`, 8000);
    }
  }

  async normalizeActionSequences(): Promise<void> {
    try {
      const changed = await normalizeActionNumbers(this.app, this.settings);
      await syncAllRelations(this.app, this.settings);
      new Notice(changed ? `已规范化 ${changed} 个行动编号。` : "行动编号已符合规范。");
      this.refreshViews();
    } catch (error) {
      new Notice(`规范化行动编号失败：${error instanceof Error ? error.message : String(error)}`, 8000);
    }
  }

  async normalizeFilenames(): Promise<void> {
    try {
      const changed = await normalizeEntityFilenames(this.app, this.settings);
      await syncAllRelations(this.app, this.settings);
      new Notice(changed ? `已规范化 ${changed} 个文件名。` : "文件名已符合规范。");
      this.refreshViews();
    } catch (error) {
      new Notice(`规范化文件名失败：${error instanceof Error ? error.message : String(error)}`, 8000);
    }
  }

  async testAiConnection(): Promise<void> {
    await testConnection(this.settings);
  }

  private async testAiConnectionNotice(): Promise<void> {
    const notice = new Notice("正在测试 AI 连接…", 0);
    try {
      await this.testAiConnection();
      notice.hide();
      new Notice("AI 连接成功。");
    } catch (error) {
      notice.hide();
      new Notice(error instanceof Error ? error.message : String(error), 8000);
    }
  }

  /* ---------------- 工具 ---------------- */

  private async withProgress(title: string, task: (progress: ProgressModal) => Promise<void>): Promise<void> {
    const modal = new ProgressModal(this.app, title);
    modal.open();
    try {
      await task(modal);
      modal.setStatus("完成。");
      window.setTimeout(() => modal.close(), 1600);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      modal.setStatus(`失败：${message}`);
      new Notice(message, 10_000);
    }
  }

  private confirm(message: string): Promise<boolean> {
    if (!this.settings.confirmBeforeUpload) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      new ConfirmUploadModal(this.app, message, resolve).open();
    });
  }

  private async getActiveActivity(): Promise<ActivityRecord | null> {
    const file = this.app.workspace.getActiveFile();
    if (!file) return null;
    const folder = this.activityFolderOfPath(file.path);
    if (!folder) return null;
    return readActivity(this.app, folder);
  }

  private activityFolderOfPath(path: string): string | null {
    const normalized = normalizePath(path);
    const root = normalizePath(this.settings.dataRoot);
    // 新库使用 01_项目；旧库的 01_系列 仍可定位。
    for (const folderName of [FOLDERS.series, LEGACY_PROJECT_FOLDER, LEGACY_SERIES_FOLDER]) {
      const seriesMarker = `${root}/${folderName}/`;
      const seriesIndex = normalized.indexOf(seriesMarker);
      if (seriesIndex < 0) continue;
      const rest = normalized.slice(seriesIndex + seriesMarker.length);
      const parts = rest.split("/");
      const actionIndex = Math.max(
        parts.indexOf(ACTIONS_SUBFOLDER),
        parts.indexOf(LEGACY_ACTIONS_SUBFOLDER),
      );
      if (actionIndex >= 1 && parts.length > actionIndex + 1) {
        return `${seriesMarker}${parts.slice(0, actionIndex + 2).join("/")}`;
      }
    }

    // 兼容旧版 01_行动
    const legacyMarker = `${root}/01_行动/`;
    const legacyIndex = normalized.indexOf(legacyMarker);
    if (legacyIndex < 0) return null;
    const rest = normalized.slice(legacyIndex + legacyMarker.length);
    const folderName = rest.split("/")[0];
    if (!folderName) return null;
    return `${legacyMarker}${folderName}`;
  }

  private async runOnActive(action: (record: ActivityRecord) => Promise<void>): Promise<void> {
    const record = await this.getActiveActivity();
    if (!record) {
      new Notice("先打开一个行动笔记（01_项目/…/行动/…/行动名称.md；旧库 01_系列 也兼容），或在右侧栏的操作按钮里选择行动。");
      return;
    }
    await action(record);
  }

  private async runFolder(folder: string, action: (record: ActivityRecord) => Promise<void>): Promise<void> {
    const record = await readActivity(this.app, folder);
    if (!record) {
      new Notice("读不到行动笔记。");
      return;
    }
    await action(record);
  }

}
