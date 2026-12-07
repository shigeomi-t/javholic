import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	bytesOnSiteDay, journalPath, siteDay, loadCatalog, mergeFound, nextCandidate, persistCatalog, saveCatalog, updateRow, upsertRows, type MovieRow,
} from '../src/catalog.js'
import { parseCsv, toCsv } from '../src/csv.js'
import { canStartDownload, safeFileName, uniqueFileName } from '../src/downloader.js'
import { makeRedactor } from '../src/log.js'
import { pageUrl } from '../src/list-crawl.js'

const NOW = '2026-12-05T00:00:00.000Z'
const found = (...ids: string[]) => ids.map((id) => ({ id, url: `https://x/movie/${id}` }))

describe('mergeFound', () => {
	it('最初の作成は一覧の順で rank 0 から', () => {
		const { rows, added } = mergeFound([], found('a', 'b'), NOW, false)
		expect(added).toBe(2)
		expect(rows.map((r) => [r.id, r.rank, r.status])).toEqual([['a', 0, 'pending'], ['b', 1, 'pending']])
	})
	it('既にある id は足さず、状態も変えない (重複して取らない)', () => {
		const base = updateRow(mergeFound([], found('a'), NOW, false).rows, 'a', { status: 'downloaded' })
		const { rows, added } = mergeFound(base, found('a', 'a', 'c'), NOW, false)
		expect(added).toBe(1)
		expect(rows.find((r) => r.id === 'a')!.status).toBe('downloaded')
		expect(rows.filter((r) => r.id === 'a')).toHaveLength(1)
	})
	it('新着 (prepend) は今ある行より前に一覧の順で並ぶ', () => {
		const base = mergeFound([], found('old1', 'old2'), NOW, false).rows
		const { rows } = mergeFound(base, found('new1', 'new2', 'old1'), NOW, true)
		const order = [...rows].sort((x, y) => x.rank - y.rank).map((r) => r.id)
		expect(order).toEqual(['new1', 'new2', 'old1', 'old2'])
	})
})

describe('nextCandidate', () => {
	const rows = mergeFound([], found('a', 'b', 'c', 'd'), NOW, false).rows
	it('取得済み・対象外を飛ばし rank の順に pending を返す', () => {
		const r = updateRow(updateRow(rows, 'a', { status: 'downloaded' }), 'b', { status: 'skipped' })
		expect(nextCandidate(r, 3)?.id).toBe('c')
	})
	it('失敗は試行の回数が上限未満のときだけ', () => {
		const r = updateRow(updateRow(rows, 'a', { status: 'failed', attempts: 3 }), 'b', { status: 'failed', attempts: 2 })
		expect(nextCandidate(r, 3)?.id).toBe('b')
	})
	it('今日すでに試したものは除く', () => {
		expect(nextCandidate(rows, 3, new Set(['a', 'b']))?.id).toBe('c')
	})
	it('全部終わっていれば undefined', () => {
		const r = rows.map((x) => ({ ...x, status: 'downloaded' as const }))
		expect(nextCandidate(r, 3)).toBeUndefined()
	})
})

describe('siteDay / bytesOnSiteDay', () => {
	it('サイトの 1 日は日本時間 5:00 で区切る', () => {
		expect(siteDay(Date.parse('2026-12-06T19:59:59Z'))).toBe('2026-12-06') // 12-07 04:59:59 JST はまだ 6 日
		expect(siteDay(Date.parse('2026-12-06T20:00:00Z'))).toBe('2026-12-07') // 12-07 05:00 JST から 7 日
	})
	// 2026-12-07 02:00 JST (サイトの日はまだ 6 日)
	const now = Date.parse('2026-12-06T17:00:00Z')
	const mk = (id: string, at: string, bytes: number, status: MovieRow['status'] = 'downloaded'): MovieRow => ({
		...mergeFound([], found(id), NOW, false).rows[0]!, status, downloadedAt: at, bytes,
	})
	it('日本時間 5:00 から今までに取り終えた取得済みだけを足す (0 時をまたいでも同じ日)', () => {
		const rows = [
			mk('a', '2026-12-06T03:00:00Z', 100), // 12-06 12:00 JST (同じサイトの日)
			mk('b', '2026-12-05T20:00:00Z', 10), // 12-06 05:00 JST ちょうど (同じ日)
			mk('c', '2026-12-05T19:59:59Z', 1000), // 12-06 04:59:59 JST (前の日)
			mk('d', '2026-12-06T03:00:00Z', 5, 'failed'),
		]
		expect(bytesOnSiteDay(rows, now)).toBe(110)
	})
})

