import { App, FuzzySuggestModal, Modal, Notice, Setting } from "obsidian";
import type { AssessmentSettings } from "./types";
import { splitFrontmatter } from "./core";
import { findActionProcessReportPath, listActivities, readText } from "./vault";
import { imageToDataUrl } from "./publicMedia";
import { isApproved, readReview } from "./review";
import { readProfile } from "./profile";
import { listStudents } from "./stage";
import { getAliasMap } from "./external";
import { orgCreatePublication, orgMyPublications, orgReviewPublication } from "./org";

interface PublicDraft {
  title: string;
  summary: string;
  visibility: "public" | "unlisted";
  consent: boolean;
  type: "project" | "action" | "action_process" | "student";
  sourceId: string;
  sourceVersion: string;
  snapshot: Record<string, unknown>;
}

function firstHeading(body: string, fallback: string): string {
  const match = /^#\s+(.+)$/m.exec(body);
  return (match?.[1] ?? fallback).trim();
}

function firstParagraph(body: string): string {
  const lines = body.split(/\r?\n/);
  for (const line of lines) {
    const text = line.trim();
    if (text && !text.startsWith("#") && !text.startsWith("|") && !text.startsWith(">") && !text.startsWith("-")) {
      return text.slice(0, 500);
    }
  }
  return "";
}

