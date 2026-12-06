import type { Found } from './catalog.js'

const MOVIE_LINK = /href="(?:https?:\/\/[^"/]+)?\/movie\/(\d+)"/g

/** 一覧のページから動画の id を出てくる順に取り出す (重複は除く)。 */
export function parseListPage(html: string, origin: string): Found[] {
	const seen = new Set<string>()
	const out: Found[] = []
	for (const m of html.matchAll(MOVIE_LINK)) {
		const id = m[1]!
		if (seen.has(id)) continue
		seen.add(id)
		out.push({ id, url: `${origin}/movie/${id}` })
	}
	return out
}

/** 一覧の見出し「全ての動画一覧（14,297件）」の件数。無ければ undefined。 */
export function parseTotalCount(html: string): number | undefined {
	const m = html.match(/動画一覧（([\d,]+)件）/)
	return m ? Number(m[1]!.replace(/,/g, '')) : undefined
}

function decode(text: string): string {
	return text
		.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ')
		.trim()
}

/** 1 日の転送量に達したときにサイトが出す文 (2026-12-06 に確かめた文の一部)。 */
const QUOTA_REACHED = /一日の転送量に達した/

export type MoviePage = {
	title: string
	categories: string[]
	/** ダウンロードのボタンのリンク (左から順。会員でないときは空)。 */
	downloads: { href: string; label: string }[]
	isGuest: boolean
	/** サイトの 1 日の転送量に達していて、日本時間 5:00 まで取れない (ボタンは会員でない人と同じ「押せない」表示になる)。 */
	quotaReached: boolean
}

/** 動画ページから題名・カテゴリー・ダウンロードのリンクを取り出す。 */
export function parseMoviePage(html: string): MoviePage {
	const title = decode(html.match(/<div id="movie-data">\s*<h1>([\s\S]*?)<\/h1>/)?.[1] ?? '')
	const styles = html.match(/<span id="movieStyles">([\s\S]*?)<\/span>/)?.[1] ?? ''
	const categories = [...styles.matchAll(/m_category_id=\d+">([^<]+)<\/a>/g)].map((m) => decode(m[1]!))
	const block = html.match(/<div id="download"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? ''
	const downloads = [...block.matchAll(/<a\s+href="([^"]+)"[^>]*class="[^"]*download-btn[^"]*"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({
		href: decode(m[1]!),
		label: decode(m[2]!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')),
	}))
	const quotaReached = QUOTA_REACHED.test(html)
	const isGuest = /download-btn\s+unable/.test(block) && !quotaReached
	return { title, categories, downloads, isGuest, quotaReached }
}

/** 一覧のページのカテゴリーのメニューから 名前 → m_category_id を取る。 */
export function parseCategoryIds(html: string): Map<string, string> {
	const map = new Map<string, string>()
	for (const m of html.matchAll(/m_category_id=(\d+)">([^<]+)<\/a>/g)) {
		const name = decode(m[2]!)
		if (!map.has(name)) map.set(name, m[1]!)
	}
	return map
}

/** ボタンの表記 (「ダウンロード 720 x 540 / 低」) から解像度を読む。書かれていなければ undefined。 */
export function parseResolution(label: string): { width: number; height: number } | undefined {
	const m = label.match(/(\d{2,5})\s*[x×]\s*(\d{2,5})/i)
	return m ? { width: Number(m[1]), height: Number(m[2]) } : undefined
}

/**
 * 解像度が低すぎて対象外か (純関数)。縦も横も minSide 未満なら対象外 (minSide ちょうどは取る)。
 * 解像度が書かれていない (undefined) ときは取る (利用者の決定 2026-12-05)。
 */
export function isLowResolution(res: { width: number; height: number } | undefined, minSide: number): boolean {
	return res !== undefined && res.width < minSide && res.height < minSide
}

/** 対象外のカテゴリーに当たるもの (無ければ空)。 */
export function excludedBy(categories: readonly string[], excluded: readonly string[]): string[] {
	return categories.filter((c) => excluded.includes(c))
}
