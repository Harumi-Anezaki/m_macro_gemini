// ==UserScript==
// @name         m_macro_gemini
// @namespace    http://tampermonkey.net/
// @version      6.4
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
    // 会話ごとの保存先ページと保存済みの発言の記録（この後ろに会話IDを付ける）
    const STORAGE_SAVED_CHAT_PREFIX = 'notion_saved_chat_';

    const API_BASE = "https://api.notion.com/v1";
    const ENDPOINT_PAGES = API_BASE + "/pages";
    const ENDPOINT_BLOCKS = API_BASE + "/blocks/";

    // Gemini はアカウントによって、従来の画面と新しい画面のどちらかを配信する
    const LEGACY_TURN_SELECTOR = 'user-query, model-response';
    const NEW_TURN_SELECTOR = '[data-test-id="user-query"], [data-test-id="model-response"]';

    // モデル選択メニューに表示される名前（表示言語が日本語の場合）
    const MODEL_NAME = 'Neon';
    const THINKING_MENU_NAME = '思考レベル';
    const THINKING_LEVEL_NAME = '高';
    const MENU_ITEM_SELECTOR = 'gem-menu-item, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';

    let isSyncing = false;
    let isSwitchingModel = false;
    let totalSyncTurns = 0;
    let currentSyncTurns = 0;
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
    // 🗂️ 保存済みの会話の記録 (Tampermonkey ストレージ)
    // ==========================================
    // URLに会話IDがない画面では空文字を返す（記録を使わず、毎回新しいページに保存する）
    function getConversationId() {
        const match = location.pathname.match(/\/(?:app|gem\/[^/]+)\/([^/]+)/);
        return match ? match[1] : '';
    }

    function storeSavedChat(conversationId, savedChat) {
        if (conversationId) GM_setValue(STORAGE_SAVED_CHAT_PREFIX + conversationId, savedChat);
    }

    // 追記できる保存先があれば記録を返す。ページが削除済みの場合や、保存先のデータベースを変えた場合は null を返す
    async function findSavedChat(conversationId) {
        const savedChat = conversationId ? GM_getValue(STORAGE_SAVED_CHAT_PREFIX + conversationId, null) : null;
        if (!savedChat || savedChat.databaseId !== GM_getValue(STORAGE_NOTION_DATABASE, '')) return null;
        try {
            const page = await fetchNotionAPI(ENDPOINT_PAGES + "/" + savedChat.pageId, "GET");
            return page.archived || page.in_trash ? null : savedChat;
        } catch (e) {
            if (e.status === 404) return null;
            throw e;
        }
    }

    // 発言を見分けるための短い値を作る。本文そのものは記録に残さない。同じ文面の発言は「会話内で何件目か」で区別する
    async function getTurnKeys(turns) {
        const countByHash = new Map();
        const turnKeys = [];
        for (const { role, text } of turns) {
            const source = new TextEncoder().encode(`${role}:${text.replace(/\s+/g, '')}`);
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', source));
            const hash = Array.from(digest.slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
            const count = (countByHash.get(hash) || 0) + 1;
            countByHash.set(hash, count);
            turnKeys.push(`${hash}:${count}`);
        }
        return turnKeys;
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
        syncBtn.title = '上まで自動スクロールして全履歴を読み取り、未保存の発言をNotionに保存します';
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
        proBtn.innerText = `${MODEL_NAME} ${THINKING_LEVEL_NAME}`;
        proBtn.title = `モデルを ${MODEL_NAME}、思考レベルを「${THINKING_LEVEL_NAME}」に切り替えます`;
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
        proBtn.addEventListener('click', switchToNeonHigh);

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
        currentNotionPageUrl = '';

        const scrollContainer = getChatScrollContainer();

        if (!scrollContainer) {
            showToast("チャット領域が見つかりません。チャットが存在するか確認してください。", true);
            return;
        }

        // 読み取り中に別の会話へ移ると、その会話の発言が混ざるため、開始時の会話を覚えておく
        const conversationId = getConversationId();
        const startPath = location.pathname;
        const hasLeftChat = () => location.pathname !== startPath;
        const stopByLeaving = () => {
            showToast("別の会話に移動したため、保存を中止しました", true);
            isSyncing = false;
            updateProgressUI();
        };

        isSyncing = true;
        totalSyncTurns = 0;
        currentSyncTurns = 0;
        updateProgressUI();

        showToast("過去の履歴を展開しています。タブを閉じないでください...");

        let lastHeight = scrollContainer.scrollHeight;
        let stuckCount = 0;

        while (true) {
            scrollContainer.scrollTop = 0;
            await new Promise(r => setTimeout(r, 1500));
            if (hasLeftChat()) { stopByLeaving(); return; }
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
            if (hasLeftChat()) { stopByLeaving(); return; }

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

        const chatTitle = getChatTitle(extractedTurns[0].text);

        let isPageReady = false;
        try {
            const turnKeys = await getTurnKeys(extractedTurns);
            let savedChat = await findSavedChat(conversationId);
            const isAppending = Boolean(savedChat);

            // 保存済みの発言のうち最も後ろにあるものを探し、その次から追記する
            let startIndex = 0;
            let changedCount = 0;
            if (isAppending) {
                const savedKeys = new Set(savedChat.turnKeys);
                startIndex = turnKeys.length;
                while (startIndex > 0 && !savedKeys.has(turnKeys[startIndex - 1])) startIndex--;

                // 保存後に内容が変わった途中の発言は追記しない。同じ通知を繰り返さないよう、確認済みとして記録する
                const changedKeys = turnKeys.slice(0, startIndex).filter(key => !savedKeys.has(key));
                changedCount = changedKeys.length;
                savedChat.turnKeys.push(...changedKeys);
            } else {
                const databaseId = GM_getValue(STORAGE_NOTION_DATABASE, '');
                const pagePayload = {
                    parent: { database_id: databaseId },
                    properties: { "title": { title: [{ text: { content: chatTitle || "Gemini Chat" } }] } }
                };
                const pageRes = await fetchNotionAPI(ENDPOINT_PAGES, "POST", pagePayload);
                const pageId = String(pageRes.id).trim();
                savedChat = {
                    databaseId: databaseId,
                    pageId: pageId,
                    pageUrl: pageRes.url || `https://www.notion.so/${pageId.replace(/-/g, '')}`,
                    turnKeys: []
                };
            }
            storeSavedChat(conversationId, savedChat);
            isPageReady = true;

            if (linkBtn && !hasLeftChat()) {
                currentNotionPageUrl = savedChat.pageUrl;
                linkBtn.style.display = 'flex';
            }

            totalSyncTurns = extractedTurns.length - startIndex;
            updateProgressUI();
            if (totalSyncTurns > 0) {
                showToast(isAppending
                    ? `保存済みのページに ${totalSyncTurns} 件のやり取りを追記します...`
                    : `${totalSyncTurns} 件のやり取りの送信を開始します...`);
            }

            for (let i = startIndex; i < extractedTurns.length; i++) {
                const turn = extractedTurns[i];
                const toggleBlock = {
                    object: "block",
                    type: "toggle",
                    toggle: {
                        rich_text: [{ type: "text", text: { content: turn.role === 'user' ? '👤 あなた' : '🤖 AI' } }],
                        color: turn.role === 'user' ? 'blue_background' : 'gray_background',
                    }
                };

                const toggleRes = await fetchNotionAPI(ENDPOINT_BLOCKS + savedChat.pageId + "/children", "PATCH", { children: [toggleBlock] });
                const toggleId = toggleRes.results[0].id;

                let childrenBlocks = convertMarkdownToNotionBlocks(turn.text);

                // ★ 新実装: 巨大なブロック群をトグルの階層（マトリョーシカ）にパッキングする
                childrenBlocks = groupBlocksIntoToggles(childrenBlocks);

                await appendBlocksRecursively(toggleId, childrenBlocks);

                // 途中で失敗しても次回は続きから追記できるよう、1件ごとに記録する
                savedChat.turnKeys.push(turnKeys[i]);
                storeSavedChat(conversationId, savedChat);

                currentSyncTurns++;
                updateProgressUI();
            }

            const doneMessage = totalSyncTurns > 0 ? "✅ 全ての同期が完了しました！" : "✅ 新しい発言はありません。保存済みのページは最新です。";
            if (changedCount > 0) {
                showToast(`${doneMessage}\n途中の ${changedCount} 件は前回の保存後に内容が変わっていますが、追記していません。`, false, 10000);
            } else {
                showToast(doneMessage);
            }
        } catch (e) {
            console.error(e);
            if (e.status === 401 || e.status === 403) {
                showToast("🚨 Notion APIキーが無効か、権限が足りません。Tampermonkey メニューの「Notion APIキーを設定／変更」から設定し直してください。", true, 10000);
            } else if (!isPageReady && e.status === 404) {
                showToast("🚨 保存先のデータベースが見つかりません。データベースIDと、インテグレーションがデータベースに接続されているかを確認してください。", true, 10000);
            } else {
                showToast("🚨 同期中にエラーが発生しました。コンソールを確認してください。", true);
            }
        }

        isSyncing = false;
        updateProgressUI();
    }

    // ==========================================
    // 🧠 モデルと思考レベルの切り替え
    // ==========================================
    async function waitFor(find, timeout = 3000) {
        const deadline = Date.now() + timeout;
        while (true) {
            const result = find();
            if (result) return result;
            if (Date.now() >= deadline) return null;
            await new Promise(r => setTimeout(r, 100));
        }
    }

    // 要素内の文字を、表示のまとまり（テキストノード）ごとに分けて返す
    function getTextParts(element) {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const parts = [];
        while (walker.nextNode()) {
            const text = walker.currentNode.textContent.trim();
            // アイコンは文字として入っていることがあるため除く
            if (text && !walker.currentNode.parentElement.closest('mat-icon, [aria-hidden="true"]')) parts.push(text);
        }
        return parts;
    }

    function isVisible(element) {
        return element.getClientRects().length > 0;
    }

    function findModelMenuButton() {
        const legacyBtn = document.querySelector('button[data-test-id="bard-mode-menu-button"]');
        if (legacyBtn) return legacyBtn;

        // 専用の属性がない画面では、入力欄から外側へたどり、最初に見つかる文字付きのメニューボタンを使う
        const editors = Array.from(document.querySelectorAll('[contenteditable="true"], textarea'))
            .filter(el => isVisible(el) && !el.closest(`${LEGACY_TURN_SELECTOR}, ${NEW_TURN_SELECTOR}`));
        for (const editor of editors) {
            for (let area = editor.parentElement; area && area !== document.body; area = area.parentElement) {
                const buttons = Array.from(area.querySelectorAll('button[aria-haspopup]'))
                    .filter(el => isVisible(el) && getTextParts(el).length > 0);
                if (buttons.length > 0) return buttons.find(el => el.textContent.includes(MODEL_NAME)) || buttons[buttons.length - 1];
            }
        }
        return null;
    }

    // 「低」の説明文にも「高速」とあるため、部分一致ではなく、文字のまとまりが完全に一致する項目を探す
    function findMenuItem(name, excludedName = '') {
        return Array.from(document.querySelectorAll(MENU_ITEM_SELECTOR)).find(el => {
            const parts = getTextParts(el);
            return isVisible(el) && parts.includes(name) && !parts.includes(excludedName);
        });
    }

    async function switchToNeonHigh() {
        if (isSwitchingModel) return;
        isSwitchingModel = true;
        try {
            await selectModelAndThinkingLevel();
        } finally {
            isSwitchingModel = false;
        }
    }

    async function selectModelAndThinkingLevel() {
        const targetName = `${MODEL_NAME} ${THINKING_LEVEL_NAME}`;
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const isModelSelected = () => Boolean(findModelMenuButton()?.textContent.includes(MODEL_NAME));
        const isTargetSelected = () => isModelSelected() && findModelMenuButton().textContent.includes(THINKING_LEVEL_NAME);
        const closeMenu = () => {
            const menuBtn = findModelMenuButton();
            if (menuBtn && menuBtn.getAttribute('aria-expanded') === 'true') menuBtn.click();
        };
        // メニューが閉じていれば開き、指定した項目が表示されるまで待つ
        const openMenuAndFind = (name) => {
            if (!findMenuItem(name)) findModelMenuButton()?.click();
            return waitFor(() => findMenuItem(name));
        };
        const stopByMissing = (name) => {
            closeMenu();
            showToast(`「${name}」が見つかりませんでした`, true);
        };

        if (!findModelMenuButton()) {
            showToast("モデル選択メニューが見つかりません", true);
            return;
        }
        if (isTargetSelected()) {
            showToast(`すでに ${targetName} になっています`);
            return;
        }
        showToast(`${targetName} に切り替えています...`);

        if (!isModelSelected()) {
            const modelItem = await openMenuAndFind(MODEL_NAME);
            if (!modelItem) { stopByMissing(MODEL_NAME); return; }
            modelItem.click();
            // モデルを選ぶとメニューが閉じる場合があるため、閉じ終わるのを待つ
            await wait(400);
        }

        if (!isTargetSelected()) {
            const thinkingItem = await openMenuAndFind(THINKING_MENU_NAME);
            if (!thinkingItem) { stopByMissing(THINKING_MENU_NAME); return; }
            thinkingItem.click();

            // 「思考レベル」の項目にも現在のレベル名が表示されるため除外する
            const levelItem = await waitFor(() => findMenuItem(THINKING_LEVEL_NAME, THINKING_MENU_NAME));
            if (!levelItem) { stopByMissing(THINKING_LEVEL_NAME); return; }
            levelItem.click();
        }

        const isDone = await waitFor(isTargetSelected);
        closeMenu();
        if (isDone) {
            showToast(`${targetName} に切り替えました`);
        } else {
            showToast(`${targetName} に切り替わったか確認できませんでした。モデルの表示を確認してください。`, true);
        }
    }

    let lastUrl = location.href;
    new MutationObserver(() => {
        const url = location.href;
        if (url !== lastUrl) {
            lastUrl = url;
            const linkBtn = document.getElementById('gemini-notion-link-btn');
            if (linkBtn) linkBtn.style.display = 'none';
            currentNotionPageUrl = '';
            // 同期中は syncEntireChat が状態を管理する（ここで初期化すると、二重に実行できてしまう）
            if (!isSyncing) {
                totalSyncTurns = 0;
                currentSyncTurns = 0;
                updateProgressUI();
            }
        }
    }).observe(document, { subtree: true, childList: true });

    registerSettingsMenu();
    window.addEventListener('load', () => { setTimeout(initUI, 2000); });

})();