function buildSections(body: string): Array<{ title: string; body: string }> {
  const sections: Array<{ title: string; body: string }> = [];
  const matches = [...body.matchAll(/^##\s+(.+)$/gm)];
  for (let i = 0; i < matches.length; i += 1) {
    const title = (matches[i][1] ?? "").trim();
    if (/审核|内部|证据|观察|学员|学生|参与者|反馈|风险|索引/.test(title)) continue;
    if (!/项目|背景|概述|行动|过程|发现|成长|变化|复盘|下一步|结果|影响|计划|目标|进展|建议/.test(title)) continue;
    const start = (matches[i].index ?? 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index ?? body.length : body.length;
    const content = body.slice(start, end).replace(/^#+\s+/gm, "").trim();
    if (content) sections.push({ title, body: content.slice(0, 6000) });
  }
  return sections.slice(0, 12);
}

function parseDraft(markdown: string, path: string, settings: AssessmentSettings): PublicDraft {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const fm = (key: string): string => {
    const match = new RegExp(`^${key}\\s*:\\s*(.+)$`, "im").exec(frontmatter);
    return match ? match[1].replace(/^["']|["']$/g, "").trim() : "";
  };
  const reportType = fm("type");
  const type: "project" | "action" = reportType === "stage-report" || reportType === "overview-report" ? "project" : "action";
  const title = fm("title") || firstHeading(body, path.split("/").pop()?.replace(/\.md$/, "") || "公开报告");
  return {
    title,
    summary: firstParagraph(body).slice(0, 1000),
    visibility: "public",
    consent: false,
    type,
    sourceId: path,
    sourceVersion: String(Date.now()),
    snapshot: {
      organization: settings.orgName,
      projectName: fm("project") || fm("series"),
      teamName: settings.orgTeamName,
      summary: firstParagraph(body).slice(0, 1000),
      sections: buildSections(body),
    },
  };
}

async function redactPublicSnapshot(
  app: App,
  settings: AssessmentSettings,
  snapshot: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const names = await listStudents(app, settings);
  const aliases = await getAliasMap(app, settings, names);
  const sorted = [...aliases.keys()].sort((a, b) => b.length - a.length);
  const replace = (value: unknown): unknown => {
    if (typeof value === "string") {
      let text = value
        .replace(/!\[\[[^\]]+\]\]/g, "（图片略）")
        .replace(/\[\[[^\]]*\/03_学员\/[^\]]*\]\]/g, "（同学）");
      for (const name of sorted) text = text.split(name).join(aliases.get(name) ?? "同学");
      return text;
    }
    if (Array.isArray(value)) return value.map(replace);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = replace(item);
      return out;
    }
    return value;
  };
  return replace(snapshot) as Record<string, unknown>;
}

export class PublicReportModal extends Modal {
  private title: string;
  private summary: string;
  private visibility: "public" | "unlisted" = "public";
  private consent = false;

  constructor(
    app: App,
    private readonly draft: PublicDraft,
    private readonly onSubmit: (draft: PublicDraft) => Promise<void>,
  ) {
    super(app);
    this.title = draft.title;
    this.summary = draft.summary;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "提交公开审核" });
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "公开页是审核后的快照。请确认已取得监护人公开授权，且不包含可识别人脸、原始录音和完整内部报告。",
    });
    new Setting(contentEl)
      .setName("公开标题")
      .addText((text) => text.setValue(this.title).onChange((value) => (this.title = value.trim())));
    new Setting(contentEl)
      .setName("公开摘要")
      .addTextArea((area) => {
        area.setValue(this.summary).onChange((value) => (this.summary = value.trim()));
        area.inputEl.rows = 4;
      });
    new Setting(contentEl)
      .setName("可见性")
      .setDesc("公开目录允许搜索；仅分享链接不会被收录。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("unlisted", "仅分享链接")
          .addOption("public", "公开目录")
          .setValue(this.visibility)
          .onChange((value) => (this.visibility = value === "public" ? "public" : "unlisted")),
      );
    new Setting(contentEl)
      .setName("监护人公开授权")
      .setDesc("必须由团队/导师确认已取得授权。没有授权不能发布。")
      .addToggle((toggle) => toggle.setValue(false).onChange((value) => (this.consent = value)));
    const sections = (this.draft.snapshot.sections ?? []) as Array<{
      images?: Array<{ src?: string; alt?: string; publicVisible?: boolean }>;
    }>;
    const images = sections.flatMap((section) => section.images ?? []).filter((image) => image.src);
    if (images.length) {
      contentEl.createEl("h3", { text: "公开图片审核" });
      contentEl.createEl("p", {
        cls: "setting-item-description",
        text: "取消勾选后，图片仍作为评估证据保留，但公开页显示“由于隐私，照片暂不显示”。",
      });
      for (const image of images) {
        const row = contentEl.createDiv({ cls: "la-public-image-review" });
        const preview = row.createEl("img");
        preview.src = image.src ?? "";
        preview.style.width = "80px";
        preview.style.height = "60px";
        preview.style.objectFit = "cover";
        preview.style.marginRight = "10px";
        const label = row.createEl("label");
        const checkbox = label.createEl("input");
        checkbox.type = "checkbox";
        checkbox.checked = image.publicVisible !== false;
        checkbox.onchange = () => {
          image.publicVisible = checkbox.checked;
        };
        label.createSpan({ text: `允许公开：${image.alt || "照片"}` });
      }
    }

    new Setting(contentEl)
      .addButton((button) => button.setButtonText("取消").onClick(() => this.close()))
      .addButton((button) =>
        button
          .setButtonText("提交组织管理员审核")
          .setCta()
          .onClick(async () => {
            if (!this.title) {
              new Notice("请填写公开标题。");
              return;
            }
            if (!this.consent) {
              new Notice("请先确认监护人公开授权。");
              return;
            }
            button.setDisabled(true);
            try {
              await this.onSubmit({
                ...this.draft,
                title: this.title,
                summary: this.summary,
                visibility: this.visibility,
                consent: this.consent,
                snapshot: { ...this.draft.snapshot, summary: this.summary },
              });
              this.close();
            } catch (error) {
              new Notice(error instanceof Error ? error.message : String(error), 9000);
            } finally {
              button.setDisabled(false);
            }
          }),
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export async function preparePublicReport(app: App, settings: AssessmentSettings): Promise<void> {
  const file = app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("请先打开一份项目报告或行动报告。", 8000);
    return;
  }
  if (!isApproved(await readReview(app, file.path))) {
    new Notice("这份报告还没有通过内部审核，不能生成公开版。", 8000);
    return;
  }
  const markdown = await readText(app, file.path);
  const draft = parseDraft(markdown, file.path, settings);
  new PublicReportModal(app, draft, async (value) => {
    const publication = await orgCreatePublication({
      type: value.type,
      title: value.title,
      summary: value.summary,
      visibility: value.visibility,
      consentStatus: "confirmed",
      consent: { scope: "项目/行动公开报告", method: "团队/导师确认", obtainedBy: settings.orgMemberName, obtainedAt: new Date().toISOString() },
      sourceId: value.sourceId,
      sourceVersion: value.sourceVersion,
      snapshot: await redactPublicSnapshot(app, settings, value.snapshot),
    });
    new Notice(`已提交组织管理员审核：${publication.title}`, 8000);
  }).open();
}

