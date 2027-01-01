/**
 * Obsidian 数据层：目录、行动笔记、学员档案、素材枚举。
 */
import { App, TFile, TFolder, normalizePath, parseYaml } from "obsidian";
import type {
  ActionStep,
  ActivityMeta,
  ActivityRecord,
  ActivityType,
  ArtifactInfo,
  AssessmentSettings,
  GroupMeta,
  GroupRecord,
  NewActivityInput,
  NewGroupInput,
  NewSeriesInput,
  SeriesMeta,
  SeriesRecord,
  StudentProfile,
} from "./types";
import { ACTION_PROCESS_REPORT_NOTE, ACTIONS_SUBFOLDER, ACTIVITY_NOTE, FOLDERS, GROUP_NOTE, INFO_OVERVIEW_NOTE, SERIES_NOTE, STUDENT_NOTE, SUBFOLDERS, type TargetRef } from "./types";
import { studentTargetsYamlLines, targetYamlLines } from "./targets";
import { applyArtifactLinks, relativeArtifactPath } from "./artifactLinksCore";
import { readArtifactLinkStore } from "./artifactLinks";
import {
  actionFileBase,
  actionNo,
  activityFolderName,
  activityReportFileName,
  asRecord,
  asString,
  asStringArray,
  classifyFile,
  groupRoot,
  normalizeActionSteps,
  normalizeActivityMeta,
  normalizeActivityType,
  normalizeGroupMeta,
  normalizeSeriesMeta,
  nowISO,
  parseGoals,
  parseParticipants,
  resolveFrameworkPath,
  sanitizeName,
  seriesActionsFolder,
  seriesIdFor,
  seriesRoot,
  seriesRoots,
  splitFrontmatter,
  stemOf,
  studentRoot,
  todayISO,
  unique,
} from "./core";

export function yamlValue(value: string): string {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function parentOf(path: string): string {
  const parts = normalizePath(path).split("/");
  parts.pop();
  return parts.join("/");
}

export async function pathExists(app: App, path: string): Promise<boolean> {
  return app.vault.adapter.exists(normalizePath(path));
}

export async function ensureFolder(app: App, path: string): Promise<void> {
  const normalized = normalizePath(path);
  if (!normalized || normalized === "/") return;
  const parts = normalized.split("/");
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (await app.vault.adapter.exists(current)) continue;
    try {
      await app.vault.createFolder(current);
    } catch (error) {
      if (!(await app.vault.adapter.exists(current))) throw error;
    }
  }
}

export async function readText(app: App, path: string): Promise<string> {
  return app.vault.adapter.read(normalizePath(path));
}

export async function writeText(app: App, path: string, content: string): Promise<void> {
  const normalized = normalizePath(path);
  await ensureFolder(app, parentOf(normalized));
  const existing = app.vault.getAbstractFileByPath(normalized);
  if (existing instanceof TFile) {
    await app.vault.modify(existing, content);
    return;
  }
  if (existing) throw new Error(`路径已存在但不是文件：${normalized}`);
  await app.vault.create(normalized, content);
}

export async function writeBinary(app: App, path: string, data: ArrayBuffer): Promise<void> {
  const normalized = normalizePath(path);
  await ensureFolder(app, parentOf(normalized));
  const existing = app.vault.getAbstractFileByPath(normalized);
  if (existing instanceof TFile) {
    await app.vault.modifyBinary(existing, data);
    return;
  }
  if (existing) throw new Error(`路径已存在但不是文件：${normalized}`);
  await app.vault.createBinary(normalized, data);
}

type EntityKind = "action" | "series" | "group" | "student";

async function findEntityNote(app: App, folder: string, kind: EntityKind): Promise<string | null> {
  const normalized = normalizePath(folder);
  if (await app.vault.adapter.exists(normalized)) {
    const listing = await app.vault.adapter.list(normalized);
    for (const file of listing.files) {
      if (!/\.md$/i.test(file) || parentOf(file) !== normalized) continue;
      try {
        const markdown = await readText(app, file);
        const { frontmatter } = splitFrontmatter(markdown);
        let raw: Record<string, unknown> = {};
        if (frontmatter.trim()) raw = asRecord(parseYaml(frontmatter));
        const type = typeof raw.type === "string" ? raw.type : "";
        const matched =
          kind === "action"
            ? Boolean(raw.action_id) || Boolean(raw.start_time) || ["项目", "课程", "课堂", "活动", "行动", "其他"].includes(type)
            : kind === "series"
              ? type === "series" || Boolean(raw.series_id)
              : kind === "group"
                ? type === "group" || Boolean(raw.group_id)
                : type === "student";
        if (matched) return file;
      } catch {
        /* 跳过读不出来的旧文件 */
      }
    }
  }
  const fallback =
    kind === "action"
      ? `${normalized}/${ACTIVITY_NOTE}`
      : kind === "series"
        ? `${normalized}/${SERIES_NOTE}`
        : kind === "group"
          ? `${normalized}/${GROUP_NOTE}`
          : `${normalized}/${STUDENT_NOTE}`;
  return (await pathExists(app, fallback)) ? fallback : null;
}

export async function findStudentNote(app: App, folder: string): Promise<string | null> {
  return findEntityNote(app, folder, "student");
}

async function uniqueEntityNoteName(
  app: App,
  desired: string,
  suffix?: string,
  ignorePath?: string,
): Promise<string> {
  const base = sanitizeName(desired).trim() || "未命名";
  const used = new Set(
    app.vault
      .getMarkdownFiles()
      .filter((file) => file.path !== ignorePath)
      .map((file) => file.basename.toLowerCase()),
  );
  let candidate = base;
  let index = 2;
  while (used.has(candidate.toLowerCase())) {
    if (index === 2 && suffix) candidate = `${base}（${sanitizeName(suffix)}）`;
    else candidate = `${base}（${index}）`;
    index++;
  }
  return candidate;
}

export async function addExternalId(app: App, folder: string, externalId: string): Promise<void> {
  const notePath = await findEntityNote(app, folder, "action");
  if (!notePath) return;
  const file = app.vault.getAbstractFileByPath(normalizePath(notePath));
  if (!(file instanceof TFile)) return;
  await app.fileManager.processFrontMatter(file, (frontmatter) => {
    const data = frontmatter as Record<string, unknown>;
    const existing = Array.isArray(data.getnote_ids)
      ? data.getnote_ids.filter((id: unknown): id is string => typeof id === "string")
      : [];
    if (!existing.includes(externalId)) existing.push(externalId);
    data.getnote_ids = existing;
    data.updated = nowISO();
  });
}

export async function listFolders(app: App, path: string): Promise<string[]> {
  const normalized = normalizePath(path);
  if (!(await app.vault.adapter.exists(normalized))) return [];
  const listing = await app.vault.adapter.list(normalized);
  return listing.folders;
}

export async function walkFiles(app: App, root: string): Promise<string[]> {
  const normalized = normalizePath(root);
  if (!(await app.vault.adapter.exists(normalized))) return [];
  const out: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    const listing = await app.vault.adapter.list(dir);
    for (const file of listing.files) out.push(file);
    for (const folder of listing.folders) await visit(folder);
  };
  await visit(normalized);
  return out;
}

export function wikiLink(path: string, label: string): string {
  const target = normalizePath(path).replace(/\.md$/i, "").replace(/\r?\n/g, " ");
  const alias = label.replace(/\[|\]|\|/g, " ").trim() || target;
  return `[[${target}|${alias}]]`;
}

function relationSectionRange(markdown: string): { start: number; end: number } | null {
  const match = /^## 关联\s*$/m.exec(markdown);
  if (!match) return null;
  const start = match.index;
  const after = start + match[0].length;
  const next = /\n##\s+/.exec(markdown.slice(after));
  const end = next ? after + next.index + 1 : markdown.length;
  return { start, end };
}

export async function upsertLinkBlock(app: App, path: string, block: string): Promise<void> {
  if (!(await pathExists(app, path))) return;
  const markdown = await readText(app, path);
  const section = block.trim();
  const markerPattern = /(?:%% literacy-links:start %%[\s\S]*?%% literacy-links:end %%|<!-- literacy-links:start -->[\s\S]*?<!-- literacy-links:end -->)/;
  const range = relationSectionRange(markdown);
  let next: string;
  if (markerPattern.test(markdown)) {
    next = markdown.replace(markerPattern, section);
  } else if (range) {
    const before = markdown.slice(0, range.start).trimEnd();
    const after = markdown.slice(range.end).trimStart();
    next = `${before}\n\n${section}\n${after ? `\n${after}` : ""}`;
  } else {
    next = `${markdown.trimEnd()}\n\n${section}\n`;
  }
  if (next !== markdown) await writeText(app, path, next);
}

