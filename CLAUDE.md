# CLAUDE.md

JAVHOLIC の動画を、会員の正規のダウンロードの機能で毎日取得する個人用の道具 (TypeScript + Playwright)。使い方と置き場は `README.md`。

## コマンド

```bash
npm ci
npm run typecheck        # tsc
npm test                 # vitest (サイトに触らない仕様テスト)
npx tsx src/main.ts list|run|status
```

## 構成

| ファイル | 役割 |
|---|---|
| `src/config.ts` | `.env` の検証と既定値 (上限 5 GB・除外カテゴリー) |
| `src/csv.ts` / `src/catalog.ts` | movies.csv の読み書き (一時ファイル → rename) と状態の純関数 |
| `src/parse.ts` | 一覧・動画ページの HTML の読み取り (純関数) |
| `src/site.ts` | ブラウザ (Chrome の永続プロファイル)・サインイン・HEAD・ボタンを押すダウンロード |
| `src/list-crawl.ts` | 一覧の巡回 (全件 / 新着だけ)・除外カテゴリーの反映 |
| `src/downloader.ts` | 1 日分の取得 (上限・拒否で終える、連続 3 失敗でやめる) |
| `src/main.ts` | コマンドの入口・二重起動の防止 |
| `scripts/register-task.ps1` | 毎日 2:00 のタスクの登録 / 削除 (`-Remove`) |

## 守ること

- 取得は動画ページの左端のダウンロードのボタンを押すことで行う (サイトのダウンロードの履歴に載せる)。mp4 の URL を直接叩かない・並列にしない・ページは `JAVHOLIC_REQUEST_INTERVAL_MS` の間隔で 1 つずつ読む。理由: 会員の規約の範囲 (個人の視聴) で使い、運営の判断でのアカウントの停止を避ける。
- コピー防止の解除や、ストリーミング (HLS) からの保存はしない (規約の禁止行為)。
- ログイン情報を ログ・例外・CSV に出さない。`.env` は commit しない。
- 1 日の上限は直近 24 時間の取得量で判定する。上限・拒否 (HTTP 401 / 403 / 429、ボタンを押しても始まらない) はその日の終わりで、失敗の回数に数えない。
- movies.csv は 1 本ごとに保存する (途中で落ちても重複して取らない)。
- サイトの HTML の形を変えたら `test/parse.test.ts` の例も同じ変更で直す。