function parseActionProcessSections(markdown: string): Array<{ title: string; body: string; items: string[]; images: string[] }> {
  const matches = [...markdown.matchAll(/^##\s+(第\s*\d+\s*步[：:]\s*.+)$/gm)];
  const sections: Array<{ title: string; body: string; items: string[]; images: string[] }> = [];
  for (let i = 0; i < matches.length; i += 1) {
    const title = (matches[i][1] ?? "").trim();
    const start = (matches[i].index ?? 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index ?? markdown.length : markdown.length;
    let body = markdown.slice(start, end).trim();
    const images = [...body.matchAll(/!\[\[([^\]]+)\]\]/g)]
      .map((match) => (match[1] ?? "").split("|")[0]?.trim() ?? "")
      .filter(Boolean);
    body = body.replace(/!\[\[[^\]]+\]\]/g, "").trim();
    let items: string[] = [];
    const momentIndex = body.indexOf("### 孩子的声音和行动");
    if (momentIndex >= 0) {
      const after = body.slice(momentIndex + "### 孩子的声音和行动".length);
      const nextHeading = after.search(/\n##\s+/);
      const block = nextHeading >= 0 ? after.slice(0, nextHeading) : after;
      items = block.split(/\r?\n/).map((line) => line.replace(/^-\s*/, "").trim()).filter(Boolean);
      body = body.slice(0, momentIndex).trim();
    }
    sections.push({ title, body, items, images });
  }
  return sections;
}

export async function prepareActionProcessPublicReport(
  app: App,
  settings: AssessmentSettings,
  record: import("./types").ActivityRecord,
): Promise<void> {
  if (!settings.orgRefreshToken) {
    new Notice("请先加入组织并登录，才能提交管理员审核。", 8000);
    return;
  }
  const reportPath = await findActionProcessReportPath(app, record);
  if (!reportPath) {
    new Notice("请先生成行动过程记录，再提交审核。", 8000);
    return;
  }
  const markdown = await readText(app, reportPath);
  const titleMatch = /^#\s+(.+)$/m.exec(markdown);
  const title = (titleMatch?.[1] ?? record.meta.title).trim();
  const summary = firstParagraph(markdown);
  const sections = parseActionProcessSections(markdown);
  const mentorIndex = markdown.search(/^##\s+导师反馈/m);
  const mentorBody = mentorIndex >= 0
    ? markdown.slice(mentorIndex).replace(/^##\s+导师反馈/, "").split(/\r?\n---\r?\n/)[0].trim().slice(0, 3000)
    : "";
  const publicSections: Array<{ title: string; body: string; items: string[]; images: Array<{ src: string; alt: string; publicVisible: boolean }> }> = [];
  let imageCount = 0;
  for (const section of sections) {
    const encoded: Array<{ src: string; alt: string; publicVisible: boolean }> = [];
    for (const path of section.images) {
      if (imageCount >= 8) break;
      const src = await imageToDataUrl(app, path);
      if (!src) continue;
      encoded.push({ src, alt: path.split("/").pop() ?? "行动照片", publicVisible: true });
      imageCount += 1;
    }
    publicSections.push({
      title: section.title,
      body: section.body,
      items: section.items,
      images: encoded,
    });
  }
  const snapshot = {
    organization: settings.orgName,
    projectName: record.meta.series,
    teamName: settings.orgTeamName,
    activityDate: record.meta.date,
    summary,
    mentorFeedback: mentorBody,
    sections: [
      { title: "这次行动", body: summary },
      ...publicSections,
      ...(mentorBody ? [{ title: "导师反馈", body: mentorBody }] : []),
    ],
  };
  const draft: PublicDraft = {
    title,
    summary,
    visibility: "public",
    consent: false,
    type: "action_process",
    sourceId: reportPath,
    sourceVersion: String(Date.now()),
    snapshot: await redactPublicSnapshot(app, settings, snapshot as Record<string, unknown>),
  };
  new PublicReportModal(app, draft, async (value) => {
    const publication = await orgCreatePublication({
      type: "action_process",
      title: value.title,
      summary: value.summary,
      visibility: "public",
      consentStatus: "confirmed",
      consent: {
        scope: "行动过程记录公开",
        method: "导师确认",
        obtainedBy: settings.orgMemberName,
        obtainedAt: new Date().toISOString(),
      },
      sourceId: value.sourceId,
      sourceVersion: value.sourceVersion,
      projectName: record.meta.series,
      activityDate: record.meta.date,
      snapshot: value.snapshot,
    });
    new Notice(`已提交组织管理员审核：${publication.title}`, 8000);
  }).open();
}

class StudentSuggestModal extends FuzzySuggestModal<string> {
  constructor(
    app: App,
    private readonly students: string[],
    private readonly onChoose: (student: string) => void,
  ) {
    super(app);
    this.setPlaceholder("选择要生成公开档案的同学");
  }

  getItems(): string[] {
    return this.students;
  }

  getItemText(item: string): string {
    return item;
  }

  onChooseItem(item: string): void {
    this.onChoose(item);
  }
}

export async function prepareStudentPublicReport(app: App, settings: AssessmentSettings): Promise<void> {
  if (!settings.orgName) {
    new Notice("请先加入组织并选择一线团队。", 8000);
    return;
  }
  const students = await listStudents(app, settings);
  if (!students.length) {
    new Notice("还没有同学档案。", 8000);
    return;
  }
  new StudentSuggestModal(app, students, (student) => {
    void (async () => {
      const [profile, activities] = await Promise.all([
        readProfile(app, settings, student),
        listActivities(app, settings),
      ]);
      const levels = profile.levels.map((level) => `${level.goal} ${level.level}`).slice(0, 20);
      const related = activities.filter((activity) => activity.meta.participants.includes(student));
      const actions = related.map((activity) => `${activity.meta.date} ${activity.meta.title}`).slice(0, 20);
      const latest = profile.challenges[profile.challenges.length - 1];
      const summary = latest?.challenge || (levels.length ? levels.slice(0, 5).join("；") : "一位同学正在发生的成长故事。");
      const draft: PublicDraft = {
        title: "一位同学的成长故事",
        summary,
        visibility: "unlisted",
        consent: false,
        type: "student",
        sourceId: "student-profile",
        sourceVersion: String(Date.now()),
        snapshot: {
          organization: settings.orgName,
          projectName: "白日梦行动",
          teamName: settings.orgTeamName,
          summary,
          sections: [
            { title: "我的成长轨迹", body: levels.join("\n") || "正在积累中。" },
            { title: "我参与的行动", body: actions.join("\n") || "正在积累中。" },
            { title: "我的发现", body: latest ? `${latest.challenge}\n${latest.fromLevel} → ${latest.toLevel}` : "继续观察。" },
          ],
        },
      };
      new PublicReportModal(app, draft, async (value) => {
        const publication = await orgCreatePublication({
          type: value.type,
          title: value.title,
          summary: value.summary,
          visibility: value.visibility,
          consentStatus: "confirmed",
          consent: { scope: "同学公开档案", method: "团队/导师确认", obtainedBy: settings.orgMemberName, obtainedAt: new Date().toISOString() },
          sourceId: value.sourceId,
          sourceVersion: value.sourceVersion,
          snapshot: await redactPublicSnapshot(app, settings, value.snapshot),
        });
        new Notice(`已提交组织管理员审核：${publication.title}`, 8000);
      }).open();
    })();
  }).open();
}

export class PublicReviewModal extends Modal {
  constructor(
    app: App,
    private readonly rows: Awaited<ReturnType<typeof orgMyPublications>>,
    private readonly refresh: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "一线团队公开报告审核" });
    const submitted = this.rows.filter((row) => row.status === "submitted");
    if (!submitted.length) {
      contentEl.createEl("p", { cls: "la-hint", text: "没有待审核的公开报告。" });
      return;
    }
    for (const row of submitted) {
      const box = contentEl.createDiv({ cls: "la-publication-review-row" });
      box.createEl("b", { text: row.title });
      box.createEl("small", { text: ` ${row.type === "project" ? "项目报告" : row.type === "student" ? "同学档案" : "行动报告"} · ${row.visibility}` });
      if (row.snapshot?.summary) box.createEl("p", { text: row.snapshot.summary });
      if (row.snapshot?.sections?.length) {
        const details = box.createEl("details");
        details.createEl("summary", { text: "查看公开正文" });
        for (const section of row.snapshot.sections) {
          details.createEl("h4", { text: section.title ?? "" });
          details.createEl("p", { text: section.body ?? "" });
        }
      }
      box.createEl("button", { text: "审核通过" }).onclick = async () => {
        try {
          await orgReviewPublication(row.id);
          new Notice("已通过一线团队审核，等待组织管理员发布。");
          this.close();
          this.refresh();
        } catch (error) {
          new Notice(error instanceof Error ? error.message : String(error), 9000);
        }
      };
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export async function openPublicReview(app: App): Promise<void> {
  try {
    const rows = await orgMyPublications();
    new PublicReviewModal(app, rows, () => void openPublicReview(app)).open();
  } catch (error) {
    new Notice(error instanceof Error ? error.message : String(error), 9000);
  }
}
