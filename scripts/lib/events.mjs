// What people do on a canvas, kept in the canvas file itself, one line each.
//
// Every line is an HTML comment holding one JSON event, written before `</body>`:
//
//   <!-- comment {"op":"add","id":"c-…","at":"…","name":"Ada","text":"…","frame":"v1.html#s-quiz","x":120,"y":340} -->
//   <!-- edit {"op":"style","id":"e-…","at":"…","name":"Ada","file":"v1.html","summary":"…","sha":"…"} -->
//   <!-- board {"op":"note","id":"b-…","at":"…","name":"Ada","x":0,"y":0,"w":400,"h":300,"text":"…"} -->
//
// The file is the record: it opens anywhere with everything it was published with, a rebuild
// carries the lines over, and git shows who did what. Nothing is ever rewritten; the state is
// the lines folded in order.
//
// A comment line is `add`, `reply`, `resolve`, `delete` or `agent`, and a host that takes comment
// lines for a published copy reads and writes them as they are. `add` may carry `file` and
// `anchor`, which pin it to an element; a host that does not know them ignores them, and the pin
// falls back to its `x` and `y`.
//
// A board line is `item` (a note, title, shape, section, line, arrow, pencil stroke or layout
// guide, last line for an id wins), `remove`, `move` (a frame placed by hand, on a page), `page` (a
// page made, renamed or removed), `name` (the canvas's own title) and `lock` (a frame's key or a board
// object's id, `locked` true or false: a locked one is not moved, changed or removed, and nothing new
// is put over it, until its owner unlocks it). A line or arrow may carry
// `from` and `to`, each a board object's id or a frame's key, and is then drawn between those two
// wherever they are; its own `points` are where it is drawn once either end is gone.
//
// A comment `add` may carry `box` ({ x, y, w, h } on the board) and `items` (board object ids and
// frame keys): the region of the board it is about, as a drag-box selection left it.
//
// This file is inlined into the page and used by the server, so it has no imports.

export const CANVAS_MARK = 'review-canvas'

/** The canvas's data block holds every prototype as a JSON string, and a string many megabytes long
 * breaks tools that read a page's scripts with a regular expression: a site's search index ran out of
 * stack on one 9 MB prototype. So a string longer than PAYLOAD_PIECE is written as its pieces,
 * `{"$join": [...]}`, and read back whole. A block written before this, with plain strings, reads the same. */
export const PAYLOAD_PIECE = 32768
/** Prototypes on one canvas carry the same fonts, pictures and stylesheets written in, and a canvas of forty
 * screens wrote each one forty times: 120 MB, past what GitHub takes. So each base64 data: URI at least
 * BLOB_MIN long, and each <style> body at least STYLE_MIN long, is written once, in `$blobs`, and every place
 * it was is `__RC_BLOB__<n>__` (a style's own text may name URIs the same way); read back, each goes back
 * where it was, so the payload a page or the server works with is the same as before. */
export const BLOB_MIN = 256
export const STYLE_MIN = 4096
const BLOB_URI = /data:[\w.+-]+\/[\w.+-]+(?:;[\w.+=-]+)*;base64,[A-Za-z0-9+/=]+/g
const BLOB_STYLE = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi
const BLOB_REF = /__RC_BLOB__(\d+)__/g
const mapStrings = (value, fn) =>
  typeof value === 'string' ? fn(value)
    : Array.isArray(value) ? value.map((v) => mapStrings(v, fn))
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]))
    : value
