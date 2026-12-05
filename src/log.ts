import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** JST の日付 (YYYY-MM-DD)。 */
export function jstDate(ms: number = Date.now()): string {
	return new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

export type Logger = {
	info(msg: string): void
	warn(msg: string): void
	error(msg: string): void
}

/** 秘密の文字列 (ログイン情報) を伏せる関数を作る (純関数)。空・3 文字以下は対象にしない。 */
export function makeRedactor(secrets: readonly string[]): (s: string) => string {
	const list = secrets.filter((s) => s.length > 3).sort((a, b) => b.length - a.length)
	return (s) => list.reduce((acc, secret) => acc.split(secret).join('***'), s)
}

/** 画面と `<logsDir>/<JST の日付>.log` の両方に書く。ログイン情報は redact で伏せる。 */
export function createLogger(logsDir: string, redact: (s: string) => string = (s) => s): Logger {
	mkdirSync(logsDir, { recursive: true })
	const write = (level: string, msg: string) => {
		const line = `${new Date().toISOString()} ${level} ${redact(msg)}`
		console.log(line)
		appendFileSync(join(logsDir, `${jstDate()}.log`), line + '\n', 'utf8')
	}
	return {
		info: (m) => write('INFO', m),
		warn: (m) => write('WARN', m),
		error: (m) => write('ERROR', m),
	}
}
