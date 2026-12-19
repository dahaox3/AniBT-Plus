// ==UserScript==
// @name         AniBT Plus｜追番与字幕组筛选
// @namespace    local.anibt.recent-updates
// @version      1.6.1
// @description  在 AniBT 封面查看近期更新和简繁字幕，一键打开中文字幕面板。免登录按字幕组筛选资源，支持关键词多选与批量复制磁力。
// @author       大好
// @homepageURL  https://github.com/dahaox3/AniBT-Plus
// @supportURL   https://github.com/dahaox3/AniBT-Plus/issues/new/choose
// @match        https://anibt.net/*
// @license MIT
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_setClipboard
// ==/UserScript==

(() => {
  'use strict';
  if (document.querySelector('style[data-anibt-recent-version="1.6.1"]')) return;
  if (document.querySelector('style[data-anibt-recent-version]')) {
    window.dispatchEvent(new Event('anibt-recent-updates:dispose'));
  }
  const HOUR = 3600000;
  const SHOW_HOURS = 24; // 红点出现条件：始终要求最近24小时内有资源。
  const NS = 'https://anibt.net/xmlns/rss/1.0/';
  const CACHE_KEY = 'anibt-recent-cache-v2'; // 新缓存包含字幕语言和文件大小。
  const MODE_KEY = 'anibt-recent-count-hours';
  const THREAD_KEY = 'anibt-recent-threads';
  const DEFAULT_THREADS = 4; // 也可以通过油猴菜单设置，1为单线程。
  const MAX_THREADS = 8;
  const PREVIEW_SCALE = 0.85; // 大面板内的原站资源预览缩放比例。
  const REQUEST_INTERVAL = 600; // 公开RSS回退间隔；正常情况通过原站最新资源列表批量查询。
  const GROUP_INTERVAL = 2300;
  const CARD_SELECTOR = '[data-slot="poster-card"], .anibt-poster-card';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  let hours = Number(GM_getValue(MODE_KEY, 24)) === 48 ? 48 : 24;
  const storedThreads = Number(GM_getValue(THREAD_KEY, DEFAULT_THREADS));
  let threadCount = Number.isInteger(storedThreads) && storedThreads >= 1 && storedThreads <= MAX_THREADS
    ? storedThreads : DEFAULT_THREADS;
  let cache = {};
  try { cache = JSON.parse(GM_getValue(CACHE_KEY, '{}')); } catch { /* 重建损坏缓存 */ }
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) cache = {};
  const states = new Map();
  const visible = new Set();
  const pending = new Set();
  const failures = new Map();
  const inFlight = new Set();
  const queried = new Set(); // 仅本次网页加载期间完成的查询；旧缓存不算本轮完成。
  const queryTargets = new Set();
  let queryFinished = false;
  const workers = new Set();
  let activeWorkers = 0;
  let requestGate = Promise.resolve();
  let nextRequestAt = 0;
  let nextGroupRequestAt = 0;
  let pausedUntil = 0;
  let saveTimer;
  let scanTimer;
  let modeMenu;
  let threadMenu;
  let destroyed = false;
  let dashboardTimer;
  let nativeAdapterPromise;
  let batchPromise;

  const style = document.createElement('style');
  style.dataset.anibtRecentVersion = '1.6.1';
  style.textContent = `
    .anibt-recent-anchor { position:relative !important; }
    .anibt-recent-badge, .anibt-recent-group-badge {
      font-family:var(--font-display,ui-rounded,"Microsoft YaHei",sans-serif);
      font-size:12px; font-weight:600; line-height:1;
      font-variant-numeric:tabular-nums lining-nums; font-feature-settings:"tnum","lnum";
      border-radius:6px; white-space:nowrap;
      box-shadow:0 0 0 2px var(--sticker-edge,#fff),var(--shadow-sticker,0 2px 5px #380b2538);
    }
    .anibt-recent-badge {
      position:absolute !important; top:6px !important; right:6px !important;
      z-index:25; display:inline-flex; align-items:center; justify-content:center;
      box-sizing:border-box; height:20px; min-width:20px; max-width:calc(100% - 12px);
      padding:0 6px; border:0;
      --anibt-badge-color:#e92d48;
      --tilt:var(--poster-tilt,-3deg);
      transform:rotate(var(--tilt)); transition:transform .3s var(--ease-spring,ease);
      background:var(--anibt-badge-color); color:#fff; cursor:help;
      text-shadow:none; letter-spacing:0;
    }
    .anibt-poster-card:hover .anibt-recent-badge { --tilt:calc(var(--poster-tilt,-3deg) * -1); }
    .anibt-recent-badge[data-chinese="true"] { --anibt-badge-color:#16803d; }
    .anibt-recent-badge:focus-visible { outline:2px solid var(--anibt-badge-color); outline-offset:2px; }
    .anibt-recent-badge[data-error="true"] { background:#77717e; }
    .anibt-recent-badge[hidden] { display:none !important; }
    .anibt-recent-tooltip {
      position:fixed !important; z-index:2147483647 !important;
      box-sizing:border-box; width:max-content; max-width:min(560px,calc(100vw - 24px));
      max-height:calc(100vh - 24px); overflow:auto; padding:12px 14px;
      border:1px solid var(--line,#e4dae8); border-radius:12px;
      background:var(--paper,#fff); color:var(--ink,#272230);
      box-shadow:0 8px 32px #24132930; white-space:pre-wrap; overflow-wrap:anywhere;
      font:500 13px/1.75 system-ui,-apple-system,"Microsoft YaHei",sans-serif;
      text-align:left; pointer-events:auto; isolation:isolate;
    }
    .anibt-recent-tooltip[hidden] { display:none !important; }
    .anibt-recent-group { display:flex; flex-wrap:wrap; align-items:baseline; column-gap:8px; row-gap:0; white-space:normal; }
    .anibt-recent-language { color:#dc2646; font-weight:700; white-space:nowrap; }
    .anibt-recent-size { color:#16803d; font-weight:700; white-space:nowrap; }
    .anibt-recent-size-unknown { color:var(--ink2,#746b7d); white-space:nowrap; }
    .anibt-recent-note { font-size:12px; color:var(--ink2,#746b7d); }
    html.dark .anibt-recent-language { color:#ff8096; }
    html.dark .anibt-recent-size { color:#67dc92; }
    .anibt-recent-group-row { column-gap:7px !important; }
    .anibt-recent-group-badge {
      flex:none; display:inline-flex; align-items:center; justify-content:center;
      min-width:20px; height:20px; box-sizing:border-box; padding:0 4px;
      background:#e92d48; color:#fff;
    }
    .anibt-recent-group-badge[data-empty=true] { visibility:hidden; }
    .anibt-recent-group-badge[data-chinese=true] { background:#16803d; }
    .anibt-preview-groups {
      display:flex; flex:none; align-items:center; gap:6px; padding:6px 12px; overflow-x:auto;
      scrollbar-width:thin; font-size:12px; color:var(--ink2,#565163); white-space:nowrap;
    }
    .anibt-preview-groups button {
      display:inline-flex; flex:none; align-items:center; gap:6px; padding:3px 9px; min-height:28px;
      border:1px solid var(--line2,#dad3e3); border-radius:8px; cursor:pointer; font:inherit;
    }
    .anibt-preview-groups button:is(:hover,[aria-pressed=true]) {
      border-color:var(--mark,#ff6f9c); background:var(--wash,#fff0f5); color:var(--ink,#272230);
    }
    .anibt-preview-layout { container-type:inline-size; }
    .anibt-preview-group-title { display:none; }
    @container (min-width: 760px) {
      .anibt-preview-layout > .anibt-preview-column {
        display:grid !important; grid-template-columns:clamp(212px,24%,300px) minmax(0,1fr);
        grid-template-rows:auto minmax(0,1fr);
      }
      .anibt-preview-column > .anibt-preview-groups {
        grid-area:1 / 1 / 3 / 2; flex-direction:column; align-items:stretch; gap:3px;
        min-height:0; padding:6px 9px; overflow:auto; border-right:1px dashed var(--line2,#dad3e3);
      }
      .anibt-preview-group-title { display:flex; justify-content:space-between; padding:6px 9px; font-weight:600; }
      .anibt-preview-groups button { min-height:36px; border-color:transparent; font-size:13px; font-weight:600; }
      .anibt-preview-groups button .num { margin-left:auto; font-size:12px; font-weight:400; }
      .anibt-preview-group-name { overflow:hidden; text-overflow:ellipsis; }
      .anibt-preview-column > .anibt-bulk-toolbar { grid-area:1 / 2; }
      .anibt-preview-column > :is(.overflow-y-auto,.anibt-preview-results) { grid-area:2 / 2; }
    }
    .anibt-preview-replaced { display:none !important; }
    .anibt-preview-results { flex:1; min-height:0; overflow-y:auto; }
    .anibt-preview-release { padding:7px 12px; font-size:12px; color:var(--ink3,#6e6a78); }
    .anibt-preview-release a { display:block; color:var(--ink,#272230); font-weight:600; overflow-wrap:anywhere; }
    .anibt-preview-release a:hover { text-decoration:underline; }
    .anibt-preview-meta { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; margin-top:3px; }
    .anibt-preview-meta span:nth-child(2) { color:var(--accent,#326ac1); }
    .anibt-preview-meta strong { color:var(--mark,#d23163); }
    .anibt-preview-meta .num { margin-left:auto; }
    .anibt-bulk-row { position:relative; padding-left:42px !important; }
    .anibt-bulk-check { flex:none; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; }
    .anibt-bulk-check:focus-visible { outline:2px solid var(--mark,#ff6f9c); outline-offset:3px; }
    .anibt-bulk-check:disabled { cursor:wait; }
    .anibt-bulk-row > .anibt-bulk-check { position:absolute; left:12px; top:50%; transform:translateY(-50%); z-index:20; }
    .anibt-bulk-toolbar {
      display:flex; flex-wrap:wrap; align-items:center; gap:8px; flex:none;
      padding:7px 12px; color:var(--ink2,#565163); font-size:12px; line-height:1.4;
    }
    .anibt-bulk-toolbar-label { display:inline-flex; align-items:center; gap:7px; white-space:nowrap; cursor:pointer; }
    .anibt-bulk-copy { width:auto !important; height:28px !important; padding-inline:9px !important; gap:5px; }
    .anibt-bulk-message { flex:1; min-width:0; overflow-wrap:anywhere; }
    .anibt-bulk-page-toolbar { border:1px solid var(--line,#ebe6f0); border-radius:10px; background:var(--paper,#fff); margin-bottom:8px; }
    .anibt-bulk-search { display:flex; flex-wrap:wrap; align-items:center; gap:6px; min-width:0; }
    .anibt-bulk-search-input {
      width:190px; max-width:100%; min-width:100px; height:28px; padding:4px 8px;
      border:1px solid var(--line2,#dad3e3); border-radius:8px; background:var(--paper,#fff); color:var(--ink,#272230); font:inherit;
    }
    .anibt-bulk-search-input:focus-visible { outline:2px solid var(--mark,#ff6f9c); outline-offset:2px; }
    .anibt-bulk-search-count { white-space:nowrap; color:var(--ink3,#6e6a78); }
    .anibt-bulk-search > button { width:auto; min-width:0; padding-inline:8px; white-space:nowrap; flex:none; }
    .anibt-bulk-row[data-bulk-match=true] { background:var(--wash,#fff0f5); }
    .anibt-recent-fab {
      position:fixed; right:24px; bottom:calc(28px + env(safe-area-inset-bottom,0px)); z-index:41;
      width:70px; height:70px; border-radius:50%; padding:5px; border:1px solid var(--line2,#dad3e3);
      background:var(--paper,#fff); color:var(--ink,#1f1c28); box-shadow:var(--shadow-pop,0 8px 26px #24132924);
      cursor:pointer; font-family:inherit; font-size:16px; font-weight:700; line-height:1.1; display:grid; place-items:center;
    }
    .anibt-recent-fab::before {
      content:''; position:absolute; inset:5px; border-radius:50%;
      background:conic-gradient(var(--mark,#ff6f9c) var(--progress,0%),var(--line,#ebe6f0) 0);
      mask:radial-gradient(farthest-side,transparent calc(100% - 4px),#000 0);
    }
    .anibt-recent-fab-inner { display:grid; gap:4px; text-align:center; font-variant-numeric:tabular-nums; }
    .anibt-recent-fab-inner small { font-size:10px; font-weight:500; color:var(--ink2,#565163); }
    .anibt-recent-fab:hover { border-color:var(--mark,#ff6f9c); }
    .anibt-recent-ui [hidden], .anibt-recent-ui[hidden] { display:none !important; }
    .anibt-recent-backdrop { position:fixed; inset:0; z-index:45; background:var(--scrim,#241b3b66); }
    .anibt-recent-window {
      position:fixed; z-index:46; top:50%; left:50%; transform:translate(-50%,-50%);
      width:min(1440px,calc(100vw - 32px)); height:min(940px,calc(100dvh - 40px));
      display:flex; flex-direction:column; overflow:hidden; border:1px solid var(--line,#ebe6f0);
      border-radius:14px; background:var(--paper,#fff); color:var(--ink,#1f1c28);
      box-shadow:var(--shadow-pop,0 16px 60px #24132938); font-size:14px; isolation:isolate;
    }
    .anibt-recent-window-head { display:flex; align-items:center; gap:12px; flex:none; padding:14px 18px; border-bottom:1px dashed var(--line2,#dad3e3); }
    .anibt-recent-window-heading { flex:1; min-width:0; }
    .anibt-recent-window-heading h2 { margin:0; font-size:18px; font-weight:750; }
    .anibt-recent-window-heading p { margin:4px 0 0; color:var(--ink3,#6e6a78); font-size:12px; }
    .anibt-recent-close { flex:none; }
    .anibt-recent-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(145px,1fr)); align-content:start; gap:14px; padding:18px; overflow:auto; overscroll-behavior:contain; flex:1; min-height:0; }
    .anibt-recent-grid .anibt-poster-card { height:100%; content-visibility:visible !important; contain-intrinsic-size:none !important; cursor:pointer; }
    .anibt-recent-grid .anibt-poster-img { opacity:1 !important; }
    /* 预览只保留封面、更新数和两行番名。宽度不足时横向滚动，文字保持原始字号。 */
    .anibt-recent-window[data-preview=true] .anibt-recent-badge { top:6px !important; padding-inline:5px; font-size:12px; }
    .anibt-recent-window[data-preview=true] .anibt-recent-grid {
      display:flex; flex-flow:row nowrap; align-items:center; justify-content:safe center;
      flex:none; overflow-x:auto; overflow-y:hidden; scrollbar-width:thin;
      padding:10px 14px; gap:12px;
    }
    .anibt-recent-window[data-preview=true] .anibt-recent-grid > .anibt-poster-card {
      flex:none; width:clamp(112px,16.5dvh,144px); height:auto;
    }
    .anibt-recent-window[data-preview=true] .anibt-recent-grid :is(.anibt-poster-sticker,.anibt-poster-subtitle,.anibt-poster-foot) {
      display:none !important;
    }
    .anibt-recent-window[data-preview=true] .anibt-poster-titlebox {
      padding:6px 4px 2px; min-height:0;
    }
    .anibt-recent-window[data-preview=true] .anibt-poster-title {
      font-size:14px; line-height:18px; height:36px;
    }
    .anibt-recent-window[data-preview=true] .anibt-recent-window-head { padding-block:8px; }
    @media (max-height:640px) {
      .anibt-recent-window[data-preview=true] .anibt-recent-grid > .anibt-poster-card {
        flex-direction:row; align-items:center; width:216px;
      }
      .anibt-recent-window[data-preview=true] .anibt-poster-art { flex:0 0 72px; }
      .anibt-recent-window[data-preview=true] .anibt-poster-title-link { min-width:0; }
      .anibt-recent-window[data-preview=true] .anibt-poster-titlebox { padding:4px 8px; }
      .anibt-recent-window[data-preview=true] .anibt-recent-window-heading p { display:none; }
      .anibt-recent-window[data-preview=true] .anibt-recent-grid { padding-block:6px; }
    }
    .anibt-recent-empty { grid-column:1/-1; padding:48px 16px; text-align:center; color:var(--ink3,#6e6a78); }
    .anibt-recent-preview-slot { flex:1; min-height:0; margin:0 14px 14px; border-radius:14px; position:relative; }
    .anibt-recent-preview-slot p { padding:20px; color:var(--ink3,#6e6a78); }
    /* 原站面板保持在React原来的DOM位置，仅将显示位置对齐到大面板预留区域。 */
    .anibt-recent-native-panel {
      position:fixed !important; z-index:47 !important; margin:0 !important;
      top:var(--recent-top) !important; left:var(--recent-left) !important;
      width:var(--recent-width) !important; height:var(--recent-height) !important;
      max-height:var(--recent-height) !important; min-height:0 !important;
      display:flex !important; flex-direction:column;
      animation:none !important; transform:scale(var(--recent-scale,1)) !important; transform-origin:top left;
    }
    .anibt-recent-native-panel > [data-testid="anime-expansion-body"] { flex:1 1 0%; min-height:0; overflow:hidden; }
    .anibt-recent-native-panel > [data-testid="anime-expansion-body"] > .grid {
      flex:1 1 0%; min-height:0 !important; max-height:none !important; overflow:hidden;
    }
    .anibt-recent-native-panel > [data-testid="anime-expansion-body"] > .grid > div > div { min-height:0; }
    .anibt-recent-native-ancestor { content-visibility:visible !important; contain:none !important; transform:none !important; animation:none !important; }
    .anibt-recent-window :focus-visible, .anibt-recent-fab:focus-visible { outline:2px solid var(--mark,#ff6f9c); outline-offset:3px; }
    @media(max-width:767px) {
      .anibt-recent-fab { right:14px; bottom:calc(82px + env(safe-area-inset-bottom,0px)); width:62px; height:62px; }
      .anibt-recent-window { width:calc(100vw - 16px); height:calc(100dvh - 24px); }
      .anibt-recent-window-head { padding:12px; gap:8px; }
      .anibt-recent-window-heading h2 { font-size:16px; }
      .anibt-recent-grid { grid-template-columns:repeat(auto-fill,minmax(112px,1fr)); gap:10px; padding:12px; }
    }
    @media(max-width:480px) {
      .anibt-recent-badge { top:5px !important; right:5px !important; padding-inline:4px; font-size:11px; }
    }
  `;
  document.head.append(style);

  // 参照 OpenAniBT/ui 的 PosterCard / Dialog；复用站点DOM和已加载的主题类。
  const ui = document.createElement('div');
  ui.className = 'anibt-recent-ui';
  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'anibt-recent-fab';
  fab.setAttribute('aria-haspopup', 'dialog');
  fab.setAttribute('aria-expanded', 'false');
  const fabInner = document.createElement('span');
  fabInner.className = 'anibt-recent-fab-inner';
  const percentText = document.createElement('strong');
  const fabLabel = document.createElement('small');
  fabLabel.textContent = '中文字幕';
  fabInner.append(percentText, fabLabel); fab.append(fabInner);
  const backdrop = document.createElement('div');
  backdrop.className = 'anibt-recent-backdrop'; backdrop.hidden = true;
  const panel = document.createElement('section');
  panel.className = 'anibt-recent-window pop'; panel.hidden = true;
  panel.id = `anibt-recent-library-${Math.random().toString(36).slice(2)}`;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
  fab.setAttribute('aria-controls', panel.id);
  const panelHead = document.createElement('header');
  panelHead.className = 'anibt-recent-window-head stitch-under';
  const heading = document.createElement('div'); heading.className = 'anibt-recent-window-heading';
  const panelTitle = document.createElement('h2'); panelTitle.textContent = '中文字幕 · 最近更新';
  panelTitle.id = `${panel.id}-title`; panel.setAttribute('aria-labelledby', panelTitle.id);
  const panelDescription = document.createElement('p');
  heading.append(panelTitle, panelDescription);
  const feedback = document.createElement('a');
  feedback.href = 'https://github.com/dahaox3/AniBT-Plus/issues/new/choose';
  feedback.target = '_blank'; feedback.rel = 'noopener noreferrer';
  feedback.textContent = '反馈问题'; feedback.title = '在 GitHub 上反馈 AniBT Plus 问题';
  feedback.style.cssText = 'font-size:12px;white-space:nowrap;color:var(--ink2,#565163)';
  const closeButton = document.createElement('button'); closeButton.type = 'button';
  closeButton.className = 'icobtn icobtn-sm icobtn-ghost anibt-recent-close';
  closeButton.setAttribute('aria-label', '关闭中文字幕面板'); closeButton.textContent = '✕';
  panelHead.append(heading, feedback, closeButton);
  const panelGrid = document.createElement('div'); panelGrid.className = 'anibt-recent-grid';
  const previewSlot = document.createElement('div'); previewSlot.className = 'anibt-recent-preview-slot';
  previewSlot.hidden = true;
  const previewMessage = document.createElement('p'); previewSlot.append(previewMessage);
  panel.append(panelHead, panelGrid, previewSlot); ui.append(fab, backdrop, panel); document.body.append(ui);
  const libraryCards = new Map();
  const libraryBadgeStates = new Map();
  const nativeAncestors = new Set();
  const decoratedGroupRows = new Set();
  const bulkContexts = new Map();
  const bulkRows = new Set();
  const magnetCache = new Map();
  const magnetRequests = new Map();
  let bulkAdapterPromise;
  let nativePanel = null;
  let selectedAnime = null;
  let previewDeadline = 0;
  let previewHadPanel = false;
  let gridScrollBeforePreview = null;
  let gridRestoreFrame = null;
  let previewCardToReveal = null;
  let panelScroll = null;
  let oldOverflow = null;
  let lastFocus = null;
  let lastRoute = location.href;
  const NATIVE_PANEL = '[data-testid="anime-expansion-panel"], [data-testid="anime-expansion-pending"]';

  function pageAnime() {
    const result = new Map();
    for (const [card, state] of states) if (card.isConnected && !ui.contains(card) && !result.has(state.id)) result.set(state.id, card);
    return result;
  }

  function queryProgress(ids) {
    let completed = 0, failed = 0;
    for (const id of ids.keys()) {
      if (failures.has(id)) failed++;
      if (queried.has(id)) completed++;
    }
    return { total: ids.size, completed, failed, percent: ids.size ? Math.floor(completed / ids.size * 100) : 0 };
  }

  function scheduleDashboard() {
    if (destroyed || dashboardTimer) return;
    dashboardTimer = setTimeout(() => { dashboardTimer = null; updateDashboard(); }, 100);
  }

  function updateDashboard() {
    if (destroyed) return;
    renderPreviewGroupBadges();
    renderBulkSelection();
    const anime = pageAnime();
    const progress = queryProgress(queryTargets);
    const waiting = Math.max(0, Math.ceil((pausedUntil - Date.now()) / 1000));
    const activity = queryFinished ? '已完成，刷新网页可重新查询' : waiting ? `限流等待 ${waiting}秒`
      : document.hidden ? '后台暂停' : inFlight.size ? `查询中 ${inFlight.size}` : '';
    percentText.textContent = `${progress.percent}%`;
    fab.style.setProperty('--progress', `${progress.percent}%`);
    const status = `已查询 ${progress.completed}/${progress.total}${progress.failed ? ` · 失败 ${progress.failed}` : ''}${activity ? ` · ${activity}` : ''}`;
    fab.title = `${status}，点击查看中文字幕番剧`;
    fab.setAttribute('aria-label', `查询进度 ${progress.percent}%，${fab.title}`);
    if (panel.hidden) return;
    const included = [];
    for (const [id, card] of anime) {
      if (!validEntry(cache[id])) continue;
      const summary = summarize(cache[id]);
      if (summary.show && summary.hasChinese) included.push({ id, card, latest: summary.latest });
    }
    included.sort((a, b) => b.latest - a.latest || a.id.localeCompare(b.id));
    panelDescription.textContent = `${included.length} 部 · 最近24小时有更新 · 最近${hours}小时有简中或繁中 · 点击封面查看资源`;
    const keep = new Set(included.map(item => item.id));
    for (const [id, card] of libraryCards) if (!keep.has(id)) {
      if (activeDetails === libraryBadgeStates.get(id)) hideDetails();
      card.remove(); libraryCards.delete(id); libraryBadgeStates.delete(id);
    }
    panelGrid.querySelector('.anibt-recent-empty')?.remove();
    let cursor = panelGrid.firstElementChild;
    for (const item of included) {
      let card = libraryCards.get(item.id);
      if (!card) {
        card = item.card.cloneNode(true);
        card.querySelectorAll('.anibt-recent-badge, .anibt-poster-rss').forEach(node => node.remove());
        for (const node of [card, ...card.querySelectorAll('*')]) {
          node.removeAttribute('id'); node.removeAttribute('aria-controls'); node.removeAttribute('aria-describedby');
          node.removeAttribute('aria-expanded'); node.removeAttribute('data-selected');
          node.classList?.remove('anibt-recent-anchor', 'is-selected');
        }
        card.dataset.recentAnime = item.id;
        card.tabIndex = 0; card.setAttribute('role', 'button');
        card.setAttribute('aria-label', `查看 ${card.querySelector('.anibt-poster-title')?.textContent || '番剧'} 的资源`);
        card.querySelectorAll('button, a').forEach(node => node.tabIndex = -1);
        card.querySelectorAll('img').forEach(img => { img.loading = 'lazy'; img.removeAttribute('fetchpriority'); });
        card.addEventListener('click', event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
          event.preventDefault(); event.stopPropagation(); openAnime(item.id);
        });
        card.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openAnime(item.id); }
        });
        libraryCards.set(item.id, card);
        const anchor = card.querySelector('.anibt-poster-art') || card.querySelector('.anibt-poster-cover')?.parentElement;
        if (anchor) libraryBadgeStates.set(item.id, { id:item.id, anchor, badge:null });
      }
      const badgeState = libraryBadgeStates.get(item.id);
      if (badgeState) render(card, badgeState);
      card.classList.toggle('is-selected', selectedAnime === item.id);
      if (selectedAnime === item.id) card.dataset.selected = 'true'; else delete card.dataset.selected;
      // 仅插入/移动变化的节点，查询更新不会打断用户滚动或键盘焦点。
      if (card !== cursor) panelGrid.insertBefore(card, cursor);
      cursor = card.nextElementSibling;
    }
    if (!included.length) {
      const empty = document.createElement('p'); empty.className = 'anibt-recent-empty';
      empty.textContent = progress.completed < progress.total ? '正在查询，找到中文字幕番剧后会自动显示…'
        : progress.failed ? '暂未确认符合条件的番剧，部分查询失败，可刷新网页重试。' : '当前页面暂无符合时间条件的中文字幕番剧。';
      panelGrid.append(empty);
    }
    syncNativePanel();
    if (previewCardToReveal && selectedAnime === previewCardToReveal && panel.dataset.preview === 'true') {
      const card = libraryCards.get(previewCardToReveal);
      if (card?.isConnected) {
        // 只滚动海报条，让当前番剧居中并露出相邻番剧；定时更新不重复定位。
        const strip = panelGrid.getBoundingClientRect(), cover = card.getBoundingClientRect();
        const left = panelGrid.scrollLeft + cover.left + cover.width / 2 - strip.left - panelGrid.clientWidth / 2;
        panelGrid.scrollTo({ left, top: 0, behavior: 'instant' });
        previewCardToReveal = null;
      }
    }
  }

  function releaseNativePanel() {
    if (nativePanel) {
      nativePanel.classList.remove('anibt-recent-native-panel');
      for (const name of ['top', 'left', 'width', 'height', 'scale']) nativePanel.style.removeProperty(`--recent-${name}`);
      if (nativePanel.dataset.recentOwnedId === 'true') { nativePanel.removeAttribute('id'); delete nativePanel.dataset.recentOwnedId; }
    }
    for (const ancestor of nativeAncestors) ancestor.classList.remove('anibt-recent-native-ancestor');
    nativeAncestors.clear();
    nativePanel = null; panel.removeAttribute('aria-owns');
  }

  const normalizedGroupName = name => String(name || '').normalize('NFKC').replace(/\s+/g, ' ').trim();

  function previewGroupCounts(records, now = Date.now()) {
    const counts = new Map(), seen = new Set();
    for (const row of records) {
      if (!row || !Number.isFinite(row.at) || row.at <= now - hours * HOUR || row.at > now) continue;
      if (row.id && seen.has(row.id)) continue;
      if (row.id) seen.add(row.id);
      const name = normalizedGroupName(row.group);
      if (name) {
        const group = counts.get(name) || { count:0, hasChinese:false };
        group.count++;
        if (['INTERNAL', 'EMBEDDED', 'EXTERNAL'].includes(row.subtitle) && Array.isArray(row.language) &&
          row.language?.some(language => language === 'CHS' || language === 'CHT')) group.hasChinese = true;
        counts.set(name, group);
      }
    }
    return counts;
  }

  function nativePreviewCounts(root) {
    // 只读原站已经加载的完整资源结果；不可访问React属性时使用已有查询缓存。
    // 从字幕组组件向上寻找，不读取账号、订阅信息，也不调用其回调。
    try {
      const checkbox = root.querySelector('button[role="checkbox"][aria-label]:not(.anibt-bulk-ui)');
      let fiber = checkbox && currentReactFiber(checkbox);
      for (let depth = 0; fiber && depth < 40; depth++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        const result = props?.releasesResult;
        if (!result?.byEpisode || !Array.isArray(props.availableGroups)) continue;
        const names = new Map(props.availableGroups.map(group => [group.id, group.name]));
        const records = Object.values(result.byEpisode).flat().map(row => ({
          id: row.id, at: row.publishedAt, group: names.get(row.groupId) || row.groupName,
          language:row.language, subtitle:row.subtitle
        }));
        return previewGroupCounts(records);
      }
    } catch { /* 不依赖React内部结构，保留缓存回退 */ }
    return null;
  }

  function clearGroupRow(row) {
    row.querySelectorAll(':scope > .anibt-recent-group-badge').forEach(badge => badge.remove());
    row.classList.remove('anibt-recent-group-row');
    decoratedGroupRows.delete(row);
  }

  function renderPreviewGroupBadges() {
    const keep = new Set();
    // 桌面原站预览、大面板中的原站预览，以及移动端原生抽屉共用此处理。
    const roots = document.querySelectorAll('[data-testid="anime-expansion-body"]');
    for (const root of roots) {
      if (!root.querySelector('button[role="checkbox"][aria-label]:not(.anibt-bulk-ui)')) continue;
      const id = root.querySelector('a[href*="/anime/"]')?.getAttribute('href')?.match(/\/anime\/(\d+)(?:[/?#]|$)/)?.[1];
      const entry = id && cache[id];
      const counts = nativePreviewCounts(root) || (validEntry(entry) ? previewGroupCounts(entry.records) : null);
      if (!counts) continue;
      const total = [...counts.values()].reduce((sum, group) => sum + group.count, 0);
      const anyChinese = [...counts.values()].some(group => group.hasChinese);
      for (const checkbox of root.querySelectorAll('button[role="checkbox"][aria-label]:not(.anibt-bulk-ui)')) {
        const row = checkbox.parentElement;
        const nameButton = [...row.children].find(node => node.tagName === 'BUTTON' && node !== checkbox && !node.hasAttribute('role'));
        if (!nameButton) continue;
        // 全部组的选择项在虚拟列表外，单组行位于data-index虚拟行内。
        const allGroups = !row.closest('[data-index]');
        const group = counts.get(normalizedGroupName(nameButton.textContent));
        const count = allGroups ? total : group?.count || 0;
        const hasChinese = allGroups ? anyChinese : !!group?.hasChinese;
        let badge = row.querySelector(':scope > .anibt-recent-group-badge');
        if (!badge) {
          badge = document.createElement('span'); badge.className = 'anibt-recent-group-badge';
          row.insertBefore(badge, nameButton);
        }
        row.classList.add('anibt-recent-group-row');
        const text = count ? String(count) : '';
        if (badge.textContent !== text) badge.textContent = text;
        const empty = String(!count);
        if (badge.dataset.empty !== empty) badge.dataset.empty = empty;
        const chinese = String(hasChinese);
        if (badge.dataset.chinese !== chinese) badge.dataset.chinese = chinese;
        const label = `最近${hours}小时：${count}条新资源 · ${hasChinese ? '含中文字幕' : '无已确认的中文字幕'}`;
        if (badge.title !== label) { badge.title = label; badge.setAttribute('aria-label', label); }
        keep.add(row); decoratedGroupRows.add(row);
      }
    }
    for (const row of [...decoratedGroupRows]) if (!keep.has(row)) clearGroupRow(row);
  }

  // 多选状态按资源ID保存，DOM虚拟行滚出屏幕时不丢失。
  function currentReactFiber(element) {
    try {
      const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'));
      let fiber = key ? element[key] : null, root = fiber;
      while (root?.return) root = root.return;
      if (root?.stateNode?.current && root.stateNode.current !== root) fiber = fiber.alternate || fiber;
      return fiber;
    } catch { return null; }
  }

  function findReleaseFiber(element, predicate) {
    let fiber = element && currentReactFiber(element);
    for (let depth = 0; fiber && depth < 50; depth++, fiber = fiber.return) {
      if (predicate(fiber.memoizedProps)) return fiber;
    }
    return null;
  }

  function bulkRecord(row) {
    if (!row || typeof row.id !== 'string' || !row.id) return null;
    const languages = { CHS:'简中 简体中文 简体 CHS', CHT:'繁中 繁体中文 繁体 CHT', EN:'英文 英语 EN', JA:'日语 日文 JA' };
    const subtitles = { INTERNAL:'内封字幕 内封', EMBEDDED:'内嵌字幕 内嵌', EXTERNAL:'外挂字幕 外挂', NONE:'无字幕' };
    return { id:row.id, title:String(row.title || row.id), kind:row.kind === 'other-release' ? 'other-release' : 'release',
      hasMagnet:row.hasMagnetLink === true || /^magnet:\?/i.test(row.magnetLink || ''), magnet:row.magnetLink || null,
      publishedAt:Number.isFinite(row.publishedAt) ? row.publishedAt : 0,
      searchText:[row.title, row.resolution, row.format, subtitles[row.subtitle], row.groupName,
        ...(row.language || []).map(language => languages[language] || language), ...(row.customTags || [])].filter(Boolean).join(' ') };
  }

  function normalizedBulkSearch(value) { return String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim(); }

  function matchingBulkRecords(ctx) {
    const terms = normalizedBulkSearch(ctx.query).split(' ').filter(Boolean);
    return [...ctx.records.values()].filter(row => row.hasMagnet &&
      terms.every(term => normalizedBulkSearch(row.searchText || row.title).includes(term)));
  }

  function selectBulkResource(ctx, id, event = {}) {
    if (ctx.busy || ctx.disposed || !ctx.records.get(id)?.hasMagnet) return;
    const records = [...ctx.records.values()], from = records.findIndex(row => row.id === ctx.anchorId), to = records.findIndex(row => row.id === id);
    if (event.shiftKey && from >= 0) {
      if (!event.ctrlKey && !event.metaKey) ctx.selected.clear();
      for (const row of records.slice(Math.min(from,to), Math.max(from,to)+1)) if (row.hasMagnet) ctx.selected.add(row.id);
    } else {
      if (ctx.selected.has(id)) ctx.selected.delete(id); else ctx.selected.add(id);
      ctx.anchorId = id;
    }
    ctx.message = ''; updateBulkContext(ctx);
  }

  const previewRecords = new WeakMap();
  function filteredPreviewRecords(props) {
    if (previewRecords.has(props)) return previewRecords.get(props);
    const filters = props.advancedFilters || {};
    const matches = (values, value) => !values?.length || values.includes(value);
    const intersects = (values, actual) => !values?.length || (actual || []).some(value => values.includes(value));
    const rows = Object.values(props.releasesResult.byEpisode).flat().filter(row =>
      (!props.selectedGroupId || row.groupId === props.selectedGroupId) &&
      intersects(filters.languages, row.language) && matches(filters.resolutions, row.resolution) &&
      matches(filters.subtitleTypes, row.subtitle) && matches(filters.fileFormats, row.format) &&
      intersects(filters.customTags, (row.customTags || []).map(tag => tag.trim().toLowerCase()).filter(Boolean)))
      .sort((a, b) => props.sort === 'published'
        ? (b.publishedAt || 0) - (a.publishedAt || 0) || b.episode - a.episode
        : b.episode - a.episode || (b.publishedAt || 0) - (a.publishedAt || 0));
    previewRecords.set(props, rows);
    return rows;
  }

  function memoReleaseRows(fiber) {
    for (let hook = fiber?.memoizedState; hook; hook = hook.next) {
      const value = hook.memoizedState;
      if (Array.isArray(value) && Array.isArray(value[0]) && value[0].length &&
        value[0].every(row => typeof row?.id === 'string' && typeof row.hasMagnetLink === 'boolean')) return value[0];
    }
    return null;
  }

  function domBulkRecords(root) {
    return [...root.querySelectorAll('[data-testid="release-row"]:not(.anibt-preview-release)')].map(row => {
      const copy = row.querySelector('[data-testid="release-copy-magnet"]');
      return { id:row.dataset.releaseId, title:row.querySelector('.anibt-rr-title')?.textContent,
        kind:row.querySelector('a[href^="/other-release/"]') ? 'other-release' : 'release',
        hasMagnetLink:!!copy && !copy.disabled && /磁力|Magnet/i.test(copy.getAttribute('aria-label') || '') };
    });
  }

  function completeReleaseQuery() {
    bulkAdapterPromise ||= discoverNativeAdapter('animeEpisodeReleases.complete(').catch(error => {
      bulkAdapterPromise = null;
      throw error;
    });
    return bulkAdapterPromise;
  }

  // 仅在无法读取现有预览数据时，复用站点公开的完整分页查询。
  async function loadPublicPreview(root, id, entry) {
    const isCurrent = () => !destroyed && root.isConnected && publicPreviews.get(root) === entry;
    const animeId = nativeCardId(root) || [...states.values()].find(state => state.id === id)?.nativeId;
    if (animeId) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const createQuery = await completeReleaseQuery();
        if (!isCurrent()) return;
        const result = await createQuery({ animeId }).queryFn({ signal:controller.signal });
        if (result?.byEpisode) {
          const rows = filteredPreviewRecords({ releasesResult:result });
          return { rows, complete:true };
        }
      } catch (error) {
        if ([429,503].includes(Number(error?.status || error?.response?.status))) throw error;
      } finally { clearTimeout(timer); }
    }
    if (!isCurrent()) return;
    // 模块不可用时，公开接口仍给出全部组名和各组总数，每组只含最近 30 条详情。
    const result = await request(`/api/anime/groups?bgmId=${id}`, true);
    const groups = result?.data?.groups;
    if (!Array.isArray(groups)) throw new Error('字幕组接口格式异常');
    const rows = [], totals = new Map();
    for (const group of groups) {
      if (!group.groupId || !Array.isArray(group.items)) continue;
      totals.set(group.groupId, group.totalReleases || group.items.length);
      for (const item of group.items) if (item.releaseId) rows.push({
        id:item.releaseId, groupId:group.groupId, groupName:group.name, title:item.title,
        episodeKey:item.episodeKey, language:item.language, resolution:item.resolution, subtitle:item.subtitle,
        format:item.format, fileSize:item.size, publishedAt:item.publishedAt, customTags:item.customTags,
        hasMagnetLink:validMagnet(item.magnet), magnetLink:item.magnet
      });
    }
    return { rows, totals, complete:groups.every(group => group.items?.length >= group.totalReleases) };
  }

  const publicPreviews = new WeakMap();
  function publicPreview(root, anime) {
    const id = anime?.match(/\/anime\/(\d+)(?:[/?#]|$)/)?.[1];
    if (!id) return null;
    const prev = publicPreviews.get(root);
    if (prev?.id === id && prev.until > Date.now()) return prev.data;
    const entry = { id, until:Infinity, data:null };
    publicPreviews.set(root, entry);
    loadPublicPreview(root, id, entry).then(data => {
      if (destroyed || !root.isConnected || publicPreviews.get(root) !== entry) return;
      entry.data = data;
      scheduleDashboard();
    }).catch(error => {
      entry.until = Date.now() + 60000;
      console.warn('[AniBT 更新红点] 公开字幕组查询失败：', error.message);
    });
    return null;
  }

  // 访客预览只有资源列。按完整列表分组，不依赖虚拟滚动已挂载的行，也不修改原站状态。
  function previewScope(root, column, anime, props) {
    const records = props ? filteredPreviewRecords(props) : domBulkRecords(root);
    const baseKey = JSON.stringify([anime, props?.selectedGroupId, props?.advancedFilters || {}]);
    const scope = { records, complete:!!props, mount:column || root, key:baseKey };
    const grid = root.querySelector(':scope > .grid');
    if (!column || grid?.childElementCount !== 1 || props?.selectedGroupId ||
        root.querySelector('button[role="checkbox"]:not(.anibt-bulk-ui)')) return scope;
    const list = column.querySelector(':scope > .overflow-y-auto');
    if (!list) return scope;
    const fallback = !props && publicPreview(root, anime);
    const allRows = props ? records : fallback?.rows;
    if (!allRows?.length) return scope;
    const groups = new Map();
    for (const row of allRows) {
      const name = row.groupName || row.groupId;
      const key = row.groupId;
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, { name, rows:[] });
      groups.get(key).rows.push(row);
    }
    if (!groups.size) return scope;
    const prev = bulkContexts.get(root);
    const selected = prev?.baseKey === baseKey && groups.has(prev.filter) ? prev.filter : null;
    const group = groups.get(selected);
    const totals = fallback?.totals;
    return { ...scope, baseKey, groups, list, filter:selected, groupName:group?.name, totals,
      complete:!!props || fallback?.complete || !!group && group.rows.length >= totals?.get(selected),
      records:group?.rows || (fallback?.complete ? allRows : records), allRows, key:JSON.stringify([baseKey, selected]) };
  }

  function renderGroupFilter(ctx, scope) {
    if (!scope.groups) return;
    if (!ctx.groupBar) {
      ctx.groupBar = document.createElement('div');
      ctx.groupBar.className = 'anibt-bulk-ui anibt-preview-groups stitch-under';
      ctx.groupBar.setAttribute('role', 'group');
      ctx.groupBar.setAttribute('aria-label', '按字幕组筛选资源');
      ctx.layout = scope.mount.parentElement;
      ctx.layout.classList.add('anibt-preview-layout');
      scope.mount.classList.add('anibt-preview-column');
      ctx.header = scope.mount.firstElementChild;
      ctx.header.classList.add('anibt-preview-replaced');
      ctx.bar.before(ctx.groupBar);
      if (scope.filter) {
        ctx.list = scope.list;
        ctx.list.classList.add('anibt-preview-replaced');
        ctx.results = document.createElement('div');
        ctx.results.className = 'anibt-bulk-ui anibt-preview-results';
        ctx.bar.after(ctx.results);
      }
    }
    const recent = previewGroupCounts(scope.allRows.map(row => ({
      id:row.id, at:row.publishedAt, group:row.groupId || row.groupName,
      language:row.language, subtitle:row.subtitle
    })));
    const total = [...recent.values()].reduce((sum, item) => sum + item.count, 0);
    const chinese = [...recent.values()].some(item => item.hasChinese);
    const size = scope.totals ? [...scope.totals.values()].reduce((sum, n) => sum + n, 0) : scope.allRows.length;
    const choices = [];
    for (const [key, group] of scope.groups) {
      const info = recent.get(normalizedGroupName(key));
      choices.push([key, group.name, scope.totals?.get(key) || group.rows.length, info?.count || 0, !!info?.hasChinese, group.rows.length]);
    }
    choices.sort((a,b) => a[1].localeCompare(b[1]));
    choices.unshift([null, '全部字幕组', size, total, chinese, scope.allRows.length]);
    const signature = JSON.stringify([hours, choices]);
    if (signature !== ctx.groupSignature) {
      ctx.groupSignature = signature;
      const heading = document.createElement('div'); heading.className = 'anibt-preview-group-title';
      const groupCount = document.createElement('span'); groupCount.textContent = scope.groups.size;
      heading.append('字幕组', groupCount);
      ctx.groupBar.replaceChildren(heading, ...choices.map(([key, name, count, updates, hasChinese, loaded]) => {
        const button = document.createElement('button');
        button.type = 'button';
        const label = document.createElement('span'); label.className = 'anibt-preview-group-name';
        label.textContent = name; button.append(label);
        button.setAttribute('aria-pressed', String(scope.filter === key));
        const number = document.createElement('span'); number.className = 'num';
        number.textContent = key && loaded < count ? `${loaded}/${count}` : count;
        button.append(number);
        button.title = `${name} · 共 ${count} 条`;
        if (loaded < count) button.title += ` · 仅统计接口返回的 ${loaded} 条`;
        if (updates) {
          const badge = document.createElement('span'); badge.className = 'anibt-recent-group-badge';
          badge.dataset.chinese = String(hasChinese); badge.textContent = updates;
          button.title += ` · 最近${hours}小时更新 ${updates} 条${hasChinese ? '，含中文字幕' : ''}`;
          button.prepend(badge);
        }
        button.addEventListener('click', () => {
          if (ctx.disposed || key === ctx.filter) return;
          ctx.filter = key;
          renderBulkSelection();
          const active = bulkContexts.get(ctx.root)?.groupBar?.querySelector('[aria-pressed=true]');
          active?.focus({ preventScroll:true });
          active?.scrollIntoView({ block:'nearest', inline:'nearest' });
        });
        return button;
      }));
    }
    // 原列表使用虚拟滚动，直接隐藏不匹配的行会留下空白。仅单组时显示独立列表。
    if (!ctx.results || (ctx.renderedRows?.length === scope.records.length &&
        ctx.renderedRows.every((row, i) => row === scope.records[i]))) return;
    ctx.renderedRows = scope.records;
    const languages = { CHS:'简中', CHT:'繁中', EN:'英语', JA:'日语' };
    const subtitles = { INTERNAL:'内封字幕', EMBEDDED:'内嵌字幕', EXTERNAL:'外挂字幕', NONE:'无字幕' };
    ctx.results.replaceChildren(...scope.records.map(row => {
      const item = document.createElement('div');
      item.className = 'anibt-preview-release stitch-under';
      item.dataset.testid = 'release-row'; item.dataset.releaseId = row.id;
      const title = document.createElement('a'); title.className = 'anibt-rr-title';
      title.href = `/${row.kind === 'other-release' ? 'other-release' : 'release'}/${encodeURIComponent(row.id)}`;
      title.textContent = row.title || row.id;
      const meta = document.createElement('div'); meta.className = 'anibt-preview-meta';
      const episode = String(row.episodeKey || row.episode || '');
      const fields = [/^\d+(?:\.\d+)?$/.test(episode) ? `第${episode}集` : episode, row.resolution,
        row.language?.map(code => languages[code] || code).join('·'), subtitles[row.subtitle] || row.subtitle,
        [row.format, ...(row.customTags || [])].filter(Boolean).join(' · '), row.fileSize > 0 && formatSize(row.fileSize)];
      fields.forEach((value, i) => {
        if (!value) return;
        const part = document.createElement(i === 2 ? 'strong' : 'span');
        if (i === 5) part.className = 'num';
        part.textContent = value; meta.append(part);
      });
      item.append(title, meta);
      return item;
    }));
  }

  function readBulkScope(root, type) {
    if (type === 'preview') {
      const column = root.querySelector(':scope > .grid')?.lastElementChild?.firstElementChild;
      const fiber = findReleaseFiber(column, props => props?.releasesResult?.byEpisode && 'selectedGroupName' in props);
      const anime = root.querySelector('a[href*="/anime/"]')?.getAttribute('href') || root.querySelector('h3')?.textContent;
      return previewScope(root, column, anime, fiber?.memoizedProps);
    }
    if (type === 'anime') {
      const groups = [root];
      const records = []; let total = 0, animeId = null, groupId = null, groupName = '';
      for (const group of groups) {
        const fiber = findReleaseFiber(group, props => props?.bucket && typeof props.animeId === 'string');
        if (!fiber) continue;
        const props = fiber.memoizedProps;
        animeId = props.animeId; groupId = props.bucket.id; groupName = props.bucket.name;
        total += props.bucket.totalReleases || 0;
        const row = group.querySelector('[data-testid="release-row"]');
        const listFiber = findReleaseFiber(row, p => p?.bucket && 'isLoading' in p);
        records.push(...(memoReleaseRows(listFiber) || props.bucket.releases || []));
      }
      return { records:records.length ? records : domBulkRecords(root), total, animeId, groupId, groupName,
        complete:records.length >= total && !!animeId, mount:root, key:`${location.pathname}:${root.id}` };
    }
    return { records:domBulkRecords(root), complete:true, mount:root, key:location.pathname };
  }

  function makeBulkCheck(label) {
    const template = document.querySelector('button[data-slot="checkbox"]:not(.anibt-bulk-ui)');
    const check = template ? template.cloneNode(false) : document.createElement('button');
    for (const attribute of [...check.attributes]) if (!['class', 'data-slot'].includes(attribute.name)) check.removeAttribute(attribute.name);
    check.classList.remove('rounded-full', 'check-on');
    check.classList.add('check', 'anibt-bulk-ui', 'anibt-bulk-check');
    check.type = 'button'; check.setAttribute('role', 'checkbox'); check.dataset.slot = 'checkbox';
    check.setAttribute('aria-label', label); setBulkCheck(check, false);
    return check;
  }

  function setBulkCheck(check, value) {
    const state = value === 'mixed' ? 'indeterminate' : value ? 'checked' : 'unchecked';
    if (check.dataset.state === state) return;
    check.dataset.state = state; check.setAttribute('aria-checked', value === 'mixed' ? 'mixed' : String(!!value));
    check.classList.toggle('check-on', state !== 'unchecked');
    check.replaceChildren();
    if (state !== 'unchecked') {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      for (const [key, text] of Object.entries({ viewBox:'0 0 24 24', width:'12', height:'12', fill:'none', stroke:'currentColor',
        'stroke-width':'3.5', 'stroke-linecap':'round', 'stroke-linejoin':'round', 'aria-hidden':'true' })) svg.setAttribute(key, text);
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', value === 'mixed' ? 'M5 12h14' : 'm5 12 4 4L19 6'); svg.append(path); check.append(svg);
    }
  }

  function makeBulkContext(root, type, scope) {
    const ctx = { root, type, key:scope.key, records:new Map(), selected:new Set(), fullRecords:new Map(), busy:false,
      message:'', disposed:false, run:0, rowChecks:new Map(), query:'', anchorId:null };
    const bar = document.createElement('div'); bar.className = 'anibt-bulk-ui anibt-bulk-toolbar stitch-under';
    if (type !== 'preview') bar.classList.add('anibt-bulk-page-toolbar');
    const label = document.createElement('span'); label.className = 'anibt-bulk-toolbar-label';
    const all = makeBulkCheck('全选资源'); const allText = document.createElement('span'); allText.textContent = '全选';
    label.append(all, allText);
    // 文本区域也可点击；不使用label，避免浏览器再次派发一次checkbox点击。
    allText.addEventListener('click', () => all.click());
    const count = document.createElement('span'); count.className = 'num';
    const nativeCopy = root.querySelector('[data-testid="release-copy-magnet"]') || document.querySelector('[data-testid="release-copy-magnet"]');
    const copy = nativeCopy ? nativeCopy.cloneNode(true) : document.createElement('button');
    for (const attribute of [...copy.attributes]) if (!['class', 'data-slot'].includes(attribute.name)) copy.removeAttribute(attribute.name);
    copy.type = 'button'; copy.classList.add('anibt-bulk-copy');
    if (!nativeCopy) copy.classList.add('btn', 'btn-sm');
    copy.setAttribute('aria-label', '批量复制选中资源的磁力链接');
    const icon = copy.querySelector('svg'); copy.replaceChildren(); if (icon) copy.append(icon);
    const copyText = document.createElement('span'); copyText.textContent = '复制磁力'; copy.append(copyText);
    const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'icobtn icobtn-sm icobtn-ghost';
    clear.textContent = '清空'; clear.setAttribute('aria-label', '清空资源选择');
    const search = document.createElement('div'); search.className = 'anibt-bulk-search';
    const input = document.createElement('input'); input.type = 'search'; input.className = 'anibt-bulk-search-input';
    input.placeholder = '关键词，空格分隔'; input.setAttribute('aria-label', '本组资源关键词');
    input.title = '按标题、画质、格式和字幕搜索；多个关键词须同时匹配。按 Enter 选中匹配资源。';
    const matches = document.createElement('span'); matches.className = 'num anibt-bulk-search-count';
    const selectMatches = document.createElement('button'); selectMatches.type = 'button';
    selectMatches.className = 'icobtn icobtn-sm icobtn-ghost'; selectMatches.textContent = '选中匹配';
    const unselectMatches = document.createElement('button'); unselectMatches.type = 'button';
    unselectMatches.className = 'icobtn icobtn-sm icobtn-ghost'; unselectMatches.textContent = '取消匹配';
    search.append(input, matches, selectMatches, unselectMatches);
    const message = document.createElement('span'); message.className = 'anibt-bulk-message';
    message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
    bar.append(label, count, copy, clear, search, message);
    bar.title = 'Ctrl/⌘ 点选可追加或取消；Shift 连选；Ctrl/⌘＋Shift 追加一段；Ctrl/⌘＋A 全选（搜索框内仍为全选文字）。';
    Object.assign(ctx, { bar, all, allText, count, copy, clear, messageNode:message, input, matches, selectMatches, unselectMatches });
    all.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); void toggleAllBulk(ctx); });
    clear.addEventListener('click', () => { ctx.selected.clear(); ctx.anchorId = null; ctx.message = ''; updateBulkContext(ctx); });
    copy.addEventListener('click', () => { void copyBulkMagnets(ctx); });
    input.addEventListener('input', () => { ctx.query = input.value; ctx.message = ''; updateBulkContext(ctx); });
    input.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') { event.stopPropagation(); return; }
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); void selectBulkMatches(ctx, true); }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); input.value = ''; ctx.query = ''; updateBulkContext(ctx); }
    });
    selectMatches.addEventListener('click', () => { void selectBulkMatches(ctx, true); });
    unselectMatches.addEventListener('click', () => { void selectBulkMatches(ctx, false); });
    ctx.onModifiedClick = event => {
      if (event.button || !(event.ctrlKey || event.metaKey || event.shiftKey)) return;
      const target = event.target instanceof Element ? event.target : event.target.parentElement;
      if (target.closest('button, input, textarea, select, [role="button"], .anibt-rr-act')) return;
      const link = target.closest('a'); if (link && !link.closest('.anibt-rr-title')) return;
      const row = target.closest('[data-testid="release-row"]'); if (!row || !root.contains(row)) return;
      event.preventDefault(); event.stopPropagation(); selectBulkResource(ctx, row.dataset.releaseId, event);
    };
    ctx.onBulkKey = event => {
      if (event.defaultPrevented || event.target.closest('input,textarea,select,[contenteditable="true"]')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault(); event.stopPropagation(); void toggleAllBulk(ctx, true);
      } else if (event.key === ' ' && (event.ctrlKey || event.metaKey || event.shiftKey)) {
        const row = event.target.closest('[data-testid="release-row"]');
        if (row && event.target.matches('.anibt-bulk-check')) {
          event.preventDefault(); event.stopPropagation(); selectBulkResource(ctx, row.dataset.releaseId, event);
        }
      }
    };
    ctx.onBulkMouseDown = event => {
      if (event.button || !event.shiftKey || event.target.closest('button,input,textarea,select,.anibt-rr-act')) return;
      const row = event.target.closest('[data-testid="release-row"]');
      if (row && root.contains(row)) event.preventDefault();
    };
    root.addEventListener('click', ctx.onModifiedClick, true); root.addEventListener('keydown', ctx.onBulkKey);
    root.addEventListener('mousedown', ctx.onBulkMouseDown);
    return ctx;
  }

  function updateBulkContext(ctx) {
    const selectable = [...ctx.records.values()].filter(row => row.hasMagnet);
    const selected = selectable.filter(row => ctx.selected.has(row.id)).length;
    setBulkCheck(ctx.all, selected && selected === selectable.length ? true : selected ? 'mixed' : false);
    ctx.all.disabled = ctx.busy || !selectable.length;
    ctx.clear.disabled = ctx.busy || !selected; ctx.copy.disabled = ctx.busy || !selected;
    const query = normalizedBulkSearch(ctx.query), matches = matchingBulkRecords(ctx);
    ctx.input.disabled = ctx.busy;
    ctx.selectMatches.disabled = ctx.busy || !query;
    ctx.unselectMatches.disabled = ctx.busy || !query;
    const matchText = query ? `匹配 ${matches.length} 条${!ctx.complete && !ctx.fullRecords.size ? '（已加载）' : ''}` : '';
    if (ctx.matches.textContent !== matchText) ctx.matches.textContent = matchText;
    const matchedIds = new Set(matches.map(row => row.id));
    const allLabel = ctx.complete || ctx.fullRecords.size || ctx.type === 'anime' && ctx.animeId ? '全选' : '全选已显示';
    if (ctx.allText.textContent !== allLabel) ctx.allText.textContent = allLabel;
    const text = `已选 ${selected} / ${selectable.length} 条`;
    if (ctx.count.textContent !== text) ctx.count.textContent = text;
    if (ctx.messageNode.textContent !== ctx.message) ctx.messageNode.textContent = ctx.message;
    for (const [row, check] of ctx.rowChecks) {
      const record = ctx.records.get(row.dataset.releaseId);
      check.disabled = ctx.busy || !record?.hasMagnet;
      setBulkCheck(check, ctx.selected.has(row.dataset.releaseId));
      const match = query ? String(matchedIds.has(row.dataset.releaseId)) : null;
      if (match === null) { if (row.hasAttribute('data-bulk-match')) row.removeAttribute('data-bulk-match'); }
      else if (row.dataset.bulkMatch !== match) row.dataset.bulkMatch = match;
    }
  }

  function disposeBulkContext(ctx) {
    ctx.disposed = true; ctx.run++; ctx.controller?.abort(); ctx.bar.remove();
    ctx.groupBar?.remove(); ctx.results?.remove();
    ctx.layout?.classList.remove('anibt-preview-layout');
    if (ctx.groupBar) ctx.mount.classList.remove('anibt-preview-column');
    ctx.header?.classList.remove('anibt-preview-replaced');
    ctx.list?.classList.remove('anibt-preview-replaced');
    ctx.root.removeEventListener('click', ctx.onModifiedClick, true); ctx.root.removeEventListener('keydown', ctx.onBulkKey);
    ctx.root.removeEventListener('mousedown', ctx.onBulkMouseDown);
    for (const [row, check] of ctx.rowChecks) { check.remove(); row.removeAttribute('data-bulk-match'); row.classList.remove('anibt-bulk-row'); bulkRows.delete(row); }
    ctx.rowChecks.clear(); bulkContexts.delete(ctx.root);
  }

  function renderBulkSelection() {
    const roots = new Map([...document.querySelectorAll('[data-testid="anime-expansion-body"]')].map(root => [root, 'preview']));
    if (/^\/anime\/\d+/.test(location.pathname)) {
      for (const root of document.querySelectorAll('section[aria-labelledby="anime-release-groups-title"] section[id^="release-group-"]')) roots.set(root, 'anime');
    } else if (/^\/(?:other-)?release\//.test(location.pathname)) {
      for (const row of document.querySelectorAll('main [data-testid="release-row"]')) {
        const root = row.closest('section'); if (root) roots.set(root, 'related');
      }
    }
    for (const [root, type] of roots) {
      if (!root.isConnected) continue;
      const scope = readBulkScope(root, type);
      let ctx = bulkContexts.get(root);
      if (ctx && (ctx.key !== scope.key || ctx.mount !== scope.mount || ctx.sourceList !== scope.list)) {
        disposeBulkContext(ctx); ctx = null;
      }
      if (!ctx) { ctx = makeBulkContext(root, type, scope); bulkContexts.set(root, ctx); }
      Object.assign(ctx, { mount:scope.mount, sourceList:scope.list, baseKey:scope.baseKey, filter:scope.filter });
      ctx.complete = scope.complete; ctx.animeId = scope.animeId; ctx.total = scope.total;
      ctx.groupId = scope.groupId;
      const allLabel = scope.groupName ? `全选 ${scope.groupName} 的资源` : '全选资源';
      if (ctx.all.getAttribute('aria-label') !== allLabel) ctx.all.setAttribute('aria-label', allLabel);
      if (ctx.type !== 'preview' || !scope.complete || ctx.sourceRows !== scope.allRows || !scope.allRows) {
        ctx.records = new Map();
        for (const item of scope.records) { const row = bulkRecord(item); if (row) ctx.records.set(row.id, row); }
        ctx.sourceRows = scope.allRows;
      }
      for (const [id, row] of ctx.fullRecords) if (!ctx.records.has(id)) ctx.records.set(id, row);
      if (type === 'anime') ctx.records = new Map([...ctx.records].sort((a,b) => b[1].publishedAt-a[1].publishedAt || b[0].localeCompare(a[0])));
      for (const id of ctx.selected) if (!ctx.records.has(id) || !ctx.records.get(id).hasMagnet) ctx.selected.delete(id);
      if (!ctx.bar.isConnected) {
        if (type === 'preview') {
          const head = scope.mount.firstElementChild;
          if (head) head.after(ctx.bar); else scope.mount.append(ctx.bar);
        } else if (type === 'anime' && root.firstElementChild) root.firstElementChild.after(ctx.bar);
        else root.prepend(ctx.bar);
      }
      renderGroupFilter(ctx, scope);
      const rowsRoot = ctx.results || root;
      for (const [row, check] of [...ctx.rowChecks]) if (!row.isConnected || !rowsRoot.contains(row)) {
        check.remove(); row.removeAttribute('data-bulk-match'); row.classList.remove('anibt-bulk-row'); bulkRows.delete(row); ctx.rowChecks.delete(row);
      }
      for (const row of rowsRoot.querySelectorAll('[data-testid="release-row"]')) {
        const label = `选择资源：${row.querySelector('.anibt-rr-title')?.textContent || row.dataset.releaseId}`;
        const existing = ctx.rowChecks.get(row);
        if (existing) { if (existing.getAttribute('aria-label') !== label) existing.setAttribute('aria-label', label); continue; }
        const check = makeBulkCheck(label);
        check.addEventListener('click', event => {
          event.preventDefault(); event.stopPropagation(); selectBulkResource(ctx, row.dataset.releaseId, event);
        });
        row.classList.add('anibt-bulk-row'); row.prepend(check); ctx.rowChecks.set(row, check); bulkRows.add(row);
      }
      updateBulkContext(ctx);
    }
    for (const ctx of [...bulkContexts.values()]) if (!roots.has(ctx.root)) disposeBulkContext(ctx);
  }

  async function ensureBulkRecords(ctx) {
    if (ctx.busy || ctx.disposed) return false;
    if (ctx.type === 'anime' && !ctx.complete && !ctx.fullRecords.size && ctx.animeId) {
      const run = ++ctx.run, controller = new AbortController(); ctx.controller = controller;
      ctx.busy = true; ctx.message = '正在读取完整资源列表…'; updateBulkContext(ctx);
      const timer = setTimeout(() => controller.abort(), 45000);
      try {
        const createQuery = await completeReleaseQuery();
        const result = await createQuery({ animeId:ctx.animeId, groupId:ctx.groupId, releaseCountHint:ctx.total }).queryFn({ signal:controller.signal });
        if (ctx.disposed || run !== ctx.run || controller.signal.aborted || !ctx.root.isConnected || readBulkScope(ctx.root, ctx.type).key !== ctx.key) return false;
        if (!result?.byEpisode) throw new Error('资源列表格式异常');
        const rows = Object.values(result.byEpisode).flat();
        if (ctx.groupId && rows.some(row => row.groupId !== ctx.groupId)) throw new Error('资源列表的字幕组不一致');
        for (const item of rows) {
          const row = bulkRecord(item); if (row) { ctx.fullRecords.set(row.id, row); ctx.records.set(row.id, row); }
        }
        ctx.complete = true;
        ctx.records = new Map([...ctx.records].sort((a,b) => b[1].publishedAt-a[1].publishedAt || b[0].localeCompare(a[0])));
      } catch {
        if (!ctx.disposed && run === ctx.run) ctx.message = '完整列表读取失败，请稍后重试；尚未更改选择。';
        return false;
      } finally { clearTimeout(timer); if (!ctx.disposed && run === ctx.run) { ctx.busy = false; updateBulkContext(ctx); } }
    }
    return !ctx.disposed;
  }

  async function toggleAllBulk(ctx, forceSelect = false) {
    if (ctx.busy || ctx.disposed) return;
    const selectable = [...ctx.records.values()].filter(row => row.hasMagnet);
    if (!forceSelect && (ctx.complete || ctx.fullRecords.size || ctx.type !== 'anime' || !ctx.animeId) && selectable.length && selectable.every(row => ctx.selected.has(row.id))) {
      ctx.selected.clear(); ctx.anchorId = null; ctx.message = ''; updateBulkContext(ctx); return;
    }
    if (!await ensureBulkRecords(ctx)) return;
    ctx.selected = new Set([...ctx.records.values()].filter(row => row.hasMagnet).map(row => row.id));
    ctx.anchorId = null; ctx.message = ''; updateBulkContext(ctx);
  }

  async function selectBulkMatches(ctx, selected) {
    if (!normalizedBulkSearch(ctx.query) || !await ensureBulkRecords(ctx)) return;
    const matches = matchingBulkRecords(ctx);
    for (const row of matches) { if (selected) ctx.selected.add(row.id); else ctx.selected.delete(row.id); }
    ctx.anchorId = null; ctx.message = `${selected ? '已选中' : '已取消'} ${matches.length} 条匹配资源`;
    updateBulkContext(ctx);
  }

  function validMagnet(value) {
    if (typeof value !== 'string' || !/^magnet:\?/i.test(value)) return false;
    try { return new URL(value).searchParams.getAll('xt').some(xt => /^urn:bt(?:ih|mh):[a-z0-9]+$/i.test(xt)); } catch { return false; }
  }

  async function bulkMagnetAddress(record, signal) {
    if (validMagnet(record.magnet)) return record.magnet;
    const key = `${record.kind}:${record.id}`, saved = magnetCache.get(key);
    if (saved && saved.until > Date.now()) return saved.address;
    if (magnetRequests.has(key)) return magnetRequests.get(key);
    const request = (async () => {
      const controller = new AbortController(), abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once:true });
      if (signal.aborted) controller.abort();
      const timer = setTimeout(abort, 15000);
      try {
        const response = await fetch('/api/download-address', { method:'POST', credentials:'same-origin', cache:'no-store',
          headers:{ 'content-type':'application/json', accept:'application/json' },
          body:JSON.stringify({ kind:record.kind, releaseId:record.id, target:'magnet' }), signal:controller.signal });
        if (!response.ok) { const error = new Error(`HTTP ${response.status}`); error.limited = [429,503].includes(response.status); throw error; }
        const address = (await response.json())?.data?.address;
        if (!validMagnet(address)) throw new Error('未返回有效磁力链接');
        magnetCache.set(key, { address, until:Date.now()+60000 }); return address;
      } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
    })();
    magnetRequests.set(key, request);
    try { return await request; } finally { magnetRequests.delete(key); }
  }

  function uniqueBulkMagnets(addresses) {
    const unique = new Map();
    for (const address of addresses) if (validMagnet(address)) {
      const key = new URL(address).searchParams.getAll('xt').map(xt => xt.toLowerCase()).sort().join('|');
      if (!unique.has(key)) unique.set(key, address);
    }
    return [...unique.values()];
  }

  async function copyBulkMagnets(ctx) {
    if (ctx.busy || ctx.disposed) return;
    const records = [...ctx.records.values()].filter(row => row.hasMagnet && ctx.selected.has(row.id));
    if (!records.length) return;
    const run = ++ctx.run, controller = new AbortController(); ctx.controller = controller;
    let next = 0, done = 0, limited = false;
    const addresses = Array(records.length).fill(null);
    ctx.busy = true; ctx.message = `正在获取磁力 0/${records.length}…`; updateBulkContext(ctx);
    try {
      const worker = async () => {
        while (!ctx.disposed && !controller.signal.aborted && !limited && next < records.length) {
          const index = next++;
          try { addresses[index] = await bulkMagnetAddress(records[index], controller.signal); }
          catch (error) { if (error.limited) limited = true; }
          done++; ctx.message = `正在获取磁力 ${done}/${records.length}…`;
          if (!ctx.disposed) updateBulkContext(ctx);
        }
      };
      await Promise.all(Array.from({ length:Math.min(4, threadCount, records.length) }, worker));
      if (ctx.disposed || run !== ctx.run || destroyed || controller.signal.aborted || !ctx.root.isConnected || readBulkScope(ctx.root, ctx.type).key !== ctx.key) return;
      const magnets = uniqueBulkMagnets(addresses), failed = addresses.filter(value => !value).length;
      if (!magnets.length) { ctx.message = limited ? '请求受限，请稍后重试。' : '磁力获取失败，未修改剪贴板，请重试。'; return; }
      const text = magnets.join('\n');
      if (typeof GM_setClipboard === 'function') await GM_setClipboard(text, 'text');
      else await navigator.clipboard.writeText(text);
      ctx.message = `已复制 ${magnets.length} 条磁力${failed ? `，${failed} 条未成功，可重试` : ''}${addresses.filter(Boolean).length > magnets.length ? '（已去重）' : ''}${limited ? '；请求受限，请稍后重试' : ''}`;
    } catch { if (!ctx.disposed && run === ctx.run) ctx.message = '复制失败，请检查剪贴板权限后重试。'; }
    finally { if (!ctx.disposed && run === ctx.run) { ctx.busy = false; updateBulkContext(ctx); } }
  }

  function scrollPreviewStrip(event) {
    if (panel.dataset.preview !== 'true' || panelGrid.scrollWidth <= panelGrid.clientWidth ||
        event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey) return;
    if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? panelGrid.clientWidth : 1;
    event.preventDefault();
    panelGrid.scrollBy({ left:event.deltaY * unit, behavior:'instant' });
  }

  function finishPreview() {
    previewCardToReveal = null;
    releaseNativePanel(); selectedAnime = null; previewHadPanel = false; previewSlot.hidden = true;
    delete panel.dataset.preview;
    // 横向海报条会截短网格的scrollTop，退出预览时恢复切换前的位置。
    const position = gridScrollBeforePreview;
    gridScrollBeforePreview = null;
    cancelAnimationFrame(gridRestoreFrame); gridRestoreFrame = null;
    if (position) {
      const restore = () => panelGrid.scrollTo({ top: position.top, left: position.left, behavior: 'instant' });
      restore();
      // 原站关闭时也可能恢复焦点，下一帧再校正一次，不让焦点滚动覆盖保存的位置。
      gridRestoreFrame = requestAnimationFrame(() => {
        gridRestoreFrame = null;
        if (!destroyed && !panel.hidden && !selectedAnime) restore();
      });
    }
    scheduleDashboard();
  }

  function closePreview() {
    if (selectedAnime) document.querySelector(NATIVE_PANEL)?.querySelector('button[aria-label="关闭"], button[aria-label="Close"]')?.click();
    finishPreview();
  }

  function syncNativePanel() {
    if (panel.hidden || !selectedAnime) return;
    const found = document.querySelector(NATIVE_PANEL);
    if (found) {
      if (nativePanel !== found) { releaseNativePanel(); nativePanel = found; }
      previewHadPanel = true;
      for (let ancestor = nativePanel.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        const css = getComputedStyle(ancestor);
        if (css.contentVisibility !== 'visible' || css.contain !== 'none' || css.transform !== 'none' || css.animationName !== 'none') {
          nativeAncestors.add(ancestor); ancestor.classList.add('anibt-recent-native-ancestor');
        }
      }
      nativePanel.classList.add('anibt-recent-native-panel');
      if (!nativePanel.id) { nativePanel.id = `${panel.id}-native`; nativePanel.dataset.recentOwnedId = 'true'; }
      panel.setAttribute('aria-owns', nativePanel.id);
      positionNativePanel();
    } else if (previewHadPanel) {
      // 原站自己的关闭按钮仍然生效，只收起资源区，保留番剧列表。
      finishPreview();
    } else if (Date.now() > previewDeadline) {
      previewMessage.textContent = '快速预览尚未打开，可再次点击封面重试。';
    }
  }

  function positionNativePanel() {
    if (!nativePanel?.isConnected || panel.hidden) return;
    const box = previewSlot.getBoundingClientRect();
    nativePanel.style.setProperty('--recent-scale', String(PREVIEW_SCALE));
    for (const name of ['top', 'left', 'width', 'height']) {
      const value = name === 'width' || name === 'height' ? box[name] / PREVIEW_SCALE : box[name];
      nativePanel.style.setProperty(`--recent-${name}`, `${value}px`);
    }
  }

  function openAnime(id) {
    const sourceCard = pageAnime().get(id);
    if (!sourceCard) return;
    if (selectedAnime === id && nativePanel?.isConnected) return;
    cancelAnimationFrame(gridRestoreFrame); gridRestoreFrame = null;
    // 在预览内切换番剧时，继续保留最初的网格位置。
    if (!selectedAnime) gridScrollBeforePreview = { top: panelGrid.scrollTop, left: panelGrid.scrollLeft };
    // 用原站按钮触发React事件，不复制资源列表、不重写筛选和下载逻辑。
    document.querySelector(NATIVE_PANEL)?.querySelector('button[aria-label="关闭"], button[aria-label="Close"]')?.click();
    releaseNativePanel(); selectedAnime = id; previewHadPanel = false;
    previewCardToReveal = id;
    previewDeadline = Date.now() + 15000;
    previewSlot.hidden = false; panel.dataset.preview = 'true';
    previewMessage.replaceChildren(document.createTextNode('正在打开原站资源预览…'));
    const trigger = sourceCard.querySelector('.anibt-poster-cover-btn');
    if (trigger) {
      trigger.click();
      // 窄屏站点使用原生抽屉，它自带更高层级和关闭/焦点管理。
      if (trigger.getAttribute('aria-haspopup') === 'dialog') {
        finishPreview();
      }
    } else {
      previewDeadline = Infinity;
      previewMessage.replaceChildren(document.createTextNode('此页面的卡片未提供快速预览。'));
      const link = document.createElement('a'); link.className = 'btn btn-sm';
      link.href = `/anime/${id}`; link.textContent = '查看原站资源详情';
      previewMessage.append(document.createTextNode(' '), link);
    }
    scheduleDashboard();
  }

  function openPanel() {
    if (!panel.hidden) return;
    hideDetails(); lastFocus = document.activeElement;
    panelScroll = { x: scrollX, y: scrollY };
    oldOverflow = { value: document.documentElement.style.getPropertyValue('overflow'), priority: document.documentElement.style.getPropertyPriority('overflow') };
    document.documentElement.style.setProperty('overflow', 'hidden');
    panel.hidden = false; backdrop.hidden = false; fab.setAttribute('aria-expanded', 'true');
    updateDashboard(); closeButton.focus({ preventScroll: true });
  }

  function closePanel() {
    if (panel.hidden) return;
    hideDetails();
    closePreview(); panel.hidden = true; backdrop.hidden = true; fab.setAttribute('aria-expanded', 'false');
    cancelAnimationFrame(gridRestoreFrame); gridRestoreFrame = null;
    if (oldOverflow?.value) document.documentElement.style.setProperty('overflow', oldOverflow.value, oldOverflow.priority);
    else document.documentElement.style.removeProperty('overflow');
    if (panelScroll) window.scrollTo({ left: panelScroll.x, top: panelScroll.y, behavior: 'instant' });
    const focus = lastFocus?.isConnected ? lastFocus : fab; focus.focus({ preventScroll: true });
  }
  fab.addEventListener('click', openPanel); backdrop.addEventListener('click', closePanel); closeButton.addEventListener('click', closePanel);
  const onPanelKey = event => {
    if (panel.hidden || event.defaultPrevented) return;
    // 原站抽屉、筛选对话框和下拉菜单先处理自己的按键。
    if (document.querySelector('[role="dialog"]:not(.anibt-recent-window), [role="menu"], [role="listbox"]')) return;
    if (event.key === 'Escape') { event.preventDefault(); if (selectedAnime) closePreview(); else closePanel(); }
    if (event.key !== 'Tab') return;
    const selector = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex="0"]';
    const elements = [...panel.querySelectorAll(selector), ...(nativePanel?.querySelectorAll(selector) || [])]
      .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
    if (!elements.length) return;
    const first = elements[0], last = elements.at(-1);
    if (event.shiftKey && (document.activeElement === first || !elements.includes(document.activeElement))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || !elements.includes(document.activeElement))) { event.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onPanelKey);
  panelGrid.addEventListener('wheel', scrollPreviewStrip, { passive:false });
  const previewResize = new ResizeObserver(positionNativePanel);
  previewResize.observe(previewSlot); previewResize.observe(panelGrid);
  const dashboardInterval = setInterval(() => {
    if (document.hidden) return;
    if (pending.size && !activeWorkers && Date.now() >= pausedUntil) void pump();
    if (!panel.hidden || Date.now() < pausedUntil) scheduleDashboard();
  }, 1000);

  // 独立挂在body上，避免封面的overflow和content-visibility裁掉提示框。
  const tooltip = document.createElement('div');
  tooltip.className = 'anibt-recent-tooltip';
  tooltip.id = `anibt-recent-details-${Math.random().toString(36).slice(2)}`;
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  document.body.append(tooltip);
  let activeDetails = null;
  let hideTimer;

  function hideDetails() {
    clearTimeout(hideTimer);
    activeDetails?.badge?.removeAttribute('aria-describedby');
    activeDetails?.badge?.setAttribute('aria-expanded', 'false');
    activeDetails = null;
    tooltip.hidden = true;
  }

  function positionDetails() {
    if (!activeDetails) return;
    const badge = activeDetails.badge;
    if (!badge?.isConnected || badge.hidden) { hideDetails(); return; }
    const rect = badge.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight || !rect.width) { hideDetails(); return; }
    const box = tooltip.getBoundingClientRect();
    const left = Math.max(12, Math.min(rect.right - box.width, innerWidth - box.width - 12));
    const top = rect.bottom + 8 + box.height <= innerHeight - 12
      ? rect.bottom + 8 : Math.max(12, rect.top - box.height - 8);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function showDetails(state) {
    if (!state.detailsText || state.badge?.hidden) return;
    clearTimeout(hideTimer);
    if (activeDetails !== state) hideDetails();
    activeDetails = state;
    drawDetails(state);
    tooltip.hidden = false;
    state.badge.setAttribute('aria-describedby', tooltip.id);
    state.badge.setAttribute('aria-expanded', 'true');
    positionDetails();
  }

  function scheduleHide() { clearTimeout(hideTimer); hideTimer = setTimeout(hideDetails, 180); }
  tooltip.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  tooltip.addEventListener('pointerleave', scheduleHide);
  const onOutsideClick = event => {
    if (activeDetails && !tooltip.contains(event.target) && !activeDetails.badge?.contains(event.target)) hideDetails();
  };
  const onEscape = event => { if (event.key === 'Escape') hideDetails(); };
  document.addEventListener('pointerdown', onOutsideClick, true);
  document.addEventListener('keydown', onEscape);

  function drawDetails(state) {
    tooltip.replaceChildren();
    if (!state.detailsModel) { tooltip.textContent = state.detailsText; return; }
    const { intro, groups, tail } = state.detailsModel;
    for (const text of intro) {
      const line = document.createElement('div');
      line.textContent = text;
      tooltip.append(line);
    }
    for (const group of groups) {
      const line = document.createElement('div');
      line.className = 'anibt-recent-group';
      for (const [text, className] of [[group.countLabel, ''], [group.languageLabel, 'anibt-recent-language'],
        [group.sizeLabel, group.hasSize ? 'anibt-recent-size' : 'anibt-recent-size-unknown']]) {
        if (!text) continue;
        const span = document.createElement('span');
        span.className = className;
        span.textContent = text;
        line.append(span);
      }
      tooltip.append(line);
    }
    for (const text of tail) {
      const line = document.createElement('div');
      line.className = 'anibt-recent-note';
      line.textContent = text;
      tooltip.append(line);
    }
  }

  function setDetails(state, text, model = null) {
    if (state.detailsText === text && state.badge.hasAttribute('aria-label')) return;
    state.detailsText = text;
    state.detailsModel = model;
    // 不使用浏览器原生title，悬停时立即展示可控的分组明细。
    state.badge.removeAttribute('title');
    state.badge.setAttribute('aria-label', text);
    if (activeDetails === state) showDetails(state);
  }

  // 只解析 XML 数据，绝不将 RSS 的 HTML 简介插入页面。
  function parseFeed(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'rss') {
      throw new Error('RSS 格式异常，可能是验证页或网站接口已变化');
    }
    const items = [...doc.querySelectorAll('channel > item')];
    const records = [];
    const seen = new Set();
    for (const item of items) {
      const field = name => item.getElementsByTagNameNS(NS, name)[0]?.textContent?.trim() || '';
      const id = field('releaseId') || item.querySelector('guid')?.textContent?.trim();
      const at = Date.parse(item.querySelector('pubDate')?.textContent || '');
      const group = field('groupName');
      const slug = field('groupSlug');
      if (!id || !Number.isFinite(at) || !group || !slug) {
        throw new Error('资源缺少 ID、发布时间或资源组字段，已停止统计以避免误报');
      }
      if (!seen.has(id)) {
        const language = [...item.getElementsByTagNameNS(NS, 'language')].flatMap(node =>
          node.textContent.trim().toUpperCase().split(/[\s,+&/]+/)).filter(Boolean);
        const subtitle = field('subtitle').toUpperCase();
        const bytes = Number(field('fileSize') || item.querySelector('enclosure')?.getAttribute('length'));
        const fileSize = Number.isFinite(bytes) && bytes > 0 ? bytes : null;
        records.push({ id, at, group, slug, language, subtitle, fileSize });
        seen.add(id);
      }
    }
    records.sort((a, b) => b.at - a.at);
    return { records, size: items.length };
  }

  // 串行分配启动时刻，而不是让多个线程同时睡眠后一起发请求。
  function waitForRequestSlot(json) {
    const slot = requestGate.then(async () => {
      while (!destroyed) {
        const readyAt = Math.max(nextRequestAt, json ? nextGroupRequestAt : 0, pausedUntil);
        const delay = readyAt - Date.now();
        if (delay <= 0) break;
        await sleep(Math.min(delay, 1000)); // 等待期间也复核其它线程触发的退避。
      }
      if (destroyed) throw new Error('脚本已停止');
      nextRequestAt = Date.now() + REQUEST_INTERVAL;
      if (json) nextGroupRequestAt = Date.now() + GROUP_INTERVAL;
    });
    requestGate = slot.catch(() => {});
    return slot;
  }

  // 全部线程共用节流和429/503退避。
  async function request(path, json = false) {
    const endpoint = new URL(path, location.origin);
    if (endpoint.origin !== location.origin) throw new Error('仅允许访问本站公开接口');
    await waitForRequestSlot(json);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(endpoint.href, {
        credentials: 'same-origin', signal: controller.signal,
        headers: { Accept: json ? 'application/json' : 'application/xml,text/xml;q=0.9' }
      });
      if (response.status === 429 || response.status === 503) {
        const retry = response.headers.get('retry-after');
        const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry || '') - Date.now();
        pausedUntil = Math.max(pausedUntil, Date.now() + Math.max(60000, Number.isFinite(delay) ? delay : 0));
      }
      if (!response.ok) throw new Error(`公开接口返回 HTTP ${response.status}`);
      return json ? await response.json() : await response.text();
    } finally { clearTimeout(timeout); }
  }

  function feedPath(id, slug) {
    const query = new URLSearchParams({ bgmId: id, limit: '100' });
    if (slug) query.set('groupSlug', slug);
    return `/rss/anime.xml?${query}`;
  }

  // 直接复用当前站点最新资源列表的查询函数，让站点处理序列化、游标和部署版本。
  // 不写死_serverFn哈希，也不读取账号、订阅或其它用户数据。
  async function discoverNativeAdapter(marker = '.magnets.latestPage(') {
    const urls = new Set([
      ...[...document.querySelectorAll('link[rel="modulepreload"]')].map(link => link.href),
      ...[...document.querySelectorAll('script[type="module"][src]')].map(script => script.src),
      ...performance.getEntriesByType('resource').map(entry => entry.name)
    ]);
    let lastError;
    for (const raw of urls) {
      let url;
      try { url = new URL(raw, location.origin); } catch { continue; }
      // AniBT can serve its own modules from its asset CDN. Only trust these two HTTPS origins.
      if ((url.origin !== location.origin && url.origin !== 'https://assets.anibt.net') ||
          !/^\/assets\/(?:index|app-shared)-[\w-]+\.js$/.test(url.pathname)) continue;
      try {
        const module = await import(url.href);
        const createQuery = Object.values(module).find(value => typeof value === 'function' &&
          Function.prototype.toString.call(value).includes(marker));
        if (createQuery) return createQuery;
      } catch (error) { lastError = error; }
    }
    throw new Error(lastError?.message || '当前页面未提供可复用的资源查询模块');
  }

  function getNativeAdapter() {
    if (!nativeAdapterPromise) {
      let timer;
      nativeAdapterPromise = Promise.race([
        discoverNativeAdapter(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('资源查询模块加载超时')), 10000); })
      ]).catch(error => {
        console.warn('[AniBT 更新红点] 原站查询模块不可用，回退公开RSS：', error.message);
        return null;
      }).finally(() => clearTimeout(timer));
    }
    return nativeAdapterPromise;
  }

  function nativeCardId(card) {
    const image = card.querySelector('.anibt-poster-cover img, img[src*="/anime_covers/"]');
    const raw = image?.currentSrc || image?.getAttribute('src');
    if (!raw) return null;
    try {
      const url = new URL(raw, location.href);
      if (url.hostname !== 'r2.anibt.net') return null;
      return url.pathname.match(/^\/anime_covers\/([\w-]{1,128})\//)?.[1] || null;
    } catch { return null; }
  }

  function normalizeBatchRow(item) {
    const row = item?.release;
    if (!row || typeof row.id !== 'string' || !row.id || !Number.isFinite(row.publishedAt)) throw new Error('原站最新资源字段异常');
    const id = Number.isSafeInteger(item.animeBgmId) && item.animeBgmId > 0
      ? String(item.animeBgmId) : row.animeId ? `native:${row.animeId}` : null;
    if (!id) return null;
    if (typeof row.groupId !== 'string' || !row.groupId || typeof item.groupName !== 'string' || !item.groupName.trim()) {
      return { anime:id, record:null };
    }
    return { anime: id, record: { id: row.id, at: row.publishedAt, group: item.groupName,
      slug: typeof item.groupSlug === 'string' && item.groupSlug ? item.groupSlug : `native:${row.groupId}`,
      language: Array.isArray(row.language) ? row.language.filter(value => typeof value === 'string').map(value => value.toUpperCase()) : [],
      subtitle: typeof row.subtitle === 'string' ? row.subtitle.toUpperCase() : '',
      fileSize: Number.isFinite(row.fileSize) && row.fileSize > 0 ? row.fileSize : null } };
  }

  async function collectBatch(createQuery) {
    const cutoff = Date.now() - 49 * HOUR;
    const records = new Map(), cursors = new Set();
    let cursor = null, complete = false, pages = 0;
    // 只有覆盖整个时间窗或读到列表末尾，才能把没有匹配资源的番剧判为零更新。
    while (pages < 30 && !destroyed) {
      while (!destroyed && Date.now() < pausedUntil) await sleep(Math.min(1000, pausedUntil - Date.now()));
      if (destroyed) break;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      let result;
      try {
        const options = createQuery({ search: '', filters: { resolution: [], language: [], format: [], subtitle: [] },
          sort: { field: 'publishedAt', order: 'desc' }, cursor });
        if (typeof options?.queryFn !== 'function') throw new Error('原站查询函数格式已变化');
        result = await options.queryFn({ signal: controller.signal });
      } finally { clearTimeout(timer); }
      pages++;
      if (!Array.isArray(result?.page) || typeof result.isDone !== 'boolean') throw new Error('原站最新资源列表格式异常');
      let oldest = Infinity, previous = Infinity;
      for (const item of result.page) {
        const normalized = normalizeBatchRow(item);
        const at = item.release.publishedAt;
        if (at > previous) throw new Error('原站最新资源排序异常');
        previous = at; oldest = Math.min(oldest, at);
        if (normalized && at >= cutoff) records.set(item.release.id, normalized);
      }
      if (result.isDone || oldest < cutoff) { complete = true; break; }
      if (!result.page.length || typeof result.continueCursor !== 'string' || !result.continueCursor || cursors.has(result.continueCursor)) {
        throw new Error('原站最新资源游标不完整');
      }
      cursor = result.continueCursor; cursors.add(cursor);
    }
    if (destroyed) throw new Error('脚本已停止');
    if (!complete) throw new Error('批量资源未覆盖完整时间窗');
    const now = Date.now();
    // 海报墙会先挂载首屏，再分批增加卡片。保留时间窗内的轻量索引，后续卡片也能命中。
    const index = new Map();
    for (const { anime, record } of records.values()) {
      if (!index.has(anime)) index.set(anime, []);
      index.get(anime).push(record);
    }
    return (id, nativeId) => {
      const rows = [...(index.get(id) || []), ...(nativeId ? index.get(`native:${nativeId}`) || [] : [])];
      if (rows.includes(null)) return null;
      rows.sort((a,b) => b.at - a.at);
      return { fetchedAt:now, records:rows, uncertain:[], source:'native-batch', batchPages:pages };
    };
  }

  function getBatch() {
    if (!batchPromise) batchPromise = (async () => {
      const createQuery = await getNativeAdapter();
      return createQuery ? collectBatch(createQuery) : null;
    })().catch(error => {
      const message = error?.message || error?.code || error?.error?.message || '原站批量查询失败';
      const status = Number(error?.status || error?.statusCode || error?.response?.status);
      if (status === 429 || status === 503 || /RATE.?LIMIT|TOO_MANY_REQUESTS|SEARCH_UNAVAILABLE|HTTP[^\d]*(429|503)/i.test(message)) {
        const retry = error?.response?.headers?.get?.('retry-after') || error?.retryAfter;
        const delay = /^\d+$/.test(String(retry)) ? Number(retry) * 1000 : Date.parse(retry || '') - Date.now();
        pausedUntil = Math.max(pausedUntil, Date.now() + Math.max(60000, Number.isFinite(delay) ? delay : 0));
      }
      if (!destroyed) console.warn('[AniBT 更新红点] 批量查询未完成，回退逐番剧RSS：', message);
      return null;
    });
    return batchPromise;
  }

  async function load(id) {
    const batch = await getBatch();
    if (destroyed) throw new Error('脚本已停止');
    const nativeId = batch && [...states.values()].find(state => state.id === id)?.nativeId;
    return batch?.(id, nativeId) || loadRSS(id);
  }

  // 公开接口回退：未完整覆盖的分组记录时间边界，避免把截断数据当作精确数量。
  async function loadRSS(id) {
    const base = await request(feedPath(id)).then(parseFeed);
    const oldest = base.records.at(-1)?.at ?? 0;
    let records = base.records;
    const uncertain = [];
    if (base.size >= 100 && oldest >= Date.now() - 48 * HOUR) {
      try {
        const result = await request(`/api/anime/groups?bgmId=${encodeURIComponent(id)}`, true);
        const groups = result?.data?.groups;
        if (result.ok !== true || !Array.isArray(groups)) throw new Error('字幕组接口格式异常');
        const merged = new Map(records.map(row => [row.id, row]));
        for (const group of groups) {
          if (!Array.isArray(group.items) || typeof group.slug !== 'string' || !group.name ||
              !Number.isFinite(group.totalReleases)) throw new Error('字幕组字段不完整');
          const items = group.items.map(row => {
            if (!row.releaseId || !Number.isFinite(row.publishedAt)) throw new Error('字幕组资源字段异常');
            return { id: row.releaseId, at: row.publishedAt, group: group.name, slug: group.slug,
              language: Array.isArray(row.language) ? row.language.map(value => String(value).toUpperCase()) : [],
              subtitle: typeof row.subtitle === 'string' ? row.subtitle.toUpperCase() : '',
              fileSize: Number.isFinite(row.size) && row.size > 0 ? row.size : null };
          }).sort((a, b) => b.at - a.at);
          for (const row of items) merged.set(row.id, row);
          const boundary = items.at(-1)?.at ?? 0;
          if (group.totalReleases > items.length && (!items.length || boundary >= Date.now() - 48 * HOUR)) {
            const feed = await request(feedPath(id, group.slug)).then(parseFeed);
            for (const row of feed.records) merged.set(row.id, row);
            if (feed.size >= 100 && group.totalReleases > feed.records.length) {
              uncertain.push({ slug: group.slug, before: feed.records.at(-1)?.at ?? Date.now() });
            }
          }
        }
        records = [...merged.values()];
        // 若分组接口有遗漏，保守地保留全局边界。
        const known = new Set(groups.map(group => group.slug));
        if (base.records.some(row => !known.has(row.slug))) uncertain.push({ slug: '*', before: oldest });
      } catch (error) {
        uncertain.push({ slug: '*', before: oldest });
        console.warn('[AniBT 更新红点] 补查未完成，显示数量下限：', error.message);
      }
    }
    return {
      fetchedAt: Date.now(),
      records: records.filter(row => row.at >= Date.now() - 49 * HOUR),
      uncertain, source: 'rss'
    };
  }

  function validEntry(entry) {
    return entry && Number.isFinite(entry.fetchedAt) && Array.isArray(entry.records) &&
      Array.isArray(entry.uncertain) && entry.records.every(row => row && typeof row.id === 'string' &&
        typeof row.group === 'string' && typeof row.slug === 'string' && Number.isFinite(row.at) &&
        Array.isArray(row.language) && row.language.every(value => typeof value === 'string') &&
        typeof row.subtitle === 'string' && (row.fileSize === null || (Number.isFinite(row.fileSize) && row.fileSize > 0))) &&
      entry.uncertain.every(row => row && typeof row.slug === 'string' && Number.isFinite(row.before));
  }

  function summarize(entry, now = Date.now()) {
    const gate = now - SHOW_HOURS * HOUR;
    const cutoff = now - hours * HOUR;
    const recent = entry.records.filter(row => row.at > cutoff && row.at <= now);
    const show = recent.some(row => row.at > gate);
    const groups = new Map();
    for (const row of recent) {
      const group = groups.get(row.slug) || { name: row.group, count: 0, chinese: new Set(),
        maxChineseSize: 0, missingChineseSize: false, unknownSubtitle: false };
      group.count++;
      const subtitleKnown = ['INTERNAL', 'EMBEDDED', 'EXTERNAL'].includes(row.subtitle);
      const languages = Array.isArray(row.language) ? row.language : [];
      const chinese = subtitleKnown ? languages.filter(value => value === 'CHS' || value === 'CHT') : [];
      for (const value of chinese) group.chinese.add(value);
      if (chinese.length) {
        if (Number.isFinite(row.fileSize) && row.fileSize > 0) group.maxChineseSize = Math.max(group.maxChineseSize, row.fileSize);
        else group.missingChineseSize = true;
      } else if (row.subtitle !== 'NONE' && (!subtitleKnown || !languages.length)) group.unknownSubtitle = true;
      groups.set(row.slug, group);
    }
    const partial = entry.uncertain.some(row => row.before > cutoff);
    const unknownGroups = entry.uncertain.some(row => row.slug === '*' && row.before > cutoff);
    return { show, total: recent.length, groups, partial, unknownGroups,
      hasChinese: [...groups.values()].some(group => group.chinese.size > 0),
      latest: recent.length ? Math.max(...recent.map(row => row.at)) : 0 };
  }

  function formatSize(bytes) {
    const unit = bytes >= 1024 ** 3 ? 'G' : 'M';
    return `${Number((bytes / (unit === 'G' ? 1024 ** 3 : 1024 ** 2)).toFixed(2))} ${unit}`;
  }

  function groupDetails(slug, group, entry) {
    const partial = entry.uncertain.some(row => (row.slug === '*' || row.slug === slug) && row.before > Date.now() - hours * HOUR);
    const labels = [['CHS', '简中'], ['CHT', '繁中']].filter(([key]) => group.chinese.has(key)).map(([, text]) => text);
    const languageLabel = labels.length ? labels.join('／') : group.unknownSubtitle ? '字幕未标注' : '无中文字幕';
    const hasSize = group.chinese.size > 0 && group.maxChineseSize > 0;
    // 缺失体积或被截断时只报告已知最大值，不冒充完整的最大值。
    const sizeLabel = hasSize ? `${partial || group.missingChineseSize ? '已知最大中字' : '最大中字'}：${formatSize(group.maxChineseSize)}`
      : group.chinese.size ? '中字体积未标注' : '';
    return { countLabel: `${group.name}：${partial ? '≥' : ''}${group.count} 条`,
      languageLabel: `${languageLabel}${partial ? '（已知）' : ''}`, sizeLabel, hasSize };
  }

  function badgeFor(state) {
    if (!state.badge?.isConnected) {
      state.badge = document.createElement('span');
      state.badge.className = 'sticker num anibt-recent-badge';
      state.badge.tabIndex = 0;
      state.badge.setAttribute('role', 'button');
      state.badge.setAttribute('aria-expanded', 'false');
      state.badge.addEventListener('pointerenter', () => showDetails(state));
      state.badge.addEventListener('pointerleave', scheduleHide);
      state.badge.addEventListener('focus', () => showDetails(state));
      state.badge.addEventListener('blur', scheduleHide);
      // 角标本身不触发抽屉；封面其它区域维持原有点击行为。
      state.badge.addEventListener('click', event => { event.stopPropagation(); event.preventDefault(); showDetails(state); });
      state.badge.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.stopPropagation(); event.preventDefault(); showDetails(state);
        }
      });
      state.anchor.classList.add('anibt-recent-anchor');
      state.anchor.append(state.badge);
    }
    return state.badge;
  }

  function render(card, state = states.get(card)) {
    if (!state) return;
    const entry = validEntry(cache[state.id]) ? cache[state.id] : null;
    const fail = failures.get(state.id);
    if (!entry) {
      if (fail) {
        const badge = badgeFor(state);
        badge.hidden = false;
        badge.dataset.error = 'true';
        badge.textContent = '?';
        setDetails(state, `更新数量暂时无法查询：${fail.message}。刷新网页后重试。`);
      } else if (state.badge) { state.badge.hidden = true; if (activeDetails === state) hideDetails(); }
      return;
    }
    const summary = summarize(entry);
    if (!summary.show) {
      if (state.badge) state.badge.hidden = true;
      if (activeDetails === state) hideDetails();
      return;
    }
    const badge = badgeFor(state);
    badge.hidden = false;
    badge.dataset.error = 'false';
    badge.dataset.chinese = String(summary.hasChinese);
    const label = `${summary.unknownGroups ? '≥' : ''}${summary.groups.size}组·${summary.partial ? '≥' : ''}${summary.total}条`;
    if (badge.textContent !== label) badge.textContent = label;
    const intro = [`最近 ${hours} 小时：${summary.unknownGroups ? '至少 ' : ''}${summary.groups.size} 个资源组，${summary.partial ? '至少 ' : ''}${summary.total} 条资源`,
      `显示条件：最近 ${SHOW_HOURS} 小时内有资源发布`];
    const groups = [...summary.groups.entries()].sort((a, b) => b[1].count - a[1].count)
      .map(([slug, group]) => groupDetails(slug, group, entry));
    const tail = [
      `最近发布：${new Date(summary.latest).toLocaleString()}`,
      `查询时间：${new Date(entry.fetchedAt).toLocaleTimeString()}`];
    if (summary.partial) tail.push('接口条数上限或补查失败，以上为已确认数量的下限。');
    if (fail) tail.push('本次查询失败，显示缓存数据；刷新网页后重试。');
    else if (!queried.has(state.id)) tail.push('当前为缓存数据，正在查询本页最新结果。');
    const text = [...intro, ...groups.map(group => [group.countLabel, group.languageLabel, group.sizeLabel].filter(Boolean).join(' · ')), ...tail].join('\n');
    setDetails(state, text, { intro, groups, tail });
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const entries = Object.entries(cache).filter(([, entry]) => validEntry(entry) &&
        Date.now() - entry.fetchedAt < 6 * HOUR).sort((a, b) => b[1].fetchedAt - a[1].fetchedAt).slice(0, 400);
      // 保持内存缓存对象的身份，避免定时保存与正在等待的查询互相覆盖。
      const keep = new Set(entries.map(([id]) => id));
      for (const id of Object.keys(cache)) if (!keep.has(id)) delete cache[id];
      try { GM_setValue(CACHE_KEY, JSON.stringify(cache)); } catch (error) { console.warn('[AniBT 更新红点] 缓存保存失败', error); }
    }, 500);
  }

  function queuedId() {
    // 先查正在看的封面，再补查整页；滚动时不用等待旧队列清空。
    for (const card of visible) {
      const id = states.get(card)?.id;
      if (pending.has(id)) return id;
    }
    return pending.values().next().value;
  }

  async function worker() {
      while (pending.size && !queryFinished && !destroyed && !document.hidden && Date.now() >= pausedUntil && activeWorkers <= threadCount) {
        const id = queuedId();
        pending.delete(id);
        if (![...states].some(([card, state]) => state.id === id && card.isConnected)) continue;
        if (inFlight.has(id) || queried.has(id)) continue;
        inFlight.add(id);
        try {
          // 必须先 await，再取得当前 cache 的引用；用户清缓存也可能替换对象。
          const entry = await load(id);
          if (destroyed) break;
          cache[id] = entry;
          failures.delete(id);
          save();
        } catch (error) {
          if (destroyed) break;
          failures.set(id, { message: error.message });
          console.warn(`[AniBT 更新红点] ${id} 查询失败：`, error.message);
        } finally {
          inFlight.delete(id);
          if (!destroyed) queried.add(id);
          scheduleDashboard();
        }
        for (const [card, state] of states) if (state.id === id && card.isConnected) render(card);
      }
  }

  function pump() {
    if (!destroyed && !queryFinished) {
      if (queryTargets.size && !activeWorkers && !pending.size && !inFlight.size &&
          [...queryTargets].every(id => queried.has(id))) {
        queryFinished = true;
        scheduleDashboard();
      }
    }
    if (queryFinished) return Promise.allSettled([...workers]);
    if (destroyed || document.hidden || Date.now() < pausedUntil) return Promise.allSettled([...workers]);
    while (activeWorkers < threadCount && pending.size) {
      activeWorkers++;
      const task = worker();
      workers.add(task);
      void task.catch(error => console.warn('[AniBT 更新红点] 查询任务异常', error)).finally(() => {
        workers.delete(task);
        activeWorkers--;
        scheduleDashboard();
        void pump();
      });
    }
    return Promise.allSettled([...workers]);
  }

  function updateVisible() {
    visible.clear();
    for (const card of states.keys()) {
      if (!card.isConnected) continue;
      const rect = card.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.bottom >= -250 && rect.top <= innerHeight + 250 &&
          rect.right > 0 && rect.left < innerWidth) visible.add(card);
    }
  }

  function cardId(card) {
    // 时间表的链接在卡片内部；海报墙的卡片本身就是链接。
    const link = card.matches('a[href*="/anime/"]') ? card : card.querySelector('a[href*="/anime/"]');
    return (link?.getAttribute('href') || '').match(/\/anime\/(\d+)(?:[/?#]|$)/)?.[1];
  }

  function scan() {
    if (destroyed) return;
    if (lastRoute !== location.href) {
      closePanel(); lastRoute = location.href; libraryCards.clear(); libraryBadgeStates.clear(); panelGrid.replaceChildren();
      batchPromise = null;
    }
    for (const [card, state] of states) {
      if (!card.isConnected) { if (activeDetails === state) hideDetails(); visible.delete(card); states.delete(card); continue; }
      const id = cardId(card);
      if (id !== state.id || !state.anchor.isConnected) {
        if (activeDetails === state) hideDetails();
        state.badge?.remove(); visible.delete(card); states.delete(card);
      }
    }
    for (const card of document.querySelectorAll(CARD_SELECTOR)) {
      if (ui.contains(card)) continue;
      if (states.has(card)) continue;
      const id = cardId(card);
      const anchor = card.querySelector('.anibt-poster-art') || card.querySelector('.anibt-poster-cover')?.parentElement;
      if (!id || !anchor) continue;
      states.set(card, { id, nativeId: nativeCardId(card), anchor, badge: null });
    }
    refreshVisible();
  }
  const mutation = new MutationObserver(changes => {
    if (!panel.hidden && selectedAnime) syncNativePanel();
    // 自己新增或更新角标不触发重复扫描。
    if (!changes.some(change => !(change.target.nodeType === 1 ? change.target : change.target.parentElement)?.closest?.('.anibt-bulk-ui, .anibt-recent-badge, .anibt-recent-group-badge, .anibt-recent-tooltip, .anibt-recent-ui') &&
      (change.type === 'attributes' || change.type === 'characterData' || [...change.addedNodes, ...change.removedNodes].some(node =>
        node.nodeType === 1 && !node.classList.contains('anibt-bulk-ui') && !node.classList.contains('anibt-recent-badge') && !node.classList.contains('anibt-recent-group-badge') && !node.classList.contains('anibt-recent-tooltip'))))) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 120);
  });
  mutation.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'aria-label'] });

  function refreshVisible() {
    // 季度切换和延迟加载会在首批完成后增加卡片。整批入队，只启动一次调度。
    queryTargets.clear();
    for (const [card, state] of states) if (card.isConnected) queryTargets.add(state.id);
    for (const id of pending) if (!queryTargets.has(id)) pending.delete(id);
    for (const id of queryTargets) if (!queried.has(id) && !inFlight.has(id)) pending.add(id);
    if (pending.size) {
      queryFinished = false;
      updateVisible();
    }
    for (const [card, state] of states) {
      const entry = cache[state.id];
      const stamp = Math.floor(Date.now() / 15000);
      if (state.rendered === entry && state.period === stamp && state.badge?.isConnected) continue;
      render(card);
      state.rendered = entry; state.period = stamp;
    }
    scheduleDashboard();
    void pump();
  }

  function registerModeMenu() {
    if (modeMenu !== undefined && typeof GM_unregisterMenuCommand === 'function') GM_unregisterMenuCommand(modeMenu);
    modeMenu = GM_registerMenuCommand(`统计最近 ${hours} 小时（点击切换为 ${hours === 24 ? 48 : 24} 小时）`, () => {
      hours = hours === 24 ? 48 : 24;
      GM_setValue(MODE_KEY, hours);
      for (const card of states.keys()) render(card);
      scheduleDashboard();
      registerModeMenu();
    });
  }
  registerModeMenu();

  function setThreadCount(value) {
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1 || count > MAX_THREADS) return false;
    threadCount = count;
    GM_setValue(THREAD_KEY, threadCount);
    registerThreadMenu();
    scheduleDashboard();
    void pump();
    return true;
  }

  function registerThreadMenu() {
    if (threadMenu !== undefined && typeof GM_unregisterMenuCommand === 'function') GM_unregisterMenuCommand(threadMenu);
    threadMenu = GM_registerMenuCommand(`并发线程数：${threadCount}（点击设置）`, () => {
      const input = window.prompt(`设置并发查询线程数（1～${MAX_THREADS}）。\n默认自动批量获取；逐番剧回退时使用此并发数。\n1为单线程，默认${DEFAULT_THREADS}线程。修改后立即生效并自动保存。`, String(threadCount));
      if (input === null) return;
      if (!/^\d+$/.test(input.trim()) || !setThreadCount(input.trim())) {
        window.alert(`请输入 1～${MAX_THREADS} 之间的整数。`);
      }
    });
  }
  registerThreadMenu();
  GM_registerMenuCommand('反馈问题 · GitHub Issues', () => window.open(feedback.href, '_blank', 'noopener,noreferrer'));
  GM_registerMenuCommand('刷新网页并重新查询', () => location.reload());
  GM_registerMenuCommand('清空更新数量缓存并刷新网页', () => {
    cache = {};
    failures.clear();
    GM_setValue(CACHE_KEY, '{}');
    location.reload();
  });

  const interval = setInterval(() => { if (!document.hidden) scan(); }, 15000);
  const onVisibility = () => { if (!document.hidden) scan(); };
  let scrollTimer;
  const onScroll = () => {
    if (activeDetails) positionDetails();
    if (!panel.hidden) positionNativePanel();
    if (scrollTimer || !pending.size) return;
    scrollTimer = setTimeout(() => { scrollTimer = null; if (!document.hidden && pending.size) updateVisible(); }, 150);
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });
  window.addEventListener('resize', onScroll, { passive: true });
  scan();

  // 浏览器实际运行验证可通过私有事件清理本脚本；不修改网站的全局 API。
  window.addEventListener('anibt-recent-updates:dispose', () => {
    closePanel();
    destroyed = true;
    for (const ctx of [...bulkContexts.values()]) disposeBulkContext(ctx);
    magnetCache.clear();
    mutation.disconnect(); clearInterval(interval);
    clearTimeout(saveTimer); clearTimeout(scanTimer); clearTimeout(scrollTimer); clearTimeout(dashboardTimer);
    clearInterval(dashboardInterval); previewResize.disconnect();
    panelGrid.removeEventListener('wheel', scrollPreviewStrip);
    document.removeEventListener('keydown', onPanelKey);
    releaseNativePanel(); ui.remove();
    for (const row of [...decoratedGroupRows]) clearGroupRow(row);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll);
    document.removeEventListener('pointerdown', onOutsideClick, true);
    document.removeEventListener('keydown', onEscape);
    hideDetails(); tooltip.remove();
    for (const state of states.values()) { state.badge?.remove(); state.anchor.classList.remove('anibt-recent-anchor'); }
    states.clear(); visible.clear(); pending.clear(); style.remove();
  }, { once: true });
})();
