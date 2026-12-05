import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'

const ENV = {
	JAVHOLIC_EMAIL: 'a@example.com',
	JAVHOLIC_PASSWORD: 'p',
	JAVHOLIC_TOP_URL: 'https://jp.javholic.com/',
	JAVHOLIC_LIST_URL: 'https://jp.javholic.com/movie/list',
	JAVHOLIC_PATH_TO_SAVE_PROJECT: 'G:\\javholic',
	JAVHOLIC_PATH_TO_SAVE_VIDEOS: 'G:\\javholic\\videos',
}

describe('loadConfig', () => {
	it('既定値: 上限 5 GB・ヘッドレス・アニメとリマスターを除く・縦横とも 640 未満は対象外', () => {
		const c = loadConfig(ENV)
		expect(c.dailyLimitBytes).toBe(5_000_000_000)
		expect(c.headless).toBe(true)
		expect(c.excludedCategories).toEqual(['アニメ', 'リマスター'])
		expect(c.minSide).toBe(640)
		expect(c.csvPath.endsWith('movies.csv')).toBe(true)
	})
	it('ブラウザのプロファイルは保存先 (HDD) ではなく LOCALAPPDATA (SSD) に置き、env で変えられる', () => {
		expect(loadConfig({ ...ENV, LOCALAPPDATA: 'C:\\L' }).profileDir).toBe('C:\\L\\javholic\\browser-profile')
		expect(loadConfig({ ...ENV, JAVHOLIC_PROFILE_DIR: 'D:\\p' }).profileDir).toBe('D:\\p')
	})
	it('必須の値が無ければ名前を挙げて止まる', () => {
		const { JAVHOLIC_PASSWORD: _, ...rest } = ENV
		expect(() => loadConfig(rest)).toThrow('JAVHOLIC_PASSWORD')
	})
	it('数値の設定が正の数でなければ止まる', () => {
		expect(() => loadConfig({ ...ENV, JAVHOLIC_DAILY_LIMIT_BYTES: '-1' })).toThrow('JAVHOLIC_DAILY_LIMIT_BYTES')
		expect(loadConfig({ ...ENV, JAVHOLIC_DAILY_LIMIT_BYTES: '1000' }).dailyLimitBytes).toBe(1000)
	})
})
