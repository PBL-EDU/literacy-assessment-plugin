import type { App } from "obsidian";
import { chatJson } from "./ai";
import type { ActivityRecord, ArtifactInfo, AssessmentSettings } from "./types";
import { ACTION_PROCESS_REPORT_NOTE, SUBFOLDERS } from "./types";
import { asRecord, asString, asStringArray, nowISO } from "./core";
import { collectTextBlocks, listArtifacts, pathExists, readText, writeText } from "./vault";

export interface ActionProcessStep {
  id: string;
  title: string;
  narrative: string;
  moments: string[];
  images: string[];
  resources: string[];
}

export interface ActionProcessDraft {
  title: string;
  project: string;
  date: string;
  participants: string[];
  summary: string;
  steps: ActionProcessStep[];
  mentorFeedback: string;
}

function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}

function sanitizeProcessText(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/\b(level|评分|置信度|证据等级|评估结论|目标达成度)\b/i.test(line))
    .join("\n")
    .trim();
}

function stepArtifacts(artifacts: ArtifactInfo[], stepId: string): ArtifactInfo[] {
  return artifacts.filter(
    (artifact) => artifact.stepId === stepId || artifact.relatedStepIds?.includes(stepId),
  );
}

async function artifactExcerpt(app: App, folder: string, artifact: ArtifactInfo): Promise<string> {
  const transcriptPath = `${folder}/${SUBFOLDERS.transcripts}/${artifact.stem}.md`;
  if (artifact.hasTranscript && (await pathExists(app, transcriptPath))) {
    const text = stripFrontmatter(await readText(app, transcriptPath));
    return text.slice(0, 1500);
  }
  if (artifact.hasDescription) {
    const imageNotes = `${folder}/${SUBFOLDERS.transcripts}/图像说明.md`;
    if (await pathExists(app, imageNotes)) {
      const text = await readText(app, imageNotes);
      const heading = `## ${artifact.name}`;
      const start = text.indexOf(heading);
      if (start >= 0) {
        const next = text.indexOf("\n## ", start + heading.length);
        return text.slice(start, next >= 0 ? next : text.length).slice(0, 1200);
      }
    }
  }
  return "";
}

async function buildActionContext(
  app: App,
  record: ActivityRecord,
  artifacts: ArtifactInfo[],
): Promise<{ steps: Array<{ id: string; title: string; resources: string[]; evidence: string[] }>; mentorReflections: string }> {
  const steps: Array<{ id: string; title: string; resources: string[]; evidence: string[] }> = [];
  for (const step of record.meta.steps ?? []) {
    const evidence: string[] = [];
    for (const artifact of stepArtifacts(artifacts, step.id)) {
      const excerpt = await artifactExcerpt(app, record.folder, artifact);
      evidence.push(`素材：${artifact.name}${excerpt ? `\n${excerpt}` : ""}`);
    }
    steps.push({
      id: step.id,
      title: step.content,
      resources: step.resources.map((resource) => `${resource.type}：${resource.title}`),
      evidence,
    });
  }
  const blocks = await collectTextBlocks(app, record.folder);
  const observations = blocks
    .filter((block) => block.label.startsWith(`${SUBFOLDERS.observations}/`) || block.label.startsWith("观察/"))
    .map((block) => `来源：${block.label}\n${block.text}`)
    .join("\n\n");
  return { steps, mentorReflections: observations.slice(0, 12000) };
}