describe('persistCatalog / journal', () => {
	it('保存できれば CSV に書いて journal を消す', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'jh-'))
		const path = join(dir, 'movies.csv')
		const rows = mergeFound([], found('1', '2'), NOW, false).rows
		expect(await persistCatalog(path, rows, rows)).toBe(true)
		expect(existsSync(journalPath(path))).toBe(false)
		expect(loadCatalog(path)).toHaveLength(2)
	})
	it('CSV を置き換えられなくても、変更は journal から読み戻せる (取得の記録を失わない)', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'jh-'))
		const path = join(dir, 'movies.csv')
		const rows = mergeFound([], found('1', '2'), NOW, false).rows
		saveCatalog(path, rows)
		// CSV の置き換え先をフォルダにして rename を失敗させる (Excel で開いているのと同じく保存できない)
		mkdirSync(path + '.tmp')
		const done = updateRow(rows, '2', { status: 'downloaded', file: '2-sd.mp4', bytes: 5_000_000 })
		expect(await persistCatalog(path, done, [done[1]!])).toBe(false)
		expect(existsSync(journalPath(path))).toBe(true)
		const back = loadCatalog(path)
		expect(back.find((r) => r.id === '2')).toMatchObject({ status: 'downloaded', file: '2-sd.mp4' })
		expect(back).toHaveLength(2)
	}, 20_000)
	it('upsertRows は id で差し替え、無い行は足す', () => {
		const rows = mergeFound([], found('1'), NOW, false).rows
		const extra = mergeFound(rows, found('9'), NOW, false).rows[1]!
		const out = upsertRows(rows, [{ ...rows[0]!, title: 'x' }, extra])
		expect(out.map((r) => [r.id, r.title])).toEqual([['1', 'x'], ['9', '']])
	})
})

describe('CSV', () => {
	it('カンマ・改行・引用符を含むセルが往復で変わらない', () => {
		const cells = [['1', 'a,b', 'x\r\ny', 'say "hi"', '']]
		expect(parseCsv(toCsv(['h1', 'h2', 'h3', 'h4', 'h5'], cells)).slice(1)).toEqual(cells)
	})
	it('saveCatalog → loadCatalog で全項目が戻る', () => {
		const dir = mkdtempSync(join(tmpdir(), 'jh-'))
		const path = join(dir, 'movies.csv')
		const rows = updateRow(mergeFound([], found('100443', '2'), NOW, false).rows, '100443', {
			title: 'Duty, "1"', categories: '中出し/AV女優', status: 'downloaded', bytes: 1_234_500_000, durationMin: 12.3,
			file: '100443-sd.mp4', attempts: 1, downloadedAt: NOW,
		})
		saveCatalog(path, rows)
		expect(loadCatalog(path)).toEqual(rows)
	})
	it('利用者の見る 8 項目が先頭に並び、MB・JST の日付・分・日本語の状態で書く', () => {
		const dir = mkdtempSync(join(tmpdir(), 'jh-'))
		const path = join(dir, 'movies.csv')
		const rows = updateRow(mergeFound([], found('1'), NOW, false).rows, '1', {
			title: '題', file: '1-sd.mp4', categories: '中出し', status: 'downloaded', bytes: 2_500_000_000, durationMin: 7.5,
			downloadedAt: '2026-12-05T16:30:00.000Z',
		})
		saveCatalog(path, rows)
		const [header, line] = parseCsv(readFileSync(path, 'utf8'))
		expect(header!.slice(0, 8)).toEqual([
			'URL', '動画の名前', 'ファイル名', 'カテゴリ', 'ファイルサイズ(MB)', 'ダウンロード日', 'ダウンロードステータス', 'ダウンロード時間(分)',
		])
		// 16:30 UTC は JST で翌日
		expect(line!.slice(0, 8)).toEqual(['https://x/movie/1', '題', '1-sd.mp4', '中出し', '2500.0', '2026-12-06', 'ダウンロード済み', '7.5'])
	})
	it('初版の英語の見出しの CSV も読める (フルパスはファイル名にする)', () => {
		const dir = mkdtempSync(join(tmpdir(), 'jh-'))
		const path = join(dir, 'movies.csv')
		writeFileSync(path, 'id,url,title,categories,rank,status,reason,file,bytes,attempts\r\n7,https://x/movie/7,t,c,3,downloaded,,G:\\v\\7-sd.mp4,1000000,1\r\n')
		const [r] = loadCatalog(path)
		expect(r).toMatchObject({ id: '7', rank: 3, status: 'downloaded', file: '7-sd.mp4', bytes: 1_000_000, attempts: 1 })
	})
})

