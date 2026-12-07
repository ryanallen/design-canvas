// The lines a canvas keeps: written, read back, checked and folded.
// node --test "scripts/lib/*.test.mjs"
import test from 'node:test'
import assert from 'node:assert/strict'
import { PAYLOAD_PIECE, eventLine, foldBoard, foldEvents, insertEvent, makeBoardEvent, makeEvent, parseEvents, parseLines, parsePayload, payloadJson, storedLines } from './events.mjs'

const now = new Date('2026-11-14T10:00:00.000Z')
let n = 0
const newId = (p) => `${p}-${String(++n).padStart(6, '0')}`
const make = (input) => makeEvent(input, { now, newId })
const board = (input) => makeBoardEvent(input, { now, newId })

test('a line holding --> and <!-- stays one HTML comment and reads back the same', () => {
  const e = make({ op: 'add', name: 'Ann', text: 'a --> b <!-- c -- d', frame: 'v1.html', x: 1, y: 2 })
  const line = eventLine(e)
  assert.equal((line.match(/-->/g) || []).length, 1)
  assert.ok(line.endsWith(' -->'))
  assert.deepEqual(parseEvents(line), [e])
})

test('a page carries its place, and the fold keeps it with its name', () => {
  const a = board({ op: 'page', id: 'p2', title: 'Ideas' })
  const b = board({ op: 'page', id: 'p2', order: 0 })
  assert.equal(b.order, 0)
  assert.deepEqual(foldBoard([a, b]).pages, [{ id: 'p2', title: 'Ideas', order: 0 }])
  assert.throws(() => board({ op: 'page', id: 'p2', order: 'first' }))
})

test('a comment off the prototypes keeps its page, and the board object it is on with its offset', () => {
  const on = makeEvent({ op: 'add', name: 'A', text: 'Say what dragging does', x: 300, y: 200, page: 'p2', item: 'b-abc123', dx: 12.4, dy: 8 })
  assert.deepEqual([on.page, on.item, on.dx, on.dy], ['p2', 'b-abc123', 12, 8])
  const t = foldEvents([on])[0]
  assert.deepEqual([t.page, t.item, t.dx, t.dy], ['p2', 'b-abc123', 12, 8])
  // On a prototype, the frame says where it is: no page or object is kept.
  const framed = makeEvent({ op: 'add', name: 'A', text: 'Hi', frame: 'home.html', x: 1, y: 2, page: 'p2', item: 'b-abc123' })
  assert.equal(framed.page, undefined)
  assert.equal(framed.item, undefined)
  assert.throws(() => makeEvent({ op: 'add', name: 'A', text: 'Hi', x: 1, y: 2, item: 'b-1', dx: 'x' }), /dx is not a number/)
})

test('a screen joins a group by its move line, keeps it through later moves, and leaves it on an empty one', () => {
  const at = (e) => makeBoardEvent({ op: 'move', key: 'home.html', ...e })
  const folded = (events) => foldBoard(events).moved['home.html']
  assert.equal(folded([at({ x: 1, y: 2, group: 'g-abc1234' })]).group, 'g-abc1234')
  assert.equal(folded([at({ x: 1, y: 2, group: 'g-abc1234' }), at({ x: 5, y: 6 })]).group, 'g-abc1234')
  assert.equal(folded([at({ x: 1, y: 2, group: 'g-abc1234' }), at({ x: 5, y: 6, group: '' })]).group, undefined)
  assert.throws(() => at({ x: 1, y: 2, group: 'not a group' }), /group is not an id/)
})

test('a bad line is skipped, not fatal', () => {
  const good = eventLine(make({ op: 'add', name: 'A', text: 'ok', frame: null, x: 0, y: 0 }))
  const html = `<!-- comment {not json} -->\n${good}\n<!-- comment {"no":"op"} -->`
  assert.equal(parseEvents(html).length, 1)
})

test('lines are read by kind, and storedLines keeps every kind as written', () => {
  const html = ['<p>x</p>', eventLine(make({ op: 'add', name: 'A', text: 't', frame: null, x: 0, y: 0 })), eventLine({ op: 'style', id: 'e-1', file: 'a.html' }, 'edit'), eventLine(board({ op: 'name', title: 'T' }), 'board'), '<!-- other {"op":"x"} -->'].join('\n')
  assert.equal(parseLines(html, 'edit').length, 1)
  assert.equal(parseLines(html, 'board').length, 1)
  assert.equal(storedLines(html).length, 3)
})

