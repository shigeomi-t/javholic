import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from './config.js'
import type { Logger } from './log.js'
import type { Site } from './site.js'
import type { MovieRow } from './catalog.js'
import { webmToMp4 } from './media.js'

/** 1 本につき撮る位置 (動画の長さに対する割合)。冒頭のロゴ・末尾のクレジットを避ける。 */
export const SHOT_POSITIONS = [0.2, 0.5, 0.8] as const

/** 判定の候補を選ぶ (純関数)。対象外を除いた行から、決めた id を先に、残りを random で count 本。 */
export function pickForReview(rows: readonly MovieRow[], count: number, include: readonly string[], random: () => number): MovieRow[] {
	const byId = new Map(rows.map((r) => [r.id, r]))
	const fixed = include.map((id) => byId.get(id)).filter((r): r is MovieRow => r !== undefined)
	const pool = rows.filter((r) => r.status !== 'skipped' && !include.includes(r.id))
	const picked: MovieRow[] = []
	const taken = new Set<number>()
	while (picked.length < Math.min(count, pool.length)) {
		const i = Math.floor(random() * pool.length)
		if (taken.has(i)) continue
		taken.add(i)
		picked.push(pool[i]!)
	}
	return [...fixed, ...picked]
}

export type ReviewShot = { file: string; position: number; width: number; height: number; quality: string; kind?: 'image' | 'video' }
export type ReviewItem = { id: string; url: string; title: string; label: string; shots: ReviewShot[]; error?: string }

