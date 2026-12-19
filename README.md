# m_macro_gemini (Gemini to Notion)

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md)

A Tampermonkey userscript that saves a Gemini conversation to a Notion database with one click.

## Features

- **Save the whole conversation (`Sync`)**: Scrolls back through the history automatically and saves the open conversation to a new Notion page.
- **Keeps formatting**: Converts headings, lists, tables, code blocks, quotes, bold text, links and more to their Notion equivalents.
- **Handles long conversations**: Splits large responses into toggles to avoid errors caused by Notion's size limits.
- **Shows progress and destination**: Displays upload progress as a percentage, and the `↗` button opens the saved page.
- **Switches the model (`Pro拡張`)**: Opens the model menu and selects "強化版思考モード" (enhanced thinking mode) for you.

## Supported site

- `https://gemini.google.com/*` (including multi-account URLs such as `/u/1/`)

Gemini may serve a different layout depending on the account. `Sync` supports both the previous and the new layout and detects them automatically.

## Requirements

- A browser with [Tampermonkey](https://www.tampermonkey.net/) installed
- A Notion account and a database to save to
- A [Notion integration](https://www.notion.so/my-integrations) token

## Installation

1. Create an integration in Notion and connect it to the destination database.
2. Create a new script from the Tampermonkey menu.
3. Delete the default content and paste in the contents of `script.user.js`.
4. Save the script. You do not need to edit the code.
5. Reload the Gemini page. Setup is complete when the buttons appear at the bottom right.

If the buttons do not appear, check your browser's extension settings to make sure Tampermonkey is allowed to run userscripts.

## Usage

1. Open the conversation you want to save and click `Sync`. The first time, enter your values as described in "Configuration" below.
2. Wait for the completion message. Do not close the tab or switch to another conversation.
3. Click `↗` to open the saved Notion page.

## Configuration

The first time you click `Sync`, you are asked for two values.

| Item | What to enter |
|---|---|
| Notion API key | Your Notion integration token |
| Database ID | The ID or URL of the destination database |

To change them later, open Gemini, click the Tampermonkey icon and choose one of these menu items.

- `Notion APIキーを設定／変更` (set or change the API key)
- `Notion データベースIDを設定／変更` (set or change the database ID)
- `Notion APIキーを削除` (delete the API key)

Your values are stored only in the browser's Tampermonkey storage and are never written into the script. The API key is sent only to the Notion API (`api.notion.com`).

## Permissions

| Permission | Purpose |
|---|---|
| `GM_xmlhttpRequest` | Communicates with the Notion API |
| `GM_setValue` / `GM_getValue` / `GM_deleteValue` | Saves, reads and deletes your settings |
| `GM_registerMenuCommand` | Adds the settings to the Tampermonkey menu |
| `GM_addStyle` | Declared only (currently unused) |
| `@connect api.notion.com` | Limits connections to the Notion API |

## Notes and limitations

- Each click on `Sync` creates a new page. Previously saved pages are not updated.
- Images and messages without text are not saved.
- Table rows whose first cell is empty are not saved.
- Parts of paragraphs with very heavy formatting, and of list items, table cells, headings or quotes longer than 2,000 characters, may be omitted.
- If saving fails partway through, the incomplete page remains in Notion.
- If you see an API key error, set the key again and check that the integration is connected to the destination database.
- `Pro拡張` works only when the Gemini display language is Japanese.
- The script may stop working if Gemini changes its page structure.
