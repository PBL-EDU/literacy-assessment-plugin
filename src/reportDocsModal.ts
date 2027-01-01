import { App, Modal, Notice, Setting } from "obsidian";
import type { ActivityRecord, AssessmentSettings, LocalLearningStory, LocalProjectReport, SeriesRecord } from "./types";
import {
  LEARNING_STORY_SECTIONS,
  defaultLearningStory,
  defaultProjectReport,
  listLocalStories,
  loadLocalProjectReport,
  saveLocalProjectReport,
  saveLocalStory,
  saveStoryImage,
  uploadLocalProjectReport,
  uploadLocalStory,
} from "./reportDocs";
import { listActivities } from "./vault";
import { orgActive } from "./org";

export class LearningStoryModal extends Modal {
  private story: LocalLearningStory;
  private imageFiles: File[] = [];

  constructor(
    app: App,
    settings: AssessmentSettings,
    private readonly record: ActivityRecord,
    private readonly existing: LocalLearningStory | null,
    private readonly onSaved: () => void,
  ) {
    super(app);
    this.story = existing
      ? JSON.parse(JSON.stringify(existing)) as LocalLearningStory
      : defaultLearningStory(record, settings.orgMemberName || "");
  }

  onOpen(): void {
    this.modalEl.addClass("la-report-doc-modal");
    this.titleEl.setText(this.existing ? "编辑学习故事" : "写学习故事");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: `${this.record.meta.series || "未指定项目"} · ${this.record.meta.title}。学习故事只记录观察、原话和 Aha 时刻，不做 level 评分或评估结论。`,
    });
    new Setting(contentEl).setName("标题").addText((text) =>
      text.setPlaceholder("例如：他问了三次，店主才愿意讲下去").setValue(this.story.title).onChange((value) => {
        this.story.title = value;
      }),
    );
    const grid = contentEl.createDiv({ cls: "la-design-grid" });
    new Setting(grid).setName("发生时间").addText((text) => {
      text.inputEl.type = "date";
      text.setValue(this.story.date || "");
      text.onChange((value) => { this.story.date = value; });
    });
    for (const [key, label] of LEARNING_STORY_SECTIONS) {
      new Setting(contentEl)
        .setName(label)
        .setDesc(key === "next" ? "可选；下一步或还没想明白的问题。" : "")
        .addTextArea((area) => {
          area.setPlaceholder(key === "moment" ? "什么时候、在哪里、有哪些同学、当时在做什么" : key === "aha" ? "一个发现、一个问题、一次尝试或一个转折" : "")
            .setValue(this.story.sections[key] || "")
            .onChange((value) => { this.story.sections[key] = value; });
          area.inputEl.rows = 3;
        });
    }
    new Setting(contentEl)
      .setName("添加图片")
      .setDesc("JPG / PNG / WebP，单张不超过 3 MB；已有图片会保留。")
      .addButton((button) => button.setButtonText("选择图片").onClick(() => fileInput.click()));
    const fileInput = contentEl.createEl("input", { type: "file" });
    fileInput.multiple = true;
    fileInput.accept = "image/jpeg,image/png,image/webp";
    fileInput.addClass("la-hidden-file-input");
    fileInput.onchange = () => {
      const files = Array.from(fileInput.files ?? []);
      this.imageFiles = files.slice(0, Math.max(0, 6 - this.story.images.length));
      new Setting(contentEl).setName(`已选择 ${this.imageFiles.length} 张图片`);
    };
    if (this.story.images.length) {
      contentEl.createEl("p", { cls: "setting-item-description", text: `已有 ${this.story.images.length} 张图片。` });
    }
    new Setting(contentEl)
      .addButton((button) => button.setButtonText("取消").onClick(() => this.close()))
      .addButton((button) =>
        button.setButtonText("保存学习故事").setCta().onClick(async () => {
          button.setDisabled(true);
          try {
            if (!this.story.title.trim()) { new Notice("先填写学习故事标题。"); return; }
            this.story.participants = [...this.record.meta.participants];
            for (const [index, file] of this.imageFiles.entries()) {
              const image = await saveStoryImage(this.app, this.record, this.story.storyId, file, this.story.images.length + index);
              this.story.images.push(image);
            }
            await saveLocalStory(this.app, this.record, this.story);
            if (orgActive()) {
              try {
                await uploadLocalStory(this.app, this.record, this.story);
                new Notice("学习故事已保存并同步到服务器。", 6000);
              } catch (error) {
                new Notice(`学习故事已保存到本地，但同步失败：${error instanceof Error ? error.message : String(error)}`, 9000);
              }
            } else {
              new Notice("学习故事已保存到本地。加入组织后可同步到服务器。", 6000);
            }
            this.onSaved();
            this.close();
          } catch (error) {
            new Notice(`保存学习故事失败：${error instanceof Error ? error.message : String(error)}`, 9000);
          } finally {
            button.setDisabled(false);
          }
        }),
      );
  }

  onClose(): void { this.contentEl.empty(); }
}

export class LearningStoriesModal extends Modal {
  constructor(
    app: App,
    private readonly settings: AssessmentSettings,
    private readonly record: ActivityRecord,
    private readonly refresh: () => void,
  ) { super(app); }

