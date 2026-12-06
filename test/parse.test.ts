import { describe, expect, it } from 'vitest'
import { excludedBy, isLowResolution, parseCategoryIds, parseListPage, parseMoviePage, parseResolution, parseTotalCount } from '../src/parse.js'

// サイトの HTML の形を写した最小の例 (2026-12-05 に確かめた形)
const LIST = `
<li class="drop-down"><a href="/movie/list?m_category_id=55">アニメ</a></li>
<li><a href="/movie/list?m_category_id=70">リマスター</a></li>
<h1>全ての動画一覧（14,297件）</h1>
<a href="/movie/100030"><img></a><a href="/movie/100030">題名</a>
<a href="/movie/10060">別</a>
<a href="https://jp.javholic.com/movie/20160">絶対 URL</a>
<a href="https://jp.javholic.com/movie/list?page=2" class="svg-holder next"></a>`

const MEMBER_MOVIE = `
<div id="download" class="right">
  <a href="https://dl01.javholic.com/contents/member/10/100443/100443-sd.mp4" class="button download-btn " data-id="2"><svg><use xlink:href="#icon-download"></use></svg> <span>ダウンロード</span> <span>720 x 540 / 低</span></a>
  <a href="https://dl01.javholic.com/contents/member/10/100443/100443-sd-low.mp4" class="button download-btn " data-id="2"><svg></svg> <span>ダウンロード</span> <span>720 x 540 / 低</span></a>
</div><!-- download -->
<div id="movie-data">
  <h1>Duty　1 &amp; 2</h1> <span class="movie-info"></span>
  <span id="movieStyles">
  <b>カテゴリー:</b>
  <ul><li><a href="/movie/list?m_category_id=2">中出し</a></li><li><a href="/movie/list?m_category_id=70">リマスター</a></li></ul>
  </span>`

const GUEST_MOVIE = `
<div id="download" class="right">
  <a  class="button download-btn  unable " data-id="2"><svg></svg> <span>ダウンロード</span> <span>720 x 540 / 低</span></a>
</div><!-- download -->
<div id="movie-data"><h1>題</h1><span id="movieStyles"><ul></ul></span>`

describe('parseListPage', () => {
	it('相対・絶対のリンクから出てくる順に重複なく id を取る', () => {
		const got = parseListPage(LIST, 'https://jp.javholic.com')
		expect(got.map((f) => f.id)).toEqual(['100030', '10060', '20160'])
		expect(got[0]!.url).toBe('https://jp.javholic.com/movie/100030')
	})
	it('一覧のリンク (movie/list) は拾わない', () => {
		expect(parseListPage('<a href="/movie/list?page=3">x</a>', 'https://x')).toEqual([])
	})
})

describe('parseTotalCount', () => {
	it('カンマ区切りの件数を読む', () => expect(parseTotalCount(LIST)).toBe(14297))
	it('見出しが無ければ undefined', () => expect(parseTotalCount('<h1>x</h1>')).toBeUndefined())
})

describe('parseCategoryIds', () => {
	it('名前から id を引ける', () => {
		const m = parseCategoryIds(LIST)
		expect(m.get('アニメ')).toBe('55')
		expect(m.get('リマスター')).toBe('70')
	})
})

describe('parseMoviePage', () => {
	it('会員のページ: 左から順のリンク・題名・カテゴリー', () => {
		const p = parseMoviePage(MEMBER_MOVIE)
		expect(p.isGuest).toBe(false)
		expect(p.title).toBe('Duty　1 & 2')
		expect(p.categories).toEqual(['中出し', 'リマスター'])
		expect(p.downloads.map((d) => d.href)).toEqual([
			'https://dl01.javholic.com/contents/member/10/100443/100443-sd.mp4',
			'https://dl01.javholic.com/contents/member/10/100443/100443-sd-low.mp4',
		])
		expect(p.downloads[0]!.label).toBe('ダウンロード 720 x 540 / 低')
	})
	it('会員でないページ: リンクは無く isGuest', () => {
		const p = parseMoviePage(GUEST_MOVIE)
		expect(p.isGuest).toBe(true)
		expect(p.downloads).toEqual([])
	})
})

describe('excludedBy', () => {
	it('アニメ・リマスターに当たるものだけを返す', () => {
		expect(excludedBy(['中出し', 'リマスター'], ['アニメ', 'リマスター'])).toEqual(['リマスター'])
		expect(excludedBy(['中出し'], ['アニメ', 'リマスター'])).toEqual([])
	})
})

describe('parseResolution / isLowResolution', () => {
	it('ボタンの表記から幅と高さを読む (品質の語の有無によらない)', () => {
		expect(parseResolution('ダウンロード 720 x 540 / 低')).toEqual({ width: 720, height: 540 })
		expect(parseResolution('ダウンロード 1620 x 1080 / AIリマスター')).toEqual({ width: 1620, height: 1080 })
		expect(parseResolution('ダウンロード 720 x 480')).toEqual({ width: 720, height: 480 })
		expect(parseResolution('ダウンロード')).toBeUndefined()
	})
	it('縦も横も 640 未満なら対象外、どちらかが 640 以上なら取る (640 ちょうどは取る)、表記なしは取る', () => {
		expect(isLowResolution({ width: 480, height: 360 }, 640)).toBe(true)
		expect(isLowResolution({ width: 639, height: 639 }, 640)).toBe(true)
		expect(isLowResolution({ width: 640, height: 480 }, 640)).toBe(false)
		expect(isLowResolution({ width: 640, height: 400 }, 640)).toBe(false)
		expect(isLowResolution({ width: 480, height: 640 }, 640)).toBe(false)
		expect(isLowResolution({ width: 360, height: 720 }, 640)).toBe(false)
		expect(isLowResolution({ width: 720, height: 404 }, 640)).toBe(false)
		expect(isLowResolution(undefined, 640)).toBe(false)
	})
})

describe('1 日の転送量に達したページ', () => {
	const QUOTA = `<a href="/logout">ログアウト</a>
<div id="download" class="right">
  <a  class="button download-btn  unable " data-id="2"><svg></svg> <span>ダウンロード</span> <span>720 x 540 / 低</span></a>
</div><!-- download -->
<p>お客様のダウンロードが一日の転送量に達したため、大変申し訳ございませんが、日本時間の午前5時まではダウンロードができません。</p>
<div id="movie-data"><h1>題</h1><span id="movieStyles"><ul></ul></span>`
	it('ボタンが押せなくても会員でない扱いにせず、転送量に達したと読む', () => {
		const p = parseMoviePage(QUOTA)
		expect(p.quotaReached).toBe(true)
		expect(p.isGuest).toBe(false)
		expect(p.downloads).toEqual([])
	})
	it('ふだんのページでは quotaReached は false', () => {
		expect(parseMoviePage(MEMBER_MOVIE).quotaReached).toBe(false)
		expect(parseMoviePage(GUEST_MOVIE).quotaReached).toBe(false)
	})
})
