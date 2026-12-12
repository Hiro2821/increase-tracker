export const musePrompt = `マネーフォワード ME の画面上で確認できる、現在確認できる全期間（最も古い記録月から取得日現在の月まで）の月別収支集計と最新の資産残高を、下記スキーマのJSONとして出力してください。JSON以外の説明やMarkdownは付けないでください。認証情報、口座番号、個別取引の摘要は出力せず、確認できない値は null にして unavailable に項目パスと理由を記録してください。取得できた0円と未取得のnullを区別してください。金融データを他の宛先に送信しないでください。

対象期間をユーザーに質問せず、画面から自動判定して取得を開始してください。今月は取得時点までの累計を取得し、過去月も確認可能な範囲で取得してください。前回の請求履歴の確認、未請求分の抽出、前回との差額計算は不要です。請求済み分も含む月別累計をそのまま出力してください。差額計算と請求履歴の管理は資産台帳側で行います。取得できない月や期間は unavailable に理由を記録し、推測しないでください。

必須ルート項目
- source: "Money Forward ME"
- retrieved_at: 実際に取得したISO 8601日時（例 "2026-12-01T09:00:00+09:00"）
- currency: "JPY"
- target_period: { "from": "YYYY-MM", "to": "YYYY-MM" }。画面で確認した最古の記録月と取得日現在の月を設定。最古の月が確認できない場合は、確認できた月を { "months": ["YYYY-MM"] } で列挙し、期間の制約を unavailable に記録する
- months: 月別オブジェクトの配列。未取得はnull
- assets: 下記オブジェクト。未取得はnull
- unavailable: 未取得の項目パスと理由の配列
- validation: { "month_status": { "YYYY-MM": "partial" または "final" } }。確定状況が不明な月は省略

months の要素
- month: "YYYY-MM"
- income および expenses: { "total_jpy": 整数またはnull, "categories": [{ "large_category": 名称, "amount_jpy": 整数またはnull, "subcategories": [{ "middle_category": 名称, "amount_jpy": 整数またはnull }] }] }。取得不能な内訳配列や収支オブジェクトはnull
- balance_jpy: 収入－支出、未取得はnull
- claim_subcategory: 「請求分」の全大項目における中項目合計、日本円整数。名前は完全一致で集計し、内訳が取得できない場合はnull
- カテゴリー名は画面表記を維持。大項目・中項目の合計を一致させる。支出は通常正、返金・訂正による減額は負。金額は円の整数。画面で完全な月末集計を確認できた月だけ final とする

assets の項目
- as_of_date: "YYYY-MM-DD" またはnull
- gross_assets_jpy_calculated、liabilities_jpy_calculated、net_assets_jpy_calculated: 整数またはnull。総資産は正の口座残高、負債は負の口座残高の絶対値と口座に未計上の負債の合計、純資産は総資産－負債
- by_asset_category: [{ "asset_category": 名称, "amount_jpy": 整数またはnull }]。正の資産のみを分類。全内訳を取得できなければnull
- accounts: [{ "asset_category": 名称, "account_name": 表示名, "balance_jpy": 符号付き整数またはnull }]。全口座の一覧を取得できなければnull。不足分を推測しない
- holdings: [{ "name": 表示名, "value_jpy": 円換算済み価値の整数またはnull }]。未取得はnull。総資産に重ねて加算しない
- liabilities: [{ "name": 表示名, "amount_jpy": 非負整数またはnull, "account_name": 対応する口座がある場合は accounts と同一の名称 }]。未取得はnull。同じ負債を accounts と liabilities に記載した場合は一度だけ計上

全ての合計を検算し、確認できなかった値を推測しないでください。`;
