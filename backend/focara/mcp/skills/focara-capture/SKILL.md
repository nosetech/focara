---
name: focara-capture
description: 会話や外部データからタスク候補を抽出し、focaraへ重複なく登録するときに使う。登録前に既存タスクを検索し、出典をメモに残す。
---

# focara-capture

## 手順
1. タスク候補を「タイトル / 予定日(scheduled_date) / 期限(due_date) / 見積もり / プロジェクト」に整理する。日付が曖昧なら推測で埋めず、未設定のまま登録するか確認する。
2. `list_projects` でプロジェクトIDを確認する（必要な場合のみ）。
3. 登録前に `search_tasks`（keyword、必要なら scheduled_from/to）で重複を確認する。外部データ由来なら出典文字列でも検索する。
4. 1件なら `create_task`、複数なら `create_tasks`（最大50件）で登録する。外部データ由来は memo 末尾に `出典: <取得元> <名前> <日時>` を書く。
5. `create_tasks` で失敗した件だけを直して再送する。成功した件は再送しない（重複になる）。
6. 登録結果（id、title、status=inbox）を簡潔に報告する。削除・取り消しはできないことを必要に応じて伝える。

## 注意
- 日付は YYYY-MM-DD、日時はオフセット付き ISO 8601。fixed_at を付けたら time_slot は指定しない。
- ステータスは inbox で登録され、仕分けは人が行う。勝手に next 等へ遷移させない。