test('insertEvent writes before the last </body>', () => {
  const out = insertEvent('<body><p>a</p></body></html>', { op: 'add', id: 'c-1' })
  assert.match(out, /<p>a<\/p><!-- comment \{"op":"add","id":"c-1"\} -->\n<\/body><\/html>$/)
})

test('makeEvent stamps its own id and time, and refuses what is not an event', () => {
  const e = make({ op: 'add', name: '  Ann ', text: ' hi ', frame: 'a.html', x: 1.6, y: 2.4, id: 'c-forged', at: 'then' })
  assert.equal(e.name, 'Ann')
  assert.equal(e.text, 'hi')
  assert.equal(e.at, now.toISOString())
  assert.notEqual(e.id, 'c-forged')
  assert.deepEqual([e.x, e.y], [2, 2])
  assert.throws(() => make({ op: 'add', name: '', text: 'x', x: 0, y: 0 }), /name is required/)
  assert.throws(() => make({ op: 'add', name: 'A', text: 'x'.repeat(4001), x: 0, y: 0 }), /longer than 4000/)
  assert.throws(() => make({ op: 'add', name: 'A', text: 'x', x: 'far', y: 0 }), /x is not a number/)
  assert.throws(() => make({ op: 'reply', name: 'A', text: 'x', to: 'not an id' }), /to is not an id/)
  assert.throws(() => make({ op: 'nope', name: 'A' }), /op must be/)
})

test('an add pinned to an element keeps its file, anchor and agent flag', () => {
  const e = make({ op: 'add', name: 'A', text: 't', frame: 'home.html', x: 0, y: 0, anchor: { path: '#hero > 2', dx: 3.2, dy: 4 }, agent: true })
  assert.deepEqual([e.file, e.anchor, e.agent], ['home.html', { path: '#hero > 2', dx: 3, dy: 4 }, true])
  const plain = make({ op: 'add', name: 'A', text: 't', frame: null, x: 0, y: 0, anchor: { dx: 1 } })
  assert.equal(plain.anchor, undefined)
})

test('threads fold in order: replies, resolve, the agent flag, and deletes', () => {
  const a = make({ op: 'add', name: 'A', text: 'first', frame: null, x: 0, y: 0 })
  const b = make({ op: 'add', name: 'B', text: 'second', frame: null, x: 0, y: 0 })
  const r = make({ op: 'reply', name: 'C', text: 'answer', to: a.id })
  const r2 = make({ op: 'reply', name: 'D', text: 'gone', to: a.id })
  const events = [a, b, r, r2, make({ op: 'delete', name: 'D', to: r2.id }), make({ op: 'resolve', name: 'A', to: a.id }), make({ op: 'agent', name: 'A', to: a.id }), make({ op: 'delete', name: 'B', to: b.id })]
  const threads = foldEvents(events)
  assert.equal(threads.length, 1)
  assert.deepEqual(threads[0].replies.map((x) => x.text), ['answer'])
  assert.equal(threads[0].resolved, true)
  assert.equal(threads[0].resolvedBy, 'A')
  assert.equal(threads[0].agent, true)
  const reopened = foldEvents([...events, make({ op: 'resolve', name: 'A', to: a.id, resolved: false }), make({ op: 'agent', name: 'A', to: a.id, agent: false })])
  assert.equal(reopened[0].resolved, false)
  assert.equal(reopened[0].agent, false)
})

