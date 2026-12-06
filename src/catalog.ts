import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { readCsvFile, toCsv, writeFileAtomic } from './csv.js'
import { HEADER, rowReader, toCells, type MovieRow } from './catalog-columns.js'
import { jstDate } from './log.js'

export type { MovieRow, Status } from './catalog-columns.js'

/** CSV を保存できなかった間の変更を残す追記専用のファイル (CSV の隣)。 */
export const journalPath = (csvPath: string) => csvPath.replace(/\.csv$/i, '') + '.journal.jsonl'

/** 行を id で差し替え、無ければ足す (純関数)。 */
export function upsertRows(rows: readonly MovieRow[], changed: readonly MovieRow[]): MovieRow[] {
	const byId = new Map(changed.map((r) => [r.id, r]))
	const out = rows.map((r) => byId.get(r.id) ?? r)
	const known = new Set(rows.map((r) => r.id))
	return [...out, ...changed.filter((r) => !known.has(r.id))]
}

function readJournal(path: string): MovieRow[] {
	if (!existsSync(path)) return []
	return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => {
		try {
			return [JSON.parse(l) as MovieRow]
		} catch {
			return [] // 書きかけの最後の行
		}
	})
}

/** CSV を読み、保存できなかった間の変更 (journal) を上から当てる。 */
export function loadCatalog(path: string): MovieRow[] {
	const rows = readCsvFile(path)
	let base: MovieRow[] = []
	if (rows.length > 0) {
		const [header = [], ...body] = rows
		if (!header.includes('id')) throw new Error(`${path} の見出しに id の列がありません`)
		const read = rowReader(header)
		base = body.map(read).filter((r) => r.id)
	}
	return upsertRows(base, readJournal(journalPath(path)))
}

const SAVE_RETRIES = 3
const SAVE_RETRY_WAIT_MS = 2000

/**
 * 変わった行を journal に追記してから CSV 全体を保存する。
 * CSV を Excel などで開いていて置き換えられないときは journal に残したまま false を返す
 * (取得の記録は失わない。次に保存できたときに CSV へ入り、journal は消える)。
 */
export async function persistCatalog(path: string, rows: readonly MovieRow[], changed: readonly MovieRow[]): Promise<boolean> {
	const jp = journalPath(path)
	if (changed.length > 0) appendFileSync(jp, changed.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
	for (let i = 0; i < SAVE_RETRIES; i++) {
		try {
			saveCatalog(path, rows)
			rmSync(jp, { force: true })
			return true
		} catch {
			await new Promise((r) => setTimeout(r, SAVE_RETRY_WAIT_MS))
		}
	}
	return false
}

export function saveCatalog(path: string, rows: readonly MovieRow[]): void {
	const sorted = [...rows].sort((a, b) => a.rank - b.rank)
	writeFileAtomic(path, toCsv(HEADER, sorted.map(toCells)))
}

export type Found = { id: string; url: string }

/**
 * 一覧で見つけた動画を足す (純関数)。既にある id は変えない (重複を作らない)。
 * prepend = true (新着のチェック) は今ある行より前の rank を振り、false (全件の作成) は後ろに足す。
 */
export function mergeFound(rows: readonly MovieRow[], found: readonly Found[], now: string, prepend: boolean): { rows: MovieRow[]; added: number } {
	const known = new Set(rows.map((r) => r.id))
	const fresh: Found[] = []
	for (const f of found) {
		if (known.has(f.id)) continue
		known.add(f.id)
		fresh.push(f)
	}
	const ranks = rows.map((r) => r.rank)
	const base = prepend ? Math.min(0, ...ranks) - fresh.length : Math.max(-1, ...ranks) + 1
	const added = fresh.map((f, i): MovieRow => ({
		id: f.id, url: f.url, title: '', categories: '', rank: base + i, status: 'pending', reason: '', file: '',
		bytes: 0, durationMin: 0, qualityScore: null, attempts: 0, lastError: '', discoveredAt: now, updatedAt: now, downloadedAt: '',
	}))
	return { rows: [...rows, ...added], added: added.length }
}

/** 次に取る動画 (純関数)。pending と、試行の回数が上限未満の failed を rank の順に。 */
export function nextCandidate(rows: readonly MovieRow[], maxAttempts: number, exclude: ReadonlySet<string> = new Set()): MovieRow | undefined {
	return [...rows]
		.filter((r) => !exclude.has(r.id))
		.filter((r) => r.status === 'pending' || (r.status === 'failed' && r.attempts < maxAttempts))
		.sort((a, b) => a.rank - b.rank)[0]
}

/** サイトの 1 日の区切り (日本時間 5:00。サイトの表示「日本時間の午前5時まではダウンロードができません」)。 */
export const SITE_DAY_START_HOUR_JST = 5

/** サイトの 1 日 (日本時間 5:00 で区切る) の日付 (純関数)。 */
export function siteDay(ms: number): string {
	return jstDate(ms - SITE_DAY_START_HOUR_JST * 60 * 60 * 1000)
}

/** サイトの今日 (日本時間 5:00 から) に取ったバイト数 (純関数)。 */
export function bytesOnSiteDay(rows: readonly MovieRow[], nowMs: number): number {
	const today = siteDay(nowMs)
	return rows
		.filter((r) => r.status === 'downloaded' && r.downloadedAt && siteDay(Date.parse(r.downloadedAt)) === today)
		.reduce((sum, r) => sum + r.bytes, 0)
}

/** 1 行だけを差し替えた新しい配列を返す (純関数)。 */
export function updateRow(rows: readonly MovieRow[], id: string, patch: Partial<MovieRow>): MovieRow[] {
	return rows.map((r) => (r.id === id ? { ...r, ...patch } : r))
}