export function payloadJson(payload) {
  const blobs = []
  const index = new Map()
  const ref = (text) => {
    if (!index.has(text)) index.set(text, blobs.push(text) - 1)
    return `__RC_BLOB__${index.get(text)}__`
  }
  let shared = mapStrings(payload, (s) =>
    s.length < BLOB_MIN ? s
      : s.replace(BLOB_URI, (uri) => (uri.length < BLOB_MIN ? uri : ref(uri)))
        .replace(BLOB_STYLE, (all, open, css, close) => (css.length < STYLE_MIN ? all : `${open}${ref(css)}${close}`)),
  )
  if (blobs.length) shared = { ...shared, $blobs: blobs }
  return JSON.stringify(shared, (key, value) => {
    if (typeof value !== 'string' || value.length <= PAYLOAD_PIECE) return value
    const pieces = []
    for (let i = 0; i < value.length; i += PAYLOAD_PIECE) pieces.push(value.slice(i, i + PAYLOAD_PIECE))
    return { $join: pieces }
  }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}
export function parsePayload(text) {
  const data = JSON.parse(text, (key, value) => (value && typeof value === 'object' && Array.isArray(value.$join) && Object.keys(value).length === 1 ? value.$join.join('') : value))
  if (!data || typeof data !== 'object' || !Array.isArray(data.$blobs)) return data
  const { $blobs: blobs, ...rest } = data
  const whole = []
  const expand = (s) => (s.includes('__RC_BLOB__') ? s.replace(BLOB_REF, (all, n) => (n in blobs ? (whole[n] ??= expand(blobs[n])) : all)) : s)
  return mapStrings(rest, expand)
}
export const EVENT_PREFIX = 'comment '
export const LIMITS = { name: 80, text: 4000, frame: 240, events: 5000 }
const OPS = ['add', 'reply', 'resolve', 'delete', 'agent', 'edit', 'react', 'place']
const KINDS = ['comment', 'edit', 'board']
/** The emoji a comment can be reacted to with. */
export const REACTIONS = ['👍', '❤️', '🎉', '👀', '✅']

/** One event as the line that stores it. `--` only ever occurs inside a JSON string, so writing
 * the second dash as `-` keeps the JSON identical and the HTML comment unbroken. */
export function eventLine(event, kind = 'comment') {
  return `<\!-- ${kind} ${JSON.stringify(event).replace(/--/g, '-\\u002d')} -->`
}

/** Every comment event stored in an HTML document, in file order. A line that is not a valid
 * event is skipped, never fatal: one bad hand edit must not hide every other comment. */
export function parseEvents(html) {
  return parseLines(html, 'comment').filter((e) => OPS.includes(e.op))
}

/** Every event of one kind, in file order. */
export function parseLines(html, kind) {
  const events = []
  const re = new RegExp(`<\\!-- ${kind} (\\{.*?\\}) -->`, 'g')
  for (const m of html.matchAll(re)) {
    try {
      const event = JSON.parse(m[1])
      if (event && typeof event.op === 'string') events.push(event)
    } catch {}
  }
  return events
}

/** Every stored line of any kind, as written, in file order. */
export function storedLines(html) {
  const re = new RegExp(`^<\\!-- (?:${KINDS.join('|')}) \\{.*\\} -->$`)
  return html.split('\n').map((l) => l.trim()).filter((l) => re.test(l))
}

/** The document with one more event line, written before the last `</body>`. */
export function insertEvent(html, event, kind = 'comment') {
  const line = `${eventLine(event, kind)}\n`
  const at = html.lastIndexOf('</body>')
  return at < 0 ? `${html}\n${line}` : `${html.slice(0, at)}${line}${html.slice(at)}`
}

const text = (value, max, field) => {
  if (typeof value !== 'string') throw new Error(`${field} is required`)
  const clean = value.replace(/\r\n?/g, '\n').trim()
  if (!clean) throw new Error(`${field} is required`)
  if (clean.length > max) throw new Error(`${field} is longer than ${max} characters`)
  return clean
}
const id = (value, field) => {
  if (typeof value !== 'string' || !/^[a-z]-[a-z0-9]{6,24}$/.test(value)) throw new Error(`${field} is not an id`)
  return value
}
const coord = (value, field) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e6) throw new Error(`${field} is not a number`)
  return Math.round(value)
}
const anchorOf = (a) => {
  if (!a || typeof a !== 'object') return undefined
  const path = typeof a.path === 'string' ? a.path.slice(0, 600) : null
  if (!path) return undefined
  const out = { path, dx: coord(a.dx ?? 0, 'anchor.dx'), dy: coord(a.dy ?? 0, 'anchor.dy') }
  // What the element is and says, to find it again when something put before it moves its path.
  if (typeof a.tag === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(a.tag)) out.tag = a.tag
  if (typeof a.text === 'string' && a.text.trim()) out.text = a.text.slice(0, 80)
  return out
}

const boxOf = (b) => {
  if (!b || typeof b !== 'object') return undefined
  return { x: coord(b.x, 'box.x'), y: coord(b.y, 'box.y'), w: Math.max(0, coord(b.w, 'box.w')), h: Math.max(0, coord(b.h, 'box.h')) }
}
const refsOf = (list, field) => {
  if (list == null) return undefined
  if (!Array.isArray(list) || list.length > 400) throw new Error(`${field} is not a list`)
  return list.map((v, i) => text(v, LIMITS.frame, `${field}[${i}]`))
}

