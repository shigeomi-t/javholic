import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { MovieRow, Status } from './catalog-columns.js'

/**
 * 動画の一覧と状態の正本 (SQLite、WAL)。事前チェックとダウンロードが別のプロセスで同時に書ける。
 * 書き込みは「変えた項目だけ」の UPDATE にし、状態を変える更新には前提の状態を条件に付ける
 * (別のプロセスがその間に変えた行を上書きしない)。置き場は SSD (保存先の SMR の HDD は細かい書き込みで止まる)。
 */

/** 列 (MovieRow のキー → SQL の列名)。 */
const COLUMNS: Record<keyof MovieRow, string> = {
	id: 'id',
	url: 'url',
	title: 'title',
	categories: 'categories',
	rank: 'rank',
	status: 'status',
	reason: 'reason',
	file: 'file',
	bytes: 'bytes',
	durationMin: 'duration_min',
	qualityScore: 'quality_score',
	attempts: 'attempts',
	lastError: 'last_error',
	discoveredAt: 'discovered_at',
	updatedAt: 'updated_at',
	downloadedAt: 'downloaded_at',
}
const KEYS = Object.keys(COLUMNS) as (keyof MovieRow)[]

const SCHEMA = `
CREATE TABLE IF NOT EXISTS movies (
	id TEXT PRIMARY KEY,
	url TEXT NOT NULL,
	title TEXT NOT NULL DEFAULT '',
	categories TEXT NOT NULL DEFAULT '',
	rank INTEGER NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('pending', 'downloaded', 'skipped', 'failed')),
	reason TEXT NOT NULL DEFAULT '',
	file TEXT NOT NULL DEFAULT '',
	bytes INTEGER NOT NULL DEFAULT 0,
	duration_min REAL NOT NULL DEFAULT 0,
	quality_score REAL,
	attempts INTEGER NOT NULL DEFAULT 0,
	last_error TEXT NOT NULL DEFAULT '',
	discovered_at TEXT NOT NULL DEFAULT '',
	updated_at TEXT NOT NULL DEFAULT '',
	downloaded_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS movies_status_rank ON movies (status, rank);
`
/** 別のプロセスが書いている間に待つ上限 (ミリ秒)。 */
const BUSY_TIMEOUT_MS = 30_000

type DbRow = Record<string, SQLInputValue>

function fromDb(r: DbRow): MovieRow {
	return {
		id: String(r.id), url: String(r.url), title: String(r.title), categories: String(r.categories),
		rank: Number(r.rank), status: String(r.status) as Status, reason: String(r.reason), file: String(r.file),
		bytes: Number(r.bytes), durationMin: Number(r.duration_min), qualityScore: r.quality_score === null ? null : Number(r.quality_score),
		attempts: Number(r.attempts), lastError: String(r.last_error), discoveredAt: String(r.discovered_at),
		updatedAt: String(r.updated_at), downloadedAt: String(r.downloaded_at),
	}
}

function toDb(value: MovieRow[keyof MovieRow] | undefined): SQLInputValue {
	return value === undefined ? null : (value as SQLInputValue)
}

export class Store {
	private inTx = false
	private constructor(private readonly db: DatabaseSync) {}

	static open(path: string): Store {
		mkdirSync(dirname(path), { recursive: true })
		const db = new DatabaseSync(path)
		db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA synchronous = NORMAL;`)
		db.exec(SCHEMA)
		return new Store(db)
	}

	static exists(path: string): boolean {
		return existsSync(path)
	}

	count(): number {
		return Number((this.db.prepare('SELECT COUNT(*) AS n FROM movies').get() as DbRow).n)
	}

	/** 全行 (一覧の順)。 */
	all(): MovieRow[] {
		return (this.db.prepare('SELECT * FROM movies ORDER BY rank').all() as DbRow[]).map(fromDb)
	}

	get(id: string): MovieRow | undefined {
		const r = this.db.prepare('SELECT * FROM movies WHERE id = ?').get(id) as DbRow | undefined
		return r ? fromDb(r) : undefined
	}

	/** 無い id の行だけを足す (ある行は変えない = 重複を作らない)。足した本数を返す。 */
	insertNew(rows: readonly MovieRow[]): number {
		const cols = KEYS.map((k) => COLUMNS[k])
		const st = this.db.prepare(`INSERT OR IGNORE INTO movies (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
		return this.transaction(() => rows.reduce((n, r) => n + Number(st.run(...KEYS.map((k) => toDb(r[k]))).changes), 0))
	}

	/**
	 * 変えた項目だけを書く。onlyIfStatus を付けると、その状態の行のときだけ書く (別のプロセスが先に状態を
	 * 変えていたら何もしない)。書いたら true。
	 */
	patch(id: string, patch: Partial<MovieRow>, onlyIfStatus?: readonly Status[]): boolean {
		const keys = (Object.keys(patch) as (keyof MovieRow)[]).filter((k) => k !== 'id' && k in COLUMNS)
		if (keys.length === 0) return false
		const where = onlyIfStatus?.length ? ` AND status IN (${onlyIfStatus.map(() => '?').join(', ')})` : ''
		const sql = `UPDATE movies SET ${keys.map((k) => `${COLUMNS[k]} = ?`).join(', ')} WHERE id = ?${where}`
		const res = this.db.prepare(sql).run(...keys.map((k) => toDb(patch[k])), id, ...(onlyIfStatus ?? []))
		return Number(res.changes) > 0
	}

	/** 全行を入れ替える (CSV からの取り込み 1 回だけ)。 */
	replaceAll(rows: readonly MovieRow[]): void {
		this.transaction(() => {
			this.db.exec('DELETE FROM movies')
			this.insertNew(rows)
		})
	}

	/** まとめて 1 つのトランザクションで書く (中で呼ばれた transaction は外側に含める)。 */
	transaction<T>(fn: () => T): T {
		if (this.inTx) return fn()
		this.db.exec('BEGIN IMMEDIATE')
		this.inTx = true
		try {
			const out = fn()
			this.db.exec('COMMIT')
			return out
		} catch (e) {
			this.db.exec('ROLLBACK')
			throw e
		} finally {
			this.inTx = false
		}
	}

	close(): void {
		this.db.close()
	}
}