test('board lines fold: an item merges, a remove drops it, a frame moves onto a page, pages and the name', () => {
  const item = board({ op: 'item', kind: 'note', x: 1, y: 2, w: 300, h: 200, text: 'a', page: 'p1' })
  const events = [
    item,
    board({ op: 'item', id: item.id, text: 'b' }),
    board({ op: 'item', kind: 'pencil', x: 0, y: 0, w: 10, h: 10, points: [0, 0, 5.4, 9.6] }),
    board({ op: 'move', key: 'home.html', x: 10, y: 20, page: 'p-2abc' }),
    board({ op: 'move', key: 'home.html', x: 30, y: 40 }),
    board({ op: 'page', id: 'p-2abc', title: 'Second' }),
    board({ op: 'page', id: 'p-2abc', title: 'Spare' }),
    board({ op: 'page', id: 'p-3abc', title: 'Gone' }),
    board({ op: 'page', id: 'p-3abc', removed: true }),
    board({ op: 'name', title: 'Renamed' }),
  ]
  const f = foldBoard(events)
  const note = f.items.find((i) => i.kind === 'note')
  assert.deepEqual([note.text, note.x, note.page], ['b', 1, 'p1'])
  assert.deepEqual(f.items.find((i) => i.kind === 'pencil').points, [0, 0, 5, 10])
  assert.deepEqual(f.moved['home.html'], { x: 30, y: 40, page: 'p-2abc' })
  assert.deepEqual(f.pages.map((p) => [p.title, !!p.removed]), [['Spare', false], ['Gone', true]])
  assert.equal(f.name, 'Renamed')
  assert.equal(foldBoard([...events, board({ op: 'remove', id: item.id })]).items.some((i) => i.id === item.id), false)
})

test('makeBoardEvent refuses kinds, page ids and points it does not know', () => {
  assert.throws(() => board({ op: 'item', kind: 'cloud' }), /kind must be one of/)
  assert.throws(() => board({ op: 'move', key: 'a.html', x: 0, y: 0, page: 'Not An Id!' }), /page is not a page id/)
  assert.throws(() => board({ op: 'item', kind: 'pencil', points: 'lots' }), /points is not a list/)
  assert.throws(() => board({ op: 'name', title: '' }), /title is required/)
  assert.equal(board({ op: 'item', kind: 'guide', frame: 'home.html', cols: 12, gutter: 24, margin: 80 }).cols, 12)
})

test('an arrow binds its ends to objects or frames, and an end let go of folds away', () => {
  const box = board({ op: 'item', kind: 'rect', x: 0, y: 0, w: 100, h: 80, text: 'Start' })
  const section = board({ op: 'item', kind: 'section', x: -50, y: -50, w: 900, h: 600, text: 'Plan' })
  const arrow = board({ op: 'item', kind: 'arrow', x: 0, y: 0, w: 10, h: 10, points: [0, 0, 10, 10], from: box.id, to: 'home.html#s-quiz' })
  assert.deepEqual([arrow.from, arrow.to], [box.id, 'home.html#s-quiz'])
  const f = foldBoard([box, section, arrow, board({ op: 'item', id: arrow.id, to: '' })])
  const a = f.items.find((i) => i.id === arrow.id)
  assert.deepEqual([a.from, a.to], [box.id, ''])
  assert.deepEqual(f.items.find((i) => i.id === box.id).text, 'Start')
  assert.equal(f.items.find((i) => i.id === section.id).kind, 'section')
})

test('a comment about a region keeps its box and the objects in it', () => {
  const e = make({ op: 'add', name: 'A', text: 'what is missing here?', frame: null, x: 10, y: 20, agent: true, box: { x: 10.4, y: 20, w: 300, h: -5 }, items: ['b-abcdef', 'home.html'] })
  assert.deepEqual(e.box, { x: 10, y: 20, w: 300, h: 0 })
  assert.deepEqual(e.items, ['b-abcdef', 'home.html'])
  const [t] = foldEvents([e])
  assert.deepEqual([t.box, t.items], [e.box, e.items])
  assert.throws(() => make({ op: 'add', name: 'A', text: 't', frame: null, x: 0, y: 0, items: 'b-abcdef' }), /items is not a list/)
  const plain = make({ op: 'add', name: 'A', text: 't', frame: null, x: 0, y: 0 })
  assert.equal('box' in plain || 'items' in plain, false)
})

test('board objects grouped share a group id, and an empty one ungroups', () => {
  const a = board({ op: 'item', kind: 'note', x: 0, y: 0, w: 10, h: 10 })
  const b = board({ op: 'item', kind: 'rect', x: 20, y: 0, w: 10, h: 10 })
  const grouped = [a, b, board({ op: 'item', id: a.id, group: 'g-abc123def4' }), board({ op: 'item', id: b.id, group: 'g-abc123def4' })]
  assert.deepEqual(foldBoard(grouped).items.map((i) => i.group), ['g-abc123def4', 'g-abc123def4'])
  assert.deepEqual(foldBoard([...grouped, board({ op: 'item', id: a.id, group: '' })]).items.map((i) => i.group), ['', 'g-abc123def4'])
  for (const g of ['x', '"><b>', 'g-ABC123DEF4', 5]) assert.throws(() => board({ op: 'item', id: a.id, group: g }), /group is not an id/)
})

