import type { App } from "obsidian";
import { Notice } from "obsidian";
import type {
  ActivityRecord,
  AssessmentSettings,
  LocalLearningStory,
  LocalProjectReport,
  LocalReportImage,
  SeriesRecord,
} from "./types";
import { listActivities, listSeriesRecords } from "./vault";
import { readText, writeBinary, writeText } from "./vault";
import { pathExists } from "./vault";
import { nowISO } from "./core";
import { orgActive, orgGetDocument, orgListDocuments, orgPushDocument } from "./org";

export const LEARNING_STORY_SECTIONS = [
  ["moment", "那一刻"],
  ["observed", "我看到了什么"],
  ["aha", "Aha 时刻"],
  ["response", "导师的观察与回应"],
  ["next", "下一步 / 还没结束"],
] as const;

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function storiesFolder(record: ActivityRecord): string {
  return `${record.folder}/观察/学习故事`;
}

function storyPath(record: ActivityRecord, storyId: string): string {
  return `${storiesFolder(record)}/${storyId}.json`;
}

function storyMarkdownPath(record: ActivityRecord, storyId: string): string {
  return `${storiesFolder(record)}/${storyId}.md`;
}

function extForMime(mime: string): string {
  return mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

function fromDataUrl(dataUrl: string): { mime: string; buffer: Buffer; ext: string } | null {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) return null;
  const mime = match[1];
  const buffer = Buffer.from(match[2], "base64");
  return { mime, buffer, ext: extForMime(mime) };
}

export function defaultLearningStory(record: ActivityRecord, author: string): LocalLearningStory {
  return {
    schemaVersion: 1,
    kind: "learning_story",
    storyId: newId("story"),
    title: "",
    projectId: record.meta.series_id,
    projectName: record.meta.series,
    actionId: record.meta.action_id,
    actionTitle: record.meta.title,
    date: record.meta.date || new Date().toISOString().slice(0, 10),
    participants: [...record.meta.participants],
    author,
    sections: { moment: "", observed: "", aha: "", response: "", next: "" },
    images: [],
    updatedAt: nowISO(),
  };
}

export async function listLocalStories(app: App, record: ActivityRecord): Promise<LocalLearningStory[]> {
  const prefix = `${storiesFolder(record)}/`;
  const files = app.vault.getFiles().filter((file) => file.path.startsWith(prefix) && file.extension === "json" && !file.path.includes("/图片/"));
  const out: LocalLearningStory[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(await readText(app, file.path)) as LocalLearningStory;
      if (parsed && parsed.kind === "learning_story" && parsed.storyId) out.push(parsed);
    } catch {
      /* 跳过损坏文件 */
    }
  }
  out.sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  return out;
}

export function renderLearningStoryMarkdown(story: LocalLearningStory): string {
  const lines: string[] = [`# ${story.title || "未命名学习故事"}`, ""];
  const meta = [story.projectName, story.actionTitle, story.date, story.author ? `记录人：${story.author}` : ""].filter(Boolean);
  if (meta.length) lines.push(`> ${meta.join(" · ")}`, "");
  if (story.participants.length) lines.push(`> 参与同学：${story.participants.join("、")}`, "");
  for (const [key, label] of LEARNING_STORY_SECTIONS) {
    const value = story.sections[key]?.trim();
    if (!value) continue;
    lines.push(`## ${label}`, "", value, "");
  }
  if (story.images.length) {
    lines.push("## 图片", "");
    for (const image of story.images) {
      const target = image.dataPath || (image.assetId ? `（服务器图片 ${image.assetId}）` : "");
      if (target) lines.push(`![[${target}|${image.alt || "学习故事图片"}]]`, "");
      if (image.caption) lines.push(`*${image.caption}*`, "");
    }
  }
  lines.push("---", "", `> 结构化源：${story.storyId}.json；记录时间：${story.updatedAt}`);
  return `${lines.join("\n").trimEnd()}\n`;
}