export async function openFile(app: App, path: string): Promise<void> {
  const file = app.vault.getAbstractFileByPath(normalizePath(path));
  if (file instanceof TFile) {
    await app.workspace.getLeaf(false).openFile(file);
  }
}

async function moveOrMergeFolder(app: App, oldPath: string, newPath: string): Promise<void> {
  const source = app.vault.getAbstractFileByPath(normalizePath(oldPath));
  if (!(source instanceof TFolder)) return;
  const target = app.vault.getAbstractFileByPath(normalizePath(newPath));
  if (!(target instanceof TFolder)) {
    await app.fileManager.renameFile(source, normalizePath(newPath));
    return;
  }
  for (const child of [...source.children]) {
    const childTarget = normalizePath(`${newPath}/${child.name}`);
    const existing = app.vault.getAbstractFileByPath(childTarget);
    if (!existing) {
      await app.fileManager.renameFile(child, childTarget);
    } else if (child instanceof TFolder && existing instanceof TFolder) {
      await moveOrMergeFolder(app, child.path, childTarget);
    }
  }
  if (source.children.length === 0) {
    await app.fileManager.trashFile(source).catch(() => undefined);
  }
}

/** Rename the 1.x root/action folders to the 2.x names, preserving links where Obsidian can update them. */
export async function migrateLegacyFolderNames(app: App, settings: AssessmentSettings): Promise<void> {
  const root = normalizePath(settings.dataRoot);
  const rootPairs: Array<[string, string]> = [
    ["00_框架", FOLDERS.framework],
    ["01_项目", FOLDERS.series],
    ["01_系列", FOLDERS.series],
    ["02_小组", FOLDERS.groups],
    ["03_学员", FOLDERS.students],
    ["04_模板", FOLDERS.templates],
    ["05_导入", FOLDERS.imports],
    ["06_报告", FOLDERS.reports],
  ];
  for (const [oldName, newName] of rootPairs) {
    if (oldName === newName) continue;
    await moveOrMergeFolder(app, `${root}/${oldName}`, `${root}/${newName}`);
  }

  // Action subfolders are inside each project/课程 folder.
  for (const projectRoot of [
    `${root}/${FOLDERS.series}`,
    `${root}/01_项目`,
    `${root}/01_系列`,
  ]) {
    for (const projectFolder of await listFolders(app, projectRoot)) {
      await moveOrMergeFolder(app, `${projectFolder}/行动`, `${projectFolder}/${ACTIONS_SUBFOLDER}`);
    }
  }
}

export async function ensureDataStructure(app: App, settings: AssessmentSettings): Promise<void> {
  const root = normalizePath(settings.dataRoot);
  await migrateLegacyFolderNames(app, settings);
  // 新库使用 01_项目；不自动创建旧 01_系列。
  for (const sub of [
    FOLDERS.framework,
    FOLDERS.series,
    FOLDERS.groups,
    FOLDERS.students,
    FOLDERS.templates,
    FOLDERS.imports,
    FOLDERS.reports,
  ]) {
    await ensureFolder(app, `${root}/${sub}`);
  }
  for (const frameworkSub of ["组织框架", "团队框架", "导师框架"]) {
    await ensureFolder(app, `${root}/${FOLDERS.framework}/${frameworkSub}`);
  }
  const templatePath = `${root}/${FOLDERS.templates}/行动报告模板.md`;
  if (!(await pathExists(app, templatePath))) {
    await writeText(app, templatePath, ACTIVITY_REPORT_TEMPLATE);
  }
}

export function readActivityFromMarkdown(
  markdown: string,
  folder: string,
  notePath = `${folder}/${ACTIVITY_NOTE}`,
): ActivityRecord {
  const { frontmatter, body } = splitFrontmatter(markdown);
  let raw: Record<string, unknown> = {};
  if (frontmatter.trim()) {
    try {
      raw = asRecord(parseYaml(frontmatter));
    } catch {
      raw = {};
    }
  }
  return { folder, notePath, meta: normalizeActivityMeta(raw, folder), body };
}

export async function readActivity(app: App, folder: string): Promise<ActivityRecord | null> {
  const notePath = await findEntityNote(app, folder, "action");
  if (!notePath) return null;
  const markdown = await readText(app, notePath);
  return readActivityFromMarkdown(markdown, folder, notePath);
}

export async function readSeries(app: App, folder: string): Promise<SeriesRecord | null> {
  const notePath = await findEntityNote(app, folder, "series");
  if (!notePath) return null;
  const markdown = await readText(app, notePath);
  const { frontmatter, body } = splitFrontmatter(markdown);
  let raw: Record<string, unknown> = {};
  if (frontmatter.trim()) {
    try {
      raw = asRecord(parseYaml(frontmatter));
    } catch {
      raw = {};
    }
  }
  return { folder, notePath, meta: normalizeSeriesMeta(raw, folder), body };
}

export async function listSeriesRecords(app: App, settings: AssessmentSettings): Promise<SeriesRecord[]> {
  const records: SeriesRecord[] = [];
  const seen = new Set<string>();
  for (const root of seriesRoots(settings)) {
    for (const folder of await listFolders(app, root)) {
      const record = await readSeries(app, folder);
      if (!record || seen.has(record.meta.title)) continue;
      seen.add(record.meta.title);
      records.push(record);
    }
  }
  records.sort((a, b) => a.meta.title.localeCompare(b.meta.title, "zh"));
  return records;
}

export async function createSeries(
  app: App,
  settings: AssessmentSettings,
  input: NewSeriesInput,
): Promise<SeriesRecord> {
  const root = seriesRoot(settings);
  await ensureFolder(app, root);
  const title = input.title.trim() || "未命名系列";
  const folder = await uniqueFolder(app, root, sanitizeName(title));
  await ensureFolder(app, seriesActionsFolder(folder));
  const meta: SeriesMeta = {
    series_id: seriesIdFor(title),
    title,
    type: input.type,
    mentor: input.mentor.trim(),
    description: input.description.trim(),
    goals: parseGoals(input.goalsText),
    framework_refs: input.framework_refs ?? [],
    targets: input.targets ?? [],
    student_targets: input.student_targets ?? {},
    evidence_types: input.evidence_types ?? [],
    evidence_note: input.evidence_note?.trim() ?? "",
    plan_id: input.plan_id,
    created_at: nowISO(),
    status: "进行中",
  };
  const noteName = await uniqueEntityNoteName(app, title, "系列");
  const notePath = `${folder}/${noteName}.md`;
  await writeText(app, notePath, renderSeriesNote(meta));
  return { folder, notePath, meta, body: renderSeriesNote(meta) };
}

export async function readGroup(app: App, folder: string): Promise<GroupRecord | null> {
  const notePath = await findEntityNote(app, folder, "group");
  if (!notePath) return null;
  const markdown = await readText(app, notePath);
  const { frontmatter, body } = splitFrontmatter(markdown);
  let raw: Record<string, unknown> = {};
  if (frontmatter.trim()) {
    try {
      raw = asRecord(parseYaml(frontmatter));
    } catch {
      raw = {};
    }
  }
  return { folder, notePath, meta: normalizeGroupMeta(raw, folder), body };
}

export async function listGroups(app: App, settings: AssessmentSettings): Promise<GroupRecord[]> {
  const folders = await listFolders(app, groupRoot(settings));
  const records: GroupRecord[] = [];
  for (const folder of folders) {
    const record = await readGroup(app, folder);
    if (record) records.push(record);
  }
  records.sort((a, b) => a.meta.name.localeCompare(b.meta.name, "zh"));
  return records;
}

export async function createGroup(
  app: App,
  settings: AssessmentSettings,
  input: NewGroupInput,
): Promise<GroupRecord> {
  const root = groupRoot(settings);
  await ensureFolder(app, root);
  const name = input.name.trim() || "未命名小组";
  const folder = await uniqueFolder(app, root, sanitizeName(name));
  const members = parseParticipants(input.membersText);
  const meta: GroupMeta = {
    group_id: `group_${Math.random().toString(36).slice(2, 10)}`,
    name,
    mentor: input.mentor.trim(),
    members,
    series: input.series.trim(),
    description: input.description.trim(),
    created_at: nowISO(),
  };
  const noteName = await uniqueEntityNoteName(app, name, "小组");
  const notePath = `${folder}/${noteName}.md`;
  await writeText(app, notePath, renderGroupNote(meta));
  for (const member of members) await createStudentProfile(app, settings, member);
  return { folder, notePath, meta, body: renderGroupNote(meta) };
}

async function ensureSeriesFolder(
  app: App,
  settings: AssessmentSettings,
  seriesName: string,
): Promise<SeriesRecord> {
  const name = seriesName.trim() || "独立行动";
  const candidates = seriesRoots(settings).map((root) => `${root}/${sanitizeName(name)}`);
  for (const folder of candidates) {
    if (!(await pathExists(app, folder))) continue;
    const existing = await readSeries(app, folder);
    if (existing) {
      await ensureFolder(app, seriesActionsFolder(existing.folder));
      return existing;
    }
  }
  return createSeries(app, settings, {
    title: name,
    type: "项目",
    mentor: "",
    description: "由行动创建时自动生成，可补充系列信息。",
    goalsText: "",
  });
}

