import type { App } from "obsidian";
import { normalizePath } from "obsidian";
import { TFile } from "obsidian";
import type { AssessmentSettings } from "./types";
import { createActivity, createGroup, createSeries, findActionProcessReportPath, findStudentNote, listActivities, listGroups, listSeriesRecords, readText, walkFiles, writeText } from "./vault";
import { orgGetReport, orgListReports, orgPushAssessments, orgSyncPull, orgSyncPush, type OrgSyncChange } from "./org";
import { hashString, sanitizeName, studentRoot } from "./core";
import { SUBFOLDERS } from "./types";

export interface OrgSyncSummary {
  students: number;
  projects: number;
  actions: number;
  groups: number;
  reports: number;
  assessments: number;
  conflicts: number;
}

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  if (start < 0) return "";
  const after = markdown.slice(start + heading.length);
  const next = /\n##\s+/.exec(after);
  return (next ? after.slice(0, next.index) : after).trim();
}

async function reportPayload(app: App, path: string, title: string, markdown: string): Promise<Record<string, unknown>> {
  const images: Array<Record<string, unknown>> = [];
  let imageBytes = 0;
  const matches = [...markdown.matchAll(/!\[\[([^\]]+)\]\]/g)];
  for (const match of matches.slice(0, 8)) {
    const imageLink = (match[1] ?? "").split("|")[0]?.trim() ?? "";
    if (!imageLink) continue;
    const resolved = app.metadataCache.getFirstLinkpathDest(imageLink, path);
    const imagePath = resolved?.path ?? normalizePath(imageLink);
    if (!imagePath) continue;
    const file = resolved ?? app.vault.getAbstractFileByPath(imagePath);
    if (!file) continue;
    try {
      const data = Buffer.from(await app.vault.adapter.readBinary(imagePath));
      if (data.length > 2 * 1024 * 1024 || imageBytes + data.length > 2 * 1024 * 1024) continue;
      imageBytes += data.length;
      const ext = imagePath.split(".").pop()?.toLowerCase() ?? "png";
      images.push({
        name: imagePath.split("/").pop() ?? "image",
        mime: ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`,
        data: data.toString("base64"),
        evidenceValid: true,
        publicVisible: false,
      });
    } catch {
      /* ignore unreadable image */
    }
  }
  for (const match of [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].slice(0, 8)) {
    const imageLink = decodeURI((match[1] ?? "").trim());
    if (!imageLink || /^(https?:)?\/\//i.test(imageLink) || imageLink.startsWith("data:")) continue;
    const resolved = app.metadataCache.getFirstLinkpathDest(imageLink, path);
    const imagePath = resolved?.path ?? normalizePath(imageLink);
    const file = resolved ?? app.vault.getAbstractFileByPath(imagePath);
    if (!file) continue;
    try {
      const data = Buffer.from(await app.vault.adapter.readBinary(imagePath));
      if (data.length > 2 * 1024 * 1024 || imageBytes + data.length > 2 * 1024 * 1024) continue;
      imageBytes += data.length;
      const ext = imagePath.split(".").pop()?.toLowerCase() ?? "png";
      images.push({
        name: imagePath.split("/").pop() ?? "image",
        mime: ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`,
        data: data.toString("base64"),
        evidenceValid: true,
        publicVisible: false,
      });
    } catch {
      /* ignore unreadable image */
    }
  }

  return { path, title: title.slice(0, 200), markdown: markdown.slice(0, 3_000_000), images };
}

