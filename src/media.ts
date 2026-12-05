import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 変換の画質 (x264 の CRF。小さいほど高画質。12 は元の映像との違いが目で分からない程度)。 */
const MP4_CRF = '12'

/**
 * WebM を H.264 の mp4 に変換して、元の WebM を消す。音声は無い前提 (判定用の録画)。
 * Windows の標準のプレーヤーでも再生でき、ブラウザの判定用のページでも再生できる形 (yuv420p・faststart) にする。
 */
export function webmToMp4(src: string, dest: string): void {
	execFileSync('ffmpeg', [
		'-v', 'error', '-y', '-i', src,
		'-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', MP4_CRF, '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
		dest,
	], { stdio: ['ignore', 'ignore', 'pipe'] })
	if (!existsSync(dest)) throw new Error(`mp4 に変換できませんでした: ${src}`)
	rmSync(src, { force: true })
}

/** 判定用のフォルダの clips/*.webm を全部 mp4 にし、index.html と items.json の参照も .mp4 に直す。変換した本数を返す。 */
export function convertReviewDirToMp4(dir: string): number {
	const clipsDir = join(dir, 'clips')
	const webms = existsSync(clipsDir) ? readdirSync(clipsDir).filter((f) => f.endsWith('.webm')) : []
	for (const f of webms) webmToMp4(join(clipsDir, f), join(clipsDir, f.replace(/\.webm$/, '.mp4')))
	for (const name of ['index.html', 'items.json']) {
		const p = join(dir, name)
		if (existsSync(p)) writeFileSync(p, readFileSync(p, 'utf8').replace(/(clips\/[^"'\s]+)\.webm/g, '$1.mp4'), 'utf8')
	}
	return webms.length
}