/** What a client sent, checked and stamped. The server gives the id and the time, so neither
 * can be forged into an order the file did not see. */
export function makeEvent(input, { now = new Date(), newId = randomId } = {}) {
  if (!input || typeof input !== 'object') throw new Error('event is required')
  const at = now.toISOString()
  const name = text(input.name, LIMITS.name, 'name')
  switch (input.op) {
    case 'add': {
      const frame = input.frame == null ? null : text(input.frame, LIMITS.frame, 'frame')
      const event = { op: 'add', id: newId('c'), at, name, text: text(input.text, LIMITS.text, 'text'), frame, x: coord(input.x, 'x'), y: coord(input.y, 'y') }
      const anchor = anchorOf(input.anchor)
      if (anchor) Object.assign(event, { file: text(input.file ?? (frame ?? '').split('#')[0], LIMITS.frame, 'file'), anchor })
      if (input.agent) event.agent = true
      const box = boxOf(input.box)
      if (box) event.box = box
      const about = refsOf(input.items, 'items')
      if (about?.length) event.items = about
      // Off the prototypes: the page it is on, and the board object it was dropped on (a note, a shape), whose place
      // the pin follows at its offset dx, dy; x, y are where it was left, for when the object is gone.
      if (frame == null) {
        if (input.page != null) event.page = text(input.page, LIMITS.frame, 'page')
        if (input.item != null) Object.assign(event, { item: text(input.item, LIMITS.frame, 'item'), dx: coord(input.dx ?? 0, 'dx'), dy: coord(input.dy ?? 0, 'dy') })
      }
      return event
    }
    case 'reply':
      return { op: 'reply', id: newId('r'), to: id(input.to, 'to'), at, name, text: text(input.text, LIMITS.text, 'text') }
    case 'resolve':
      return { op: 'resolve', to: id(input.to, 'to'), at, name, resolved: input.resolved !== false }
    case 'delete':
      return { op: 'delete', to: id(input.to, 'to'), at, name }
    case 'agent':
      return { op: 'agent', to: id(input.to, 'to'), at, name, agent: input.agent !== false }
    // A reaction to a comment or reply, as Figma's: one of a few emoji, on or off for whoever sends it.
    case 'react': {
      if (!REACTIONS.includes(input.emoji)) throw new Error(`emoji must be one of ${REACTIONS.join(' ')}`)
      return { op: 'react', to: id(input.to, 'to'), at, name, emoji: input.emoji, on: input.on !== false }
    }
    // A thread's pin moved, as a Figma comment is dragged: where it now is, in the same terms as add. The fold takes it
    // only from whoever wrote the thread.
    case 'place': {
      const frame = input.frame == null ? null : text(input.frame, LIMITS.frame, 'frame')
      const event = { op: 'place', to: id(input.to, 'to'), at, name, frame, x: coord(input.x, 'x'), y: coord(input.y, 'y') }
      const anchor = anchorOf(input.anchor)
      if (anchor) Object.assign(event, { file: text(input.file ?? (frame ?? '').split('#')[0], LIMITS.frame, 'file'), anchor })
      if (frame == null) {
        if (input.page != null) event.page = text(input.page, LIMITS.frame, 'page')
        if (input.item != null) Object.assign(event, { item: text(input.item, LIMITS.frame, 'item'), dx: coord(input.dx ?? 0, 'dx'), dy: coord(input.dy ?? 0, 'dy') })
      }
      return event
    }
    // New words for a comment or reply; the fold takes them only from whoever wrote it.
    case 'edit':
      return { op: 'edit', to: id(input.to, 'to'), at, name, text: text(input.text, LIMITS.text, 'text') }
    default:
      throw new Error('op must be add, reply, resolve, delete, agent, edit, react or place')
  }
}

export function randomId(prefix) {
  const bytes = new Uint8Array(9)
  globalThis.crypto.getRandomValues(bytes)
  return `${prefix}-${Array.from(bytes, (b) => (b % 36).toString(36)).join('')}`
}