describe('safeFileName', () => {
	it('Windows で使えない文字とフォルダの区切りを除く', () => {
		expect(safeFileName('a:b?.mp4')).toBe('a_b_.mp4')
		expect(safeFileName('..\\..\\evil.mp4')).toBe('evil.mp4')
		expect(safeFileName('')).toBe('video.mp4')
	})
	it('予約名と末尾のドットを避ける', () => {
		expect(safeFileName('CON.mp4')).toBe('_CON.mp4')
		expect(safeFileName('abc.mp4. ')).toBe('abc.mp4')
	})
})

describe('uniqueFileName', () => {
	const rows = updateRow(mergeFound([], found('1', '2'), NOW, false).rows, '1', { file: 'same.mp4' })
	it('他の動画が使っている名前なら id を前に付ける (取得済みを上書きしない)', () => {
		expect(uniqueFileName('SAME.mp4', '2', rows)).toBe('2_SAME.mp4')
	})
	it('自分の前の取り直しと同じ名前ならそのまま', () => {
		expect(uniqueFileName('same.mp4', '1', rows)).toBe('same.mp4')
	})
})

describe('makeRedactor', () => {
	it('ログイン情報を伏せる (短すぎる値は対象にしない)', () => {
		const r = makeRedactor(['secret-pass', 'me@example.com', 'ab'])
		expect(r('fill me@example.com / secret-pass ab')).toBe('fill *** / *** ab')
	})
})

describe('pageUrl', () => {
	it('ページとカテゴリーの指定を付ける', () => {
		expect(pageUrl('https://jp.javholic.com/movie/list', 3)).toBe('https://jp.javholic.com/movie/list?page=3')
		expect(pageUrl('https://jp.javholic.com/movie/list', 1, { m_category_id: '55' })).toBe(
			'https://jp.javholic.com/movie/list?m_category_id=55&page=1',
		)
	})
})

describe('canStartDownload', () => {
	it('今日の量が上限に届いていなければ始められる (最後の 1 本で超えてよい、サイトと同じ規則)', () => {
		// 歯止め (既定 20 GB) に届くまでは始める。5 GB を超えても止めない (止めるのはサイト)
		expect(canStartDownload(5_360_000_000, 20_000_000_000)).toBe(true)
		expect(canStartDownload(19_999_999_999, 20_000_000_000)).toBe(true)
		expect(canStartDownload(20_000_000_000, 20_000_000_000)).toBe(false)
		expect(canStartDownload(25_000_000_000, 20_000_000_000)).toBe(false)
	})
})
