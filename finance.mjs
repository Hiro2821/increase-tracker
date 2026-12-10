export const VERSION = 1;
export const yen = n => n == null ? '未取得' : new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' }).format(n);
export const sum = values => {
  const total = values.reduce((total, value) => total + BigInt(value), 0n);
  if (!Number.isSafeInteger(Number(total))) throw new Error('金額の合計が安全に計算できる範囲を超えています。');
  return Number(total);
};
export const pair = (large, middle) => JSON.stringify([large, middle]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const monthOK = value => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const dateOK = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const timeOK = value => typeof value === 'string' && dateOK(value.slice(0, 10)) &&
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));
const stable = value => Array.isArray(value) ? value.map(stable) : object(value) ?
  Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
export const fresh = () => ({ version: VERSION, imports: [], claims: [], claimKeys: null, theme: 'system' });

export function validate(data) {
  const errors = [];
  const fail = (path, reason) => errors.push(`${path} — ${reason}`);
  function obj(value, path) {
    if (!object(value)) { fail(path, 'オブジェクトが必要です'); return {}; }
    return value;
  }
  function list(value, path, read) {
    if (value === null) return null;
    if (!Array.isArray(value)) { fail(path, '配列または null が必要です'); return null; }
    return value.map((item, i) => read(obj(item, `${path}[${i}]`), `${path}[${i}]`));
  }
  function name(value, path) {
    if (typeof value !== 'string' || !value.trim()) fail(path, '空でない文字列が必要です');
    return typeof value === 'string' ? value : '';
  }
  function money(value, path) {
    if (value === null) return null;
    if (!Number.isSafeInteger(value)) { fail(path, '整数の円額または null が必要です'); return null; }
    return value;
  }
  function total(values) {
    return values == null || values.some(n => n == null) ? null : sum(values);
  }
  function match(actual, expected, path) {
    if (actual != null && expected != null && actual !== expected) fail(path, `内訳からの計算値（${yen(expected)}）と一致しません`);
  }
  function distinct(items, key, path) {
    if (items && new Set(items.map(key)).size !== items.length) fail(path, '重複した項目があります');
  }
  function flow(value, path) {
    if (value === null) return null;
    const entry = obj(value, path);
    const categories = list(entry.categories, path + '.categories', (category, p) => {
      const subcategories = list(category.subcategories, p + '.subcategories', (sub, s) => ({
        middle_category: name(sub.middle_category, s + '.middle_category'),
        amount_jpy: money(sub.amount_jpy, s + '.amount_jpy')
      }));
      distinct(subcategories, item => item.middle_category, p + '.subcategories');
      const amount = money(category.amount_jpy, p + '.amount_jpy');
      match(amount, total(subcategories?.map(sub => sub.amount_jpy)), p + '.amount_jpy');
      return { large_category: name(category.large_category, p + '.large_category'), amount_jpy: amount, subcategories };
    });
    distinct(categories, item => item.large_category, path + '.categories');
    const amount = money(entry.total_jpy, path + '.total_jpy');
    match(amount, total(categories?.map(category => category.amount_jpy)), path + '.total_jpy');
    return { total_jpy: amount, categories };
  }
  try {
    const root = obj(data, 'JSON');
    const source = name(root.source, 'source');
    if (root.currency !== 'JPY') fail('currency', 'JPY が必要です');
    if (!timeOK(root.retrieved_at)) fail('retrieved_at', 'タイムゾーン付きの有効な ISO 8601 日時が必要です');
    if (!(object(root.target_period) || typeof root.target_period === 'string')) fail('target_period', '期間の文字列またはオブジェクトが必要です');
    if (!(root.unavailable === null || Array.isArray(root.unavailable) || object(root.unavailable))) fail('unavailable', '配列、オブジェクトまたは null が必要です');
    const validation = obj(root.validation, 'validation');
    if (validation.month_status !== undefined) {
      for (const [month, status] of Object.entries(obj(validation.month_status, 'validation.month_status'))) {
        if (!monthOK(month) || !['partial', 'final'].includes(status)) fail('validation.month_status.' + month, '有効な年月と partial または final が必要です');
      }
    }
    const months = list(root.months, 'months', (item, p) => {
      if (!monthOK(item.month)) fail(p + '.month', 'YYYY-MM が必要です');
      const income = flow(item.income, p + '.income');
      const expenses = flow(item.expenses, p + '.expenses');
      const balance = money(item.balance_jpy, p + '.balance_jpy');
      if (income?.total_jpy != null && expenses?.total_jpy != null) match(balance, sum([income.total_jpy, -expenses.total_jpy]), p + '.balance_jpy');
      const claim = item.claim_subcategory;
      let claimAmount = claim;
      let claimName = '請求分';
      if (object(claim)) {
        claimName = name(claim.middle_category ?? '請求分', p + '.claim_subcategory.middle_category');
        claimAmount = claim.total_jpy ?? claim.amount_jpy ?? (claim.total_jpy === null || claim.amount_jpy === null ? null : undefined);
      }
      claimAmount = money(claimAmount, p + '.claim_subcategory');
      const entries = claimEntries(expenses);
      match(claimAmount, entries && total(entries.filter(row => row.middle === claimName).map(row => row.amount)), p + '.claim_subcategory');
      const status = item.status ?? validation.month_status?.[item.month] ?? 'unknown';
      if (!['partial', 'final', 'unknown'].includes(status)) fail(p + '.status', 'partial、final、unknown のいずれかが必要です');
      if (item.status && validation.month_status?.[item.month] && item.status !== validation.month_status[item.month]) fail(p + '.status', 'validation.month_status と一致しません');
      const complete = balance != null && [income, expenses].every(entry =>
        entry?.total_jpy != null && entry.categories?.every(category =>
          category.amount_jpy != null && category.subcategories?.every(sub => sub.amount_jpy != null)));
      return { month: item.month, status, income, expenses, balance, complete, claimName, claimAmount };
    });
    distinct(months, item => item.month, 'months');
    let assets = null;
    if (root.assets !== null) {
      const a = obj(root.assets, 'assets');
      if (a.as_of_date !== null && !dateOK(a.as_of_date)) fail('assets.as_of_date', '有効な YYYY-MM-DD または null が必要です');
      const gross = money(a.gross_assets_jpy_calculated, 'assets.gross_assets_jpy_calculated');
      const debt = money(a.liabilities_jpy_calculated, 'assets.liabilities_jpy_calculated');
      const net = money(a.net_assets_jpy_calculated, 'assets.net_assets_jpy_calculated');
      if (gross < 0 || debt < 0) fail('assets', '総資産と負債は正の金額または0円で記録してください');
      if (gross != null && debt != null) match(net, sum([gross, -debt]), 'assets.net_assets_jpy_calculated');
      const categories = list(a.by_asset_category, 'assets.by_asset_category', (item, p) => ({
        label: name(item.asset_category, p + '.asset_category'),
        amount: money(item.amount_jpy, p + '.amount_jpy')
      }));
      distinct(categories, row => row.label, 'assets.by_asset_category');
      if (categories?.some(row => row.amount < 0)) fail('assets.by_asset_category', '負債を資産カテゴリーに含めないでください');
      match(gross, total(categories?.map(row => row.amount)), 'assets.gross_assets_jpy_calculated（カテゴリー）');
      const accounts = list(a.accounts, 'assets.accounts', (item, p) => ({
        category: name(item.asset_category, p + '.asset_category'),
        label: name(item.account_name, p + '.account_name'),
        amount: money(item.balance_jpy, p + '.balance_jpy')
      }));
      distinct(accounts, row => pair(row.category, row.label), 'assets.accounts');
      const holdings = list(a.holdings, 'assets.holdings', (item, p) => ({
        label: name(item.name ?? item.holding_name, p + '.name'),
        amount: money(Object.hasOwn(item, 'value_jpy') ? item.value_jpy : item.amount_jpy, p + '.value_jpy')
      }));
      const liabilities = list(a.liabilities, 'assets.liabilities', (item, p) => {
        const amount = money(Object.hasOwn(item, 'amount_jpy') ? item.amount_jpy : item.balance_jpy, p + '.amount_jpy');
        const label = name(item.name ?? item.account_name, p + '.name');
        const matching = accounts?.filter(row => row.label === (item.account_name ?? label) && row.amount < 0) ?? [];
        if (matching.length > 1 || (matching.length === 1 && amount != null && -matching[0].amount !== Math.abs(amount))) {
          fail(p, '同名の負の口座残高との対応または金額を確認してください');
        }
        return { label, amount: amount == null ? null : Math.abs(amount), included: matching.length === 1, accountName: matching[0]?.label };
      });
      distinct(liabilities, row => row.label, 'assets.liabilities');
      const accountAmounts = accounts?.map(row => row.amount);
      if (total(accountAmounts) !== null) {
        match(gross, total(accountAmounts.map(n => Math.max(n, 0))), 'assets.gross_assets_jpy_calculated（口座）');
        const negative = total(accountAmounts.map(n => Math.max(-n, 0)));
        const additional = total(liabilities?.filter(row => !row.included).map(row => row.amount));
        if (additional != null) match(debt, sum([negative, additional]), 'assets.liabilities_jpy_calculated');
        if (debt != null && debt < negative) fail('assets.liabilities_jpy_calculated', '負の口座残高合計を下回っています');
      }
      assets = { date: a.as_of_date, gross, debt, net, categories, accounts, holdings, liabilities };
    }
    return { errors, payload: errors.length ? null : {
      source, at: new Date(root.retrieved_at).toISOString(), months: months ?? [], assets
    } };
  } catch (error) {
    fail('JSON', error.message);
    return { errors, payload: null };
  }
}

