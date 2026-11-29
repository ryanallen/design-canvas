#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'plugins', 'design-canvas')
const target = path.join(root, '.dev', 'plugin-dist', 'design-canvas')

fs.rmSync(target, { recursive: true, force: true })
fs.mkdirSync(target, { recursive: true })
fs.cpSync(source, target, { recursive: true })

const manifest = JSON.parse(fs.readFileSync(path.join(target, 'plugin.json'), 'utf8'))
if (manifest.name !== 'design-canvas' || !fs.existsSync(path.join(target, 'mcp.json'))) {
  throw new Error('The Design Canvas plugin package is incomplete')
}
console.log(target)
