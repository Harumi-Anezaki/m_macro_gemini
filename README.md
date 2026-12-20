# m_macro_gemini (Gemini to Notion)

[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md)

A Tampermonkey userscript that saves a Gemini conversation to a Notion database with one click.

## Features

- **Save the whole conversation (`Sync`)**: Scrolls back through the history automatically and saves the open conversation to a Notion page prefixed with `[gemini] `.
- **Adds only what is new**: Click `Sync` again on a saved conversation to append just the messages added since the last save to the same page.
- **Keeps formatting**: Converts headings, lists, tables, code blocks, quotes, bold text, links and more to their Notion equivalents.
- **Handles long conversations**: Splits large responses into toggles to avoid errors caused by Notion's size limits.
- **Shows progress and destination**: Displays upload progress as a percentage, and the `↗` button opens the saved page.
- **Switches the model (`Neon 高`)**: Sets the model to Neon and the thinking level to "高" (High) for you.

## Supported site

- `https://gemini.google.com/*` (including multi-account URLs such as `/u/1/`)

Gemini may serve a different layout depending on the account. `Sync` supports both the previous and the new layout and detects them automatically.

## Requirements

- A browser with [Tampermonkey](https://www.tampermonkey.net/) installed
- A Notion account and a database to save to
- A [Notion integration](https://www.notion.so/my-integrations) token (the integration needs permission to read and insert content)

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
4. To save the rest of a conversation later, click `Sync` again in the same conversation.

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

Your values are stored only in the browser's Tampermonkey storage and are never written into the script. The save records used for appending (the destination page and values that identify saved messages) are stored in the same place and do not contain the conversation text. The API key is sent only to the Notion API (`api.notion.com`).

## Permissions

| Permission | Purpose |
|---|---|
| `GM_xmlhttpRequest` | Communicates with the Notion API |
| `GM_setValue` / `GM_getValue` / `GM_deleteValue` | Saves, reads and deletes your settings, and keeps a save record for each conversation |
| `GM_registerMenuCommand` | Adds the settings to the Tampermonkey menu |
| `GM_addStyle` | Declared only (currently unused) |
| `@connect api.notion.com` | Limits connections to the Notion API |

## Notes and limitations

- Save records exist only in the browser you saved from. For conversations saved on another computer or browser, or with version 6.3 or earlier, a new page is created the first time only.
- If you delete the destination page or change the database ID, the whole conversation is saved to a new page.
- The script only appends. It never changes or deletes existing content in Notion. If you edit your last question, the edited version is appended and the earlier version stays.
- Images and messages without text are not saved.
- Table rows whose first cell is empty are not saved.
- Parts of paragraphs with very heavy formatting, and of list items, table cells, headings or quotes longer than 2,000 characters, may be omitted.
- If saving fails partway through, click `Sync` again to continue from where it stopped. An incomplete toggle for the failed message may remain in Notion.
- If you see an API key error, set the key again and check that the integration is connected to the destination database.
- `Neon 高` works only when the Gemini display language is Japanese.
- The script may stop working if Gemini changes its page structure.