export async function syncOrganizationData(
  app: App,
  settings: AssessmentSettings,
  saveSettings: () => Promise<void>,
): Promise<OrgSyncSummary> {
  if (!settings.orgRefreshToken) throw new Error("尚未加入组织，不能同步组织数据");
  if (!settings.syncRevisions) settings.syncRevisions = {};
  if (!settings.syncReportIds) settings.syncReportIds = {};
  const summary: OrgSyncSummary = { students: 0, projects: 0, actions: 0, groups: 0, reports: 0, assessments: 0, conflicts: 0 };

  const pulled = await orgSyncPull(settings.orgSyncCursor ?? 0);
  for (const student of pulled.students) {
    await createServerStudentProfile(app, settings, student);
    summary.students++;
  }
  settings.orgSyncCursor = pulled.cursor;

  let [series, activities, groups] = await Promise.all([
    listSeriesRecords(app, settings),
    listActivities(app, settings),
    listGroups(app, settings),
  ]);

  // Apply server-side entities that do not exist locally yet. Existing local
  // records win in v2.3; field-level merge is a later phase.
  for (const change of pulled.changes) {
    const revisionKey = `${change.entityType}:${change.entityId}`;
    const priorRevision = settings.syncRevisions![revisionKey] ?? 0;
    settings.syncRevisions![revisionKey] = change.revision;
    if (change.deleted || !change.payload || typeof change.payload !== "object") continue;
    const payload = change.payload as Record<string, unknown>;
    const remoteChanged = priorRevision > 0 && change.revision > priorRevision;
    if (change.entityType === "project") {
      const existingProject = series.find((item) => item.meta.series_id === change.entityId);
      if (existingProject && remoteChanged && typeof payload.markdown === "string") {
        await backupBeforeServerUpdate(app, existingProject.notePath);
        await writeText(app, existingProject.notePath, payload.markdown);
        continue;
      }
      if (existingProject) continue;
      const created = await createSeries(app, settings, {
        title: String(payload.title ?? "未命名项目"),
        type: (String(payload.type ?? "项目") as "项目" | "课程" | "其他"),
        mentor: String(payload.mentor ?? ""),
        description: String(payload.description ?? ""),
        goalsText: Array.isArray(payload.goals) ? payload.goals.join("\n") : "",
        framework_refs: Array.isArray(payload.framework_refs) ? payload.framework_refs as never : [],
        targets: Array.isArray(payload.targets) ? payload.targets as never : [],
      });
      await patchFrontmatter(app, created.notePath, { series_id: change.entityId });
      series.push({ ...created, meta: { ...created.meta, series_id: change.entityId } });
    } else if (change.entityType === "action") {
      const existingAction = activities.find((item) => item.meta.action_id === change.entityId);
      if (existingAction && remoteChanged && typeof payload.markdown === "string") {
        await backupBeforeServerUpdate(app, existingAction.notePath);
        await writeText(app, existingAction.notePath, payload.markdown);
        continue;
      }
      if (existingAction) continue;
      const project = series.find((item) => item.meta.series_id === String(payload.series_id ?? ""));
      const created = await createActivity(app, settings, {
        title: String(payload.title ?? "未命名行动"),
        type: (String(payload.type ?? "行动") as "课堂" | "行动" | "其他"),
        date: String(payload.date ?? ""),
        startTime: String(payload.start_time ?? ""),
        endTime: String(payload.end_time ?? ""),
        mentor: String(payload.mentor ?? ""),
        participantsText: Array.isArray(payload.participants) ? payload.participants.join("、") : "",
        goalsText: Array.isArray(payload.goals) ? payload.goals.join("\n") : "",
        steps: Array.isArray(payload.steps) ? payload.steps as never : [],
        design: (payload.design && typeof payload.design === "object" ? payload.design : {}) as never,
        series: project?.meta.title ?? String(payload.series ?? ""),
        sequence: String(payload.sequence ?? ""),
        groups: Array.isArray(payload.groups) ? payload.groups.map(String) : [],
        framework_refs: Array.isArray(payload.framework_refs) ? payload.framework_refs as never : [],
        targets: Array.isArray(payload.targets) ? payload.targets as never : [],
        student_targets: (payload.student_targets && typeof payload.student_targets === "object" ? payload.student_targets : {}) as never,
      });
      await patchFrontmatter(app, created.notePath, { action_id: change.entityId });
      activities.push({ ...created, meta: { ...created.meta, action_id: change.entityId } });
    } else if (change.entityType === "group") {
      const existingGroup = groups.find((item) => item.meta.group_id === change.entityId);
      if (existingGroup) {
        if (remoteChanged) {
          await patchFrontmatter(app, existingGroup.notePath, {
            name: String(payload.name ?? existingGroup.meta.name),
            mentor: String(payload.mentor ?? existingGroup.meta.mentor),
            series: String(payload.series ?? existingGroup.meta.series),
            description: String(payload.description ?? existingGroup.meta.description),
          });
        }
        continue;
      }
      const created = await createGroup(app, settings, {
        name: String(payload.name ?? "未命名小组"),
        mentor: String(payload.mentor ?? ""),
        membersText: Array.isArray(payload.members) ? payload.members.join("、") : "",
        series: String(payload.series ?? ""),
        description: String(payload.description ?? ""),
      });
      await patchFrontmatter(app, created.notePath, { group_id: change.entityId });
      groups.push({ ...created, meta: { ...created.meta, group_id: change.entityId } });
    }
  }
  [series, activities, groups] = await Promise.all([
    listSeriesRecords(app, settings),
    listActivities(app, settings),
    listGroups(app, settings),
  ]);

  const changes: OrgSyncChange[] = [];
  const register = (change: OrgSyncChange) => {
    const key = `${change.entityType}:${change.entityId}`;
    changes.push({ ...change, baseRevision: settings.syncRevisions?.[key] ?? 0 });
    if (change.entityType === "report" && typeof change.payload.path === "string") {
      settings.syncReportIds![change.payload.path] = change.entityId;
    }
  };

  for (const item of series) {
    const projectMarkdown = await readText(app, item.notePath);
    register({
      entityType: "project",
      entityId: item.meta.series_id,
      payload: {
        markdown: projectMarkdown.slice(0, 3_000_000),
        title: item.meta.title,
        type: item.meta.type,
        mentor: item.meta.mentor,
        description: item.meta.description,
        goals: item.meta.goals,
        targets: item.meta.targets ?? [],
        framework_refs: item.meta.framework_refs ?? [],
        status: item.meta.status,
        path: item.folder,
      },
    });
    const input = section(projectMarkdown, "## 项目设计输入");
    if (input) {
      register({
        entityType: "design_input",
        entityId: `design:${item.meta.series_id}`,
        payload: {
          project_id: item.meta.series_id,
          source: "ai_project_design",
          text: input.slice(0, 100_000),
        },
      });
    }
  }

  for (const activity of activities) {
    const actionMarkdown = await readText(app, activity.notePath);
    register({
      entityType: "action",
      entityId: activity.meta.action_id,
      payload: {
        markdown: actionMarkdown.slice(0, 3_000_000),
        action_id: activity.meta.action_id,
        series_id: activity.meta.series_id,
        sequence: activity.meta.sequence,
        title: activity.meta.title,
        type: activity.meta.type,
        date: activity.meta.date,
        start_time: activity.meta.start_time,
        end_time: activity.meta.end_time,
        mentor: activity.meta.mentor,
        participants: activity.meta.participants,
        groups: activity.meta.groups,
        goals: activity.meta.goals,
        targets: activity.meta.targets ?? [],
        framework_refs: activity.meta.framework_refs ?? [],
        student_targets: activity.meta.student_targets ?? {},
        steps: activity.meta.steps ?? [],
        design: activity.meta.design ?? {},
        status: activity.meta.status,
        path: activity.folder,
      },
    });
    const processPath = await findActionProcessReportPath(app, activity);
    if (processPath) {
      const markdown = await readText(app, processPath);
      register({
        entityType: "report",
        entityId: `report:${hashString(processPath)}`,
        payload: { ...(await reportPayload(app, processPath, activity.meta.title, markdown)), report_type: "action_process", action_id: activity.meta.action_id },
      });
    }
  }

  for (const item of series) {
    for (const path of await walkFiles(app, `${item.folder}/报告`)) {
      if (!/\.md$/i.test(path) || /_对外\.md$|教学反馈|审核\.json/.test(path)) continue;
      const markdown = await readText(app, path);
      register({
        entityType: "report",
        entityId: `report:${hashString(path)}`,
        payload: { ...(await reportPayload(app, path, item.meta.title, markdown)), report_type: "project", project_id: item.meta.series_id },
      });
    }
  }

  const participants = [...new Set(activities.flatMap((activity) => activity.meta.participants))];
  for (const name of participants) {
    const folder = `${studentRoot(settings)}/${sanitizeName(name)}`;
    for (const path of await walkFiles(app, folder)) {
      if (!/\.md$/i.test(path) || !/成长报告/.test(path) || /_对外\.md$/.test(path)) continue;
      const markdown = await readText(app, path);
      register({
        entityType: "report",
        entityId: `report:${hashString(path)}`,
        payload: { ...(await reportPayload(app, path, name, markdown)), report_type: "student", student_name: name },
      });
    }
  }

  const assessmentPayloads: Array<Record<string, unknown>> = [];
  for (const activity of activities) {
    const evidencePath = `${activity.folder}/${SUBFOLDERS.evidence}/证据.json`;
    try {
      const raw = JSON.parse(await readText(app, evidencePath)) as Record<string, unknown>;
      const proposals = Array.isArray(raw.level_proposals) ? raw.level_proposals : [];
      const summaries = new Map((Array.isArray(raw.students) ? raw.students : []).map((student: Record<string, unknown>) => [String(student.student ?? ""), String(student.summary ?? "")]));
      for (const proposal of proposals.slice(0, 100)) {
        const row = proposal as Record<string, unknown>;
        const studentName = String(row.student ?? "");
        if (!studentName) continue;
        assessmentPayloads.push({
          sourceId: `${activity.meta.action_id}:${studentName}:${String(row.goal_title ?? row.goal ?? "")}`,
          studentName,
          activityId: activity.meta.action_id,
          frameworkId: String(row.framework_id ?? ""),
          goalId: String(row.goal_title ?? row.goal ?? ""),
          level: String(row.proposed_level ?? row.level ?? ""),
          evidenceSummary: summaries.get(studentName) ?? "",
        });
      }
    } catch {
      /* no assessment evidence for this action */
    }
  }
  if (assessmentPayloads.length) {
    const pushedAssessments = await orgPushAssessments(assessmentPayloads);
    if (pushedAssessments.accepted) summary.assessments = pushedAssessments.accepted;
  }

  for (const group of groups) {
    register({
      entityType: "group",
      entityId: group.meta.group_id,
      payload: {
        group_id: group.meta.group_id,
        name: group.meta.name,
        mentor: group.meta.mentor,
        members: group.meta.members,
        series: group.meta.series,
        description: group.meta.description,
        status: "active",
        path: group.folder,
      },
    });
  }

  const pushed = await orgSyncPush(changes);
  for (const accepted of pushed.accepted) {
    settings.syncRevisions![`${accepted.entityType}:${accepted.entityId}`] = accepted.revision;
    if (accepted.entityType === "project") summary.projects++;
    if (accepted.entityType === "action") summary.actions++;
    if (accepted.entityType === "group") summary.groups++;
    if (accepted.entityType === "report") summary.reports++;
  }
  const serverReports = await orgListReports().catch(() => []);
  for (const report of serverReports) {
    const path = Object.entries(settings.syncReportIds ?? {}).find(([, id]) => id === report.id)?.[0];
    if (!path) continue;
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) continue;
    const existing = app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
    const localVersion = Number(existing?.server_report_version ?? 0);
    if (report.current_version > localVersion && (report.status === "submitted" || report.status === "approved")) {
      const detail = await orgGetReport(report.id).catch(() => null);
      if (detail?.markdown) {
        await backupBeforeServerUpdate(app, path);
        await writeText(app, path, detail.markdown);
      }
    }
    await app.fileManager.processFrontMatter(file, (frontmatter) => {
      const data = frontmatter as Record<string, unknown>;
      data.server_report_id = report.id;
      data.server_report_status = report.status;
      data.server_report_version = report.current_version;
    });
  }
  summary.conflicts = pushed.conflicts.length;
  if (pushed.conflicts.length) {
    await writeText(
      app,
      `${settings.dataRoot}/同步冲突_${Date.now()}.json`,
      `${JSON.stringify(pushed.conflicts, null, 2)}\n`,
    );
  }
  await saveSettings();
  return summary;
}

