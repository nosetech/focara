---
name: focara-plan
description: focaraの未完了タスクから今日・今週の計画を立てるときに使う。読み取り中心で、変更は提案として提示し、承認後にのみ反映する。
---

# focara-plan

## 手順
1. `search_tasks` で inbox / next / waiting を取得し、scheduled_date・due_date・priority・estimate_minutes で並べ替える。
2. 期限超過、今日が予定日、見積もり合計が現実的でないものを分けて提示する。
3. 今日やる候補と、someday / waiting へ回す候補を提案する。提案の段階ではツールで変更しない。
4. ユーザーが承認した変更だけ `update_task` / `transition_task` で反映し、結果を報告する。