export async function listActivities(app: App, settings: AssessmentSettings): Promise<ActivityRecord[]> {
  const records: ActivityRecord[] = [];
  for (const root of seriesRoots(settings)) {
    const seriesFolders = await listFolders(app, root);
    for (const seriesFolder of seriesFolders) {
      const series = await readSeries(app, seriesFolder);
      for (const folder of await listFolders(app, seriesActionsFolder(seriesFolder))) {
        const record = await readActivity(app, folder);
        if (!record) continue;
        if (!record.meta.series && series) record.meta.series = series.meta.title;
        if (!record.meta.series_id && series) record.meta.series_id = series.meta.series_id;
        records.push(record);
      }
    }
  }

  // 兼容旧版 01_行动 目录（只读；新建一律进 01_项目）
  const legacyRoot = `${settings.dataRoot}/01_行动`;
  for (const folder of await listFolders(app, legacyRoot)) {
    const record = await readActivity(app, folder);
    if (!record) continue;
    if (!record.meta.series) record.meta.series = "独立行动";
    if (!record.meta.series_id) record.meta.series_id = seriesIdFor(record.meta.series);
    records.push(record);
  }

  records.sort((a, b) => {
    // 项目内行动按日期从早到晚排列，最早的在最上面。
    const dateCompare = (a.meta.date || "").localeCompare(b.meta.date || "");
    return dateCompare || a.meta.title.localeCompare(b.meta.title, "zh");
  });
  return records;
}

async function uniqueFolder(app: App, root: string, base: string): Promise<string> {
  let candidate = `${root}/${base}`;
  let index = 2;
  while (await pathExists(app, candidate)) {
    candidate = `${root}/${base}_${index}`;
    index++;
  }
  return candidate;
}

function markdownCell(value: string): string {
  return (value || "").replace(/\|/g, "｜").replace(/\r?\n/g, "<br>").trim() || "—";
}

function targetTableLines(targets: TargetRef[], mode: "project" | "action", fallbackGoals: string[] = []): string[] {
  if (mode === "project") {
    const lines = [
      "| 目标ID | 目标 | 维度 | 期望等级 | 证据/观察点 | 来源框架 |",
      "| --- | --- | --- | --- | --- | --- |",
    ];
    for (const target of targets) {
      const dimension = target.path.split("/")[0] || "—";
      const expected = target.expectedLevel || target.expectedLevelText || "—";
      lines.push(
        `| ${markdownCell(target.goalId)} | ${markdownCell(target.title)} | ${markdownCell(dimension)} | ${markdownCell(expected)} | — | ${markdownCell(target.frameworkName)} |`,
      );
    }
    if (!targets.length && fallbackGoals.length) {
      for (const goal of fallbackGoals) lines.push(`| — | ${markdownCell(goal)} | — | — | — | — |`);
    } else if (!targets.length) {
      lines.push("| — | — | — | — | — | — |");
    }
    return lines;
  }
  const lines = [
    "| 目标ID | 目标 | 维度 | 期望等级 | 本行动关注点 | 证据 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const target of targets) {
    const dimension = target.path.split("/")[0] || "—";
    const expected = target.expectedLevel || target.expectedLevelText || "—";
    lines.push(
      `| ${markdownCell(target.goalId)} | ${markdownCell(target.title)} | ${markdownCell(dimension)} | ${markdownCell(expected)} | ${markdownCell(target.description ?? "")} | — |`,
    );
  }
  if (!targets.length && fallbackGoals.length) {
    for (const goal of fallbackGoals) lines.push(`| — | ${markdownCell(goal)} | — | — | — | — |`);
  } else if (!targets.length) {
    lines.push("| — | — | — | — | — | — |");
  }
  return lines;
}

function actionListHeading(): string {
  return "## 行动设计";
}

function projectActionListLines(series: SeriesMeta, activities: ActivityRecord[]): string[] {
  const related = activities
    .filter((activity) => activity.meta.series === series.title)
    .sort((a, b) => {
      const aSeq = a.meta.sequence ?? 0;
      const bSeq = b.meta.sequence ?? 0;
      if (aSeq && bSeq) return aSeq - bSeq;
      if (aSeq) return -1;
      if (bSeq) return 1;
      return (a.meta.date || "").localeCompare(b.meta.date || "");
    });
  const lines = [actionListHeading(), ""];
  if (!related.length) {
    lines.push("（暂无行动/课时。保存后由插件同步。）");
    lines.push("");
    return lines;
  }
  for (const activity of related) {
    const no = activity.meta.sequence ? `${actionNo(activity.meta.sequence)} ` : "";
    const label = `${no}${activity.meta.title}`.trim();
    const link = activity.notePath ? wikiLink(activity.notePath, label) : label;
    lines.push(`- ${link}`);
    if (activity.meta.date) lines.push(`  - 日期：${activity.meta.date}`);
    const goals = activity.meta.targets?.length
      ? activity.meta.targets.map((target) => target.goalId).join("、")
      : activity.meta.goals.join("、");
    if (goals) lines.push(`  - 关联目标：${goals}`);
  }
  lines.push("");
  return lines;
}

function upsertProjectActionList(body: string, lines: string[]): string {
  const heading = actionListHeading();
  const start = body.indexOf(heading);
  const block = lines.join("\n").trimEnd();
  if (start < 0) {
    const relation = body.indexOf("## 关联");
    if (relation >= 0) return `${body.slice(0, relation).trimEnd()}\n\n${block}\n\n${body.slice(relation).trimStart()}`;
    return `${body.trimEnd()}\n\n${block}\n`;
  }
  const afterHeading = body.slice(start + heading.length);
  const next = /\n##\s+/.exec(afterHeading);
  const end = next ? start + heading.length + next.index + 1 : body.length;
  return `${body.slice(0, start)}${block}\n${body.slice(end).replace(/^\n+/, "")}`;
}

function renderSeriesNote(meta: SeriesMeta): string {
  const lines: string[] = [];
  lines.push("---");
  lines.push("type: series");
  lines.push(`series_id: ${yamlValue(meta.series_id)}`);
  lines.push(`title: ${yamlValue(meta.title)}`);
  lines.push(`series_type: ${yamlValue(meta.type)}`);
  lines.push(`mentor: ${yamlValue(meta.mentor)}`);
  lines.push(`created_at: ${yamlValue(meta.created_at)}`);
  lines.push(`status: ${yamlValue(meta.status)}`);
  lines.push("goals:");
  for (const goal of meta.goals) lines.push(`  - ${yamlValue(goal)}`);
  if (!meta.goals.length) lines.push("  []");
  lines.push("framework_refs:");
  for (const ref of meta.framework_refs ?? []) {
    lines.push(`  - id: ${yamlValue(ref.id)}`);
    lines.push(`    role: ${yamlValue(ref.role)}`);
    if (ref.source) lines.push(`    source: ${ref.source}`);
  }
  if (!(meta.framework_refs ?? []).length) lines.push("  []");
  lines.push("targets:");
  if (!(meta.targets ?? []).length) lines.push("  []");
  else for (const target of meta.targets ?? []) lines.push(...targetYamlLines(target, "  "));
  lines.push("student_targets:");
  lines.push(...studentTargetsYamlLines(meta.student_targets, "  "));
  lines.push("evidence_types:");
  for (const type of meta.evidence_types ?? []) lines.push(`  - ${yamlValue(type)}`);
  if (!(meta.evidence_types ?? []).length) lines.push("  []");
  if (meta.evidence_note) lines.push(`evidence_note: ${yamlValue(meta.evidence_note)}`);
  if (meta.plan_id) lines.push(`plan_id: ${yamlValue(meta.plan_id)}`);
  lines.push("---");
  lines.push("");
  lines.push(`# ${meta.title}`);
  lines.push("");
  lines.push(`> 类型：${meta.type} ｜ 导师：${meta.mentor || "未填写"}`);
  lines.push("");
  lines.push("## 简介");
  lines.push("");
  lines.push(meta.description || "（补充这个项目要做什么、为什么做。）");
  lines.push("");
  lines.push("## 项目目标");
  lines.push("");
  lines.push(...targetTableLines(meta.targets ?? [], "project", meta.goals));
  lines.push("");
  lines.push("## 评估证据规划");
  lines.push("");
  if ((meta.evidence_types ?? []).length) {
    lines.push(`- 主要证据类型：${(meta.evidence_types ?? []).join("、")}`);
  }
  if (meta.evidence_note) {
    lines.push(`- 学习单与证据要求：${meta.evidence_note}`);
  }
  if (!(meta.evidence_types ?? []).length && !meta.evidence_note) {
    lines.push("（尚未填写。建议为关键步骤设计学习单，并安排分享/展示活动。）");
  }
  lines.push("");
  lines.push("## 行动设计");
  lines.push("");
  lines.push("（行动列表由插件同步；按 No.01、No.02 顺序生成。）");
  lines.push("");
  return lines.join("\n");
}

