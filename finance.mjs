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
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));
const stable = value => Array.isArray(value) ? value.map(stable) : object(value) ?
  Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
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
      if (!last || record.at > last.at) attempts.set(entry.month, { ...entry, at: record.at });
    }
    if (record.assets) assets.push({ ...record.assets, at: record.at });
  }
  return { months, attempts, assets: assets.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.at.localeCompare(a.at)), latest: state.imports.reduce((at, entry) => entry.at > at ? entry.at : at, '') };
}

export function plan(state, payload) {
  const current = derive(state);
  const months = [];
  const notes = [];
  const retained = [];
  for (const entry of payload.months) {
    const existing = current.months.get(entry.month);
    const equal = existing && same({ ...existing, at: undefined }, entry);
    if (equal && existing.at >= payload.at) notes.push(`${entry.month}　同一データ`);
    else if (existing && existing.at >= payload.at) notes.push(`${entry.month}　同日時または古い取得日時のため保持`);
    else if (existing && ((!entry.income && !entry.expenses && entry.balance === null) ||
        (existing.complete && (!entry.complete || (existing.status === 'final' && entry.status !== 'final'))))) {
      if (payload.at > current.attempts.get(entry.month).at) {
        retained.push(entry);
        notes.push(`${entry.month}　既存の集計を保持し、今回の取得結果を記録`);
      } else notes.push(`${entry.month}　記録済みまたは古い取得結果のため既存の集計を保持`);
    } else {
      months.push(entry);
      notes.push(`${entry.month}　${equal ? '取得日時を更新' : existing ? '更新' : '追加'}　収入 ${yen(entry.income?.total_jpy)} ／ 支出 ${yen(entry.expenses?.total_jpy)}`);
    }
  }
  const assets = payload.assets && !current.assets.some(entry => entry.at === payload.at) ? payload.assets : null;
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
  const configured = state.claimKeys === null ? null : new Set(state.claimKeys);
  const active = (key, middle) => configured === null ? middle === '請求分' : configured.has(key);
  function evaluate(entry) {
    const entries = [];
    const previous = baselines.get(entry.month) ?? new Map();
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
      if (!categories || (category && !category.subcategories)) amounts.set(key, null);
      else if (previous.has(key)) amounts.set(key, 0);
    }
    for (const [key, amount] of amounts) {
      const [large, middle] = JSON.parse(key);
      const baseline = previous.get(key) ?? 0;
      if (amount === null) {
        missing.add(`${large} ／ ${middle}の金額または内訳が未取得`);
        continue;
      }
      const delta = sum([amount, -baseline]);
      // Pending increases follow the filter. Credits against settled bills still belong to the ledger.
      if (active(key, middle) || delta < 0) entries.push({ month: entry.month, key, large, middle, amount, baseline, delta });
    }
    return { entries, missing };
  }
  for (const entry of months.values()) {
    const attempt = attempts.get(entry.month);
    const original = evaluate(entry);
    if (attempt.at > entry.at) {
      const latest = evaluate(attempt);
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
      const parsed = validate(event.data, { legacyAssetCategories: event.validationVersion === undefined });
      if (parsed.errors.length) throw new Error(parsed.errors.join('\n'));
      const update = plan(state, parsed.payload);
      if (!update.changed) throw new Error('バックアップに重複した取り込みがあります。');
      if (!timeOK(event.savedAt)) throw new Error('取り込みの保存日時が無効です。');
      return { ...state, imports: [...state.imports, { ...update.record, savedAt: event.savedAt }] };
    }
    if (event.type === 'claim' && ['baseline', 'bill'].includes(event.kind) && timeOK(event.at) &&
        [undefined, 2].includes(event.calculation)) {
      // Version-one backups have no calculation marker. Replay them with their original rules.
      return appendClaim(state, event.kind, event.at, event.calculation ?? 1);
    }
    if (event.type === 'categories') {
      checkKeys(event.keys);
      return { ...state, claimKeys: event.keys };
    }
    throw new Error(`イベント ${index + 1} の種類または内容が無効です。`);
  }, fresh());
  return { ...state, theme: backup.theme };
}
