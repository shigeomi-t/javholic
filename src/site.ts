import { chromium, type BrowserContext, type Download, type Page } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import type { Config, JobKind } from './config.js'
import { parseMoviePage, type MoviePage } from './parse.js'
import { captureFrames, recordClips, type Clip, type Shot } from './player.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const LOGIN_PATH = '/contents/member/login?url='
const NAV_TIMEOUT_MS = 60_000
/** ダウンロードが始まらなかったときに押し直すまでの待ち。 */
const RETRY_WAIT_MS = 30_000

/** サイトの上限などでダウンロードが始まらなかった (その日はもう取らない)。 */
export class DownloadRefused extends Error {}

/** ログイン済みのプロファイルを持つブラウザ。読み込みは間隔を空けて 1 つずつ。 */
export class Site {
	private lastRequest = 0
	private constructor(
		private readonly ctx: BrowserContext,
		private readonly page: Page,
		private readonly cfg: Config,
	) {}

	static async open(cfg: Config, kind: JobKind = 'download'): Promise<Site> {
		const profileDir = cfg.profileDir(kind)
		mkdirSync(profileDir, { recursive: true })
		mkdirSync(cfg.downloadingDir, { recursive: true })
		const ctx = await chromium.launchPersistentContext(profileDir, {
			channel: 'chrome',
			headless: cfg.headless,
			acceptDownloads: true,
			downloadsPath: cfg.downloadingDir,
		})
		ctx.setDefaultNavigationTimeout(NAV_TIMEOUT_MS)
		const page = ctx.pages()[0] ?? (await ctx.newPage())
		return new Site(ctx, page, cfg)
	}

	get origin(): string {
		return new URL(this.cfg.topUrl).origin
	}

	private async pace(): Promise<void> {
		const wait = this.lastRequest + this.cfg.requestIntervalMs - Date.now()
		if (wait > 0) await sleep(wait)
		this.lastRequest = Date.now()
	}

	/** HTML を取る (ブラウザのクッキーで)。 */
	async getHtml(url: string): Promise<string> {
		await this.pace()
		const res = await this.ctx.request.get(url, { timeout: NAV_TIMEOUT_MS })
		if (!res.ok()) throw new Error(`HTTP ${res.status()} ${url}`)
		return res.text()
	}

	async getMovie(url: string): Promise<MoviePage> {
		return parseMoviePage(await this.getHtml(url))
	}

	/**
	 * 会員として見えていなければサインインする。
	 * 1. ブラウザで動画のページを開く (期限の切れかけたサインインは、ページを開いたときに更新される)
	 * 2. まだ会員でなければサインインの画面へ。サインイン済みならその画面はすぐ動画のページへ戻すので、
	 *    入力欄が出たときだけ D2Pass のフォームに入れる。
	 */
	async ensureLoggedIn(probeMovieUrl: string): Promise<void> {
		if (!(await this.getMovie(probeMovieUrl)).isGuest) return
		await this.pace()
		await this.page.goto(probeMovieUrl, { waitUntil: 'domcontentloaded' })
		if (!(await this.getMovie(probeMovieUrl)).isGuest) return
		const path = new URL(probeMovieUrl).pathname
		await this.pace()
		await this.page.goto(this.origin + LOGIN_PATH + encodeURIComponent(path))
		const host = new URL(this.origin).hostname
		const form = await Promise.race([
			this.page.waitForSelector('#username', { timeout: NAV_TIMEOUT_MS }).then(() => true),
			this.page.waitForURL((u) => u.hostname === host && !u.pathname.includes('/login'), { timeout: NAV_TIMEOUT_MS }).then(() => false),
		]).catch(() => true)
		if (!form) {
			if (!(await this.getMovie(probeMovieUrl)).isGuest) return
			throw new Error('サインインの画面が出ないのに会員として見えません (会員の状態を確かめてください)')
		}
		await this.page.fill('#username', this.cfg.email)
		await this.page.fill('#passwd', this.cfg.password)
		await this.page.click('input[name=login_btn]')
		// サインインの画面 (D2Pass、別のホスト) からサイトの動画ページへ戻るのを待つ
		await this.page.waitForURL((u) => u.hostname === host && !u.pathname.includes('/login'), { timeout: NAV_TIMEOUT_MS })
		if ((await this.getMovie(probeMovieUrl)).isGuest) {
			throw new Error('サインインできませんでした (メールアドレス・パスワード・会員の状態を確かめてください)')
		}
	}

