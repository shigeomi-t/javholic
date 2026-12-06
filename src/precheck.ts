import type { Config } from './config.js'
import type { Logger } from './log.js'
import type { Site } from './site.js'
import type { MovieRow } from './catalog.js'
import type { Store } from './store.js'
import { isLowQuality, judgeQuality, type QualityScorer } from './quality.js'

/** 進み具合をログに出す間隔 (本)。 */
const LOG_EVERY = 25
/** 続けてこの本数だけ判定に失敗したら、サインインし直してから続ける。2 回目で止める。 */
const MAX_CONSECUTIVE_FAILURES = 5
/** 同時に判定するタブの数の上限 (サイトへの負荷を抑える)。 */
export const MAX_CONCURRENCY = 4

export type PrecheckOptions = {
	/** 指定の id だけを判定する (状態によらず。基準を合わせるとき)。 */
	ids?: readonly string[]
	/** 判定する本数の上限。 */
	limit?: number
	/** false なら点数だけ記録し、対象外にはしない。 */
	skipLow: boolean
	/** 同時に判定するタブの数 (既定 1、上限 MAX_CONCURRENCY)。 */
	concurrency?: number
}

/** 判定する行を選ぶ (純関数)。id の指定があればその順、無ければ未取得で点数の無い行を一覧の順に。 */
export function precheckTargets(rows: readonly MovieRow[], opts: PrecheckOptions): MovieRow[] {
	const picked = opts.ids
		? opts.ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is MovieRow => r !== undefined)
		: [...rows].filter((r) => r.status === 'pending' && r.qualityScore === null).sort((a, b) => a.rank - b.rank)
	return opts.limit !== undefined ? picked.slice(0, opts.limit) : picked
}

/** 点数を記録した行の変更 (純関数)。低ければ対象外にする (skipLow のとき、まだ取っていない行だけ)。 */
export function applyScore(row: MovieRow, score: number, threshold: number, skipLow: boolean, now: string): MovieRow {
	const low = skipLow && isLowQuality(score, threshold) && row.status !== 'downloaded'
	return {
		...row,
		qualityScore: score,
		updatedAt: now,
		...(low ? { status: 'skipped' as const, reason: `品質が低い (古い映像の質感、点数 ${score.toFixed(4)})` } : {}),
	}
}

/**
 * 事前チェック: 選んだ動画を再生して静止画を撮り、品質の点数を付ける。Ctrl+C でも判定中の分を終えて止まる。
 * concurrency 本のタブで並べて判定する (サインインは同じブラウザで共有、CLIP の判定は 1 つのプロセスが順に行う)。
 * 結果は 1 本ごとに DB に書く。対象外にするのは、その時点でまだ未ダウンロードの行だけ
 * (別のプロセスのダウンロードが先に取った行を対象外に戻さない)。
 */
export async function precheck(site: Site, scorer: QualityScorer, store: Store, cfg: Config, log: Logger, opts: PrecheckOptions): Promise<void> {
	const targets = precheckTargets(store.all(), opts)
	const concurrency = Math.max(1, Math.min(opts.concurrency ?? 1, MAX_CONCURRENCY))
	log.info(`品質の事前チェック: ${targets.length} 本、${concurrency} 並列 (しきい値 ${cfg.qualityThreshold}、${opts.skipLow ? '低いものは対象外にする' : '点数だけ記録'})`)
	let stop = false
	let fatal: Error | undefined
	const onSigint = () => {
		stop = true
		log.warn('止める指示を受けました。判定中の分を終えたら終わります')
	}
	process.once('SIGINT', onSigint)
	const started = Date.now()
	let done = 0
	let low = 0
	let failures = 0
	let relogged = false
	/** 続けて失敗した行 (サインインし直した後に判定し直す)。 */
	let failedStreak: MovieRow[] = []
	/** サインインし直している間は、ほかの作業者もこれを待つ。 */
	let relogin: Promise<void> | undefined
	const queue = [...targets]

	const onFailure = async (row: MovieRow, e: unknown) => {
		failures++
		failedStreak.push(row)
		log.warn(`判定できませんでした ${row.id}: ${e instanceof Error ? e.message : e}`)
		if (failures < MAX_CONSECUTIVE_FAILURES || relogin) return
		if (relogged) {
			fatal = new Error(`${MAX_CONSECUTIVE_FAILURES} 本続けて判定できないので止めます (点数の無い行は次の実行で続きから)`)
			stop = true
			return
		}
		log.warn('続けて判定できないので、サインインし直して、失敗した分から続けます')
		const retry = failedStreak
		failedStreak = []
		failures = 0
		relogged = true
		relogin = site.ensureLoggedIn(row.url).finally(() => {
			relogin = undefined
		})
		await relogin
		queue.unshift(...retry)
	}

	/** いまの DB の行で、まだ判定する意味があるか (別のプロセスが取った・判定した行は飛ばす)。 */
	const stillTarget = (id: string): MovieRow | undefined => {
		const fresh = store.get(id)
		if (!fresh) return undefined
		if (opts.ids) return fresh
		return fresh.status === 'pending' && fresh.qualityScore === null ? fresh : undefined
	}

	const worker = async () => {
		const page = await site.newPage()
		try {
			while (!stop) {
				if (relogin) await relogin.catch(() => undefined)
				const next = queue.shift()
				if (!next) break
				const row = stillTarget(next.id)
				if (!row) continue
				try {
					const score = await judgeQuality(site, scorer, row.id, row.url, cfg.stillsDir, page)
					const judged = applyScore(row, score, cfg.qualityThreshold, opts.skipLow, new Date().toISOString())
					store.patch(row.id, { qualityScore: score, updatedAt: judged.updatedAt })
					if (judged.status === 'skipped' && row.status !== 'skipped') {
						if (store.patch(row.id, { status: 'skipped', reason: judged.reason }, ['pending', 'failed'])) low++
					}
					failures = 0
					failedStreak = []
					relogged = false
					done++
				} catch (e) {
					await onFailure(row, e)
					continue
				}
				if (done % LOG_EVERY === 0) {
					const perVideo = (Date.now() - started) / done / 1000
					const etaH = ((targets.length - done) * perVideo) / 3600
					log.info(`判定 ${done}/${targets.length} 本 (低い ${low} 本、1 本あたり ${perVideo.toFixed(1)} 秒、残り約 ${etaH.toFixed(1)} 時間)`)
				}
			}
		} finally {
			await page.close().catch(() => undefined)
		}
	}

	try {
		await Promise.all(Array.from({ length: concurrency }, () => worker()))
	} finally {
		process.off('SIGINT', onSigint)
	}
	if (fatal) throw fatal
	log.info(`品質の事前チェックを終えました: 判定 ${done} 本、対象外にした ${low} 本`)
}