test('a board color is a color, never markup or a style that fetches', () => {
  for (const c of ['#fde68a', 'tomato', 'rgb(1, 2, 3)', 'hsla(10 50% 50% / 0.5)', '']) assert.equal(board({ op: 'item', kind: 'rect', color: c }).color, c)
  for (const c of ['"><img src=x onerror=alert(1)>', 'red;background:url(//x)', 'url(//x)', 'expression(alert(1))']) assert.throws(() => board({ op: 'item', kind: 'arrow', color: c }), /color is not a color/)
})

test('a comment anchor keeps the tag and words of its element, and nothing else', () => {
  const e = make({ op: 'add', name: 'A', text: 't', frame: null, file: 'a.html', x: 0, y: 0, anchor: { path: 'body > 1', dx: 2, dy: 3, tag: 'p', text: '4.8 mi', extra: 'x' } })
  assert.deepEqual(e.anchor, { path: 'body > 1', dx: 2, dy: 3, tag: 'p', text: '4.8 mi' })
  const odd = make({ op: 'add', name: 'A', text: 't', frame: null, file: 'a.html', x: 0, y: 0, anchor: { path: 'body > 1', tag: '<img onerror=x>', text: 7 } })
  assert.deepEqual(odd.anchor, { path: 'body > 1', dx: 0, dy: 0 })
})

test('an empty title size or guide setting is the default again', () => {
  const t = board({ op: 'item', kind: 'title', x: 0, y: 0, size: 48 })
  assert.equal(board({ op: 'item', id: t.id, size: '' }).size, '')
  assert.equal(board({ op: 'item', id: t.id, size: 9999 }).size, 400)
  assert.equal(board({ op: 'item', id: t.id, cols: '' }).cols, '')
  assert.throws(() => board({ op: 'item', id: t.id, size: 'big' }), /size is not a number/)
})

test("FigJam's basic and flowchart outline shapes are shapes the board keeps", () => {
  for (const kind of ['diamond', 'triangle', 'rounded', 'triangle-down', 'pentagon', 'hexagon', 'octagon', 'plus', 'arrow-left', 'arrow-right', 'chevron', 'star', 'speech', 'parallelogram', 'cylinder']) assert.equal(board({ op: 'item', kind, x: 0, y: 0, w: 200, h: 150 }).kind, kind)
  assert.throws(() => board({ op: 'item', kind: 'cloud', x: 0, y: 0 }), /kind must be one of/)
})

test("a stroke's weight and pen: 1 to 60 thick, a highlighter or a marker", () => {
  const p = board({ op: 'item', kind: 'pencil', x: 0, y: 0, points: [0, 0, 10, 10, 20, 0], weight: 24, pen: 'highlight' })
  assert.deepEqual([p.weight, p.pen], [24, 'highlight'])
  assert.equal(board({ op: 'item', id: p.id, weight: 500 }).weight, 60)
  assert.equal(board({ op: 'item', id: p.id, weight: '' }).weight, '')
  assert.throws(() => board({ op: 'item', id: p.id, pen: 'crayon' }), /pen must be/)
})

test("an arrow's heads: at its end, or at both ends", () => {
  const a = board({ op: 'item', kind: 'arrow', x: 0, y: 0, points: [0, 0, 100, 0], ends: 'both' })
  assert.equal(a.ends, 'both')
  assert.equal(board({ op: 'item', id: a.id, ends: '' }).ends, '')
  assert.throws(() => board({ op: 'item', id: a.id, ends: 'start' }), /ends must be/)
  assert.equal(board({ op: 'item', id: a.id, dash: 'dash' }).dash, 'dash')
  assert.throws(() => board({ op: 'item', id: a.id, dash: 'dots' }), /dash must be/)
})

test("a shape's inside: clear or filled", () => {
  const r = board({ op: 'item', kind: 'rect', x: 0, y: 0, w: 100, h: 60, fill: 'solid' })
  assert.equal(r.fill, 'solid')
  assert.equal(board({ op: 'item', id: r.id, fill: '' }).fill, '')
  assert.throws(() => board({ op: 'item', id: r.id, fill: 'striped' }), /fill must be/)
})

