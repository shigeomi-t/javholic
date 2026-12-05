import type { Config } from './config.js'
import type { Logger } from './log.js'
import { mergeFound, type Found, type MovieRow } from './catalog.js'
import { parseCategoryIds, parseListPage, parseTotalCount } from './parse.js'

/** 1 ページの件数 (総数からページの上限を出すのに使う)。 */
const PER_PAGE = 40
/** 総数が読めなかったときのページの上限 (無限に回らないため)。 */
const FALLBACK_MAX_PAGES = 1000

export function pageUrl(listUrl: string, page: number, params: Record<string, string> = {}): string {
	const u = new URL(listUrl)
	for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
	u.searchParams.set('page', String(page))
	return u.toString()
}

type CrawlOptions = {
	params?: Record<string, string>
	/** true: すでに知っている id だけのページに来たら止める (新着のチェック)。 */
	stopAtKnown?: ReadonlySet<string>
}

/** 一覧のページを読む口 (テストでは差し替える)。 */
export type ListSource = { getHtml(url: string): Promise<string>; readonly origin: string }

export type CrawlResult = { found: Found[]; total: number | undefined; stoppedAtKnown: boolean }

/** 全件を読んだつもりで、総数よりこの割合以上少なければ途中で切れたとみなす。 */
const INCOMPLETE_RATIO = 0.98

/** 一覧を 1 ページ目から順に読み、出てきた順の動画を返す。 */
export async function crawlList(src: ListSource, listUrl: string, log: Logger, opts: CrawlOptions = {}): Promise<CrawlResult> {
	const found: Found[] = []
	const seen = new Set<string>()
	let maxPages = FALLBACK_MAX_PAGES
	let total: number | undefined
	for (let page = 1; page <= maxPages; page++) {
		const html = await src.getHtml(pageUrl(listUrl, page, opts.params))
		if (page === 1) {
			total = parseTotalCount(html)
			if (total !== undefined) maxPages = Math.ceil(total / PER_PAGE) + 1
		}
		const items = parseListPage(html, src.origin).filter((f) => !seen.has(f.id))
		if (items.length === 0) break
		items.forEach((f) => seen.add(f.id))
		found.push(...items)
		if (page % 20 === 0) log.info(`一覧 ${page}/${maxPages} ページ、${found.length} 件`)
		if (opts.stopAtKnown && items.every((f) => opts.stopAtKnown!.has(f.id))) return { found, total, stoppedAtKnown: true }
	}
	return { found, total, stoppedAtKnown: false }
}

/** 最後まで読んだのに総数に届かない (途中のページが読めなかった) か (純関数)。 */
export function looksIncomplete(r: CrawlResult): boolean {
	return !r.stoppedAtKnown && r.total !== undefined && r.found.length < r.total * INCOMPLETE_RATIO
}

/** 一覧を読んで CSV の行に足す。full = false は新着のチェック (知っている id だけのページで止める)。 */
export async function updateCatalog(src: ListSource, cfg: Config, log: Logger, rows: MovieRow[], full: boolean): Promise<{ rows: MovieRow[]; added: MovieRow[] }> {
	const known = new Set(rows.map((r) => r.id))
	const res = await crawlList(src, cfg.listUrl, log, full ? {} : { stopAtKnown: known })
	if (looksIncomplete(res)) log.warn(`一覧が途中で切れたようです (読めた ${res.found.length} 件 / 総数 ${res.total} 件)。次の list で補えます`)
	// 新着のチェックでは今ある行より前に置く。全件の作成では一覧の順のまま後ろに足す
	const merged = mergeFound(rows, res.found, new Date().toISOString(), !full && rows.length > 0)
	const added = merged.rows.slice(rows.length)
	log.info(`一覧: 読んだ ${res.found.length} 件、新しく足した ${added.length} 件 (合計 ${merged.rows.length} 件)`)
	return { rows: merged.rows, added }
}

/**
 * 除外のカテゴリーから外れたカテゴリー (例: リマスター) で対象外にしていた行を未取得に戻す (純関数)。
 * 動画ページで個別に除いた行 (理由が今のカテゴリーに当たるもの) と、解像度・大きさで除いた行は戻さない。
 */
export function releaseCategories(rows: readonly MovieRow[], excluded: readonly string[], now: string): { rows: MovieRow[]; changed: MovieRow[] } {
	const changed: MovieRow[] = []
	const next = rows.map((r) => {
		if (r.status !== 'skipped' || !r.reason.startsWith('カテゴリー:')) return r
		const names = r.reason.slice('カテゴリー:'.length).split('/')
		if (names.some((n) => excluded.includes(n))) return r
		const row: MovieRow = { ...r, status: 'pending', reason: '', updatedAt: now }
		changed.push(row)
		return row
	})
	return { rows: next, changed }
}

/**
 * 対象外のカテゴリーの一覧を読み、まだ取っていない行を skipped にする。
 * 既に対象外にした動画だけのページまで来たら止める (毎日の負荷を抑える。漏れは動画ページで個別に除く)。
 * 読み取りの失敗は警告にして続ける (動画ページの個別の判定があるので、取得そのものは止めない)。
 */
export async function markExcluded(src: ListSource, cfg: Config, log: Logger, rows: MovieRow[]): Promise<{ rows: MovieRow[]; changed: MovieRow[] }> {
	const released = releaseCategories(rows, cfg.excludedCategories, new Date().toISOString())
	if (released.changed.length > 0) log.info(`除外をやめたカテゴリーの ${released.changed.length} 件を未取得に戻しました`)
	let next = released.rows
	const changed: MovieRow[] = [...released.changed]
	try {
		const ids = parseCategoryIds(await src.getHtml(cfg.listUrl))
		for (const name of cfg.excludedCategories) {
			const catId = ids.get(name)
			if (!catId) {
				log.warn(`カテゴリー「${name}」がメニューに見つかりません (動画ページで個別に除外します)`)
				continue
			}
			const done = new Set(next.filter((r) => r.status === 'skipped').map((r) => r.id))
			const res = await crawlList(src, cfg.listUrl, log, { params: { m_category_id: catId }, stopAtKnown: done })
			// カテゴリーの指定が効かずに全件が返ってきたら、全部を対象外にしてしまうので反映しない
			if (res.found.length > next.length / 2 && next.length > 100) {
				log.warn(`カテゴリー「${name}」の一覧が多すぎます (${res.found.length} 件)。反映しません`)
				continue
			}
			const hit = new Set(res.found.map((f) => f.id))
			const now = new Date().toISOString()
			let count = 0
			next = next.map((r) => {
				if (!hit.has(r.id) || r.status === 'downloaded' || r.status === 'skipped') return r
				const row: MovieRow = { ...r, status: 'skipped', reason: `カテゴリー:${name}`, updatedAt: now }
				changed.push(row)
				count++
				return row
			})
			log.info(`カテゴリー「${name}」: 読んだ ${res.found.length} 件、対象外にした ${count} 件`)
		}
	} catch (e) {
		log.warn(`対象外のカテゴリーの一覧を読めませんでした (動画ページで個別に除外します): ${e instanceof Error ? e.message : e}`)
	}
	return { rows: next, changed }
}
