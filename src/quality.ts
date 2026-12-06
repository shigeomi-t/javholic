import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Page } from 'playwright-core'
import type { Site } from './site.js'

/**
 * 品質の判定に撮る位置 (動画の長さに対する割合)。冒頭のロゴ・末尾のクレジットを避け、全体に散らす。
 * 同じ場面から何枚も取るより別の場面から取るほうが当たる (2026-12-05 の検証、44 本)。
 */
export const QUALITY_POSITIONS = [0.15, 0.3, 0.45, 0.55, 0.7, 0.85] as const

/** 点数がこれ以上なら「品質が低い (古い映像の質感)」(判断済みの 44 本で決めた値。新しいデータで見直す)。 */
export function isLowQuality(score: number, threshold: number): boolean {
	return score >= threshold
}

const READY_TIMEOUT_MS = 180_000
const SCORE_TIMEOUT_MS = 120_000

type Pending = { resolve: (v: number) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

/** CLIP の常駐プロセス (`quality/clip_scorer.py`) と 1 行 1 JSON でやり取りする。要求は 1 つずつ。 */
export class QualityScorer {
	private readonly pending = new Map<string, Pending>()
	private ready: Promise<void>

	/** 判定のプロセスのエラー出力の最後 (落ちたときの理由をログに残すため)。 */
	private stderrTail = ''

	private constructor(private readonly proc: ChildProcessWithoutNullStreams) {
		proc.stderr.on('data', (d: Buffer) => {
			this.stderrTail = (this.stderrTail + d.toString('utf8')).slice(-600)
		})
		const rl = createInterface({ input: proc.stdout })
		this.ready = new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('品質の判定の準備が時間内に終わりませんでした')), READY_TIMEOUT_MS)
			rl.on('line', (line) => {
				let msg: { ready?: boolean; id?: string; score?: number; error?: string }
				try {
					msg = JSON.parse(line)
				} catch {
					return // ライブラリの出力などは読み捨てる
				}
				if (msg.ready) {
					clearTimeout(timer)
					resolve()
					return
				}
				const p = msg.id ? this.pending.get(msg.id) : undefined
				if (!p || !msg.id) return
				this.pending.delete(msg.id)
				clearTimeout(p.timer)
				if (typeof msg.score === 'number') p.resolve(msg.score)
				else p.reject(new Error(`品質の判定に失敗しました: ${msg.error ?? '不明'}`))
			})
			proc.on('exit', (code) => {
				clearTimeout(timer)
				const err = new Error(`品質の判定のプロセスが終了しました (code ${code}): ${this.stderrTail.trim().split(/\r?\n/).slice(-3).join(' / ')}`)
				reject(err)
				for (const p of this.pending.values()) p.reject(err)
				this.pending.clear()
			})
		})
	}

	static start(pythonExe: string, script: string): QualityScorer {
		const proc = spawn(pythonExe, ['-I', script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
		const scorer = new QualityScorer(proc)
		// 待つ人がいない間に落ちても、プロセスごと黙って終わらない (score() を呼んだときに理由が出る)
		scorer.ready.catch(() => undefined)
		return scorer
	}

	async score(id: string, images: readonly string[]): Promise<number> {
		await this.ready
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id)
				reject(new Error('品質の判定が時間内に終わりませんでした'))
			}, SCORE_TIMEOUT_MS)
			this.pending.set(id, { resolve, reject, timer })
			this.proc.stdin.write(JSON.stringify({ id, images }) + '\n')
		})
	}

	close(): void {
		this.proc.stdin.end()
		this.proc.kill()
	}
}

/** 会員のプレイヤーで散らした位置の静止画を撮り、点数を出す。静止画は判定の後に消す。 */
export async function judgeQuality(site: Site, scorer: QualityScorer, id: string, url: string, tmpRoot: string, page?: Page): Promise<number> {
	const dir = join(tmpRoot, id)
	mkdirSync(dir, { recursive: true })
	try {
		const shots = await site.captureFrames(url, QUALITY_POSITIONS, ...(page ? [page] : []))
		const files = shots.map((s, i) => {
			const f = join(dir, `${i}.png`)
			writeFileSync(f, s.png)
			return f
		})
		return await scorer.score(id, files)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}