// Only retain fields used by the application, excluding extra Muse output.
export function exportImport(record) {
  const a = record.assets;
  return {
    source: record.source,
    retrieved_at: record.at,
    currency: 'JPY',
    target_period: { months: record.months.map(entry => entry.month) },
    unavailable: [],
    validation: {},
    months: record.months.map(entry => ({
      month: entry.month,
      status: entry.status,
      income: entry.income,
      expenses: entry.expenses,
      balance_jpy: entry.balance,
      claim_subcategory: { middle_category: entry.claimName, total_jpy: entry.claimAmount }
    })),
    assets: a ? {
      as_of_date: a.date,
      gross_assets_jpy_calculated: a.gross,
      liabilities_jpy_calculated: a.debt,
      net_assets_jpy_calculated: a.net,
      by_asset_category: a.categories?.map(row => ({ asset_category: row.label, amount_jpy: row.amount })) ?? null,
      accounts: a.accounts?.map(row => ({ asset_category: row.category, account_name: row.label, balance_jpy: row.amount })) ?? null,
      holdings: a.holdings?.map(row => ({ name: row.label, value_jpy: row.amount })) ?? null,
      liabilities: a.liabilities?.map(row => ({ name: row.label, amount_jpy: row.amount, account_name: row.accountName })) ?? null
    } : null
  };
}