  async onOpen(): Promise<void> {
    this.titleEl.setText("学习故事");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `${this.record.meta.series || "未指定项目"} · ${this.record.meta.title}` });
    const stories = await listLocalStories(this.app, this.record);
    if (!stories.length) contentEl.createEl("p", { cls: "la-hint", text: "还没有学习故事。写一条记录一次 Aha 时刻或观察。" });
    for (const story of stories) {
      const row = contentEl.createDiv({ cls: "la-step-card" });
      const title = row.createEl("button", { cls: "la-btn", text: `${story.date || "日期未填"} · ${story.title || "未命名学习故事"}` });
      title.onclick = () => {
        this.close();
        new LearningStoryModal(this.app, this.settings, this.record, story, this.refresh).open();
      };
    }
    new Setting(contentEl)
      .addButton((button) => button.setButtonText("写一条学习故事").setCta().onClick(() => {
        this.close();
        new LearningStoryModal(this.app, this.settings, this.record, null, this.refresh).open();
      }))
      .addButton((button) => button.setButtonText("关闭").onClick(() => this.close()));
  }

  onClose(): void { this.contentEl.empty(); }
}

export class ProjectReportModal extends Modal {
  private report: LocalProjectReport;
  private coverFile: File | null = null;

  constructor(
    app: App,
    private readonly settings: AssessmentSettings,
    private readonly project: SeriesRecord,
    private readonly onSaved: () => void,
  ) { super(app); this.report = defaultProjectReport(project); }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("la-report-doc-modal");
    this.titleEl.setText("编辑项目报告");
    const { contentEl } = this;
    contentEl.empty();
    const existing = await loadLocalProjectReport(this.app, this.project);
    if (existing) this.report = existing;
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "项目报告是项目目录页：这里只维护封面、简介和精选学习故事；行动记录和学生成长报告由服务器自动聚合。",
    });
    new Setting(contentEl).setName("项目报告标题").addText((text) =>
      text.setValue(this.report.title).onChange((value) => { this.report.title = value; }),
    );
    new Setting(contentEl).setName("一句话介绍").addText((text) =>
      text.setPlaceholder("例如：一次从桌游到京西稻的设计旅程").setValue(this.report.tagline).onChange((value) => { this.report.tagline = value; }),
    );
    new Setting(contentEl).setName("项目简介").addTextArea((area) => {
      area.setValue(this.report.intro).onChange((value) => { this.report.intro = value; });
      area.inputEl.rows = 8;
    });
    new Setting(contentEl).setName("封面图片").setDesc("可选；JPG/PNG/WebP，单张不超过 3 MB").addButton((button) =>
      button.setButtonText("选择封面").onClick(() => fileInput.click()),
    );
    const fileInput = contentEl.createEl("input", { type: "file" });
    fileInput.accept = "image/jpeg,image/png,image/webp";
    fileInput.addClass("la-hidden-file-input");
    fileInput.onchange = () => { this.coverFile = fileInput.files?.[0] ?? null; };
    if (this.report.cover?.dataPath) contentEl.createEl("p", { cls: "setting-item-description", text: "已有封面；重新选择会替换。" });
    contentEl.createEl("h3", { text: "精选学习故事" });
    const stories: LocalLearningStory[] = [];
    for (const activity of await listActivities(this.app, this.settings)) {
      if (activity.meta.series_id !== this.project.meta.series_id) continue;
      stories.push(...await listLocalStories(this.app, activity));
    }
    if (!stories.length) contentEl.createEl("p", { cls: "la-hint", text: "还没有学习故事；可以先在行动里写学习故事，再回来精选。" });
    for (const story of stories) {
      new Setting(contentEl)
        .setName(`${story.date || "日期未填"} · ${story.title || "未命名学习故事"}`)
        .addToggle((toggle) =>
          toggle.setValue(this.report.featuredRecordIds.includes(story.serverId || story.storyId)).onChange((value) => {
            const id = story.serverId || story.storyId;
            if (value && !this.report.featuredRecordIds.includes(id)) this.report.featuredRecordIds.push(id);
            if (!value) this.report.featuredRecordIds = this.report.featuredRecordIds.filter((item) => item !== id);
          }),
        );
    }
    new Setting(contentEl)
      .addButton((button) => button.setButtonText("取消").onClick(() => this.close()))
      .addButton((button) =>
        button.setButtonText("保存项目报告").setCta().onClick(async () => {
          button.setDisabled(true);
          try {
            if (!this.report.title.trim()) { new Notice("先填写项目报告标题。"); return; }
            await saveLocalProjectReport(this.app, this.settings, this.project, this.report, this.coverFile ?? undefined);
            if (orgActive()) {
              try {
                await uploadLocalProjectReport(this.app, this.settings, this.project, this.report);
                new Notice("项目报告已保存并同步到服务器。", 6000);
              } catch (error) {
                new Notice(`项目报告已保存到本地，但同步失败：${error instanceof Error ? error.message : String(error)}`, 9000);
              }
            } else {
              new Notice("项目报告已保存到本地。加入组织后可同步到服务器。", 6000);
            }
            this.onSaved();
            this.close();
          } catch (error) {
            new Notice(`保存项目报告失败：${error instanceof Error ? error.message : String(error)}`, 9000);
          } finally {
            button.setDisabled(false);
          }
        }),
      );
  }

  onClose(): void { this.contentEl.empty(); }
}
