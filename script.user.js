// ==UserScript==
// @name         m_macro_gemini
// @namespace    http://tampermonkey.net/
// @version      6.3
// @description  巨大なテキストを自動で階層トグルにパッキングし、Notionの413エラーを回避して保存する完全版
// @author       You
// @match        https://gemini.google.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @connect      api.notion.com
// ==/UserScript==

(function () {
    'use strict';

    // ==========================================
    // ⚙️ Notion API 設定
    // ==========================================
    // Tampermonkey ストレージに保存する時の項目名（値そのものはコードに書かない）
    const STORAGE_NOTION_TOKEN = 'notion_api_key';
    const STORAGE_NOTION_DATABASE = 'notion_database_id';

    const API_BASE = "https://api.notion.com/v1";
    const ENDPOINT_PAGES = API_BASE + "/pages";
    const ENDPOINT_BLOCKS = API_BASE + "/blocks/";

    // Gemini はアカウントによって、従来の画面と新しい画面のどちらかを配信する
    const LEGACY_TURN_SELECTOR = 'user-query, model-response';
    const NEW_TURN_SELECTOR = '[data-test-id="user-query"], [data-test-id="model-response"]';

    let isSyncing = false;
    let totalSyncTurns = 0;
    let currentSyncTurns = 0;
    let currentNotionPageId = '';
    let currentNotionPageUrl = '';

    // ==========================================
    // 🔑 設定の保存・入力 (Tampermonkey ストレージ)
    // ==========================================
    // URL・ハイフン付き・ハイフンなしのどれで入力されても、32桁のIDに揃える
    function normalizeDatabaseId(input) {
        const path = input.trim().split(/[?#]/)[0];
        const match = path.match(/(?<![0-9a-f])([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})\/?$/i);
        return match ? match.slice(1).join('').toLowerCase() : '';
    }

    // ページ内に入力欄を作ると Gemini 側から読めてしまうため、ブラウザ標準の prompt を使う
    function promptNotionApiKey() {
        const input = window.prompt('Notion APIキー（インテグレーションのトークン）を入力してください。\nこのブラウザの Tampermonkey 内にだけ保存されます。');
        const value = (input || '').trim();
        if (!value) {
            showToast('APIキーの入力を中止しました');
            return false;
        }
        if (!/^[\x21-\x7E]+$/.test(value)) {
            showToast('APIキーに使えない文字が含まれています。コピーし直してください。', true);
            return false;
        }
        GM_setValue(STORAGE_NOTION_TOKEN, value);
        showToast('APIキーを保存しました');
        return true;
    }

    function promptNotionDatabaseId() {
        const input = window.prompt('保存先の Notion データベースのIDまたはURLを入力してください。', GM_getValue(STORAGE_NOTION_DATABASE, ''));
        if (!input || !input.trim()) {
            showToast('データベースIDの入力を中止しました');
            return false;
        }
        const databaseId = normalizeDatabaseId(input);
        if (!databaseId) {
            showToast('データベースIDを読み取れませんでした。32桁のIDまたはURLを入力してください。', true);
            return false;
        }
        GM_setValue(STORAGE_NOTION_DATABASE, databaseId);
        showToast('データベースIDを保存しました');
        return true;
    }

    function deleteNotionApiKey() {
        if (!window.confirm('保存済みの Notion APIキーを削除しますか？')) return;
        GM_deleteValue(STORAGE_NOTION_TOKEN);
        showToast('APIキーを削除しました');
    }

    // 未設定の項目だけ入力を求める。中止された場合は false を返す
    function ensureNotionSettings() {
        if (!GM_getValue(STORAGE_NOTION_TOKEN, '') && !promptNotionApiKey()) return false;
        if (!GM_getValue(STORAGE_NOTION_DATABASE, '') && !promptNotionDatabaseId()) return false;
        return true;
    }

    function registerSettingsMenu() {
        GM_registerMenuCommand('Notion APIキーを設定／変更', promptNotionApiKey);
        GM_registerMenuCommand('Notion データベースIDを設定／変更', promptNotionDatabaseId);
        GM_registerMenuCommand('Notion APIキーを削除', deleteNotionApiKey);
    }

    // ==========================================
    // 🎨 UI・通知関連
    // ==========================================
    function initUI() {
        if (document.getElementById('gemini-notion-sync-container')) return;

        const container = document.createElement('div');
        container.id = 'gemini-notion-sync-container';
        container.style.cssText = `
            position: fixed; bottom: 100px; right: 20px; z-index: 9999;
            display: flex; gap: 10px; align-items: center;
        `;

        const syncBtn = document.createElement('button');
        syncBtn.id = 'gemini-notion-sync-btn';
        syncBtn.innerText = 'Sync';
        syncBtn.title = '上まで自動スクロールして全履歴をNotionに保存します';
        syncBtn.style.cssText = `
            background-color: #fbbc04; color: #000; border: none; border-radius: 8px;
            padding: 12px 20px; font-size: 14px; font-weight: bold; cursor: pointer;
            box-shadow: 0 4px 10px rgba(0,0,0,0.3); transition: transform 0.1s, background-color 0.2s;
            font-family: sans-serif; display: flex; align-items: center; justify-content: center;
        `;
        syncBtn.addEventListener('mousedown', () => syncBtn.style.transform = 'scale(0.95)');
        syncBtn.addEventListener('mouseup', () => syncBtn.style.transform = 'scale(1)');
        syncBtn.addEventListener('mouseenter', () => syncBtn.style.backgroundColor = '#e0a800');
        syncBtn.addEventListener('mouseleave', () => syncBtn.style.backgroundColor = '#fbbc04');
        syncBtn.addEventListener('click', syncEntireChat);

        const progressContainer = document.createElement('div');
        progressContainer.id = 'gemini-sync-progress-container';
        progressContainer.style.cssText = `
            display: none; align-items: center; justify-content: center; gap: 8px;
            background-color: #fbbc04; color: #000; padding: 10px 16px;
            border-radius: 8px; font-size: 14px; font-weight: bold; box-shadow: 0 4px 10px rgba(0,0,0,0.3);
        `;

        const svgNS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNS, "svg");
        svg.setAttribute("width", "20");
        svg.setAttribute("height", "20");
        svg.style.transform = "rotate(-90deg)";

        const circleBg = document.createElementNS(svgNS, "circle");
        circleBg.setAttribute("stroke", "rgba(0,0,0,0.15)");
        circleBg.setAttribute("stroke-width", "3");
        circleBg.setAttribute("fill", "transparent");
        circleBg.setAttribute("r", "8");
        circleBg.setAttribute("cx", "10");
        circleBg.setAttribute("cy", "10");

        const circleProgress = document.createElementNS(svgNS, "circle");
        circleProgress.id = 'gemini-sync-progress-circle';
        circleProgress.setAttribute("stroke", "#000");
        circleProgress.setAttribute("stroke-width", "3");
        circleProgress.setAttribute("fill", "transparent");
        circleProgress.setAttribute("r", "8");
        circleProgress.setAttribute("cx", "10");
        circleProgress.setAttribute("cy", "10");
        circleProgress.setAttribute("stroke-dasharray", "50.2");
        circleProgress.setAttribute("stroke-dashoffset", "50.2");
        circleProgress.style.transition = "stroke-dashoffset 0.3s ease-in-out";

        svg.appendChild(circleBg);
        svg.appendChild(circleProgress);

        const progressText = document.createElement('span');
        progressText.id = 'gemini-sync-progress-text';
        progressText.textContent = '0%';

        progressContainer.appendChild(svg);
        progressContainer.appendChild(progressText);

        const linkBtn = document.createElement('button');
        linkBtn.id = 'gemini-notion-link-btn';
        linkBtn.innerText = '↗';
        linkBtn.title = '同期先のNotionページを開く';
        linkBtn.style.cssText = `
            display: none; background-color: #5f6368; color: white; border: none; border-radius: 8px;
            padding: 12px 16px; font-size: 14px; font-weight: bold; cursor: pointer;
            box-shadow: 0 4px 10px rgba(0,0,0,0.3); transition: transform 0.1s, background-color 0.2s;
        `;
        linkBtn.addEventListener('mousedown', () => linkBtn.style.transform = 'scale(0.95)');
        linkBtn.addEventListener('mouseup', () => linkBtn.style.transform = 'scale(1)');
        linkBtn.addEventListener('mouseenter', () => linkBtn.style.backgroundColor = '#4a4d51');
        linkBtn.addEventListener('mouseleave', () => linkBtn.style.backgroundColor = '#5f6368');
        linkBtn.addEventListener('click', () => {
            if (currentNotionPageUrl) window.open(currentNotionPageUrl, '_blank');
        });

        const proBtn = document.createElement('button');
        proBtn.id = 'gemini-notion-pro-btn';
        proBtn.innerText = 'Pro拡張';
        proBtn.title = 'Gemini 3.1 Pro (思考レベル: 拡張) に自動切り替えします';
        proBtn.style.cssText = `
            background-color: #d93025; color: white; border: none; border-radius: 8px;
            padding: 12px 20px; font-size: 14px; font-weight: bold; cursor: pointer;
            box-shadow: 0 4px 10px rgba(0,0,0,0.3); transition: transform 0.1s, background-color 0.2s;
            font-family: sans-serif; display: flex; align-items: center; justify-content: center;
        `;
        proBtn.addEventListener('mousedown', () => proBtn.style.transform = 'scale(0.95)');
        proBtn.addEventListener('mouseup', () => proBtn.style.transform = 'scale(1)');
        proBtn.addEventListener('mouseenter', () => proBtn.style.backgroundColor = '#b3261e');
        proBtn.addEventListener('mouseleave', () => proBtn.style.backgroundColor = '#d93025');
        proBtn.addEventListener('click', switchModeToPro);

        container.appendChild(syncBtn);
        container.appendChild(proBtn);
        container.appendChild(progressContainer);
        container.appendChild(linkBtn);
        document.body.appendChild(container);
    }

    function updateProgressUI() {
        const syncBtn = document.getElementById('gemini-notion-sync-btn');
        const progressContainer = document.getElementById('gemini-sync-progress-container');
        const progressText = document.getElementById('gemini-sync-progress-text');
        const circle = document.getElementById('gemini-sync-progress-circle');

        if (isSyncing && totalSyncTurns > 0) {
            syncBtn.style.display = 'none';
            progressContainer.style.display = 'flex';
            const percent = Math.floor((currentSyncTurns / totalSyncTurns) * 100);
            progressText.innerText = `${percent}%`;
            const offset = 50.2 - (percent / 100) * 50.2;
            if (circle) circle.style.strokeDashoffset = offset;
        } else {
            syncBtn.style.display = 'flex';
            progressContainer.style.display = 'none';
        }
    }

    function showToast(message, isError = false, duration = 3000) {
        const toast = document.createElement('div');
        toast.innerText = message;
        toast.style.cssText = `
            position: fixed; top: 80px; right: 20px; z-index: 10000;
            background: ${isError ? '#d93025' : '#1a73e8'}; color: white;
            padding: 10px 20px; border-radius: 8px; font-family: sans-serif; font-size: 14px;
            box-shadow: 0 2px 10px rgba(0,0,0,0.2); opacity: 0; transition: opacity 0.3s; pointer-events: none;
        `;
        document.body.appendChild(toast);
        setTimeout(() => toast.style.opacity = '1', 10);
        setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => toast.remove(), 300); }, duration);
    }

    // ==========================================
    // 📓 DOMからMarkdownへの逆変換エンジン
    // ==========================================
    function domToMarkdown(element, indentLevel = 0) {
        if (element.nodeType === Node.TEXT_NODE) return element.textContent;
        if (element.nodeType !== Node.ELEMENT_NODE) return '';

        const tag = element.tagName.toUpperCase();

        if (tag === 'BUTTON' || tag === 'MAT-ICON' || tag === 'IMG' || tag === 'SVG' || element.classList.contains('conversation-actions-container')) return '';

        if (tag === 'PRE') {
            const codeEl = element.querySelector('code');
            const codeText = codeEl ? codeEl.textContent : element.textContent;
            return `\n\`\`\`text\n${codeText}\n\`\`\`\n\n`;
        }

        if (tag === 'TABLE') {
            let mdTable = '\n';
            const rows = element.querySelectorAll('tr');
            rows.forEach((row, index) => {
                let mdRow = '|';
                const cells = row.querySelectorAll('th, td');
                cells.forEach(cell => {
                    const cellClone = cell.cloneNode(true);
                    cellClone.querySelectorAll('br').forEach(br => br.replaceWith(' <br> '));
                    const cellText = cellClone.textContent.replace(/\n/g, ' ').replace(/\|/g, '\\|').trim();
                    mdRow += ` ${cellText} |`;
                });
                mdTable += mdRow + '\n';
                if (index === 0) {
                    let sep = '|';
                    cells.forEach(() => { sep += ' --- |'; });
                    mdTable += sep + '\n';
                }
            });
            return mdTable + '\n';
        }

        if (tag === 'LI') {
            let depth = -1;
            let curr = element.parentElement;
            let isOrdered = false;
            while (curr && curr.id !== 'notion-sync-sandbox') {
                if (curr.tagName === 'UL' || curr.tagName === 'OL') {
                    depth++;
                    if (depth === 0) isOrdered = curr.tagName === 'OL';
                }
                curr = curr.parentElement;
            }
            depth = Math.max(0, depth);
            const indent = '  '.repeat(depth);
            const prefix = isOrdered ? '1. ' : '- ';

            let innerMD = '';
            for (const child of element.childNodes) innerMD += domToMarkdown(child, indentLevel);
            const cleanInner = innerMD.replace(/^\n+/, '').replace(/\n+$/, '');
            return `\n${indent}${prefix}${cleanInner}\n`;
        }

        let innerMD = '';
        for (const child of element.childNodes) innerMD += domToMarkdown(child, indentLevel);

        switch (tag) {
            case 'H1': return `\n# ${innerMD.trim()}\n\n`;
            case 'H2': return `\n## ${innerMD.trim()}\n\n`;
            case 'H3': return `\n### ${innerMD.trim()}\n\n`;
            case 'H4': return `\n#### ${innerMD.trim()}\n\n`;
            case 'H5': return `\n##### ${innerMD.trim()}\n\n`;
            case 'H6': return `\n###### ${innerMD.trim()}\n\n`;
            case 'P': return element.closest('li') ? `${innerMD.trim()}` : `${innerMD.trim()}\n\n`;
            case 'UL':
            case 'OL': return `\n${innerMD}\n`;
            case 'STRONG': case 'B': return `**${innerMD}**`;
            case 'EM': case 'I': return `*${innerMD}*`;
            case 'S': case 'DEL': return `~~${innerMD}~~`;
            case 'CODE': return `\`${innerMD}\``;
            case 'A': return `[${innerMD.trim()}](${element.getAttribute('href') || ''})`;
            case 'BLOCKQUOTE': return `\n> ${innerMD.trim().replace(/\n/g, '\n> ')}\n\n`;
            case 'BR': return '\n';
            case 'HR': return '\n---\n\n';
            default: return innerMD;
        }
    }

    // 従来の画面の要素を優先し、なければ新しい画面の要素を返す
    function getChatTurns() {
        const legacyTurns = document.querySelectorAll(LEGACY_TURN_SELECTOR);
        return legacyTurns.length > 0 ? legacyTurns : document.querySelectorAll(NEW_TURN_SELECTOR);
    }

    function getTurnRole(turnEl) {
        return turnEl.matches('user-query, [data-test-id="user-query"]') ? 'user' : 'model';
    }

    function getChatTitle(firstTurnText) {
        const titleEl = document.querySelector('.conversation-title-column');
        if (titleEl) return titleEl.textContent.trim();

        // 新しい画面には会話タイトルの要素がないため、「会話名 - Google Gemini」形式のページ題名から取り出す
        if (!document.querySelector(LEGACY_TURN_SELECTOR)) {
            const match = document.title.replace(/[\u200e\u200f]/g, '').match(/^(.+?)\s+[-–—|]\s+(?:Google )?Gemini$/);
            if (match) return match[1].trim();
        }
        return firstTurnText.slice(0, 30) + "...";
    }

    function extractTurnText(turnEl, role) {
        let sandbox = document.getElementById('notion-sync-sandbox');
        if (!sandbox) {
            sandbox = document.createElement('div');
            sandbox.id = 'notion-sync-sandbox';
            sandbox.style.cssText = 'position: fixed; top: -9999px; left: -9999px; opacity: 0; pointer-events: none;';
            document.body.appendChild(sandbox);
        }
        sandbox.replaceChildren();

        const isLegacyTurn = turnEl.matches(LEGACY_TURN_SELECTOR);
        const clone = turnEl.cloneNode(true);
        sandbox.appendChild(clone);

        clone.querySelectorAll('button, mat-icon, .conversation-actions-container, .extension-icon').forEach(el => el.remove());

        // 新しい画面では、リストの番号や操作欄が本文と同じ文字として入っているため削除
        if (!isLegacyTurn) {
            clone.querySelectorAll('[data-hide-from-message-actions], [data-testid="user-turn-actions"], [data-testid="chat-response-action-bar"]').forEach(el => el.remove());
        }

        // 画面読み上げ用の非表示見出しを削除（文言は変わることがあるため、1px以下に隠されているかでも判定）
        if (isLegacyTurn && role === 'user') {
            clone.querySelectorAll('h1, h2, h3, h4, h5, h6, .visually-hidden, .cdk-visually-hidden').forEach(el => {
                const isLabel = /あなたのプロンプト|あなたが送信したメッセージ|Your prompt/.test(el.textContent);
                const isHidden = el.classList.contains('visually-hidden') || el.getBoundingClientRect().width <= 1;
                if (isLabel || isHidden) el.remove();
            });
        }

        const contentEl = isLegacyTurn
            ? clone.querySelector('.message-content') || clone.querySelector('.markdown') || clone
            : clone.querySelector('[data-testid="user-prompt-content"], [data-model-response-turn-id]') || clone;
        let mdText = domToMarkdown(contentEl);

        sandbox.replaceChildren();
        mdText = mdText.replace(/\n{3,}/g, '\n\n').trim();

        if (isLegacyTurn && role === 'user') {
            // 万が一残っていた場合のテキストプレフィックス削除
            mdText = mdText.replace(/^(#+\s*)?(あなたのプロンプト|Your prompt)\s*/i, '').trim();
        }

        return mdText;
    }

    // ==========================================
    // 🌐 Notion API 連携・ブロック構築エンジン
    // ==========================================

    // 長文テキストから装飾を維持したまま、安全なRichText配列を生成
    function parseRichTextChunk(text) {
        if (!text) return [{ type: "text", text: { content: " " } }];
        const parts = text.split(/(\*\*.*?\*\*|`.*?`|~~.*?~~|\[.*?\]\(.*?\))/g);
        const richTextArray = [];

        parts.forEach(part => {
            if (!part) return;
            if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
                richTextArray.push({ type: "text", text: { content: part.slice(2, -2) }, annotations: { bold: true } });
            } else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
                richTextArray.push({ type: "text", text: { content: part.slice(1, -1) }, annotations: { code: true } });
            } else if (part.startsWith('~~') && part.endsWith('~~') && part.length > 4) {
                richTextArray.push({ type: "text", text: { content: part.slice(2, -2) }, annotations: { strikethrough: true } });
            } else if (part.match(/^\[(.*?)\]\((.*?)\)$/)) {
                const match = part.match(/^\[(.*?)\]\((.*?)\)$/);
                let content = match[1] || "link";
                let url = match[2];
                if (!url.startsWith('http')) url = 'https://gemini.google.com' + (url.startsWith('/') ? '' : '/') + url;
                richTextArray.push({ type: "text", text: { content: content, link: { url: url.slice(0, 1000) } } });
            } else {
                richTextArray.push({ type: "text", text: { content: part } });
            }
        });

        // NotionAPIの配列上限(100)対策
        if (richTextArray.length > 100) return richTextArray.slice(0, 99);
        return richTextArray.length > 0 ? richTextArray : [{ type: "text", text: { content: " " } }];
    }

    // 巨大なコードブロックを2000文字ごとに分割し、複数のコードブロックとして出力
    function createCodeBlocks(content) {
        const blocks = [];
        const MAX_LEN = 2000;
        let str = content.trimEnd() || " ";

        while (str.length > 0) {
            let chunk = str.slice(0, MAX_LEN);
            // サロゲートペア（絵文字等）分断防止
            if (chunk.length === MAX_LEN && /[\uD800-\uDBFF]$/.test(chunk)) chunk = chunk.slice(0, -1);

            blocks.push({
                object: 'block', type: 'code',
                code: { rich_text: [{ type: 'text', text: { content: chunk } }], language: 'plain text' }
            });
            str = str.slice(chunk.length);
        }
        return blocks;
    }

    function convertMarkdownToNotionBlocks(text) {
        const blocks = [];
        const lines = text.split('\n');

        let inCodeBlock = false; let codeContent = '';
        let currentParagraph = ''; let inTable = false; let tableContent = '';
        let listStack = [];

        // 巨大なテキストも2000文字ごとのParagraphブロックに自動分割
        const flushParagraph = () => {
            if (currentParagraph.trim()) {
                const MAX_LEN = 2000;
                let textToProcess = currentParagraph;
                while (textToProcess.length > 0) {
                    let chunk = textToProcess.slice(0, MAX_LEN);
                    if (chunk.length === MAX_LEN && /[\uD800-\uDBFF]$/.test(chunk)) chunk = chunk.slice(0, -1);
                    blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: parseRichTextChunk(chunk) } });
                    textToProcess = textToProcess.slice(chunk.length);
                }
            }
            currentParagraph = '';
        };

        const flushTable = () => {
            if (tableContent.trim()) {
                const tableRows = [];
                let tableWidth = 0;
                const tblLines = tableContent.trim().split('\n');

                tblLines.forEach((line) => {
                    if (line.match(/^\|?[\s:-]+\|/)) return;
                    const rawCells = line.split(/(?<!\\)\|/).map(c => c.trim());
                    if (rawCells.length > 0 && rawCells[0] === '') rawCells.shift();
                    if (rawCells.length > 0 && rawCells[rawCells.length - 1] === '') rawCells.pop();

                    if (rawCells.length > tableWidth) tableWidth = rawCells.length;

                    if (rawCells.length > 0) {
                        const notionCells = rawCells.map(cell => {
                            let cleanText = cell.replace(/\\\|/g, '|').replace(/<br\s*\/?>/gi, '\n');
                            // 2000文字を安全にスライス
                            if (cleanText.length > 2000) cleanText = cleanText.slice(0, 1999);
                            return parseRichTextChunk(cleanText);
                        });
                        tableRows.push({ type: 'table_row', table_row: { cells: notionCells } });
                    }
                });

                if (tableRows.length > 0 && tableWidth > 0) {
                    tableRows.forEach(row => {
                        while (row.table_row.cells.length < tableWidth) {
                            row.table_row.cells.push([{ type: 'text', text: { content: " " } }]);
                        }
                    });
                    blocks.push({
                        object: 'block', type: 'table',
                        table: { table_width: tableWidth, has_column_header: true, has_row_header: false, children: tableRows }
                    });
                }
            }
            tableContent = '';
            inTable = false;
        };

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trim();

            if (trimmed.startsWith('```')) {
                if (inTable) flushTable();
                flushParagraph();
                listStack = [];
                if (inCodeBlock) {
                    blocks.push(...createCodeBlocks(codeContent));
                    inCodeBlock = false; codeContent = '';
                } else {
                    inCodeBlock = true;
                }
                continue;
            }
            if (inCodeBlock) { codeContent += line + '\n'; continue; }

            if (trimmed.startsWith('|') && trimmed.includes('|')) {
                flushParagraph();
                listStack = [];
                inTable = true;
                tableContent += line + '\n';
                continue;
            } else if (inTable) { flushTable(); }

            if (trimmed.startsWith('# ') || trimmed.startsWith('## ') || trimmed.startsWith('### ')) {
                flushParagraph();
                listStack = [];
                let headerText = trimmed.replace(/^#+\s/, '');
                if (headerText.length > 2000) headerText = headerText.slice(0, 1999);

                if (trimmed.startsWith('### ')) blocks.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: parseRichTextChunk(headerText) } });
                else if (trimmed.startsWith('## ')) blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: parseRichTextChunk(headerText) } });
                else if (trimmed.startsWith('# ')) blocks.push({ object: 'block', type: 'heading_1', heading_1: { rich_text: parseRichTextChunk(headerText) } });
                continue;
            }

            const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)/);
            if (listMatch) {
                flushParagraph();
                const indentSpaces = listMatch[1].length;
                const bulletStr = listMatch[2];
                let contentStr = listMatch[3];
                if (contentStr.length > 2000) contentStr = contentStr.slice(0, 1999);

                const isNumbered = /\d+\./.test(bulletStr);
                const type = isNumbered ? 'numbered_list_item' : 'bulleted_list_item';
                const level = Math.floor(indentSpaces / 2);

                const block = {
                    object: 'block', type: type,
                    [type]: { rich_text: parseRichTextChunk(contentStr) }
                };

                if (level === 0 || listStack.length === 0) {
                    blocks.push(block);
                    listStack = [{ level: level, block: block }];
                } else {
                    while (listStack.length > 0 && listStack[listStack.length - 1].level >= level) listStack.pop();
                    if (listStack.length > 0) {
                        const parent = listStack[listStack.length - 1].block;
                        const parentType = parent.type;
                        if (!parent[parentType].children) parent[parentType].children = [];
                        parent[parentType].children.push(block);
                        listStack.push({ level: level, block: block });
                    } else {
                        blocks.push(block);
                        listStack = [{ level: level, block: block }];
                    }
                }
                continue;
            }

            if (trimmed.startsWith('> ')) {
                flushParagraph();
                listStack = [];
                let quoteText = trimmed.replace(/^>\s/, '');
                if (quoteText.length > 2000) quoteText = quoteText.slice(0, 1999);
                blocks.push({ object: 'block', type: 'quote', quote: { rich_text: parseRichTextChunk(quoteText) } });
                continue;
            }

            if (trimmed === '') { flushParagraph(); }
            else {
                listStack = [];
                currentParagraph += (currentParagraph ? '\n' : '') + line;
            }
        }

        flushParagraph();
        flushTable();
        if (inCodeBlock && codeContent) blocks.push(...createCodeBlocks(codeContent));

        return blocks;
    }

    // ★新規追加: 巨大なブロック配列をトグルのマトリョーシカに階層化する関数
    function groupBlocksIntoToggles(blocks) {
        const BLOCKS_PER_TOGGLE = 50; // 50ブロックごとにトグルに格納
        const TOGGLES_PER_GROUP = 10; // 10トグルごとに親トグルに格納

        if (blocks.length <= BLOCKS_PER_TOGGLE) return blocks;

        // Level 1 (ベースとなるトグル群の生成)
        let currentLevelBlocks = [];
        for (let i = 0; i < blocks.length; i += BLOCKS_PER_TOGGLE) {
            const chunk = blocks.slice(i, i + BLOCKS_PER_TOGGLE);
            currentLevelBlocks.push({
                object: 'block', type: 'toggle',
                toggle: {
                    rich_text: [{ type: 'text', text: { content: `📄 分割データ: ${i + 1} ～ ${i + chunk.length} ブロック` } }],
                    children: chunk
                }
            });
        }

        // Level 2以降 (10個ごとに上位層へ再帰的にパッキング)
        let level = 2;
        while (currentLevelBlocks.length > TOGGLES_PER_GROUP) {
            let nextLevelBlocks = [];
            for (let i = 0; i < currentLevelBlocks.length; i += TOGGLES_PER_GROUP) {
                const chunk = currentLevelBlocks.slice(i, i + TOGGLES_PER_GROUP);
                nextLevelBlocks.push({
                    object: 'block', type: 'toggle',
                    toggle: {
                        rich_text: [{ type: 'text', text: { content: `📁 階層 Level ${level} (グループ ${Math.floor(i / TOGGLES_PER_GROUP) + 1})` } }],
                        children: chunk
                    }
                });
            }
            currentLevelBlocks = nextLevelBlocks;
            level++;
        }

        return currentLevelBlocks;
    }

    // ==========================================
    // 📡 通信処理
    // ==========================================
    async function fetchNotionAPI(url, method, data, retries = 10) {
        const notionToken = GM_getValue(STORAGE_NOTION_TOKEN, '');
        return new Promise((resolve, reject) => {
            const attempt = (currentRetry) => {
                GM_xmlhttpRequest({
                    method: method, url: String(url), fetch: true, anonymous: true,
                    headers: { "Authorization": `Bearer ${notionToken}`, "Content-Type": "application/json", "Notion-Version": "2022-06-28" },
                    data: JSON.stringify(data),
                    onload: res => {
                        if ((res.status === 429 || res.status === 504 || res.status === 502) && currentRetry > 0) {
                            const delay = res.status >= 500 ? 10000 : 2000;
                            console.warn(`⚠️ Notion API ${res.status} Error. Retrying in ${delay / 1000}s... (${currentRetry} retries left)`);
                            setTimeout(() => attempt(currentRetry - 1), delay);
                        } else if (res.status >= 200 && res.status < 300) {
                            resolve(JSON.parse(res.responseText));
                        } else {
                            console.error(`🚨 Notion API Error ${res.status}:`, res.responseText);
                            const error = new Error(`API Error: ${res.status}`);
                            error.status = res.status;
                            reject(error);
                        }
                    },
                    onerror: () => {
                        if (currentRetry > 0) {
                            console.warn(`⚠️ Network Error. Retrying in 2s... (${currentRetry} retries left)`);
                            setTimeout(() => attempt(currentRetry - 1), 2000);
                        } else {
                            reject(new Error("Network Error"));
                        }
                    }
                });
            };
            attempt(retries);
        });
    }

    // ペイロード肥大化を防ぐため、親を作ってから子を再帰的に送信する鉄壁の関数
    async function appendBlocksRecursively(parentId, blocks) {
        if (!blocks || blocks.length === 0) return;
        const chunkSize = 95; // Notionの上限100以下

        for (let i = 0; i < blocks.length; i += chunkSize) {
            const chunk = blocks.slice(i, i + chunkSize);
            const childrenMap = new Map();

            const flatChunk = chunk.map((block, index) => {
                const blockType = block.type;
                const clonedBlock = JSON.parse(JSON.stringify(block));

                if (clonedBlock[blockType] && clonedBlock[blockType].children && clonedBlock[blockType].children.length > 0) {
                    if (blockType === 'table') {
                        if (clonedBlock.table.children.length > 95) {
                            childrenMap.set(index, clonedBlock.table.children.slice(95));
                            clonedBlock.table.children = clonedBlock.table.children.slice(0, 95);
                        }
                    } else {
                        // テーブル以外の深いネスト（トグルやリスト等）は全て取り除いてAPIに投げる
                        childrenMap.set(index, clonedBlock[blockType].children);
                        delete clonedBlock[blockType].children;
                    }
                }
                return clonedBlock;
            });

            // 親枠だけを先に作成
            const res = await fetchNotionAPI(ENDPOINT_BLOCKS + parentId + "/children", "PATCH", { children: flatChunk });

            // 生成された親のIDに対して、剥がした子要素を再帰的に追加
            if (res && res.results) {
                for (const [index, childrenBlocks] of childrenMap.entries()) {
                    if (res.results[index]) {
                        await appendBlocksRecursively(res.results[index].id, childrenBlocks);
                    }
                }
            }
        }
    }

    function getChatScrollContainer() {
        const chatTurn = getChatTurns()[0];
        if (!chatTurn) return null;

        let curr = chatTurn.parentElement;
        while (curr && curr !== document.body) {
            const style = window.getComputedStyle(curr);
            const overflowY = style.overflowY;
            if (overflowY === 'auto' || overflowY === 'scroll' || curr.tagName.toLowerCase() === 'infinite-scroller') {
                if (!curr.closest('bard-sidenav, .sidenav-with-history-container, .my-stuff-side-nav')) return curr;
            }
            curr = curr.parentElement;
        }
        return document.documentElement;
    }

    // ==========================================
    // 🔄 全体同期ロジック
    // ==========================================
    async function syncEntireChat() {
        if (isSyncing) return;
        if (!ensureNotionSettings()) return;

        const linkBtn = document.getElementById('gemini-notion-link-btn');
        if (linkBtn) linkBtn.style.display = 'none';
        currentNotionPageId = '';
        currentNotionPageUrl = '';

        const scrollContainer = getChatScrollContainer();

        if (!scrollContainer) {
            showToast("チャット領域が見つかりません。チャットが存在するか確認してください。", true);
            return;
        }

        isSyncing = true;
        updateProgressUI();

        showToast("過去の履歴を展開しています。タブを閉じないでください...");

        let lastHeight = scrollContainer.scrollHeight;
        let stuckCount = 0;

        while (true) {
            scrollContainer.scrollTop = 0;
            await new Promise(r => setTimeout(r, 1500));
            if (scrollContainer.scrollHeight === lastHeight) {
                stuckCount++;
                if (stuckCount >= 2) break;
            } else {
                stuckCount = 0;
                lastHeight = scrollContainer.scrollHeight;
            }
        }

        let extractedTurns = [];
        let seenContent = new Set();

        scrollContainer.scrollTop = 0;
        let currentScroll = scrollContainer.scrollTop;
        stuckCount = 0;

        while (true) {
            const turns = getChatTurns();
            const countInView = new Map();

            turns.forEach(turn => {
                const role = getTurnRole(turn);
                const text = extractTurnText(turn, role);
                if (!text) return;

                // 同じ文面の発言も別々に保存するため、「画面内で何件目か」を含めて重複を判定する
                const content = `${role}:${text}`;
                const count = (countInView.get(content) || 0) + 1;
                countInView.set(content, count);

                const contentKey = `${count}:${content}`;
                if (!seenContent.has(contentKey)) {
                    seenContent.add(contentKey);
                    extractedTurns.push({ role, text });
                }
            });

            const scrollAmount = scrollContainer.clientHeight > 0 ? scrollContainer.clientHeight * 2.0 : 1600;
            scrollContainer.scrollTop += scrollAmount;

            await new Promise(r => setTimeout(r, 600));

            if (Math.abs(scrollContainer.scrollTop - currentScroll) < 5) {
                stuckCount++;
                if (stuckCount >= 3) break;
            } else {
                stuckCount = 0;
            }
            currentScroll = scrollContainer.scrollTop;
        }

        if (extractedTurns.length === 0) {
            showToast("同期する履歴が見つかりませんでした", true);
            isSyncing = false;
            updateProgressUI();
            return;
        }

        totalSyncTurns = extractedTurns.length;
        currentSyncTurns = 0;
        updateProgressUI();

        showToast(`${totalSyncTurns} 件のやり取りの送信を開始します...`);

        let isPageCreated = false;
        try {
            const chatTitle = getChatTitle(extractedTurns[0].text);

            const pagePayload = {
                parent: { database_id: GM_getValue(STORAGE_NOTION_DATABASE, '') },
                properties: { "title": { title: [{ text: { content: chatTitle || "Gemini Chat" } }] } }
            };
            const pageRes = await fetchNotionAPI(ENDPOINT_PAGES, "POST", pagePayload);
            isPageCreated = true;
            currentNotionPageId = String(pageRes.id).trim();
            currentNotionPageUrl = pageRes.url || `https://www.notion.so/${currentNotionPageId.replace(/-/g, '')}`;

            if (linkBtn) linkBtn.style.display = 'flex';

            for (const turn of extractedTurns) {
                const toggleBlock = {
                    object: "block",
                    type: "toggle",
                    toggle: {
                        rich_text: [{ type: "text", text: { content: turn.role === 'user' ? '👤 あなた' : '🤖 AI' } }],
                        color: turn.role === 'user' ? 'blue_background' : 'gray_background',
                    }
                };

                const toggleRes = await fetchNotionAPI(ENDPOINT_BLOCKS + currentNotionPageId + "/children", "PATCH", { children: [toggleBlock] });
                const toggleId = toggleRes.results[0].id;

                let childrenBlocks = convertMarkdownToNotionBlocks(turn.text);

                // ★ 新実装: 巨大なブロック群をトグルの階層（マトリョーシカ）にパッキングする
                childrenBlocks = groupBlocksIntoToggles(childrenBlocks);

                await appendBlocksRecursively(toggleId, childrenBlocks);

                currentSyncTurns++;
                updateProgressUI();
            }
            showToast("✅ 全ての同期が完了しました！");
        } catch (e) {
            console.error(e);
            if (e.status === 401 || e.status === 403) {
                showToast("🚨 Notion APIキーが無効か、権限が足りません。Tampermonkey メニューの「Notion APIキーを設定／変更」から設定し直してください。", true, 10000);
            } else if (!isPageCreated && e.status === 404) {
                showToast("🚨 保存先のデータベースが見つかりません。データベースIDと、インテグレーションがデータベースに接続されているかを確認してください。", true, 10000);
            } else {
                showToast("🚨 同期中にエラーが発生しました。コンソールを確認してください。", true);
            }
        }

        isSyncing = false;
        updateProgressUI();
    }

    async function switchModeToPro() {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

        const clickEl = (selector) => {
            const el = document.querySelector(selector);
            if (el) { el.click(); return true; }
            return false;
        };

        const clickElByText = (selector, text) => {
            const elements = document.querySelectorAll(selector);
            for (const el of elements) {
                if (el.textContent.includes(text)) {
                    el.click(); return true;
                }
            }
            return false;
        };

        const menuBtnSelector = 'button[data-test-id="bard-mode-menu-button"]';

        showToast("Proモード（拡張思考）に切り替えています...");

        if (!clickEl(menuBtnSelector)) {
            showToast("モデル選択メニューが見つかりません", true);
            return;
        }
        await wait(400);

        const clicked = clickElByText('gem-menu-item', '強化版思考モード');
        if (!clicked) {
            showToast("「強化版思考モード」が見つかりませんでした", true);
        }
        await wait(400);

        showToast("切り替えが完了しました！");
    }

    let lastUrl = location.href;
    new MutationObserver(() => {
        const url = location.href;
        if (url !== lastUrl) {
            lastUrl = url;
            const linkBtn = document.getElementById('gemini-notion-link-btn');
            if (linkBtn) linkBtn.style.display = 'none';
            currentNotionPageId = '';
            currentNotionPageUrl = '';
            totalSyncTurns = 0;
            currentSyncTurns = 0;
            isSyncing = false;
            updateProgressUI();
        }
    }).observe(document, { subtree: true, childList: true });

    registerSettingsMenu();
    window.addEventListener('load', () => { setTimeout(initUI, 2000); });

})();