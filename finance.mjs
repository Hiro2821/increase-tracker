export const VERSION = 2;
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
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));
const stable = value => Array.isArray(value) ? value.map(stable) : object(value) ?
  Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
function groupMonths(rows) {
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.month)) grouped.set(row.month, []);
    grouped.get(row.month).push(row);
  }
  return grouped;
}
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
export const fresh = () => ({ version: VERSION, imports: [], claims: [], claimKeys: null, theme: 'system' });

function periodBounds(period) {
  if (typeof period === 'string') return [period, period];
  if (object(period)) {
    for (const [from, to] of [['from', 'to'], ['start_date', 'end_date'], ['start', 'end']]) {
      if (Object.hasOwn(period, from) || Object.hasOwn(period, to)) return [period[from], period[to]];
    }
  }
  return null;
}

function periodStatus(month, bounds, retrievedDate) {
  if (!monthOK(month) || !bounds?.every(dateOK)) return 'unknown';
  const [from, to] = bounds;
  const first = month + '-01';
  const next = new Date(first + 'T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  const last = new Date(+next - 86400000).toISOString().slice(0, 10);
  if (from > first || retrievedDate < to) return 'unknown';
  if (to >= last && retrievedDate > last) return 'final';
  if (to >= first && to < last) return 'partial';
  return 'unknown';
}

export function validate(data, { legacyAssetCategories = false } = {}) {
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
    const bounds = periodBounds(root.target_period);
    if (bounds ? !bounds.every(value => monthOK(value) || dateOK(value)) ||
      bounds[0].slice(0, 7) > bounds[1].slice(0, 7) ||
      (bounds.every(dateOK) && bounds[0] > bounds[1]) : !object(root.target_period)) {
      fail('target_period', '有効な YYYY-MM または YYYY-MM-DD の期間が必要です');
    }
    const explicitMonths = root.target_period?.months;
    if (explicitMonths !== undefined && (!Array.isArray(explicitMonths) || !explicitMonths.every(monthOK))) {
      fail('target_period.months', 'YYYY-MM の配列が必要です');
    }
    if (!(root.unavailable === null || Array.isArray(root.unavailable) || object(root.unavailable))) fail('unavailable', '配列、オブジェクトまたは null が必要です');
    const retrievedDate = typeof root.retrieved_at === 'string' ? root.retrieved_at.slice(0, 10) : '';
    const validation = obj(root.validation, 'validation');
    if (validation.month_status !== undefined) {
      for (const [month, status] of Object.entries(obj(validation.month_status, 'validation.month_status'))) {
        if (!monthOK(month) || !['partial', 'final', 'unknown'].includes(status)) fail('validation.month_status.' + month, '有効な年月と partial、final、unknown のいずれかが必要です');
      }
    }
    const months = list(root.months, 'months', (item, p) => {
      if (!monthOK(item.month)) fail(p + '.month', 'YYYY-MM が必要です');
      const income = flow(item.income, p + '.income');
      const expenses = flow(item.expenses, p + '.expenses');
      const balance = money(item.balance_jpy, p + '.balance_jpy');
      if (income?.total_jpy != null && expenses?.total_jpy != null) match(balance, sum([income.total_jpy, -expenses.total_jpy]), p + '.balance_jpy');
      const claimPath = p + '.claim_subcategory';
      const claim = item.claim_subcategory;
      const entries = claimEntries(expenses);
      let claimName = '請求分';
      let claimAmount;
      let claimRows = null;
      if (Array.isArray(claim)) {
        claimRows = list(claim, claimPath, (item, path) => {
          const large = name(item.large_category, path + '.large_category');
          const middle = name(item.middle_category, path + '.middle_category');
          const amount = money(item.amount_jpy, path + '.amount_jpy');
          const category = expenses?.categories?.find(row => row.large_category === large);
          const sub = category?.subcategories?.find(row => row.middle_category === middle);
          if ((expenses?.categories && !category) || (category?.subcategories && !sub)) {
            fail(path, '対応する支出内訳がありません');
          }
          match(amount, sub?.amount_jpy, path + '.amount_jpy');
          return { large_category: large, middle_category: middle, amount_jpy: amount };
        });
        const key = row => pair(row.large_category, row.middle_category);
        distinct(claimRows, key, claimPath);
        const listed = new Set(claimRows.map(key));
        const middles = new Set(['請求分', ...claimRows.map(row => row.middle_category)]);
        for (const category of expenses?.categories ?? []) {
          for (const sub of category.subcategories ?? []) {
            if (middles.has(sub.middle_category) && sub.amount_jpy !== 0 &&
                !listed.has(pair(category.large_category, sub.middle_category))) {
              fail(claimPath, `支出内訳の「${category.large_category} ／ ${sub.middle_category}」が配列にありません`);
            }
          }
        }
        claimAmount = total(claimRows.filter(row => row.middle_category === claimName).map(row => row.amount_jpy));
      } else {
        if (object(claim)) claimName = name(claim.middle_category ?? claimName, claimPath + '.middle_category');
        claimAmount = money(object(claim) ? (Object.hasOwn(claim, 'total_jpy') ? claim.total_jpy : claim.amount_jpy) : claim, claimPath);
      }
      match(claimAmount, entries && total(entries.filter(row => row.middle === claimName).map(row => row.amount)), claimPath);
      const declaredStatus = validation.month_status?.[item.month];
      if (item.status != null && declaredStatus != null && item.status !== declaredStatus) {
        fail(p + '.status', `validation.month_status.${item.month} と一致しません`);
      }
      const status = item.status ?? declaredStatus ?? periodStatus(item.month, bounds, retrievedDate);
      if (!['partial', 'final', 'unknown'].includes(status)) fail(p + '.status', 'partial、final、unknown のいずれかが必要です');
      const complete = balance != null && [income, expenses].every(entry =>
        entry?.total_jpy != null && entry.categories?.every(category =>
          category.amount_jpy != null && category.subcategories?.every(sub => sub.amount_jpy != null)));
      return { month: item.month, status, income, expenses, balance, complete, claimName, claimAmount, claimRows };
    });
    distinct(months, item => item.month, 'months');
    const records = months ?? [];
    const expected = new Set(Array.isArray(explicitMonths) ? explicitMonths : []);
    if (bounds?.every(value => monthOK(value) || dateOK(value)) && errors.length === 0) {
      const [from, to] = bounds.map(value => value.slice(0, 7));
      const cursor = new Date(from + '-01T00:00:00Z');
      while (cursor.toISOString().slice(0, 7) <= to) {
        expected.add(cursor.toISOString().slice(0, 7));
        if (expected.size > 1200) { fail('target_period', '期間が100年を超えています'); break; }
        if (cursor.toISOString().slice(0, 7) === to) break;
        cursor.setUTCMonth(cursor.getUTCMonth() + 1);
      }
    }
    const present = new Set(records.map(record => record.month));
    for (const month of expected) {
      if (!present.has(month) && monthOK(month)) records.push({
        month, status: 'unknown', income: null, expenses: null, balance: null, complete: false,
        claimName: '請求分', claimAmount: null, claimRows: null
      });
    }
    let assets = null;
    if (root.assets !== null) {
      const a = obj(root.assets, 'assets');
      if (a.as_of_date !== null && !dateOK(a.as_of_date)) fail('assets.as_of_date', '有効な YYYY-MM-DD または null が必要です');
      const gross = money(a.gross_assets_jpy_calculated, 'assets.gross_assets_jpy_calculated');
      const signedDebt = money(a.liabilities_jpy_calculated, 'assets.liabilities_jpy_calculated');
      const debt = signedDebt === null ? null : Math.abs(signedDebt);
      const net = money(a.net_assets_jpy_calculated, 'assets.net_assets_jpy_calculated');
      if (gross < 0) fail('assets.gross_assets_jpy_calculated', '総資産は非負の金額です');
      if (gross != null && debt != null) match(net, sum([gross, -debt]), 'assets.net_assets_jpy_calculated');
      let categories = list(a.by_asset_category, 'assets.by_asset_category', (item, p) => ({
        label: name(item.asset_category, p + '.asset_category'),
        amount: money(item.amount_jpy, p + '.amount_jpy')
      }));
      distinct(categories, row => row.label, 'assets.by_asset_category');
      const accounts = list(a.accounts, 'assets.accounts', (item, p) => ({
        category: name(item.asset_category, p + '.asset_category'),
        label: name(item.account_name, p + '.account_name'),
        amount: money(item.balance_jpy, p + '.balance_jpy')
      }));
      distinct(accounts, row => pair(row.category, row.label), 'assets.accounts');
      const holdings = list(a.holdings, 'assets.holdings', (item, p) => ({
        label: name(item.name ?? item.holding_name, p + '.name'),
        amount: money(Object.hasOwn(item, 'value_jpy') ? item.value_jpy : Object.hasOwn(item, 'current_value_jpy') ? item.current_value_jpy : item.amount_jpy, p + '.value_jpy')
      }));
      const liabilities = list(a.liabilities, 'assets.liabilities', (item, p) => {
        const amount = money(Object.hasOwn(item, 'amount_jpy') ? item.amount_jpy : item.balance_jpy, p + '.amount_jpy');
        const label = name(item.name ?? item.account_name, p + '.name');
        const category = item.asset_category === undefined ? undefined : name(item.asset_category, p + '.asset_category');
        const accountName = item.account_name === undefined ? undefined : name(item.account_name, p + '.account_name');
        const matching = accounts?.filter(row => row.label === (accountName ?? label) &&
          (category === undefined || row.category === category) && row.amount < 0) ?? [];
        if (matching.length > 1 || (matching.length === 1 && amount != null && -matching[0].amount !== Math.abs(amount))) {
          fail(p, '負の口座残高との対応または金額を確認してください');
        }
        return { label, amount: amount == null ? null : Math.abs(amount), included: matching.length === 1,
          category: category ?? matching[0]?.category, accountName: accountName ?? matching[0]?.label };
      });
      distinct(liabilities, row => pair(row.category, row.accountName ?? row.label), 'assets.liabilities');
      const accountAmounts = accounts?.map(row => row.amount);
      const positiveByCategory = new Map();
      if (total(accountAmounts) !== null) {
        for (const row of accounts) {
          if (row.amount >= 0) positiveByCategory.set(row.category, sum([positiveByCategory.get(row.category) ?? 0, row.amount]));
        }
        match(gross, total(accountAmounts.map(n => Math.max(n, 0))), 'assets.gross_assets_jpy_calculated（口座）');
        const negative = total(accountAmounts.map(n => Math.max(-n, 0)));
        const additional = total(liabilities?.filter(row => !row.included).map(row => row.amount));
        if (additional != null) match(debt, sum([negative, additional]), 'assets.liabilities_jpy_calculated');
        if (debt != null && debt < negative) fail('assets.liabilities_jpy_calculated', '負の口座残高合計を下回っています');
      }
      const categoryTotal = total(categories?.map(row => row.amount));
      const hasNetCategories = categories?.some(row => row.amount < 0) ||
        (categoryTotal != null && net != null && categoryTotal === net && gross !== net);
      if (hasNetCategories) {
        const path = 'assets.by_asset_category';
        if (!accounts || accountAmounts.some(n => n == null) || categories.some(row => row.amount == null)) {
          fail(path, '純額形式の照合には全カテゴリーと全口座の金額が必要です');
        } else {
          const netByCategory = new Map();
          for (const row of accounts) {
            netByCategory.set(row.category, sum([netByCategory.get(row.category) ?? 0, row.amount]));
          }
          const supplied = new Map(categories.map(row => [row.label, row.amount]));
          const agrees = expected => [...new Set([...expected.keys(), ...supplied.keys()])].every(label =>
            (expected.get(label) ?? 0) === (supplied.get(label) ?? 0));
          const includingAdditional = new Map(netByCategory);
          const additional = liabilities?.filter(row => !row.included) ?? [];
          const labelled = additional.every(row => row.category && row.amount != null);
          if (labelled) for (const row of additional) {
            includingAdditional.set(row.category, sum([includingAdditional.get(row.category) ?? 0, -row.amount]));
          }
          if (!agrees(netByCategory) && !(labelled && agrees(includingAdditional))) fail(path, 'カテゴリーごとの純額が口座・負債明細と一致しません');
          categories = [...positiveByCategory].map(([label, amount]) => ({ label, amount }));
        }
      } else if (!legacyAssetCategories && categories && total(accountAmounts) !== null) {
        const supplied = new Set(categories.map(row => row.label));
        for (const row of categories) match(row.amount, positiveByCategory.get(row.label) ?? 0, `assets.by_asset_category（${row.label}）`);
        for (const [label, amount] of positiveByCategory) {
          if (amount > 0 && !supplied.has(label)) fail('assets.by_asset_category', `口座のカテゴリー「${label}」がありません`);
        }
      }
      match(gross, total(categories?.map(row => row.amount)), 'assets.gross_assets_jpy_calculated（カテゴリー）');
      assets = { date: a.as_of_date, gross, debt, net, categories, accounts, holdings, liabilities };
    }
    return { errors, payload: errors.length ? null : {
      source, at: new Date(root.retrieved_at).toISOString(), months: records, assets
    } };
  } catch (error) {
    fail('JSON', error.message);
    return { errors, payload: null };
  }
}

