import type { ArtifactInfo } from "./types";

export interface ArtifactStepLink {
  stepId?: string;
  relatedStepIds?: string[];
}

export interface ArtifactLinkStore {
  version: 1;
  links: Record<string, ArtifactStepLink>;
}

export interface SuggestedArtifactLink {
  artifact: string;
  stepId?: string;
  relatedStepIds: string[];
  reason: string;
  confidence: number;
}

export function relativeArtifactPath(activityFolder: string, path: string): string {
  const folder = activityFolder.replace(/\\/g, "/").replace(/\/+$/, "");
  const target = path.replace(/\\/g, "/");
  return target.startsWith(`${folder}/`) ? target.slice(folder.length + 1) : target;
}

export function normalizeIdList(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value.map((item) => String(item).trim())
    : typeof value === "string"
      ? value.split(/[，,、;；\s]+/).map((item) => item.trim())
      : [];
  return [...new Set(items.filter(Boolean))];
}

export function normalizeArtifactLinkStore(raw: unknown): ArtifactLinkStore {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const linksRaw = root.links && typeof root.links === "object" && !Array.isArray(root.links)
    ? root.links as Record<string, unknown>
    : {};
  const links: Record<string, ArtifactStepLink> = {};
  for (const [path, value] of Object.entries(linksRaw)) {
    const record = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
    const stepId = typeof record.stepId === "string" ? record.stepId.trim() : "";
    const related = normalizeIdList(record.relatedStepIds).filter((id) => id !== stepId);
    links[path.replace(/\\/g, "/")] = { ...(stepId ? { stepId } : {}), ...(related.length ? { relatedStepIds: related } : {}) };
  }
  return { version: 1, links };
}

export function linkForPath(store: ArtifactLinkStore, relativePath: string): ArtifactStepLink {
  return store.links[relativePath.replace(/\\/g, "/")] ?? {};
}

export function applyArtifactLinks(artifacts: ArtifactInfo[], store: ArtifactLinkStore): ArtifactInfo[] {
  return artifacts.map((artifact) => {
    const relativePath = artifact.relativePath ?? artifact.path;
    const link = linkForPath(store, relativePath);
    return {
      ...artifact,
      relativePath,
      ...(link.stepId ? { stepId: link.stepId } : {}),
      ...(link.relatedStepIds?.length ? { relatedStepIds: link.relatedStepIds } : {}),
    };
  });
}

export function normalizeSuggestedLinks(
  raw: unknown,
  artifactPaths: string[],
  stepIds: string[],
): SuggestedArtifactLink[] {
  const allowedArtifacts = new Set(artifactPaths.map((path) => path.replace(/\\/g, "/")));
  const allowedSteps = new Set(stepIds);
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const out: SuggestedArtifactLink[] = [];
  for (const item of Array.isArray(root.links) ? root.links : []) {
    const record = item && typeof item === "object" && !Array.isArray(item)
      ? item as Record<string, unknown>
      : {};
    const artifact = typeof record.artifact === "string" ? record.artifact.replace(/\\/g, "/").trim() : "";
    if (!allowedArtifacts.has(artifact)) continue;
    const stepId = typeof record.stepId === "string" && allowedSteps.has(record.stepId) ? record.stepId : undefined;
    const relatedStepIds = normalizeIdList(record.relatedStepIds).filter(
      (id) => allowedSteps.has(id) && id !== stepId,
    );
    if (!stepId && !relatedStepIds.length) continue;
    const confidenceRaw = Number(record.confidence);
    out.push({
      artifact,
      ...(stepId ? { stepId } : {}),
      relatedStepIds,
      reason: typeof record.reason === "string" ? record.reason.trim() : "",
      confidence: Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(1, confidenceRaw)) : 0,
    });
  }
  return out;
}
