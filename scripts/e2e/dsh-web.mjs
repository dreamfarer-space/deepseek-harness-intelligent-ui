// Cross-platform helpers shared by the E2E runner and the CI smoke test:
// run dsh, install the plugin into a throwaway DSH home, boot DSH Web against
// the scripted mock model, find Chrome, and tear the processes down again.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeInstallSpec, shellLine } from '../../bin/cli.mjs'

export const WIN = process.platform === 'win32'
export const DSH = process.env.DSH_BIN || 'dsh'

/** PATH lookups on Windows (dsh, ffmpeg) may be `.cmd` shims, which only start through a shell. */
const viaShell = cmd => WIN && (!path.isAbsolute(cmd) || /\.(cmd|bat)$/i.test(cmd))

/** spawnSync that handles `.cmd` shims; throws on a non-zero exit unless `check: false`. */
export function run(cmd, args, { check = true, ...opts } = {}) {
  const r = viaShell(cmd)
    ? spawnSync(shellLine(cmd, args), { stdio: 'inherit', shell: true, ...opts })
    : spawnSync(cmd, args, { stdio: 'inherit', ...opts })
  if (check && r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with ${r.status ?? r.error?.message}`)
  return r
}

/** Run to completion and capture output (never throws on a non-zero exit). */
export function capture(cmd, args, opts = {}) {
  return run(cmd, args, { check: false, stdio: 'pipe', encoding: 'utf8', maxBuffer: 64 << 20, ...opts })
}

/** Long-running child; on POSIX it leads its own process group so `kill` reaches dsh's workers too. */
export function start(cmd, args, opts = {}) {
  if (viaShell(cmd)) return spawn(shellLine(cmd, args), { shell: true, ...opts })
  return spawn(cmd, args, { detached: !WIN, ...opts })
}

export function kill(child) {
  if (!child?.pid || child.exitCode !== null) return
  try {
    if (WIN) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    else process.kill(-child.pid, 'SIGTERM')
  } catch { /* already gone */ }
}

/** Belt and braces on Windows, where a shell-wrapped dsh can outlive taskkill of its parent. */
export function freePorts(ports) {
  if (!WIN) return
  for (const port of ports) {
    spawnSync('powershell', ['-NoProfile', '-Command', `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }`])
  }
}

/** Install spec for `dsh plugin add`: a path or .tgz becomes `file:` with forward slashes. */
export function installSpec(spec) {
  return normalizeInstallSpec(spec)
}

/**
 * Install a plugin spec into `dshHome/profiles/<profile>`. On Windows, when a
 * local `.tgz` path is deep enough to push pnpm's store index filename close
 * to `MAX_PATH` (260 chars), copy the archive into `dshHome` and keep it there
 * for the lifetime of `dshHome` so subsequent `dsh plugin add` calls on the
 * same profile can still resolve it.
 * @param {string} spec
 * @param {string} dshHome
 * @param {string} [profile]
 */
export function installPlugin(spec, dshHome, profile = 'web') {
  mkdirSync(dshHome, { recursive: true })
  let targetSpec = spec
  const localPath = typeof spec === 'string' && spec.startsWith('file:')
    ? (spec.startsWith('file://') ? fileURLToPath(spec) : spec.slice(5))
    : spec
  if (WIN && typeof localPath === 'string' && localPath.endsWith('.tgz') && existsSync(localPath)) {
    const resolved = path.resolve(localPath)
    const candidate = path.join(dshHome, '_diui-pkg.tgz')
    if (resolved.length > 120 && candidate.length < resolved.length) {
      copyFileSync(resolved, candidate)
      targetSpec = candidate
    }
  }
  run(DSH, ['plugin', '--profile', profile, 'add', installSpec(targetSpec)], { cwd: dshHome, env: { ...process.env, DSH_HOME: dshHome } })
}

/**
 * Whether a `dsh --profile web --dump-config` output sets `agent-preset-registry`
 * to default to `ptc` (DSH 0.4.1-alpha.1+ Agent Mode default).
 * @param {string} dump
 */
export function webDefaultsToPtc(dump) {
  const match = /^- id:\s*agent-preset-registry[ \t]*\r?$([\s\S]*?)(?=\r?\n- id:|(?![\s\S]))/m.exec(String(dump || ''))
  return !!match && /^\s+default:\s*(?:ptc|'ptc'|"ptc")[ \t]*(?:#.*)?\r?$/m.test(match[1])
}

/**
 * Boot `dsh --profile web` and resolve with the tokenized URL it prints.
 * Without `mockPort` DSH talks to the real DeepSeek API with the caller's
 * DEEPSEEK_API_KEY; `patches` adds loader patch entries (e.g. the model).
 * @returns {Promise<{ child: import('node:child_process').ChildProcess, url: string, output: () => string }>}
 */
export function startDshWeb({ dshHome, port, mockPort, patches = [], timeoutMs = 120000 }) {
  // CI hosts may have no system Documents directory (notably Linux without
  // xdg-user-dir). Keep first-use workspace creation inside this test home.
  const documents = path.join(dshHome, 'documents')
  mkdirSync(documents, { recursive: true })
  const patch = path.join(dshHome, 'e2e-workspace.patch.yml')
  writeFileSync(patch, JSON.stringify([{ id: 'workspace-controller', config: { documentsDirectory: documents } }, ...patches]))
  const model = mockPort
    ? {
        DEEPSEEK_API_KEY: 'mock',
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${mockPort}`,
        // Scripted mock E2E runs only our own fixture `run_code` snippets; bypass OS-level
        // process sandboxing (e.g. bwrap / windows-acl restricted tokens) that headless CI
        // and non-interactive Windows runners cannot always initialize.
        DSH_PERMISSION_MODE: process.env.DSH_PERMISSION_MODE || 'danger-full-access',
      }
    : {}
  const child = start(DSH, ['--profile', 'web', '--patch', patch, '--no-open', '--port', String(port)], {
    env: { ...process.env, DSH_HOME: dshHome, ...model },
  })
  let log = ''
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      kill(child)
      reject(new Error(`DSH Web did not start within ${timeoutMs / 1000}s\n${log.slice(-4000)}`))
    }, timeoutMs)
    const scan = (d) => {
      log += String(d)
      const m = /http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s"']+/.exec(log)
      if (m) { clearTimeout(timer); resolve({ child, url: m[0], output: () => log }) }
    }
    child.stdout.on('data', scan)
    child.stderr.on('data', scan)
    child.on('error', err => { clearTimeout(timer); reject(err) })
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`DSH exited with ${code}\n${log.slice(-4000)}`)) })
  })
}

