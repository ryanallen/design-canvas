// The page's own code is one long scope per file: a second function of the same name silently replaces the first
// everywhere, so each name is declared once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'runtime')

test('no runtime file declares the same function twice', () => {
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const names = [...fs.readFileSync(path.join(dir, name), 'utf8').matchAll(/^\s*(?:async\s+)?function\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1])
    const twice = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))]
    assert.deepEqual(twice, [], `${name} declares ${twice.join(', ')} more than once`)
  }
})