export function claimEntries(expenses) {
  if (!expenses?.categories || expenses.categories.some(category => !category.subcategories)) return null;
  return expenses.categories.flatMap(category => category.subcategories.map(sub => ({
    key: pair(category.large_category, sub.middle_category),
    large: category.large_category, middle: sub.middle_category, amount: sub.amount_jpy
  })));
}

export function derive(state) {
  const months = new Map();
  const assets = [];
  for (const record of state.imports) {
    for (const entry of record.months) months.set(entry.month, { ...entry, at: record.at });
    if (record.assets) assets.push({ ...record.assets, at: record.at });
  }
  return { months, assets: assets.sort((a, b) => b.at.localeCompare(a.at)), latest: state.imports.reduce((at, entry) => entry.at > at ? entry.at : at, '') };
}

export function plan(state, payload) {
  const current = derive(state);
  const months = [];
  const notes = [];
  for (const entry of payload.months) {
    const existing = current.months.get(entry.month);
    const equal = existing && same({ ...existing, at: undefined }, entry);
    if (equal && existing.at >= payload.at) notes.push(`${entry.month}　同一データ`);
    else if (existing && existing.at >= payload.at) notes.push(`${entry.month}　同日時または古い取得日時のため保持`);
    else if (existing?.complete && (!entry.complete || (existing.status === 'final' && entry.status !== 'final'))) {
      notes.push(`${entry.month}　既存の完全な集計を保持`);
    } else {
      months.push(entry);
      notes.push(`${entry.month}　${equal ? '取得日時を更新' : existing ? '更新' : '追加'}　収入 ${yen(entry.income?.total_jpy)} ／ 支出 ${yen(entry.expenses?.total_jpy)}`);
    }
  }
  const assets = payload.assets && !current.assets.some(entry => entry.at === payload.at) ? payload.assets : null;
  if (payload.assets) notes.push(assets ? `資産スナップショットを追加　純資産 ${yen(assets.net)}` : '同一取得日時の資産スナップショットを保持');
  return { record: { ...payload, months, assets }, notes, changed: months.length > 0 || assets !== null };
}

