import { VERSION, yen, sum, fresh, validate, exportImport, derive, plan, claimEntries, monthlyClaims, latestConfirmedBill, makeMonthlyEvent, importResetMonths, preMonthlyBackup, restore, deleteLatestImport, billable, outstandingOverview, billingMessage, partialBillRows, partialBillingMessage, presentationDiff, historyMatches } from './finance.mjs';
import { musePromptForMonth } from './muse.mjs';

const KEY = 'finance_dashboard_v1';
const BACKUP_KEY = 'finance_dashboard_backup_export_v1';
const BACKUP_INTERVAL = 7 * 24 * 60 * 60 * 1000;
const SAVE_CONFLICT = '別の画面で保存内容が変更されたため、今回の変更は保存されませんでした。最新データで操作をやり直してください。';
const SAVE_READ_ONLY = 'このブラウザーでは Web Locks API を利用できないため、データ消失を防ぐ目的で読み取り専用になっています。保存するには対応ブラウザーで開いてください。';
const $ = id => document.getElementById(id);
const nav = $('navigation');
const view = $('view');
const dialog = $('dialog');
const dialogBody = $('dialog-content');
const blank = () => ({ version: VERSION, theme: 'system', events: [] });
let saved = null;
let backup = blank();
let state = fresh();
let storageError = '';
let page = 'home';
let selectedMonth = '';
let billingMonth = '';
let historyFilter = 'all';
let historyQuery = '';
let historyMonth = '';
let running = false;