function renderGroupNote(meta: GroupMeta): string {
  const lines: string[] = [];
  lines.push("---");
  lines.push("type: group");
  lines.push(`group_id: ${yamlValue(meta.group_id)}`);
  lines.push(`name: ${yamlValue(meta.name)}`);
  lines.push(`mentor: ${yamlValue(meta.mentor)}`);
  lines.push(`series: ${yamlValue(meta.series)}`);
  lines.push(`created_at: ${yamlValue(meta.created_at)}`);
  lines.push("members:");
  for (const member of meta.members) lines.push(`  - ${yamlValue(member)}`);
  if (!meta.members.length) lines.push("  []");
  lines.push("---");
  lines.push("");
  lines.push(`# ${meta.name}`);
  lines.push("");
  lines.push(`> 所属项目：${meta.series || "未指定"} ｜ 导师：${meta.mentor || "未填写"}`);
  lines.push("");
  lines.push("## 成员");
  lines.push("");
  if (meta.members.length) for (const member of meta.members) lines.push(`- ${member}`);
  else lines.push("（补充固定成员。）");
  lines.push("");
  lines.push("## 说明");
  lines.push("");
  lines.push(meta.description || "（这个小组固定参与哪些项目/行动。）");
  lines.push("");
  return lines.join("\n");
}

export async function createStudentProfile(
  app: App,
  settings: AssessmentSettings,
  name: string,
  aliases: string[] = [],
): Promise<string> {
  const clean = sanitizeName(name);
  const folder = `${studentRoot(settings)}/${clean}`;
  await ensureFolder(app, folder);
  const existing = await findStudentNote(app, folder);
  if (existing) return folder;
  const noteName = await uniqueEntityNoteName(app, clean, "学员");
  const notePath = `${folder}/${noteName}.md`;
  if (!(await pathExists(app, notePath))) {
    await writeText(
      app,
      notePath,
      [
        "---",
        "type: student",
        `name: ${yamlValue(clean)}`,
        'alias: ""',
        `created_at: ${yamlValue(nowISO())}`,
        "---",
        "",
        `# ${clean}`,
        "",
        "## 个性化目标",
        "",
        "（导师可在这里补充该学员本阶段的个性化素养目标。）",
        "",
        "## 参与行动",
        "",
        "（生成阶段报告时会自动汇总。）",
        "",
        "## 阶段报告",
        "",
      ].join("\n"),
    );
  }
  return folder;
}

export async function findActivityReportPath(app: App, record: ActivityRecord): Promise<string | null> {
  const candidates = [
    `${record.folder}/${SUBFOLDERS.reports}/${activityReportFileName(record.meta)}`,
    `${record.folder}/${SUBFOLDERS.reports}/行动成长报告.md`,
    `${record.folder}/${SUBFOLDERS.reports}/行动成长报告.md`,
  ];
  for (const path of candidates) {
    if (await pathExists(app, path)) return path;
  }
  return null;
}

export async function findActionProcessReportPath(
  app: App,
  record: ActivityRecord,
): Promise<string | null> {
  const path = `${record.folder}/${SUBFOLDERS.reports}/${ACTION_PROCESS_REPORT_NOTE}`;
  return (await pathExists(app, path)) ? path : null;
}

export async function listStudentProfiles(app: App, settings: AssessmentSettings): Promise<StudentProfile[]> {
  const folders = await listFolders(app, studentRoot(settings));
  const profiles: StudentProfile[] = [];
  for (const folder of folders) {
    const notePath = await findStudentNote(app, folder);
    if (!notePath) continue;
    try {
      const markdown = await readText(app, notePath);
      const { frontmatter } = splitFrontmatter(markdown);
      let raw: Record<string, unknown> = {};
      if (frontmatter.trim()) {
        try {
          raw = asRecord(parseYaml(frontmatter));
        } catch {
          raw = {};
        }
      }
      const name = asString(raw.name) || folder.split("/").pop() || "";
      const alias = asString(raw.alias ?? raw.external_name ?? raw.public_name);
      const aliases = asStringArray(raw.aliases ?? raw.nicknames);
      if (name) profiles.push({ name, alias, aliases, notePath });
    } catch {
      /* 跳过读不出来的旧档案 */
    }
  }
  profiles.sort((a, b) => a.name.localeCompare(b.name, "zh"));
  return profiles;
}

function stepResourcesCell(step: ActionStep): string {
  if (!step.resources.length) return "—";
  return step.resources
    .map((resource) => {
      const location = resource.path ? `（${resource.path}）` : resource.url ? `（${resource.url}）` : "";
      return `${resource.type}：${resource.title}${location}`;
    })
    .map(markdownCell)
    .join("<br>");
}

function stepWorksheetCell(step: ActionStep): string {
  const design = step.evidenceDesign;
  if (design?.worksheetTitle || design?.worksheetTask) {
    const title = design.worksheetTitle || "学习单";
    return markdownCell(design.worksheetTask ? `${title}：${design.worksheetTask}` : title);
  }
  return (step.evidencePlan ?? []).map(markdownCell).filter(Boolean).join("<br>") || "—";
}

function stepSharingCell(step: ActionStep): string {
  return markdownCell(step.evidenceDesign?.sharing ?? "") || "—";
}

function stepEvidenceCell(step: ActionStep): string {
  return (step.evidenceDesign?.evidence ?? []).map(markdownCell).filter(Boolean).join("<br>") || "—";
}

function renderStepSectionLines(steps: ActionStep[]): string[] {
  const lines: string[] = [];
  lines.push("## 行动步骤");
  lines.push("");
  if (!steps.length) {
    lines.push("（待补充：每一步写清学生做什么、预计时长、关联目标；关键步骤请补充学习单与证据设计。）");
    lines.push("");
    return lines;
  }
  lines.push("| 序号 | 步骤 | 时长 | 关联目标 | 学习单 | 分享/展示 | 证据材料 |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const step of steps) {
    lines.push(
      `| ${step.order} | ${markdownCell(step.content)} | ${
        step.duration ? `${step.duration} 分钟` : "—"
      } | ${markdownCell(step.goalRefs.join("、")) || "—"} | ${stepWorksheetCell(step)} | ${stepSharingCell(step)} | ${stepEvidenceCell(step)} |`,
    );
  }
  lines.push("");
  const detailSections: string[] = [];
  for (const step of steps) {
    const rows: string[] = [];
    if (step.resources.length) rows.push(`- 资源：${stepResourcesCell(step)}`);
    if (step.teacherMoves?.length) rows.push(`- 教师支持：${step.teacherMoves.map(markdownCell).join("<br>")}`);
    if (step.evidenceDesign?.observationCues?.length) {
      rows.push(`- 观察线索：${step.evidenceDesign.observationCues.map(markdownCell).join("<br>")}`);
    }
    if (rows.length) {
      detailSections.push(`### 步骤 ${step.order}：${step.content}`, "", ...rows, "");
    }
  }
  if (detailSections.length) {
    lines.push("<details>", "<summary>更多教学细节</summary>", "", ...detailSections, "</details>", "");
  }
  return lines;
}