export async function generateActionProcessReport(
  app: App,
  settings: AssessmentSettings,
  record: ActivityRecord,
): Promise<{ draft: ActionProcessDraft; markdown: string; reportPath: string }> {
  const steps = record.meta.steps ?? [];
  if (!steps.length) {
    throw new Error("当前行动还没有步骤。请先编辑行动步骤，再生成行动过程记录。");
  }
  const artifacts = await listArtifacts(app, record.folder);
  const context = await buildActionContext(app, record, artifacts);
  const raw = await chatJson(
    settings,
    [
      {
        role: "system",
        content: [
          "你是白日梦行动的过程记录编辑，读者是参与同学的父母。",
          "你只整理事实、过程、孩子原话/行为和导师反馈，不做素养评估。",
          "绝对不要出现 level、评分、置信度、证据等级、评估结论、目标达成度。",
          "按行动步骤顺序写，语言通俗、具体、有画面感。",
          "导师反馈只能从提供的观察/复盘材料中摘取，不能编造。",
          "只输出一个 JSON 对象，不要 Markdown 代码围栏。",
          '{"summary":"这次行动的一句话概述","steps":[{"id":"S01","narrative":"按步骤写过程","moments":["孩子原话或具体行为"]}],"mentorFeedback":"从观察复盘中摘取的导师反馈，没有就留空"}',
        ].join("\n"),
      },
      {
        role: "user",
        content: [
          `行动：${record.meta.title}`,
          `项目：${record.meta.series || "未指定"}`,
          `日期：${record.meta.date}`,
          `参与同学：${record.meta.participants.join("、") || "未填写"}`,
          `行动步骤：\n${JSON.stringify(context.steps, null, 2)}`,
          `导师观察/复盘材料：\n${context.mentorReflections || "（没有观察到文字材料）"}`,
          "请为每一步写出面向家长的过程描述，并单独给出导师反馈。",
        ].join("\n\n"),
      },
    ],
    { temperature: 0.35, maxTokens: 6000 },
  );

  const root = asRecord(raw);
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(root.steps) ? root.steps : []) {
    const step = asRecord(item);
    const id = asString(step.id);
    if (id) byId.set(id, step);
  }
  const draft: ActionProcessDraft = {
    title: record.meta.title,
    project: record.meta.series,
    date: record.meta.date,
    participants: record.meta.participants,
    summary: sanitizeProcessText(asString(root.summary)) || `这次行动围绕「${record.meta.title}」展开。`,
    steps: steps.map((step, index) => {
      const generated = byId.get(step.id) ?? {};
      return {
        id: step.id,
        title: step.content,
        narrative:
          sanitizeProcessText(asString(generated.narrative)) ||
          `我们一起完成了第 ${index + 1} 个步骤：${step.content}。`,
        moments: asStringArray(generated.moments).map(sanitizeProcessText).filter(Boolean),
        images: stepArtifacts(artifacts, step.id)
          .filter((artifact) => artifact.kind === "image")
          .map((artifact) => artifact.path),
        resources: step.resources.map((resource) => `${resource.type}：${resource.title}`),
      };
    }),
    mentorFeedback: sanitizeProcessText(asString(root.mentorFeedback)),
  };
  const markdown = renderActionProcessReport(draft);
  const reportPath = `${record.folder}/${SUBFOLDERS.reports}/${ACTION_PROCESS_REPORT_NOTE}`;
  await writeText(app, reportPath, markdown);
  return { draft, markdown, reportPath };
}

function renderActionProcessReport(draft: ActionProcessDraft): string {
  const lines: string[] = [];
  lines.push(`# ${draft.title}`);
  lines.push("");
  lines.push(`> ${[draft.project, draft.date].filter(Boolean).join(" · ")}`);
  if (draft.participants.length) lines.push(`> 参与同学：${draft.participants.join("、")}`);
  lines.push("");
  lines.push("## 这次行动");
  lines.push("");
  lines.push(draft.summary);
  lines.push("");
  for (const [index, step] of draft.steps.entries()) {
    lines.push(`## 第 ${index + 1} 步：${step.title}`);
    lines.push("");
    lines.push(step.narrative);
    lines.push("");
    if (step.moments.length) {
      lines.push("### 孩子的声音和行动");
      lines.push("");
      for (const moment of step.moments) lines.push(`- ${moment}`);
      lines.push("");
    }
    if (step.images.length) {
      for (const image of step.images) lines.push(`![[${image}]]`);
      lines.push("");
    }
    if (step.resources.length) {
      lines.push(`资源：${step.resources.join("；")}`);
      lines.push("");
    }
  }
  if (draft.mentorFeedback) {
    lines.push("## 导师反馈");
    lines.push("");
    lines.push(draft.mentorFeedback);
    lines.push("");
  }
  lines.push("---");
  lines.push("");
  lines.push(`> 记录时间：${nowISO()}`);
  return lines.join("\n");
}
