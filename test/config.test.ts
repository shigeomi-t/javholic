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
	it('既定値: 歯止め 20 GB・ヘッドレス・アニメとリマスターを除く・縦横とも 640 未満は対象外', () => {
		const c = loadConfig(ENV)
		expect(c.dailyLimitBytes).toBe(20_000_000_000)
		expect(c.headless).toBe(true)
		expect(c.excludedCategories).toEqual(['アニメ', 'リマスター'])
		expect(c.minSide).toBe(640)
		expect(c.csvPath.endsWith('movies.csv')).toBe(true)
	})
	it('ブラウザのプロファイルは SSD (LOCALAPPDATA) に置き、コマンドの種類ごとに分ける', () => {
		const c = loadConfig({ ...ENV, LOCALAPPDATA: 'C:\\L' })
		expect(c.profileDir('download')).toBe('C:\\L\\javholic\\browser-profile')
		expect(c.profileDir('precheck')).toBe('C:\\L\\javholic\\browser-profile-precheck')
		expect(loadConfig({ ...ENV, JAVHOLIC_PROFILE_DIR: 'D:\\p' }).profileDir('review')).toBe('D:\\p-review')
	})
	it('ロックはコマンドの種類ごと (種類が違えば同時に動ける)、DB は既定で D: に置く', () => {
		const c = loadConfig(ENV)
		expect(c.lockPath('download')).toBe('G:\\javholic\\.run.lock')
		expect(c.lockPath('precheck')).toBe('G:\\javholic\\.precheck.lock')
		expect(c.dbPath).toBe('D:\\javholic\\movies.db')
		expect(loadConfig({ ...ENV, JAVHOLIC_DB_PATH: 'E:\\x.db' }).dbPath).toBe('E:\\x.db')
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
