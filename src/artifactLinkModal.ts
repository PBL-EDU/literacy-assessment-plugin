import { App, Modal, Notice } from "obsidian";
import type { ActivityRecord, ArtifactInfo, AssessmentSettings } from "./types";
import { listArtifacts } from "./vault";
import {
  normalizeIdList,
  relativeArtifactPath,
  type ArtifactLinkStore,
  type SuggestedArtifactLink,
} from "./artifactLinksCore";
import { readArtifactLinkStore, readArtifactSuggestions, suggestArtifactLinks, writeArtifactLinkStore } from "./artifactLinks";

interface LinkRow {
  artifact: ArtifactInfo;
  stepId: string;
  related: string;
  suggestion?: SuggestedArtifactLink;
}

function kindLabel(kind: ArtifactInfo["kind"]): string {
  switch (kind) {
    case "audio":
      return "录音";
    case "video":
      return "视频";
    case "image":
      return "图片";
    case "text":
      return "文字";
    case "document":
      return "文档";
    default:
      return "其他";
  }
}

export class ArtifactLinkModal extends Modal {
  private rows: LinkRow[] = [];
  private box: HTMLElement | null = null;
  private busy = false;

  constructor(
    app: App,
    private readonly settings: AssessmentSettings,
    private readonly record: ActivityRecord,
    private readonly onSubmit: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(`关联素材与行动步骤：${this.record.meta.title}`);
    const { contentEl } = this;
    contentEl.createEl("p", {
      cls: "la-hint",
      text: "一个素材可以有一个主步骤和多个相关步骤。AI 只给建议，保存前请导师确认。",
    });
    const actions = contentEl.createDiv({ cls: "la-link-actions" });
    const ai = actions.createEl("button", { text: "AI 建议关联" });
    ai.onclick = () => void this.suggest();
    const save = actions.createEl("button", { cls: "mod-cta", text: "保存关联" });
    save.onclick = () => void this.save();
    this.box = contentEl.createDiv({ cls: "la-link-list" });
    void this.load();
  }

  private async load(): Promise<void> {
    if (!this.box) return;
    const steps = this.record.meta.steps ?? [];
    if (!steps.length) {
      this.box.createEl("p", { cls: "la-design-warning", text: "当前行动还没有步骤。请先编辑行动步骤，再关联素材。" });
      return;
    }
    const artifacts = await listArtifacts(this.app, this.record.folder);
    if (!artifacts.length) {
      this.box.createEl("p", { cls: "la-hint", text: "素材/ 目录是空的。先把照片、学习单或录音放进去。" });
      return;
    }
    const store = await readArtifactLinkStore(this.app, this.record.folder);
    const storedSuggestions = await readArtifactSuggestions(this.app, this.record.folder);
    const suggestionsByPath = new Map(storedSuggestions.map((item) => [item.artifact, item]));
    this.rows = artifacts.map((artifact) => {
      const relativePath = artifact.relativePath ?? relativeArtifactPath(this.record.folder, artifact.path);
      const link = store.links[relativePath] ?? {};
      const suggestion = suggestionsByPath.get(relativePath);
      const suggestedStep = suggestion?.stepId && !link.stepId ? suggestion.stepId : "";
      const suggestedRelated = suggestion?.relatedStepIds?.length && !link.relatedStepIds?.length
        ? suggestion.relatedStepIds.join(", ")
        : "";
      return {
        artifact: { ...artifact, relativePath },
        stepId: link.stepId ?? suggestedStep,
        related: (link.relatedStepIds ?? []).join(", ") || suggestedRelated,
        suggestion,
      };
    });
    this.render();
  }