// Only retain fields used by the application, excluding extra Muse output.
export function exportImport(record) {
  const a = record.assets;
  const months = [...record.months, ...(record.retained ?? [])];
  return {
    source: record.source,
    retrieved_at: record.at,
    currency: 'JPY',
    target_period: { months: months.map(entry => entry.month) },
    unavailable: [],
    validation: {},
    months: months.map(entry => ({
      month: entry.month,
      status: entry.status,
      income: entry.income,
      expenses: entry.expenses,
      balance_jpy: entry.balance,
      claim_subcategory: entry.claimRows ?? { middle_category: entry.claimName, total_jpy: entry.claimAmount }
    })),
    assets: a ? {
      as_of_date: a.date,
      gross_assets_jpy_calculated: a.gross,
      liabilities_jpy_calculated: a.debt,
      net_assets_jpy_calculated: a.net,
      by_asset_category: a.categories?.map(row => ({ asset_category: row.label, amount_jpy: row.amount })) ?? null,
      accounts: a.accounts?.map(row => ({ asset_category: row.category, account_name: row.label, balance_jpy: row.amount })) ?? null,
      holdings: a.holdings?.map(row => ({ name: row.label, value_jpy: row.amount })) ?? null,
      liabilities: a.liabilities?.map(row => ({ name: row.label, amount_jpy: row.amount, account_name: row.accountName, asset_category: row.category })) ?? null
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

// A missing balance date is kept in history but cannot outrank a dated snapshot.
export function derive(state) {
  const months = new Map();
  const assets = [];
  const attempts = new Map();
  for (const record of state.imports) {
    for (const entry of record.months) months.set(entry.month, { ...entry, at: record.at });
    for (const entry of [...record.months, ...(record.retained ?? [])]) {
      const last = attempts.get(entry.month);
      if (!last || record.at >= last.at) attempts.set(entry.month, { ...entry, at: record.at });
    }
    if (record.assets) {
      const prior = assets.findIndex(entry => entry.at === record.at);
      if (prior >= 0) assets.splice(prior, 1);
      assets.push({ ...record.assets, at: record.at });
    }
  }
  return { months, attempts, assets: assets.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.at.localeCompare(a.at)), latest: state.imports.reduce((at, entry) => entry.at > at ? entry.at : at, '') };
}

function losesKnownCashflow(before, after) {
  if (before.balance != null && after.balance == null) return true;
  return ['income', 'expenses'].some(key => {
    const old = before[key];
    const next = after[key];
    if (old?.total_jpy != null && next?.total_jpy == null) return true;
    if (!old?.categories) return false;
    if (!next?.categories) return true;
    return old.categories.some(category => {
      const current = next.categories.find(item => item.large_category === category.large_category);
      if (!current) return next.total_jpy == null;
      if ((category.amount_jpy != null && current.amount_jpy == null) ||
          (category.subcategories && !current.subcategories)) return true;
      return category.subcategories?.some(sub => {
        const value = current.subcategories.find(item => item.middle_category === sub.middle_category);
        return sub.amount_jpy != null && (value ? value.amount_jpy == null : current.amount_jpy == null);
      });
    });
  });
}

export function plan(state, payload, { monthly = false, replaceSameTime = false } = {}) {
  const current = derive(state);
  const months = [];
  const notes = [];
  const retained = [];
  for (const entry of payload.months) {
    const existing = current.months.get(entry.month);
    const equal = existing && same({ ...existing, at: undefined }, entry);
    const latest = current.attempts.get(entry.month);
    const correction = replaceSameTime && latest?.at === payload.at && !same({ ...latest, at: undefined }, entry);
    if (monthly && latest && latest.at >= payload.at && !correction) notes.push(`${entry.month}　同日時または古い取得日時のため保持`);
    else if (equal && existing.at >= payload.at && !correction) notes.push(`${entry.month}　同一データ`);
    else if (existing && existing.at >= payload.at && !correction) notes.push(`${entry.month}　同日時または古い取得日時のため保持`);
    else if (existing && ((monthly && losesKnownCashflow(existing, entry)) ||
        (!entry.income && !entry.expenses && entry.balance === null) ||
        (existing.complete && (!entry.complete || (existing.status === 'final' && entry.status !== 'final'))))) {
      if (payload.at > current.attempts.get(entry.month).at || correction) {
        retained.push(entry);
        notes.push(`${entry.month}　既存の集計を保持し、今回の取得結果を記録`);
      } else notes.push(`${entry.month}　記録済みまたは古い取得結果のため既存の集計を保持`);
    } else {
      months.push(entry);
      notes.push(`${entry.month}　${equal ? '取得日時を更新' : existing ? '更新' : '追加'}　収入 ${yen(entry.income?.total_jpy)} ／ 支出 ${yen(entry.expenses?.total_jpy)}`);
    }
  }
  const sameAsset = current.assets.find(entry => entry.at === payload.at);
  const losesAssetData = sameAsset && payload.assets && (
    ['date', 'gross', 'debt', 'net', 'categories', 'accounts', 'holdings', 'liabilities'].some(key =>
      sameAsset[key] != null && payload.assets[key] == null) ||
    ['categories', 'accounts', 'holdings', 'liabilities'].some(key =>
      sameAsset[key]?.some(old => old.amount != null && payload.assets[key]?.some(row =>
        row.label === old.label && row.category === old.category && row.amount == null)))
  );
  const assets = payload.assets && (!sameAsset || (replaceSameTime && !losesAssetData &&
    !same({ ...sameAsset, at: undefined }, payload.assets))) ? payload.assets : null;
  if (payload.assets) notes.push(assets ? `資産スナップショットを追加　基準日 ${assets.date ?? '未取得'} ／ 純資産 ${yen(assets.net)}` : '同一取得日時の資産スナップショットを保持');
  return { record: { ...payload, months, assets, ...(retained.length ? { retained } : {}) },
    notes, changed: months.length > 0 || retained.length > 0 || assets !== null };
}

function legacyClaimSummary(state) {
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

function claimEvaluator(state, monthly = false) {
  const configured = state.claimKeys === null ? null : new Set(state.claimKeys);
  const active = (key, middle) => configured === null ? middle === '請求分' : configured.has(key);
  return function evaluate(entry, previous) {
    const entries = [];
    const categories = entry.expenses?.categories;
    const missing = new Set();
    if (!categories && (configured === null || configured.size || previous.size)) missing.add('支出の大項目内訳が未取得');
    if (configured === null && categories?.some(item => !item.subcategories)) missing.add('支出の中項目内訳が未取得');
    const amounts = new Map();
    for (const category of categories ?? []) {
      for (const item of category.subcategories ?? []) {
        const key = pair(category.large_category, item.middle_category);
        if (active(key, item.middle_category) || previous.has(key)) amounts.set(key, item.amount_jpy);
      }
    }
    for (const key of [...(configured ?? []), ...previous.keys()]) {
      if (amounts.has(key)) continue;
      const [large] = JSON.parse(key);
      const category = categories?.find(item => item.large_category === large);
      if (!categories || (category && !category.subcategories) ||
          (monthly && (category ? category.amount_jpy == null : entry.expenses?.total_jpy == null))) amounts.set(key, null);
      else if (monthly || previous.has(key)) amounts.set(key, 0);
    }
    for (const [key, amount] of amounts) {
      const [large, middle] = JSON.parse(key);
      const baseline = previous.get(key) ?? 0;
      if (amount === null && !monthly) {
        missing.add(`${large} ／ ${middle}の金額または内訳が未取得`);
        continue;
      }
      if (amount === null) missing.add(`${large} ／ ${middle}の金額または内訳が未取得`);
      const delta = amount === null ? null : sum([amount, -baseline]);
      // Pending increases follow the filter. Credits against settled bills still belong to the ledger.
      if (active(key, middle) || delta < 0 || (monthly && previous.has(key))) entries.push({ month: entry.month, key, large, middle, amount, baseline, delta });
    }
    return { entries, missing };
  }
}

export function claimSummary(state) {
  const { months, attempts } = derive(state);
  const baselines = new Map();
  for (const claim of state.claims) {
    for (const row of claim.rows) {
      if (!baselines.has(row.month)) baselines.set(row.month, new Map());
      baselines.get(row.month).set(row.key, row.amount);
    }
  }
  const rows = [];
  const gaps = [];
  const evaluate = claimEvaluator(state);
  for (const entry of months.values()) {
    const attempt = attempts.get(entry.month);
    const previous = baselines.get(entry.month) ?? new Map();
    const original = evaluate(entry, previous);
    if (attempt.at > entry.at) {
      const latest = evaluate(attempt, previous);
      const nonzero = result => Object.fromEntries(result.entries.filter(row => row.amount !== 0 || row.baseline !== 0)
        .map(row => [row.key, row.amount]));
      const different = !same(nonzero(original), nonzero(latest));
      if (latest.missing.size || different || original.missing.size) {
        const reason = latest.missing.size ? [...latest.missing].join('、') : '最新の取得結果と保存済みの請求対象額を照合できません';
        gaps.push({ month: entry.month, reason, attemptedAt: attempt.at, previousAt: entry.at });
        continue;
      }
    }
    if (original.missing.size) gaps.push({ month: entry.month, reason: [...original.missing].join('、'), attemptedAt: entry.at });
    else rows.push(...original.entries);
  }
  gaps.sort((a, b) => a.month.localeCompare(b.month));
  const hasData = months.size > 0 && !gaps.length;
  const delta = hasData ? sum(rows.map(row => row.delta)) : null;
  return { rows, gaps, hasData, unavailable: gaps.map(gap => gap.month),
    total: hasData ? sum(rows.map(row => row.amount)) : null,
    baseline: hasData ? sum(rows.map(row => row.baseline)) : null,
    delta, due: hasData ? Math.max(delta, 0) : null };
}

export function appendClaim(state, kind, at, calculation = 2) {
  const info = calculation === 1 ? legacyClaimSummary(state) : claimSummary(state);
  if (calculation === 2 && info.gaps.length) {
    throw new Error('請求対象額が未取得です。' + info.gaps.map(gap => `${gap.month}：${gap.reason}`).join('、'));
  }
  if (kind === 'bill' && info.due <= 0) throw new Error('確定できる未請求額がありません。');
  if (kind === 'baseline' && (state.claims.length || !info.rows.length)) throw new Error('初期基準額を設定できません。');
  const rows = info.rows.map(({ month, key, amount }) => ({ month, key, amount }));
  return { ...state, claims: [...state.claims, { at, kind, due: kind === 'bill' ? info.due : 0, rows }] };
}

// Monthly events carry explicit facts. Legacy claims are still replayed with their original rules.
export function monthlyClaims(state, { legacyPolicy = false } = {}) {
  const ledger = new Map();
  const { months: storedMonths } = derive(state);
  const get = month => {
    if (!ledger.has(month)) ledger.set(month, {
      month, paid: new Map(), history: [], corrections: [], unallocated: 0, legacy: false,
      needsReview: false, reviewed: false, reviewedKeys: new Set(), observations: [], lastConfirmed: null
    });
    return ledger.get(month);
  };
  for (const record of state.imports) {
    for (const entry of [...record.months, ...(record.retained ?? [])]) {
      const month = get(entry.month);
      month.legacy ||= !record.monthly;
      month.observations.push({ ...entry, at: record.at, monthly: record.monthly });
    }
  }
  for (const claim of state.claims) {
    const byMonth = groupMonths(claim.rows);
    for (const [month, rows] of byMonth) {
      const item = get(month);
      const changes = rows.map(row => ({ ...row, before: item.paid.get(row.key) ?? 0 }));
      const delta = sum(changes.map(row => sum([row.amount, -row.before])));
      for (const row of rows) item.paid.set(row.key, row.amount);
      item.history.push({ ...claim, rows: changes, due: byMonth.size === 1 ? claim.due : null, delta });
      if (claim.kind === 'bill') item.lastConfirmed = claim.at;
      // A legacy bill could offset one month's negative difference against another month's bill.
      // Its per-category baseline is retained as a reference until the user confirms the actual amount.
      item.needsReview ||= state.legacyReviewMonths?.includes(month);
    }
  }
  // Replay corrections and bills in their original order against the last legacy baseline.
  for (const event of state.monthlyEvents ?? []) {
    const item = get(event.month);
    for (const row of event.rows) item.paid.set(row.key, row.amount);
    item.unallocated = event.unallocated;
    if (event.kind === 'bill') {
      item.history.push(event);
      item.lastConfirmed = event.at;
    } else {
      item.corrections.push(event);
      item.reviewed ||= legacyPolicy || Boolean(event.reviewedKeys);
      for (const key of event.reviewedKeys ?? []) item.reviewedKeys.add(key);
    }
  }
  const evaluate = claimEvaluator(state, true);
  return new Map([...ledger].map(([month, item]) => {
    const observations = item.observations.reverse().sort((a, b) => b.at.localeCompare(a.at));
    const latest = observations[0];
    const usable = entry => entry.expenses?.categories && !evaluate(entry, item.paid).missing.size;
    const stored = storedMonths.get(month);
    const accepted = observations.find(entry => usable(entry) && (entry.monthly || entry.at === stored?.at));
    const { entries, missing } = evaluate(accepted ?? latest ?? { month }, item.paid);
    const hasData = Boolean(accepted);
    const latestMissing = latest && (!usable(latest) || (!latest.monthly && accepted?.at !== latest.at &&
      !same(entries, evaluate(latest, item.paid).entries)));
    const gaps = latestMissing ? [{ month, reason: '最新の請求対象額を確認できません' +
      (missing.size ? '（' + [...missing].join('、') + '）' : ''),
      attemptedAt: latest.at, previousAt: accepted?.at }] : [];
    const baseline = sum([...item.paid.values(), item.unallocated]);
    // Previously billed categories remain visible, including subsequent refunds.
    const total = hasData ? sum(entries.map(row => row.amount)) : null;
    const due = hasData ? sum([total, -baseline]) : null;
    const unknownCategory = entries.some(row => row.amount !== 0 &&
      !item.paid.has(row.key) && !item.reviewedKeys.has(row.key));
    const needsReview = legacyPolicy ?
      !item.reviewed && (item.needsReview || (item.legacy && (!item.history.length || unknownCategory))) :
      (!item.reviewed && (item.needsReview || (item.legacy && !item.history.length))) || (item.legacy && unknownCategory);
    return [month, { ...item, needsReview, rows: entries, total, baseline, due, gaps, hasData,
      held: entries.some(row => row.delta > 0 &&
        !(state.claimKeys === null ? row.middle === '請求分' : state.claimKeys.includes(row.key))),
      at: latest?.at, acceptedAt: accepted?.at }];
  }));
}

// Display only actual confirmation records, never baseline resets or corrections.
// Legacy multi-month bills have one total; the amount for each month is unknown.
export function latestConfirmedBill(state, month) {
  const events = month === undefined
    ? [...state.claims, ...(state.monthlyEvents ?? [])]
    : (monthlyClaims(state).get(month)?.history ?? []);
  let latest = null;
  for (const item of events) {
    if (item.kind !== 'bill') continue;
    if (latest && Date.parse(item.at) < Date.parse(latest.at)) continue;
    const months = item.month ? [item.month] : [...new Set(item.rows.map(row => row.month))].sort();
    latest = { at: item.at, amount: item.due ?? null, months };
  }
  return latest;
}

export function makeMonthlyEvent(state, month, kind, at, input) {
  return buildMonthlyEvent(state, month, kind, at, input);
}

function buildMonthlyEvent(state, month, kind, at, { amounts, total, reason, confirmReviewed, selectedKeys } = {}, legacyPolicy = false) {
  const info = monthlyClaims(state, { legacyPolicy }).get(month);
  if (!monthOK(month) || !info || !timeOK(at)) throw new Error('対象年月のデータがありません。');
  if (kind === 'bill' && (!info.hasData || info.gaps.length || info.needsReview || info.held || info.due <= 0)) {
    throw new Error('確定できる未請求額がありません。');
  }
  if (kind === 'full' && (!info.hasData || info.gaps.length)) throw new Error('最新の請求対象額を確認してください。');
  if (!['bill', 'full', 'manual'].includes(kind)) throw new Error('請求操作が無効です。');
  if (total !== undefined && !Number.isSafeInteger(total)) throw new Error('整数の円額を入力してください。');
  const partial = selectedKeys !== undefined;
  if (partial) {
    if (legacyPolicy || kind !== 'bill' || !Array.isArray(selectedKeys) || !selectedKeys.length ||
        selectedKeys.some(key => typeof key !== 'string') || new Set(selectedKeys).size !== selectedKeys.length) {
      throw new Error('請求する項目を選択してください。');
    }
    if (info.unallocated !== 0) throw new Error('未配分の請求済み額があるため、先にカテゴリー別の金額を確認してください。');
    const allowed = new Set(partialBillRows(info).map(row => row.key));
    if (selectedKeys.some(key => !allowed.has(key))) throw new Error('未請求の項目だけを選択してください。');
  }
  const rows = [];
  const available = new Map(info.rows.map(row => [row.key, row.amount]));
  const input = kind === 'manual' ? (amounts ?? []) : partial ? [...available].filter(([key]) => selectedKeys.includes(key)) : [...available];
  for (const [key, amount] of input) {
    if ((!available.has(key) && !info.paid.has(key)) || !Number.isSafeInteger(amount) ||
        rows.some(row => row.key === key)) throw new Error('カテゴリーと整数の円額を確認してください。');
    rows.push({ key, before: info.paid.get(key) ?? 0, amount });
  }
  const before = info.baseline;
  const allocated = sum([before, -info.unallocated, ...rows.flatMap(row => [row.amount, -row.before])]);
  let after = partial ? allocated : kind === 'manual' ? (total ?? sum([allocated, info.unallocated])) : info.total;
  if (!Number.isSafeInteger(after)) throw new Error('整数の円額を入力してください。');
  let unallocated = sum([after, -allocated]);
  // With a single category the monthly total has an unambiguous allocation.
  if (kind === 'manual' && total !== undefined && !rows.length &&
      new Set([...available.keys(), ...info.paid.keys()]).size === 1) {
    const key = available.keys().next().value ?? info.paid.keys().next().value;
    rows.push({ key, before: info.paid.get(key) ?? 0, amount: after });
    unallocated = 0;
  } else if (!legacyPolicy && kind === 'manual' && total === undefined) {
    // Attribute increases to already paid money before increasing the monthly total.
    const increase = sum([allocated, -sum([...info.paid.values()])]);
    unallocated = Math.max(0, info.unallocated - Math.max(0, increase));
    after = sum([allocated, unallocated]);
  }
  const event = { type: 'monthlyClaim', month, kind, at, before, after, rows, unallocated,
    ...(kind === 'bill' ? { due: partial ? sum([after, -before]) : info.due } : {}) };
  if (partial) {
    // Only the selected category deltas are acknowledged. Other baselines are untouched.
    if (event.due <= 0) throw new Error('確定できる未請求額がありません。');
    return { ...event, policy: 3, selectedKeys: rows.map(row => row.key) };
  }
  if (legacyPolicy) return event;
  event.policy = 2;
  if (kind === 'bill') return event;
  if (kind === 'manual' && total !== undefined) event.inputTotal = total;
  if (unallocated < 0) throw new Error('月の合計がカテゴリー別請求済み額の合計を下回っています。両方の金額を確認してください。');
  const unusual = after < 0 || after < before ||
    (kind === 'manual' && after > before && (info.total == null || after > info.total)) ||
    rows.some(row => row.amount < 0 || row.amount < row.before ||
      (kind === 'manual' && row.amount > row.before && (available.get(row.key) == null || row.amount > available.get(row.key))));
  if (reason !== undefined && (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 240)) {
    throw new Error('訂正理由を240文字以内で入力してください。');
  }
  if (unusual && !reason) {
    const error = new Error('減額・負の金額・対象額を超える金額を記録するには、返金・訂正理由を入力してください。');
    error.code = 'correction-reason';
    throw error;
  }
  if (reason !== undefined) event.reason = reason.trim();
  if (info.needsReview) {
    if (confirmReviewed !== true) throw new Error('この月の実際の請求済み額を確認してください。');
    event.reviewedKeys = [...available.keys()].sort();
  }
  return event;
}

// Reset only months for which the incoming JSON is actually the accepted data.
export function importResetMonths(state, payload) {
  const { months, attempts } = derive(state);
  const claims = monthlyClaims(state);
  return payload.months.filter(entry => {
    const current = months.get(entry.month);
    const claim = claims.get(entry.month);
    return current?.at === payload.at && attempts.get(entry.month)?.at === payload.at &&
      same({ ...current, at: undefined }, entry) &&
      claim?.acceptedAt === payload.at && claim.hasData && !claim.gaps.length;
  }).map(entry => entry.month);
}

export function preMonthlyBackup(backup) {
  const boundary = backup.events.findIndex(event => [3, 4].includes(event.validationVersion) || event.type === 'monthlyClaim' || event.type === 'importRestore');
  const events = boundary < 0 ? backup.events : backup.events.slice(0, boundary);
  return events.some(event => event.type === 'import' || event.type === 'claim') ?
    { version: 1, theme: backup.preMonthlyTheme ?? backup.theme, events } : null;
}

export function restore(backup) {
  if (!object(backup) || ![1, VERSION].includes(backup.version) || !Array.isArray(backup.events)) throw new Error('対応するバックアップ形式ではありません。');
  if (![backup.theme, backup.preMonthlyTheme ?? backup.theme].every(theme => ['system', 'light', 'dark'].includes(theme))) throw new Error('テーマ設定が無効です。');
  function checkKeys(keys) {
    if (keys === null) return;
    if (!Array.isArray(keys) || keys.some(key => {
      if (typeof key !== 'string') return true;
      try { const names = JSON.parse(key); return !Array.isArray(names) || names.length !== 2 || names.some(name => typeof name !== 'string' || !name.trim()) || pair(...names) !== key; }
      catch { return true; }
    }) || new Set(keys).size !== keys.length) throw new Error('請求カテゴリー設定が無効です。');
  }
  const importHistory = [];
  const recordSnapshot = (index, event, before, after) => {
    importHistory.push({ index, type: event.type, savedAt: event.savedAt, before, after,
      record: event.type === 'import' ? after.at(-1) : null });
  };
  const state = backup.events.reduce((state, event, index) => {
    if (!object(event)) throw new Error(`イベント ${index + 1} の形式が無効です。`);
    if (event.type === 'import') {
      const parsed = validate(event.data, { legacyAssetCategories: event.validationVersion === undefined });
      if (parsed.errors.length) throw new Error(parsed.errors.join('\n'));
      const monthly = [3, 4].includes(event.validationVersion);
      const update = plan(state, parsed.payload, { monthly, replaceSameTime: event.validationVersion === 4 });
      if (!update.changed) throw new Error('バックアップに重複した取り込みがあります。');
      if (!timeOK(event.savedAt)) throw new Error('取り込みの保存日時が無効です。');
      const imports = [...state.imports, { ...update.record, monthly, savedAt: event.savedAt }];
      recordSnapshot(index, event, state.imports, imports);
      return { ...state, imports };
    }
    if (event.type === 'importRestore') {
      const target = importHistory.find(item => item.index === event.target);
      if (!target || !['before', 'after'].includes(event.side) || !timeOK(event.savedAt) ||
          Object.keys(event).some(key => !['type', 'target', 'side', 'savedAt'].includes(key))) {
        throw new Error('取り込み復元履歴が無効です。');
      }
      const imports = target[event.side];
      if (same(imports, state.imports)) throw new Error('復元する変更はありません。');
      recordSnapshot(index, event, state.imports, imports);
      return { ...state, imports };
    }
    if (event.type === 'claim' && ['baseline', 'bill'].includes(event.kind) && timeOK(event.at) &&
        [undefined, 2].includes(event.calculation)) {
      // Version-one backups have no calculation marker. Replay them with their original rules.
      if (state.monthlyEvents?.length || importHistory.some(item => item.record?.monthly || item.type === 'importRestore')) throw new Error('旧形式の請求履歴の順序が無効です。');
      const next = appendClaim(state, event.kind, event.at, event.calculation ?? 1);
      const claim = next.claims.at(-1);
      const nets = [...groupMonths(claim.rows).values()].map(rows => sum(rows.map(row => {
        const previous = state.claims.findLast(item => item.rows.some(old => old.month === row.month && old.key === row.key));
        const baseline = previous?.rows.find(old => old.month === row.month && old.key === row.key)?.amount ?? 0;
        return sum([row.amount, -baseline]);
      })));
      if (claim.kind === 'bill' && nets.some(amount => amount < 0) && nets.some(amount => amount > 0)) {
        return { ...next, legacyReviewMonths: [...new Set([...(state.legacyReviewMonths ?? []),
          ...claim.rows.map(row => row.month)])] };
      }
      return next;
    }
    if (event.type === 'monthlyClaim') {
      if (![undefined, 2, 3].includes(event.policy) ||
          (event.policy === 3 && (event.kind !== 'bill' || !Array.isArray(event.selectedKeys)))) throw new Error('月別請求履歴の形式が無効です。');
      const old = event.policy === undefined;
      if (old && state.monthlyEvents?.some(item => [2, 3].includes(item.policy))) throw new Error('旧形式の月別請求履歴の順序が無効です。');
      const expected = buildMonthlyEvent(state, event.month, event.kind, event.at, {
        ...(event.kind === 'manual' ? {
          amounts: event.rows.map(row => [row.key, row.amount]), total: old ? event.after : event.inputTotal
        } : {}),
        ...(event.policy === 3 ? { selectedKeys: event.selectedKeys } : {}),
        reason: event.reason, confirmReviewed: Array.isArray(event.reviewedKeys)
      }, old);
      if (!same(event, expected)) throw new Error('月別請求履歴の金額または内訳が一致しません。');
      return { ...state, monthlyEvents: [...(state.monthlyEvents ?? []), expected] };
    }
    if (event.type === 'categories') {
      checkKeys(event.keys);
      return { ...state, claimKeys: event.keys };
    }
    throw new Error(`イベント ${index + 1} の種類または内容が無効です。`);
  }, fresh());
  return { ...state, importHistory, theme: backup.theme };
}

// Remove the newest saved import, not merely its active snapshot. Preserve every
// independent billing/category event and validate the resulting full replay.
export function deleteLatestImport(backup, index) {
  const original = restore(backup);
  const latest = original.importHistory.findLast(item => item.type === 'import');
  if (!latest || latest.index !== index) throw new Error('削除できるのは最新の取り込みデータのみです。');
  const event = backup.events[index];
  const removed = new Set([index]);
  const resets = [];
  // Only the automatic reset events saved in this very import transaction.
  for (let i = index + 1; i < backup.events.length; i++) {
    const item = backup.events[i];
    if (item.type !== 'monthlyClaim' || item.kind !== 'full' ||
        item.at !== event.savedAt || item.reason !== '取り込み時に利用者が請求額リセットを選択') break;
    resets.push(item);
    removed.add(i);
  }
  // An undo/redo of this import alone can also be removed: otherwise the
  // restoration could reference or resurrect the deleted snapshot. Do not
  // remove unrelated restores of older data.
  let restores = 0;
  for (const item of original.importHistory.filter(item => item.index > index)) {
    const target = backup.events[item.index].target;
    if (item.type !== 'importRestore' || !removed.has(target) ||
        ![latest.before, latest.after].some(snapshot => same(item.before, snapshot)) ||
        ![latest.before, latest.after].some(snapshot => same(item.after, snapshot))) {
      throw new Error('この取り込みの後に別の時点への復元があるため、安全に削除できません。');
    }
    removed.add(item.index);
    restores++;
  }
  const next = { ...backup, events: backup.events.filter((_, i) => !removed.has(i)) };
  let prepared;
  try {
    prepared = restore(next);
    monthlyClaims(prepared);
  } catch {
    throw new Error('このデータに基づく請求確定・修正があるため、安全に削除できません。既存の記録は保持されます。');
  }
  const keptMonthly = backup.events.filter((item, i) => item.type === 'monthlyClaim' && !removed.has(i));
  if (!same(prepared.claims, original.claims) ||
      !same(prepared.monthlyEvents ?? [], keptMonthly) ||
      !same(prepared.legacyReviewMonths ?? [], original.legacyReviewMonths ?? []) ||
      !same(prepared.claimKeys, original.claimKeys) || !same(prepared.imports, latest.before)) {
    throw new Error('このデータに基づく請求確定・修正があるため、安全に削除できません。既存の記録は保持されます。');
  }
  return { next, prepared, resets, restores };
}

// Presentation-only helpers: they never modify the stored event log.
export function billable(claim) {
  return Boolean(claim?.hasData && !claim.needsReview && !claim.gaps.length && !claim.held &&
    Number.isSafeInteger(claim.due) && claim.due > 0);
}

export function partialBillRows(claim) {
  if (!billable(claim) || claim.unallocated !== 0) return [];
  return claim.rows.filter(row => Number.isSafeInteger(row.delta) && row.delta > 0);
}

export function partialBillingMessage(month, claim, selectedKeys) {
  if (!Array.isArray(selectedKeys)) throw new Error('請求する項目を選択してください。');
  const rows = partialBillRows(claim).filter(row => selectedKeys.includes(row.key));
  if (!monthOK(month) || claim?.month !== month || !rows.length ||
      rows.length !== selectedKeys.length || new Set(selectedKeys).size !== selectedKeys.length) {
    throw new Error('請求する項目を選択してください。');
  }
  const amount = sum(rows.map(row => row.delta));
  return [`${month.slice(0, 4)}年${Number(month.slice(5))}月分の請求額：${yen(amount)}`,
    ...rows.map(row => `${row.large} ／ ${row.middle}：${yen(row.delta)}`)].join('\n');
}

export function outstandingOverview(claims) {
  const ready = [], refunds = [], review = [];
  for (const [month, claim] of [...claims].sort(([a], [b]) => b.localeCompare(a))) {
    if (billable(claim)) ready.push({ month, claim });
    else if (claim.needsReview || !claim.hasData || claim.gaps.length || claim.held) review.push({ month, claim });
    else if (claim.due < 0) refunds.push({ month, claim });
  }
  const safeTotal = items => { try { return sum(items.map(({ claim }) => claim.due)); } catch { return null; } };
  return { ready, refunds, review, total: safeTotal(ready), refundTotal: safeTotal(refunds) };
}

export function billingMessage(month, claim) {
  if (!monthOK(month) || !billable(claim) || claim.month !== month) throw new Error('請求可能な未請求額を確認してください。');
  const groups = new Map();
  for (const item of claim.rows) {
    if (!Number.isSafeInteger(item.delta)) throw new Error('請求内訳を確認してください。');
    groups.set(item.large, [...(groups.get(item.large) ?? []), item.delta]);
  }
  const entries = [...groups].map(([name, values]) => [name, sum(values)]).filter(([, value]) => value !== 0);
  if (claim.unallocated) entries.push(['請求済み未配分額の調整', -claim.unallocated]);
  if (sum(entries.map(([, amount]) => amount)) !== claim.due) throw new Error('請求内訳と合計が一致しません。');
  return [`${month.slice(0, 4)}年${Number(month.slice(5))}月分の請求額：${yen(claim.due)}`,
    ...entries.map(([name, amount]) => `${name}：${yen(amount)}`)].join('\n');
}

export function presentationDiff(before, after) {
  const old = derive(before), next = derive(after);
  const oldClaims = monthlyClaims(before), newClaims = monthlyClaims(after);
  const keys = [...new Set([...old.months.keys(), ...next.months.keys(), ...oldClaims.keys(), ...newClaims.keys()])].sort().reverse();
  const values = (month, derived, claims) => {
    const cash = derived.months.get(month), claim = claims.get(month);
    const status = !claim ? '未取得' : claim.needsReview ? '請求済み額の確認が必要' : !claim.hasData ? '未取得' :
      claim.gaps.length ? '最新取得結果を確認' : claim.held ? '対象外カテゴリーの増額を確認' :
      claim.due < 0 ? '返金・減額訂正' : claim.due > 0 ? '未請求あり' : '未請求なし';
    return [cash?.income?.total_jpy, cash?.expenses?.total_jpy, claim?.total, claim?.baseline,
      claim?.needsReview ? null : claim?.due, status].map(value => value ?? null);
  };
  const labels = ['収入', '支出', '請求対象累計', '請求済み額', '未請求額', '請求状況'];
  const months = keys.map(month => {
    const a = values(month, old, oldClaims), b = values(month, next, newClaims);
    return { month, rows: labels.map((label, i) => ({ label, before: a[i], after: b[i], text: i === 5 })) };
  }).filter(item => item.rows.some(row => row.before !== row.after));
  const assets = [['純資産', 'net'], ['総資産', 'gross'], ['負債', 'debt']].map(([label, key]) => ({
    label, before: old.assets[0]?.[key] ?? null, after: next.assets[0]?.[key] ?? null
  }));
  return { months, assets: assets.some(row => row.before !== row.after) ? assets : [] };
}

export function historyMatches(text, months, query = '', month = '') {
  const normalize = value => String(value).normalize('NFKC').toLowerCase().replace(/[,¥￥]/g, '');
  const searchable = normalize([text, ...months, ...months.map(key => monthOK(key) ? `${key.slice(0, 4)}年${Number(key.slice(5))}月` : '')].join(' '));
  return (!month || months.includes(month)) && normalize(query).trim().split(/\s+/).every(word => searchable.includes(word));
}
