import { openSync, closeSync, writeSync, readFileSync, rmSync, statSync } from 'node:fs'

/** 古いロックとみなすまでの時間 (前の実行が落ちて残ったもの)。 */
const STALE_LOCK_MS = 20 * 60 * 60 * 1000

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

/** 二重起動を防ぐ。取れなければ理由を返す。取れたら解放の関数を返す。 */
export function acquireLock(path: string): { release: () => void } | { busy: string } {
	try {
		const fd = openSync(path, 'wx')
		writeSync(fd, String(process.pid))
		closeSync(fd)
		return { release: () => rmSync(path, { force: true }) }
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
	}
	const pid = Number(readFileSync(path, 'utf8'))
	const age = Date.now() - statSync(path).mtimeMs
	if (Number.isInteger(pid) && pid > 0 && isAlive(pid) && age < STALE_LOCK_MS) return { busy: `別の実行 (pid ${pid}) が動いています` }
	rmSync(path, { force: true })
	return acquireLock(path)
}
