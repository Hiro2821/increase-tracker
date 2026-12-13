export function musePromptForMonth(month = null, keys = null) {
  const categories = keys === null ? '中項目名が「請求分」と完全一致する全大項目' :
    (keys.length ? keys.map(key => JSON.parse(key).join(' ／ ')).join('、') : '個別設定なし');
  return `マネーフォワード ME の画面上で確認できる対象月の登録済み収支と、取得できる最新の資産残高を、下記スキーマのJSONとして出力してください。取得結果にはJSON以外の説明やMarkdownを付けないでください。認証情報、口座番号、個別取引の摘要は出力せず、確認できない値は null にして unavailable に項目パスと理由を記録してください。取得できた0円と未取得のnullを区別してください。金融データを他の宛先に送信しないでください。

対象年月は次の順序で決定してください。
- 「2026年12月分を出して」は 2026-12、「2026年11月分を出して」は 2026-11 として扱います。
- 「今月分を出して」は日本時間（Asia/Tokyo、UTC+09:00）の現在の年月、「先月分を出して」はその直前の年月です。1月の先月は前年12月です。
- ユーザーが年月を絶対指定または相対指定した場合、その指定を優先します。
- ${month ? `対象年月は ${month} です。ユーザーから年月指定がない場合に、この請求画面で選択した年月を使ってください。` : '年月指定がない場合は、「何年何月分を取得しますか？」とユーザーに確認し、回答を受けてから取得・JSON出力を開始してください。'}

対象月だけを取得し、今月は取得日時点までの登録済み累計を出力してください。請求済み額や未請求額は推測・計算せず、登録された金額をそのまま出力してください。請求済み額と履歴は資産台帳で管理します。

必須ルート項目
- source: "Money Forward ME"
- retrieved_at: 実際に取得したISO 8601日時（例 "2026-12-01T09:00:00+09:00"）
- currency: "JPY"
- target_period: { "from": "YYYY-MM", "to": "YYYY-MM" }。両方に同じ対象年月を設定し、months の month にも同じ値を設定
- months: 対象月だけを含む配列。月全体を取得できない場合はnullとし、unavailable に理由を記録
- assets: 下記オブジェクト。未取得はnull
- unavailable: 未取得の項目パスと理由の配列
- validation: { "month_status": { "YYYY-MM": "partial" または "final" } }。確定状況が不明な月は省略

months の要素
- month: "YYYY-MM"
- income および expenses: { "total_jpy": 整数またはnull, "categories": [{ "large_category": 名称, "amount_jpy": 整数またはnull, "subcategories": [{ "middle_category": 名称, "amount_jpy": 整数またはnull }] }] }。取得不能な内訳配列や収支オブジェクトはnull
- balance_jpy: 収入－支出、未取得はnull
- 請求対象カテゴリー: ${categories}。登録金額を expenses.categories の大項目・中項目に含める
- claim_subcategory: 互換用。中項目「請求分」の全大項目での合計（日本円整数）。名前は完全一致で集計し、内訳が取得できない場合はnull
- カテゴリー名は画面表記を維持。大項目・中項目の合計を一致させる。支出は通常正、返金・訂正による減額は負。金額は円の整数。画面で完全な月末集計を確認できた月だけ final とする

assets の項目
- as_of_date: "YYYY-MM-DD" またはnull
- gross_assets_jpy_calculated、liabilities_jpy_calculated、net_assets_jpy_calculated: 整数またはnull。総資産は正の口座残高、負債は負の口座残高の絶対値と口座に未計上の負債の合計、純資産は総資産－負債
- by_asset_category: [{ "asset_category": 名称, "amount_jpy": 整数またはnull }]。正の資産のみを分類。全内訳を取得できなければnull
- accounts: [{ "asset_category": 名称, "account_name": 表示名, "balance_jpy": 符号付き整数またはnull }]。全口座の一覧を取得できなければnull。不足分を推測しない
- holdings: [{ "name": 表示名, "value_jpy": 円換算済み価値の整数またはnull }]。未取得はnull。総資産に重ねて加算しない
- liabilities: [{ "name": 表示名, "amount_jpy": 非負整数またはnull, "account_name": 対応する口座がある場合は accounts と同一の名称 }]。未取得はnull。同じ負債を accounts と liabilities に記載した場合は一度だけ計上

全ての合計を検算し、確認できなかった値を推測しないでください。`;
}