export function claimSummary(state) {
  const { months } = derive(state);
  const baselines = new Map();
  for (const claim of state.claims) {
    for (const row of claim.rows) baselines.set(pair(row.month, row.key), row.amount);
  }
  const rows = [];
  const unavailable = [];
  for (const entry of months.values()) {
    const all = claimEntries(entry.expenses);
    if (!all) { unavailable.push(entry.month); continue; }
    const eligible = all.filter(row => state.claimKeys === null ? row.middle === '請求分' : state.claimKeys.includes(row.key));
    if (entry.expenses?.total_jpy == null || eligible.some(row => row.amount == null)) { unavailable.push(entry.month); continue; }
    const selected = new Map(eligible.map(row => [row.key, row.amount]));
    if (entry.expenses.categories.every(category => category.amount_jpy != null && category.subcategories.every(sub => sub.amount_jpy != null))) {
      for (const claim of state.claims) for (const row of claim.rows) {
        const [, middle] = JSON.parse(row.key);
        const active = state.claimKeys === null ? middle === '請求分' : state.claimKeys.includes(row.key);
        if (active && row.month === entry.month && !selected.has(row.key)) selected.set(row.key, 0);
      }
    }
    for (const [key, amount] of selected) {
      const [large, middle] = JSON.parse(key);
      const baseline = baselines.get(pair(entry.month, key)) ?? 0;
      rows.push({ month: entry.month, key, large, middle, amount, baseline, delta: sum([amount, -baseline]) });
    }
  }
  const delta = sum(rows.map(row => row.delta));
  return { rows, unavailable, total: sum(rows.map(row => row.amount)), baseline: sum(rows.map(row => row.baseline)), delta, due: Math.max(delta, 0) };
}

export function appendClaim(state, kind, at) {
  const info = claimSummary(state);
  if (kind === 'bill' && info.due <= 0) throw new Error('確定できる未請求額がありません。');
  if (kind === 'baseline' && (state.claims.length || !info.rows.length)) throw new Error('初期基準額を設定できません。');
  const rows = info.rows.map(({ month, key, amount }) => ({ month, key, amount }));
  return { ...state, claims: [...state.claims, { at, kind, due: kind === 'bill' ? info.due : 0, rows }] };
}

export function restore(backup) {
  if (!object(backup) || backup.version !== VERSION || !Array.isArray(backup.events)) throw new Error('対応するバックアップ形式ではありません。');
  if (!['system', 'light', 'dark'].includes(backup.theme)) throw new Error('テーマ設定が無効です。');
  function checkKeys(keys) {
    if (keys === null) return;
    if (!Array.isArray(keys) || keys.some(key => {
      if (typeof key !== 'string') return true;
      try { const names = JSON.parse(key); return !Array.isArray(names) || names.length !== 2 || names.some(name => typeof name !== 'string' || !name.trim()) || pair(...names) !== key; }
      catch { return true; }
    }) || new Set(keys).size !== keys.length) throw new Error('請求カテゴリー設定が無効です。');
  }
  const state = backup.events.reduce((state, event, index) => {
    if (!object(event)) throw new Error(`イベント ${index + 1} の形式が無効です。`);
    if (event.type === 'import') {
      const parsed = validate(event.data);
      if (parsed.errors.length) throw new Error(parsed.errors.join('\n'));
      const update = plan(state, parsed.payload);
      if (!update.changed) throw new Error('バックアップに重複した取り込みがあります。');
      if (!timeOK(event.savedAt)) throw new Error('取り込みの保存日時が無効です。');
      return { ...state, imports: [...state.imports, { ...update.record, savedAt: event.savedAt }] };
    }
    if (event.type === 'claim' && ['baseline', 'bill'].includes(event.kind) && timeOK(event.at)) return appendClaim(state, event.kind, event.at);
    if (event.type === 'categories') {
      checkKeys(event.keys);
      return { ...state, claimKeys: event.keys };
    }
    throw new Error(`イベント ${index + 1} の種類または内容が無効です。`);
  }, fresh());
  return { ...state, theme: backup.theme };
}
