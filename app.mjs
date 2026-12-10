import { VERSION, yen, sum, fresh, validate, exportImport, derive, plan, claimEntries, claimSummary, appendClaim, restore } from './finance.mjs';
import { musePrompt } from './muse.mjs';

const KEY = 'finance_dashboard_v1';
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
let running = false;

const pages = {
  home: ['ホーム', 'M3 10l9-7 9 7v10H3z M9 20v-6h6v6'],
  cash: ['収支', 'M4 19h16M6 15V9m6 6V5m6 10v-4'],
  claims: ['請求', 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6m-6 4h6'],
  assets: ['資産', 'M3 9l9-5 9 5H3zm2 10h14M7 10v6m5-6v6m5-6v6'],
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
  return el('section', 'card metric', el('h2', '', label), el('strong', 'amount', yen(value)), comparison);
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
function donut(items, label) {
  const positive = items.filter(item => item.amount > 0);
  const total = sum(positive.map(item => item.amount));
  if (!total) return empty('円グラフに表示できる正の金額がありません。');
  const colors = ['#222', '#888', '#494949', '#b4b4b4', '#666', '#d1d1d1'];
  const segments = positive.length > 6 ? [...positive.slice(0, 5), { label: 'その他', amount: sum(positive.slice(5).map(item => item.amount)) }] : positive;
  const svg = svgNode('svg', { viewBox: '0 0 100 100', role: 'img', 'aria-label': label });
  const legend = el('div', 'legend');
  let offset = 0;
  segments.forEach((item, index) => {
    const length = item.amount * 100 / total;
    svg.append(svgNode('circle', { cx: 50, cy: 50, r: 39, pathLength: 100, transform: 'rotate(-90 50 50)', fill: 'none',
      stroke: colors[index], 'stroke-width': 13, 'stroke-dasharray': `${length} ${100 - length}`, 'stroke-dashoffset': -offset }));
    offset += length;
    const swatch = svgNode('svg', { width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true' });
    swatch.append(svgNode('rect', { x: 1, y: 1, width: 10, height: 10, rx: 2, fill: colors[index], stroke: 'currentColor', 'stroke-opacity': '.25' }));
    legend.append(row(el('span', 'legend-label', swatch, el('span', '', item.label)), `${Math.round(length)}%`));
  });
  return el('div', 'donut', svg, legend);
}
function assetTrend(assets) {
  const dated = new Map();
  for (const item of assets) if (item.date && !dated.has(item.date)) dated.set(item.date, item.net);
  return lineChart([...dated].slice(0, 18).reverse().map(([day, value]) => ({
    label: day, time: Date.parse(day), value
  })), '残高基準日ごとの純資産の推移');
}
function monthTrend(months) {
  let month = [...months.keys()].sort().at(-1);
  const points = [];
  for (let i = 0; month && i < 12; i++, month = previousMonth(month)) {
    points.unshift({ label: month, value: months.get(month)?.balance });
    if (month === [...months.keys()].sort()[0]) break;
  }
  return lineChart(points, '月別収支の推移');
}
function renderHome({ months, assets, latest }) {
  const month = localMonth();
  const current = months.get(month);
  const last = assets[0];
  const claim = claimSummary(state);
  const hero = el('section', 'card hero',
    el('div', '', el('h2', '', '純資産'), el('strong', 'amount', yen(last?.net)),
      row('総資産', yen(last?.gross)), row('負債', yen(last?.debt))),
    el('div', '', el('h2', '', '資産推移'), assetTrend(assets)));
  const priorMonth = months.get(previousMonth(month));
  const monthly = card('当月の収支・前月比', p(`${statusLabel(current)} ／ ${comparisonLabel(current, priorMonth)}`, 'muted'), cashMetrics(current, priorMonth));
  const due = card('親への未請求額', el('strong', 'amount', yen(claim.due)),
    claim.delta < 0 && p(`返金・訂正による繰越調整 ${yen(claim.delta)}`, 'muted'), claimGaps(claim),
    el('div', 'actions', button('請求を確認', () => go('claims'))));
  const updated = card('最終データ取得', el('strong', 'number', date(latest)), el('div', 'actions', button('取り込み履歴', () => go('history'))));
  view.append(hero, monthly, grid(due, updated));
}
function flowCard(title, entry, label) {
  const result = card(title);
  if (!entry?.categories?.length) {
    result.append(empty(entry?.categories ? 'カテゴリーはありません。' : 'カテゴリーは未取得です。'));
    return result;
  }
  result.append(donut(entry.categories.map(item => ({ label: item.large_category, amount: item.amount_jpy })), `正の${label}カテゴリー比率`),
    entry.categories.some(item => item.amount_jpy < 0) && p('負の調整額は下の明細に表示します。', 'muted'));
  for (const item of entry.categories) {
    const details = el('details', '', el('summary', '', item.large_category, el('strong', 'number', yen(item.amount_jpy))));
    if (!item.subcategories?.length) details.append(p(item.subcategories ? '中項目なし' : '中項目は未取得', 'muted'));
    else for (const sub of item.subcategories) details.append(row(sub.middle_category, yen(sub.amount_jpy)));
    result.append(details);
  }
  return result;
}
function renderCash({ months }) {
  const choices = [...new Set([localMonth(), ...months.keys()])].sort().reverse();
  const select = el('select', '');
  select.setAttribute('aria-label', '表示する年月');
  for (const month of choices) {
    const option = el('option', '', monthLabel(month));
    option.value = month;
    select.append(option);
  }
  select.value = choices.includes(selectedMonth) ? selectedMonth : choices[0];
  select.onchange = () => { selectedMonth = select.value; render(); $('view').querySelector('select').focus(); };
  const current = months.get(select.value);
  const prior = months.get(previousMonth(select.value));
  view.append(el('div', 'hd', select, p(statusLabel(current), 'muted')),
    p(comparisonLabel(current, prior), 'muted'), cashMetrics(current, prior), card('月別収支の推移', monthTrend(months)),
    grid(flowCard('支出の内訳', current?.expenses, '支出'), flowCard('収入の内訳', current?.income, '収入')));
}
function claimHistory() {
  return state.claims.length ? [...state.claims].reverse().map(item => row(item.kind === 'baseline' ? '初期基準額設定' : '請求確定',
    item.kind === 'baseline' ? yen(sum(item.rows.map(row => row.amount))) : yen(item.due), date(item.at))) : [empty('請求履歴はまだありません。')];
}
function renderClaims() {
  const claim = claimSummary(state);
  const details = card('大項目別の請求内訳');
  const grouped = new Map();
  for (const row of claim.rows) {
    if (!grouped.has(row.large)) grouped.set(row.large, []);
    grouped.get(row.large).push(row);
  }
  for (const [label, rows] of grouped) {
    const section = el('details', '', el('summary', '', label, el('strong', 'number', yen(sum(rows.map(row => row.delta))))));
    for (const item of [...rows].sort((a, b) => b.month.localeCompare(a.month))) section.append(row(item.middle, yen(item.delta), monthLabel(item.month)));
    details.append(section);
  }
  if (!grouped.size) details.append(empty('請求対象に該当する取り込み済みの支出がありません。'));
  const confirm = button('請求を確定', () => openClaim('bill'), 'primary');
  confirm.disabled = !claim.hasData || claim.due <= 0;
  const baseline = state.claims.length ? null : button('初期基準額を設定', () => openClaim('baseline'));
  if (baseline) baseline.disabled = !claim.hasData || !claim.rows.length;
  const history = card('請求履歴', ...claimHistory());
  view.append(el('div', 'metrics', metric('請求対象累計額', claim.total), metric('前回までの基準額', claim.baseline), metric('今回の増加額', claim.delta)),
    card('未請求額', el('strong', 'amount', yen(claim.due)),
      claim.delta < 0 && p(`返金・訂正による繰越調整 ${yen(claim.delta)}`, 'muted') || '',
      claimGaps(claim),
      el('div', 'actions', confirm, button('対象カテゴリーを設定', () => go('settings')),
        baseline)),
    grid(details, history));
}
function renderAssets({ assets }) {
  const [now, prior] = assets;
  const debtRows = [
    ...(now?.accounts ?? []).filter(item => item.amount < 0).map(item => row(item.label, yen(-item.amount), item.category)),
    ...(now?.liabilities ?? []).filter(item => !item.included).map(item => row(item.label, yen(item.amount), item.category))
  ];
  const accounts = now?.accounts;
  const accountList = items => items?.length ? items.map(item => row(item.label, yen(item.amount), item.category)) :
    [empty(items ? '該当する口座がありません。' : '口座残高は未取得です。')];
  const categories = now?.categories;
  view.append(p(`残高基準日 ${now?.date ?? '未取得'} ／ 取得日時 ${date(now?.at)}`, 'muted'),
    prior && p(`比較対象の残高基準日 ${prior.date ?? '未取得'} ／ 取得日時 ${date(prior.at)}`, 'muted'),
    el('div', 'metrics', metric('総資産', now?.gross, change(now?.gross, prior?.gross)),
      metric('負債', now?.debt, change(now?.debt, prior?.debt)), metric('純資産', now?.net, change(now?.net, prior?.net))),
    grid(card('資産の構成', donut(categories ?? [], '資産構成比率'),
      ...(categories?.map(item => row(item.label, yen(item.amount))) ?? [])), card('資産推移', assetTrend(assets))),
    grid(card('口座別残高', ...accountList(accounts)),
      card('電子マネー・ポイント', ...accountList(accounts?.filter(item => /電子マネー|ポイント/.test(item.category))))),
    grid(card('保有明細', ...(now?.holdings?.length ? now.holdings.map(item => row(item.label, yen(item.amount))) : [empty('表示できる明細がありません。')])),
      card('負債明細', ...(debtRows.length ? debtRows : [empty(now?.debt === 0 ? '負債はありません。' : '負債明細は未取得です。')]))));
}
function renderHistory({ assets, months }) {
  view.append(grid(
    card('取り込み履歴', ...(state.imports.length ? [...state.imports].reverse().map(item =>
      row(date(item.at), '反映済み', `${item.months.length}か月・資産${item.assets ? 1 : 0}件 ／ 保存 ${date(item.savedAt)}`)) : [empty('取り込み履歴はありません。')])),
    card('請求確定履歴', ...claimHistory()),
    card('資産取得履歴', ...(assets.length ? [...assets].sort((a, b) => b.at.localeCompare(a.at)).map(item => row(date(item.at), yen(item.net), item.date ?? '残高基準日未取得')) : [empty('資産取得履歴はありません。')])),
    card('過去の月別収支', ...(months.size ? [...months.keys()].sort().reverse().map(month => {
      const item = months.get(month);
      return row(monthLabel(month), yen(item.balance), `${statusLabel(item)} ／ 取得 ${date(item.at)}`);
    }) : [empty('月別収支の履歴はありません。')]))));
}
function renderSettings({ months }) {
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
  for (const month of months.values()) for (const entry of claimEntries(month.expenses) ?? []) pairs.set(entry.key, [entry.large, entry.middle]);
  for (const claim of state.claims) for (const item of claim.rows) pairs.set(item.key, JSON.parse(item.key));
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
    confirmAction('請求対象の変更', '無効にしたカテゴリーの未請求分は保留されます。請求済みの金額に対する返金調整は、引き続き請求額に反映されます。', () => save(next, '請求対象を更新しました。', { base }));
  };
  view.append(grid(card('請求対象カテゴリー', p('既定では中項目「請求分」を自動で対象にします。個別に設定すると、大項目と中項目の組み合わせで対象を指定できます。', 'muted'),
    pairs.size ? options : empty('収支を取り込むとカテゴリーを選べます。'),
    el('div', 'actions', pairs.size ? button('選択内容を保存', () => setCategories(checks.filter(([, node]) => node.checked).map(([key]) => key))) : null,
      state.claimKeys !== null ? button('既定に戻す', () => setCategories(null)) : null)),
    card('テーマ', theme)),
    grid(card('バックアップと復元', p('バックアップは暗号化されていません。収支・口座残高・請求履歴が含まれるため、安全な場所に保管してください。', 'muted'),
      p(`このアプリの保存データ量（UTF-8換算） ${new Intl.NumberFormat('ja-JP').format(new Blob([saved ?? '']).size)} バイト`, 'muted'),
      el('div', 'actions', button('JSONバックアップ', download), button('JSON復元', openRestore), button('データ初期化', openReset, 'danger'))),
    card('アプリ情報', p('資産台帳 1.1 ／ マネーフォワード ME の Muse JSON に対応', 'muted'),
      el('div', 'actions', button('Muse用プロンプト', openPrompt)))));
}
function updateTheme() {
  document.documentElement.dataset.theme = state.theme;
  const dark = state.theme === 'dark' || (state.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]').content = dark ? '#161616' : '#f6f6f6';
}
function render() {
  const [label] = pages[page];
  $('page-title').textContent = page === 'home' ? '資産ダッシュボード' : label;
  $('page-context').textContent = page === 'home' ? monthLabel(localMonth()) : '資産台帳';
  document.title = `${label} | 資産台帳`;
  for (const node of nav.children) {
    if (node.dataset.page === page) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  updateTheme();
  view.replaceChildren();
  try { ({ home: renderHome, cash: renderCash, claims: renderClaims, assets: renderAssets, history: renderHistory, settings: renderSettings })[page](derive(state)); }
  catch (error) { view.append(p(error.message, 'errors')); }
}
function go(next) {
  page = next;
  render();
  window.scrollTo(0, 0);
  $('content').focus({ preventScroll: true });
}
for (const [key, [label, path]] of Object.entries(pages)) {
  const icon = svgNode('svg', { width: 20, height: 20, viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.65, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  icon.append(svgNode('path', { d: path }));
  const item = button('', () => go(key));
  item.dataset.page = key;
  item.append(icon, el('span', '', label));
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
async function save(next, message, { base, replaceInvalid = false }) {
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
      claimSummary(prepared);
      const raw = JSON.stringify(next);
      localStorage.setItem(KEY, raw);
      saved = raw;
      state = prepared;
      backup = next;
      storageError = '';
    });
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
function open(title, ...nodes) {
  $('dialog-title').textContent = title;
  dialogBody.replaceChildren(...nodes);
  if (!dialog.open) dialog.showModal();
  else $('close-dialog').focus();
}
$('close-dialog').onclick = () => dialog.close();
function confirmAction(title, description, action, label = '確定する') {
  open(title, p(description), el('div', 'actions', button('キャンセル', () => dialog.close()), button(label, action, 'primary')));
}
function inputFile() {
  const node = el('input', '');
  node.type = 'file';
  node.accept = '.json,application/json';
  node.setAttribute('aria-label', 'JSONファイル');
  return node;
}
function chooser(title, description, next) {
  const textarea = el('textarea', '');
  textarea.placeholder = 'ここにJSONを貼り付け';
  textarea.setAttribute('aria-label', 'JSONを貼り付け');
  const file = inputFile();
  const errors = p('', 'errors');
  errors.setAttribute('role', 'alert');
  const preview = button('プレビュー', async () => {
    errors.textContent = '';
    preview.disabled = true;
    try {
      const text = file.files[0] ? await file.files[0].text() : textarea.value;
      if (text.length > 3_000_000) throw new Error('JSONが大きすぎます。対象期間を分割してください。');
      let data;
      try { data = JSON.parse(text); }
      catch (error) { throw new Error('JSONの構文を確認してください。 ' + error.message); }
      if (dialog.open && dialogBody.contains(preview)) next(data);
    } catch (error) { errors.textContent = error.message; }
    finally { preview.disabled = false; }
  }, 'primary');
  file.onchange = () => { textarea.disabled = Boolean(file.files[0]); };
  open(title, el('div', 'stack', p(description, 'muted'), textarea, file, errors, el('div', 'actions', preview)));
}
function openImport() {
  chooser('データ取り込み', 'MuseのJSONを貼り付けるか、ファイルを選択してください。', data => {
    const { errors, payload } = validate(data);
    if (errors.length) throw new Error(errors.join('\n'));
    const base = saved;
    const update = plan(state, payload);
    const lines = el('ul', '', ...update.notes.map(note => el('li', '', note)));
    if (!update.changed) {
      open('取り込み結果', p('保存する変更はありません。'), lines, button('戻る', openImport));
      return;
    }
    const next = { ...backup, events: [...backup.events, { type: 'import', validationVersion: 2, data: exportImport(update.record), savedAt: new Date().toISOString() }] };
    const proposed = restore(next);
    const claim = claimSummary(proposed);
    const askBaseline = !state.imports.length && claim.hasData && claim.rows.length;
    let choice;
    if (askBaseline) {
      choice = el('select', '');
      choice.setAttribute('aria-label', '初回の請求基準額');
      for (const [value, label] of [['', '請求済みかどうか選択'], ['no', '未請求として取り込む'], ['yes', '請求済みとして初期基準額に設定']]) {
        const option = el('option', '', label); option.value = value; choice.append(option);
      }
    }
    const apply = button('取り込む', () => {
      const confirmed = choice?.value === 'yes'
        ? { ...next, events: [...next.events, { type: 'claim', calculation: 2, kind: 'baseline', at: new Date().toISOString() }] }
        : next;
      save(confirmed, 'データを取り込みました。', { base });
    }, 'primary');
    apply.disabled = Boolean(askBaseline);
    if (choice) choice.onchange = () => { apply.disabled = !choice.value; };
    open('取り込みプレビュー', p(`取得日時 ${date(payload.at)}`, 'muted'), lines,
      claimGaps(claim), askBaseline ? el('div', 'stack', p(`最初に取り込む請求対象額は ${yen(claim.total)} です。全額をすでに請求しましたか？`), choice) : null,
      el('div', 'actions', button('戻る', openImport), apply));
  });
}
function openClaim(kind) {
  const base = saved;
  const at = new Date().toISOString();
  try {
    const updated = appendClaim(state, kind, at).claims.at(-1);
    const next = { ...backup, events: [...backup.events, { type: 'claim', calculation: 2, kind, at }] };
    confirmAction(kind === 'bill' ? '請求を確定' : '初期基準額を設定',
      kind === 'bill' ? `${yen(updated.due)} を請求履歴に記録し、対象月ごとの基準額を更新します。` :
        `現在の対象累計 ${yen(sum(updated.rows.map(row => row.amount)))} を請求済みとして記録します。`,
      () => save(next, kind === 'bill' ? '請求を確定しました。' : '初期基準額を設定しました。', { base }));
  } catch (error) { notify(error.message); }
}
function download() {
  if (storageError) { notify(storageError); return; }
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
  const link = el('a', '');
  link.href = url;
  link.download = `finance-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function openRestore() {
  chooser('バックアップ復元', '資産台帳から書き出したバックアップを選択してください。', data => {
    const prepared = restore(data);
    const { months, assets } = derive(prepared);
    const base = saved;
    const replaceInvalid = Boolean(storageError);
    const next = { ...blank(), theme: data.theme, events: data.events.map(event => event.type === 'import' ?
      { type: 'import', validationVersion: event.validationVersion,
        data: exportImport(validate(event.data, { legacyAssetCategories: event.validationVersion === undefined }).payload), savedAt: event.savedAt } : event.type === 'claim' ?
      { type: 'claim', calculation: event.calculation, kind: event.kind, at: event.at } : { type: 'categories', keys: event.keys }) };
    confirmAction('復元の確認', `月別収支 ${months.size}件、資産 ${assets.length}件、請求履歴 ${prepared.claims.length}件でこの端末のデータを置き換えます。`,
      () => save(next, 'バックアップを復元しました。', { base, replaceInvalid }), '復元する');
  });
}
function openReset() {
  const base = saved;
  const replaceInvalid = Boolean(storageError);
  confirmAction('データ初期化の確認', 'この端末に保存した資産台帳の収支・資産・請求履歴・設定をすべて消去します。',
    () => save(blank(), '資産台帳のデータを初期化しました。', { base, replaceInvalid }), '初期化する');
}
function openPrompt() {
  const field = el('textarea', '');
  field.value = musePrompt;
  field.readOnly = true;
  field.rows = 12;
  field.setAttribute('aria-label', 'Muse用データ取得プロンプト');
  const result = p('', 'muted');
  result.setAttribute('role', 'status');
  open('Muse用データ取得プロンプト', field, el('div', 'actions', button('プロンプトをコピー', async () => {
    try { await navigator.clipboard.writeText(musePrompt); result.textContent = 'コピーしました。'; }
    catch { field.focus(); field.select(); result.textContent = '選択した文章をコピーしてください。'; }
  })), result);
}
$('import-button').onclick = openImport;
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
