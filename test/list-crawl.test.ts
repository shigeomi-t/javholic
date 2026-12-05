import { describe, expect, it } from 'vitest'
import { crawlList, looksIncomplete, markExcluded, releaseCategories, updateCatalog, type ListSource } from '../src/list-crawl.js'
import { mergeFound, updateRow } from '../src/catalog.js'
import { loadConfig } from '../src/config.js'
import type { Logger } from '../src/log.js'

const ORIGIN = 'https://jp.javholic.com'
const LIST = `${ORIGIN}/movie/list`
const quiet: Logger = { info() {}, warn() {}, error() {} }
const cfg = loadConfig({
	JAVHOLIC_EMAIL: 'a@example.com', JAVHOLIC_PASSWORD: 'p', JAVHOLIC_TOP_URL: ORIGIN + '/', JAVHOLIC_LIST_URL: LIST,
	JAVHOLIC_PATH_TO_SAVE_PROJECT: 'X:\\p', JAVHOLIC_PATH_TO_SAVE_VIDEOS: 'X:\\v',
})

const page = (ids: string[], total?: number, menu = '') =>
	`${menu}${total !== undefined ? `<h1>全ての動画一覧（${total.toLocaleString('en-US')}件）</h1>` : ''}` +
	ids.map((id) => `<a href="/movie/${id}">x</a>`).join('')

/** URL → HTML の表で一覧を返す偽のサイト。読んだ URL を残す。 */
function fakeSite(pages: Record<string, string>): ListSource & { read: string[] } {
	const read: string[] = []
	return {
		origin: ORIGIN,
		read,
		async getHtml(url: string) {
			read.push(url)
			return pages[url] ?? page([])
		},
	}
}

describe('crawlList', () => {
	it('空のページか同じ id だけのページで止まる', async () => {
		const site = fakeSite({
			[`${LIST}?page=1`]: page(['1', '2'], 3),
			[`${LIST}?page=2`]: page(['3']),
			[`${LIST}?page=3`]: page(['3']), // 最後のページの繰り返し
		})
		const r = await crawlList(site, LIST, quiet)
		expect(r.found.map((f) => f.id)).toEqual(['1', '2', '3'])
		expect(looksIncomplete(r)).toBe(false)
	})
	it('新着のチェック: 1 ページ目に新着と既知が混じれば次へ進み、既知だけのページで止まる', async () => {
		const site = fakeSite({
			[`${LIST}?page=1`]: page(['901', '902'], 100),
			[`${LIST}?page=2`]: page(['903', '801']),
			[`${LIST}?page=3`]: page(['802', '803']),
			[`${LIST}?page=4`]: page(['804']),
		})
		const r = await crawlList(site, LIST, quiet, { stopAtKnown: new Set(['801', '802', '803', '804']) })
		expect(r.found.map((f) => f.id)).toEqual(['901', '902', '903', '801', '802', '803'])
		expect(site.read).toHaveLength(3)
		expect(looksIncomplete(r)).toBe(false) // 途中で止めたのは意図どおり
	})
	it('最後まで読んで総数に届かなければ途中で切れたとみなす', async () => {
		const site = fakeSite({ [`${LIST}?page=1`]: page(['1'], 80) })
		expect(looksIncomplete(await crawlList(site, LIST, quiet))).toBe(true)
	})
})

describe('updateCatalog', () => {
	it('新着は今ある行より前に入り、既にある行は変えない', async () => {
		const rows = updateRow(mergeFound([], [{ id: '801', url: `${ORIGIN}/movie/k1` }], 'T', false).rows, '801', { status: 'downloaded' })
		const site = fakeSite({ [`${LIST}?page=1`]: page(['901', '801'], 2) })
		const up = await updateCatalog(site, cfg, quiet, rows, false)
		expect(up.added.map((r) => r.id)).toEqual(['901'])
		const order = [...up.rows].sort((a, b) => a.rank - b.rank).map((r) => [r.id, r.status])
		expect(order).toEqual([['901', 'pending'], ['801', 'downloaded']])
	})
})

describe('markExcluded', () => {
	const menu = '<a href="/movie/list?m_category_id=55">アニメ</a><a href="/movie/list?m_category_id=70">リマスター</a>'
	const base = mergeFound([], ['1', '2', '3'].map((id) => ({ id, url: `${ORIGIN}/movie/${id}` })), 'T', false).rows
	it('カテゴリーの一覧に出た未取得の行だけを対象外にし、取得済みは触らない', async () => {
		const rows = updateRow(base, '3', { status: 'downloaded' })
		const site = fakeSite({
			[LIST]: menu,
			[`${LIST}?m_category_id=55&page=1`]: page(['1', '3']),
		})
		const r = await markExcluded(site, cfg, quiet, rows)
		expect(r.rows.map((x) => [x.id, x.status, x.reason])).toEqual([
			['1', 'skipped', 'カテゴリー:アニメ'], ['2', 'pending', ''], ['3', 'downloaded', ''],
		])
		expect(r.changed.map((x) => x.id)).toEqual(['1'])
	})
	it('一覧を読めなくても例外にせず、行を変えない', async () => {
		const site: ListSource = { origin: ORIGIN, getHtml: async () => { throw new Error('HTTP 503') } }
		const r = await markExcluded(site, cfg, quiet, base)
		expect(r.rows).toEqual(base)
		expect(r.changed).toEqual([])
	})
})

describe('releaseCategories', () => {
	const base = mergeFound([], ['1', '2', '3', '4'].map((id) => ({ id, url: `${ORIGIN}/movie/${id}` })), 'T', false).rows
	it('除外をやめたカテゴリーの行だけを未取得に戻す', () => {
		let rows = updateRow(base, '1', { status: 'skipped', reason: 'カテゴリー:リマスター' })
		rows = updateRow(rows, '2', { status: 'skipped', reason: 'カテゴリー:アニメ' })
		rows = updateRow(rows, '3', { status: 'skipped', reason: '解像度が低い (640x480)' })
		rows = updateRow(rows, '4', { status: 'skipped', reason: 'カテゴリー:アニメ/リマスター' })
		const r = releaseCategories(rows, ['アニメ'], 'NOW')
		expect(r.rows.map((x) => [x.id, x.status])).toEqual([['1', 'pending'], ['2', 'skipped'], ['3', 'skipped'], ['4', 'skipped']])
		expect(r.changed.map((x) => x.id)).toEqual(['1'])
	})
})
