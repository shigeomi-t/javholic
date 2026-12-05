import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'

/** RFC 4180 の 1 セルを書く (カンマ・改行・ダブルクォートを含むときだけ囲む)。 */
export function escapeCell(value: string): string {
	return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** RFC 4180 の CSV を行の配列にする (囲みの中の改行・カンマ・"" を扱う)。 */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = []
	let row: string[] = []
	let cell = ''
	let quoted = false
	const src = text.replace(/^﻿/, '')
	for (let i = 0; i < src.length; i++) {
		const c = src[i]
		if (quoted) {
			if (c === '"' && src[i + 1] === '"') {
				cell += '"'
				i++
			} else if (c === '"') quoted = false
			else cell += c
			continue
		}
		if (c === '"') quoted = true
		else if (c === ',') {
			row.push(cell)
			cell = ''
		} else if (c === '\n' || c === '\r') {
			if (c === '\r' && src[i + 1] === '\n') i++
			row.push(cell)
			rows.push(row)
			row = []
			cell = ''
		} else cell += c
	}
	if (cell !== '' || row.length > 0) {
		row.push(cell)
		rows.push(row)
	}
	return rows
}

export function toCsv(header: readonly string[], rows: readonly (readonly string[])[]): string {
	return [header, ...rows].map((r) => r.map(escapeCell).join(',')).join('\r\n') + '\r\n'
}

/** BOM 付き UTF-8 で一時ファイルに書いてから置き換える (Excel でも文字化けしない・途中で切れない)。 */
export function writeFileAtomic(path: string, content: string): void {
	const tmp = `${path}.tmp`
	writeFileSync(tmp, '﻿' + content, 'utf8')
	renameSync(tmp, path)
}

export function readCsvFile(path: string): string[][] {
	if (!existsSync(path)) return []
	return parseCsv(readFileSync(path, 'utf8'))
}
