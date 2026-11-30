// The browser the canvas measures, takes pictures and runs its check with: the Chrome, Edge, Brave or Chromium already
// on the computer, started in the background with no window and driven over its own DevTools connection. Nothing to
// install: Node's own WebSocket (Node 22 and up) talks to it.
//
// Looked for in the usual places for each system; CANVAS_BROWSER, the path to a browser program, is tried first.
//
// Pages offer the few things the canvas and its check do with them, in the same shape: goto, evaluate, screenshot,
// pdf, the mouse and keyboard, clicking and filling by CSS selector (with `:has-text("…")`), and listening for errors.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const MAC = process.platform === 'darwin'

/** Every browser program worth trying on this computer, best first. */
function candidates() {
  const list = [process.env.CANVAS_BROWSER]
  if (process.platform === 'win32') {
    const roots = [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter(Boolean)
    for (const rel of ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'BraveSoftware/Brave-Browser/Application/brave.exe', 'Chromium/Application/chrome.exe'])
      for (const root of roots) list.push(path.join(root, rel))
  } else if (MAC) {
    for (const dir of ['/Applications', path.join(os.homedir(), 'Applications')])
      for (const app of ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']) list.push(path.join(dir, `${app}.app`, 'Contents', 'MacOS', app))
  } else {
    for (const dir of (process.env.PATH ?? '').split(path.delimiter))
      for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser'])
        list.push(path.join(dir, name))
  }
  return [...new Set(list.filter(Boolean))].filter((p) => {
    try {
      return fs.statSync(p).isFile()
    } catch {
      return false
    }
  })
}

/** `{ browser, via }`, or a thrown error saying what it looked for. */
export async function launchBrowser() {
  if (typeof WebSocket !== 'function') throw new Error(`Node ${process.versions.node} is too old to drive a browser: it needs Node 22 or newer`)
  const found = candidates()
  if (!found.length) throw new Error('No Chrome, Edge, Brave or Chromium was found on this computer. Install one, or set CANVAS_BROWSER to the path of one.')
  const tried = []
  for (const exe of found) {
    try {
      return { browser: await Browser.start(exe), via: exe }
    } catch (e) {
      tried.push(`${exe}: ${e.message.split('\n')[0]}`)
    }
  }
  throw new Error(`No browser could be started.\n  ${tried.join('\n  ')}`)
}

class Browser {
  static async start(exe) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-canvas-browser-'))
    const proc = spawn(exe, [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--mute-audio',
      '--hide-scrollbars', '--force-color-profile=srgb', '--disable-features=Translate,MediaRouter',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    const wsUrl = await new Promise((resolve, reject) => {
      let text = ''
      const timer = setTimeout(() => reject(new Error('it did not open its DevTools connection within 20 s')), 20000)
      proc.stderr.on('data', (d) => {
        text += d
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(text)
        if (m) {
          clearTimeout(timer)
          resolve(m[1])
        }
      })
      proc.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`it stopped at once (${code}) ${text.trim().split('\n').pop() ?? ''}`))
      })
      proc.once('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
    }).catch((e) => {
      proc.kill()
      fs.rmSync(dir, { recursive: true, force: true })
      throw e
    })
    const ws = new WebSocket(wsUrl)
    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = () => reject(new Error('its DevTools connection would not open'))
    })
    return new Browser(proc, ws, dir)
  }

  constructor(proc, ws, dir) {
    this.proc = proc
    this.ws = ws
    this.dir = dir
    this.next = 1
    this.waiting = new Map()
    this.sessions = new Map()
    ws.onmessage = (m) => {
      const msg = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString())
      if (msg.id) {
        const w = this.waiting.get(msg.id)
        if (!w) return
        this.waiting.delete(msg.id)
        if (msg.error) w.reject(new Error(`${w.method}: ${msg.error.message}`))
        else w.resolve(msg.result)
      } else if (msg.sessionId) this.sessions.get(msg.sessionId)?._event(msg.method, msg.params)
    }
    ws.onclose = () => {
      for (const w of this.waiting.values()) w.reject(new Error('the browser closed'))
      this.waiting.clear()
    }
  }

  send(method, params = {}, sessionId) {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, method })
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  /** A page in a context of its own, with its own storage. */
  async newPage({ viewport = { width: 1280, height: 720 }, deviceScaleFactor = 1 } = {}) {
    const { browserContextId } = await this.send('Target.createBrowserContext', { disposeOnDetach: true })
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId })
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true })
    const page = new Page(this, sessionId, targetId, browserContextId)
    this.sessions.set(sessionId, page)
    await Promise.all([page.cmd('Page.enable'), page.cmd('Runtime.enable'), page.cmd('Emulation.setFocusEmulationEnabled', { enabled: true })])
    page.dsf = deviceScaleFactor
    await page.setViewportSize(viewport)
    return page
  }

  async close() {
    await this.send('Browser.close').catch(() => {})
    this.ws.close()
    await new Promise((r) => (this.proc.exitCode != null ? r() : (this.proc.once('exit', r), setTimeout(r, 3000))))
    this.proc.kill()
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(this.dir, { recursive: true, force: true })
        break
      } catch {
        await new Promise((r) => setTimeout(r, 200))
      }
    }
  }
}

