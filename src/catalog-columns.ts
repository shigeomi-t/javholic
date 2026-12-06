import { jstDate } from './log.js'

export type Status = 'pending' | 'downloaded' | 'skipped' | 'failed'

/** movies.csv の 1 行 = 1 本の動画とダウンロードの状態。 */
export type MovieRow = {
	id: string
	url: string
	title: string
	/** カテゴリーを / でつないだもの。 */
	categories: string
	/** 一覧で見つけた順 (0 = 一覧の先頭 = 新しい)。新着は負の値で前に足す。 */
	rank: number
	status: Status
	reason: string
	/** 保存したファイルの名前 (置き場は JAVHOLIC_PATH_TO_SAVE_VIDEOS)。 */
	file: string
	bytes: number
	/** ダウンロードにかかった分 (0 = まだ)。 */
	durationMin: number
	/** 品質の点数 (CLIP、大きいほど古い映像らしい)。null = まだ測っていない。 */
	qualityScore: number | null
	attempts: number
	lastError: string
	discoveredAt: string
	updatedAt: string
	/** ダウンロードが終わった日時 (ISO)。1 日の上限の計算に使う。 */
	downloadedAt: string
}

/** CSV の列。先頭の 8 列が利用者の見る項目、後ろは管理用。 */
export const HEADER = [
	'URL', '動画の名前', 'ファイル名', 'カテゴリ', 'ファイルサイズ(MB)', 'ダウンロード日', 'ダウンロードステータス', 'ダウンロード時間(分)',
	'品質の点数', 'id', '理由', '試行回数', '最後のエラー', '一覧の順', '見つけた日時', '更新日時', 'ダウンロード日時',
] as const

const STATUS_LABEL: Record<Status, string> = {
	pending: '未ダウンロード',
	downloaded: 'ダウンロード済み',
	skipped: '対象外',
	failed: '失敗',
}

const BYTES_PER_MB = 1_000_000

function parseStatus(raw: string): Status {
	for (const [k, v] of Object.entries(STATUS_LABEL)) if (raw === v || raw === k) return k as Status
	return 'pending'
}

/** 空なら null (まだ測っていない)、数でなければ null。 */
function parseScore(raw: string): number | null {
	if (raw.trim() === '') return null
	const n = Number(raw)
	return Number.isFinite(n) ? n : null
}

const fixed1 = (n: number) => (n > 0 ? n.toFixed(1) : '')

export function toCells(r: MovieRow): string[] {
	return [
		r.url, r.title, r.file, r.categories, fixed1(r.bytes / BYTES_PER_MB),
		r.downloadedAt ? jstDate(Date.parse(r.downloadedAt)) : '', STATUS_LABEL[r.status], fixed1(r.durationMin),
		r.qualityScore === null ? '' : r.qualityScore.toFixed(5), r.id, r.reason, String(r.attempts), r.lastError, String(r.rank), r.discoveredAt, r.updatedAt, r.downloadedAt,
	]
}

/** 見出しの名前で列を引いて 1 行を読む。初版の英語の見出しの CSV も読める。 */
export function rowReader(header: readonly string[]): (cells: readonly string[]) => MovieRow {
	const index = new Map(header.map((h, i) => [h, i]))
	const pick = (cells: readonly string[], ...names: string[]) => {
		for (const n of names) {
			const i = index.get(n)
			if (i !== undefined) return cells[i] ?? ''
		}
		return ''
	}
	const legacyBytes = index.has('bytes')
	return (c) => {
		const file = pick(c, 'ファイル名', 'file')
		return {
			id: pick(c, 'id'),
			url: pick(c, 'URL', 'url'),
			title: pick(c, '動画の名前', 'title'),
			categories: pick(c, 'カテゴリ', 'categories'),
			rank: Number(pick(c, '一覧の順', 'rank')) || 0,
			status: parseStatus(pick(c, 'ダウンロードステータス', 'status')),
			reason: pick(c, '理由', 'reason'),
			file: file.split(/[\\/]/).pop() ?? '',
			bytes: legacyBytes ? Number(pick(c, 'bytes')) || 0 : Math.round((Number(pick(c, 'ファイルサイズ(MB)')) || 0) * BYTES_PER_MB),
			durationMin: Number(pick(c, 'ダウンロード時間(分)')) || 0,
			qualityScore: parseScore(pick(c, '品質の点数')),
			attempts: Number(pick(c, '試行回数', 'attempts')) || 0,
			lastError: pick(c, '最後のエラー', 'last_error'),
			discoveredAt: pick(c, '見つけた日時', 'discovered_at'),
			updatedAt: pick(c, '更新日時', 'updated_at'),
			downloadedAt: pick(c, 'ダウンロード日時', 'downloaded_at'),
		}
	}
}