/** The threads the events describe, oldest first. */
export function foldEvents(events) {
  const threads = new Map()
  const owner = new Map()
  for (const e of events) {
    if (e.op === 'add' && !threads.has(e.id)) {
      threads.set(e.id, { id: e.id, at: e.at, name: e.name, text: e.text, frame: e.frame ?? null, x: e.x, y: e.y, file: e.file ?? null, anchor: e.anchor ?? null, box: e.box ?? null, items: e.items ?? [], page: e.page ?? null, item: e.item ?? null, dx: e.dx ?? 0, dy: e.dy ?? 0, agent: !!e.agent, resolved: false, resolvedBy: null, replies: [] })
    } else if (e.op === 'reply' && threads.has(e.to)) {
      threads.get(e.to).replies.push({ id: e.id, at: e.at, name: e.name, text: e.text })
      owner.set(e.id, e.to)
    } else if (e.op === 'resolve' && threads.has(e.to)) {
      const t = threads.get(e.to)
      t.resolved = e.resolved !== false
      t.resolvedBy = t.resolved ? e.name : null
    } else if (e.op === 'agent' && threads.has(e.to)) {
      threads.get(e.to).agent = e.agent !== false
    } else if (e.op === 'react') {
      // Who reacted with what: each name once per emoji, taken off when they send it off.
      const m = threads.get(e.to) ?? threads.get(owner.get(e.to))?.replies.find((r) => r.id === e.to)
      if (m) {
        const who = new Set(m.reactions?.[e.emoji] ?? [])
        e.on === false ? who.delete(e.name) : who.add(e.name)
        m.reactions = { ...(m.reactions ?? {}), [e.emoji]: [...who] }
        if (!who.size) delete m.reactions[e.emoji]
      }
    } else if (e.op === 'edit') {
      // As in Figma, a comment is edited only by the one who wrote it; anyone else's edit line changes nothing.
      const m = threads.get(e.to) ?? threads.get(owner.get(e.to))?.replies.find((r) => r.id === e.to)
      if (m && m.name === e.name) Object.assign(m, { text: e.text, edited: e.at })
    } else if (e.op === 'place') {
      const t = threads.get(e.to)
      if (t && t.name === e.name) Object.assign(t, { frame: e.frame ?? null, x: e.x, y: e.y, file: e.file ?? null, anchor: e.anchor ?? null, page: e.page ?? null, item: e.item ?? null, dx: e.dx ?? 0, dy: e.dy ?? 0 })
    } else if (e.op === 'delete') {
      if (threads.has(e.to)) threads.delete(e.to)
      else if (owner.has(e.to)) {
        const t = threads.get(owner.get(e.to))
        if (t) t.replies = t.replies.filter((r) => r.id !== e.to)
      }
    }
  }
  return [...threads.values()]
}

/** Why a comment line can't be taken, or null: a reply to a thread someone has deleted would be kept and never shown. */
export function commentRefused(events, event) {
  if (event.op === 'reply' && !foldEvents(events).some((t) => t.id === event.to)) return "That thread was deleted, so your reply wasn't sent."
  return null
}

/** Why a board line can't be taken, or null: a change to an object someone has deleted (one that isn't making it
 * anew, as an undo does with its kind) would leave a shapeless object behind. */
export function boardRefused(events, event) {
  if (event.op === 'item' && event.id && !event.kind && !foldBoard(events).items.some((i) => i.id === event.id)) return "That was deleted, so the change wasn't kept."
  return null
}

/** The board's own objects, the frames moved by hand, the pages and the canvas's name; last line wins. */
export function foldBoard(events) {
  const items = new Map()
  const moved = new Map()
  const pages = new Map()
  const locked = new Set()
  let name = null
  // A voting session going on, as FigJam's: its id (each vote names it), how many votes each person has, who began it.
  let voting = null
  for (const e of events) {
    if (e.op === 'move' && e.key) {
      const group = e.group != null ? e.group || null : moved.get(e.key)?.group ?? null
      moved.set(e.key, { x: e.x, y: e.y, page: e.page ?? moved.get(e.key)?.page ?? null, ...(group ? { group } : {}) })
    }
    // `by` is who made it: the first line's name, which later lines (named for whoever changed it) leave alone.
    else if (e.op === 'item' && e.id) items.set(e.id, { ...(items.get(e.id) ?? { by: e.name }), ...e })
    else if (e.op === 'remove' && e.id) items.delete(e.id)
    else if (e.op === 'page' && e.id) pages.set(e.id, { ...(pages.get(e.id) ?? { id: e.id }), ...(e.title != null ? { title: e.title } : {}), ...(e.removed != null ? { removed: e.removed } : {}), ...(e.order != null ? { order: e.order } : {}) })
    else if (e.op === 'name' && e.title) name = e.title
    else if (e.op === 'lock' && e.key) e.locked ? locked.add(e.key) : locked.delete(e.key)
    else if (e.op === 'vote') voting = e.on && e.id ? { id: e.id, votes: e.votes, by: e.name, at: e.at } : null
  }
  // A stamp or vote goes with what holds it, as on a FigJam sticky: the holder deleted, it is not on the board; the
  // holder brought back (the same id), it is there again.
  const held = [...items.values()].filter((i) => !(i.kind === 'stamp' && i.to && !items.has(i.to)))
  return { items: held, moved: Object.fromEntries(moved), pages: [...pages.values()], name, locked: [...locked], voting }
}