async function createServerStudentProfile(
  app: App,
  settings: AssessmentSettings,
  student: { id: string; name: string; aliases: string[] },
): Promise<void> {
  const folder = `${studentRoot(settings)}/${sanitizeName(student.name)}`;
  const notePath = await findStudentNote(app, folder);
  if (!notePath) {
    const { createStudentProfile } = await import("./vault");
    await createStudentProfile(app, settings, student.name, student.aliases);
  }
  const path = await findStudentNote(app, folder);
  if (!path) return;
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  await app.fileManager.processFrontMatter(file, (frontmatter) => {
    const data = frontmatter as Record<string, unknown>;
    data.server_student_id = student.id;
    data.aliases = student.aliases;
    data.server_owned = true;
  });
}


async function patchFrontmatter(app: App, path: string, values: Record<string, string>): Promise<void> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return;
  await app.fileManager.processFrontMatter(file, (frontmatter) => {
    const data = frontmatter as Record<string, unknown>;
    Object.assign(data, values);
  });
}


async function backupBeforeServerUpdate(app: App, notePath: string): Promise<void> {
  const markdown = await readText(app, notePath);
  if (!markdown) return;
  const backup = notePath.replace(/\.md$/i, `.冲突备份-${Date.now()}.md`);
  await writeText(app, backup, markdown);
}
