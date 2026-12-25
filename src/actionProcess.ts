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
          "你是白日梦行动的过程记录整理员，不是故事作者。读者是参与同学的父母。",
          "你的唯一任务是：把行动步骤和该步骤的素材证据摘录、导师观察整理成可核对的过程记录。只写证据中明确出现的事实，不补写任何细节。",
          "硬性规则：",
          "1. 行动步骤标题只用于说明这一段对应哪个环节，不能证明该环节实际发生了什么；不得根据步骤标题、项目名称或常见课堂经验扩写。",
          "2. 每一步只能使用该步骤自己的 evidence 和提供的导师观察。evidence 为空且没有导师观察时，narrative 固定写“这一步没有记录到具体过程材料。”，moments 必须是空数组。",
          "3. evidence 与步骤标题或行动主题明显不匹配时，不得猜测、拼接或改写证据。narrative 固定写“现有材料与当前步骤的具体过程暂时无法对应。”，随后只摘录证据中实际记录的内容；无法确定时只写固定句，moments 为空。",
          "4. moments 只能放证据中逐字出现的孩子原话，或证据中直接描述的可观察动作；不能改写、补主语、补情绪、推断动机，不能把计划当成已发生。没有就留空数组。",
          "5. 禁止写证据中不存在的人物、地点、动作、对话、表情、心理活动、结果、作品内容或他人评价；禁止使用“认真观看、积极参与、准备制作、收获成长”等没有证据的判断。",
          "6. 导师反馈只能从观察/复盘原文摘取；没有就留空，不能替导师发言或增加评价。",
          "7. 不要求文采和画面感；平实、克制、可核对。绝对不要出现 level、评分、置信度、证据等级、评估结论、目标达成度。",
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
          "请逐项检查每个步骤的 evidence：",
          "- 没有 evidence 且没有导师观察：按“没有证据”规则，不根据步骤标题编造；",
          "- evidence 与步骤或行动主题不一致：按“不匹配”规则，只记录证据实际内容；",
          "- 有匹配 evidence：仅依据该步骤 evidence 写过程，孩子原话/动作逐字来自证据；",
          "尤其不要用项目名称、行动名称或常识补写任何未记录的内容。最后只输出 JSON。",
        ].join("\n\n"),
      },
    ],
    { temperature: 0.1, maxTokens: 6000 },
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
    steps: steps.map((step) => {
      const generated = byId.get(step.id) ?? {};
      const stepContext = context.steps.find((item) => item.id === step.id);
      const hasEvidence = Boolean(stepContext?.evidence.length || context.mentorReflections.trim());
      return {
        id: step.id,
        title: step.content,
        narrative:
          hasEvidence
            ? (sanitizeProcessText(asString(generated.narrative)) || "这一步没有记录到具体过程材料。")
            : "这一步没有记录到具体过程材料。",
        moments: hasEvidence
          ? asStringArray(generated.moments).map(sanitizeProcessText).filter(Boolean)
          : [],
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