// ── in the page ──
// Each runs in the page, so they take nothing from this file but each other (findAll is handed to the rest).
/** Every element a selector names, in the page or in an iframe of it, and how the iframe's inside maps to the page. */
function findAll(sel, frameSel) {
  let doc = document
  let off = { x: 0, y: 0, k: 1 }
  if (frameSel) {
    const fr = document.querySelector(frameSel)
    if (!fr?.contentDocument) return { els: [], off }
    const r = fr.getBoundingClientRect()
    const k = fr.clientWidth ? r.width / fr.clientWidth : 1
    off = { x: r.left + fr.clientLeft * k, y: r.top + fr.clientTop * k, k }
    doc = fr.contentDocument
  }
  const m = /^(.*?):has-text\("(.*)"\)$/.exec(sel)
  let els = [...doc.querySelectorAll(m ? m[1] : sel)]
  if (m) els = els.filter((e) => e.textContent.includes(m[2]))
  return { els, off }
}
/** The middle of the element on screen, scrolled into view first; null when there is none, false when it has no size. */
function pointOf(sel, frameSel, index) {
  const { els, off } = findAll(sel, frameSel)
  const el = els[index]
  if (!el) return null
  el.scrollIntoView?.({ block: 'center', inline: 'center' })
  const r = el.getBoundingClientRect()
  if (!r.width && !r.height) return false
  return { x: off.x + (r.left + r.width / 2) * off.k, y: off.y + (r.top + r.height / 2) * off.k }
}

const MODS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
const NAMED = {
  Escape: [27], Enter: [13, '\r'], Tab: [9], Backspace: [8], Delete: [46], Home: [36], End: [35], PageUp: [33], PageDown: [34], Insert: [45],
  ArrowLeft: [37], ArrowUp: [38], ArrowRight: [39], ArrowDown: [40], Shift: [16, '', 'ShiftLeft'], Control: [17, '', 'ControlLeft'],
  Alt: [18, '', 'AltLeft'], Meta: [91, '', 'MetaLeft'], Space: [32, ' '],
}
const PUNCT = { ' ': [32, 'Space'], '[': [219, 'BracketLeft'], ']': [221, 'BracketRight'], ',': [188, 'Comma'], '.': [190, 'Period'], '<': [188, 'Comma'], '>': [190, 'Period'], '/': [191, 'Slash'], '\\': [220, 'Backslash'], ';': [186, 'Semicolon'], "'": [222, 'Quote'], '-': [189, 'Minus'], '=': [187, 'Equal'], '`': [192, 'Backquote'] }
/** What a key is called to the page: its key, code, Windows key code and the text it types. */
function keyOf(name, shift) {
  if (NAMED[name]) {
    const [vk, text = '', code = name] = NAMED[name]
    return { key: name === 'Space' ? ' ' : name, code, vk, text }
  }
  if (name.length === 1) {
    if (/[a-z]/i.test(name)) {
      const ch = shift ? name.toUpperCase() : name
      return { key: ch, code: `Key${name.toUpperCase()}`, vk: name.toUpperCase().charCodeAt(0), text: ch }
    }
    if (/\d/.test(name)) return { key: name, code: `Digit${name}`, vk: name.charCodeAt(0), text: name }
    const [vk = 0, code = ''] = PUNCT[name] ?? []
    return { key: name, code, vk, text: name }
  }
  return { key: name, code: name, vk: 0, text: '' }
}
// On a Mac the editing a shortcut does is named to the browser, as a person's Mac does it.
const MAC_COMMANDS = { 'Meta+a': 'selectAll', 'Meta+c': 'copy', 'Meta+x': 'cut', 'Meta+v': 'paste', 'Meta+z': 'undo', 'Meta+Shift+z': 'redo', 'Shift+Home': 'moveToBeginningOfLineAndModifySelection', 'Shift+End': 'moveToEndOfLineAndModifySelection' }

