import type { Page } from 'playwright-core'

/**
 * ブラウザで動く関数 (page.evaluate) の中に名前付きの関数・矢印関数の定数を書かない (tsx が __name を差し込み、ブラウザで失敗する)。
 *
 * 会員の本編は JW Player (`video.jw-video`) で再生される。ページにはもう 1 つ、60 秒の公開サンプル (video.js) の
 * `video` もあるので、必ず JW Player 側を使う。画質は自動切り替え (Auto / 480p (= ダウンロードと同じ -sd.mp4) / 360p
 * (= -sd-low.mp4)) なので、Auto を除いた最初の段 (いちばん高い段) に固定してから撮る。
 */
export type Shot = { position: number; png: Buffer; width: number; height: number; quality: string }

const READY_TIMEOUT_MS = 30_000
const SEEK_TIMEOUT_MS = 30_000

/** JW Player を準備する: 消音で再生 → 長さが分かるまで待つ → いちばん高い段に固定 → 止める。長さ (秒) を返す。 */
async function preparePlayer(page: Page): Promise<number> {
	await page.waitForFunction(() => typeof (window as any).jwplayer === 'function' && (window as any).jwplayer().getState, undefined, { timeout: READY_TIMEOUT_MS })
	return page.evaluate(async (timeoutMs) => {
		const jw = (window as any).jwplayer()
		jw.setMute(true)
		jw.play()
		const until = Date.now() + timeoutMs
		while (Date.now() < until && !(jw.getDuration() > 0 && ((document.querySelector('video.jw-video') as HTMLVideoElement | null)?.readyState ?? 0) >= 2)) {
			await new Promise((r) => setTimeout(r, 100))
		}
		const levels: { label: string }[] = jw.getQualityLevels() ?? []
		let top = -1
		for (let i = 0; i < levels.length; i++) if (top < 0 && !/auto/i.test(levels[i]!.label)) top = i
		if (top >= 0) jw.setCurrentQuality(top)
		jw.pause()
		return Number(jw.getDuration()) || 0
	}, READY_TIMEOUT_MS)
}

/** 位置 (0〜1) へ移って、その画を映像の元の大きさで PNG (data URL) にする。 */
async function grab(page: Page, position: number, duration: number): Promise<{ dataUrl?: string; width: number; height: number; quality: string; error?: string }> {
	return page.evaluate(async ({ p, dur, timeoutMs }) => {
		const jw = (window as any).jwplayer()
		const v = document.querySelector('video.jw-video') as HTMLVideoElement | null
		if (!v) return { width: 0, height: 0, quality: '', error: '本編のプレイヤーが見つかりません' }
		const seeked = new Promise<void>((r) => {
			v.addEventListener('seeked', () => r(), { once: true })
			setTimeout(r, timeoutMs)
		})
		jw.seek(dur * p)
		await seeked
		// 固定した段の画が届くまで少し再生してから止める (シーク直後は前の段・前の画が残ることがある)
		jw.play()
		const until = Date.now() + timeoutMs
		const start = v.currentTime
		while (Date.now() < until && (v.readyState < 3 || v.currentTime < start + 0.5)) await new Promise((r) => setTimeout(r, 100))
		jw.pause()
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
		const quality = jw.getVisualQuality?.()?.level?.label ?? ''
		const c = document.createElement('canvas')
		c.width = v.videoWidth
		c.height = v.videoHeight
		try {
			c.getContext('2d')!.drawImage(v, 0, 0)
			return { dataUrl: c.toDataURL('image/png'), width: c.width, height: c.height, quality }
		} catch (e) {
			return { width: c.width, height: c.height, quality, error: String(e) }
		}
	}, { p: position, dur: duration, timeoutMs: SEEK_TIMEOUT_MS })
}

/** 本編を会員のプレイヤーで再生し、位置ごとに 1 枚ずつ撮る (ストリームそのものは保存しない)。 */
export async function captureFrames(page: Page, movieUrl: string, positions: readonly number[]): Promise<Shot[]> {
	await page.goto(movieUrl, { waitUntil: 'domcontentloaded' })
	const duration = await preparePlayer(page)
	if (duration <= 0) throw new Error('本編の長さが分かりません (再生できませんでした)')
	const shots: Shot[] = []
	for (const position of positions) {
		const g = await grab(page, position, duration)
		if (!g.dataUrl) throw new Error(`撮れませんでした (${Math.round(position * 100)}%): ${g.error ?? '不明'}`)
		shots.push({ position, png: Buffer.from(g.dataUrl.split(',')[1]!, 'base64'), width: g.width, height: g.height, quality: g.quality })
	}
	return shots
}