test('a stamp keeps its place on what it sits on', () => {
  const st = board({ op: 'item', kind: 'stamp', x: 10, y: 20, w: 48, h: 48, text: '👍', to: 'b-note', dx: 10, dy: 20 })
  assert.equal(st.kind, 'stamp')
  assert.deepEqual([st.to, st.dx, st.dy], ['b-note', 10, 20])
  assert.throws(() => board({ op: 'item', id: st.id, dx: 'left' }), /dx is not a number/)
})

test("a line's route: elbow, curve, or empty for straight; nothing else", () => {
  const l = board({ op: 'item', kind: 'arrow', x: 0, y: 0, points: [0, 0, 100, 50], route: 'elbow' })
  assert.equal(l.route, 'elbow')
  assert.equal(board({ op: 'item', id: l.id, route: 'curve' }).route, 'curve')
  assert.equal(board({ op: 'item', id: l.id, route: '' }).route, '')
  assert.throws(() => board({ op: 'item', id: l.id, route: 'zigzag' }), /route must be/)
})

test('a picture on the board: a file in the folder by its path, never an address elsewhere', () => {
  const pic = makeBoardEvent({ op: 'item', kind: 'image', page: 'p1', src: 'images/swell-chart.png', x: 0, y: 0, w: 300, h: 200 })
  assert.equal(pic.kind, 'image')
  assert.equal(pic.src, 'images/swell-chart.png')
  assert.equal(foldBoard([pic]).items[0].src, 'images/swell-chart.png')
  for (const bad of ['https://example.com/a.png', '../secret.png', '/etc/a.png', 'javascript:alert(1).png', 'images/a.html', 'images/../a.png', '']) {
    assert.throws(() => makeBoardEvent({ op: 'item', kind: 'image', src: bad }), /src is not a picture in the folder/, bad)
  }
})

test('a comment or reply is edited only by the one who wrote it, and says it was', () => {
  const ids = ['c-aaaaaa1', 'r-aaaaaa1']
  const make = (input) => makeEvent(input, { newId: () => ids.shift() })
  const add = make({ op: 'add', name: 'Ana', text: 'Make this brighter', frame: 'home.html', x: 1, y: 2 })
  const reply = make({ op: 'reply', to: add.id, name: 'Ben', text: 'Agreed' })
  const mine = makeEvent({ op: 'edit', to: add.id, name: 'Ana', text: 'Make this the one bright thing' })
  const notMine = makeEvent({ op: 'edit', to: add.id, name: 'Ben', text: 'Leave it' })
  const replyFixed = makeEvent({ op: 'edit', to: reply.id, name: 'Ben', text: 'Agreed, brighter' })
  const [t] = foldEvents([add, reply, mine, notMine, replyFixed])
  assert.equal(t.text, 'Make this the one bright thing')
  assert.equal(t.edited, mine.at)
  assert.equal(t.replies[0].text, 'Agreed, brighter')
  assert.ok(t.replies[0].edited)
  assert.throws(() => makeEvent({ op: 'edit', to: add.id, name: 'Ana', text: '' }), /text/)
})

test('reactions: each name once per emoji, on and off, only the known emoji', () => {
  const add = makeEvent({ op: 'add', name: 'Ana', text: 'Brighter?', frame: 'home.html', x: 1, y: 2 }, { newId: () => 'c-bbbbbb1' })
  const react = (name, emoji, on = true) => makeEvent({ op: 'react', to: add.id, name, emoji, on })
  const [t] = foldEvents([add, react('Ben', '👍'), react('Cy', '👍'), react('Ben', '👍'), react('Ana', '🎉'), react('Cy', '👍', false), react('Ana', '🎉', false)])
  assert.deepEqual(t.reactions, { '👍': ['Ben'] })
  assert.throws(() => react('Ben', '💩'), /emoji must be one of/)
})

