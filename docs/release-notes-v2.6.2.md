# v2.6.2 发布说明

## 社区审核修复

- 使用 GitHub Actions 生成并发布 `main.js`、`manifest.json`、`styles.css` 的构建来源证明（artifact attestation）。
- 修复 `obsidianmd/no-static-styles-assignment`：隐藏文件输入框改用 CSS 类，不再直接设置内联样式。
- 修复 Promise 返回警告：编辑行动步骤的提交回调不再把 Promise 作为 void 回调的返回值。
- 清理不必要的类型断言与 `as never` 断言。
- 使用 `FileManager.trashFile()` 替代直接删除，遵循用户文件删除偏好。
- 使用 `createEl` 安装画布，避免直接 `document.createElement`。
- 清除 CSS `:has()` 选择器，改用显式类名标记设置项。

## 保留功能

- v2.6.0 学习故事、项目报告目录页与服务器双向同步。
- v2.6.1 项目报告/学习故事弹窗宽栏布局。
