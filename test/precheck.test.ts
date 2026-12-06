import { describe, expect, it } from 'vitest'
import { applyScore, precheckTargets } from '../src/precheck.js'
import { isLowQuality, QUALITY_POSITIONS } from '../src/quality.js'
import { mergeFound, updateRow } from '../src/catalog.js'

const base = mergeFound([], ['1', '2', '3', '4'].map((id) => ({ id, url: `https://x/movie/${id}` })), 'T', false).rows

describe('isLowQuality', () => {
	it('しきい値ちょうどは低い側、下回れば問題なし', () => {
		expect(isLowQuality(-0.01, -0.01)).toBe(true)
		expect(isLowQuality(0.02, -0.01)).toBe(true)
		expect(isLowQuality(-0.0101, -0.01)).toBe(false)
	})
})

describe('QUALITY_POSITIONS', () => {
	it('冒頭と末尾を避けて全体に散らした 6 か所', () => {
		expect(QUALITY_POSITIONS).toHaveLength(6)
		expect(Math.min(...QUALITY_POSITIONS)).toBeGreaterThan(0.1)
		expect(Math.max(...QUALITY_POSITIONS)).toBeLessThan(0.9)
	})
})

describe('precheckTargets', () => {
	it('指定が無ければ、未取得で点数の無い行を一覧の順に', () => {
		let rows = updateRow(base, '1', { status: 'downloaded' })
		rows = updateRow(rows, '2', { qualityScore: -0.02 })
		rows = updateRow(rows, '3', { status: 'skipped' })
		expect(precheckTargets(rows, { skipLow: true }).map((r) => r.id)).toEqual(['4'])
	})
	it('id の指定はその順で状態によらず、上限で切る', () => {
		const rows = updateRow(base, '3', { status: 'downloaded', qualityScore: 0.1 })
		expect(precheckTargets(rows, { ids: ['3', '9', '1'], skipLow: false }).map((r) => r.id)).toEqual(['3', '1'])
		expect(precheckTargets(rows, { limit: 2, skipLow: true }).map((r) => r.id)).toEqual(['1', '2'])
	})
})

describe('applyScore', () => {
	const row = base[0]!
	it('低ければ対象外にして理由と点数を残す', () => {
		const r = applyScore(row, 0.02, -0.01, true, 'NOW')
		expect(r).toMatchObject({ status: 'skipped', qualityScore: 0.02, updatedAt: 'NOW' })
		expect(r.reason).toContain('品質が低い')
	})
	it('点数だけのモード・問題なし・取得済みは状態を変えない', () => {
		expect(applyScore(row, 0.02, -0.01, false, 'NOW')).toMatchObject({ status: 'pending', qualityScore: 0.02 })
		expect(applyScore(row, -0.05, -0.01, true, 'NOW')).toMatchObject({ status: 'pending', qualityScore: -0.05 })
		const dl = { ...row, status: 'downloaded' as const }
		expect(applyScore(dl, 0.02, -0.01, true, 'NOW').status).toBe('downloaded')
	})
})
