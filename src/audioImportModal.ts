import { App, Modal, Notice, Setting } from "obsidian";
import type { ActivityRecord, AssessmentSettings } from "./types";
import { FOLDERS } from "./types";
import { formatTimestamp, sanitizeName, stemOf, todayISO } from "./core";
import { ensureFolder, listActivities, writeBinary, writeText } from "./vault";
import { transcribeFile } from "./asr";
import { renderTranscriptMarkdown } from "./organize";

export class AudioImportModal extends Modal {
  private activities: ActivityRecord[] = [];
  private actionId = "";
  private purpose: "mentor" | "classroom" = "mentor";
  private file: File | null = null;
  private busy = false;

  constructor(
    app: App,
    private readonly settings: AssessmentSettings,
    private readonly onImported: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("导入录音");
    const { contentEl } = this;
    contentEl.createEl("p", {
      cls: "la-hint",
      text: "原音频保存到 05_导入/手动/；转写稿复制到行动的观察/导师话音复盘/（导师复盘）或 素材/（课堂录音）。",
    });

    const fileRow = contentEl.createDiv({ cls: "la-design-field" });
    fileRow.createEl("label", { text: "录音文件" });
    const fileInput = fileRow.createEl("input", { type: "file" });
    fileInput.accept = "audio/*,.wav,.ogg,.opus,.mp3,.m4a";
    fileInput.onchange = () => {
      this.file = fileInput.files?.[0] ?? null;
    };

    const purposeRow = contentEl.createDiv({ cls: "la-design-field" });
    purposeRow.createEl("label", { text: "用途" });
    const purpose = purposeRow.createEl("select");
    purpose.createEl("option", { value: "mentor", text: "导师话音复盘" });
    purpose.createEl("option", { value: "classroom", text: "课堂录音" });
    purpose.value = this.purpose;
    purpose.onchange = () => {
      this.purpose = purpose.value === "classroom" ? "classroom" : "mentor";
    };

    const actionRow = contentEl.createDiv({ cls: "la-design-field" });
    actionRow.createEl("label", { text: "对应行动" });
    const action = actionRow.createEl("select");
    void this.loadActions(action);

    new Setting(contentEl)
      .addButton((button) => button.setButtonText("取消").onClick(() => this.close()))
      .addButton((button) =>
        button
          .setButtonText("保存并转写")
          .setCta()
          .onClick(() => void this.submit(button)),
      );
  }

  private async loadActions(select: HTMLSelectElement): Promise<void> {
    try {
      this.activities = await listActivities(this.app, this.settings);
      select.empty();
      if (!this.activities.length) {
        select.createEl("option", { value: "", text: "还没有行动" });
        return;
      }
      for (const activity of this.activities) {
        select.createEl("option", {
          value: activity.folder,
          text: `${activity.meta.date} · ${activity.meta.title}`,
        });
      }
      this.actionId = this.activities[0]?.folder ?? "";
      select.value = this.actionId;
      select.onchange = () => {
        this.actionId = select.value;
      };
    } catch (error) {
      new Notice(`读取行动失败：${error instanceof Error ? error.message : String(error)}`, 8000);
    }
  }

  private async submit(button: { setDisabled(value: boolean): unknown; setButtonText(value: string): unknown }): Promise<void> {
    if (this.busy) return;
    if (!this.file) {
      new Notice("请先选择录音文件。");
      return;
    }
    const activity = this.activities.find((item) => item.folder === this.actionId);
    if (!activity) {
      new Notice("请选择对应行动。");
      return;
    }
    if (!this.settings.asrEnabled) {
      new Notice("语音转写已关闭；请先在设置里开启并配置 ASR。", 8000);
      return;
    }
    this.busy = true;
    button.setDisabled(true);
    button.setButtonText("转写中…");
    try {
      const fileName = sanitizeName(this.file.name);
      const binary = await this.file.arrayBuffer();
      const importPath = `${this.settings.dataRoot}/${FOLDERS.imports}/手动/${todayISO()}_${fileName}`;
      await writeBinary(this.app, importPath, binary);
      const result = await transcribeFile(this.settings, binary, this.file.name);
      const targetFolder = this.purpose === "mentor"
        ? `${activity.folder}/观察/导师话音复盘`
        : `${activity.folder}/素材`;
      await ensureFolder(this.app, targetFolder);
      const transcriptPath = `${targetFolder}/${stemOf(fileName)}.md`;
      await writeText(this.app, transcriptPath, renderTranscriptMarkdown(this.file.name, result));
      new Notice(
        `录音已导入。\n原文件：${importPath}\n转写稿：${transcriptPath}\n转写时间：${formatTimestamp(result.duration ?? 0)}`,
        12000,
      );
      this.onImported();
      this.close();
    } catch (error) {
      new Notice(`导入失败：${error instanceof Error ? error.message : String(error)}`, 12000);
    } finally {
      this.busy = false;
      button.setDisabled(false);
      button.setButtonText("保存并转写");
    }
  }
}
