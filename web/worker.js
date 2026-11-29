import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import sanitizeHtml from 'sanitize-html'
import template from '../play/index.html'
import { makeBoardEvent, makeEvent } from '../scripts/lib/events.mjs'

const MARK = '<script type="application/json" id="rc-data">'
const start = template.indexOf(MARK) + MARK.length
const end = template.indexOf('</script>', start)
if (start < MARK.length || end < 0) throw new Error('The canvas template has no data block')
const base = JSON.parse(template.slice(start, end))
const MAX_BODY = 2_500_000
const MAX_PAGE = 250_000
const NAME = /^[a-z0-9][a-z0-9._-]{0,79}\.html$/i
const ID = /^[a-zA-Z0-9_-]{20,40}$/
const SITE = 'https://ryanallen.com'
const API = 'https://design-canvas-web.norml.workers.dev'
const allowedOrigin = (origin) => origin === SITE || origin === API
const safeTitle = (text) => String(text ?? '').trim().slice(0, 120) || 'Untitled canvas'
const slug = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 55) || 'page'
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } })
const error = (message, status = 400) => json({ error: message }, status)
const publicUrl = (id) => `${API}/c/${id}`

// Shared canvases contain static HTML and CSS. Scripts, event handlers, forms, embeds and
// navigation tricks are removed before the canvas is served from a public address.
const cleanPage = (html) => {
  if (typeof html !== 'string' || html.length > MAX_PAGE) throw new Error('Each page must be HTML under 250 KB')
  return sanitizeHtml(html, {
    allowedTags: ['style', 'main', 'section', 'article', 'header', 'footer', 'nav', 'aside', 'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'img', 'picture', 'source', 'figure', 'figcaption', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'small', 'blockquote', 'pre', 'code', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'button', 'label', 'input', 'textarea'],
    allowedAttributes: {
      '*': ['class', 'id', 'style', 'title', 'aria-*', 'data-name', 'data-locked'],
      a: ['href', 'target', 'rel'], img: ['src', 'alt', 'width', 'height'], source: ['src', 'srcset', 'type'],
      input: ['type', 'value', 'placeholder', 'checked', 'disabled'], textarea: ['placeholder', 'disabled'],
      button: ['type', 'disabled'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan']
    },
    allowedSchemes: ['https', 'mailto'],
    allowedSchemesByTag: { img: ['https', 'data'], source: ['https', 'data'] },
    allowProtocolRelative: false,
    parseStyleAttributes: false,
    allowVulnerableTags: true,
    transformTags: { a: (_, attrs) => ({ tagName: 'a', attribs: { ...attrs, rel: 'noopener noreferrer' } }) },
    exclusiveFilter: (frame) => frame.tag === 'style' && /@import|url\s*\(|expression\s*\(|-moz-binding|behavior\s*:/i.test(frame.text ?? '')
  })
}

const cleanLines = (lines) => {
  if (lines == null) return []
  if (!Array.isArray(lines) || lines.length > 1000) throw new Error('Too many board or comment changes')
  return lines.map((line) => {
    if (typeof line !== 'string' || line.length > 12_000) throw new Error('Invalid canvas change')
    const match = /^<!-- (board|comment) (\{.*\}) -->$/.exec(line)
    if (!match) throw new Error('Invalid canvas change')
    const input = JSON.parse(match[2])
    const now = input.at && !Number.isNaN(Date.parse(input.at)) ? new Date(input.at) : new Date()
    const newId = () => input.id
    const event = match[1] === 'board' ? makeBoardEvent(input, { now, newId }) : makeEvent(input, { now, newId })
    return { kind: match[1], event }
  })
}

const normalize = (input) => {
  const title = safeTitle(input?.title)
  const pages = input?.pages
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 8) throw new Error('Use one to eight HTML pages')
  const used = new Set()
  const clean = pages.map((page, i) => {
    const name = safeTitle(page?.name || `Page ${i + 1}`)
    let file = page?.file && NAME.test(page.file) ? page.file : `${slug(name)}.html`
    while (used.has(file)) file = `${slug(name)}-${i + 1}.html`
    if (!NAME.test(file)) throw new Error('Invalid page name')
    used.add(file)
    return { name, file, html: cleanPage(page?.html), w: Math.max(320, Math.min(1920, Number(page?.width) || 1440)), h: Math.max(360, Math.min(3000, Number(page?.height) || 900)) }
  })
  return { title, pages: clean, lines: cleanLines(input?.lines) }
}

const canvasHtml = (project, id) => {
  const payload = { ...base, key: `shared:${id}`, title: project.title, builtAt: new Date().toISOString(),
    pages: [{ id: 'p1', title: project.title, sections: [{ title: project.title, sub: '', groups: [{ kind: 'flat', frames: project.pages.map((p) => ({ file: p.file, hash: '', label: p.name, w: p.w, h: p.h })) }] }] }],
    loose: [], files: Object.fromEntries(project.pages.map((p) => [p.file, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${p.name.replace(/[<>&"]/g, '')}</title></head><body>${p.html}</body></html>`])),
    meta: Object.fromEntries(project.pages.map((p) => [p.file, { levers: [], fluid: false, play: false }])),
    assets: {}, comments: null, room: null, url: publicUrl(id), play: true, links: [{ text: 'About', href: `${SITE}/design-canvas/` }, { text: 'Create', href: `${SITE}/design-canvas/create/` }], serve: false }
  const data = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
  const lines = project.lines.map(({ kind, event }) => `<!-- ${kind} ${JSON.stringify(event).replace(/--/g, '-\\u002d')} -->\n`).join('')
  const page = (template.slice(0, start) + data + template.slice(end)).replace(/^<!-- (?:board|comment|edit) \{.*\} -->\r?\n/gm, '')
  return page.replace(/<\/body>\s*<\/html>\s*$/i, `${lines}</body></html>`)
}

async function save(env, input, request) {
  const project = normalize(input)
  const ip = request.headers.get('cf-connecting-ip') || 'unknown'
  const gate = await env.RATES.get(env.RATES.idFromName(ip)).fetch('https://rate/check', { method: 'POST' })
  if (!gate.ok) throw new Error('Too many canvases from this connection. Try again later.')
  const id = crypto.randomUUID().replace(/-/g, '')
  const response = await env.CANVASES.get(env.CANVASES.idFromName(id)).fetch('https://canvas/store', { method: 'PUT', body: JSON.stringify(project) })
  if (!response.ok) throw new Error('The canvas could not be saved')
  return { id, url: publicUrl(id), title: project.title, pages: project.pages.map(({ name }) => name), expiresInDays: 365 }
}

async function read(env, id) {
  if (!ID.test(id)) return null
  const response = await env.CANVASES.get(env.CANVASES.idFromName(id)).fetch('https://canvas/read')
  return response.ok ? response.json() : null
}

function mcp(env, request) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'design-canvas', version: '1.0.0' }, { instructions: 'Create shareable Design Canvas boards from static HTML prototypes. The saved link is public and immutable. Tell the user that scripts and embeds are removed from public pages.' })
    server.registerTool('create_canvas', {
      title: 'Create a Design Canvas',
      description: 'Use when the user wants to compare, present or share one to eight HTML page designs on a visual canvas. Creates a public, immutable link. Do not use for private content or interactive scripts.',
      inputSchema: z.object({ title: z.string().max(120), pages: z.array(z.object({ name: z.string().max(120), html: z.string().max(MAX_PAGE), width: z.number().optional(), height: z.number().optional() })).min(1).max(8) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    }, async (args) => {
      try { const result = await save(env, args, request); return { content: [{ type: 'text', text: `Open the canvas: ${result.url}` }], structuredContent: result } }
      catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] } }
    })
    server.registerTool('read_canvas', {
      title: 'Read a Design Canvas',
      description: 'Use when the user provides a public Design Canvas link and asks to review its HTML pages before revising or discussing them.',
      inputSchema: z.object({ id: z.string().regex(ID) }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true }
    }, async ({ id }) => {
      const project = await read(env, id)
      return project ? { content: [{ type: 'text', text: JSON.stringify(project) }], structuredContent: project } : { isError: true, content: [{ type: 'text', text: 'Canvas not found' }] }
    })
    server.registerTool('revise_canvas', {
      title: 'Revise a Design Canvas',
      description: 'Use when the user asks to change a public Design Canvas. Loads the source canvas, creates a new public link, and leaves the original unchanged.',
      inputSchema: z.object({ id: z.string().regex(ID), title: z.string().max(120).optional(), pages: z.array(z.object({ name: z.string().max(120), html: z.string().max(MAX_PAGE), width: z.number().optional(), height: z.number().optional() })).min(1).max(8) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    }, async ({ id, title, pages }) => {
      try {
        const before = await read(env, id)
        if (!before) return { isError: true, content: [{ type: 'text', text: 'Canvas not found' }] }
        const result = await save(env, { title: title ?? before.title, pages, lines: before.lines.map(({ kind, event }) => `<!-- ${kind} ${JSON.stringify(event)} -->`) }, request)
        return { content: [{ type: 'text', text: `Open the revised canvas: ${result.url}` }], structuredContent: result }
      } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] } }
    })
    return server
  })
  return handler.fetch(request)
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/.well-known/openai-apps-challenge' && request.method === 'GET') {
      return env.OPENAI_APPS_CHALLENGE ? new Response(env.OPENAI_APPS_CHALLENGE, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }) : new Response('Not found', { status: 404 })
    }
    if (url.pathname === '/mcp') return mcp(env, request)
    const admin = /^\/admin\/canvas\/([a-zA-Z0-9_-]{20,40})$/.exec(url.pathname)
    if (admin && request.method === 'DELETE') {
      if (!env.ADMIN_TOKEN || request.headers.get('authorization') !== `Bearer ${env.ADMIN_TOKEN}`) return error('Not found', 404)
      return env.CANVASES.get(env.CANVASES.idFromName(admin[1])).fetch('https://canvas/delete', { method: 'DELETE' })
    }
    if (url.pathname === '/api/canvases' && request.method === 'OPTIONS') {
      const origin = request.headers.get('origin')
      return allowedOrigin(origin) ? new Response(null, { status: 204, headers: { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'vary': 'Origin' } }) : error('This page cannot save a canvas', 403)
    }
    if (url.pathname === '/api/canvases' && request.method === 'POST') {
      const origin = request.headers.get('origin')
      if (!allowedOrigin(origin)) return error('Open Design Canvas to save a canvas', 403)
      const cors = { 'access-control-allow-origin': origin, 'vary': 'Origin' }
      if (Number(request.headers.get('content-length')) > MAX_BODY) return json({ error: 'Canvas is too large' }, 413, cors)
      try {
        const body = await request.text()
        if (body.length > MAX_BODY) return json({ error: 'Canvas is too large' }, 413, cors)
        return json(await save(env, JSON.parse(body), request), 201, cors)
      } catch (e) { return json({ error: e.message }, 400, cors) }
    }
    const match = /^\/c\/([a-zA-Z0-9_-]{20,40})\/?$/.exec(url.pathname)
    if (match && request.method === 'GET') {
      const project = await read(env, match[1])
      if (!project) return error('Canvas not found', 404)
      return new Response(canvasHtml(project, match[1]), { headers: {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer',
        'content-security-policy': "base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data: https:; connect-src 'self'"
      } })
    }
    if (url.pathname === '/health') return json({ ok: true })
    return error('Not found', 404)
  }
}