test("a board object keeps who made it as `by`, whoever changes it later; its author is shown or not", () => {
  const add = makeBoardEvent({ op: 'item', kind: 'note', page: 'p1', x: 0, y: 0, w: 300, h: 200, text: 'Idea', name: 'Ana' })
  const edit = makeBoardEvent({ op: 'item', id: add.id, text: 'Better idea', author: 'show', name: 'Sam' })
  const [it] = foldBoard([add, edit]).items
  assert.equal(it.by, 'Ana')
  assert.equal(it.name, 'Sam')
  assert.equal(it.author, 'show')
  assert.throws(() => makeBoardEvent({ op: 'item', id: add.id, author: 'yes', name: 'Sam' }), /author must be/)
})

test('a pin is moved only by whoever wrote the thread', () => {
  const add = makeEvent({ op: 'add', name: 'Ana', text: 'Here?', frame: 'home.html', x: 10, y: 20 }, { newId: () => 'c-ccccccc1' })
  const byAna = makeEvent({ op: 'place', to: add.id, name: 'Ana', frame: null, page: 'p1', item: 'b-abcdef1', dx: 5, dy: 6, x: 300, y: 400 })
  const bySam = makeEvent({ op: 'place', to: add.id, name: 'Sam', frame: 'other.html', x: 1, y: 1 })
  const [t] = foldEvents([add, byAna, bySam])
  assert.deepEqual([t.frame, t.page, t.item, t.dx, t.dy, t.x, t.y], [null, 'p1', 'b-abcdef1', 5, 6, 300, 400])
})

test('a voting session begins with its votes each and ends; a vote names its session', () => {
  const on = makeBoardEvent({ op: 'vote', on: true, votes: 3, name: 'Ana' }, { newId: () => 'v-abc1234' })
  assert.deepEqual([on.op, on.on, on.id, on.votes], ['vote', true, 'v-abc1234', 3])
  assert.throws(() => makeBoardEvent({ op: 'vote', on: true, votes: 0 }), /1 to 20/)
  assert.throws(() => makeBoardEvent({ op: 'vote', on: true, votes: 21 }), /1 to 20/)
  const dot = makeBoardEvent({ op: 'item', kind: 'stamp', x: 0, y: 0, w: 28, h: 28, vote: 'v-abc1234', to: 'b-note0001' })
  assert.equal(dot.vote, 'v-abc1234')
  assert.throws(() => makeBoardEvent({ op: 'item', kind: 'stamp', vote: 'nope' }), /vote is not an id/)
  assert.deepEqual(foldBoard([on]).voting, { id: 'v-abc1234', votes: 3, by: 'Ana', at: on.at })
  assert.equal(foldBoard([on, makeBoardEvent({ op: 'vote', on: false })]).voting, null)
  assert.equal(foldBoard([]).voting, null)
})

test('a stamp goes with the note that holds it, and comes back with it', () => {
  const note = { op: 'item', id: 'n1', kind: 'note', x: 0, y: 0 }
  const stamp = { op: 'item', id: 's1', kind: 'stamp', to: 'n1', x: 10, y: 10 }
  const loose = { op: 'item', id: 's2', kind: 'stamp', to: '', x: 500, y: 10 }
  const ids = (events) => foldBoard(events).items.map((i) => i.id).sort()
  assert.deepEqual(ids([note, stamp, loose]), ['n1', 's1', 's2'])
  assert.deepEqual(ids([note, stamp, loose, { op: 'remove', id: 'n1' }]), ['s2'])
  assert.deepEqual(ids([note, stamp, loose, { op: 'remove', id: 'n1' }, note]), ['n1', 's1', 's2'])
})

test('a reply to a thread that was deleted is refused', async () => {
  const { commentRefused } = await import('./events.mjs')
  const add = { op: 'add', id: 'c1', name: 'Ana', text: 'Blue?' }
  assert.equal(commentRefused([add], { op: 'reply', to: 'c1' }), null)
  assert.match(commentRefused([add, { op: 'delete', to: 'c1' }], { op: 'reply', to: 'c1' }), /deleted/)
  assert.equal(commentRefused([], { op: 'add' }), null)
})

test('a change to a deleted board object is refused, unless it makes it anew', async () => {
  const { boardRefused } = await import('./events.mjs')
  const note = { op: 'item', id: 'n1', kind: 'note', x: 0, y: 0 }
  const gone = [note, { op: 'remove', id: 'n1' }]
  assert.equal(boardRefused([note], { op: 'item', id: 'n1', text: 'Hi' }), null)
  assert.match(boardRefused(gone, { op: 'item', id: 'n1', text: 'Hi' }), /deleted/)
  assert.equal(boardRefused(gone, { ...note, text: 'Back' }), null)
  assert.equal(boardRefused(gone, { op: 'remove', id: 'n1' }), null)
})

