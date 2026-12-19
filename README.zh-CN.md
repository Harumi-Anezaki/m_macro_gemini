# m_macro_gemini（Gemini 保存到 Notion）

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md)

一键将 Gemini 对话保存到 Notion 数据库的 Tampermonkey 用户脚本。

## 主要功能

- **保存整个对话（`Sync`）**：自动向上加载历史记录，并将当前打开的对话保存为新的 Notion 页面。
- **保留格式**：将标题、列表、表格、代码块、引用、粗体、链接等转换为 Notion 格式。
- **支持长对话**：将较大的回答拆分到多个折叠块中发送，避免因 Notion 的大小限制而出错。
- **显示进度和保存位置**：以百分比显示发送进度，并可通过 `↗` 按钮打开已保存的页面。
- **切换模型（`Pro拡張`）**：自动打开模型菜单并选择“強化版思考モード”（增强思考模式）。

## 适用网站

- `https://gemini.google.com/*`（包括 `/u/1/` 等多账户网址）

Gemini 可能会根据账户提供不同的页面布局。`Sync` 同时支持旧版和新版布局，并会自动识别。

## 前提条件

- 已安装 [Tampermonkey](https://www.tampermonkey.net/) 的浏览器
- Notion 账户以及用于保存的数据库
- [Notion 集成](https://www.notion.so/my-integrations)的令牌

## 安装

1. 在 Notion 中创建集成，并将其连接到目标数据库。
2. 从 Tampermonkey 菜单中新建脚本。
3. 删除默认内容，粘贴 `script.user.js` 的内容。
4. 保存脚本。无需修改代码。
5. 重新加载 Gemini 页面。右下角出现按钮即表示安装完成。

如果没有出现按钮，请在浏览器的扩展程序设置中确认已允许 Tampermonkey 运行用户脚本。

## 使用方法

1. 打开要保存的对话，点击 `Sync`。首次使用时，请按照下方“设置”部分输入各项的值。
2. 等待完成通知出现。在此期间请勿关闭标签页或切换到其他对话。
3. 点击 `↗` 打开已保存的 Notion 页面。

## 设置

首次点击 `Sync` 时，系统会要求输入以下两项。

| 项目 | 输入内容 |
|---|---|
| Notion API 密钥 | Notion 集成的令牌 |
| 数据库 ID | 目标数据库的 ID 或 URL |

如需日后更改，请在打开 Gemini 的状态下点击 Tampermonkey 图标，然后选择以下菜单项。

- `Notion APIキーを設定／変更`（设置或更改 API 密钥）
- `Notion データベースIDを設定／変更`（设置或更改数据库 ID）
- `Notion APIキーを削除`（删除 API 密钥）

输入的值仅保存在浏览器的 Tampermonkey 存储中，不会写入脚本代码。API 密钥只会发送到 Notion API（`api.notion.com`）。

## 使用的权限

| 权限 | 用途 |
|---|---|
| `GM_xmlhttpRequest` | 与 Notion API 通信 |
| `GM_setValue` / `GM_getValue` / `GM_deleteValue` | 保存、读取和删除设置 |
| `GM_registerMenuCommand` | 在 Tampermonkey 菜单中添加设置项 |
| `GM_addStyle` | 仅声明（目前未使用） |
| `@connect api.notion.com` | 将通信对象限制为 Notion API |

## 注意事项

- 每次点击 `Sync` 都会创建新页面，不会更新已保存的页面。
- 不保存图片和没有文字的消息。
- 表格中第一个单元格为空的行不会被保存。
- 格式非常多的段落，以及超过 2000 个字符的列表项、表格单元格、标题或引用，可能会有部分内容被省略。
- 如果中途失败，未完成的页面会保留在 Notion 中。
- 如果出现 API 密钥错误，请重新设置密钥，并确认集成已连接到目标数据库。
- `Pro拡張` 仅在 Gemini 的显示语言为日语时有效。
- 如果 Gemini 的页面结构发生变化，脚本可能无法正常工作。