export class Canvas {
  constructor(ctx) { this.ctx = ctx }
  async fetch(req) {
    if (req.method === 'DELETE') { await this.ctx.storage.deleteAll(); return new Response(null, { status: 204 }) }
    if (req.method === 'PUT') {
      if (await this.ctx.storage.get('project')) return error('Canvas already exists', 409)
      await this.ctx.storage.put('project', { ...(await req.json()), expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000 })
      await this.ctx.storage.setAlarm(Date.now() + 365 * 24 * 60 * 60 * 1000)
      return json({ saved: true }, 201)
    }
    const project = await this.ctx.storage.get('project')
    return project && project.expiresAt > Date.now() ? json(project) : error('Canvas not found', 404)
  }
  async alarm() { await this.ctx.storage.deleteAll() }
}

export class RateGate {
  constructor(ctx) { this.ctx = ctx }
  async fetch() {
    const now = Date.now()
    const then = await this.ctx.storage.get('window')
    const count = then && now - then.at < 3_600_000 ? then.count + 1 : 1
    if (count > 30) return error('Rate limit', 429)
    await this.ctx.storage.put('window', { at: then && now - then.at < 3_600_000 ? then.at : now, count })
    await this.ctx.storage.setAlarm(now + 3_600_000)
    return json({ remaining: 30 - count })
  }
  async alarm() { await this.ctx.storage.deleteAll() }
}