test('a note, shape or title keeps its text alignment; anything else is refused', () => {
  const add = makeBoardEvent({ op: 'item', kind: 'note', page: 'p1', x: 0, y: 0, w: 200, h: 100, text: 'Hi', name: 'Ana' })
  const edit = makeBoardEvent({ op: 'item', id: add.id, align: 'right', name: 'Ana' })
  assert.equal(foldBoard([add, edit]).items.find((i) => i.id === add.id).align, 'right')
  assert.throws(() => makeBoardEvent({ op: 'item', id: add.id, align: 'justify', name: 'Ana' }), /align must be/)
})

test('a board object keeps how far it is turned, between -180 and 180', () => {
  const add = makeBoardEvent({ op: 'item', kind: 'rect', page: 'p1', x: 0, y: 0, w: 200, h: 100, name: 'Ana' })
  const turn = (rot) => makeBoardEvent({ op: 'item', id: add.id, rot, name: 'Ana' }).rot
  assert.equal(turn(30), 30)
  assert.equal(turn(390), 30)
  assert.equal(turn(-200), 160)
  assert.equal(turn(180), 180)
  assert.equal(turn(-180), 180)
  assert.equal(turn(12.345), 12.3)
  assert.equal(turn(''), '')
  assert.throws(() => turn('left'), /rot must be/)
})

test("a table keeps its cells, rows of words of one length, as FigJam's table", () => {
  const add = board({ op: 'item', kind: 'table', x: 0, y: 0, w: 300, h: 120, cells: [['a', 'b'], ['c', 4]] })
  assert.deepEqual(add.cells, [['a', 'b'], ['c', '4']])
  assert.throws(() => board({ op: 'item', kind: 'table', x: 0, y: 0, cells: [['a', 'b'], ['c']] }), /cells must be rows/)
  assert.throws(() => board({ op: 'item', kind: 'table', x: 0, y: 0, cells: 'a' }), /cells must be rows/)
  assert.throws(() => board({ op: 'item', kind: 'table', x: 0, y: 0, cells: Array.from({ length: 51 }, () => ['x']) }), /cells must be rows/)
})

test('a long prototype is written in pieces no tool has to read whole, and reads back the same', () => {
  const big = '<p>caf\u00e9 \ud83d\ude00 "quoted" \\ back</p>'.repeat(PAYLOAD_PIECE)
  const payload = { title: 'T', files: { 'a.html': big, 'b.html': 'short' }, pages: [] }
  const json = payloadJson(payload)
  assert.ok(!json.includes('<'))
  for (const m of json.matchAll(/"((?:[^"\\]|\\.)*)"/g)) assert.ok(m[1].length <= PAYLOAD_PIECE * 6)
  assert.deepEqual(parsePayload(json), payload)
  assert.deepEqual(parsePayload(JSON.stringify(payload)), payload)
})

test('a data: URI repeated across prototypes is written once and read back where it was', () => {
  const font = `data:font/woff;base64,${'A'.repeat(5000)}`
  const payload = { files: { 'a.html': `<style>@font-face{src:url("${font}")}</style>`, 'b.html': `<img src="${font}">` }, assets: { 's.css': { text: `x{background:url(${font})}` } } }
  const json = payloadJson(payload)
  assert.equal(json.split('A'.repeat(1000)).length - 1, 5)
  assert.deepEqual(parsePayload(json), payload)
})

test('a stylesheet repeated across prototypes is written once, its own data: URIs too, and read back whole', () => {
  const font = `data:font/woff;base64,${'A'.repeat(5000)}`
  const css = `@font-face{src:url("${font}")}\n${'.x{color:red}'.repeat(500)}`
  const payload = { files: { 'a.html': `<style>${css}</style><p>a`, 'b.html': `<style id="s">${css}</style><img src="${font}">` } }
  const json = payloadJson(payload)
  assert.equal(json.split('.x{color:red}'.repeat(100)).length - 1, 5)
  assert.equal(json.split('A'.repeat(1000)).length - 1, 5)
  assert.deepEqual(parsePayload(json), payload)
})