class Page {
  constructor(browser, sessionId, targetId, contextId) {
    Object.assign(this, { browser, sessionId, targetId, contextId })
    this.listeners = {}
    this.waits = new Set()
    this.media = {}
    this.routes = []
    this.bindings = new Map()
    this.mods = 0
    this.at = { x: 0, y: 0 }
    this.mouse = {
      move: (x, y, { steps = 1 } = {}) => this._move(x, y, steps),
      down: () => this._mouse('mousePressed', 1),
      up: () => this._mouse('mouseReleased', 1),
      click: async (x, y) => {
        await this._move(x, y, 1)
        await this._mouse('mousePressed', 1)
        await this._mouse('mouseReleased', 1)
      },
      dblclick: async (x, y) => {
        await this._move(x, y, 1)
        for (const n of [1, 2]) {
          await this._mouse('mousePressed', n)
          await this._mouse('mouseReleased', n)
        }
      },
      wheel: (dx, dy) => this.cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x: this.at.x, y: this.at.y, deltaX: dx, deltaY: dy, modifiers: this.mods }),
    }
    this.keyboard = {
      down: (k) => this._key(k, 'down'),
      up: (k) => this._key(k, 'up'),
      press: (combo) => this._press(combo),
      type: async (text) => {
        for (const ch of text) {
          const k = keyOf(ch, false)
          await this.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: k.code, windowsVirtualKeyCode: k.vk, text: ch, unmodifiedText: ch, modifiers: this.mods })
          await this.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: k.code, windowsVirtualKeyCode: k.vk, modifiers: this.mods })
        }
      },
    }
  }

  cmd(method, params) {
    return this.browser.send(method, params, this.sessionId)
  }

  on(name, fn) {
    ;(this.listeners[name] ??= []).push(fn)
    // Every request the page makes, told as it is sent.
    if (name === 'request' && this.listeners.request.length === 1) this.cmd('Network.enable').catch(() => {})
  }

  _emit(name, value) {
    for (const fn of this.listeners[name] ?? []) fn(value)
  }

  _event(method, params) {
    for (const w of [...this.waits]) if (w.method === method) w.done(params)
    if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails
      const text = d.exception?.description ?? d.exception?.value ?? d.text
      this._emit('pageerror', new Error(String(text).split('\n')[0].replace(/^Uncaught\s+/, '').replace(/^\w*Error: /, '')))
    } else if (method === 'Runtime.consoleAPICalled') {
      const text = params.args.map((a) => (a.value !== undefined ? String(a.value) : a.description ?? '')).join(' ')
      this._emit('console', { type: () => params.type, text: () => text })
    } else if (method === 'Page.javascriptDialogOpening') {
      const answer = (accept, promptText) => this.cmd('Page.handleJavaScriptDialog', { accept, ...(promptText != null ? { promptText } : {}) }).catch(() => {})
      if (this.listeners.dialog?.length) this._emit('dialog', { accept: (v) => answer(true, v), dismiss: () => answer(false), message: () => params.message })
      else answer(false)
    } else if (method === 'Fetch.requestPaused') {
      const url = params.request.url
      const route = {
        request: () => ({ url: () => url }),
        abort: () => this.cmd('Fetch.failRequest', { requestId: params.requestId, errorReason: 'Failed' }).catch(() => {}),
        continue: () => this.cmd('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {}),
      }
      const hit = this.routes.find((r) => (r.pattern instanceof RegExp ? r.pattern.test(url) : true))
      if (hit) hit.handler(route)
      else route.continue()
    } else if (method === 'Network.requestWillBeSent') {
      this._emit('request', { url: () => params.request.url })
    } else if (method === 'Runtime.bindingCalled') {
      const fn = this.bindings.get(params.name)
      if (!fn) return
      const { id, args } = JSON.parse(params.payload)
      Promise.resolve()
        .then(() => fn(...args))
        .then((v) => this.cmd('Runtime.evaluate', { contextId: params.executionContextId, expression: `window.__dcAnswers[${id}](${JSON.stringify(v ?? null)})` }))
        .catch(() => {})
    }
  }

  /** The next event of that name, or a throw after `timeout` ms. */
  _waitFor(method, timeout = 30000) {
    let w
    const p = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waits.delete(w)
        reject(new Error(`timed out after ${timeout} ms waiting for ${method}`))
      }, timeout)
      w = { method, done: (params) => { clearTimeout(timer); this.waits.delete(w); resolve(params) } }
      this.waits.add(w)
    })
    p.cancel = () => this.waits.delete(w)
    return p
  }

  async goto(url, { timeout = 30000 } = {}) {
    const loaded = this._waitFor('Page.loadEventFired', timeout)
    loaded.catch(() => {})
    const r = await this.cmd('Page.navigate', { url })
    if (r.errorText) {
      loaded.cancel()
      throw new Error(`${url}: ${r.errorText}`)
    }
    // Only a hash changed: the same document, with no load to wait for.
    if (!r.loaderId) return loaded.cancel()
    await loaded
  }

  async reload({ timeout = 30000 } = {}) {
    const loaded = this._waitFor('Page.loadEventFired', timeout)
    await this.cmd('Page.reload')
    await loaded
  }

  async evaluate(fn, arg) {
    const expression = typeof fn === 'string' ? fn : `(${fn})(${arg === undefined ? '' : JSON.stringify(arg)})`
    const r = await this.cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0])
    return r.result.value
  }

  /** A function from the in-page helpers above, run with findAll beside it. */
  _run(fn, ...args) {
    return this.evaluate(`(() => { const findAll = ${findAll}; return (${fn})(...${JSON.stringify(args)}) })()`)
  }

  async waitForFunction(fn, arg, { timeout = 30000 } = {}) {
    const end = Date.now() + timeout
    for (;;) {
      if (await this.evaluate(fn, arg ?? undefined).catch(() => false)) return
      if (Date.now() > end) throw new Error(`timed out after ${timeout} ms waiting for the page`)
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  waitForTimeout(ms) {
    return new Promise((r) => setTimeout(r, ms))
  }

  async setViewportSize({ width, height }) {
    this.viewport = { width, height }
    await this.cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: this.dsf ?? 1, mobile: false })
  }

  async emulateMedia({ media, colorScheme } = {}) {
    if (media !== undefined) this.media.media = media
    if (colorScheme !== undefined) this.media.colorScheme = colorScheme
    await this.cmd('Emulation.setEmulatedMedia', { media: this.media.media ?? '', features: this.media.colorScheme ? [{ name: 'prefers-color-scheme', value: this.media.colorScheme }] : [] })
  }

  /** Requests whose address matches (a RegExp, or any other pattern for every request) go to the handler. */
  async route(pattern, handler) {
    this.routes.push({ pattern, handler })
    if (this.routes.length === 1) await this.cmd('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  }

  async addInitScript(fn, arg) {
    await this.cmd('Page.addScriptToEvaluateOnNewDocument', { source: typeof fn === 'string' ? fn : `(${fn})(${arg === undefined ? '' : JSON.stringify(arg)})` })
  }

  /** `window[name](...args)` in the page answers with `fn(...args)` here. */
  async exposeFunction(name, fn) {
    const binding = `__dcBinding_${name}`
    this.bindings.set(binding, fn)
    await this.cmd('Runtime.addBinding', { name: binding })
    const source = `(() => { let n = 0; window.__dcAnswers ??= {}; window[${JSON.stringify(name)}] = (...args) => new Promise((resolve) => { const id = Date.now() * 1000 + n++; window.__dcAnswers[id] = (v) => { delete window.__dcAnswers[id]; resolve(v) }; window[${JSON.stringify(binding)}](JSON.stringify({ id, args })) }) })()`
    await this.addInitScript(source)
    await this.evaluate(source).catch(() => {})
  }

  async screenshot({ path: file, type = 'png', quality, fullPage, clip } = {}) {
    let area = clip
    if (!area && fullPage) {
      const m = await this.cmd('Page.getLayoutMetrics')
      const size = m.cssContentSize ?? m.contentSize
      area = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height) }
    }
    const r = await this.cmd('Page.captureScreenshot', { format: type, ...(type === 'jpeg' && quality ? { quality } : {}), ...(area ? { clip: { ...area, scale: 1 }, captureBeyondViewport: true } : {}) })
    const buf = Buffer.from(r.data, 'base64')
    if (file) fs.writeFileSync(file, buf)
    return buf
  }

  async pdf({ width, height, printBackground = false, pageRanges = '', margin = {} } = {}) {
    const inch = (v) => (v == null ? undefined : Number.parseFloat(v) / 96)
    const r = await this.cmd('Page.printToPDF', {
      paperWidth: inch(width), paperHeight: inch(height), printBackground, pageRanges, preferCSSPageSize: false,
      marginTop: inch(margin.top ?? 0), marginBottom: inch(margin.bottom ?? 0), marginLeft: inch(margin.left ?? 0), marginRight: inch(margin.right ?? 0),
    })
    return Buffer.from(r.data, 'base64')
  }

  /** The first element a selector names, with a picture of just it; null when there is none. */
  async $(sel) {
    const there = await this._run((s) => findAll(s).els.length > 0, sel)
    if (!there) return null
    return {
      screenshot: async (how = {}) => {
        const clip = await this._run((s) => {
          const r = findAll(s).els[0]?.getBoundingClientRect()
          return r ? { x: r.left + scrollX, y: r.top + scrollY, width: Math.max(1, r.width), height: Math.max(1, r.height) } : null
        }, sel)
        if (!clip) throw new Error(`${sel} is gone`)
        return this.screenshot({ ...how, clip })
      },
    }
  }

  locator(sel) {
    return new Locator(this, sel, null, 0)
  }

  frameLocator(frameSel) {
    return { locator: (sel) => new Locator(this, sel, frameSel, 0) }
  }

  click(sel, opts) {
    return this.locator(sel).click(opts)
  }

  fill(sel, text) {
    return this.locator(sel).fill(text)
  }

  press(sel, key) {
    return this.locator(sel).press(key)
  }

  async textContent(sel, { timeout = 5000 } = {}) {
    const end = Date.now() + timeout
    for (;;) {
      const t = await this._run((s) => { const el = findAll(s).els[0]; return el ? el.textContent : undefined }, sel)
      if (t !== undefined) return t
      if (Date.now() > end) throw new Error(`no ${sel} on the page`)
      await this.waitForTimeout(100)
    }
  }

  async close() {
    this.browser.sessions.delete(this.sessionId)
    await this.browser.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {})
    await this.browser.send('Target.disposeBrowserContext', { browserContextId: this.contextId }).catch(() => {})
  }

  async _move(x, y, steps) {
    const from = this.at
    for (let i = 1; i <= steps; i++) {
      this.at = { x: from.x + ((x - from.x) * i) / steps, y: from.y + ((y - from.y) * i) / steps }
      await this.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: this.at.x, y: this.at.y, modifiers: this.mods, buttons: this.pressed ? 1 : 0, ...(this.pressed ? { button: 'left' } : {}) })
    }
  }

  async _mouse(type, clickCount) {
    this.pressed = type === 'mousePressed'
    await this.cmd('Input.dispatchMouseEvent', { type, x: this.at.x, y: this.at.y, button: 'left', buttons: this.pressed ? 1 : 0, clickCount, modifiers: this.mods })
  }

  async _key(name, dir, commands) {
    if (name === 'ControlOrMeta') name = MAC ? 'Meta' : 'Control'
    const k = keyOf(name, !!(this.mods & MODS.Shift))
    if (dir === 'down' && MODS[name]) this.mods |= MODS[name]
    if (dir === 'up' && MODS[name]) this.mods &= ~MODS[name]
    // A key held with Control, Alt or Meta types nothing, as on a keyboard.
    const text = dir === 'down' && !(this.mods & (MODS.Control | MODS.Alt | MODS.Meta)) ? k.text : ''
    await this.cmd('Input.dispatchKeyEvent', {
      type: dir === 'up' ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk,
      ...(text ? { text, unmodifiedText: text } : {}), modifiers: this.mods, ...(commands ? { commands } : {}),
    })
  }

  async _press(combo) {
    const parts = combo.split('+').map((p, i, all) => (p === '' && i === all.length - 1 ? '+' : p)).filter(Boolean)
    const key = parts.pop()
    const mods = parts.map((m) => (m === 'ControlOrMeta' ? (MAC ? 'Meta' : 'Control') : m))
    for (const m of mods) await this._key(m, 'down')
    const named = MAC ? MAC_COMMANDS[[...mods, key.length === 1 ? key.toLowerCase() : key].join('+')] : null
    await this._key(key, 'down', named ? [named] : undefined)
    await this._key(key, 'up')
    for (const m of mods.reverse()) await this._key(m, 'up')
  }
}

