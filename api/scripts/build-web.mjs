// Builds the quiz app for production: one script and one stylesheet, minified, with a hash of the
// content in every file name (assets/main-3F9A1C2B.js). A changed file gets a new name, so browsers
// and Cloudflare can keep each file forever, and a deploy can never mix old scripts with a new page.
//
//   node scripts/build-web.mjs [output folder]     default: ../web-dist
//
// Development needs no build: the server serves frontend/ as it is.

import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '../..')
const source = resolve(process.env.FRONTEND_DIR ?? join(root, 'frontend'))
const platformFile = resolve(process.env.PLATFORM_DIR ?? join(root, 'platform'), 'platform.js')
const out = resolve(process.argv[2] ?? join(root, 'web-dist'))

const shared = {
  bundle: true,
  minify: true,
  sourcemap: true,
  target: 'es2022',
  outdir: out,
  entryNames: 'assets/[name]-[hash]',
  assetNames: 'assets/[name]-[hash]',
  loader: { '.woff2': 'file' },
  metafile: true,
  logLevel: 'warning',
}

/** The path, relative to the output folder, of the file a build made with this ending. */
const made = (result, ending) => {
  const file = Object.keys(result.metafile.outputs).find((name) => name.endsWith(ending))
  if (!file) throw new Error(`The build made no ${ending} file`)
  return relative(out, resolve(file)).replaceAll('\\', '/')
}

/** Replaces `from` (which must be there exactly once) in a page. */
const swap = (html, from, to, page = 'index.html') => {
  if (html.split(from).length !== 2) throw new Error(`Expected exactly one "${from}" in ${page}. Did the page change?`)
  return html.replace(from, () => to)
}

await rm(out, { recursive: true, force: true })
await mkdir(join(out, 'assets'), { recursive: true })
let html = await readFile(join(source, 'index.html'), 'utf8')

// Styles: the page's stylesheets, in the order the page lists them, as one file
const sheets = [...html.matchAll(/^<link rel="stylesheet" href="(css\/[\w-]+\.css)">\n/gm)]
if (!sheets.length) throw new Error('Found no stylesheets in index.html')
const styles = await build({
  ...shared,
  stdin: { contents: sheets.map((sheet) => `@import "./${sheet[1]}";`).join('\n'), resolveDir: source, sourcefile: 'app.css', loader: 'css' },
  entryNames: 'assets/app-[hash]',
})
sheets.forEach((sheet, i) => {
  html = swap(html, sheet[0], i === 0 ? `<link rel="stylesheet" href="${made(styles, '.css')}">\n` : '')
})

// The app: its modules as one script
const app = await build({ ...shared, entryPoints: [join(source, 'js/main.js')], format: 'esm' })
html = swap(html, '<script type="module" src="js/main.js"></script>', `<script type="module" src="${made(app, '.js')}"></script>`)

// The QR code library defines a global, so it is copied as it is, under a name with its hash
const qr = await readFile(join(source, 'vendor/qrcode.min.js'))
const qrName = `assets/qrcode-${createHash('sha256').update(qr).digest('hex').slice(0, 8).toUpperCase()}.js`
await writeFile(join(out, qrName), qr)

// Our platform.js goes in before the app, where the server adds it in development
const platform = await build({ ...shared, entryPoints: [platformFile], format: 'iife' })
html = swap(
  html,
  '<script src="vendor/qrcode.min.js"></script>',
  `<script data-platform src="${made(platform, '.js')}"></script>\n<script src="${qrName}"></script>`,
)

// The admin page (served at /_admin/, so its paths are absolute): its stylesheets as one file and
// js/admin.js as one script, the same way
let admin = await readFile(join(source, 'admin.html'), 'utf8')
const adminSheets = [...admin.matchAll(/^<link rel="stylesheet" href="\/(css\/[\w-]+\.css)">\n/gm)]
if (!adminSheets.length) throw new Error('Found no stylesheets in admin.html')
const adminStyles = await build({
  ...shared,
  stdin: { contents: adminSheets.map((sheet) => `@import "./${sheet[1]}";`).join('\n'), resolveDir: source, sourcefile: 'admin.css', loader: 'css' },
  entryNames: 'assets/admin-[hash]',
})
adminSheets.forEach((sheet, i) => {
  admin = swap(admin, sheet[0], i === 0 ? `<link rel="stylesheet" href="/${made(adminStyles, '.css')}">\n` : '', 'admin.html')
})
const adminApp = await build({ ...shared, entryPoints: [join(source, 'js/admin.js')], format: 'esm' })
admin = swap(admin, '<script type="module" src="/js/admin.js"></script>', `<script type="module" src="/${made(adminApp, '.js')}"></script>`, 'admin.html')

// Pictures and the sample song keep their names: quizzes refer to them as "img/..."
await cp(join(source, 'img'), join(out, 'img'), { recursive: true })
await writeFile(join(out, 'index.html'), html)
await writeFile(join(out, 'admin.html'), admin)

const files = [styles, app, platform, adminStyles, adminApp].flatMap((result) => Object.keys(result.metafile.outputs)).filter((name) => !name.endsWith('.map'))
console.log(`Built ${relative(process.cwd(), out) || '.'}: index.html, admin.html, ${[...new Set(files.map((name) => basename(name))), basename(qrName)].join(', ')}`)