function renderActivityNote(meta: ActivityMeta): string {
  const lines: string[] = [];
  lines.push("---");
  lines.push(`action_id: ${yamlValue(meta.action_id)}`);
  lines.push(`title: ${yamlValue(meta.title)}`);
  lines.push(`type: ${yamlValue(meta.type)}`);
  lines.push(`date: ${yamlValue(meta.date)}`);
  lines.push(`start_time: ${yamlValue(meta.start_time)}`);
  lines.push(`end_time: ${yamlValue(meta.end_time)}`);
  lines.push(`mentor: ${yamlValue(meta.mentor)}`);
  lines.push(`series: ${yamlValue(meta.series)}`);
  lines.push(`series_id: ${yamlValue(meta.series_id)}`);
  lines.push(`sequence: ${meta.sequence ?? ""}`);
  lines.push("groups:");
  for (const group of meta.groups) lines.push(`  - ${yamlValue(group)}`);
  if (!meta.groups.length) lines.push("  []");
  lines.push("getnote_ids:");
  for (const id of meta.getnote_ids) lines.push(`  - ${yamlValue(id)}`);
  if (!meta.getnote_ids.length) lines.push("  []");
  lines.push("participants:");
  for (const name of meta.participants) lines.push(`  - ${yamlValue(name)}`);
  if (!meta.participants.length) lines.push("  []");
  lines.push("goals:");
  for (const goal of meta.goals) lines.push(`  - ${yamlValue(goal)}`);
  if (!meta.goals.length) lines.push("  []");
  lines.push("steps:");
  if (!(meta.steps ?? []).length) {
    lines.push("  []");
  } else {
    for (const step of meta.steps ?? []) {
      lines.push(`  - id: ${yamlValue(step.id)}`);
      lines.push(`    order: ${step.order}`);
      lines.push(`    content: ${yamlValue(step.content)}`);
      if (step.duration) lines.push(`    duration: ${step.duration}`);
      lines.push("    goalRefs:");
      for (const goal of step.goalRefs) lines.push(`      - ${yamlValue(goal)}`);
      if (!step.goalRefs.length) lines.push("      []");
      lines.push("    resources:");
      if (!step.resources.length) {
        lines.push("      []");
      } else {
        for (const resource of step.resources) {
          lines.push(`      - type: ${yamlValue(resource.type)}`);
          lines.push(`        title: ${yamlValue(resource.title)}`);
          if (resource.path) lines.push(`        path: ${yamlValue(resource.path)}`);
          if (resource.url) lines.push(`        url: ${yamlValue(resource.url)}`);
        }
      }
      for (const [key, values] of [
        ["teacherMoves", step.teacherMoves],
        ["studentTasks", step.studentTasks],
        ["observationFocus", step.observationFocus],
        ["evidencePlan", step.evidencePlan],
      ] as Array<[string, string[] | undefined]>) {
        if (!values?.length) continue;
        lines.push(`    ${key}:`);
        for (const value of values) lines.push(`      - ${yamlValue(value)}`);
      }
      const design = step.evidenceDesign;
      if (design) {
        lines.push("    evidenceDesign:");
        if (design.worksheetTitle) lines.push(`      worksheetTitle: ${yamlValue(design.worksheetTitle)}`);
        if (design.worksheetTask) lines.push(`      worksheetTask: ${yamlValue(design.worksheetTask)}`);
        if (design.sharing) lines.push(`      sharing: ${yamlValue(design.sharing)}`);
        if (design.evidence?.length) {
          lines.push("      evidence:");
          for (const value of design.evidence) lines.push(`        - ${yamlValue(value)}`);
        }
        if (design.observationCues?.length) {
          lines.push("      observationCues:");
          for (const value of design.observationCues) lines.push(`        - ${yamlValue(value)}`);
        }
      }
    }
  }
  if (meta.steps_status === "needs_review") lines.push('steps_status: "needs_review"');
  if (meta.design) {
    lines.push("design:");
    for (const [key, values] of [
      ["materials", meta.design.materials],
      ["differentiation", meta.design.differentiation],
      ["risks", meta.design.risks],
      ["flow", meta.design.flow],
    ] as Array<[string, string[] | undefined]>) {
      if (!values?.length) continue;
      lines.push(`  ${key}:`);
      for (const value of values) lines.push(`    - ${yamlValue(value)}`);
    }
  }
  lines.push(`framework: ${yamlValue(meta.framework)}`);
  lines.push("framework_refs:");
  for (const ref of meta.framework_refs ?? []) {
    lines.push(`  - id: ${yamlValue(ref.id)}`);
    lines.push(`    role: ${yamlValue(ref.role)}`);
    if (ref.source) lines.push(`    source: ${ref.source}`);
  }
  if (!(meta.framework_refs ?? []).length) lines.push("  []");
  lines.push("targets:");
  if (!(meta.targets ?? []).length) lines.push("  []");
  else for (const target of meta.targets ?? []) lines.push(...targetYamlLines(target, "  "));
  lines.push("student_targets:");
  lines.push(...studentTargetsYamlLines(meta.student_targets, "  "));
  if (meta.plan_id) lines.push(`plan_id: ${yamlValue(meta.plan_id)}`);
  lines.push(`status: ${yamlValue(meta.status)}`);
  lines.push("---");
  lines.push("");
  lines.push(`# ${meta.sequence ? `${actionNo(meta.sequence)} ` : ""}${meta.title}`);
  lines.push("");
  const timeLabel = [meta.date, meta.start_time, meta.end_time].filter(Boolean).join(" ");
  if (meta.series) {
    lines.push(`> 项目：${meta.series}${meta.sequence ? ` · ${actionNo(meta.sequence)}` : ""}`);
    if (meta.groups.length) lines.push(`> 小组：${meta.groups.join("、")}`);
    lines.push(`> 时间：${timeLabel}`);
    lines.push("");
  } else if (timeLabel) {
    lines.push(`> 时间：${timeLabel}`);
    lines.push("");
  }
  lines.push("## 行动目标");
  lines.push("");
  lines.push(...targetTableLines(meta.targets ?? [], "action", meta.goals));
  lines.push("");
  lines.push("## 行动整体设计");
  lines.push("");
  const designLines: string[] = [];
  if (meta.design?.materials?.length) designLines.push(`- 材料/场地：${meta.design.materials.join("、")}`);
  if (meta.design?.differentiation?.length) designLines.push(`- 差异化支持：${meta.design.differentiation.join("、")}`);
  if (meta.design?.risks?.length) designLines.push(`- 风险与替代：${meta.design.risks.join("、")}`);
  lines.push(...(designLines.length ? designLines : ["（可选：记录本次行动的整体材料、差异化支持和风险。）"]));
  lines.push("");
  lines.push(...renderStepSectionLines(meta.steps ?? []));
  lines.push("## 观察记录");
  lines.push("");
  lines.push("（导师复盘、学习故事可以写在这里，也可以写成 md 放进 观察/ 目录。）");
  lines.push("");
  lines.push("## 素材");
  lines.push("");
  lines.push("把学习单、作品、录音、照片、视频放进 素材/，然后运行「扫描素材」和「AI 整理」。");
  lines.push("");
  lines.push("## 报告");
  lines.push("");
  lines.push("生成后见 报告/行动成长报告.md。");
  lines.push("");
  return lines.join("\n");
}

