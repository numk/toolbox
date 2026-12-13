// ==UserScript==
// @name         时间线广告屏蔽 (cellInnerDiv)
// @namespace    https://tampermonkey.net/
// @version      1.1.1
// @description  识别 X 时间线和帖子详情页的广告来源链接和页眉广告标签，兼容新旧布局、动态加载与节点复用
// @match        https://x.com/*
// @match        https://twitter.com/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/numk/toolbox/refs/heads/main/tampermonkey/304-X%E6%97%B6%E9%97%B4%E7%BA%BF%E5%B9%BF%E5%91%8A%E5%B1%8F%E8%94%BD.js
// @downloadURL  https://raw.githubusercontent.com/numk/toolbox/refs/heads/main/tampermonkey/304-X%E6%97%B6%E9%97%B4%E7%BA%BF%E5%B9%BF%E5%91%8A%E5%B1%8F%E8%94%BD.js
// ==/UserScript==

(function () {
  'use strict';

  const DEBUG = false;   // 开启后用红框和控制台日志核对命中情况，保留卡片高度
  const FAST_CSS = true; // 保留旧版时间线的曝光像素预隐藏规则
  const LEGACY = 'div[data-testid="cellInnerDiv"]';
  // 首页的卡片紧挨 li，详情页的卡片外还有多层容器。只折叠帖子自身。
  const MODERN = 'li[data-index] div[role="article"]';
  const CELL = LEGACY + ', ' + MODERN;
  const MARK = 'data-tm-ad';
  const WATCH = CELL + ', [' + MARK + ']';
  const PIXEL = '[data-testid="placementTracking"], [data-testid$="impression-pixel"]';
  const labels = new Set([
    '广告', '廣告', '推广', '推廣', 'Ad', 'Promoted', 'プロモーション',
    '광고', 'Реклама', 'Anzeige', 'Publicidad', 'Sponsorisé'
  ]);

  function installStyle() {
    const debug = 'outline:3px solid red !important; outline-offset:-3px !important;';
    const hide = 'display:none !important;';
    // 保留 li 和它的定位。给虚拟列表留 1px 可测量的高度，避免整张广告占位。
    const collapse = [
      'box-sizing:border-box', 'height:1px', 'min-height:0', 'max-height:1px',
      'padding:0', 'margin:0', 'border:0', 'overflow:hidden',
      'visibility:hidden', 'pointer-events:none'
    ].map(rule => rule + ' !important;').join(' ');
    const style = document.createElement('style');
    const marked = '[' + MARK + ']';
    const rules = [
      LEGACY + marked + ' { ' + (DEBUG ? debug : hide) + ' }',
      MODERN + marked + ' { ' + (DEBUG ? debug : collapse) + ' }'
    ];
    if (!DEBUG) rules.push(MODERN + marked + ' > * { ' + hide + ' }');
    if (FAST_CSS) {
      rules.push(LEGACY + ':has(article[data-testid="tweet"]):has([data-testid$="impression-pixel"]):not(:has(time)) { ' + (DEBUG ? debug : hide) + ' }');
    }
    style.textContent = rules.join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function isLegacyLabel(cell, article) {
    if (!cell.matches(LEGACY) || !article.matches('[data-testid="tweet"]')) return false;
    if (article.querySelector('time') && !cell.querySelector(PIXEL)) return false;
    for (const span of article.querySelectorAll('span')) {
      if (span.childElementCount || !labels.has(span.textContent.trim())) continue;
      if (span.closest('article') !== article) continue;
      if (span.closest('[data-testid="tweetText"], [data-testid="User-Name"], [data-testid^="card."]')) continue;
      const box = span.closest('div[dir]') || span.parentElement;
      const row = box?.parentElement;
      if (row && [...row.children].some(sibling =>
        sibling !== box && (sibling.matches('[data-testid="caret"]') || sibling.querySelector('[data-testid="caret"]'))
      )) return true;
    }
    return false;
  }

  function adReason(cell) {
    if (!cell.matches(CELL)) return '';
    const article = cell.querySelector('article');
    if (!article || article.closest(CELL) !== cell) return '';

    // 引用帖或嵌套卡片的标识不能用于隐藏外层帖子。
    const ownLink = el => el.closest('article') === article &&
      el.closest(CELL) === cell && !el.closest('[data-testid="tweetText"]');

    // 只看来源链接中的整行提示，避免因正文里提到“广告”就隐藏帖子。
    for (const div of article.querySelectorAll('a > div')) {
      if (!ownLink(div)) continue;
      const text = div.textContent.replace(/[\s\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, '');
      if (/^(来自.+的广告|來自.+的廣告)$/.test(text)) return 'source';
    }

    // 普通帖子也可能在 aria-labelledby 中引用 -promoted，必须找到实际的链接。
    for (const link of article.querySelectorAll('a[id$="-promoted"]')) {
      if (!ownLink(link)) continue;
      if (labels.has(link.textContent.trim()) ||
          link.nextElementSibling?.matches('button[aria-haspopup="menu"]')) return 'promoted';
    }
    return isLegacyLabel(cell, article) ? 'legacy' : '';
  }

  function check(cell) {
    const reason = adReason(cell);
    if (!reason) {
      // 同一个节点可能被复用为正常推文。
      if (cell.hasAttribute(MARK)) cell.removeAttribute(MARK);
    } else if (cell.getAttribute(MARK) !== reason) {
      cell.setAttribute(MARK, reason);
      if (DEBUG) console.log('[X 广告屏蔽]', reason, cell);
    }
  }

  const dirty = new Set();
  let scheduled = false;
  function flush() {
    scheduled = false;
    for (const cell of dirty) if (cell.isConnected) check(cell);
    dirty.clear();
  }

  function collect(root) {
    if (root.nodeType === 1 && root.matches(WATCH)) dirty.add(root);
    root.querySelectorAll(WATCH).forEach(cell => dirty.add(cell));
  }

  const observer = new MutationObserver(records => {
    for (const record of records) {
      const node = record.target;
      const target = node.nodeType === 1 ? node : node.parentElement;
      const cell = target?.closest(WATCH);
      if (cell) dirty.add(cell);
      // data-index 可能在子树挂载后才设置或移除，需要重新检查该行内的卡片。
      if (record.attributeName === 'data-index') collect(node);
      for (const added of record.addedNodes) {
        if (added.nodeType === 1) collect(added);
      }
    }
    if (!scheduled && dirty.size) {
      scheduled = true;
      requestAnimationFrame(flush);
    }
  });

  function start() {
    installStyle();
    observer.observe(document, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['data-index', 'role', 'id', 'aria-haspopup', 'data-testid', 'dir']
    });
    collect(document);
    flush();
  }

  if (document.documentElement) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
