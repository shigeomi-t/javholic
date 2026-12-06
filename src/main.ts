import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig, type Config, type JobKind } from './config.js'
import { createLogger, makeRedactor, type Logger } from './log.js'
import { acquireLock } from './lock.js'
import { Site } from './site.js'
import { journalPath, loadCatalog, saveCatalog, type MovieRow, type Status } from './catalog.js'
import { Store } from './store.js'
import { markExcluded, updateCatalog } from './list-crawl.js'
import { downloadDay } from './downloader.js'
import { captureForReview, pickForReview, recordForReview } from './shots.js'
import { convertReviewDirToMp4 } from './media.js'
import { QualityScorer } from './quality.js'
import { precheck } from './precheck.js'

const USAGE = `使い方:
  npx tsx src/main.ts list     全動画の URL の一覧を作る (DB に無いものを足す・対象外のカテゴリーを除く)
  npx tsx src/main.ts run      毎日の実行: 新着を足す → 未取得を 1 本ずつ取る → 1 日の上限で終える
  npx tsx src/main.ts status   DB の状態の件数を出す
  npx tsx src/main.ts shots [本数] [必ず入れる id,...]   品質の判定用に再生して撮り、Downloads に判定のページを作る
  npx tsx src/main.ts clips [本数] [必ず入れる id,...]   同じく、静止画の代わりに 10 秒ずつ録画する (mp4)
  npx tsx src/main.ts to-mp4 <判定用のフォルダ>        そのフォルダの webm の録画を mp4 にし、ページの参照も直す
  npx tsx src/main.ts precheck [--ids a,b] [--limit N] [--score-only] [--concurrency 1-4]   品質の事前チェック (静止画 6 枚 → CLIP の点数、低ければ対象外)`

function counts(rows: readonly MovieRow[]): string {
	const by = new Map<string, number>()
	for (const r of rows) by.set(r.status, (by.get(r.status) ?? 0) + 1)
	return `合計 ${rows.length} 件 (` + [...by].map(([k, v]) => `${k} ${v}`).join('、') + ')'
}

/** 前の実行が途中で落ちたときの書きかけのファイルを消す。 */
function clearPartialDownloads(cfg: Config, log: Logger): void {
	mkdirSync(cfg.downloadingDir, { recursive: true })
	const left = readdirSync(cfg.downloadingDir)
	for (const f of left) rmSync(join(cfg.downloadingDir, f), { force: true, recursive: true })
	if (left.length > 0) log.warn(`書きかけのファイル ${left.length} 個を消しました`)
}

async function withSite<T>(cfg: Config, log: Logger, kind: JobKind, fn: (site: Site) => Promise<T>): Promise<T> {
	const lock = acquireLock(cfg.lockPath(kind))
	if ('busy' in lock) throw new Error(lock.busy)
	let site: Site | undefined
	try {
		site = await Site.open(cfg, kind)
		return await fn(site)
	} finally {
		await site?.close().catch((e) => log.warn(`ブラウザを閉じられませんでした: ${e}`))
		lock.release()
	}
}

/** DB を開く。空で CSV があれば 1 回だけ取り込む (保存しきれなかった変更の journal も当てる)。 */
function openStore(cfg: Config, log: Logger): Store {
	const store = Store.open(cfg.dbPath)
	if (store.count() === 0 && existsSync(cfg.csvPath)) {
		const rows = loadCatalog(cfg.csvPath)
		store.replaceAll(rows)
		const jp = journalPath(cfg.csvPath)
		if (existsSync(jp)) renameSync(jp, `${jp}.imported`)
		log.info(`CSV から DB に ${rows.length} 件を取り込みました: ${cfg.dbPath}`)
	}
	return store
}

/** 閲覧用の CSV の写しを書き出す (Excel で開いていて書けなくても止めない)。 */
function exportCsv(cfg: Config, log: Logger, store: Store): void {
	try {
		saveCatalog(cfg.csvPath, store.all())
	} catch (e) {
		log.warn(`閲覧用の CSV を書き出せませんでした (開いていませんか): ${e instanceof Error ? e.message : e}`)
	}
}

/** 一覧の更新と対象外の反映を DB に書く。失敗しても今の一覧で続ける (取得そのものは止めない)。 */
async function refreshCatalog(site: Site, cfg: Config, log: Logger, store: Store, full: boolean): Promise<void> {
	const rows = store.all()
	try {
		const up = await updateCatalog(site, cfg, log, rows, full)
		store.insertNew(up.added)
	} catch (e) {
		if (rows.length === 0) throw e
		log.warn(`新着を確かめられませんでした。今の一覧で続けます: ${e instanceof Error ? e.message : e}`)
	}
	const ex = await markExcluded(site, cfg, log, store.all())
	store.transaction(() => {
		for (const r of ex.changed) {
			// 対象外にするのは未取得の行だけ、戻すのは対象外の行だけ (別のプロセスの変更を上書きしない)
			const onlyIf: Status[] = r.status === 'skipped' ? ['pending', 'failed'] : ['skipped']
			store.patch(r.id, { status: r.status, reason: r.reason, updatedAt: r.updatedAt }, onlyIf)
		}
	})
}

