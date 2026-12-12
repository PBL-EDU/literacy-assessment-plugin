# Literacy Teacher Workbench

A local-first Obsidian plugin for literacy teaching, action records, and growth reports in project-based learning.

Current release: **2.3.6**.

The plugin organizes learning as **project/course → action/lesson → step**. Teachers collect classroom material, observations, and recordings in the vault, use AI to organize them, and generate parent-facing action process records plus internal project, student, and term reports.

## What it does

- Organize work as **projects/courses → actions/lessons → steps**.
- Record each step's content, duration, resources, and optional goals.
- Link photos, worksheets, audio, and other material to one primary step and multiple related steps.
- Scan materials and run AI organization: short-audio transcription, OCR, image descriptions, and notes.
- Generate a parent-facing **action process record** with steps, photos, worksheets, and mentor feedback.
- Generate internal project reports, student growth reports, project overviews, and term reports.
- Build targets from one or more literacy frameworks, with optional expected levels.
- Keep reports private by default; only action process records can be submitted for curated public publication when an organization server is connected.

## v2.1.1 highlights

- **Clearer folder names.** Data folders are now `00_素养框架`, `01_项目课程`, `02_学习小组`, `03_学员信息`, `04_报告模板`, `05_信息导入`, and `06_学期报告`; actions live in `行动课时/`.
- **Old vault migration.** Existing folders are renamed on first load, with Obsidian link updates where possible. Back up the vault before upgrading.
- **Chronological actions.** Actions are sorted from earliest to latest in the sidebar and project action folder.
- **Mentor reuse.** New projects, actions, groups, and AI-designed projects read the mentor from the root `导师信息.md`.
- **Vault overview.** The root `信息总览.md` links projects, actions, students, groups, and mentor information.
- **Submit button always visible.** The action card always shows **提交公开审核**; it is disabled with a hint until the action process record exists.
- **Documentation.** The Chinese plugin-only manual covers Obsidian installation, DeepSeek API setup, GetNote OpenAPI setup, offline use, and troubleshooting.

## Install

### Community plugins

The plugin is listed in the Obsidian community directory:

```text
https://community.obsidian.md/plugins/literacy-assessment
```

Open:

```text
Settings → Community plugins → Browse
```

Search for **Literacy Teacher Workbench**.

### Manual install

Download the matching GitHub Release assets:

```text
main.js
manifest.json
styles.css
```

Place them in:

```text
<vault>/.obsidian/plugins/literacy-assessment/
```

Restart Obsidian and enable **Literacy Teacher Workbench** in **Settings → Community plugins**.

Requires Obsidian **1.13.0+**. The plugin is desktop-only.

### BRAT

Add:

```text
PBL-EDU/literacy-assessment-plugin
```

## Quick start

1. Install Obsidian `1.13.0+` and enable community plugins.
2. Install and enable Literacy Teacher Workbench.
3. Open the plugin settings, set the data folder, and click **创建目录结构**.
4. Add a DeepSeek API key for AI features; optionally add GetNote API Key and Client ID for recorder sync.
5. Create a project/course, then an action/lesson with ordered steps.
6. Put photos, worksheets, and recordings in the action's `素材/`; put mentor observations in `观察/`.
7. Run **扫描** and **AI 整理**.
8. Click **4 生成记录** to create the action process record; then export PDF or archive.
9. Generate project/student/term reports from their own entry points as needed.

Detailed instructions: [Obsidian 插件使用手册](docs/Obsidian插件使用手册.md).

## Action process record

The action process record is written to:

```text
<action>/报告/行动过程记录.md
```

It contains the action context, ordered steps, process material, and mentor feedback. It intentionally contains no action-level level, score, confidence, or assessment conclusion.

## Public and private reports

- Action process records can be submitted for public review when an organization server is connected.
- Project reports, student growth reports, and term reports remain internal.
- Public pages use aliases and curated snapshots; they do not publish raw recordings, full internal reports, or action-level assessment.
- Public submission requires guardian consent and organization admin review.

The self-hosted server is a separate deployment, not part of the plugin bundle. Multi-tenant SaaS is not part of the current product.

## AI and network access

- One DeepSeek API key is used for text, vision, OCR, and short-audio transcription.
- GetNote OpenAPI is optional and is used only for recorder/audio import.
- AI requests happen only after an explicit confirmation (recommended setting).
- In personal mode, requests go directly to the configured AI/GetNote endpoints.
- In organization mode, requests may pass through the organization's self-hosted gateway.
- The plugin does not collect telemetry or upload the vault wholesale.

## Data layout

```text
白日梦行动/
  00_素养框架/
  01_项目课程/
    <project>/
      行动课时/
        <date_action>/
          素材/
          观察/
          转写/
          证据/
          报告/
      报告/
  02_学习小组/
  03_学员信息/
  04_报告模板/
  05_信息导入/
  06_学期报告/
  导师信息.md
  信息总览.md
```

The whole data folder is the source of truth. Back up the vault, especially `素材/`, `观察/`, `报告/`, and `00_素养框架/`.

## Documentation

- [文档索引](docs/INDEX.md)
- [使用指南（当前版本）](docs/使用指南.md)
- [Obsidian 插件使用手册（历史版）](docs/Obsidian插件使用手册.md)
- [Release notes v2.3.5](docs/release-notes-v2.3.5.md)
- [Architecture notes](docs/架构说明.md)
- [Compatibility matrix](docs/兼容性矩阵.md)
- [Private deployment](docs/私有化部署手册.md)
- [Release process](docs/发布流程.md)

## Development

Requirements: Node.js 20+, npm, Obsidian 1.13.0+.

```bash
npm install
npm run dev        # watch build
npm run verify     # typecheck + production build + tests + smoke test
```

The plugin is desktop-only because it uses Node/Electron APIs for local media processing.

## License

Released under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)**. You may use, modify, and distribute it, including commercially, provided you comply with the AGPL. A separate commercial license is available for organizations that cannot accept the AGPL obligations. See [LICENSE](LICENSE) and [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md).

## 中文简介

**素养教师工作台**是一个本地优先的 Obsidian 插件，面向项目式学习中的素养教学、行动过程记录和成长报告。

当前版本：**2.3.6**。

它按「项目/课程 → 行动/课时 → 步骤」组织教学，把课堂素材、观察、录音和报告保存在本地库中；教师可以调用自己配置的 DeepSeek API 完成短音频转写、OCR、图像说明和记录整理，也可以用得到大脑 OpenAPI 同步录音卡/录音台。

2.1.1 主要变化：

- 数据目录改为「素养框架、项目课程、学习小组、学员信息、报告模板、信息导入、学期报告」；
- 项目内行动目录改为「行动课时」；
- 行动按日期从早到晚排列；
- 新建项目/行动/小组自动读取根目录 `导师信息.md`；
- 根目录新增 `信息总览.md`；
- 行动卡片的「提交公开审核」按钮常驻，未生成行动过程记录时禁用。

行动层只记录过程，不做行动评分；项目、学员、学期报告保持内部使用。公开审核、团队主页和管理员后台属于组织部署功能。

插件端手册：[Obsidian 插件使用手册](docs/Obsidian插件使用手册.md)。