class Locator {
  constructor(page, sel, frameSel, index) {
    Object.assign(this, { page, sel, frameSel, index })
  }

  first() {
    return new Locator(this.page, this.sel, this.frameSel, 0)
  }

  count() {
    return this.page._run((s, f) => findAll(s, f).els.length, this.sel, this.frameSel)
  }

  isDisabled() {
    return this.page._run((s, f, i) => !!findAll(s, f).els[i]?.disabled, this.sel, this.frameSel, this.index)
  }

  /** Where to press it, once it is there with a size, or a throw after `timeout` ms. */
  async point(timeout = 10000) {
    const end = Date.now() + timeout
    for (;;) {
      const p = await this.page._run(pointOf, this.sel, this.frameSel, this.index)
      if (p) return p
      if (Date.now() > end) throw new Error(`${this.sel} ${p === false ? 'has no size' : 'is not on the page'}`)
      await this.page.waitForTimeout(100)
    }
  }

  async click({ timeout, trial } = {}) {
    const p = await this.point(timeout)
    if (!trial) await this.page.mouse.click(p.x, p.y)
  }

  async _focus() {
    await this.point()
    await this.page._run((s, f, i) => {
      const el = findAll(s, f).els[i]
      el.focus()
      if (typeof el.select === 'function') el.select()
      else getSelection().selectAllChildren(el)
    }, this.sel, this.frameSel, this.index)
  }

  async fill(text) {
    await this._focus()
    if (text) await this.page.cmd('Input.insertText', { text })
    else await this.page.keyboard.press('Delete')
  }

  async press(key) {
    await this.point()
    await this.page._run((s, f, i) => findAll(s, f).els[i].focus(), this.sel, this.frameSel, this.index)
    await this.page.keyboard.press(key)
  }
}
