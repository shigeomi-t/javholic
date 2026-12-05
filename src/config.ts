import 'dotenv/config'
import { join } from 'node:path'

/** 1 日のダウンロード量の上限 (サイトのプランは 5GB/日。控えめに 10 進の 5 GB)。 */
const DEFAULT_DAILY_LIMIT_BYTES = 5_000_000_000
/** 一覧・動画ページを読む間隔 (ミリ秒)。人が操作する程度に抑える。 */
const DEFAULT_REQUEST_INTERVAL_MS = 1500
/** 1 本のダウンロードの待ちの上限 (ミリ秒)。 */
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 3 * 60 * 60 * 1000
/** 失敗した動画を試し直す回数の上限。 */
const DEFAULT_MAX_ATTEMPTS = 3
/** 縦も横もこの値未満の動画は対象外 (480x360 など。640x480 は取る)。 */
const DEFAULT_MIN_SIDE = 640

export type Config = {
	email: string
	password: string
	topUrl: string
	listUrl: string
	projectDir: string
	videosDir: string
	csvPath: string
	profileDir: string
	downloadingDir: string
	logsDir: string
	lockPath: string
	dailyLimitBytes: number
	requestIntervalMs: number
	downloadTimeoutMs: number
	maxAttempts: number
	minSide: number
	excludedCategories: readonly string[]
	headless: boolean
}

function required(env: NodeJS.ProcessEnv, key: string): string {
	const v = env[key]?.trim()
	if (!v) throw new Error(`.env に ${key} がありません`)
	return v
}

function positiveInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
	const raw = env[key]?.trim()
	if (!raw) return fallback
	const n = Number(raw)
	if (!Number.isFinite(n) || n <= 0) throw new Error(`${key} は正の数で指定してください: ${raw}`)
	return Math.floor(n)
}

/** env からの設定を検証して組み立てる (純関数。テストは env を渡す)。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	const projectDir = required(env, 'JAVHOLIC_PATH_TO_SAVE_PROJECT')
	return {
		email: required(env, 'JAVHOLIC_EMAIL'),
		password: required(env, 'JAVHOLIC_PASSWORD'),
		topUrl: required(env, 'JAVHOLIC_TOP_URL'),
		listUrl: required(env, 'JAVHOLIC_LIST_URL'),
		projectDir,
		videosDir: required(env, 'JAVHOLIC_PATH_TO_SAVE_VIDEOS'),
		csvPath: join(projectDir, 'movies.csv'),
		// ブラウザのプロファイルは細かい書き込み (キャッシュ) が多いので SSD に置く。保存先の HDD (SMR) に置くと応答が止まり、USB ごと外れた (2026-12-05)
		profileDir: env.JAVHOLIC_PROFILE_DIR?.trim() || join(env.LOCALAPPDATA ?? projectDir, 'javholic', 'browser-profile'),
		downloadingDir: join(projectDir, '.downloading'),
		logsDir: join(projectDir, 'logs'),
		lockPath: join(projectDir, '.run.lock'),
		dailyLimitBytes: positiveInt(env, 'JAVHOLIC_DAILY_LIMIT_BYTES', DEFAULT_DAILY_LIMIT_BYTES),
		requestIntervalMs: positiveInt(env, 'JAVHOLIC_REQUEST_INTERVAL_MS', DEFAULT_REQUEST_INTERVAL_MS),
		downloadTimeoutMs: positiveInt(env, 'JAVHOLIC_DOWNLOAD_TIMEOUT_MS', DEFAULT_DOWNLOAD_TIMEOUT_MS),
		maxAttempts: positiveInt(env, 'JAVHOLIC_MAX_ATTEMPTS', DEFAULT_MAX_ATTEMPTS),
		minSide: positiveInt(env, 'JAVHOLIC_MIN_SIDE', DEFAULT_MIN_SIDE),
		excludedCategories: ['アニメ', 'リマスター'],
		headless: env.JAVHOLIC_HEADED !== '1',
	}
}