export async function renameActivityForSequence(
  app: App,
  settings: AssessmentSettings,
  record: ActivityRecord,
  nextSequence: number,
): Promise<ActivityRecord> {
  const sequence = Math.max(1, Math.round(nextSequence));
  const parent = parentOf(record.folder);
  const targetFolder = `${parent}/${activityFolderName(sequence, record.meta.title)}`;
  if (normalizePath(targetFolder) !== normalizePath(record.folder)) {
    const folder = app.vault.getAbstractFileByPath(normalizePath(record.folder));
    if (!(folder instanceof TFolder)) return record;
    if (app.vault.getAbstractFileByPath(normalizePath(targetFolder))) {
      throw new Error(`目标行动文件夹已存在：${targetFolder}`);
    }
    await app.fileManager.renameFile(folder, normalizePath(targetFolder));
  }

  let notePath = await findEntityNote(app, targetFolder, "action");
  if (notePath) {
    const desired = `${actionFileBase(sequence, record.meta.title)}.md`;
    const current = notePath.split("/").pop() ?? "";
    if (current !== desired) {
      const file = app.vault.getAbstractFileByPath(normalizePath(notePath));
      if (file instanceof TFile) {
        await app.fileManager.renameFile(file, normalizePath(`${targetFolder}/${desired}`));
        notePath = `${targetFolder}/${desired}`;
      }
    }
    const markdown = await readText(app, notePath);
    const { frontmatter, body } = splitFrontmatter(markdown);
    const nextFrontmatter = /^sequence:\s*.*$/m.test(frontmatter)
      ? frontmatter.replace(/^sequence:\s*.*$/m, `sequence: ${sequence}`)
      : `${frontmatter.trimEnd()}\nsequence: ${sequence}`;
    const nextBody = body.replace(/^#\s+.*$/m, `# ${actionNo(sequence)} ${record.meta.title}`);
    await writeText(app, notePath, `---\n${nextFrontmatter}\n---\n${nextBody}`);
  }

  return (await readActivity(app, targetFolder)) ?? record;
}

export async function normalizeActionNumbers(
  app: App,
  settings: AssessmentSettings,
  seriesTitle?: string,
): Promise<number> {
  const activities = (await listActivities(app, settings)).filter(
    (activity) => !seriesTitle || activity.meta.series === seriesTitle,
  );
  const groups = new Map<string, ActivityRecord[]>();
  for (const activity of activities) {
    const key = activity.meta.series || "__unassigned__";
    const list = groups.get(key) ?? [];
    list.push(activity);
    groups.set(key, list);
  }
  let changed = 0;
  for (const list of groups.values()) {
    list.sort((a, b) => {
      const aSequence = a.meta.sequence ?? Number.MAX_SAFE_INTEGER;
      const bSequence = b.meta.sequence ?? Number.MAX_SAFE_INTEGER;
      return aSequence - bSequence || (a.meta.date || "").localeCompare(b.meta.date || "");
    });
    for (const [index, activity] of list.entries()) {
      if (activity.meta.sequence === index + 1 && /^No\.\d+_/.test(activity.folder.split("/").pop() ?? "")) {
        continue;
      }
      await renameActivityForSequence(app, settings, activity, index + 1);
      changed++;
    }
  }
  return changed;
}

export async function createActivity(
  app: App,
  settings: AssessmentSettings,
  input: NewActivityInput,
): Promise<ActivityRecord> {
  const requestedSeries = input.series.trim();
  const unassigned = !requestedSeries || requestedSeries === "暂不归属";
  const seriesRecord = unassigned ? null : await ensureSeriesFolder(app, settings, requestedSeries);
  const actionRoot = unassigned
    ? `${seriesRoot(settings)}/暂不归属/${ACTIONS_SUBFOLDER}`
    : seriesActionsFolder(seriesRecord!.folder);
  await ensureFolder(app, actionRoot);
  const date = input.date || todayISO();
  const requestedSequence = Number(input.sequence);
  let sequence = Number.isFinite(requestedSequence) && requestedSequence > 0
    ? Math.round(requestedSequence)
    : 0;
  let maxSequence = 0;
  const usedSequences = new Set<number>();
  for (const existingFolder of await listFolders(app, actionRoot)) {
    const match = /^No\.(\d+)_/.exec(existingFolder.split("/").pop() ?? "");
    if (match) {
      const value = Number(match[1]);
      maxSequence = Math.max(maxSequence, value);
      usedSequences.add(value);
    }
  }
  if (!sequence || usedSequences.has(sequence)) sequence = maxSequence + 1;
  const base = activityFolderName(sequence, input.title);
  const folder = await uniqueFolder(app, actionRoot, base);
  for (const sub of Object.values(SUBFOLDERS)) {
    await ensureFolder(app, `${folder}/${sub}`);
  }

  const groups = input.groups ?? [];
  const groupMembers: string[] = [];
  for (const groupName of groups) {
    const group = (await listGroups(app, settings)).find((item) => item.meta.name === groupName);
    if (group) groupMembers.push(...group.meta.members);
  }
  const participants = unique([...parseParticipants(input.participantsText), ...groupMembers]);
  const goals = parseGoals(input.goalsText);
  const type: ActivityType = normalizeActivityType(input.type);
  const meta: ActivityMeta = {
    action_id: `act_${date.replace(/\D/g, "")}_${Math.random().toString(36).slice(2, 8)}`,
    title: input.title.trim() || "未命名行动",
    type,
    date,
    start_time: input.startTime.trim(),
    end_time: input.endTime.trim(),
    mentor: input.mentor.trim(),
    participants,
    goals,
    steps: normalizeActionSteps(input.steps),
    design: input.design,
    steps_status: "ready",
    framework: seriesRecord?.meta.framework_refs?.[0]?.id || resolveFrameworkPath(settings),
    framework_refs: (() => {
      const refs = seriesRecord?.meta.framework_refs?.length
        ? [...seriesRecord.meta.framework_refs]
        : input.framework_refs?.length
          ? [...input.framework_refs]
          : [];
      for (const target of input.targets ?? []) {
        if (!target.frameworkId) continue;
        if (!refs.some((ref) => ref.id === target.frameworkId && ref.source === target.source)) {
          refs.push({ id: target.frameworkId, role: "supplementary", source: target.source });
        }
      }
      return refs;
    })(),
    targets:
      input.targets?.length
        ? input.targets
        : seriesRecord?.meta.targets?.length
          ? seriesRecord.meta.targets
          : [],
    student_targets: input.student_targets ?? {},
    plan_id: input.plan_id,
    status: input.status?.trim() || "收集中",
    series: seriesRecord?.meta.title ?? "",
    series_id: seriesRecord?.meta.series_id ?? "",
    sequence,
    groups,
    getnote_ids: [],
  };

  const noteName = await uniqueEntityNoteName(
    app,
    actionFileBase(sequence, meta.title),
    seriesRecord?.meta.title ?? "暂不归属",
  );
  const notePath = `${folder}/${noteName}.md`;
  await writeText(app, notePath, renderActivityNote(meta));
  for (const name of participants) {
    await createStudentProfile(app, settings, name);
  }
  const body = renderActivityNote(meta);
  return { folder, notePath, meta, body };
}

export async function updateActivityStatus(app: App, folder: string, status: string): Promise<void> {
  const notePath = await findEntityNote(app, folder, "action");
  if (!notePath) return;
  const file = app.vault.getAbstractFileByPath(normalizePath(notePath));
  if (file instanceof TFile) {
    await app.fileManager.processFrontMatter(file, (frontmatter) => {
      const data = frontmatter as Record<string, unknown>;
      data.status = status;
      data.updated = nowISO();
    });
  }
}

export async function updateActivityParticipants(app: App, folder: string, participants: string[]): Promise<void> {
  const notePath = await findEntityNote(app, folder, "action");
  if (!notePath) return;
  const file = app.vault.getAbstractFileByPath(normalizePath(notePath));
  if (file instanceof TFile) {
    await app.fileManager.processFrontMatter(file, (frontmatter) => {
      const data = frontmatter as Record<string, unknown>;
      data.participants = unique(participants.map((name) => name.trim()).filter(Boolean));
      data.updated = nowISO();
    });
  }
}

export async function updateActivitySteps(
  app: App,
  folder: string,
  steps: ActionStep[],
): Promise<void> {
  const notePath = await findEntityNote(app, folder, "action");
  if (!notePath) throw new Error("找不到行动笔记，无法保存步骤。");
  const file = app.vault.getAbstractFileByPath(normalizePath(notePath));
  if (!(file instanceof TFile)) throw new Error("行动笔记不是可编辑文件。");
  await app.fileManager.processFrontMatter(file, (frontmatter) => {
    const data = frontmatter as Record<string, unknown>;
    data.steps = steps;
    data.steps_status = "ready";
    data.updated = nowISO();
  });

  const markdown = await readText(app, notePath);
  const { frontmatter, body } = splitFrontmatter(markdown);
  const section = renderStepSectionLines(steps).join("\n").trimEnd();
  const heading = "## 行动步骤";
  const start = body.indexOf(heading);
  let nextBody: string;
  if (start >= 0) {
    const afterHeading = body.slice(start + heading.length);
    const next = /\n##\s+/.exec(afterHeading);
    const end = next ? start + heading.length + next.index + 1 : body.length;
    nextBody = `${body.slice(0, start)}${section}\n\n${body.slice(end).replace(/^\n+/, "")}`;
  } else {
    const anchor = body.indexOf("## 观察记录");
    nextBody = anchor >= 0
      ? `${body.slice(0, anchor)}${section}\n\n${body.slice(anchor)}`
      : `${body.trimEnd()}\n\n${section}\n`;
  }
  await writeText(app, notePath, `---\n${frontmatter}\n---\n${nextBody}`);
}

export async function listArtifacts(app: App, activityFolder: string): Promise<ArtifactInfo[]> {
  const materials = `${activityFolder}/${SUBFOLDERS.materials}`;
  const files = await walkFiles(app, materials);
  const transcriptFolder = `${activityFolder}/${SUBFOLDERS.transcripts}`;
  const descriptionPath = `${transcriptFolder}/${"图像说明.md"}`;
  const descriptions = (await pathExists(app, descriptionPath)) ? await readText(app, descriptionPath) : "";
  const linkStore = await readArtifactLinkStore(app, activityFolder);
  const out: ArtifactInfo[] = [];
  for (const file of files) {
    const name = file.split("/").pop() ?? file;
    const stat = await app.vault.adapter.stat(file);
    const hasTranscript = await pathExists(app, `${transcriptFolder}/${stemOf(name)}.md`);
    out.push({
      path: file,
      relativePath: relativeArtifactPath(activityFolder, file),
      name,
      stem: stemOf(name),
      kind: classifyFile(name),
      size: stat?.size ?? 0,
      mtime: stat?.mtime ?? 0,
      hasTranscript,
      hasDescription: descriptions.includes(`## ${name}`),
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, "zh"));
  return applyArtifactLinks(out, linkStore);
}

export interface TextBlock {
  label: string;
  text: string;
}

export async function collectTextBlocks(app: App, activityFolder: string): Promise<TextBlock[]> {
  const out: TextBlock[] = [];
  for (const sub of [SUBFOLDERS.observations, SUBFOLDERS.transcripts, SUBFOLDERS.materials]) {
    const root = `${activityFolder}/${sub}`;
    for (const file of await walkFiles(app, root)) {
      if (!/\.(md|markdown|txt|csv)$/i.test(file)) continue;
      try {
        const text = await readText(app, file);
        if (text.trim()) out.push({ label: file.replace(`${activityFolder}/`, ""), text });
      } catch {
        /* 跳过读不出来的文件 */
      }
    }
  }
  return out;
}

export async function normalizeEntityFilenames(app: App, settings: AssessmentSettings): Promise<number> {
  let changed = 0;
  const renameNote = async (
    notePath: string,
    folder: string,
    desired: string,
    suffix: string,
  ): Promise<void> => {
    const current = notePath.split("/").pop()?.replace(/\.md$/i, "") ?? "";
    const base = sanitizeName(desired);
    if (current === base) return;
    const nextName = await uniqueEntityNoteName(app, desired, suffix, notePath);
    if (nextName === current) return;
    const file = app.vault.getAbstractFileByPath(normalizePath(notePath));
    if (!(file instanceof TFile)) return;
    await app.fileManager.renameFile(file, normalizePath(`${folder}/${nextName}.md`));
    changed++;
  };

  for (const activity of await listActivities(app, settings)) {
    await renameNote(activity.notePath, activity.folder, activity.meta.title, "行动");
  }
  for (const series of await listSeriesRecords(app, settings)) {
    await renameNote(series.notePath, series.folder, series.meta.title, "系列");
  }
  for (const group of await listGroups(app, settings)) {
    await renameNote(group.notePath, group.folder, group.meta.name, "小组");
  }

  const names = unique([
    ...(await listActivities(app, settings)).flatMap((activity) => activity.meta.participants),
    ...(await listGroups(app, settings)).flatMap((group) => group.meta.members),
  ]);
  for (const name of names) {
    const folder = `${studentRoot(settings)}/${sanitizeName(name)}`;
    const notePath = await findStudentNote(app, folder);
    if (notePath) await renameNote(notePath, folder, name, "学员");
  }
  return changed;
}

interface EntityLink {
  name: string;
  path: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function autoLinkBody(
  body: string,
  index: EntityLink[],
  skipNames: Set<string>,
  used = new Set<string>(),
): string {
  const usable = index.filter((item) => item.name.length >= 2 && !skipNames.has(item.name));
  if (!usable.length) return body;
  const byName = new Map(usable.map((item) => [item.name, item]));
  const names = [...new Set(usable.map((item) => item.name))].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(names.map(escapeRegExp).join("|"), "g");
  const protectedPattern =
    /(```[\s\S]*?```|`[^`\n]*`|\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|<!--[\s\S]*?-->|<[^>]+>)/g;

  const linkSegment = (segment: string): string =>
    segment.replace(pattern, (matched) => {
      if (used.has(matched)) return matched;
      const entity = byName.get(matched);
      if (!entity) return matched;
      used.add(matched);
      return wikiLink(entity.path, matched);
    });

  let output = "";
  let cursor = 0;
  for (const match of body.matchAll(protectedPattern)) {
    const start = match.index ?? 0;
    output += linkSegment(body.slice(cursor, start));
    output += match[0];
    cursor = start + match[0].length;
  }
  output += linkSegment(body.slice(cursor));
  return output;
}

async function syncInlineLinks(
  app: App,
  path: string,
  index: EntityLink[],
  skipNames: Set<string>,
): Promise<void> {
  if (!(await pathExists(app, path))) return;
  const markdown = await readText(app, path);
  const frontmatterMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  const prefix = frontmatterMatch ? frontmatterMatch[0] : "";
  const body = markdown.slice(prefix.length);
  const range = relationSectionRange(body);
  const block = range ? body.slice(range.start, range.end) : "";
  const bodyWithoutBlock = range ? `${body.slice(0, range.start)}${body.slice(range.end)}` : body;

  const byPath = new Map(index.map((item) => [item.path.replace(/\.md$/i, ""), item.name]));
  const names = new Set(index.map((item) => item.name));
  const used = new Set<string>();
  const linkPattern = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  for (const link of bodyWithoutBlock.matchAll(linkPattern)) {
    const target = link[1].replace(/\.md$/i, "");
    const label = link[2] ?? target.split("/").pop() ?? "";
    const name = byPath.get(target) ?? label;
    if (name && names.has(name)) used.add(name);
  }

  const nextBody = autoLinkBody(bodyWithoutBlock, index, skipNames, used);
  const next = block ? `${nextBody.trimEnd()}\n\n${block}` : nextBody;
  if (next !== body) await writeText(app, path, `${prefix}${next}`);
}

async function frameworkLinkIndex(
  app: App,
  settings: AssessmentSettings,
): Promise<Map<string, { name: string; path: string }>> {
  const root = normalizePath(`${settings.dataRoot}/${FOLDERS.framework}/`);
  const index = new Map<string, { name: string; path: string }>();
  for (const file of app.vault.getFiles()) {
    if (file.extension !== "md" || !file.path.startsWith(root)) continue;
    if (/\/导师信息\.md$/i.test(file.path)) continue;
    const markdown = await readText(app, file.path);
    const frontmatter = splitFrontmatter(markdown).frontmatter;
    const read = (key: string): string => {
      const match = new RegExp(`(?:^|\\n)${key}:\\s*["']?([^"\\n]+)["']?\\s*$`, "m").exec(frontmatter);
      return match?.[1]?.trim() ?? "";
    };
    const id = read("framework_id");
    if (!id) continue;
    const name = read("name") || file.basename.replace(/\.md$/i, "");
    index.set(id, { name, path: file.path });
  }
  return index;
}

function overviewLink(path: string, label: string): string {
  return wikiLink(path, label);
}

async function writeInfoOverview(
  app: App,
  settings: AssessmentSettings,
  activities: ActivityRecord[],
  seriesList: SeriesRecord[],
  groupList: GroupRecord[],
  studentNames: string[],
  studentNotes: Map<string, string>,
): Promise<void> {
  const lines = [
    "---",
    "type: literacy-info-overview",
    `updated: "${new Date().toISOString()}"`,
    "---",
    "",
    "# 信息总览",
    "",
    "> 本文件由素养教师工作台自动维护；点击链接进入对应项目、行动或学员信息。",
    "",
    "## 项目/课程",
    "",
  ];
  const projectNames = new Set<string>();
  for (const series of seriesList) {
    projectNames.add(series.meta.title);
    const related = activities.filter((activity) => activity.meta.series === series.meta.title);
    lines.push(`- ${overviewLink(series.notePath, series.meta.title)}（${related.length} 个行动/课时）`);
    for (const activity of related) {
      lines.push(`  - ${overviewLink(activity.notePath, activity.meta.title)}${activity.meta.date ? ` · ${activity.meta.date}` : ""}`);
    }
  }
  for (const activity of activities) {
    if (!activity.meta.series || projectNames.has(activity.meta.series)) continue;
    projectNames.add(activity.meta.series);
    lines.push(`- ${activity.meta.series}（未找到项目笔记，以下为关联行动）`);
    for (const related of activities.filter((item) => item.meta.series === activity.meta.series)) {
      lines.push(`  - ${overviewLink(related.notePath, related.meta.title)}${related.meta.date ? ` · ${related.meta.date}` : ""}`);
    }
  }
  if (!projectNames.size) lines.push("- 暂无项目/课程。");

  lines.push("", "## 学员信息", "");
  if (studentNames.length) {
    for (const name of studentNames) {
      const note = studentNotes.get(name);
      const count = activities.filter((activity) => activity.meta.participants.includes(name)).length;
      lines.push(`- ${note ? overviewLink(note, name) : name}（参与 ${count} 个行动/课时）`);
    }
  } else {
    lines.push("- 暂无学员。");
  }

  lines.push("", "## 小组", "");
  if (groupList.length) {
    for (const group of groupList) {
      lines.push(`- ${overviewLink(group.notePath, group.meta.name)}（${group.meta.members.length} 名成员）`);
    }
  } else {
    lines.push("- 暂无学习小组。");
  }

  lines.push(
    "",
    "## 导师信息",
    "",
    `- ${overviewLink(`${settings.dataRoot}/导师信息.md`, "导师信息")}`,
    "",
  );
  await writeText(app, `${settings.dataRoot}/${INFO_OVERVIEW_NOTE}`, lines.join("\n"));
}

export async function syncAllRelations(app: App, settings: AssessmentSettings): Promise<void> {
  let activities = await listActivities(app, settings);
  for (const activity of [...activities]) {
    if (!activity.meta.sequence) continue;
    const expected = activityFolderName(activity.meta.sequence, activity.meta.title);
    if (activity.folder.split("/").pop() !== expected) {
      try {
        await renameActivityForSequence(app, settings, activity, activity.meta.sequence);
      } catch {
        /* Keep syncing even if a folder name cannot be normalized. */
      }
    }
  }
  activities = await listActivities(app, settings);
  const seriesList = await listSeriesRecords(app, settings);
  const frameworkIndex = await frameworkLinkIndex(app, settings);
  const groupList = await listGroups(app, settings);
  const studentNames = unique([
    ...activities.flatMap((activity) => activity.meta.participants),
    ...groupList.flatMap((group) => group.meta.members),
  ]);
  const studentNotes = new Map<string, string>();
  for (const name of studentNames) {
    await createStudentProfile(app, settings, name);
    const folder = `${studentRoot(settings)}/${sanitizeName(name)}`;
    const note = await findStudentNote(app, folder);
    if (note) studentNotes.set(name, note);
  }

  const entityMap = new Map<string, string>();
  const addEntity = (name: string, path: string) => {
    if (name.length >= 2 && !entityMap.has(name)) entityMap.set(name, path);
  };
  for (const series of seriesList) addEntity(series.meta.title, series.notePath);
  for (const group of groupList) addEntity(group.meta.name, group.notePath);
  for (const [name, path] of studentNotes) addEntity(name, path);
  for (const activity of activities) addEntity(activity.meta.title, activity.notePath);
  for (const framework of frameworkIndex.values()) addEntity(framework.name, framework.path);
  const entityIndex: EntityLink[] = [...entityMap].map(([name, path]) => ({ name, path }));

  const studentLink = (name: string) => {
    const note = studentNotes.get(name);
    return note ? wikiLink(note, name) : name;
  };
  const groupLink = (name: string) => {
    const group = groupList.find((item) => item.meta.name === name);
    return group ? wikiLink(group.notePath, name) : name;
  };
  const seriesLink = (name: string) => {
    const series = seriesList.find((item) => item.meta.title === name);
    return series ? wikiLink(series.notePath, name) : name;
  };
  const actionLink = (activity: ActivityRecord) => wikiLink(activity.notePath, activity.meta.title);
  const frameworkLinks = (refs: { id: string }[] | undefined): string => {
    const links = (refs ?? [])
      .map((ref) => frameworkIndex.get(ref.id))
      .filter((item): item is { name: string; path: string } => Boolean(item))
      .map((item) => wikiLink(item.path, item.name));
    return links.length ? unique(links).join("、") : "暂未绑定";
  };

  const relationBlock = (activity: ActivityRecord): string => {
    const lines = ["## 关联", ""];
    lines.push(`- 项目：${activity.meta.series ? seriesLink(activity.meta.series) : "暂不归属"}`);
    if (activity.meta.groups.length) {
      lines.push(`- 小组：${activity.meta.groups.map(groupLink).join("、")}`);
    }
    if (activity.meta.participants.length) {
      lines.push(`- 学员：${activity.meta.participants.map(studentLink).join("、")}`);
    }
    lines.push(`- 框架：${frameworkLinks(activity.meta.framework_refs)}`);
    return lines.join("\n");
  };

  for (const activity of activities) {
    await upsertLinkBlock(app, activity.notePath, relationBlock(activity));
    await syncInlineLinks(app, activity.notePath, entityIndex, new Set([activity.meta.title]));
    const reportPath = await findActivityReportPath(app, activity);
    if (reportPath) {
      await upsertLinkBlock(app, reportPath, relationBlock(activity));
      await syncInlineLinks(app, reportPath, entityIndex, new Set());
    }
    const evidencePath = `${activity.folder}/${SUBFOLDERS.evidence}/证据.md`;
    if (await pathExists(app, evidencePath)) {
      await syncInlineLinks(app, evidencePath, entityIndex, new Set());
    }
    for (const observation of await walkFiles(app, `${activity.folder}/${SUBFOLDERS.observations}`)) {
      if (/\.md$/i.test(observation)) await syncInlineLinks(app, observation, entityIndex, new Set());
    }
  }

  for (const series of seriesList) {
    const relatedActions = activities.filter((activity) => activity.meta.series === series.meta.title);
    const relatedGroups = groupList.filter(
      (group) =>
        group.meta.series === series.meta.title ||
        relatedActions.some((activity) => activity.meta.groups.includes(group.meta.name)),
    );
    const relatedStudents = unique(relatedActions.flatMap((activity) => activity.meta.participants));
    const projectMarkdown = await readText(app, series.notePath);
    await writeText(app, series.notePath, upsertProjectActionList(projectMarkdown, projectActionListLines(series.meta, activities)));
    const lines = ["## 关联", ""];
    if (relatedGroups.length) lines.push(`- 小组：${relatedGroups.map((group) => groupLink(group.meta.name)).join("、")}`);
    if (relatedStudents.length) lines.push(`- 学员：${relatedStudents.map(studentLink).join("、")}`);
    lines.push(`- 框架：${frameworkLinks(series.meta.framework_refs)}`);
    await upsertLinkBlock(app, series.notePath, lines.join("\n"));
    await syncInlineLinks(app, series.notePath, entityIndex, new Set([series.meta.title]));
  }

  for (const group of groupList) {
    const relatedActions = activities.filter((activity) => activity.meta.groups.includes(group.meta.name));
    const lines = ["## 关联", ""];
    if (group.meta.series) lines.push(`- 项目：${seriesLink(group.meta.series)}`);
    if (group.meta.members.length) lines.push(`- 成员：${group.meta.members.map(studentLink).join("、")}`);
    if (relatedActions.length) lines.push(`- 行动：${relatedActions.map(actionLink).join("、")}`);
    await upsertLinkBlock(app, group.notePath, lines.join("\n"));
    await syncInlineLinks(app, group.notePath, entityIndex, new Set([group.meta.name]));
  }

  for (const name of studentNames) {
    const relatedActions = activities.filter((activity) => activity.meta.participants.includes(name));
    const relatedGroups = groupList.filter((group) => group.meta.members.includes(name));
    const relatedSeries = unique(relatedActions.map((activity) => activity.meta.series).filter(Boolean));
    const folder = `${studentRoot(settings)}/${sanitizeName(name)}`;
    const lines = ["## 关联", ""];
    if (relatedGroups.length) lines.push(`- 小组：${relatedGroups.map((group) => groupLink(group.meta.name)).join("、")}`);
    if (relatedSeries.length) lines.push(`- 项目：${relatedSeries.map(seriesLink).join("、")}`);
    if (relatedActions.length) lines.push(`- 行动：${relatedActions.map(actionLink).join("、")}`);
    const reportLinks: string[] = [];
    for (const file of await walkFiles(app, folder)) {
      if (!/\.md$/i.test(file)) continue;
      if (!/项目成长报告|系列成长报告|阶段成长报告/.test(file)) continue;
      if (/_对外\.md$/i.test(file)) continue;
      reportLinks.push(wikiLink(file, file.split("/").pop()?.replace(/\.md$/i, "") ?? "报告"));
      await upsertLinkBlock(app, file, ["## 关联", "", `- 学员：${studentLink(name)}`].join("\n"));
      await syncInlineLinks(app, file, entityIndex, new Set());
    }
    if (reportLinks.length) lines.push(`- 报告：${reportLinks.join("、")}`);
    const profilePath = studentNotes.get(name);
    if (profilePath) {
      await upsertLinkBlock(app, profilePath, lines.join("\n"));
      await syncInlineLinks(app, profilePath, entityIndex, new Set([name]));
    }
  }

  await writeInfoOverview(app, settings, activities, seriesList, groupList, studentNames, studentNotes);
}

export const DEFAULT_FRAMEWORK = `---
type: literacy-framework
framework_id: dream-default
name: 白日梦行动素养框架（示例）
version: "0.4.0"
status: active
scale: 自定义
---

# 白日梦行动 · 素养框架（示例）

> 这是一份带行为量表的占位框架。请按学校/机构的量表替换表格内容。

## 素养目标与行为量表

| 目标ID | 目标 | 维度 | L1 | L2 | L3 | L4 | L5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CCD.3 | 与他人协作 | 职业认知 | 能参与小组 | 能承担分工 | 能主动协调 | 能处理冲突 | 能带动他人 |
| SDU.1 | 感知与多角色 | 自我认知 | 能说出感受 | 能识别角色 | 能理解角色差异 | 能调整角色 | 能整合多角色 |
| LLM.4 | 付诸行动 | 终身学习 | 能尝试 | 能完成一步 | 能持续行动 | 能迭代改进 | 能带动行动 |

## 评估说明

- 看具体行为、情境和变化，不贴标签；
- 没有证据写「未观察到」，不写「不具备」；
- level 只表示当前材料中的表现，不是对孩子的总体评价；
- 一次行动只评估本次行动目标覆盖的维度。
`;


export const ACTIVITY_REPORT_TEMPLATE = `# 行动成长报告模板

> 生成报告后，导师可以按这个结构手动补充或修改。

## 一、行动概览

## 二、教学目标与证据覆盖

## 三、学员观察

## 四、导师建议

## 五、待补证据
`;