/** A board object's color: a hex, a color name, or rgb()/hsl() numbers. Anything else is refused,
 * since the color is drawn into a style and an SVG. */
const colorOf = (value) => {
  const c = typeof value === 'string' ? value.trim() : ''
  if (c === '' || /^(#[0-9a-f]{3,8}|[a-z]{3,20}|(?:rgb|hsl)a?\([\d.,%\s/]+\))$/i.test(c)) return c
  throw new Error('color is not a color')
}
const BOARD_KINDS = ['note', 'title', 'rect', 'rounded', 'ellipse', 'diamond', 'triangle', 'triangle-down', 'pentagon', 'hexagon', 'octagon', 'plus', 'arrow-left', 'arrow-right', 'chevron', 'star', 'speech', 'parallelogram', 'cylinder', 'table', 'stamp', 'section', 'line', 'arrow', 'pencil', 'guide', 'image']
/** An image on the board: a picture file in the canvas's folder, by its path there, never an address elsewhere. */
const imageSrc = (value) => {
  const s = typeof value === 'string' ? value.trim() : ''
  if (/^(?:[\w-]+\/)*[\w-][\w.-]{0,120}\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(s) && !s.includes('..')) return s
  throw new Error('src is not a picture in the folder')
}
const pageId = (value) => {
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,40}$/.test(value)) throw new Error('page is not a page id')
  return value
}