/** 1 本につき録る秒数。 */
export const CLIP_SECONDS = 10

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** 判定用の HTML (画像を並べ、悪い / 問題なし を選んで JSON に書き出す)。外部の読み込みは無い。 */
export function reviewHtml(items: readonly ReviewItem[], title: string): string {
	const cards = items.map((it, n) => {
		const imgs = it.shots.map((s) => s.kind === 'video'
			? `<figure><video src="${esc(s.file)}" controls loop muted preload="metadata"></video><figcaption>${Math.round(s.position * 100)}% から ${CLIP_SECONDS} 秒</figcaption></figure>`
			: `<a href="${esc(s.file)}" target="_blank"><img src="${esc(s.file)}" alt="${Math.round(s.position * 100)}%" loading="lazy"></a>`).join('')
		const res = it.shots[0] ? `${it.shots[0].width}x${it.shots[0].height} 配信 ${it.shots[0].quality}` : ''
		return `<section class="card" data-id="${esc(it.id)}">
<h2>${n + 1}. <a href="${esc(it.url)}" target="_blank">${esc(it.id)}</a> ${esc(it.title)} <small>${esc(res)} ${esc(it.label)}</small></h2>
${it.error ? `<p class="err">撮れませんでした: ${esc(it.error)}</p>` : `<div class="shots">${imgs}</div>`}
<div class="judge"><label><input type="radio" name="q${n}" value="bad"> 悪い</label><label><input type="radio" name="q${n}" value="ok"> 問題なし</label></div>
</section>`
	}).join('\n')
	return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
body{font-family:"Yu Gothic UI",sans-serif;background:#1b1b1b;color:#eee;margin:0;padding:16px 24px 96px}
h1{font-size:20px} h2{font-size:15px;font-weight:600;margin:0 0 8px} h2 a{color:#8cc8ff} small{color:#aaa;font-weight:400}
.card{border:1px solid #333;border-radius:8px;padding:12px;margin:0 0 16px;background:#232323}
.card.bad{border-color:#e0605a} .card.ok{border-color:#4caf7a}
.shots{display:grid;grid-template-columns:repeat(3,1fr);gap:8px} .shots img,.shots video{width:100%;display:block;border-radius:4px;background:#000} figure{margin:0} figcaption{font-size:12px;color:#aaa}
.judge{margin-top:8px;display:flex;gap:24px;font-size:16px} .judge label{cursor:pointer}
.err{color:#e0605a}
footer{position:fixed;left:0;right:0;bottom:0;background:#111;border-top:1px solid #333;padding:12px 24px;display:flex;gap:16px;align-items:center}
button{font-size:15px;padding:8px 16px;cursor:pointer} textarea{flex:1;height:40px;background:#222;color:#eee}
</style></head><body>
<h1>${esc(title)}</h1>
<p>画像をクリックすると元の大きさで開きます。動画は再生ボタンで再生し、全画面 (右下) で元の大きさ以上に広げて見られます。各動画で「悪い」か「問題なし」を選び、最後に「判定を書き出す」を押してください (judgments.json が保存されます。下の欄の文字をそのまま貼り付けてもかまいません)。</p>
${cards}
<footer><span id="count"></span><button id="export">判定を書き出す</button><textarea id="out" readonly></textarea></footer>
<script>
const cards=[...document.querySelectorAll('.card')];
function collect(){const r={};for(const c of cards){const v=c.querySelector('input:checked');c.classList.toggle('bad',v?.value==='bad');c.classList.toggle('ok',v?.value==='ok');if(v)r[c.dataset.id]=v.value}return r}
function update(){const r=collect();document.getElementById('count').textContent=Object.keys(r).length+' / '+cards.length+' 本を判定済み';document.getElementById('out').value=JSON.stringify(r)}
document.addEventListener('change',update);update();
document.getElementById('export').onclick=()=>{const r=collect();const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(r,null,1)],{type:'application/json'}));a.download='judgments.json';a.click()};
</script></body></html>`
}

/** 選んだ動画を会員のプレイヤーで再生して撮り、判定用のページを outDir に作る。 */
export async function captureForReview(site: Site, cfg: Config, log: Logger, items: readonly MovieRow[], outDir: string): Promise<string> {
	mkdirSync(join(outDir, 'img'), { recursive: true })
	const review: ReviewItem[] = []
	for (const row of items) {
		try {
			const movie = await site.getMovie(row.url)
			const shots = await site.captureFrames(row.url, SHOT_POSITIONS)
			const saved = shots.map((s) => {
				const file = `img/${row.id}_${Math.round(s.position * 100)}.png`
				writeFileSync(join(outDir, file), s.png)
				return { file, position: s.position, width: s.width, height: s.height, quality: s.quality }
			})
			review.push({ id: row.id, url: row.url, title: movie.title, label: movie.downloads[0]?.label ?? '', shots: saved })
			log.info(`撮影 ${row.id} ${saved.map((s) => `${s.width}x${s.height}(${s.quality})`).join(' ')}`)
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e)
			review.push({ id: row.id, url: row.url, title: row.title, label: '', shots: [], error: msg.slice(0, 200) })
			log.warn(`撮影できませんでした ${row.id}: ${msg}`)
		}
	}
	const html = join(outDir, 'index.html')
	writeFileSync(html, reviewHtml(review, `品質の判定 (${review.length} 本)`), 'utf8')
	writeFileSync(join(outDir, 'items.json'), JSON.stringify(review, null, 1), 'utf8')
	return html
}

/** 選んだ動画を会員のプレイヤーで再生しながら録り、判定用のページを outDir に作る。 */
export async function recordForReview(site: Site, log: Logger, items: readonly MovieRow[], outDir: string): Promise<string> {
	mkdirSync(join(outDir, 'clips'), { recursive: true })
	const review: ReviewItem[] = []
	for (const row of items) {
		try {
			const movie = await site.getMovie(row.url)
			const clips = await site.recordClips(row.url, SHOT_POSITIONS, CLIP_SECONDS)
			const saved = clips.map((c): ReviewShot => {
				const base = `clips/${row.id}_${Math.round(c.position * 100)}`
				const file = `${base}.mp4`
				if (c.container === 'mp4') writeFileSync(join(outDir, file), c.data)
				else {
					writeFileSync(join(outDir, `${base}.webm`), c.data)
					webmToMp4(join(outDir, `${base}.webm`), join(outDir, file))
				}
				return { file, position: c.position, width: c.width, height: c.height, quality: c.quality, kind: 'video' }
			})
			review.push({ id: row.id, url: row.url, title: movie.title, label: movie.downloads[0]?.label ?? '', shots: saved })
			log.info(`録画 ${row.id} ${clips.map((c) => `${c.width}x${c.height}(${c.quality}) ${(c.data.length / 1e6).toFixed(1)}MB ${c.container}`).join(' ')}`)
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e)
			review.push({ id: row.id, url: row.url, title: row.title, label: '', shots: [], error: msg.slice(0, 200) })
			log.warn(`録画できませんでした ${row.id}: ${msg}`)
		}
	}
	const html = join(outDir, 'index.html')
	writeFileSync(html, reviewHtml(review, `品質の判定・録画 (${review.length} 本)`), 'utf8')
	writeFileSync(join(outDir, 'items.json'), JSON.stringify(review, null, 1), 'utf8')
	return html
}
