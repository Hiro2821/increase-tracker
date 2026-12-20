export function sample({ month = '2026-11', at = '2026-12-01T01:00:00Z', claim = 1000, status = 'final' } = {}) {
  return {
    source: 'Money Forward ME',
    retrieved_at: at,
    currency: 'JPY',
    target_period: { from: month, to: month },
    months: [{
      month,
      income: { total_jpy: 10000, categories: [{ large_category: '架空収入', amount_jpy: 10000, subcategories: [{ middle_category: '架空報酬', amount_jpy: 10000 }] }] },
      expenses: { total_jpy: claim, categories: [{ large_category: '架空支出 <img src=x onerror=alert(1)>', amount_jpy: claim, subcategories: [{ middle_category: '請求分', amount_jpy: claim }] }] },
      balance_jpy: 10000 - claim,
      claim_subcategory: claim
    }],
    assets: {
      as_of_date: at.slice(0, 10), gross_assets_jpy_calculated: 15000, liabilities_jpy_calculated: 1500, net_assets_jpy_calculated: 13500,
      by_asset_category: [{ asset_category: '電子マネー', amount_jpy: 15000 }],
      accounts: [{ asset_category: '電子マネー', account_name: '架空ウォレット', balance_jpy: 15000 },
        { asset_category: '架空カード', account_name: '架空口座', balance_jpy: -1000 }],
      holdings: [{ name: '架空明細', value_jpy: 15000 }],
      liabilities: [{ name: '架空口座', amount_jpy: 1000 }, { name: '架空追加負債', amount_jpy: 500 }]
    },
    unavailable: [],
    validation: { month_status: { [month]: status } }
  };
}

// Fictional data with alternate fields as emitted by Muse.
export function museSample() {
  const data = sample({ month: '2026-12', at: '2026-12-10T20:20+09:00' });
  const expense = data.months[0].expenses.categories[0];
  data.source = 'マネーフォワード ME';
  data.target_period = { from: '2026-12-01', to: '2026-12-10' };
  data.validation = {};
  data.months[0].claim_subcategory = [{
    large_category: expense.large_category, middle_category: '請求分', amount_jpy: 1000
  }];
  Object.assign(data.assets, {
    liabilities_jpy_calculated: -1500,
    by_asset_category: [
      { asset_category: '電子マネー', amount_jpy: 15000 },
      { asset_category: '架空カード', amount_jpy: -1500 }
    ],
    holdings: [{ holding_name: '架空明細', current_value_jpy: 15000 }],
    liabilities: [
      { account_name: '架空口座', asset_category: '架空カード', balance_jpy: -1000 },
      { account_name: '架空追加負債', asset_category: '架空カード', balance_jpy: -500 }
    ]
  });
  return data;
}

export function twoItems({foodAmount=1200, eduAmount=800, at='2026-12-01T01:00:00Z'}={}) {
  const d = sample({claim:foodAmount, at});
  const expenses=d.months[0].expenses;
  expenses.categories[0].large_category='食費';
  expenses.categories.push({large_category:'教養',amount_jpy:eduAmount,subcategories:[{middle_category:'請求分',amount_jpy:eduAmount}]});
  expenses.total_jpy=foodAmount+eduAmount;
  d.months[0].balance_jpy=d.months[0].income.total_jpy-expenses.total_jpy;
  d.months[0].claim_subcategory=expenses.total_jpy;
  return d;
}
