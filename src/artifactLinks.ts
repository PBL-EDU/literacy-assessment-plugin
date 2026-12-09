import type { App } from "obsidian";
import type { ActivityRecord, ArtifactInfo, AssessmentSettings } from "./types";
import { chatJson } from "./ai";
import {
  normalizeArtifactLinkStore,
  normalizeSuggestedLinks,
  relativeArtifactPath,
  type ArtifactLinkStore,
  type SuggestedArtifactLink,
} from "./artifactLinksCore";

const LINK_FILE = "素材关联.json";
const SUGGESTION_FILE = "素材关联建议.json";

function linkPath(activityFolder: string): string {
  return `${activityFolder}/${LINK_FILE}`;
}

function suggestionPath(activityFolder: string): string {
  return `${activityFolder}/${SUGGESTION_FILE}`;
}

export async function readArtifactLinkStore(app: App, activityFolder: string): Promise<ArtifactLinkStore> {
  const path = linkPath(activityFolder);
  try {
    if (!(await app.vault.adapter.exists(path))) return { version: 1, links: {} };
    const raw = await app.vault.adapter.read(path);
    return normalizeArtifactLinkStore(JSON.parse(raw));
  } catch {
    return { version: 1, links: {} };
  }
}

export async function writeArtifactLinkStore(
  app: App,
  activityFolder: string,
  store: ArtifactLinkStore,
): Promise<void> {
  await app.vault.adapter.write(linkPath(activityFolder), JSON.stringify(store, null, 2));
}

function stepContext(record: ActivityRecord): string {
  return JSON.stringify(
    (record.meta.steps ?? []).map((step) => ({
      id: step.id,
      content: step.content,
      duration: step.duration ?? null,
      resources: step.resources.map((resource) => ({
        type: resource.type,
        title: resource.title,
        path: resource.path ?? null,
        url: resource.url ?? null,
      })),
      goalRefs: step.goalRefs,
    })),
    null,
    2,
  );
}

export async function readArtifactSuggestions(
  app: App,
  activityFolder: string,
): Promise<SuggestedArtifactLink[]> {
  try {
    const path = suggestionPath(activityFolder);
    if (!(await app.vault.adapter.exists(path))) return [];
    const raw = JSON.parse(await app.vault.adapter.read(path)) as { links?: unknown };
    return Array.isArray(raw.links) ? (raw.links as SuggestedArtifactLink[]) : [];
  } catch {
    return [];
  }
}

export async function writeArtifactSuggestions(
  app: App,
  activityFolder: string,
  links: SuggestedArtifactLink[],
): Promise<void> {
  await app.vault.adapter.write(suggestionPath(activityFolder), JSON.stringify({ links }, null, 2));
}

export async function suggestArtifactLinks(
  settings: AssessmentSettings,
  record: ActivityRecord,
  artifacts: ArtifactInfo[],
): Promise<SuggestedArtifactLink[]> {
  const steps = record.meta.steps ?? [];
  if (!steps.length) throw new Error("当前行动还没有步骤，先把素材挂到步骤前需要先录入行动步骤。");
  const artifactPaths = artifacts.map((artifact) => artifact.relativePath ?? relativeArtifactPath(record.folder, artifact.path));
  const artifactText = JSON.stringify(
    artifacts.slice(0, 50).map((artifact) => ({
      artifact: artifact.relativePath ?? relativeArtifactPath(record.folder, artifact.path),
      name: artifact.name,
      kind: artifact.kind,
      hasTranscript: artifact.hasTranscript,
      hasDescription: artifact.hasDescription,
    })),
    null,
    2,
  );
  const raw = await chatJson(
    settings,
    [
      {
        role: "system",
        content: [
          "你是白日梦行动的素材归档助手。",
          "你的任务是判断每个素材最可能属于哪个行动步骤，供导师确认，不直接写入。",
          "只能使用给定的步骤 ID；不要把素材硬塞进不相关的步骤。",
          "一个素材有一个主步骤，可选多个相关步骤。",
          "只输出一个 JSON 对象，不要 Markdown 代码围栏。",
          '{"links":[{"artifact":"素材/a.jpg","stepId":"S01","relatedStepIds":[],"reason":"","confidence":0.8}]}',
        ].join("\n"),
      },
      {
        role: "user",
        content: [
          `行动：${record.meta.title}`,
          `行动步骤：\n${stepContext(record)}`,
          `素材：\n${artifactText}`,
          "请给每个素材一个最可能的主步骤；不确定时可以不返回该素材。",
        ].join("\n\n"),
      },
    ],
    { temperature: 0.1, maxTokens: 2500 },
  );
  return normalizeSuggestedLinks(
    raw,
    artifactPaths,
    steps.map((step) => step.id),
  );
}