export async function saveStoryImage(app: App, record: ActivityRecord, storyId: string, file: File, index: number): Promise<LocalReportImage> {
  const mime = ["image/jpeg", "image/png", "image/webp"].includes(file.type) ? file.type : "image/jpeg";
  const ext = extForMime(mime);
  const clientId = `img_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 6)}`;
  const dataPath = `${storiesFolder(record)}/图片/${storyId}/${clientId}.${ext}`;
  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length > 3 * 1024 * 1024) throw new Error("单张图片不能超过 3 MB");
  await writeBinary(app, dataPath, toArrayBuffer(buffer));
  return { clientId, mime, dataPath, alt: file.name || "学习故事图片", caption: "", publicVisible: false };
}

export async function saveLocalStory(app: App, record: ActivityRecord, story: LocalLearningStory): Promise<void> {
  story.updatedAt = nowISO();
  await writeText(app, storyPath(record, story.storyId), `${JSON.stringify(story, null, 2)}\n`);
  await writeText(app, storyMarkdownPath(record, story.storyId), renderLearningStoryMarkdown(story));
}

async function readImageAsset(app: App, image: LocalReportImage): Promise<{ clientId: string; mime: string; dataUrl: string; alt: string; caption: string; publicVisible?: boolean } | null> {
  if (!image.dataPath) return null;
  try {
    const binary = await app.vault.adapter.readBinary(image.dataPath);
    const base64 = Buffer.from(binary).toString("base64");
    return { clientId: image.clientId, mime: image.mime, dataUrl: `data:${image.mime};base64,${base64}`, alt: image.alt, caption: image.caption, publicVisible: Boolean(image.publicVisible) };
  } catch {
    return null;
  }
}

export async function uploadLocalStory(app: App, record: ActivityRecord, story: LocalLearningStory): Promise<LocalLearningStory> {
  const assets = (await Promise.all(story.images.map((image) => readImageAsset(app, image)))).filter(Boolean) as Array<Record<string, unknown>>;
  const sections: Array<{ id: string; title: string; blocks: Array<Record<string, unknown>> }> = LEARNING_STORY_SECTIONS.map(([key, label]) => ({
    id: key,
    title: label,
    blocks: story.sections[key]?.trim() ? [{ type: "paragraph", text: story.sections[key].trim() }] : [],
  })).filter((section) => section.blocks.length);
  const imageBlocks = story.images.map((image) => ({ type: "image", assetId: image.clientId, alt: image.alt, caption: image.caption }));
  if (imageBlocks.length) {
    if (sections.length) sections[sections.length - 1].blocks.push(...imageBlocks);
    else sections.push({ id: "images", title: "图片", blocks: imageBlocks });
  }
  const structured = {
    schemaVersion: 1,
    kind: "learning_story",
    title: story.title,
    meta: {
      projectId: story.projectId,
      projectName: story.projectName,
      actionId: story.actionId,
      actionTitle: story.actionTitle,
      date: story.date,
      participants: story.participants,
      source: "obsidian",
    },
    sections,
  };
  const result = await orgPushDocument({
    clientId: story.storyId,
    kind: "learning_story",
    title: story.title,
    projectId: story.projectId,
    actionId: story.actionId,
    structured,
    assets,
    source: "obsidian",
  });
  const doc = result.document as Record<string, unknown>;
  const structuredServer = doc.structured as Record<string, unknown> | undefined;
  const serverSections = Array.isArray(structuredServer?.sections) ? structuredServer.sections as Array<Record<string, unknown>> : [];
  const serverAssetIds = serverSections.flatMap((section) => Array.isArray(section.blocks) ? section.blocks as Array<Record<string, unknown>> : [])
    .filter((block) => block.type === "image").map((block) => String(block.assetId ?? "")).filter(Boolean);
  story.serverId = String(doc.id ?? story.serverId ?? "");
  story.serverVersion = Number(doc.currentVersion ?? doc.current_version ?? 1);
  story.images.forEach((image, index) => { if (serverAssetIds[index]) image.assetId = serverAssetIds[index]; });
  await saveLocalStory(app, record, story);
  return story;
}