const pages = {
  home: ['ホーム', 'M3 10l9-7 9 7v10H3z M9 20v-6h6v6'],
  claims: ['請求', 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6m-6 4h6'],
  history: ['履歴', 'M4 12a8 8 0 1 1 2 5m-2-5V6m0 6h6m2-4v5l3 2'],
  settings: ['設定', 'M4 7h16M4 17h16M8 4v6m8 4v6']
};
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(child => child != null && typeof child !== 'boolean'));
  return node;
}
const p = (text, className) => el('p', className, text);
const empty = text => p(text, 'empty');
const card = (title, ...children) => el('section', 'card', title && el('h2', '', title), ...children);
const grid = (...children) => el('div', 'grid', ...children);
function button(label, action, className = '') {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
function row(label, value, sub) {
  return el('div', 'row', el('span', '', label, sub && el('small', '', sub)), el('strong', 'number', value));
}
function metric(label, value, comparison) {
  return el('section', 'metric', el('h2', '', label), el('strong', 'amount', yen(value)), comparison);
}
function change(current, prior) {
  if (current == null || prior == null) return p('比較データなし', 'muted');
  const delta = sum([current, -prior]);
  const percentage = prior ? `（${((delta / Math.abs(prior)) * 100).toLocaleString('ja-JP', { maximumFractionDigits: 1, signDisplay: 'exceptZero' })}%）` : '';
  return p(`${delta > 0 ? '+' : ''}${yen(delta)}${percentage}`, delta < 0 ? 'muted negative' : 'muted positive');
}
const date = value => value ? new Date(value).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }) : '未取得';
const localMonth = (value = new Date()) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}`;
function previousMonth(month) {
  const [year, number] = month.split('-').map(Number);
  return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, '0')}`;
}
const monthLabel = month => `${month.slice(0, 4)}年${Number(month.slice(5))}月`;
function adjacentMonth(month, direction) {
  const [year, number] = month.split('-').map(Number);
  const index = year * 12 + number - 1 + direction;
  if (index < 12 || index > 9999 * 12 + 11) return null;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`;
}
function monthToolbar(control, navigate, targets) {
  const previous = button('', () => { const target = targets(-1); if (target) navigate(target); }, 'month-step');
  previous.setAttribute('aria-label', '前の月');
  previous.append(lineIcon('M15 5l-7 7 7 7'));
  const next = button('', () => { const target = targets(1); if (target) navigate(target); }, 'month-step');
  next.setAttribute('aria-label', '次の月');
  next.append(lineIcon('M9 5l7 7-7 7'));
  const label = el('label', 'month-label', '対象年月');
  label.htmlFor = control.id;
  const readout = el('span', 'month-readout');
  readout.setAttribute('aria-hidden', 'true');
  const center = el('div', 'month-control', control, readout);
  if (control.type === 'month') center.classList.add('month-native');
  const refresh = () => {
    previous.disabled = !targets(-1);
    next.disabled = !targets(1);
    readout.textContent = monthLabel(control.value);
  };
  refresh();
  return { node: el('section', 'month-toolbar', label, el('div', 'month-switcher', previous, center, next)), refresh };
}

const statusLabel = item => !item ? '未取得' : `${{ partial: '月途中', final: '月末確定', unknown: '集計時点不明' }[item.status]}${item.complete ? '' : '・未取得項目あり'}`;
const monthValues = entry => [entry?.income?.total_jpy, entry?.expenses?.total_jpy, entry?.balance];
function cashMetrics(entry, prior) {
  const previous = monthValues(prior);
  return el('div', 'metrics', ...monthValues(entry).map((value, i) =>
    metric(['収入', '支出', '収支'][i], value, change(value, previous[i]))));
}
function comparisonLabel(current, prior) {
  if (!current || !prior) return '前月の比較データなし';
  if (current.status === 'partial' && prior.status === 'final') return '月途中の集計と前月全体の比較';
  if (current.status === 'final' && prior.status === 'final') return '前月全体との比較';
  return '前月の保存済み集計との比較（対象日数は未照合）';
}
function claimGaps(claim) {
  return claim.gaps.length ? el('ul', 'gaps', ...claim.gaps.map(gap => el('li', '',
    `${monthLabel(gap.month)}：${gap.reason}`,
    el('small', '', gap.previousAt ?
      `最新取得日時 ${date(gap.attemptedAt)} ／ 保存済み集計の取得日時 ${date(gap.previousAt)}` :
      `取得日時 ${date(gap.attemptedAt)}`)))) : null;
}
function svgNode(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}
function lineChart(points, label) {
  if (!points.some(point => point.value != null)) return empty('グラフに表示できるデータがありません。');
  const values = points.filter(point => point.value != null).map(point => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const svg = svgNode('svg', { viewBox: '0 0 400 136', role: 'img', 'aria-label': label });
  const times = points.map((point, i) => point.time ?? i);
  const range = times.at(-1) - times[0];
  const span = max - min;
  const compact = new Intl.NumberFormat('ja-JP', { notation: 'compact', maximumSignificantDigits: 3 });
  for (const ratio of span ? [0, 1 / 3, 2 / 3, 1] : [0.5]) {
    const y = 118 - ratio * 104;
    const amount = Math.round(min + ratio * span);
    svg.append(svgNode('path', { d: `M82 ${y}H400`, stroke: 'currentColor', opacity: '.23' }));
    const tick = svgNode('text', { x: 74, y, 'text-anchor': 'end', 'dominant-baseline': 'central', class: 'tick' });
    tick.textContent = Math.abs(amount) >= 100000 ? '¥' + compact.format(amount) : yen(amount);
    const title = svgNode('title', {});
    title.textContent = yen(amount);
    tick.append(title);
    svg.append(tick);
  }
  let path = '';
  let connected = false;
  points.forEach(({ value, label }, index) => {
    if (value == null) { connected = false; return; }
    const x = range ? 86 + (times[index] - times[0]) * 308 / range : 240;
    const y = span ? 118 - (value - min) * 104 / span : 66;
    path += `${connected ? 'L' : 'M'}${x} ${y}`;
    connected = true;
    const dot = svgNode('circle', { cx: x, cy: y, r: 3, fill: 'currentColor' });
    const title = svgNode('title', {});
    title.textContent = `${label} ${yen(value)}`;
    dot.append(title);
    svg.append(dot);
  });
  svg.prepend(svgNode('path', { d: path, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
  return el('div', 'chart', svg, el('div', 'axis muted', el('span', '', points[0].label), el('span', '', points.length > 1 ? points.at(-1).label : '')));
}
function assetTrend(assets) {
  const dated = new Map();
  for (const item of assets) if (item.date && !dated.has(item.date)) dated.set(item.date, item.net);
  return lineChart([...dated].slice(0, 18).reverse().map(([day, value]) => ({
    label: day, time: Date.parse(day), value
  })), '残高基準日ごとの純資産の推移');
}
function billingFocus(title, claim, action, { showTotals = true } = {}) {
  const status = billingStatus(claim);
  const section = el('section', 'card claim-focus',
    el('h2', '', title),
    el('strong', 'amount claim-amount', yen(claim?.needsReview ? null : claim?.due)),
    el('div', 'claim-status', el('span', 'status-dot'), status),
    claim?.due < 0 && status !== '返金・減額訂正' && p('保存済み集計に返金・減額訂正あり', 'muted'),
    showTotals && el('div', 'claim-totals',
      el('div', '', p('請求対象累計額', 'muted'), el('strong', 'number', yen(claim?.total))),
      el('div', '', p(claim?.needsReview ? '旧基準額（要確認）' : '請求済み金額', 'muted'), el('strong', 'number', yen(claim?.baseline)))),
    claim?.needsReview && p('実際の請求済み額を確認し、この月の金額を修正してください。', 'muted'),
    claim?.gaps.length > 0 && claimGaps(claim),
    action);
  return section;
}
function recentBillCard(title, bill, { global = false } = {}) {
  const section = card(title);
  section.classList.add('recent-bill');
  if (!bill) {
    section.append(empty('請求確定の記録はありません。'));
    return section;
  }
  section.append(
    el('strong', 'amount recent-amount', bill.amount == null ? '月別金額不明' : yen(bill.amount)),
    el('div', 'recent-meta',
      p('確定日時', 'muted'), el('time', 'number', date(bill.at)),
      p('対象月', 'muted'), p(bill.months.length ? bill.months.map(monthLabel).join('・') : '不明', 'number')));
  if (bill.amount == null) section.append(p('旧形式の複数月一括請求のため、この月の確定額は特定できません。', 'muted'));
  if (global && bill.months.length > 1) section.append(p('複数月の合計額', 'muted'));
  section.querySelector('time').dateTime = bill.at;
  return section;
}
function copyBillAction(month, claim, { compact = false } = {}) {
  const status = p('', 'muted');
  status.setAttribute('role', 'status');
  const field = el('textarea', 'bill-copy-field');
  field.readOnly = true;
  field.rows = 4;
  field.hidden = true;
  field.setAttribute('aria-label', '請求明細テキスト');
  const copy = button('請求明細をコピー', async () => {
    try { field.value = billingMessage(month, claim); }
    catch (error) { status.textContent = error.message; return; }
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = '請求明細をコピーしました。請求は確定していません。';
    } catch {
      field.hidden = false;
      status.textContent = '明細を長押ししてコピーしてください。請求は確定していません。';
      field.focus();
      field.select();
    }
  }, compact ? 'claim-copy compact-copy' : 'claim-copy');
  copy.prepend(lineIcon('M8 8h12v13H8z M16 5V3H4v14h1'));
  copy.disabled = !billable(claim);
  return el('div', 'stack bill-copy', copy, status, field);
}

function outstandingCard(claims, compact = false) {
  const info = outstandingOverview(claims);
  const section = card('全期間の未請求額',
    el('strong', 'amount outstanding-amount', info.total == null ? '合計が上限を超えています' : yen(info.total)),
    p(`請求可能な月：${info.ready.length}件`, 'muted'));
  section.classList.add('outstanding-card');
  const entries = (items, label, mode) => {
    if (!items.length) return;
    section.append(el('h3', 'outstanding-heading', label));
    for (const { month, claim } of items) {
      const action = button('', () => selectBillingMonth(month), 'outstanding-row');
      action.setAttribute('aria-label', `${monthLabel(month)}の${label}`);
      action.append(el('span', '', el('strong', '', monthLabel(month)), el('small', '', billingStatus(claim))),
        el('strong', 'number', mode === 'review' ? '要確認' : yen(claim.due)), lineIcon('M9 5l7 7-7 7'));
      section.append(action);
    }
  };
  if (compact) {
    if (info.ready.length || info.refunds.length || info.review.length) {
      section.append(p(`返金・減額訂正 ${info.refunds.length}件 ／ 要確認 ${info.review.length}件`, 'muted'),
        button('全期間の請求状況を見る', () => {
          go('claims');
          document.getElementById('all-billing')?.scrollIntoView({ block: 'start' });
        }, 'subtle-button'));
    }
  } else {
    entries(info.ready, '未請求', 'ready');
    if (info.refunds.length) {
      section.append(row('返金・減額訂正の合計（別管理）', info.refundTotal == null ? '合計上限超過' : yen(info.refundTotal)));
      entries(info.refunds, '返金・減額訂正', 'refund');
    }
    entries(info.review, '要確認', 'review');
    if (!info.ready.length && !info.refunds.length && !info.review.length) section.append(empty('未請求・要確認の月はありません。'));
    section.id = 'all-billing';
  }
  return section;
}

function lastBackupExport() {
  try {
    const value = Number(localStorage.getItem(BACKUP_KEY));
    return Number.isFinite(value) && value > 0 && value <= Date.now() ? value : null;
  } catch { return null; }
}
function backupReminder() {
  const last = lastBackupExport();
  if (!backup.events.length || storageError || (last && Date.now() - last < BACKUP_INTERVAL)) return null;
  return card(null, el('div', 'backup-notice',
    el('div', '', el('strong', '', 'JSONバックアップを保存'), p(last ? '前回の書き出しから7日以上経過' : 'バックアップの書き出し記録がありません', 'muted')),
    button('設定へ', () => go('settings'), 'subtle-button')));
}

function renderHome({ months, assets, latest }) {
  const thisMonth = localMonth();
  const claims = monthlyClaims(state);
  const choices = [...new Set([thisMonth, ...(selectedMonth ? [selectedMonth] : []), ...months.keys(), ...claims.keys()])].sort().reverse();
  const select = el('select', 'period');
  select.setAttribute('aria-label', '表示する年月');
  for (const month of choices) {
    const option = el('option', '', monthLabel(month));
    option.value = month;
    select.append(option);
  }
  select.value = choices.includes(selectedMonth) ? selectedMonth : thisMonth;
  select.id = 'home-month';
  const chooseMonth = month => {
    select.value = month;
    selectedMonth = billingMonth = month;
    updateMonth();
    monthBar.refresh();
  };
  const monthBar = monthToolbar(select, chooseMonth, direction => choices[choices.indexOf(select.value) - direction] ?? null);

  const last = assets[0];
  const hero = el('section', 'card hero',
    el('div', 'asset-intro', el('h2', '', '純資産'), el('strong', 'amount', yen(last?.net)),
      p(last?.date ? `残高基準日 ${last.date}` : '残高基準日未取得', 'muted'),
      el('div', 'asset-totals', row('総資産', yen(last?.gross)), row('負債', yen(last?.debt)))),
    el('div', 'asset-chart', el('h2', '', '資産推移'), assetTrend(assets)));
  const monthly = card('月別収支・前月比');
  monthly.classList.add('cashflow-card');
  const comparison = el('div', 'stack');
  monthly.append(comparison);
  const billing = el('div', 'billing-grid');
  const updated = el('div', 'data-freshness', p('最終データ取得', 'muted'),
    el('strong', 'number', date(latest)), button('取り込み履歴', () => go('history', 'imports'), 'text-button'));
  const lastBill = recentBillCard('前回の請求（全期間）', latestConfirmedBill(state), { global: true });
  lastBill.append(button('請求確定履歴を見る', () => go('history', 'claims'), 'subtle-button'));
  const updateMonth = () => {
    const month = select.value;
    const current = months.get(month);
    const priorMonth = months.get(previousMonth(month));
    const claim = claims.get(month);
    comparison.replaceChildren(p(`${monthLabel(month)} ／ ${statusLabel(current)} ／ ${comparisonLabel(current, priorMonth)}`, 'muted'), cashMetrics(current, priorMonth));
    billing.replaceChildren(billingFocus('親への未請求額', claim,
      button('請求を確認', () => selectBillingMonth(month), 'claim-action')), lastBill);
    billing.firstElementChild.append(copyBillAction(month, claim, { compact: true }));
  };
  select.onchange = () => chooseMonth(select.value);
  updateMonth();
  view.append(...[monthBar.node, billing, homeActions(), updated, outstandingCard(claims, true), backupReminder(), monthly, hero].filter(Boolean));
}
function claimHistory(month) {
  const items = month === undefined ? [...state.claims, ...(state.monthlyEvents ?? [])] : month.history;
  return items.length ? [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).map(item => {
    const names = { baseline: '初期基準額設定', bill: '請求確定', full: '全額請求済みに修正', manual: '請求済み額を修正' };
    const amount = item.kind === 'baseline' ? sum(item.rows.map(row => row.amount)) :
      item.kind === 'bill' ? item.due : item.after;
    const detail = [item.month && monthLabel(item.month), date(item.at)].filter(Boolean).join(' ／ ');
    const label = item.policy === 3 ? '一部請求確定' : names[item.kind];
    const selected = item.policy === 3 ? item.rows.map(row => JSON.parse(row.key).join(' ／ ')).join('、') : '';
    const entry = row(label, amount == null ? '旧履歴（複数月）' : yen(amount), [detail, selected].filter(Boolean).join(' ／ '));
    const months = [item.month, ...item.rows.map(row => row.month)].filter(Boolean);
    return historyEntry(entry, months, item.at);
  }) : [empty('請求履歴はまだありません。')];
}

function selectBillingMonth(month) {
  billingMonth = selectedMonth = month;
  go('claims');
}

function billingStatus(claim) {
  if (claim?.needsReview) return '請求済み額の確認が必要';
  if (!claim?.hasData) return '未取得';
  if (claim.gaps.length) return '最新取得結果を確認';
  if (claim.held) return '対象外カテゴリーの増額を確認';
  if (claim.due < 0) return '返金・減額訂正';
  if (claim.due > 0) return '未請求あり';
  return '未請求なし';
}

function renderClaims() {
  const months = monthlyClaims(state);
  const month = billingMonth || localMonth();
  const claim = months.get(month);
  const selector = el('input', 'period');
  selector.type = 'month';
  selector.id = 'billing-month';
  selector.value = month;
  selector.setAttribute('aria-label', '請求の対象年月');
  selector.onchange = () => {
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(selector.value)) selectBillingMonth(selector.value);
  };
  const details = card('大項目・中項目別の請求内訳');
  const groups = new Map();
  for (const item of claim?.rows ?? []) {
    if (!groups.has(item.large)) groups.set(item.large, []);
    groups.get(item.large).push(item);
  }
  for (const [label, rows] of groups) {
    let subtotal = null;
    try { if (rows.every(item => item.delta != null)) subtotal = sum(rows.map(item => item.delta)); }
    catch { /* Individual amounts remain available if the group total exceeds the safe range. */ }
    const section = el('details', 'claim-group', el('summary', '', el('span', '', label),
      el('strong', 'number', yen(subtotal))));
    for (const item of rows) section.append(row(item.middle, yen(item.delta),
      `累計 ${yen(item.amount)} ／ 請求済み ${yen(item.baseline)}${item.delta < 0 ? ' ／ 返金・減額訂正' : ''}`));
    details.append(section);
  }
  if (!groups.size) details.append(empty('請求対象の内訳がありません。'));
  if (claim?.unallocated) details.append(row('カテゴリー未配分の請求済み額', yen(claim.unallocated)));
  const confirm = button('請求を確定', () => openBillingEvent(month, 'bill'), 'primary');
  confirm.disabled = !billable(claim);
  const full = button('全額を請求済みに設定', () => openBillingEvent(month, 'full', {}, saved, { claim }));
  full.disabled = !claim?.hasData || claim.gaps.length > 0;
  const manual = button('請求済み額を修正', () => openPaidEditor(month, claim));
  manual.disabled = !claim;
  const history = card('月別請求履歴', ...claimHistory(claim ?? { history: [] }));
  const corrections = card('基準額修正履歴', ...(claim?.corrections.length ?
    [...claim.corrections].reverse().map(item => {
      const entry = el('details', '', el('summary', '',
        `${monthLabel(item.month)} ／ ${date(item.at)} ／ ${yen(item.before)} → ${yen(item.after)}`));
      if (item.reason) entry.append(p(`返金・訂正理由　${item.reason}`));
      for (const change of item.rows) entry.append(row(JSON.parse(change.key).join(' ／ '),
        `${yen(change.before)} → ${yen(change.amount)}`));
      return entry;
    }) : [empty('基準額修正履歴はまだありません。')]));
  const overview = card('月別請求状況');
  overview.classList.add('billing-overview');
  for (const key of [...new Set([localMonth(), month, ...months.keys()])].sort().reverse()) {
    const item = months.get(key);
    const link = button(monthLabel(key), () => selectBillingMonth(key), 'month-list-button');
    if (key === month) link.setAttribute('aria-current', 'true');
    // Make the entire monthly row actionable; retain the month-only accessible name.
    link.setAttribute('aria-label', monthLabel(key));
    link.replaceChildren(el('span', 'month-list-label', el('strong', '', monthLabel(key)), el('small', '', billingStatus(item))),
      el('strong', 'number', yen(item?.needsReview ? null : item?.due)), lineIcon('M9 5l7 7-7 7'));
    overview.append(link);
  }
  const monthBar = monthToolbar(selector, selectBillingMonth, direction => adjacentMonth(month, direction));
  const focus = billingFocus('未請求額', claim, confirm);
  const partial = button('項目を選んで請求', () => openPartialBill(month, claim), 'claim-copy partial-bill-button');
  partial.prepend(lineIcon('M4 6l2 2 4-4 M12 6h8 M4 12l2 2 4-4 M12 12h8 M4 18h6 M12 18h8'));
  partial.disabled = !partialBillRows(claim).length;
  focus.append(partial, copyBillAction(month, claim));
  if (claim?.unallocated && billable(claim)) details.append(p('項目別の請求をするには、請求済み未配分額を先にカテゴリーへ配分してください。', 'muted'));
  confirm.classList.add('claim-action');
  const recent = recentBillCard('前回の請求（対象月）', latestConfirmedBill(state, month));
  const management = card('請求済み額の管理',
    p('請求確定とは別に、記録上の請求済み額を調整します。', 'muted'),
    el('div', 'setting-list', manual, full, button('対象カテゴリーを設定', () => go('settings'))));
  management.classList.add('management-card');
  for (const item of management.querySelectorAll('button')) decorateAction(item);
  const updated = el('div', 'data-freshness', p('最新の請求データ取得', 'muted'),
    el('strong', 'number', date(claim?.at)));
  view.append(monthBar.node, el('div', 'billing-grid', focus, recent), homeActions(month),
    updated, details, outstandingCard(months), overview, history, management, corrections);
}

function diffPanel(before, after) {
  const diff = presentationDiff(before, after);
  const section = el('section', 'diff-panel', el('h3', '', '金額の変更プレビュー'));
  const table = (label, rows) => {
    const table = el('table', 'diff-table');
    const head = el('thead', '', el('tr', '', el('th', '', '項目'), el('th', '', '変更前'), el('th', '', '変更後')));
    const body = el('tbody', '');
    for (const item of rows) {
      const format = value => item.text ? (value ?? '未取得') : yen(value);
      const label = el('th', '', item.label);
      label.scope = 'row';
      body.append(el('tr', item.before !== item.after ? 'changed' : '', label,
        el('td', 'number', format(item.before)), el('td', 'number', format(item.after))));
    }
    table.append(head, body);
    const wrapper = el('section', 'diff-group', el('h4', '', label), table);
    return wrapper;
  };
  for (const item of diff.months) section.append(table(monthLabel(item.month), item.rows));
  if (diff.assets.length) section.append(table('最新の資産残高', diff.assets));
  if (!diff.months.length && !diff.assets.length) section.append(p('表示金額・請求状況に変化はありません。', 'muted'));
  return section;
}
function openImportRestore(item, side) {
  const base = saved;
  const target = item[side];
  const current = derive(state);
  const desired = derive({ ...state, imports: target });
  const next = { ...monthlyBackup(), events: [...backup.events, {
    type: 'importRestore', target: item.index, side, savedAt: new Date().toISOString()
  }] };
  try { restore(next); } catch (error) { notify(error.message); return; }
  const title = side === 'before' ? '直前の取り込み・復元を取り消す' : '取り込み履歴から復元';
  confirmAction(title,
    `月別収支 ${current.months.size}件 → ${desired.months.size}件、資産履歴 ${current.assets.length}件 → ${desired.assets.length}件。選んだ時点の収支・資産データ全体に戻します。それ以降の取り込みも履歴に残り、復元できます。請求確定額・請求済み額の修正・設定は現在のまま保持します。`,
    () => save(next, '取り込みデータを復元しました。請求履歴は保持されています。', { base }), '復元する');
}
function openImportDelete(item) {
  const base = saved;
  let result;
  try { result = deleteLatestImport(backup, item.index); }
  catch (error) {
    open('削除できません', p(error.message), el('div', 'actions', button('閉じる', () => dialog.close())));
    return;
  }
  const current = derive(state);
  const desired = derive(result.prepared);
  const beforeClaims = monthlyClaims(state);
  const afterClaims = monthlyClaims(result.prepared);
  const resetMonths = [...new Set(result.resets.map(event => event.month))];
  const changes = resetMonths.map(month => `${monthLabel(month)}の請求済み額：${yen(beforeClaims.get(month)?.baseline)} → ${yen(afterClaims.get(month)?.baseline ?? 0)}`);
  open('最新データを削除しますか？',
    row('取得日時', date(item.record.at)),
    p('この取り込みの収支・資産データを履歴から完全に削除し、取り込み前の状態に戻します。削除後は履歴から復元できません。'),
    p(`月別収支 ${current.months.size}件 → ${desired.months.size}件 ／ 資産履歴 ${current.assets.length}件 → ${desired.assets.length}件`, 'muted'),
    diffPanel(state, result.prepared),
    result.restores > 0 && p('このデータに対する取り消し・復元の操作履歴も削除します。', 'muted'),
    changes.length > 0 && el('div', 'stack', p('取り込みと同時に設定した請求額リセットも取り消します。'), el('ul', '', ...changes.map(text => el('li', '', text)))),
    p('それ以前のデータ、確定済み請求、その他の請求済み額の修正と設定は保持します。', 'muted'),
    el('div', 'actions', button('キャンセル', () => dialog.close()),
      button('削除する', () => save(result.next, '最新の取り込みデータを削除しました。', { base }), 'delete-confirm')));
}

function historyEntry(node, months, extra = '') {
  const periods = [...new Set(months.filter(key => /^\d{4}-(0[1-9]|1[0-2])$/.test(key ?? '')))];
  node.dataset.historyMonths = periods.join(' ');
  node.dataset.historyText = [node.querySelector('.row')?.textContent ?? node.textContent, extra].join(' ');
  return node;
}
function renderHistory({ assets, months }) {
  const history = state.importHistory ?? [];
  const latest = history.at(-1);
  const latestImport = history.findLast(item => item.type === 'import');
  const items = [...history].reverse().map(item => {
    const active = item.after === state.imports;
    const record = item.record;
    const action = button('この時点に復元', () => openImportRestore(item, 'after'), 'restore-action');
    action.disabled = active;
    const node = el('div', 'history-entry',
      row(date(record?.at ?? item.savedAt), active ? '反映済み（現在）' : record ? '取り込み' : '復元',
        record ? `${record.months.length}か月・資産${record.assets ? 1 : 0}件 ／ 保存 ${date(item.savedAt)}` : `操作日時 ${date(item.savedAt)}`),
      action,
      item === latestImport && button('このデータを削除', () => openImportDelete(item), 'delete-import'));
    const periods = record ? [...record.months, ...(record.retained ?? [])].map(entry => entry.month) : [];
    if (record?.assets?.date) periods.push(record.assets.date.slice(0, 7));
    if (!periods.length) periods.push(localMonth(new Date(record?.at ?? item.savedAt)));
    return historyEntry(node, periods, [record?.at, item.savedAt].filter(Boolean).join(' '));
  });
  const imports = card('取り込み履歴', latest && button('直前の取り込み・復元を取り消す', () => openImportRestore(latest, 'before'), 'undo-action'),
    ...(items.length ? items : [empty('取り込み履歴はありません。')]));
  const bills = card('請求確定履歴', ...claimHistory());
  const balances = card('資産取得履歴', ...(assets.length ? [...assets].sort((a, b) => b.at.localeCompare(a.at)).map(item => historyEntry(row(date(item.at), yen(item.net), item.date ?? '残高基準日未取得'), [item.date?.slice(0, 7) ?? localMonth(new Date(item.at))], item.at)) : [empty('資産取得履歴はありません。')]));
  const cashflow = card('過去の月別収支', ...(months.size ? [...months.keys()].sort().reverse().map(month => {
    const item = months.get(month);
    return historyEntry(row(monthLabel(month), yen(item.balance), `${statusLabel(item)} ／ 取得 ${date(item.at)}`), [month], item.at);
  }) : [empty('月別収支の履歴はありません。')]));
  const sections = { claims: bills, imports, assets: balances, cashflow };
  for (const section of Object.values(sections)) section.classList.add('history-card');
  const filters = el('div', 'history-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '履歴の絞り込み');
  const content = el('div', 'history-content');
  const search = el('input', 'history-search');
  search.type = 'search';
  search.placeholder = '金額・日付・操作名で検索';
  search.setAttribute('aria-label', '履歴を検索');
  search.value = historyQuery;
  const period = el('select', 'history-period');
  period.setAttribute('aria-label', '履歴の対象年月');
  const all = el('option', '', 'すべての年月');
  all.value = '';
  period.append(all);
  const periods = [...new Set(Object.values(sections).flatMap(section =>
    [...section.querySelectorAll('[data-history-months]')].flatMap(entry => entry.dataset.historyMonths.split(' ').filter(Boolean))))].sort().reverse();
  if (historyMonth && !periods.includes(historyMonth)) periods.unshift(historyMonth);
  for (const month of periods) {
    const option = el('option', '', monthLabel(month));
    option.value = month;
    period.append(option);
  }
  period.value = historyMonth;
  const count = p('', 'muted');
  count.setAttribute('role', 'status');
  const emptyResult = new Map(Object.values(sections).map(section => {
    const message = empty('条件に一致する履歴がありません。');
    message.hidden = true;
    section.append(message);
    return [section, message];
  }));
  const reset = button('クリア', () => {
    historyQuery = historyMonth = '';
    search.value = period.value = '';
    update();
  }, 'history-clear');
  const update = () => {
    for (const item of filters.children) item.setAttribute('aria-pressed', String(item.dataset.filter === historyFilter));
    const visibleSections = historyFilter === 'all' ? Object.values(sections) : [sections[historyFilter]];
    let countVisible = 0;
    const filtering = Boolean(historyQuery.trim() || historyMonth);
    for (const section of Object.values(sections)) {
      let matches = 0;
      for (const entry of section.querySelectorAll('[data-history-months]')) {
        const match = historyMatches(entry.dataset.historyText, entry.dataset.historyMonths.split(' ').filter(Boolean), historyQuery, historyMonth);
        entry.hidden = !match;
        if (match) matches++;
      }
      for (const child of section.children) if (child.matches('.undo-action, .empty') && child !== emptyResult.get(section)) child.hidden = filtering;
      emptyResult.get(section).hidden = !filtering || matches > 0;
      if (visibleSections.includes(section)) countVisible += matches;
    }
    reset.disabled = !filtering;
    count.textContent = filtering ? `${countVisible}件の履歴` : '';
    content.replaceChildren(...visibleSections);
  };
  search.oninput = () => { historyQuery = search.value; update(); };
  period.onchange = () => { historyMonth = period.value; update(); };
  for (const [key, label] of [['all', 'すべて'], ['claims', '請求'], ['imports', '取込'], ['assets', '資産'], ['cashflow', '収支']]) {
    const item = button(label, () => { historyFilter = key; update(); });
    item.dataset.filter = key;
    filters.append(item);
  }
  update();
  view.append(filters, el('section', 'history-tools', search, el('div', 'history-tools-row', period, reset), count), content);
}
function decorateAction(action, path) {
  action.classList.add('setting-action');
  if (path) action.prepend(lineIcon(path));
  action.append(lineIcon('M9 5l7 7-7 7'));
  return action;
}
function settingAction(label, action, path, className = '') {
  return decorateAction(button(label, action, className), path);
}
function renderSettings({ attempts }) {
  const base = saved;
  const source = backup;
  const theme = el('select', '');
  theme.setAttribute('aria-label', 'テーマ');
  for (const [value, label] of [['system', '端末の設定に合わせる'], ['light', 'ライト'], ['dark', 'ダーク']]) {
    const option = el('option', '', label);
    option.value = value;
    theme.append(option);
  }
  theme.value = state.theme;
  theme.onchange = () => save({ ...source, theme: theme.value }, 'テーマを変更しました。', { base }).then(() => view.querySelector('select')?.focus());
  const pairs = new Map();
  for (const item of state.claimKeys ?? []) pairs.set(item, JSON.parse(item));
  for (const month of attempts.values()) for (const entry of claimEntries(month.expenses) ?? []) pairs.set(entry.key, [entry.large, entry.middle]);
  for (const claim of monthlyClaims(state).values()) for (const key of claim.paid.keys()) pairs.set(key, JSON.parse(key));
  const options = el('div', '');
  const checks = [];
  for (const [key, names] of pairs) {
    const check = el('input', '');
    check.type = 'checkbox';
    check.checked = state.claimKeys === null ? names[1] === '請求分' : state.claimKeys.includes(key);
    checks.push([key, check]);
    options.append(el('label', 'check', check, el('span', '', `${names[0]} ／ ${names[1]}`)));
  }
  const setCategories = keys => {
    const next = { ...source, events: [...source.events, { type: 'categories', keys }] };
    confirmAction('請求対象の変更', '無効にしたカテゴリーの未請求分は保留されます。請求済みカテゴリーの差額は対象月に表示します。対象外カテゴリーに増額がある月は、内容を確認して設定や請求済み額を見直してください。', () => save(next, '請求対象を更新しました。', { base }));
  };
  options.className = 'category-list';
  const appearance = card('外観', el('label', 'setting-select', el('span', '', 'テーマ'), theme));
  const categories = card('請求対象カテゴリー', p('既定では中項目「請求分」を自動で対象にします。個別に設定すると、大項目と中項目の組み合わせで対象を指定できます。', 'muted'),
    pairs.size ? options : empty('収支を取り込むとカテゴリーを選べます。'),
    el('div', 'actions', pairs.size ? button('選択内容を保存', () => setCategories(checks.filter(([, node]) => node.checked).map(([key]) => key)), 'primary') : null,
      state.claimKeys !== null ? button('既定に戻す', () => setCategories(null)) : null));
  const backups = card('バックアップと復元', p('バックアップは暗号化されていません。安全な場所に保管してください。', 'muted'),
    p(lastBackupExport() ? `最終書き出し操作：${date(lastBackupExport())}` : 'バックアップの書き出し記録なし', 'muted'),
    p('書き出し後はファイルアプリで保存を確認してください。7日以上経過するとホームでお知らせします。', 'muted'),
    el('div', 'setting-list',
      settingAction('JSONバックアップ', () => download(), 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5'),
      preMonthlyBackup(backup) && settingAction('移行前のJSONを保存', () => download(preMonthlyBackup(backup), 'finance-before-monthly'), 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5'),
      settingAction('JSON復元', openRestore, 'M12 15V3m-5 5 5-5 5 5M4 16v5h16v-5')),
    p(`この端末のデータ量：${new Intl.NumberFormat('ja-JP').format(new Blob([saved ?? '']).size)} バイト`, 'muted'));
  const info = card('アプリ情報', p('資産台帳 2.3 ／ マネーフォワード ME の Muse JSON に対応', 'muted'),
    el('div', 'setting-list', settingAction('Muse用プロンプト', openPrompt, 'M8 8h12v13H8z M16 5V3H4v14h1')));
  const reset = card('データの消去', p('この端末の収支・資産・請求履歴・設定を消去します。', 'muted'),
    el('div', 'setting-list', settingAction('データ初期化', openReset, 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7', 'danger')));
  view.append(appearance, categories, backups, info, reset);
}
function updateTheme() {
  document.documentElement.dataset.theme = state.theme;
  const dark = state.theme === 'dark' || (state.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]').content = dark ? '#111111' : '#f3f3f2';
}
function render() {
  const [label] = pages[page];
  $('page-title').textContent = page === 'home' ? '資産ダッシュボード' : label;
  $('page-context').textContent = '資産台帳';
  $('import-button').hidden = page === 'home';
  document.title = `${label} | 資産台帳`;
  for (const node of nav.children) {
    if (node.dataset.page === page) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  updateTheme();
  view.replaceChildren();
  try { ({ home: renderHome, claims: renderClaims, history: renderHistory, settings: renderSettings })[page](derive(state)); }
  catch (error) { view.append(p(error.message, 'errors')); }
}
function go(next, filter = 'all') {
  if (next === 'history') { historyFilter = filter; historyQuery = historyMonth = ''; }
  page = next;
  render();
  window.scrollTo(0, 0);
  $('content').focus({ preventScroll: true });
}
function lineIcon(path) {
  const icon = svgNode('svg', { width: 20, height: 20, viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.65, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  icon.append(svgNode('path', { d: path }));
  return icon;
}
for (const [key, [label, path]] of Object.entries(pages)) {
  const item = button('', () => go(key));
  item.dataset.page = key;
  item.append(lineIcon(path), el('span', '', label));
  nav.append(item);
}
function notify(message) {
  $('notice').hidden = !message;
  $('notice').textContent = message;
}
function load() {
  saved = undefined;
  try {
    const raw = localStorage.getItem(KEY);
    // Keep the exact snapshot even if parsing fails, so recovery must compare it too.
    saved = raw;
    const data = raw ? JSON.parse(raw) : blank();
    const next = restore(data);
    backup = data;
    state = next;
    storageError = '';
  } catch (error) {
    storageError = `保存データを読み込めません。 ${error.message}`;
  }
}
async function save(next, message, { base, replaceInvalid = false, resetBackupReminder = false }) {
  if (running) return false;
  running = true;
  try {
    if (!navigator.locks?.request) throw new Error(SAVE_READ_ONLY);
    await navigator.locks.request(KEY, { mode: 'exclusive' }, () => {
      const current = localStorage.getItem(KEY);
      // A storage event can update the view while this lock is pending.
      // Compare with the snapshot that produced the candidate instead.
      if (current !== base) throw new Error(SAVE_CONFLICT);
      if (storageError && !replaceInvalid) throw new Error(storageError);
      const prepared = restore(next);
      monthlyClaims(prepared);
      const raw = JSON.stringify(next);
      localStorage.setItem(KEY, raw);
      saved = raw;
      state = prepared;
      backup = next;
      storageError = '';
    });
    if (resetBackupReminder) { try { localStorage.removeItem(BACKUP_KEY); } catch {} }
    if (dialog.open) dialog.close();
    render();
    notify(message);
    return true;
  } catch (error) {
    const message = error.name === 'QuotaExceededError' ? 'ブラウザーの保存容量が不足しています。今回の変更は保存できませんでした。設定から現在のJSONバックアップを保存し、空き容量やブラウザーのサイトデータ制限を確認してから再試行してください。' : error.message;
    if (error.message === SAVE_CONFLICT) {
      if (dialog.open) dialog.close();
      load();
      render();
      notify(storageError ? `${message} ${storageError}` : message);
    } else if (dialog.open) {
      dialogBody.querySelector('.save-error')?.remove();
      const feedback = p(message, 'errors save-error');
      feedback.setAttribute('role', 'alert');
      dialogBody.append(feedback);
    } else {
      render();
      notify(message);
    }
    return false;
  } finally { running = false; }
}
function fitDialogViewport() {
  if (!dialog.open) return;
  const viewport = window.visualViewport;
  if (viewport && viewport.scale !== 1) return;
  dialog.style.setProperty('--dialog-viewport-top', `${viewport?.offsetTop ?? 0}px`);
  dialog.style.setProperty('--dialog-viewport-height', `${viewport?.height ?? window.innerHeight}px`);
}
window.visualViewport?.addEventListener('resize', fitDialogViewport);
window.visualViewport?.addEventListener('scroll', fitDialogViewport);
window.addEventListener('resize', fitDialogViewport);
function open(title, ...nodes) {
  $('dialog-title').textContent = title;
  dialogBody.replaceChildren(...nodes.filter(node => node != null && typeof node !== 'boolean'));
  if (!dialog.open) dialog.showModal();
  else $('close-dialog').focus();
  dialog.scrollTop = 0;
  fitDialogViewport();
}
$('close-dialog').onclick = () => dialog.close();
function confirmAction(title, description, action, label = '確定する') {
  open(title, p(description), el('div', 'actions', button('キャンセル', () => dialog.close()), button(label, action, 'primary')));
}
function inputFile() {
  const node = el('input', 'file-input');
  node.type = 'file';
  node.accept = '.json,application/json';
  node.setAttribute('aria-label', 'JSONファイル');
  return node;
}
function promptField(month = page === 'claims' ? billingMonth || localMonth() : null) {
  const field = el('textarea', '');
  field.value = musePromptForMonth(month, state.claimKeys);
  field.readOnly = true;
  field.rows = 8;
  field.setAttribute('aria-label', 'Muse用データ取得プロンプト');
  return field;
}
async function copyPrompt(status, field) {
  try {
    await navigator.clipboard.writeText(field.value);
    status.textContent = 'Muse用プロンプトをコピーしました。';
  } catch {
    field.hidden = false;
    status.textContent = 'コピーが許可されていません。プロンプト欄の文章を手動でコピーしてください。';
    field.focus();
    field.select();
  }
}
function homeActions(month) {
  const status = p('', 'muted');
  status.setAttribute('role', 'status');
  const field = promptField(month);
  field.hidden = true;
  const copy = button('Museプロンプト', () => copyPrompt(status, field));
  copy.prepend(lineIcon('M8 8h12v13H8z M16 5V3H4v14h1'));
  const paste = button('JSON取り込み', importClipboard, 'primary');
  paste.prepend(lineIcon('M8 5H5v16h14V5h-3 M9 3h6v4H9z'));
  return el('div', 'stack home-tools', el('div', 'home-actions', copy, paste), status, field);
}
async function importClipboard(event) {
  const trigger = event.currentTarget;
  trigger.disabled = true;
  try {
    let text;
    try { text = await navigator.clipboard.readText(); }
    catch { throw new Error('クリップボードを読み取れませんでした。'); }
    if (!trigger.isConnected) return;
    if (!text.trim()) throw new Error('クリップボードが空です。');
    previewImport(parseInput(text));
  } catch (error) {
    if (trigger.isConnected) openImport(error.message);
  } finally {
    trigger.disabled = false;
  }
}
function clipboardTools(textarea, clearFile) {
  const status = p('', 'muted');
  status.setAttribute('role', 'status');
  const prompt = promptField();
  prompt.hidden = true;
  const copy = button('Muse用プロンプトをコピー', () => copyPrompt(status, prompt));
  const paste = button('クリップボードから貼り付け', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!dialog.open || !dialogBody.contains(textarea)) return;
      if (!text.trim()) {
        status.textContent = 'クリップボードにテキストがありません。MuseのJSONをコピーしてください。';
        return;
      }
      clearFile();
      textarea.value = text;
      status.textContent = 'JSON入力欄に貼り付けました。プレビューで内容を確認してください。';
    } catch {
      status.textContent = '貼り付けが許可されていません。JSON入力欄を長押しするか、キーボードの貼り付け操作を使ってください。';
    }
  });
  return el('div', 'stack', copy, paste, status, prompt);
}
function parseInput(text) {
  if (text.length > 3_000_000) throw new Error('JSONが大きすぎます。対象期間を分割してください。');
  const clean = text.trim().replace(/^\uFEFF/, '').trim();
  const fenced = clean.match(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i);
  const candidate = fenced ? fenced[1].trim() : clean;
  try { return JSON.parse(candidate); }
  catch (error) {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first && (first > 0 || last < candidate.length - 1)) {
      try { return JSON.parse(candidate.slice(first, last + 1)); } catch {}
    }
    throw new Error('JSONの構文エラー（' + candidate.length + '文字）：' + error.message);
  }
}
function chooser(title, description, next, showClipboard = false) {
  const textarea = el('textarea', '');
  textarea.placeholder = 'ここにJSONを貼り付け';
  textarea.setAttribute('aria-label', 'JSONを貼り付け');
  const file = inputFile();
  const fileName = p('ファイルは選択されていません。', 'muted file-name');
  fileName.setAttribute('aria-live', 'polite');
  const clearFile = () => {
    if (!file.files.length) return;
    file.value = '';
    file.onchange();
  };
  const errors = p('', 'errors');
  errors.setAttribute('role', 'alert');
  const preview = button('プレビュー', async () => {
    errors.textContent = '';
    preview.disabled = true;
    try {
      const text = file.files[0] ? await file.files[0].text() : textarea.value;
      const data = parseInput(text);
      if (dialog.open && dialogBody.contains(preview)) next(data);
    } catch (error) { errors.textContent = error.message; }
    finally { preview.disabled = false; }
  }, 'primary');
  file.onchange = () => {
    fileName.textContent = file.files[0]?.name ?? 'ファイルは選択されていません。';
    errors.textContent = '';
  };
  textarea.oninput = () => { clearFile(); errors.textContent = ''; };
  open(title, el('div', 'stack', p(description, 'muted'),
    showClipboard && clipboardTools(textarea, () => { clearFile(); errors.textContent = ''; }),
    textarea, el('label', 'file-picker', file, el('span', '', 'JSONファイルを選択')), fileName,
    errors, el('div', 'actions', preview)));
}
function openImport(reason = '') {
  const guide = 'MuseのJSONを入力欄に貼り付けるか、JSONファイルを選択してください。';
  chooser('データ取り込み', reason ? reason + ' ' + guide : guide, previewImport, true);
}
function monthlyBackup() {
  const legacy = preMonthlyBackup(backup);
  return { ...backup, version: VERSION, ...(legacy ? { preMonthlyTheme: legacy.theme } : {}) };
}
function previewImport(data, replaceSameTime = false) {
  const { errors, payload } = validate(data);
  if (errors.length) throw new Error(errors.join('\n'));
  const base = saved;
  const update = plan(state, payload, { monthly: true, replaceSameTime });
  const corrected = !replaceSameTime && plan(state, payload, { monthly: true, replaceSameTime: true });
  const canCorrect = corrected && JSON.stringify(corrected.record) !== JSON.stringify(update.record);
  const correct = canCorrect && button('同日時の修正版として再取り込み', () => previewImport(data, true));
  const lines = el('ul', '', ...update.notes.map(note => el('li', '', note)));
  const source = monthlyBackup();
  const at = new Date().toISOString();
  const next = update.changed ? { ...source, events: [...source.events, {
    type: 'import', validationVersion: replaceSameTime ? 4 : 3, data: exportImport(update.record), savedAt: at
  }] } : source;
  const prepared = restore(next);
  const proposed = monthlyClaims(prepared);
  const gaps = payload.months.flatMap(item => proposed.get(item.month)?.gaps ?? []);
  const reset = el('select', '');
  reset.setAttribute('aria-label', '親への請求額の取り扱い');
  for (const [value, label] of [['keep', 'リセットしない（請求済み額を保持）'],
    ['due', 'リセットする（未請求額を0円にする）']]) {
    const option = el('option', '', label);
    option.value = value;
    reset.append(option);
  }
  const feedback = el('div', 'stack');
  const difference = el('div', 'stack');
  const apply = button('取り込む', () => save(candidate, 'データを取り込みました。', { base }), 'primary');
  let candidate = next;
  const refresh = () => {
    feedback.replaceChildren();
    candidate = next;
    apply.disabled = !update.changed;
    difference.replaceChildren(diffPanel(state, prepared));
    if (reset.value === 'keep') return;
    try {
      let working = prepared;
      const changes = [];
      const resetMonths = importResetMonths(working, payload);
      for (const month of resetMonths) {
        const claim = monthlyClaims(working).get(month);
        if (claim.due === 0 && !claim.needsReview) continue;
        const event = makeMonthlyEvent(working, month, 'full', at, {
          reason: '取り込み時に利用者が請求額リセットを選択', confirmReviewed: true
        });
        candidate = { ...candidate, events: [...candidate.events, event] };
        working = restore(candidate);
        changes.push(`${monthLabel(month)}：請求済み額 ${yen(event.before)} → ${yen(event.after)}`);
      }
      difference.replaceChildren(diffPanel(state, working));
      if (resetMonths.length < payload.months.length) feedback.append(p('古い取得日時・未取得項目・未反映の修正版がある月はリセット対象外です。', 'muted'));
      if (!changes.length) feedback.append(p('リセット対象の変更はありません。', 'muted'));
      else { apply.disabled = false; feedback.append(p('以下の月の請求済み額を変更します。過去の確定履歴は保持します。'), el('ul', '', ...changes.map(change => el('li', '', change)))); }
    } catch (error) {
      candidate = next;
      difference.replaceChildren(diffPanel(state, prepared));
      feedback.append(p(error.message, 'errors'));
      apply.disabled = true;
    }
  };
  reset.onchange = refresh;
  refresh();
  open(update.changed ? '取り込みプレビュー' : '取り込み結果', !update.changed && p('保存する変更はありません。'), p(`取得日時 ${date(payload.at)}`, 'muted'),
    replaceSameTime && p('同日時の修正版を取り込みます。古い日時・欠損のあるデータから既存の集計は保護します。'),
    lines, correct, claimGaps({ gaps }), el('label', 'stack', el('span', '', '親への請求額'), reset),
    p('今回のJSONと一致する取得済みの月のみ対象です。取り込みの取り消し・履歴復元では請求済み額の変更は取り消されません。', 'muted'),
    difference, feedback, el('div', 'actions', button('戻る', () => openImport()), apply));
}

function openPaidEditor(month, claim, kind = 'manual') {
  const base = saved;
  const total = el('input', '');
  total.type = 'number';
  total.step = '1';
  total.value = claim.baseline;
  const fields = (kind === 'manual' ? claim.rows : []).map(item => {
    const input = el('input', '');
    input.type = 'number';
    input.step = '1';
    input.value = item.baseline;
    return [item, input];
  });
  const error = p('', 'errors');
  error.setAttribute('role', 'alert');
  const reason = el('textarea', '');
  reason.rows = 2;
  reason.maxLength = 240;
  const form = el('form', 'stack',
    kind === 'manual' && el('label', 'stack', '月の請求済み合計（円）', total),
    kind === 'manual' && p('月の合計とカテゴリー別金額を確認してください。カテゴリーの増額には既に支払った未配分額から先に配分します。', 'muted'),
    ...fields.map(([item, input]) => el('label', 'stack', `${item.large} ／ ${item.middle}の請求済み額（円）`, input)),
    el('label', 'stack', '返金・訂正理由', reason),
    p('減額・負の金額・対象額を超える金額を入力する場合は、返金・訂正の理由が必要です。', 'muted'), error);
  form.noValidate = true;
  const submit = el('button', 'primary', '修正内容を確認');
  submit.type = 'submit';
  form.append(submit);
  form.onsubmit = event => {
    event.preventDefault();
    if ([total, ...fields.map(([, field]) => field)].some(field => !Number.isSafeInteger(field.valueAsNumber))) {
      error.textContent = '各欄に整数の円額を入力してください。';
      return;
    }
    const amounts = fields.filter(([item, input]) => input.valueAsNumber !== item.baseline)
      .map(([item, input]) => [item.key, input.valueAsNumber]);
    const newTotal = total.valueAsNumber !== claim.baseline || !amounts.length ? total.valueAsNumber : undefined;
    openBillingEvent(month, kind, { amounts, total: newTotal, reason: reason.value.trim() || undefined }, base, { claim, error });
  };
  open('請求済み額を修正', p(monthLabel(month)), form);
}

function openPartialBill(month, claim) {
  const base = saved;
  const candidates = partialBillRows(claim);
  if (!candidates.length) return;
  const picks = candidates.map(item => {
    const check = el('input', '');
    check.type = 'checkbox';
    check.setAttribute('aria-label', `${item.large} ／ ${item.middle}`);
    const label = el('label', 'partial-row', check,
      el('span', 'partial-label', el('strong', '', item.large), el('small', '', item.middle)),
      el('strong', 'number', yen(item.delta)));
    return { item, check, label };
  });
  const selected = () => picks.filter(x => x.check.checked).map(x => x.item.key);
  const amount = el('strong', 'amount number', yen(0));
  const remaining = el('strong', 'number', yen(claim.due));
  const status = p('', 'muted');
  status.setAttribute('role', 'status');
  const message = el('textarea', 'bill-copy-field');
  message.readOnly = true;
  message.hidden = true;
  message.setAttribute('aria-label', '選択した請求明細テキスト');
  const apply = button('選択分の請求を確認', () => {
    openBillingEvent(month, 'bill', { selectedKeys: selected() }, base, { error: status });
  }, 'primary');
  const copy = button('選択した請求明細をコピー', async () => {
    try { message.value = partialBillingMessage(month, claim, selected()); }
    catch (error) { status.textContent = error.message; return; }
    try {
      await navigator.clipboard.writeText(message.value);
      status.textContent = '選択した明細をコピーしました。請求は確定していません。';
    } catch {
      if (message.value) { message.hidden = false; message.focus(); message.select(); }
      status.textContent = '明細を長押ししてコピーしてください。請求は確定していません。';
    }
  });
  const toggle = button('すべて選択', () => {
    const checked = picks.some(x => !x.check.checked);
    for (const x of picks) x.check.checked = checked;
    update();
  }, 'text-button');
  const update = () => {
    const keys = selected();
    apply.disabled = copy.disabled = !keys.length;
    status.textContent = '';
    message.hidden = true;
    message.value = '';
    toggle.textContent = picks.every(x => x.check.checked) ? '選択解除' : 'すべて選択';
    try {
      const value = sum(picks.filter(x => x.check.checked).map(x => x.item.delta));
      sum([claim.baseline, value]);
      amount.textContent = yen(value);
      remaining.textContent = yen(sum([claim.due, -value]));
    } catch {
      amount.textContent = remaining.textContent = '合計上限超過';
      apply.disabled = copy.disabled = true;
    }
  };
  for (const x of picks) x.check.onchange = update;
  update();
  open('項目を選んで請求', p(`${monthLabel(month)} ／ チェックした項目だけを請求済みにします。`),
    el('div', 'partial-picker', toggle, ...picks.map(x => x.label)),
    el('section', 'partial-total', p('今回の請求額', 'muted'), amount,
      el('div', 'row', el('span', '', '確定後の残りの差額'), remaining)),
    p('選択しなかった項目と返金・減額訂正はそのまま残ります。', 'muted'),
    copy, status, message, el('div', 'actions', button('キャンセル', () => dialog.close()), apply));
}

function openBillingEvent(month, kind, input, base = saved, { claim, error } = {}) {
  try {
    const event = makeMonthlyEvent(state, month, kind, new Date().toISOString(), { ...input, confirmReviewed: Boolean(claim?.needsReview) });
    const source = monthlyBackup();
    const description = kind === 'bill' ? `${monthLabel(month)}の${event.policy === 3 ? '選択した項目の' : ''}請求額 ${yen(event.due)} を確定します。` :
      `${monthLabel(month)}の請求済み金額を ${yen(event.before)} から ${yen(event.after)} に修正します。`;
    const changes = event.rows.filter(item => item.before !== item.amount);
    const details = changes.length ? el('ul', '', ...changes.map(item => el('li', '',
      `${JSON.parse(item.key).join(' ／ ')}　${yen(item.before)} → ${yen(item.amount)}`))) : null;
    const apply = button(kind === 'bill' ? '確定する' : '修正する', () => {
      const confirmed = { ...event, at: new Date().toISOString() };
      const next = { ...source, events: [...source.events, confirmed] };
      return save(next, kind === 'bill' ? '請求を確定しました。' : '請求済み額を修正しました。', { base });
    }, 'primary');
    let acknowledgement;
    if (event.reviewedKeys) {
      const check = el('input', '');
      check.type = 'checkbox';
      apply.disabled = true;
      check.onchange = () => { apply.disabled = !check.checked; };
      acknowledgement = el('label', 'check', check, el('span', '', 'この月の実際の請求済み金額を確認しました'));
    }
    open(kind === 'bill' ? (event.policy === 3 ? '選択分の請求を確定' : '請求を確定') : '請求済み額の修正を確認', p(description), details,
      event.policy === 3 && p(`確定後の残りの差額：${yen(sum([monthlyClaims(state).get(month).due, -event.due]))}。選択しなかった項目は変更しません。`, 'muted'),
      event.unallocated ? p(`カテゴリー未配分 ${yen(event.unallocated)}`) : null,
      event.reason ? p(`返金・訂正理由　${event.reason}`) : null, acknowledgement,
      el('div', 'actions', event.policy === 3 && button('キャンセル', () => dialog.close()), apply));
  } catch (failure) {
    if (error) error.textContent = failure.message;
    else if (kind === 'full' && claim && failure.code === 'correction-reason') openPaidEditor(month, claim, 'full');
    else notify(failure.message);
  }
}

function download(data = backup, name = 'finance-backup') {
  if (storageError) { notify(storageError); return; }
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = el('a', '');
  link.href = url;
  link.download = `${name}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  if (data === backup && name === 'finance-backup') {
    try { localStorage.setItem(BACKUP_KEY, String(Date.now())); } catch { /* Do not prevent the download. */ }
    render();
    notify('JSONの書き出しを開始しました。ファイルアプリで保存を確認してください。');
  }
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function openRestore() {
  chooser('バックアップ復元', '資産台帳から書き出したバックアップを選択してください。', data => {
    const prepared = restore(data);
    const { months, assets } = derive(prepared);
    const base = saved;
    const replaceInvalid = Boolean(storageError);
    const next = {
      version: data.version, theme: data.theme,
      ...(data.preMonthlyTheme === undefined ? {} : { preMonthlyTheme: data.preMonthlyTheme }),
      events: data.events.map(event => {
        if (event.type === 'import') return { type: 'import', validationVersion: event.validationVersion,
          data: exportImport(validate(event.data, { legacyAssetCategories: event.validationVersion === undefined }).payload),
          savedAt: event.savedAt };
        if (event.type === 'claim') return { type: 'claim', calculation: event.calculation, kind: event.kind, at: event.at };
        if (event.type === 'monthlyClaim' || event.type === 'importRestore') return event;
        return { type: 'categories', keys: event.keys };
      })
    };
    confirmAction('復元の確認', `月別収支 ${months.size}件、資産 ${assets.length}件、請求履歴 ${prepared.claims.length + (prepared.monthlyEvents?.length ?? 0)}件でこの端末のデータを置き換えます。`,
      () => save(next, 'バックアップを復元しました。', { base, replaceInvalid, resetBackupReminder: true }), '復元する');
  });
}
function openReset() {
  const base = saved;
  const replaceInvalid = Boolean(storageError);
  confirmAction('データ初期化の確認', 'この端末に保存した資産台帳の収支・資産・請求履歴・設定をすべて消去します。',
    () => save(blank(), '資産台帳のデータを初期化しました。', { base, replaceInvalid, resetBackupReminder: true }), '初期化する');
}
function openPrompt() {
  const field = promptField();
  const result = p('', 'muted');
  result.setAttribute('role', 'status');
  open('Muse用データ取得プロンプト', field, el('div', 'actions',
    button('Muse用プロンプトをコピー', () => copyPrompt(result, field))), result);
}
$('import-button').onclick = () => openImport();
window.addEventListener('storage', event => {
  if (event.storageArea !== localStorage || (event.key !== KEY && event.key !== null)) return;
  const previous = saved;
  const previousError = storageError;
  load();
  if (previous === saved && previousError === storageError) return;
  if (dialog.open) dialog.close();
  render();
  notify(storageError || '別の画面からの変更を反映しました。');
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', updateTheme);
load();
render();
notify(storageError || (!navigator.locks?.request ? SAVE_READ_ONLY : ''));
if ('serviceWorker' in navigator) {
  let reloadOnActivation = false;
  let updateButton;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadOnActivation) location.reload();
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(registration => {
    function announceUpdate() {
      if (!registration.waiting || !navigator.serviceWorker.controller || updateButton) return;
      updateButton = button('アプリを更新', () => {
        const waiting = registration.waiting;
        if (!waiting) return location.reload();
        reloadOnActivation = true;
        waiting.postMessage('ACTIVATE_UPDATE');
      });
      const banner = $('app-update');
      banner.append(p('新しいバージョンを利用できます。編集中の内容を保存してから更新してください。'), updateButton);
      banner.hidden = false;
    }
    announceUpdate();
    registration.addEventListener('updatefound', () => {
      registration.installing?.addEventListener('statechange', announceUpdate);
    });
  }).catch(() => {
    if (!storageError && navigator.locks?.request) notify('オフライン機能を準備できませんでした。オンラインでの取り込みと保存は利用できます。');
  });
}
