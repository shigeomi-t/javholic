import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from './config.js'
import type { Logger } from './log.js'
import { DownloadRefused, type Site } from './site.js'
import { bytesOnSiteDay, nextCandidate, type MovieRow } from './catalog.js'
import type { Store } from './store.js'
import { excludedBy, isLowResolution, parseResolution } from './parse.js'
import { judgeQuality, type QualityScorer } from './quality.js'
import { applyScore } from './precheck.js'

/** 続けて失敗したらその日はやめる回数 (サインイン切れ・回線の不調で全件を failed にしないため)。 */
const MAX_CONSECUTIVE_FAILURES = 3
/** サイトの上限やアクセスの拒否を表す HTTP の状態。 */
const REFUSAL_STATUSES = new Set([401, 403, 429])
/** Windows の予約名 (拡張子を除いた名前がこれだとファイルを作れない)。 */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i

export type DayResult = { downloaded: number; bytes: number; skipped: number; failed: number; stopReason: string }

/** 次の 1 本を始めてよいか (純関数)。今日の量が歯止め (既定 20 GB) に届いていなければよい。 */
export function canStartDownload(usedBytes: number, limitBytes: number): boolean {
	return usedBytes < limitBytes
}

/** Windows で使えない文字・フォルダの区切り・予約名・末尾のドットを除いたファイル名。 */
export function safeFileName(name: string): string {
	const last = name.split(/[\\/]/).pop() ?? ''
	const cleaned = last.replace(/[<>:"|?*\u0000-\u001f]/g, '_').trim().replace(/[. ]+$/, '')
	if (!cleaned || cleaned === '.' || cleaned === '..') return 'video.mp4'
	const stem = cleaned.split('.')[0] ?? ''
	return RESERVED.test(stem) ? `_${cleaned}` : cleaned
}

/** 他の動画が同じ名前を使っていれば id を前に付けて重ならないようにする (純関数)。 */
export function uniqueFileName(name: string, id: string, rows: readonly MovieRow[]): string {
	const taken = rows.some((r) => r.id !== id && r.file.toLowerCase() === name.toLowerCase())
	return taken ? `${id}_${name}` : name
}

/** 同じボリュームなら rename、違えばコピーして消す。 */
function moveFile(from: string, to: string): void {
	try {
		renameSync(from, to)
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
		copyFileSync(from, to)
		rmSync(from, { force: true })
	}
}

type Ctx = { site: Site; cfg: Config; log: Logger; store: Store; rows: MovieRow[]; redact: (s: string) => string; scorer?: QualityScorer }

/** 1 行の変えた項目だけを DB に書き、手元の一覧を DB から読み直す (別のプロセスの変更も取り込む)。 */
async function save(ctx: Ctx, id: string, patch: Partial<MovieRow>): Promise<void> {
	ctx.store.patch(id, { ...patch, updatedAt: new Date().toISOString() })
	ctx.rows = ctx.store.all()
}

type Outcome = { kind: 'downloaded'; bytes: number } | { kind: 'skipped' } | { kind: 'stop'; reason: string }

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(2)} GB`

/** 1 本を処理する。上限・拒否は stop、それ以外の失敗は例外で返す。 */
async function processOne(ctx: Ctx, row: MovieRow): Promise<Outcome> {
	const { site, cfg, log } = ctx
	let movie = await site.getMovie(row.url)
	if (movie.quotaReached) return { kind: 'stop', reason: 'サイトの 1 日の転送量に達しました (日本時間 5:00 まで取れません)' }
	if (movie.isGuest) {
		log.warn('会員として見えていないのでサインインし直します')
		await site.ensureLoggedIn(row.url)
		movie = await site.getMovie(row.url)
		if (movie.quotaReached) return { kind: 'stop', reason: 'サイトの 1 日の転送量に達しました (日本時間 5:00 まで取れません)' }
	}
	const categories = movie.categories.join('/')
	const hit = excludedBy(movie.categories, cfg.excludedCategories)
	if (hit.length > 0) {
		await save(ctx, row.id, { title: movie.title, categories, status: 'skipped', reason: `カテゴリー:${hit.join('/')}` })
		log.info(`対象外 ${row.id} (${hit.join('/')})`)
		return { kind: 'skipped' }
	}
	const best = movie.downloads[0]
	if (!best) throw new Error('ダウンロードのボタンがありません')
	const res = parseResolution(best.label)
	if (isLowResolution(res, cfg.minSide)) {
		const size = `${res!.width}x${res!.height}`
		await save(ctx, row.id, { title: movie.title, categories, status: 'skipped', reason: `解像度が低い (${size})` })
		log.info(`対象外 ${row.id}: 解像度が低い (${size})`)
		return { kind: 'skipped' }
	}
	if (ctx.scorer && row.qualityScore === null) {
		const score = await judgeQuality(site, ctx.scorer, row.id, row.url, cfg.stillsDir)
		const judged = applyScore({ ...row, title: movie.title, categories }, score, cfg.qualityThreshold, true, new Date().toISOString())
		await save(ctx, row.id, judged)
		if (judged.status === 'skipped') {
			log.info(`対象外 ${row.id}: 品質が低い (点数 ${score.toFixed(4)})`)
			return { kind: 'skipped' }
		}
	}
	const info = await site.head(best.href)
	if (REFUSAL_STATUSES.has(info.status)) return { kind: 'stop', reason: `サイトが拒否しました (HTTP ${info.status}、1 日の上限の可能性)` }
	if (info.status >= 400) throw new Error(`ファイルを問い合わせると HTTP ${info.status}`)
	// サイトがボタンを止めるまで取る (利用者の決定 2026-12-07)。止まったことは、動画ページの上限の画面 (quotaReached)・
	// HEAD の拒否・ボタンを押してもダウンロードが始まらない (DownloadRefused) のどれかで分かる。
	// 今日の量の確かめは、サイトが止めなかったときの歯止め (既定 20 GB) だけ
	const used = bytesOnSiteDay(ctx.rows, Date.now())
	const size = info.bytes ?? 0
	if (!canStartDownload(used, cfg.dailyLimitBytes)) {
		return { kind: 'stop', reason: `今日の量が歯止めに届きました (今日 ${gb(used)} / ${gb(cfg.dailyLimitBytes)}。サイトが止めなかった)` }
	}
	await save(ctx, row.id, { title: movie.title, categories })
	log.info(`取得 ${row.id} 「${movie.title}」 ${best.label} ${info.bytes === undefined ? '大きさ不明' : gb(size)}`)
	const startedAt = Date.now()
	const { tempPath, suggested } = await site.download(row.url, best.href)
	const durationMin = Math.max(0.1, Math.round((Date.now() - startedAt) / 6000) / 10)
	const actual = statSync(tempPath).size
	if (info.bytes !== undefined && actual !== info.bytes) {
		rmSync(tempPath, { force: true })
		throw new Error(`大きさが合いません (期待 ${info.bytes}、実際 ${actual})`)
	}
	mkdirSync(cfg.videosDir, { recursive: true })
	const fileName = uniqueFileName(safeFileName(suggested || `${row.id}.mp4`), row.id, ctx.rows)
	const dest = join(cfg.videosDir, fileName)
	if (existsSync(dest)) rmSync(dest, { force: true }) // 同じ動画の前の取り直しの残り
	moveFile(tempPath, dest)
	await save(ctx, row.id, {
		status: 'downloaded', reason: '', lastError: '', file: fileName, bytes: actual, durationMin, downloadedAt: new Date().toISOString(),
	})
	log.info(`完了 ${row.id} → ${dest} (${gb(actual)}、${durationMin} 分)`)
	return { kind: 'downloaded', bytes: actual }
}

/** 未取得のものを 1 本ずつ取り、サイトがボタンを止めたら (1 日の転送量に達したら) その日は終える。 */
export async function downloadDay(site: Site, cfg: Config, log: Logger, store: Store, redact: (s: string) => string, scorer?: QualityScorer): Promise<{ rows: MovieRow[]; result: DayResult }> {
	const ctx: Ctx = { site, cfg, log, store, rows: store.all(), redact, ...(scorer ? { scorer } : {}) }
	const result: DayResult = { downloaded: 0, bytes: 0, skipped: 0, failed: 0, stopReason: '未取得の動画がありません' }
	const triedToday = new Set<string>()
	/** 続けて失敗した行と、失敗する前の状態 (連続で止めたら戻す)。 */
	let streak: MovieRow[] = []
	for (;;) {
		// 1 本ごとに DB から読み直す (事前チェックが別のプロセスで対象外にした行を取らない)
		ctx.rows = store.all()
		const row = nextCandidate(ctx.rows, cfg.maxAttempts, triedToday)
		if (!row) break
		triedToday.add(row.id)
		try {
			const out = await processOne(ctx, row)
			if (out.kind === 'stop') {
				result.stopReason = out.reason
				break
			}
			streak = []
			if (out.kind === 'skipped') result.skipped++
			else {
				result.downloaded++
				result.bytes += out.bytes
			}
		} catch (e) {
			if (e instanceof DownloadRefused) {
				result.stopReason = e.message
				break
			}
			const msg = redact(e instanceof Error ? e.message : String(e))
			const attempts = row.attempts + 1
			await save(ctx, row.id, { status: 'failed', attempts, lastError: msg.slice(0, 300) })
			log.error(`失敗 ${row.id} (${attempts}/${cfg.maxAttempts} 回目): ${msg}`)
			result.failed++
			streak.push(row)
			if (streak.length >= MAX_CONSECUTIVE_FAILURES) {
				// 続けて失敗するのは動画ではなく道具かサイトの側の理由なので、試行の回数を戻す
				for (const prev of streak) await save(ctx, prev.id, { status: prev.status, attempts: prev.attempts })
				result.stopReason = `${MAX_CONSECUTIVE_FAILURES} 本続けて失敗したので今日はやめます (試行の回数は戻しました)`
				break
			}
		}
	}
	return { rows: ctx.rows, result }
}
