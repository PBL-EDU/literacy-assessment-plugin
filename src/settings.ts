/**
 * 设置页。
 */
import { App, Notice, PluginSettingTab, Setting, type SettingDefinitionItem } from "obsidian";
import type LiteracyAssessmentPlugin from "./main";
import { DEFAULT_SETTINGS } from "./types";
import { listFrameworks } from "./framework";
import { AUTO_TEXT_MODEL, AUTO_VISION_MODEL } from "./modelPolicy";

export class LiteracySettingTab extends PluginSettingTab {
  plugin: LiteracyAssessmentPlugin;

  constructor(app: App, plugin: LiteracyAssessmentPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: "素养评估设置",
        desc: "数据位置、框架、组织模式与 AI 服务",
        aliases: ["数据目录", "框架", "组织", "API Key", "DeepSeek"],
        render: (setting) => {
          setting.settingEl.addClass("la-settings-host");
          const host = setting.settingEl.createDiv({ cls: "la-settings-content" });
          this.renderSettings(host);
        },
      },
    ];
  }


  private renderSettings(containerEl: HTMLElement): void {
    const settings = this.plugin.settings;

    new Setting(containerEl).setName("素养评估").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "本地优先：原始素材、转写、证据和报告都保存在当前 Obsidian 库的文件夹里；只有你主动运行 AI 时，素材才会发送到下面配置的服务。",
    });

    /* ---------------- 数据位置 ---------------- */
    new Setting(containerEl).setName("数据位置").setHeading();

    new Setting(containerEl)
      .setName("数据根目录")
      .setDesc("相对库根目录。默认 白日梦行动，下面会建 00_素养框架 / 01_项目课程 / 02_学习小组 / 03_学员信息 / 04_报告模板 / 05_信息导入 / 06_学期报告。")
      .addText((text) =>
        text.setValue(settings.dataRoot).onChange(async (value) => {
          const next = value.trim() || DEFAULT_SETTINGS.dataRoot;
          if (!settings.frameworkPath.trim() || settings.frameworkPath === DEFAULT_SETTINGS.frameworkPath) {
            settings.frameworkPath = `${next}/00_素养框架/素养框架.md`;
          }
          settings.dataRoot = next;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("目录与模板")
      .setDesc("首次使用时点一下，创建组织/团队/导师框架目录、项目、小组、同学、模板和报告目录。")
      .addButton((button) =>
        button.setButtonText("创建目录结构").onClick(async () => {
          await this.plugin.createDataStructure();
          new Notice("目录结构已准备好。");
        }),
      )
      .addButton((button) =>
        button.setButtonText("查看框架诊断").onClick(() => this.plugin.openFrameworkDiagnostics()),
      );

    /* ---------------- 框架库 ---------------- */
    new Setting(containerEl).setName("素养框架库").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "每个 .md 文件就是一份行为量表；项目可选择主框架和补充框架。组织框架使用签名 bundle，个人框架直接放在 00_素养框架/。",
    });
    const frameworkBox = containerEl.createDiv({ cls: "la-framework-list" });
    void this.renderFrameworkList(frameworkBox);
    new Setting(containerEl)
      .setName("框架诊断")
      .setDesc("查看每个框架实际解析到的目标数、层级路径和错误；目标树只显示文件里真实存在的目标。")
      .addButton((button) =>
        button.setButtonText("查看诊断").onClick(() => this.plugin.openFrameworkDiagnostics()),
      )
      .addButton((button) =>
        button.setButtonText("导入 Markdown 框架").onClick(() => this.plugin.openImportFramework()),
      );
    let bundlePath = "";
    new Setting(containerEl)
      .setName("导入组织框架 bundle")
      .setDesc("把组织提供的 .json bundle 放进库内，填相对路径；会校验 hash 和 Ed25519 签名。个人用户不需要。")
      .addText((text) =>
        text.setPlaceholder("00_素养框架/组织框架/xxx/bundle.json").onChange((value) => {
          bundlePath = value.trim();
        }),
      )
      .addButton((button) =>
        button.setButtonText("校验并导入").onClick(async () => {
          if (!bundlePath) {
            new Notice("先填 bundle 路径。");
            return;
          }
          try {
            const path = await this.plugin.importFrameworkBundle(bundlePath);
            new Notice(`组织框架已导入：${path}`);
            this.update();
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error), 9000);
          }
        }),
      );

    /* ---------------- 组织版 ---------------- */
    new Setting(containerEl).setName("组织版").setHeading();
    {
      const org = this.plugin.organizationStatus();
      const labels: Record<string, string> = {
        none: "未加入组织：使用个人 DeepSeek API",
        active: `已加入：${settings.orgName}${settings.orgTeamName ? ` · ${settings.orgTeamName}` : ""} · ${settings.orgMemberName}${org.teamLead ? "（团队负责人）" : ""}`,
        offline: "组织服务暂时不可用；不会自动改用个人 API",
        invalid: "组织会话已失效，请重新加入",
      };
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text: labels[org.status] ?? "未加入组织",
      });
      if (org.error) containerEl.createEl("p", { cls: "setting-item-description", text: `状态：${org.error}` });
      new Setting(containerEl)
        .setName("组织框架")
        .setDesc("从组织服务器下载已发布的统一素养框架；加入或重新连接组织时也会自动同步。")
        .addButton((button) =>
          button.setButtonText("同步组织框架").onClick(async () => {
            button.setDisabled(true);
            try {
              await this.plugin.syncOrganizationFrameworks();
              this.update();
            } catch (error) {
              new Notice(error instanceof Error ? error.message : String(error), 9000);
            } finally {
              button.setDisabled(false);
            }
          }),
        )
        .addButton((button) =>
          button
            .setButtonText(org.teamLead ? "发布团队框架" : "团队负责人可发布")
            .setDisabled(!org.teamLead)
            .onClick(() => this.plugin.openPublishTeamFramework()),
        );
      new Setting(containerEl)
        .setName("同学结构化摘要")
        .setDesc("只同步姓名、团队、当前 level、参与行动数、结构化证据数和摘要；不上传录音、照片、原始素材或报告正文。默认关闭。")
        .addToggle((toggle) =>
          toggle.setValue(settings.studentSyncEnabled).onChange(async (value) => {
            settings.studentSyncEnabled = value;
            await this.plugin.saveSettings();
          }),
        )
        .addButton((button) =>
          button.setButtonText("立即同步").onClick(() => void this.plugin.syncStudentSummaries()),
        )
        .addButton((button) =>
          button.setButtonText("查看团队汇总").onClick(() => void this.plugin.showStudentDirectory()),
        );
      if (settings.orgTeamName) {
        containerEl.createEl("p", {
          cls: "setting-item-description",
          text: `团队：${settings.orgTeamName}`,
        });
      }

      let serverUrl = settings.orgServerUrl;
      let email = "";
      let verificationCode = "";
      let deviceName = "Obsidian";

      new Setting(containerEl)
        .setName("组织服务器")
        .setDesc("默认 https://action.dreamook.com；登录后 AI 调用走组织网关")
        .addText((text) =>
          text.setValue(settings.orgServerUrl).onChange(async (value) => {
            serverUrl = value.trim();
            settings.orgServerUrl = serverUrl;
            await this.plugin.saveSettings();
          }),
        );

      if (!settings.orgRefreshToken) {
        new Setting(containerEl)
          .setName("邮箱登录")
          .setDesc("导师需要先由管理员在组织后台录入邮箱并发送邀请。")
          .addText((text) => text.setPlaceholder("name@example.com").onChange((value) => { email = value.trim(); }));
        new Setting(containerEl)
          .setName("验证码")
          .setDesc("6 位邮箱验证码，10 分钟内有效")
          .addText((text) => text.setPlaceholder("000000").onChange((value) => { verificationCode = value.trim(); }))
          .addButton((button) =>
            button.setButtonText("获取验证码").onClick(async () => {
              if (!email) {
                new Notice("请先填写邮箱。");
                return;
              }
              button.setDisabled(true);
              try {
                await this.plugin.requestEmailCode({ serverUrl, email });
                new Notice("如果该邮箱已被邀请，验证码会发送到邮箱。");
              } catch (error) {
                new Notice(error instanceof Error ? error.message : String(error), 9000);
              } finally {
                button.setDisabled(false);
              }
            }),
          );
        new Setting(containerEl)
          .setName("设备名")
          .addText((text) => text.setValue(deviceName).onChange((value) => { deviceName = value.trim() || "Obsidian"; }));
        new Setting(containerEl).addButton((button) =>
          button.setButtonText("登录 / 激活").setCta().onClick(async () => {
            if (!email || !verificationCode) {
              new Notice("请填写邮箱和验证码。");
              return;
            }
            button.setDisabled(true);
            try {
              await this.plugin.loginWithEmail({ serverUrl, email, code: verificationCode, deviceName });
              new Notice("已登录组织，AI 调用由组织统一结算。");
              this.update();
            } catch (error) {
              new Notice(error instanceof Error ? error.message : String(error), 9000);
            } finally {
              button.setDisabled(false);
            }
          }),
        );
      } else {
        new Setting(containerEl)
          .setName("组织连接")
          .setDesc("可重新验证设备令牌；退出后回到个人 API")
          .addButton((button) => button.setButtonText("重新连接").onClick(async () => {
            try {
              await this.plugin.reconnectOrganization();
              this.update();
            } catch (error) {
              new Notice(error instanceof Error ? error.message : String(error), 9000);
            }
          }))
          .addButton((button) => button.setButtonText("退出组织").onClick(async () => {
            await this.plugin.leaveOrganization();
            this.update();
          }));
      }
    }

    /* ---------------- AI 服务 ---------------- */
    new Setting(containerEl).setName("AI 服务（DeepSeek 官方优先）").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "一个 DeepSeek Key 同时用于文字评估、看图、OCR 和短音频转写。长课堂录音仍建议用得到录音卡/录音台录制，再同步得到。",
    });

    new Setting(containerEl)
      .setName("API Key")
      .setDesc("只保存在本库的插件 data.json 里；不会上传到白日梦服务器。")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(settings.aiApiKey).onChange(async (value) => {
          settings.aiApiKey = value.trim();
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("模型策略")
      .setDesc("自动：文字任务使用文本默认模型，图像理解使用视觉默认模型；只有特殊网关或调试时才需要手动指定。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("auto", "自动（推荐）")
          .addOption("custom", "手动指定")
          .setValue(settings.aiModelMode === "custom" ? "custom" : "auto")
          .onChange(async (value) => {
            settings.aiModelMode = value === "custom" ? "custom" : "auto";
            await this.plugin.saveSettings();
            renderModelSettings();
          }),
      );
    const modelSettingsEl = containerEl.createDiv();
    const renderModelSettings = (): void => {
      modelSettingsEl.empty();
      if (settings.aiModelMode !== "custom") {
        new Setting(modelSettingsEl)
          .setName("当前自动模型")
          .setDesc(`文字任务：${AUTO_TEXT_MODEL}；图像理解：${AUTO_VISION_MODEL}；OCR 与语音转写使用独立接口。`);
        return;
      }
      new Setting(modelSettingsEl)
        .setName("文本模型")
        .setDesc(`留空时使用 ${AUTO_TEXT_MODEL}。`)
        .addText((text) =>
          text.setValue(settings.aiModel).onChange(async (value) => {
            settings.aiModel = value.trim();
            await this.plugin.saveSettings();
          }),
        );
      new Setting(modelSettingsEl)
        .setName("视觉模型")
        .setDesc(`图像理解使用；留空时使用 ${AUTO_VISION_MODEL}。`)
        .addText((text) =>
          text.setValue(settings.visionModel).onChange(async (value) => {
            settings.visionModel = value.trim();
            await this.plugin.saveSettings();
          }),
        );
    };
    renderModelSettings();

    new Setting(containerEl)
      .setName("温度")
      .setDesc("0-1；评估建议 0.2-0.4。")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.step = "0.1";
        text.setValue(String(settings.aiTemperature)).onChange(async (value) => {
          const n = Number(value);
          if (Number.isFinite(n)) {
            settings.aiTemperature = Math.min(1, Math.max(0, n));
            await this.plugin.saveSettings();
          }
        });
      });

    new Setting(containerEl)
      .setName("最大输出 token")
      .addText((text) => {
        text.inputEl.type = "number";
        text.setValue(String(settings.aiMaxTokens)).onChange(async (value) => {
          const n = Number(value);
          if (Number.isFinite(n) && n >= 512) {
            settings.aiMaxTokens = Math.round(n);
            await this.plugin.saveSettings();
          }
        });
      });

    new Setting(containerEl)
      .setName("请求超时（毫秒）")
      .addText((text) => {
        text.inputEl.type = "number";
        text.setValue(String(settings.aiTimeoutMs)).onChange(async (value) => {
          const n = Number(value);
          if (Number.isFinite(n) && n >= 10_000) {
            settings.aiTimeoutMs = Math.round(n);
            await this.plugin.saveSettings();
          }
        });
      });

    new Setting(containerEl)
      .setName("连接测试")
      .setDesc("发一条最小请求，确认地址、Key、模型是否可用。")
      .addButton((button) =>
        button.setButtonText("测试连接").onClick(async () => {
          button.setDisabled(true);
          button.setButtonText("测试中…");
          try {
            await this.plugin.testAiConnection();
            new Notice("AI 连接成功。");
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error), 8000);
          } finally {
            button.setDisabled(false);
            button.setButtonText("测试连接");
          }
        }),
      );

    /* ---------------- 得到大脑 ---------------- */
    new Setting(containerEl).setName("得到大脑（录音接入）").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "得到大脑 OpenAPI 仅对会员开放；需要 API Key + Client ID（在 https://www.biji.com/openapi 创建）。插件只读取录音笔记、转写和音频，不修改你的得到笔记。",
    });

    new Setting(containerEl)
      .setName("API 地址")
      .setDesc("默认 https://openapi.biji.com/open/api/v1")
      .addText((text) =>
        text.setValue(settings.getnoteApiBase).onChange(async (value) => {
          settings.getnoteApiBase = value.trim() || "https://openapi.biji.com/open/api/v1";
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("API Key")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(settings.getnoteApiKey).onChange(async (value) => {
          settings.getnoteApiKey = value.trim();
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Client ID")
      .addText((text) =>
        text.setValue(settings.getnoteClientId).onChange(async (value) => {
          settings.getnoteClientId = value.trim();
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("录音来源")
      .setDesc("不确定就选「全部」；录音卡选 GetSeed，录音台选 MOAN")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("all", "全部")
          .addOption("getseed", "GetSeed 录音卡")
          .addOption("vendor_moan", "MOAN/得到录音台")
          .addOption("dedao", "得到")
          .setValue(settings.getnoteSource)
          .onChange(async (value) => {
            settings.getnoteSource = value as typeof settings.getnoteSource;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("同步最近几天")
      .addText((text) => {
        text.inputEl.type = "number";
        text.setValue(String(settings.getnoteSyncDays)).onChange(async (value) => {
          const n = Number(value);
          if (Number.isFinite(n) && n >= 1) {
            settings.getnoteSyncDays = Math.round(n);
            await this.plugin.saveSettings();
          }
        });
      });

    new Setting(containerEl)
      .setName("时间匹配窗口（小时）")
      .setDesc("录音时间和行动时间相差多少小时内视为可能匹配；最终还会看内容关键词。")
      .addText((text) => {
        text.inputEl.type = "number";
        text.setValue(String(settings.getnoteMatchHours)).onChange(async (value) => {
          const n = Number(value);
          if (Number.isFinite(n) && n >= 1) {
            settings.getnoteMatchHours = Math.round(n);
            await this.plugin.saveSettings();
          }
        });
      });

    new Setting(containerEl)
      .setName("下载原始录音到素材/")
      .setDesc("开启后会把得到录音音频下载到匹配到的行动文件夹；关闭则只保存转写。")
      .addToggle((toggle) =>
        toggle.setValue(settings.getnoteDownloadAudio).onChange(async (value) => {
          settings.getnoteDownloadAudio = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("连接测试")
      .setDesc("只读最近 1 天的 1 条笔记，确认 Key/Client ID/会员状态。")
      .addButton((button) =>
        button.setButtonText("测试得到连接").onClick(async () => {
          button.setDisabled(true);
          button.setButtonText("测试中…");
          try {
            const count = await this.plugin.testGetnoteConnection();
            new Notice(`得到大脑连接成功（最近 1 天返回 ${count} 条笔记）。`);
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error), 9000);
          } finally {
            button.setDisabled(false);
            button.setButtonText("测试得到连接");
          }
        }),
      );

    /* ---------------- 报告与隐私 ---------------- */
    new Setting(containerEl).setName("报告与隐私").setHeading();

    new Setting(containerEl)
      .setName("单次上下文上限（字符）")
      .setDesc("超过后按优先级截断：导师观察优先，其次转写，最后素材文字。")
      .addText((text) => {
        text.inputEl.type = "number";
        text.setValue(String(settings.maxContextChars)).onChange(async (value) => {
          const n = Number(value);
          if (Number.isFinite(n) && n >= 5000) {
            settings.maxContextChars = Math.round(n);
            await this.plugin.saveSettings();
          }
        });
      });

    new Setting(containerEl)
      .setName("发送前确认")
      .setDesc("每次调用 AI 前弹窗确认，并提示监护人/机构授权。建议保持开启。")
      .addToggle((toggle) =>
        toggle.setValue(settings.confirmBeforeUpload).onChange(async (value) => {
          settings.confirmBeforeUpload = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("生成后自动打开报告")
      .addToggle((toggle) =>
        toggle.setValue(settings.autoOpenReport).onChange(async (value) => {
          settings.autoOpenReport = value;
          await this.plugin.saveSettings();
        }),
      );

    /* ---------------- 关于 ---------------- */
    new Setting(containerEl).setName("关于").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "素养评估 v2.0.0 · 本地优先。素材与报告归导师保管；公开分享前请单独取得监护人同意并做脱敏。",
    });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "授权：个人导师免费使用；机构（2 位及以上导师、机构系统、收费服务、白标/OEM）需书面授权。完整条款见插件目录 LICENSE。",
    });

  }

  private async renderFrameworkList(container: HTMLElement): Promise<void> {
    container.empty();
    const frameworks = await listFrameworks(this.app, this.plugin.settings);
    if (!frameworks.length) {
      container.createEl("p", {
        cls: "setting-item-description",
        text: "还没有解析到框架。把一份带「目标 × level 表格」的 .md 放到 00_素养框架/。",
      });
    }
    for (const framework of frameworks) {
      const row = container.createDiv({ cls: "la-framework-row" });
      row.createEl("strong", { text: `${framework.name}  v${framework.version}` });
      row.createDiv({
        cls: "setting-item-description",
        text: `${framework.id} · ${framework.levels.length} 个 level · ${framework.goals.length} 个目标`,
      });
      if (framework.errors.length) {
        row.createDiv({
          cls: "setting-item-description",
          text: `⚠ ${framework.errors.join("；")}`,
        });
      }
    }
    const refresh = container.createEl("button", { cls: "la-btn", text: "刷新框架库" });
    refresh.onclick = () => void this.renderFrameworkList(container);
  }
}