/** A board event a client sent, checked and stamped. */
export function makeBoardEvent(input, { now = new Date(), newId = randomId } = {}) {
  if (!input || typeof input !== 'object') throw new Error('event is required')
  const at = now.toISOString()
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, LIMITS.name) : 'someone'
  switch (input.op) {
    case 'move': {
      const event = { op: 'move', at, name, key: text(input.key, LIMITS.frame, 'key'), x: coord(input.x, 'x'), y: coord(input.y, 'y') }
      if (input.page != null) event.page = pageId(input.page)
      // A screen grouped with board objects or other screens moves with them; empty takes it out of its group.
      if (input.group != null) event.group = input.group === '' ? '' : id(input.group, 'group')
      return event
    }
    case 'item': {
      const event = { op: 'item', id: input.id ? id(input.id, 'id') : newId('b'), at, name }
      if (input.kind != null) {
        if (!BOARD_KINDS.includes(input.kind)) throw new Error(`kind must be one of ${BOARD_KINDS.join(', ')}`)
        event.kind = input.kind
      }
      if (input.page != null) event.page = pageId(input.page)
      for (const k of ['x', 'y', 'w', 'h', 'z']) if (input[k] != null) event[k] = coord(input[k], k)
      // A stamp's place on the object it sits on (its \`to\`), so it moves with that object.
      for (const k of ['dx', 'dy']) if (input[k] != null) event[k] = coord(input[k], k)
      if (input.text != null) event.text = String(input.text).slice(0, LIMITS.text)
      if (input.color != null) event.color = colorOf(input.color)
      if (input.frame != null) event.frame = text(input.frame, LIMITS.frame, 'frame')
      if (input.src != null) event.src = imageSrc(input.src)
      // An end let go of is written as an empty string, so the fold drops what an earlier line bound.
      for (const k of ['from', 'to']) if (input[k] != null) event[k] = input[k] === '' ? '' : text(input[k], LIMITS.frame, k)
      // Objects grouped together share a group id; an empty string ungroups.
      if (input.group != null) event.group = input.group === '' ? '' : id(input.group, 'group')
      for (const k of ['cols', 'gutter', 'margin']) if (input[k] != null) event[k] = input[k] === '' ? '' : coord(input[k], k)
      // A stroke's thickness, in board pixels, and its pen: a highlighter is wide and see-through (empty: a marker).
      if (input.weight != null) event.weight = input.weight === '' ? '' : Math.min(60, Math.max(1, coord(input.weight, 'weight')))
      if (input.pen != null) {
        if (!['', 'highlight'].includes(input.pen)) throw new Error('pen must be highlight or empty')
        event.pen = input.pen
      }
      // A shape's inside: clear (empty) or filled with a tint of its color.
      if (input.fill != null) {
        if (!['', 'solid'].includes(input.fill)) throw new Error('fill must be solid or empty')
        event.fill = input.fill
      }
      // A line's stroke: solid (empty) or dashed.
      if (input.dash != null) {
        if (!['', 'dash'].includes(input.dash)) throw new Error('dash must be dash or empty')
        event.dash = input.dash
      }
      // A stamp that is a vote names its voting session.
      if (input.vote != null) event.vote = input.vote === '' ? '' : id(input.vote, 'vote')
      // A note's author, as FigJam's Show author: shown at its foot (show) or not (empty).
      if (input.author != null) {
        if (!['', 'show'].includes(input.author)) throw new Error('author must be show or empty')
        event.author = input.author
      }
      // How far a note, shape, title or picture is turned about its middle, in degrees, as FigJam's rotate: kept between
      // -180 and 180, to a tenth; empty or 0 is upright.
      if (input.rot != null) {
        if (input.rot === '') event.rot = ''
        else {
          const r = Number(input.rot)
          if (!Number.isFinite(r)) throw new Error('rot must be a number of degrees')
          const n = Math.round((((((r + 180) % 360) + 360) % 360) - 180) * 10) / 10
          event.rot = n === -180 ? 180 : n
        }
      }
      // Where the words sit across a note, shape or title, as FigJam's text alignment: left, center or right; empty is
      // the kind's own (a note and a title left, a shape centered).
      if (input.align != null) {
        if (!['', 'left', 'center', 'right'].includes(input.align)) throw new Error('align must be left, center, right or empty')
        event.align = input.align
      }
      // An arrow's heads: at its end alone (empty), or at both ends.
      if (input.ends != null) {
        if (!['', 'both'].includes(input.ends)) throw new Error('ends must be both or empty')
        event.ends = input.ends
      }
      // A line's way between its ends, as FigJam's connectors: straight (empty), elbow or curve.
      if (input.route != null) {
        if (!['', 'elbow', 'curve'].includes(input.route)) throw new Error('route must be elbow, curve or empty')
        event.route = input.route
      }
      // A title's type size, in board pixels; an empty one is the default again.
      if (input.size != null) event.size = input.size === '' ? '' : Math.min(400, Math.max(12, coord(input.size, 'size')))
      // A table's cells, row by row, as FigJam's table: words only, up to 50 rows of 20.
      if (input.cells != null) {
        const rows = input.cells
        if (!Array.isArray(rows) || !rows.length || rows.length > 50 || !rows.every((r) => Array.isArray(r) && r.length && r.length <= 20 && r.length === rows[0].length)) throw new Error('cells must be rows of the same number of cells, up to 50 of 20')
        event.cells = rows.map((r) => r.map((c) => String(c ?? '').slice(0, 2000)))
      }
      if (input.points != null) {
        if (!Array.isArray(input.points) || input.points.length > 4000) throw new Error('points is not a list of numbers')
        event.points = input.points.map((v, i) => coord(v, `points[${i}]`))
      }
      return event
    }
    case 'remove':
      return { op: 'remove', at, name, id: id(input.id, 'id') }
    case 'page': {
      const event = { op: 'page', at, name, id: input.id ? pageId(input.id) : newId('p') }
      if (input.title != null) event.title = text(input.title, LIMITS.frame, 'title')
      if (input.removed != null) event.removed = !!input.removed
      // Its place among the pages: pages are listed by it, the ones without one where they fall.
      if (input.order != null) event.order = coord(input.order, 'order')
      return event
    }
    case 'name':
      return { op: 'name', at, name, title: text(input.title, LIMITS.frame, 'title') }
    case 'lock':
      return { op: 'lock', at, name, key: text(input.key, LIMITS.frame, 'key'), locked: !!input.locked }
    // A voting session begun (with how many votes each person has, 1 to 20) or ended.
    case 'vote': {
      if (!input.on) return { op: 'vote', at, name, on: false }
      const votes = Math.round(Number(input.votes))
      if (!(votes >= 1 && votes <= 20)) throw new Error('votes must be 1 to 20')
      return { op: 'vote', at, name, on: true, id: input.id ? id(input.id, 'id') : newId('v'), votes }
    }
    default:
      throw new Error('op must be move, item, remove, page, name, lock or vote')
  }
}