  private render(): void {
    if (!this.box) return;
    this.box.empty();
    const steps = this.record.meta.steps ?? [];
    const stepOptions = new Map(steps.map((step) => [step.id, step]));
    this.box.createEl("p", {
      cls: "la-hint",
      text: `共 ${this.rows.length} 个素材，${steps.length} 个步骤。主步骤选一个，相关步骤可填多个。`,
    });
    for (const row of this.rows) {
      const card = this.box.createDiv({ cls: "la-link-card" });
      const head = card.createDiv({ cls: "la-link-head" });
      head.createSpan({ cls: "la-link-name", text: row.artifact.name });
      head.createSpan({
        cls: "la-link-kind",
        text: `${kindLabel(row.artifact.kind)}${row.artifact.hasTranscript ? " · 已转写" : ""}${row.artifact.hasDescription ? " · 有图像说明" : ""}`,
      });

      const primary = card.createDiv({ cls: "la-design-field" });
      primary.createEl("label", { text: "主步骤" });
      const select = primary.createEl("select");
      select.createEl("option", { value: "", text: "未关联" });
      for (const step of steps) {
        select.createEl("option", {
          value: step.id,
          text: `${step.id} · ${step.content.slice(0, 40)}`,
        });
      }
      select.value = row.stepId;
      select.onchange = () => {
        row.stepId = select.value;
      };

      const related = card.createDiv({ cls: "la-design-field" });
      related.createEl("label", { text: "相关步骤（可选）" });
      const input = related.createEl("input", { type: "text" });
      input.placeholder = "S02, S03";
      input.value = row.related;
      input.oninput = () => {
        row.related = input.value;
      };
      if (row.suggestion) {
        card.createEl("p", {
          cls: "la-link-suggestion",
          text: `AI 建议：${row.suggestion.stepId ?? "未定"}${row.suggestion.relatedStepIds.length ? `；相关 ${row.suggestion.relatedStepIds.join("、")}` : ""}${row.suggestion.reason ? `（${row.suggestion.reason}）` : ""}`,
        });
      }
      if (row.stepId && !stepOptions.has(row.stepId)) {
        card.createEl("p", { cls: "la-design-warning", text: `步骤 ${row.stepId} 不在当前行动中，保存时会被忽略。` });
      }
    }
  }

  private async suggest(): Promise<void> {
    if (this.busy || !this.rows.length) return;
    this.busy = true;
    const notice = new Notice("AI 正在判断素材与步骤的关联……", 0);
    try {
      const suggestions = await suggestArtifactLinks(this.settings, this.record, this.rows.map((row) => row.artifact));
      const byPath = new Map(suggestions.map((item) => [item.artifact, item]));
      for (const row of this.rows) {
        const path = row.artifact.relativePath ?? relativeArtifactPath(this.record.folder, row.artifact.path);
        const suggestion = byPath.get(path);
        if (!suggestion) continue;
        row.suggestion = suggestion;
        if (suggestion.stepId) row.stepId = suggestion.stepId;
        if (suggestion.relatedStepIds.length) row.related = suggestion.relatedStepIds.join(", ");
      }
      this.render();
      new Notice(suggestions.length ? `AI 给出了 ${suggestions.length} 条建议，请确认后保存。` : "AI 没有给出明确关联，请手动选择。");
    } catch (error) {
      new Notice(`AI 建议失败：${error instanceof Error ? error.message : String(error)}`, 9000);
    } finally {
      notice.hide();
      this.busy = false;
    }
  }

  private async save(): Promise<void> {
    const stepIds = new Set((this.record.meta.steps ?? []).map((step) => step.id));
    const links: ArtifactLinkStore["links"] = {};
    for (const row of this.rows) {
      const path = row.artifact.relativePath ?? relativeArtifactPath(this.record.folder, row.artifact.path);
      const stepId = stepIds.has(row.stepId) ? row.stepId : "";
      const related = normalizeIdList(row.related).filter((id) => stepIds.has(id) && id !== stepId);
      if (!stepId && !related.length) continue;
      links[path] = { ...(stepId ? { stepId } : {}), ...(related.length ? { relatedStepIds: related } : {}) };
    }
    await writeArtifactLinkStore(this.app, this.record.folder, { version: 1, links });
    new Notice("素材与步骤关联已保存。");
    this.onSubmit();
    this.close();
  }
}
