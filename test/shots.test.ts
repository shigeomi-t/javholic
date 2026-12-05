import { describe, expect, it } from 'vitest'
import { pickForReview, reviewHtml } from '../src/shots.js'
import { mergeFound, updateRow } from '../src/catalog.js'

const rows = updateRow(
	mergeFound([], ['1', '2', '3', '4', '5'].map((id) => ({ id, url: `https://x/movie/${id}` })), 'T', false).rows,
	'2',
	{ status: 'skipped', reason: 'カテゴリー:アニメ' },
)
/** 決まった順に値を返す乱数 (テスト用)。 */
const seq = (...v: number[]) => () => v.shift() ?? 0

describe('pickForReview', () => {
	it('指定の id を先に、残りは対象外を除いて重ならずに選ぶ', () => {
		const got = pickForReview(rows, 2, ['5'], seq(0, 0, 0.99))
		expect(got.map((r) => r.id)).toEqual(['5', '1', '4'])
	})
	it('候補より多く頼んでも候補の数で止まる', () => {
		expect(pickForReview(rows, 99, [], Math.random)).toHaveLength(4)
	})
	it('指定の id は対象外でも入れる (手本として使う)', () => {
		expect(pickForReview(rows, 0, ['2'], Math.random).map((r) => r.id)).toEqual(['2'])
	})
})

describe('reviewHtml', () => {
	it('題名などを HTML として解釈させない', () => {
		const html = reviewHtml([{ id: '1', url: 'https://x/movie/1', title: '<script>x</script>', label: '', shots: [] }], 't')
		expect(html).toContain('&lt;script&gt;x&lt;/script&gt;')
		expect(html).not.toContain('<script>x</script>')
	})
	it('動画ごとに 悪い / 問題なし を選ぶ欄がある', () => {
		const html = reviewHtml([
			{ id: '1', url: 'u', title: 'a', label: '', shots: [{ file: 'img/1_20.png', position: 0.2, width: 720, height: 540, quality: '480p' }] },
			{ id: '2', url: 'u', title: 'b', label: '', shots: [], error: '撮れません' },
		], 't')
		expect(html.match(/value="bad"/g)).toHaveLength(2)
		expect(html).toContain('img/1_20.png')
		expect(html).toContain('撮れませんでした')
	})
})

describe('convertReviewDirToMp4', () => {
	it('webm を mp4 にし、元の webm を消して、ページと items.json の参照を .mp4 に直す', async () => {
		const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } = await import('node:fs')
		const { tmpdir } = await import('node:os')
		const { join } = await import('node:path')
		const { execFileSync } = await import('node:child_process')
		const { convertReviewDirToMp4 } = await import('../src/media.js')
		const dir = mkdtempSync(join(tmpdir(), 'jh-mp4-'))
		mkdirSync(join(dir, 'clips'))
		// 1 秒の小さな webm を作る (ffmpeg の試験用の映像)
		execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1', '-c:v', 'libvpx-vp9', join(dir, 'clips', '1_20.webm')])
		writeFileSync(join(dir, 'index.html'), '<video src="clips/1_20.webm"></video>')
		writeFileSync(join(dir, 'items.json'), '[{"file":"clips/1_20.webm"}]')
		expect(convertReviewDirToMp4(dir)).toBe(1)
		expect(existsSync(join(dir, 'clips', '1_20.mp4'))).toBe(true)
		expect(existsSync(join(dir, 'clips', '1_20.webm'))).toBe(false)
		expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('clips/1_20.mp4')
		expect(readFileSync(join(dir, 'items.json'), 'utf8')).toContain('clips/1_20.mp4')
		const codec = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', join(dir, 'clips', '1_20.mp4')]).toString().trim()
		expect(codec).toBe('h264')
	}, 60_000)
})