export async function uploadStoriesForRecord(app: App, record: ActivityRecord): Promise<number> {
  if (!orgActive()) return 0;
  const stories = await listLocalStories(app, record);
  let count = 0;
  for (const story of stories) {
    if (!story.title.trim()) continue;
    try {
      await uploadLocalStory(app, record, story);
      count++;
    } catch (error) {
      new Notice(`学习故事《${story.title}》上传失败：${error instanceof Error ? error.message : String(error)}`, 8000);
    }
  }
  return count;
}

export function projectReportPath(project: SeriesRecord): string { return `${project.folder}/项目报告.json`; }
export function projectReportMarkdownPath(project: SeriesRecord): string { return `${project.folder}/项目报告.md`; }

export function defaultProjectReport(project: SeriesRecord): LocalProjectReport {
  return {
    schemaVersion: 1,
    kind: "project_page",
    projectId: project.meta.series_id,
    projectName: project.meta.title,
    title: project.meta.title,
    tagline: "",
    intro: project.meta.description ?? "",
    featuredRecordIds: [],
    updatedAt: nowISO(),
  };
}

export async function loadLocalProjectReport(app: App, project: SeriesRecord): Promise<LocalProjectReport | null> {
  const path = projectReportPath(project);
  if (!(await pathExists(app, path))) return null;
  try {
    const parsed = JSON.parse(await readText(app, path)) as LocalProjectReport;
    return parsed && parsed.kind === "project_page" ? parsed : null;
  } catch {
    return null;
  }
}

export function renderProjectReportMarkdown(report: LocalProjectReport, stories: LocalLearningStory[] = []): string {
  const lines: string[] = [`# ${report.title || report.projectName || "项目报告"}`, ""];
  if (report.tagline) lines.push(`*${report.tagline}*`, "");
  if (report.cover?.dataPath) lines.push(`![[${report.cover.dataPath}|项目封面]]`, "");
  lines.push("## 项目简介", "", report.intro || "（尚未填写项目简介。）", "");
  const featured = report.featuredRecordIds.filter((id) => id.startsWith("story")).map((id) => stories.find((story) => story.storyId === id)).filter(Boolean) as LocalLearningStory[];
  if (featured.length) {
    lines.push("## 精选学习故事", "");
    for (const story of featured) lines.push(`- ${story.title}（${story.date || "日期未填"}）`);
    lines.push("");
  }
  lines.push("---", "", "> 行动记录目录和学生成长报告由服务器项目报告页面自动聚合。", "");
  return `${lines.join("\n").trimEnd()}\n`;
}

export async function saveLocalProjectReport(app: App, settings: AssessmentSettings, project: SeriesRecord, report: LocalProjectReport, coverFile?: File): Promise<void> {
  if (coverFile) {
    const mime = ["image/jpeg", "image/png", "image/webp"].includes(coverFile.type) ? coverFile.type : "image/jpeg";
    const buffer = Buffer.from(await coverFile.arrayBuffer());
    if (buffer.length > 3 * 1024 * 1024) throw new Error("封面图片不能超过 3 MB");
    const clientId = report.cover?.clientId || `cover_${Date.now().toString(36)}`;
    const dataPath = `${project.folder}/项目报告附件/${clientId}.${extForMime(mime)}`;
    await writeBinary(app, dataPath, toArrayBuffer(buffer));
    report.cover = { clientId, mime, dataPath, alt: "项目封面", caption: "", publicVisible: false };
  }
  report.updatedAt = nowISO();
  await writeText(app, projectReportPath(project), `${JSON.stringify(report, null, 2)}\n`);
  // 精选故事名称由写入时从所有行动读取一次生成。
  const stories: LocalLearningStory[] = [];
  for (const activity of await listActivities(app, settings)) {
    if (activity.meta.series_id !== project.meta.series_id) continue;
    stories.push(...await listLocalStories(app, activity));
  }
  const markdown = renderProjectReportMarkdown(report, stories);
  await writeText(app, projectReportMarkdownPath(project), markdown);
}

