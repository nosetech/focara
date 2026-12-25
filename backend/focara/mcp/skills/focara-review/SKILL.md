---
name: focara-review
description: focaraのタスクを検索・確認し、完了や待ちへの遷移、部分更新を行うときに使う。今日やることの確認、滞留タスクの棚卸しにも使う。
---

# focara-review

## 手順
1. `search_tasks` で対象を絞る（status / scheduled_from〜to / project_id / source）。truncated が true なら条件を絞り直す。
2. 詳細が必要なものだけ `get_task` でメモ全文を確認する。
3. 変更は、対象タスクと変更内容をユーザーに示してから行う。
   - 部分更新: `update_task`（指定項目だけ変更。空に戻す項目は clear_fields）
   - ステータス変更: `transition_task`（done / next / someday / waiting。waiting は wait_condition か wait_until 必須）
4. 習慣の子タスク（habit_id あり）の title / scheduled_date は更新しない。
5. cancelled への遷移は、ユーザーが明示した場合のみ行う。

## 注意
- 人が作ったタスク（source=user）も更新できるため、変更前の値を報告に含める。
- 削除ツールはない。不要なタスクは cancelled ではなく、まずユーザーに確認する。
