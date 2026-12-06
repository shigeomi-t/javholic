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
		// 裏のタブでは描画が間引かれて rAF が来ないことがあるので、上限を付けて待つ
		await Promise.race([
			new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
			new Promise((r) => setTimeout(r, 300)),
		])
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

/** container: ブラウザが mp4 で録れればそのまま mp4、録れなければ webm (呼び出し側で mp4 に変換する)。 */
export type Clip = { position: number; data: Buffer; container: 'mp4' | 'webm'; width: number; height: number; quality: string; seconds: number }

/** 録画の画質 (元の映像は約 1 Mbps なので、十分に高くして画質を落とさない)。 */
const CLIP_BITRATE = 8_000_000

/** 位置 (0〜1) へ移り、再生しながら seconds 秒を映像の元の大きさで録る (WebM / VP9、音声なし)。 */
async function recordAt(page: Page, position: number, duration: number, seconds: number): Promise<{ base64?: string; mime?: string; width: number; height: number; quality: string; error?: string }> {
	return page.evaluate(async ({ p, dur, sec, timeoutMs, bitrate }) => {
		const jw = (window as any).jwplayer()
		const v = document.querySelector('video.jw-video') as (HTMLVideoElement & { captureStream(): MediaStream }) | null
		if (!v) return { width: 0, height: 0, quality: '', error: '本編のプレイヤーが見つかりません' }
		const seeked = new Promise<void>((r) => {
			v.addEventListener('seeked', () => r(), { once: true })
			setTimeout(r, timeoutMs)
		})
		jw.seek(dur * p)
		await seeked
		// 途中で読み込み待ちにならないよう、先まで読み込めてから録り始める
		const until = Date.now() + timeoutMs
		while (Date.now() < until && v.readyState < 4) await new Promise((r) => setTimeout(r, 100))
		const tracks = v.captureStream().getVideoTracks()
		// mp4 (H.264) で録れればそれを使う。録れなければ webm (VP9) で録って、呼び出し側で mp4 に変換する
		let mime = 'video/webm'
		for (const m of ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9']) {
			if (mime === 'video/webm' && MediaRecorder.isTypeSupported(m)) mime = m
		}
		const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, videoBitsPerSecond: bitrate })
		const chunks: Blob[] = []
		rec.addEventListener('dataavailable', (e) => chunks.push(e.data))
		const stopped = new Promise<void>((r) => rec.addEventListener('stop', () => r(), { once: true }))
		rec.start(1000)
		jw.play()
		await new Promise((r) => setTimeout(r, sec * 1000))
		rec.stop()
		jw.pause()
		await stopped
		const buf = new Uint8Array(await new Blob(chunks, { type: mime }).arrayBuffer())
		let bin = ''
		for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
		const quality = jw.getVisualQuality?.()?.level?.label ?? ''
		return { base64: btoa(bin), mime, width: v.videoWidth, height: v.videoHeight, quality }
	}, { p: position, dur: duration, sec: seconds, timeoutMs: SEEK_TIMEOUT_MS, bitrate: CLIP_BITRATE })
}

/** 本編を会員のプレイヤーで再生し、位置ごとに seconds 秒ずつ録る (品質の判定用。判定が終われば消してよい)。 */
export async function recordClips(page: Page, movieUrl: string, positions: readonly number[], seconds: number): Promise<Clip[]> {
	await page.goto(movieUrl, { waitUntil: 'domcontentloaded' })
	const duration = await preparePlayer(page)
	if (duration <= 0) throw new Error('本編の長さが分かりません (再生できませんでした)')
	const clips: Clip[] = []
	for (const position of positions) {
		const r = await recordAt(page, position, duration, seconds)
		if (!r.base64) throw new Error(`録れませんでした (${Math.round(position * 100)}%): ${r.error ?? '不明'}`)
		const container = r.mime?.startsWith('video/mp4') ? 'mp4' : 'webm'
		clips.push({ position, data: Buffer.from(r.base64, 'base64'), container, width: r.width, height: r.height, quality: r.quality, seconds })
	}
	return clips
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
