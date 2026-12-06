import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.js'
import { mergeFound, updateRow } from '../src/catalog.js'

const rows = (...ids: string[]) => mergeFound([], ids.map((id) => ({ id, url: `https://x/movie/${id}` })), 'T', false).rows
const tmpDb = () => join(mkdtempSync(join(tmpdir(), 'jh-db-')), 'movies.db')

describe('Store', () => {
	it('insertNew は無い id だけを足し、ある行は変えない', () => {
		const s = Store.open(tmpDb())
		expect(s.insertNew(rows('1', '2'))).toBe(2)
		s.patch('1', { status: 'downloaded' })
		expect(s.insertNew(rows('1', '3'))).toBe(1)
		expect(s.get('1')?.status).toBe('downloaded')
		expect(s.all().map((r) => r.id)).toEqual(['1', '2', '3'].sort((a, b) => Number(a) - Number(b)))
		s.close()
	})
	it('patch は変えた項目だけを書き、ほかの項目は残す', () => {
		const s = Store.open(tmpDb())
		s.insertNew(rows('1'))
		s.patch('1', { qualityScore: -0.02 })
		s.patch('1', { title: '題' })
		expect(s.get('1')).toMatchObject({ qualityScore: -0.02, title: '題', status: 'pending' })
		s.close()
	})
	it('状態の条件を付けた patch は、別のプロセスが先に状態を変えていたら何もしない', () => {
		const path = tmpDb()
		const a = Store.open(path)
		const b = Store.open(path) // 別のプロセスの代わり (同じ DB を別の接続で開く)
		a.insertNew(rows('1'))
		b.patch('1', { status: 'downloaded', file: '1-sd.mp4' }) // ダウンロードが先に取った
		expect(a.patch('1', { status: 'skipped', reason: '品質が低い' }, ['pending'])).toBe(false)
		expect(a.get('1')).toMatchObject({ status: 'downloaded', file: '1-sd.mp4', reason: '' })
		a.close()
		b.close()
	})
	it('全項目 (点数の null を含む) が往復で変わらない', () => {
		const s = Store.open(tmpDb())
		const r = updateRow(rows('7'), '7', { title: 'a,"b"', bytes: 123, durationMin: 2.5, attempts: 1, downloadedAt: 'D' })[0]!
		s.insertNew([r])
		expect(s.get('7')).toEqual(r)
		expect(s.get('7')?.qualityScore).toBeNull()
		s.close()
	})
	it('replaceAll は入れ替え、transaction の中で失敗すれば何も書かない', () => {
		const s = Store.open(tmpDb())
		s.insertNew(rows('1', '2'))
		s.replaceAll(rows('9'))
		expect(s.all().map((r) => r.id)).toEqual(['9'])
		expect(() => s.transaction(() => {
			s.patch('9', { title: 'x' })
			throw new Error('失敗')
		})).toThrow('失敗')
		expect(s.get('9')?.title).toBe('')
		s.close()
	})
})
