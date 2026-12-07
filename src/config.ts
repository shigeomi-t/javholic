import 'dotenv/config'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 1 日のダウンロード量の歯止め (10 進の 20 GB)。ふだんはサイトがボタンを止めた時点 (上限の画面) で終えるので届かない。
 * サイトの仕組みが変わって止まらなくなったときに、取り続けないための安全弁。
 */
const DEFAULT_DAILY_LIMIT_BYTES = 20_000_000_000
/** 一覧・動画ページを読む間隔 (ミリ秒)。人が操作する程度に抑える。 */
const DEFAULT_REQUEST_INTERVAL_MS = 1500
/** 1 本のダウンロードの待ちの上限 (ミリ秒)。 */
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 3 * 60 * 60 * 1000
/** 失敗した動画を試し直す回数の上限。 */
const DEFAULT_MAX_ATTEMPTS = 3
/** 品質の点数がこれ以上なら対象外 (CLIP の古い映像の質感。判断済みの 44 本で決めた値)。 */
const DEFAULT_QUALITY_THRESHOLD = -0.01
/** 縦も横もこの値未満の動画は対象外 (480x360 など。640x480 は取る)。 */
const DEFAULT_MIN_SIDE = 640

/** コマンドの種類 (ロックとブラウザのプロファイルを分ける単位)。 */
export type JobKind = 'download' | 'precheck' | 'review'

/** DB の既定の置き場 (利用者の決定 2026-12-06: D: の SSD)。 */
const DEFAULT_DB_PATH = 'D:\\javholic\\movies.db'

export type Config = {
	email: string
	password: string
	topUrl: string
	listUrl: string
	projectDir: string
	videosDir: string
	/** 正本の DB (SQLite)。保存先の HDD ではなく SSD に置く。 */
	dbPath: string
	/** 閲覧用の CSV の写し (各コマンドの終わりに書き出す。書き換えても DB には反映されない)。 */
	csvPath: string
	/** ブラウザのプロファイル (コマンドの種類ごと。同じプロファイルは 2 つのプロセスで同時に開けない)。 */
	profileDir: (kind: JobKind) => string
	downloadingDir: string
	logsDir: string
	/** 二重起動の防止のロック (コマンドの種類ごと。種類が違えば同時に動ける)。 */
	lockPath: (kind: JobKind) => string
	dailyLimitBytes: number
	requestIntervalMs: number
	downloadTimeoutMs: number
	maxAttempts: number
	minSide: number
	qualityThreshold: number
	pythonExe: string
	qualityScript: string
	stillsDir: string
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

function finiteNumber(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
	const raw = env[key]?.trim()
	if (!raw) return fallback
	const n = Number(raw)
	if (!Number.isFinite(n)) throw new Error(`${key} は数で指定してください: ${raw}`)
	return n
}

/** env からの設定を検証して組み立てる (純関数。テストは env を渡す)。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	const projectDir = required(env, 'JAVHOLIC_PATH_TO_SAVE_PROJECT')
	const local = env.LOCALAPPDATA ?? projectDir
	return {
		email: required(env, 'JAVHOLIC_EMAIL'),
		password: required(env, 'JAVHOLIC_PASSWORD'),
		topUrl: required(env, 'JAVHOLIC_TOP_URL'),
		listUrl: required(env, 'JAVHOLIC_LIST_URL'),
		projectDir,
		videosDir: required(env, 'JAVHOLIC_PATH_TO_SAVE_VIDEOS'),
		dbPath: env.JAVHOLIC_DB_PATH?.trim() || DEFAULT_DB_PATH,
		csvPath: join(projectDir, 'movies.csv'),
		// ブラウザのプロファイルは細かい書き込み (キャッシュ) が多いので SSD に置く。保存先の HDD (SMR) に置くと応答が止まり、USB ごと外れた (2026-12-05)
		profileDir: (kind) => {
			const base = env.JAVHOLIC_PROFILE_DIR?.trim() || join(local, 'javholic', 'browser-profile')
			return kind === 'download' ? base : `${base}-${kind}`
		},
		downloadingDir: join(projectDir, '.downloading'),
		logsDir: join(projectDir, 'logs'),
		lockPath: (kind) => join(projectDir, kind === 'download' ? '.run.lock' : `.${kind}.lock`),
		dailyLimitBytes: positiveInt(env, 'JAVHOLIC_DAILY_LIMIT_BYTES', DEFAULT_DAILY_LIMIT_BYTES),
		requestIntervalMs: positiveInt(env, 'JAVHOLIC_REQUEST_INTERVAL_MS', DEFAULT_REQUEST_INTERVAL_MS),
		downloadTimeoutMs: positiveInt(env, 'JAVHOLIC_DOWNLOAD_TIMEOUT_MS', DEFAULT_DOWNLOAD_TIMEOUT_MS),
		maxAttempts: positiveInt(env, 'JAVHOLIC_MAX_ATTEMPTS', DEFAULT_MAX_ATTEMPTS),
		minSide: positiveInt(env, 'JAVHOLIC_MIN_SIDE', DEFAULT_MIN_SIDE),
		qualityThreshold: finiteNumber(env, 'JAVHOLIC_QUALITY_THRESHOLD', DEFAULT_QUALITY_THRESHOLD),
		pythonExe: env.JAVHOLIC_PYTHON?.trim() || join(local, 'javholic', 'clip-venv', 'Scripts', 'python.exe'),
		qualityScript: join(REPO_ROOT, 'quality', 'clip_scorer.py'),
		// 判定の静止画は SSD に置き、判定の後に消す (保存先の HDD に細かく書かない)
		stillsDir: join(local, 'javholic', 'stills'),
		excludedCategories: ['アニメ', 'リマスター'],
		headless: env.JAVHOLIC_HEADED !== '1',
	}
}