export async function uploadLocalProjectReport(app: App, settings: AssessmentSettings, project: SeriesRecord, report: LocalProjectReport): Promise<LocalProjectReport> {
  const assets: Array<Record<string, unknown>> = [];
  let coverRef = report.cover?.assetId || report.cover?.clientId;
  if (report.cover?.dataPath) {
    const asset = await readImageAsset(app, report.cover);
    if (asset) {
      assets.push(asset);
      coverRef = report.cover.clientId;
    }
  }
  const structured = {
    schemaVersion: 1,
    kind: "project_page",
    title: report.title || report.projectName,
    tagline: report.tagline,
    coverAssetId: coverRef,
    featuredRecordIds: report.featuredRecordIds,
    meta: { projectId: report.projectId, projectName: report.projectName, source: "obsidian" },
    sections: report.intro.trim() ? [{ id: "intro", title: "项目简介", blocks: [{ type: "paragraph", text: report.intro.trim() }] }] : [],
  };
  const result = await orgPushDocument({
    kind: "project_page",
    title: report.title || report.projectName,
    projectId: report.projectId,
    structured,
    assets,
    source: "obsidian",
  });
  const doc = result.document as Record<string, unknown>;
  report.serverId = String(doc.id ?? report.serverId ?? "");
  report.serverVersion = Number(doc.currentVersion ?? doc.current_version ?? 1);
  const docStructured = doc.structured as Record<string, unknown> | undefined;
  if (report.cover && docStructured?.coverAssetId) report.cover.assetId = String(docStructured.coverAssetId);
  await saveLocalProjectReport(app, settings, project, report);
  return report;
}