/**
 * puppeteer.launch with a fresh profile directory per attempt. Windows CI
 * runners intermittently fail a launch with "The browser is already running
 * for <profile>" (a Chrome from an earlier step still holding a lock) or a
 * slow first start; a new profile and a retry get past both.
 * @param {import('puppeteer-core')} puppeteer
 * @param {import('puppeteer-core').LaunchOptions} options
 */
export async function launchBrowser(puppeteer, options = {}, attempts = 3) {
  for (let i = 1; ; i++) {
    const userDataDir = mkdtempSync(path.join(tmpdir(), 'diui-chrome-'))
    try {
      const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, protocolTimeout: 120_000, ...options, userDataDir })
      browser.once('disconnected', () => { try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* still locked */ } })
      return browser
    } catch (error) {
      try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* locked */ }
      if (i >= attempts) throw error
      console.warn(`Chrome launch attempt ${i} failed (${error.message.split('\n')[0]}); retrying`)
      await new Promise(r => setTimeout(r, 2000 * i))
    }
  }
}

/**
 * page.goto with a generous timeout and one retry: the first navigation of a
 * cold Chrome on a busy Windows runner has exceeded 10s.
 * @param {import('puppeteer-core').Page} page
 */
export async function gotoWithRetry(page, url, options = {}, attempts = 2) {
  for (let i = 1; ; i++) {
    try { return await page.goto(url, { timeout: 60_000, ...options }) }
    catch (error) {
      if (i >= attempts || !/timeout|ERR_/i.test(error.message)) throw error
      console.warn(`Navigation to ${url.replace(/token=[^&]+/, 'token=…')} failed (${error.message.split('\n')[0]}); retrying`)
    }
  }
}

/** Chrome for puppeteer: $CHROME_PATH, else the usual install location per platform. */
export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const candidates = {
    win32: [
      `${process.env.PROGRAMFILES || 'C:/Program Files'}/Google/Chrome/Application/chrome.exe`,
      `${process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)'}/Google/Chrome/Application/chrome.exe`,
      `${process.env.LOCALAPPDATA || ''}/Google/Chrome/Application/chrome.exe`,
      `${process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)'}/Microsoft/Edge/Application/msedge.exe`,
    ],
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ],
  }[process.platform] ?? ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
    .flatMap(bin => ['/usr/bin', '/usr/local/bin', '/snap/bin', '/opt/google/chrome'].map(dir => `${dir}/${bin}`))
  const found = candidates.find(p => p && existsSync(p))
  if (!found) throw new Error(`Chrome not found; set CHROME_PATH. Looked in:\n  ${candidates.join('\n  ')}`)
  return found
}
