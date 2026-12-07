# javholic

会員の正規のダウンロードの機能で、JAVHOLIC の動画を毎日自動で取得する個人用の道具 (個人の視聴のため)。

毎日 5:10 に起動して、次を行う (サイトの 1 日は日本時間 5:00 で区切られる)。

1. 一覧 (`/movie/list`) の先頭から新着を確かめ、CSV に無い動画を足す
2. 「アニメ」「リマスター」の動画を対象外にする
3. 未取得の動画を一覧の順 (新しい順) に 1 本ずつ、動画ページの左端 (いちばん画質の良い) ボタンで取得する。ボタンの表記の解像度が縦も横も 640 未満 (480x360 など) の動画は取らずに対象外にする (640x480 は取る。表記が無ければ取る)
4. 品質の点数がまだ無い動画は、取る前に会員のプレイヤーで 6 か所の静止画を撮って CLIP で判定し、古い映像の質感が強いもの (点数 ≥ -0.010) を対象外にする
5. サイトがボタンを止めるまで取る。動画ページに「一日の転送量に達した」と出る・ダウンロードが拒否される・ボタンを押しても始まらないのどれかで、その日は終える (日本時間 5:00 から次の日)。取得量の 5 GB では止めない。サイトが止めなかったときのために、今日の量が 20 GB (歯止め、`JAVHOLIC_DAILY_LIMIT_BYTES`) に届いたら終える

## 準備

```powershell
npm ci
copy .env.example .env   # 値を書く (.env は git に入れない)
npx tsx src/main.ts list # 全動画の URL の一覧を作る (初回、10 分ほど)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-task.ps1   # 毎日 5:10 の実行を登録
```

- 必要なもの: Node.js 24、Google Chrome (`C:\Program Files\Google\Chrome`)、品質の判定の Python (`powershell -File scripts\setup-quality.ps1` で `%LOCALAPPDATA%\javholic\clip-venv` に作る。NVIDIA の GPU があれば使う)。
- サインインの状態は `%LOCALAPPDATA%\javholic\browser-profile` (SSD) に残る。保存先の HDD には置かない (キャッシュの細かい書き込みで SMR の HDD が止まり、USB ごと外れたため)。切れていれば `.env` の値で自動でサインインし直す。
- タスクは「ユーザーがサインインしているときだけ」動く。起動の時刻に PC が止まっていれば、次に起動したときに動く。

## コマンド

| コマンド | 内容 |
|---|---|
| `npx tsx src/main.ts list` | 全ページを読んで CSV に無い動画を足し、対象外のカテゴリーを除く |
| `npx tsx src/main.ts run` | 毎日の実行 (新着の確認 → 取得 → 上限で終える) |
| `npx tsx src/main.ts precheck [--ids a,b] [--limit N] [--score-only] [--concurrency 1-4]` | 品質の事前チェック (4 並列で 1 本あたり約 9 秒。未ダウンロードで点数の無い動画を全部。25 本ごとに保存、Ctrl+C で止めても続きから) |
| `npx tsx src/main.ts status` | CSV の状態ごとの件数 |
| `npx tsx src/main.ts clips [本数] [id,...]` | 同じく、静止画の代わりに 3 か所を 10 秒ずつ mp4 で録画する (元の大きさ・8 Mbps。`Downloadsjavholic-quality-<日付>-video`) |
| `npx tsx src/main.ts shots [本数] [id,...]` | 品質の判定の基準づくり: ランダムに選んだ動画を会員のプレイヤーで再生して 3 か所 (20%・50%・80%) を撮り、`Downloads\javholic-quality-<日付>\index.html` に判定用のページを作る |
| `npm test` / `npm run typecheck` | 仕様テスト / 型の検査 |

## 置き場 (`JAVHOLIC_PATH_TO_SAVE_PROJECT` の下)

| パス | 中身 |
|---|---|
| `movies.csv` | 閲覧用の写し (各コマンドの終わりに DB から書き出す。BOM 付き UTF-8。書き換えても DB には反映されない) |
| `logs/<JST の日付>.log` | 実行のログ |
| `.downloading/` | 書きかけのファイル (次の実行の最初に消す) |
| `.run.lock` | 二重起動の防止 |

取得した動画は `JAVHOLIC_PATH_TO_SAVE_VIDEOS` に、サイトのファイル名 (`<id>-sd.mp4` など) で置く。

## 一覧と状態の正本 (SQLite)

正本は `D:\javholic\movies.db` (SQLite、WAL。`JAVHOLIC_DB_PATH` で変えられる)。保存先の HDD には置かない (細かい書き込みで SMR の HDD が止まるため)。事前チェックとダウンロードは別のプロセスで同時に動かせる (ロックとブラウザのプロファイルはコマンドの種類ごと)。初めて起動したとき、DB が空で `movies.csv` があれば 1 回だけ取り込む。

## movies.csv (閲覧用) の列

先頭の 8 列が見る項目、後ろは管理用。

| 列 | 中身 |
|---|---|
| `URL` | 動画ページの URL |
| `動画の名前` | 題名 (取得のときに動画ページから入る) |
| `ファイル名` | 保存したファイルの名前 (置き場は `JAVHOLIC_PATH_TO_SAVE_VIDEOS`) |
| `カテゴリ` | `/` 区切り |
| `ファイルサイズ(MB)` | 1 MB = 1,000,000 バイト、小数 1 桁 |
| `ダウンロード日` | JST の年月日 (`2026-12-05`) |
| `ダウンロードステータス` | `未ダウンロード` / `ダウンロード済み` / `対象外` (理由は `理由`) / `失敗` (`試行回数` が 3 回未満なら次の日に試し直す) |
| `ダウンロード時間(分)` | 小数 1 桁 |
| `id`・`理由`・`試行回数`・`最後のエラー`・`一覧の順`・`見つけた日時`・`更新日時`・`ダウンロード日時` | 管理用 (`一覧の順` が小さいほど新しく、この順に取る。`ダウンロード日時` は JST の 1 日の上限の計算に使う) |

- 取り直したい動画は DB の `status` を `pending`、`attempts` を `0` に書き換える (例: `sqlite3 D:\javholic\movies.db "UPDATE movies SET status='pending', attempts=0 WHERE id='100483'"`)。CSV を書き換えても反映されない。
- 列は見出しの名前で読むので、並びを変えても読める。
