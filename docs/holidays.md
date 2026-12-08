# 休日(祝日)データの運用

休日の仕様は [requirements.md](./requirements.md) の「2.4.1 休日管理」を参照。

## 年1回の祝日CSVの更新

内閣府は例年2月ごろに翌年分の祝日を公開する。公開後に次の手順で取り込む。

1. 内閣府の「国民の祝日」CSV をダウンロードする: https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv
   (Shift_JIS のまま扱えるので、文字コードの変換や Excel での保存はしない)
2. 整理画面のナビ「設定 > 休日」を開き、「祝日CSVを取り込む」から 1. のファイルを選んで取り込む。
3. 「追加 N件 · 更新 N件 · 変更なし N件」が表示されることを確認する。翌年分の祝日が一覧に出ていれば完了。

- 同じCSVを何度取り込んでも重複しない。CSVに含まれない過去の祝日や、独自休日は消えない。
- 不正な行があると、行番号付きのエラーが表示され、何も取り込まれない。

## API

| メソッド | パス | 内容 |
| --- | --- | --- |
| GET | `/api/holidays?year=2026` | 年の休日一覧(日付順、同じ日は祝日が先) |
| GET | `/api/holidays?start=2026-01-01&end=2026-01-31` | 期間(両端を含む)の休日一覧。日付から休日かの判定に使う |
| POST | `/api/holidays` | 独自休日の登録(`{"date": "2026-12-29", "name": "年末休み"}`) |
| PATCH | `/api/holidays/{id}` | 独自休日の編集(祝日は 409) |
| DELETE | `/api/holidays/{id}` | 独自休日の削除(祝日は 409) |
| POST | `/api/holidays/import` | 祝日CSVの取り込み。本文にCSVファイルの中身をそのまま送る |

コマンドラインから取り込む例(backend に直接送る場合):

```sh
curl -X POST --data-binary @syukujitsu.csv -H 'Content-Type: text/csv' \
  http://127.0.0.1:8800/api/holidays/import
```
