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
| `src/config.ts` | `.env` の検証と既定値 (歯止め 20 GB・除外カテゴリーはアニメとリマスター・縦も横も 640 未満は対象外) |
| `src/store.ts` | 正本の DB (SQLite、WAL)。変えた項目だけの UPDATE と、状態の条件付きの UPDATE |
| `src/csv.ts` / `src/catalog.ts` | 閲覧用の CSV の書き出し・旧 CSV の取り込みと、状態の純関数 |
| `src/parse.ts` | 一覧・動画ページの HTML の読み取り (純関数) |
| `src/site.ts` | ブラウザ (Chrome の永続プロファイル)・サインイン・HEAD・ボタンを押すダウンロード |
| `src/list-crawl.ts` | 一覧の巡回 (全件 / 新着だけ)・除外カテゴリーの反映 |
| `src/downloader.ts` | 1 日分の取得 (上限・拒否で終える、連続 3 失敗でやめる) |
| `src/player.ts` / `src/shots.ts` | 会員のプレイヤー (JW Player) での再生と撮影・判定用のページ |
| `src/main.ts` | コマンドの入口・二重起動の防止 |
| `scripts/register-task.ps1` | 毎日 5:10 のタスクの登録 / 削除 (`-Remove`) |

## 守ること

- 取得は動画ページの左端のダウンロードのボタンを押すことで行う (サイトのダウンロードの履歴に載せる)。mp4 の URL を直接叩かない・並列にしない・ページは `JAVHOLIC_REQUEST_INTERVAL_MS` の間隔で 1 つずつ読む。理由: 会員の規約の範囲 (個人の視聴) で使い、運営の判断でのアカウントの停止を避ける。
- コピー防止の解除や、ストリーミング (HLS) からの保存はしない (規約の禁止行為)。
- ログイン情報を ログ・例外・CSV に出さない。`.env` は commit しない。
- サイトの 1 日は日本時間 5:00 で区切られる (`siteDay`)。取得量の 5 GB では止めず、サイトがボタンを止めるまで取る (利用者の決定 2026-12-07)。止めたことは「一日の転送量に達した」の画面で見分けてその日を終える (会員でない扱いにしない)。今日の量の歯止め (既定 20 GB) はサイトが止めなかったときの安全弁。毎日の起動は 5:10。上限・拒否 (HTTP 401 / 403 / 429、ボタンを押しても始まらない) はその日の終わりで、失敗の回数に数えない。
- 一覧と状態の正本は SQLite (`src/store.ts`)。書くのは変えた項目だけ (`Store.patch`)、状態を変える更新は前提の状態を条件にする (別のプロセスが先に変えた行を上書きしない)。行全体の書き直し・CSV への書き戻しをしない。ダウンロードは 1 本ごとに DB から読み直して次を選ぶ。
- DB を保存先の HDD に置かない (既定 `D:\javholic\movies.db`)。
- サイトの HTML の形を変えたら `test/parse.test.ts` の例も同じ変更で直す。
- 解像度の判定はボタンの表記 (「720 x 540 / 低」) だけで行う。mp4 の先頭を読んで調べない (ボタンを通らない取得になり、1 日の上限に数えられうる)。表記が無ければ取る。
- 除外のカテゴリーから外したカテゴリーで対象外にしていた行は、次の実行で未取得に戻る (`releaseCategories`)。
- 撮影は JW Player (`video.jw-video`) で行い、画質は Auto を除いたいちばん高い段に固定する (もう 1 つの `video` は 60 秒の公開サンプル)。ストリームそのものは保存しない。`page.evaluate` に渡す関数の中に名前付きの関数を書かない (tsx の `__name` でブラウザで失敗する)。
- ブラウザのプロファイル (キャッシュの細かい書き込み) を保存先の HDD に置かない。既定は `%LOCALAPPDATA%\javholic\browser-profile`。保存先の G: は SMR の USB HDD で、細かい書き込みが続くと応答が止まって外れる (2026-12-05)。
- 品質の判定 (`quality/clip_scorer.py` + `src/quality.ts`) の 6 組の文・モデル・前処理を変えたら点数の目盛りが変わる。判断済みの 44 本 (`--ids ... --score-only`) で AUC としきい値 (`JAVHOLIC_QUALITY_THRESHOLD`) を決め直す。静止画は SSD (`%LOCALAPPDATA%\javholic\stills`) に置いて判定の後に消す。