	/** ファイルの大きさと種類を問い合わせる (ダウンロードの履歴には数えられない)。 */
	async head(url: string): Promise<{ bytes: number | undefined; contentType: string; status: number }> {
		await this.pace()
		const res = await this.ctx.request.head(url, { timeout: NAV_TIMEOUT_MS })
		const len = Number(res.headers()['content-length'])
		return { bytes: Number.isFinite(len) && len > 0 ? len : undefined, contentType: res.headers()['content-type'] ?? '', status: res.status() }
	}

	/**
	 * 動画ページの左端のダウンロードのボタンを押し、終わるまで待って一時ファイルのパスを返す。
	 * ボタンを押すことでサイトのダウンロードの履歴 (1 日の上限) にも数えられる。
	 */
	async download(movieUrl: string, href: string): Promise<{ tempPath: string; suggested: string }> {
		await this.pace()
		await this.page.goto(movieUrl, { waitUntil: 'domcontentloaded' })
		const button = this.page.locator('#download a.download-btn').first()
		if ((await button.getAttribute('href')) !== href) throw new Error('ページのボタンのリンクが一覧で見たものと違います')
		const dl = (await this.clickForDownload(button)) ?? (await this.retryClick(movieUrl))
		if (!dl) throw new DownloadRefused('ボタンを 2 回押してもダウンロードが始まりませんでした (1 日の上限の可能性)')
		let timer: NodeJS.Timeout | undefined
		const timeout = new Promise<null>((r) => (timer = setTimeout(() => r(null), this.cfg.downloadTimeoutMs)))
		const path = await Promise.race([dl.path(), timeout]).finally(() => clearTimeout(timer))
		if (!path) {
			await dl.cancel()
			throw new Error(`ダウンロードが ${Math.round(this.cfg.downloadTimeoutMs / 60000)} 分で終わりませんでした`)
		}
		const failure = await dl.failure()
		if (failure) throw new Error(`ダウンロードに失敗しました: ${failure}`)
		return { tempPath: path, suggested: dl.suggestedFilename() }
	}

	/**
	 * 本編を会員のプレイヤーで再生し、位置 (0〜1) ごとに 1 枚ずつ撮る (`player.ts`)。
	 * page を渡せばそのタブで撮る (並列の判定。サインインは同じブラウザなので共有)。
	 */
	async captureFrames(movieUrl: string, positions: readonly number[], page: Page = this.page): Promise<Shot[]> {
		await this.pace()
		return captureFrames(page, movieUrl, positions)
	}

	/** 並列の判定のための新しいタブ。 */
	async newPage(): Promise<Page> {
		return this.ctx.newPage()
	}

	/** 本編を会員のプレイヤーで再生し、位置ごとに seconds 秒ずつ録る (`player.ts`)。 */
	async recordClips(movieUrl: string, positions: readonly number[], seconds: number): Promise<Clip[]> {
		await this.pace()
		return recordClips(this.page, movieUrl, positions, seconds)
	}

	private async clickForDownload(button: ReturnType<Page['locator']>): Promise<Download | null> {
		const started = this.page.waitForEvent('download', { timeout: NAV_TIMEOUT_MS }).catch(() => null)
		await button.click()
		return started
	}

	/** 回線の遅れのこともあるので、ページを読み直してもう 1 回だけ押す。 */
	private async retryClick(movieUrl: string): Promise<Download | null> {
		await sleep(RETRY_WAIT_MS)
		await this.pace()
		await this.page.goto(movieUrl, { waitUntil: 'domcontentloaded' })
		return this.clickForDownload(this.page.locator('#download a.download-btn').first())
	}

	async close(): Promise<void> {
		await this.ctx.close()
	}
}