async function cmdList(cfg: Config, log: Logger, store: Store): Promise<void> {
	await withSite(cfg, log, 'download', async (site) => {
		await refreshCatalog(site, cfg, log, store, true)
		log.info(`一覧を DB に保存しました: ${cfg.dbPath} ${counts(store.all())}`)
	})
}

async function cmdRun(cfg: Config, log: Logger, store: Store, redact: (s: string) => string): Promise<void> {
	await withSite(cfg, log, 'download', async (site) => {
		clearPartialDownloads(cfg, log)
		await refreshCatalog(site, cfg, log, store, store.count() === 0)
		const probe = store.all()[0]?.url
		if (!probe) throw new Error('一覧が空です')
		await site.ensureLoggedIn(probe)
		const scorer = QualityScorer.start(cfg.pythonExe, cfg.qualityScript)
		const day = await downloadDay(site, cfg, log, store, redact, scorer).finally(() => scorer.close())
		const r = day.result
		log.info(`今日の結果: 取得 ${r.downloaded} 本 (${(r.bytes / 1e9).toFixed(2)} GB)、対象外 ${r.skipped}、失敗 ${r.failed}。終えた理由: ${r.stopReason}`)
		log.info(counts(store.all()))
	})
}

/** 品質の判定の基準づくり: ランダムに選んだ動画を再生して撮り、判定用のページを Downloads に作る。 */
async function cmdShots(cfg: Config, log: Logger, store: Store, args: readonly string[], video: boolean): Promise<void> {
	const count = Number(args[0] ?? 40)
	const include = (args[1] ?? '').split(',').filter(Boolean)
	const name = `javholic-quality-${new Date().toISOString().slice(0, 10)}${video ? '-video' : ''}`
	const outDir = join(process.env.USERPROFILE ?? cfg.projectDir, 'Downloads', name)
	await withSite(cfg, log, 'review', async (site) => {
		const rows = store.all()
		const probe = rows[0]?.url
		if (!probe) throw new Error('一覧が空です')
		await site.ensureLoggedIn(probe)
		const items = pickForReview(rows, count, include, Math.random)
		log.info(`判定用に ${items.length} 本を撮ります → ${outDir}`)
		const html = video ? await recordForReview(site, log, items, outDir) : await captureForReview(site, cfg, log, items, outDir)
		log.info(`判定用のページ: ${html}`)
	})
}

/** 品質の事前チェック: precheck [--ids a,b,...] [--limit N] [--score-only] */
async function cmdPrecheck(cfg: Config, log: Logger, store: Store, args: readonly string[]): Promise<void> {
	const value = (name: string) => {
		const i = args.indexOf(name)
		return i >= 0 ? args[i + 1] : undefined
	}
	const ids = value('--ids')?.split(',').filter(Boolean)
	const limit = value('--limit') !== undefined ? Number(value('--limit')) : undefined
	const concurrency = value('--concurrency') !== undefined ? Number(value('--concurrency')) : 1
	await withSite(cfg, log, 'precheck', async (site) => {
		const probe = store.all()[0]?.url
		if (!probe) throw new Error('一覧が空です')
		await site.ensureLoggedIn(probe)
		const scorer = QualityScorer.start(cfg.pythonExe, cfg.qualityScript)
		try {
			await precheck(site, scorer, store, cfg, log, {
				...(ids ? { ids } : {}), ...(limit !== undefined ? { limit } : {}), skipLow: !args.includes('--score-only'), concurrency,
			})
			log.info(counts(store.all()))
		} finally {
			scorer.close()
		}
	})
}

async function main(): Promise<void> {
	const cmd = process.argv[2]
	if (!cmd || !['list', 'run', 'status', 'shots', 'clips', 'to-mp4', 'precheck'].includes(cmd)) {
		console.log(USAGE)
		process.exitCode = cmd ? 2 : 0
		return
	}
	let log: Logger = { info: console.log, warn: console.warn, error: console.error }
	try {
		const cfg = loadConfig()
		const redact = makeRedactor([cfg.password, cfg.email])
		log = createLogger(cfg.logsDir, redact)
		const fileLog = log
		// 捕まえ損ねた例外・Promise の拒否も、ログに残してから終わる (黙って落ちない)
		process.on('unhandledRejection', (e) => fileLog.error(`捕まえ損ねた例外: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`))
		process.on('uncaughtException', (e) => {
			fileLog.error(`捕まえ損ねた例外: ${e.stack ?? e.message}`)
			process.exit(1)
		})
		if (cmd === 'to-mp4') {
			log.info(`mp4 に変換した録画: ${convertReviewDirToMp4(process.argv[3] ?? '.')} 本`)
			return
		}
		const store = openStore(cfg, log)
		try {
			if (cmd === 'status') console.log(counts(store.all()))
			else if (cmd === 'list') await cmdList(cfg, log, store)
			else if (cmd === 'precheck') await cmdPrecheck(cfg, log, store, process.argv.slice(3))
			else if (cmd === 'shots' || cmd === 'clips') await cmdShots(cfg, log, store, process.argv.slice(3), cmd === 'clips')
			else await cmdRun(cfg, log, store, redact)
		} finally {
			if (cmd !== 'status') exportCsv(cfg, log, store)
			store.close()
		}
	} catch (e) {
		log.error(e instanceof Error ? (e.stack ?? e.message) : String(e))
		process.exitCode = 1
	}
}

await main()