export async function syncReportDocuments(app: App, settings: AssessmentSettings): Promise<{ pushed: number; pulled: number }> {
  if (!orgActive()) return { pushed: 0, pulled: 0 };
  let pushed = 0;
  let pulled = 0;
  const activities = await listActivities(app, settings);
  for (const activity of activities) {
    const stories = await listLocalStories(app, activity);
    for (const story of stories) {
      if (!story.title.trim()) continue;
      try {
        await uploadLocalStory(app, activity, story);
        pushed++;
      } catch (error) {
        new Notice(`学习故事上传失败：${error instanceof Error ? error.message : String(error)}`, 6000);
      }
    }
  }
  const projects = await listSeriesRecords(app, settings);
  for (const project of projects) {
    const report = await loadLocalProjectReport(app, project);
    if (!report) continue;
    try {
      await uploadLocalProjectReport(app, settings, project, report);
      pushed++;
    } catch (error) {
      new Notice(`项目报告上传失败：${error instanceof Error ? error.message : String(error)}`, 6000);
    }
  }

  const listed = await orgListDocuments();
  for (const item of listed.documents ?? []) {
    const id = String(item.id ?? "");
    if (!id) continue;
    try {
      const detail = await orgGetDocument(id);
      const doc = detail.document;
      if (doc.reportType === "learning_story") {
        const projectId = String(doc.projectId ?? ((doc.structured as Record<string, unknown> | undefined)?.meta as Record<string, unknown> | undefined)?.projectId ?? "");
        const actionId = String(doc.actionId ?? "");
        const activity = activities.find((item) => item.meta.action_id === actionId);
        if (!activity) continue;
        const project = projects.find((item) => item.meta.series_id === projectId) ?? projects.find((item) => item.meta.title === activity.meta.series);
        const localExisting = (await listLocalStories(app, activity)).find((story) => story.serverId === id);
        const serverVersion = Number(doc.currentVersion ?? doc.current_version ?? 1);
        if (localExisting && Number(localExisting.serverVersion ?? 0) >= serverVersion) continue;
        const structured = doc.structured as Record<string, unknown>;
        const sections = Array.isArray(structured?.sections) ? structured.sections as Array<Record<string, unknown>> : [];
        const sectionText: Record<string, string> = {};
        for (const section of sections) {
          const blocks = Array.isArray(section.blocks) ? section.blocks as Array<Record<string, unknown>> : [];
          sectionText[String(section.id ?? "")] = blocks.filter((block) => block.type === "paragraph" && block.text).map((block) => String(block.text)).join("\n\n");
        }
        const storyId = String(item.clientId ?? "").startsWith("story_") ? String(item.clientId) : localExisting?.storyId || newId("story");
        const assets = Array.isArray(doc.assets) ? doc.assets as Array<Record<string, unknown>> : [];
        const images: LocalReportImage[] = [];
        for (const asset of assets) {
          const decoded = fromDataUrl(String(asset.dataUrl ?? ""));
          if (!decoded) continue;
          const clientId = String(asset.clientId ?? `asset_${images.length}`);
          const dataPath = `${storiesFolder(activity)}/图片/${storyId}/${clientId}.${decoded.ext}`;
          await writeBinary(app, dataPath, toArrayBuffer(decoded.buffer));
          images.push({ clientId, assetId: String(asset.id ?? ""), mime: decoded.mime, dataPath, alt: String(asset.alt ?? ""), caption: String(asset.caption ?? ""), publicVisible: Boolean(asset.publicVisible) });
        }
        const meta = (structured?.meta ?? {}) as Record<string, unknown>;
        const story: LocalLearningStory = {
          schemaVersion: 1,
          kind: "learning_story",
          storyId,
          serverId: String(doc.id ?? ""),
          serverVersion,
          title: String(doc.title ?? ""),
          projectId,
          projectName: String(meta.projectName ?? project?.meta.title ?? activity.meta.series),
          actionId,
          actionTitle: String(meta.actionTitle ?? activity.meta.title),
          date: String(meta.date ?? activity.meta.date ?? ""),
          participants: Array.isArray(meta.participants) ? meta.participants.map(String) : activity.meta.participants,
          author: String(meta.mentorName ?? "导师"),
          sections: { moment: sectionText.moment ?? "", observed: sectionText.observed ?? "", aha: sectionText.aha ?? "", response: sectionText.response ?? "", next: sectionText.next ?? "" },
          images,
          updatedAt: nowISO(),
        };
        await saveLocalStory(app, activity, story);
        pulled++;
      } else if (doc.reportType === "project_page") {
        const projectId = String(doc.projectId ?? "");
        const project = projects.find((item) => item.meta.series_id === projectId);
        if (!project) continue;
        const serverVersion = Number(doc.currentVersion ?? doc.current_version ?? 1);
        const existing = await loadLocalProjectReport(app, project);
        if (existing && Number(existing.serverVersion ?? 0) >= serverVersion) continue;
        const structured = doc.structured as Record<string, unknown>;
        const sections = Array.isArray(structured?.sections) ? structured.sections as Array<Record<string, unknown>> : [];
        const intro = sections.flatMap((section) => Array.isArray(section.blocks) ? section.blocks as Array<Record<string, unknown>> : []).filter((block) => block.type === "paragraph").map((block) => String(block.text)).join("\n\n");
        let cover: LocalReportImage | undefined;
        const coverId = String(structured?.coverAssetId ?? "");
        const assets = Array.isArray(doc.assets) ? doc.assets as Array<Record<string, unknown>> : [];
        for (const asset of assets) {
          if (String(asset.id ?? "") !== coverId) continue;
          const decoded = fromDataUrl(String(asset.dataUrl ?? ""));
          if (!decoded) continue;
          const clientId = `cover_${Date.now().toString(36)}`;
          const dataPath = `${project.folder}/项目报告附件/${clientId}.${decoded.ext}`;
          await writeBinary(app, dataPath, toArrayBuffer(decoded.buffer));
          cover = { clientId, assetId: String(asset.id ?? ""), mime: decoded.mime, dataPath, alt: "项目封面", caption: "", publicVisible: false };
        }
        const report: LocalProjectReport = {
          schemaVersion: 1,
          kind: "project_page",
          projectId,
          projectName: project.meta.title,
          serverId: String(doc.id ?? ""),
          serverVersion,
          title: String(doc.title ?? project.meta.title),
          tagline: String(structured?.tagline ?? ""),
          intro,
          cover,
          featuredRecordIds: Array.isArray(structured?.featuredRecordIds) ? structured.featuredRecordIds.map(String) : [],
          updatedAt: nowISO(),
        };
        await saveLocalProjectReport(app, settings, project, report);
        pulled++;
      }
    } catch (error) {
      new Notice(`拉取服务器文档失败：${error instanceof Error ? error.message : String(error)}`, 6000);
    }
  }
  return { pushed, pulled };
}
