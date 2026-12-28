import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { defaultRun, diagnose, doctor, isEntry, isSupportedDsh, isSupportedNode, main, normalizeInstallSpec, parseArgs, parseVersionOutput, planCommand, profileDir, sanitizeDependencies, sanitizeDependencySpec, shellLine, summarizeCordisPatch } from '../bin/cli.mjs'
import { findLeaks } from '../src/redact.js'

const NAME = 'deepseek-harness-intelligent-ui'

/** Fake `run`: answers --version probes, records everything else. */
function fakeRun({ dsh = '0.2.0-rc.2', pnpm = '10.33.0', installStatus = 0 } = {}) {
  const calls = []
  const run = (cmd, args) => {
    calls.push([cmd, ...args])
    if (args[0] === '--version') {
      const v = cmd === 'pnpm' ? pnpm : dsh
      return v ? { status: 0, stdout: `${v}\n` } : { status: null, stdout: '', error: new Error('ENOENT') }
    }
    return { status: installStatus, stdout: '' }
  }
  return { run, calls }
}

const home = () => mkdtempSync(path.join(tmpdir(), 'dsh-cli-test-'))

function quiet() {
  const out = []
  return { out, log: s => out.push(s), error: s => out.push(s) }
}

describe('cli args', () => {
  it('defaults to install into the web profile', () => {
    expect(parseArgs([])).toMatchObject({ command: 'install', profile: 'web', dryRun: false })
  })
  it('parses commands, aliases and --key=value', () => {
    expect(parseArgs(['remove', '--profile=tui'])).toMatchObject({ command: 'uninstall', profile: 'tui' })
    expect(parseArgs(['doctor', '--dsh', '/opt/dsh'])).toMatchObject({ command: 'doctor', dsh: '/opt/dsh' })
  })
  it('rejects unknown input and unsafe profile names', () => {
    expect(() => parseArgs(['frobnicate'])).toThrow(/unknown command/)
    expect(() => parseArgs(['--profile'])).toThrow(/needs a value/)
    expect(() => parseArgs(['--profile', 'a&b'])).toThrow(/invalid profile/)
  })
})

describe('cli version gate', () => {
  it('reads commander version output', () => {
    expect(parseVersionOutput('0.2.0-rc.1\n')).toBe('0.2.0-rc.1')
    expect(parseVersionOutput('nope')).toBeNull()
  })
  it('applies the range with prereleases, like DSH', () => {
    expect(isSupportedDsh('0.1.7-rc.2')).toBe(true)
    expect(isSupportedDsh('0.2.1-alpha.2')).toBe(true)
    expect(isSupportedDsh('0.2.3-alpha.4')).toBe(true)
    expect(isSupportedDsh('0.3.0-alpha.1')).toBe(true)
    expect(isSupportedDsh('0.3.0-rc.1')).toBe(true)
    expect(isSupportedDsh('0.3.0')).toBe(true)
    expect(isSupportedDsh('0.4.0-alpha.1')).toBe(true)
    expect(isSupportedDsh('0.4.0')).toBe(true)
    expect(isSupportedDsh('0.1.5-rc.3')).toBe(false)
    expect(isSupportedDsh('0.5.0-alpha.1')).toBe(false)
    expect(isSupportedDsh('0.5.0')).toBe(false)
  })
  it('validates Node.js versions strictly without coercing prereleases or malformed strings', () => {
    const dsh030Range = '^24.22.3 || >=26.13.1'
    expect(isSupportedNode('v24.22.3', dsh030Range)).toBe(true)
    expect(isSupportedNode('24.22.3', dsh030Range)).toBe(true)
    expect(isSupportedNode('v26.13.1', dsh030Range)).toBe(true)
    expect(isSupportedNode('24.22.3-rc.1', dsh030Range)).toBe(false)
    expect(isSupportedNode('26.13.1-nightly.5', dsh030Range)).toBe(false)
    expect(isSupportedNode('garbage24.22.3', dsh030Range)).toBe(false)
    expect(isSupportedNode('26.14', dsh030Range)).toBe(false)
    expect(isSupportedNode('bad', dsh030Range)).toBe(false)
    expect(isSupportedNode('24.22.3', '')).toBe(false)
    expect(isSupportedNode('24.22.3', '   ')).toBe(false)
    expect(isSupportedNode('24.22.3-rc.1', '>=24.22.3-rc.1 <24.22.3')).toBe(true)
    expect(isSupportedNode('v22.13.0')).toBe(true)
    expect(isSupportedNode('22.13.0-rc.1')).toBe(false)
  })
})

describe('cli commands', () => {
  const node = '22.13.0'

  it('install runs dsh plugin add with the pinned version', () => {
    const { run, calls } = fakeRun()
    expect(main(['install'], { run, env: { DSH_HOME: home() }, nodeVersion: node, ...quiet() })).toBe(0)
    expect(calls.at(-1)).toEqual(['dsh', 'plugin', '--profile', 'web', 'add', expect.stringMatching(new RegExp(`^${NAME}@\\d`))])
  })

  it('refuses to install on an unsupported DSH and names the escape hatch', () => {
    const { run, calls } = fakeRun({ dsh: '0.1.5-rc.3' })
    const io = quiet()
    expect(main(['install'], { run, env: { DSH_HOME: home() }, nodeVersion: node, ...io })).toBe(1)
    expect(calls.every(c => c[1] === '--version')).toBe(true)
    expect(io.out.join('\n')).toMatch(/allow-version/)
  })

  it('reports missing dsh, missing pnpm and old Node', () => {
    const { run } = fakeRun({ dsh: null, pnpm: null })
    const io = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '20.10.0', ...io })).toBe(1)
    const text = io.out.join('\n')
    expect(text).toMatch(/npm install -g @deepseek-ai\/dsh/)
    expect(text).toMatch(/corepack enable/)
    expect(text).toMatch(/Node\.js 20\.10\.0 is older/)
  })

  it('fails when dsh itself fails', () => {
    const { run } = fakeRun({ installStatus: 1 })
    expect(main(['install'], { run, env: { DSH_HOME: home() }, nodeVersion: node, ...quiet() })).toBe(1)
  })

  it('uninstall is a no-op when absent and removes the plugin when present', () => {
    const dir = home()
    let f = fakeRun()
    expect(main(['uninstall'], { run: f.run, env: { DSH_HOME: dir }, nodeVersion: node, ...quiet() })).toBe(0)
    expect(f.calls.some(c => c.includes('remove'))).toBe(false)

    mkdirSync(path.join(dir, 'profiles', 'web'), { recursive: true })
    writeFileSync(path.join(dir, 'profiles', 'web', 'package.json'), JSON.stringify({ dependencies: { [NAME]: '0.2.0' } }))
    f = fakeRun()
    expect(main(['uninstall'], { run: f.run, env: { DSH_HOME: dir }, nodeVersion: node, ...quiet() })).toBe(0)
    expect(f.calls.at(-1)).toEqual(['dsh', 'plugin', '--profile', 'web', 'remove', NAME])
  })

  it('blocks install while the pre-0.2 package is still in the profile', () => {
    const dir = home()
    mkdirSync(path.join(dir, 'profiles', 'web'), { recursive: true })
    writeFileSync(path.join(dir, 'profiles', 'web', 'package.json'), JSON.stringify({ dependencies: { 'dsh-intelligent-ui': 'file:/old' } }))
    const { run, calls } = fakeRun()
    const io = quiet()
    expect(main(['install'], { run, env: { DSH_HOME: dir }, nodeVersion: node, ...io })).toBe(1)
    expect(calls.some(c => c.includes('add'))).toBe(false)
    expect(io.out.join('\n')).toMatch(/remove dsh-intelligent-ui/)
  })

  it('honors --dry-run, DSH_BIN and --spec', () => {
    const { run, calls } = fakeRun()
    expect(main(['--dry-run'], { run, env: { DSH_HOME: home(), DSH_BIN: '/x/dsh' }, nodeVersion: node, ...quiet() })).toBe(0)
    expect(calls.map(c => c[0])).toEqual(['/x/dsh', 'pnpm'])
    expect(planCommand(parseArgs(['--spec', 'file:/tmp/p.tgz']), {})[1].at(-1)).toBe('file:/tmp/p.tgz')
  })

  it('reports the Node 24.9.0 requirement when DSH >= 0.2.2 is detected on Node 22', () => {
    const { run } = fakeRun({ dsh: '0.2.2-rc.1' })
    const io = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '22.13.0', ...io })).toBe(1)
    expect(io.out.join('\n')).toMatch(/Node\.js 22\.13\.0 is older than 24\.9\.0 \(required by dsh 0\.2\.2-rc\.1\)/)

    const ioOk = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '24.9.0', ...ioOk })).toBe(0)
  })

  it('enforces the ^24.22.3 || >=26.13.1 Node.js range when DSH >= 0.2.3-alpha.2 / 0.3.0 is detected', () => {
    const { run } = fakeRun({ dsh: '0.3.0-rc.1' })
    const ioOld = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '24.22.2', ...ioOld })).toBe(1)
    expect(ioOld.out.join('\n')).toMatch(/Node\.js 24\.22\.2 is older than 24\.22\.3 \(required by dsh 0\.3\.0-rc\.1\)/)
    expect(ioOld.out.join('\n')).toMatch(/\^24\.22\.3 \|\| >=26\.13\.1/)

    const ioGap = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '25.0.0', ...ioGap })).toBe(1)
    expect(ioGap.out.join('\n')).toMatch(/Node\.js 25\.0\.0 does not satisfy \^24\.22\.3 \|\| >=26\.13\.1 \(required by dsh 0\.3\.0-rc\.1\)/)

    const io26Old = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '26.13.0', ...io26Old })).toBe(1)

    const io24Ok = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '24.22.3', ...io24Ok })).toBe(0)

    const io26Ok = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '26.13.1', ...io26Ok })).toBe(0)

    const ioPre = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: '24.22.3-rc.1', ...ioPre })).toBe(1)
    expect(ioPre.out.join('\n')).toMatch(/Node\.js 24\.22\.3-rc\.1 is older than 24\.22\.3/)

    const ioInvalid = quiet()
    expect(main(['doctor'], { run, env: { DSH_HOME: home() }, nodeVersion: 'garbage24.22.3', ...ioInvalid })).toBe(1)
    expect(ioInvalid.out.join('\n')).toMatch(/invalid Node\.js version "garbage24\.22\.3"/)
  })

  it('uninstall warns and proceeds on an unsupported DSH version without suggesting allow-version', () => {
    const dir = home()
    mkdirSync(path.join(dir, 'profiles', 'web'), { recursive: true })
    writeFileSync(path.join(dir, 'profiles', 'web', 'package.json'), JSON.stringify({ dependencies: { [NAME]: '0.2.18' } }))

    const { run, calls } = fakeRun({ dsh: '0.5.0' })
    const io = quiet()
    expect(main(['uninstall'], { run, env: { DSH_HOME: dir }, nodeVersion: '24.22.3', ...io })).toBe(0)
    expect(calls.at(-1)).toEqual(['dsh', 'plugin', '--profile', 'web', 'remove', NAME])
    const text = io.out.join('\n')
    expect(text).toMatch(/warn\s+dsh 0\.5\.0 is outside the supported range/)
    expect(text).toMatch(/proceeding with removal anyway/)
    expect(text).not.toMatch(/FAIL/)
    expect(text).not.toMatch(/allow-version/)
  })

  it('uninstall warns and proceeds when DSH >= 0.2.2 is run on Node 22 or an unsupported Node range', () => {
    const dir = home()
    mkdirSync(path.join(dir, 'profiles', 'web'), { recursive: true })
    writeFileSync(path.join(dir, 'profiles', 'web', 'package.json'), JSON.stringify({ dependencies: { [NAME]: '0.2.18' } }))

    const f022 = fakeRun({ dsh: '0.2.2-rc.1' })
    const io022 = quiet()
    expect(main(['uninstall'], { run: f022.run, env: { DSH_HOME: dir }, nodeVersion: '22.13.0', ...io022 })).toBe(0)
    expect(f022.calls.at(-1)).toEqual(['dsh', 'plugin', '--profile', 'web', 'remove', NAME])
    const text022 = io022.out.join('\n')
    expect(text022).toMatch(/warn\s+Node\.js 22\.13\.0 is older than 24\.9\.0 \(required by dsh 0\.2\.2-rc\.1\)/)
    expect(text022).toMatch(/proceeding with removal anyway/)
    expect(text022).not.toMatch(/FAIL/)

    const fDry = fakeRun({ dsh: '0.5.0' })
    const ioDry = quiet()
    expect(main(['uninstall', '--dry-run'], { run: fDry.run, env: { DSH_HOME: dir }, nodeVersion: '22.13.0', ...ioDry })).toBe(0)
    expect(fDry.calls.some(c => c.includes('remove'))).toBe(false)
    const textDry = ioDry.out.join('\n')
    expect(textDry).toMatch(/warn\s+Node\.js 22\.13\.0 is older than 24\.22\.3 \(required by dsh 0\.5\.0\)/)
    expect(textDry).toMatch(/warn\s+dsh 0\.5\.0 is outside the supported range/)
    expect(textDry).toMatch(/> dsh plugin --profile web remove deepseek-harness-intelligent-ui/)
    expect(textDry).not.toMatch(/FAIL/)
  })

  it('uninstall still fails when dsh or pnpm is missing', () => {
    const dir = home()
    mkdirSync(path.join(dir, 'profiles', 'web'), { recursive: true })
    writeFileSync(path.join(dir, 'profiles', 'web', 'package.json'), JSON.stringify({ dependencies: { [NAME]: '0.2.18' } }))

    const missingDsh = fakeRun({ dsh: null })
    const ioDsh = quiet()
    expect(main(['uninstall'], { run: missingDsh.run, env: { DSH_HOME: dir }, nodeVersion: node, ...ioDsh })).toBe(1)
    expect(missingDsh.calls.some(c => c.includes('remove'))).toBe(false)
    expect(ioDsh.out.join('\n')).toMatch(/FAIL\s+could not run "dsh --version"/)

    const missingPnpm = fakeRun({ pnpm: null })
    const ioPnpm = quiet()
    expect(main(['uninstall'], { run: missingPnpm.run, env: { DSH_HOME: dir }, nodeVersion: node, ...ioPnpm })).toBe(1)
    expect(missingPnpm.calls.some(c => c.includes('remove'))).toBe(false)
    expect(ioPnpm.out.join('\n')).toMatch(/FAIL\s+pnpm was not found/)
  })

  it('install and doctor remain strictly gated on incompatible DSH and Node versions', () => {
    const fDsh = fakeRun({ dsh: '0.5.0' })
    const ioInstallDsh = quiet()
    expect(main(['install'], { run: fDsh.run, env: { DSH_HOME: home() }, nodeVersion: '24.22.3', ...ioInstallDsh })).toBe(1)
    expect(fDsh.calls.some(c => c.includes('add'))).toBe(false)
    expect(ioInstallDsh.out.join('\n')).toMatch(/FAIL\s+dsh 0\.5\.0 is outside the supported range/)
    expect(ioInstallDsh.out.join('\n')).toMatch(/allow-version/)

    const ioDoctorDsh = quiet()
    expect(main(['doctor'], { run: fakeRun({ dsh: '0.5.0' }).run, env: { DSH_HOME: home() }, nodeVersion: '24.22.3', ...ioDoctorDsh })).toBe(1)
    expect(ioDoctorDsh.out.join('\n')).toMatch(/FAIL\s+dsh 0\.5\.0 is outside the supported range/)

    const fNode = fakeRun({ dsh: '0.2.2-rc.1' })
    const ioInstallNode = quiet()
    expect(main(['install'], { run: fNode.run, env: { DSH_HOME: home() }, nodeVersion: '22.13.0', ...ioInstallNode })).toBe(1)
    expect(fNode.calls.some(c => c.includes('add'))).toBe(false)
    expect(ioInstallNode.out.join('\n')).toMatch(/FAIL\s+Node\.js 22\.13\.0 is older than 24\.9\.0/)
  })
})

describe('cli helpers', () => {
  it('profileDir follows DSH_HOME', () => {
    const h = path.resolve('/h')
    expect(profileDir('web', { DSH_HOME: h })).toBe(path.join(h, 'profiles', 'web'))
  })
  it('shellLine quotes only what needs quoting', () => {
    expect(shellLine('dsh', ['plugin', '--profile', 'web', 'add', 'x@1.0.0'])).toBe('dsh plugin --profile web add x@1.0.0')
    expect(shellLine('C:\\Program Files\\dsh.cmd', ['a "b"'])).toBe('"C:\\Program Files\\dsh.cmd" "a ""b"""')
  })
  it('shellLine quotes and escapes %, backslashes before "/%/EOL, commas, =, and empty strings for cmd.exe', () => {
    expect(shellLine('dsh', ['%USERNAME%'])).toBe('dsh ""^%"USERNAME"^%""')
    expect(shellLine('dsh', ['C:\\Users\\100%\\plugin.tgz'])).toBe('dsh "C:\\Users\\100"^%"\\plugin.tgz"')
    expect(shellLine('dsh', ['C:\\Users\\%USERNAME%\\plugin.tgz', 'TAIL'])).toBe('dsh "C:\\Users\\\\"^%"USERNAME"^%"\\plugin.tgz" TAIL')
    expect(shellLine('dsh', ['C:\\Program Files\\my dir\\', '--profile', 'web'])).toBe('dsh "C:\\Program Files\\my dir\\\\" --profile web')
    expect(shellLine('dsh', ['foo\\" --flag'])).toBe('dsh "foo\\\\"" --flag"')
    expect(shellLine('dsh', ['pkg\\" --dsh-version 0.0.0 --accept-risk foo'])).toBe('dsh "pkg\\\\"" --dsh-version 0.0.0 --accept-risk foo"')
    expect(shellLine('dsh', ['"%USERNAME%"'])).toBe('dsh """"^%"USERNAME"^%""""')
    expect(shellLine('C:\\dir,1\\dsh.cmd', ['a=b', 'scale=1280:-2:flags=lanczos,fps=30'])).toBe('"C:\\dir,1\\dsh.cmd" "a=b" "scale=1280:-2:flags=lanczos,fps=30"')
    expect(shellLine('dsh', [''])).toBe('dsh ""')
  })
  it('shellLine rejects CR, LF, and NUL control characters fail-closed', () => {
    expect(() => shellLine('dsh', ['a\nb'])).toThrow(/CR, LF, or NUL/)
    expect(() => shellLine('dsh', ['a\rb'])).toThrow(/CR, LF, or NUL/)
    expect(() => shellLine('dsh', ['a\r\nb'])).toThrow(/CR, LF, or NUL/)
    expect(() => shellLine('dsh', ['a\0b'])).toThrow(/CR, LF, or NUL/)
    expect(() => shellLine('dsh\n', ['--version'])).toThrow(/CR, LF, or NUL/)
  })
  it('defaultRun round-trips %, backslashes, quotes, trailing backslash, commas, and = without corruption', () => {
    const payloads = [
      '%USERNAME%',
      'C:\\Users\\%USERNAME%\\plugin.tgz',
      'C:\\Program Files\\dir\\',
      'foo\\" --flag',
      'a,b=c',
    ]
    const res = defaultRun(
      process.execPath,
      ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...payloads],
      { env: { ...process.env, USERNAME: 'SHOULD_NOT_EXPAND' } },
    )
    expect(res.status).toBe(0)
    expect(JSON.parse(res.stdout)).toEqual(payloads)
  })
  it('normalizeInstallSpec and planCommand normalize Windows, UNC, .tgz, and file: specs while keeping registry/URL specs', () => {
    expect(normalizeInstallSpec('C:\\Users\\Alice\\plugin.tgz')).toBe('file:C:/Users/Alice/plugin.tgz')
    expect(normalizeInstallSpec('C:\\Users\\Alice\\my-plugin')).toBe('file:C:/Users/Alice/my-plugin')
    expect(normalizeInstallSpec('d:/dev/plugin.tgz')).toBe('file:d:/dev/plugin.tgz')
    expect(normalizeInstallSpec('\\\\server\\share\\plugin.tgz')).toBe('file://server/share/plugin.tgz')
    expect(normalizeInstallSpec('//server/share/plugin.tgz', { platform: 'win32' })).toBe('file://server/share/plugin.tgz')
    expect(normalizeInstallSpec('//tmp/plugin.tgz', { platform: 'linux' })).toBe('file:/tmp/plugin.tgz')
    expect(normalizeInstallSpec('//tmp/plugin.tgz', { platform: 'darwin' })).toBe('file:/tmp/plugin.tgz')
    expect(normalizeInstallSpec('file:C:\\Users\\Alice\\plugin.tgz')).toBe('file:C:/Users/Alice/plugin.tgz')
    expect(normalizeInstallSpec('file:///C:/Users/Alice/plugin.tgz')).toBe('file:///C:/Users/Alice/plugin.tgz')
    expect(normalizeInstallSpec('file:///C:\\Users\\Alice\\plugin.tgz')).toBe('file:///C:/Users/Alice/plugin.tgz')
    expect(normalizeInstallSpec('file:/tmp/p.tgz')).toBe('file:/tmp/p.tgz')
    expect(normalizeInstallSpec('.\\dist\\plugin.tgz')).toBe(`file:${path.resolve('./dist/plugin.tgz').replace(/\\/g, '/')}`)
    expect(normalizeInstallSpec('..\\my-plugin')).toBe(`file:${path.resolve('../my-plugin').replace(/\\/g, '/')}`)
    expect(normalizeInstallSpec('plugin.tgz')).toBe(`file:${path.resolve('plugin.tgz').replace(/\\/g, '/')}`)

    const localDir = home()
    expect(normalizeInstallSpec(localDir)).toBe(`file:${path.resolve(localDir).replace(/\\/g, '/')}`)

    // Registry specs and non-file URI schemes remain untouched
    expect(normalizeInstallSpec(`${NAME}@0.2.19`)).toBe(`${NAME}@0.2.19`)
    expect(normalizeInstallSpec('@scope/pkg@^1.2.3')).toBe('@scope/pkg@^1.2.3')
    expect(normalizeInstallSpec('npm:@scope/pkg@latest')).toBe('npm:@scope/pkg@latest')
    expect(normalizeInstallSpec('https://example.com/plugin.tgz')).toBe('https://example.com/plugin.tgz')
    expect(normalizeInstallSpec('http://127.0.0.1:8080/plugin.tgz')).toBe('http://127.0.0.1:8080/plugin.tgz')
    expect(normalizeInstallSpec('git+https://github.com/org/repo.git')).toBe('git+https://github.com/org/repo.git')
    expect(normalizeInstallSpec('git://github.com/org/repo.tgz')).toBe('git://github.com/org/repo.tgz')
    expect(normalizeInstallSpec('ssh://git@github.com/org/repo.tgz')).toBe('ssh://git@github.com/org/repo.tgz')
    expect(normalizeInstallSpec('link:./plugin.tgz')).toBe('link:./plugin.tgz')
    expect(normalizeInstallSpec('portal:../my-plugin.tgz')).toBe('portal:../my-plugin.tgz')
    expect(normalizeInstallSpec('github:org/repo')).toBe('github:org/repo')

    // planCommand applies normalization on install
    expect(planCommand(parseArgs(['--spec', 'C:\\Users\\Alice\\plugin.tgz']), {})[1].at(-1)).toBe('file:C:/Users/Alice/plugin.tgz')
    expect(planCommand(parseArgs(['--spec', '\\\\server\\share\\plugin.tgz']), {})[1].at(-1)).toBe('file://server/share/plugin.tgz')
    expect(planCommand(parseArgs(['--spec', 'https://example.com/plugin.tgz']), {})[1].at(-1)).toBe('https://example.com/plugin.tgz')
    expect(planCommand(parseArgs(['--spec', 'link:./plugin.tgz']), {})[1].at(-1)).toBe('link:./plugin.tgz')
    expect(planCommand(parseArgs(['--spec', `${NAME}@0.2.19`]), {})[1].at(-1)).toBe(`${NAME}@0.2.19`)
  })
  it('defaultRun, doctor, diagnose, and main forward custom env', () => {
    const customEnv = { ...process.env, DIUI_CUSTOM_ENV_TEST: 'forwarded-value' }
    const res = defaultRun(process.execPath, ['-e', 'process.stdout.write(process.env.DIUI_CUSTOM_ENV_TEST || "")'], { env: customEnv })
    expect(res.status).toBe(0)
    expect(res.stdout).toBe('forwarded-value')

    const seenOpts = []
    const spyRun = (cmd, args, opts) => {
      seenOpts.push({ cmd, args, opts })
      if (args[0] === '--version') return { status: 0, stdout: cmd === 'pnpm' ? '10.33.0\n' : '0.2.0-rc.2\n' }
      return { status: 0, stdout: '' }
    }
    const dir = home()
    const env = { DSH_HOME: dir, CUSTOM_MARKER: 'ok' }

    doctor(parseArgs(['doctor']), { run: spyRun, env, nodeVersion: '22.13.0' })
    expect(seenOpts.map(c => c.opts)).toEqual([{ env }, { env }])

    seenOpts.length = 0
    diagnose(parseArgs(['diagnose']), { run: spyRun, env, nodeVersion: '22.13.0', home: dir })
    expect(seenOpts.map(c => c.opts)).toEqual([{ env }, { env }, { env }])

    seenOpts.length = 0
    expect(main(['install'], { run: spyRun, env, nodeVersion: '22.13.0', ...quiet() })).toBe(0)
    expect(seenOpts.map(c => c.opts)).toEqual([{ env }, { env }, { inherit: true, env }])
  })
  it('isEntry compares paths case-insensitively on win32 and case-sensitively on POSIX', () => {
    const identity = p => p
    expect(isEntry('c:\\Users\\Alice\\bin\\cli.mjs', 'C:\\Users\\Alice\\bin\\cli.mjs', { platform: 'win32', resolvePath: identity })).toBe(true)
    expect(isEntry('C:\\Users\\Alice\\BIN\\CLI.MJS', 'c:\\users\\alice\\bin\\cli.mjs', { platform: 'win32', resolvePath: identity })).toBe(true)
    expect(isEntry('c:\\Users\\Alice\\bin\\other.mjs', 'C:\\Users\\Alice\\bin\\cli.mjs', { platform: 'win32', resolvePath: identity })).toBe(false)

    expect(isEntry('/app/bin/cli.mjs', '/app/bin/cli.mjs', { platform: 'linux', resolvePath: identity })).toBe(true)
    expect(isEntry('/app/bin/CLI.mjs', '/app/bin/cli.mjs', { platform: 'linux', resolvePath: identity })).toBe(false)
    expect(isEntry('c:\\Users\\Alice\\bin\\cli.mjs', 'C:\\Users\\Alice\\bin\\cli.mjs', { platform: 'linux', resolvePath: identity })).toBe(false)

    expect(isEntry('', 'C:\\Users\\Alice\\bin\\cli.mjs', { platform: 'win32', resolvePath: identity })).toBe(false)
    expect(isEntry(fileURLToPath(import.meta.url), import.meta.url)).toBe(true)
    expect(isEntry('/nonexistent/path/cli.mjs', import.meta.url, { platform: 'win32' })).toBe(false)
  })
})

describe('cli diagnose (privacy-redacted diagnostics export)', () => {
  it('parses diagnose subcommand with --out and --json flags', () => {
    expect(parseArgs(['diagnose', '--out', 'diag.json', '--json'])).toMatchObject({
      command: 'diagnose',
      out: 'diag.json',
      json: true,
      profile: 'web',
    })
  })

  it('redacts API keys, Bearer tokens, URL credentials, and home paths with zero-leak self-check', () => {
    const fakeHome = path.join(tmpdir(), 'diui-fake-user-home')
    const dshHome = path.join(fakeHome, '.dsh')
    const webDir = path.join(dshHome, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(path.join(webDir, 'package.json'), JSON.stringify({
      dependencies: {
        [NAME]: 'file:https://alice:supersecretpass@registry.example.com/pkg.tgz?token=tok_secret_987654',
      },
    }))
    writeFileSync(path.join(webDir, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  config:',
      '    note: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig"',
      '    leakedKey: "sk-0123456789abcdef0123456789"',
      `    localPath: "${fakeHome}/secret-project"`,
    ].join('\n'))

    const { run } = fakeRun({ dsh: '0.2.0-rc.2', pnpm: '10.33.0' })
    const env = {
      DSH_HOME: dshHome,
      DEEPSEEK_API_KEY: 'sk-live-secret-key-999988887777',
      CUSTOM_AUTH_TOKEN: 'my-private-token-abcdef12345',
    }
    const { bundle, json } = diagnose(parseArgs(['diagnose']), { run, env, nodeVersion: '22.13.0', home: fakeHome })

    expect(bundle.selfCheck.zeroSecretLeaks).toBe(true)
    expect(bundle.envFlags.hasDeepSeekApiKey).toBe(true)
    expect(bundle.plugin.name).toBe(NAME)
    expect(bundle.doctor.requiredNodeVersion).toBe('22.13.0')
    expect(bundle.doctor.requiredNodeRange).toBe('>=22.13.0')

    const dsh030 = diagnose(parseArgs(['diagnose']), {
      run: fakeRun({ dsh: '0.3.0-rc.1', pnpm: '10.33.0' }).run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '24.22.3',
      home: fakeHome,
    })
    expect(dsh030.bundle.doctor.requiredNodeVersion).toBe('24.22.3')
    expect(dsh030.bundle.doctor.requiredNodeRange).toBe('^24.22.3 || >=26.13.1')
    expect(json).not.toContain('sk-0123456789abcdef0123456789')
    expect(json).not.toContain('sk-live-secret-key-999988887777')
    expect(json).not.toContain('my-private-token-abcdef12345')
    expect(json).not.toContain('supersecretpass')
    expect(json).not.toContain('tok_secret_987654')
    expect(json).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(json).not.toContain(fakeHome)
    expect(json).toContain('~')
  })

  it('writes redacted JSON to --out file via main()', () => {
    const dir = home()
    const outFile = path.join(dir, 'out', 'diag.json')
    const { run } = fakeRun()
    const io = quiet()
    const code = main(['diagnose', '--out', outFile], {
      run,
      env: { DSH_HOME: dir, DEEPSEEK_API_KEY: 'sk-should-never-appear-12345678' },
      nodeVersion: '22.13.0',
      ...io,
    })
    expect(code).toBe(0)
    const written = readFileSync(outFile, 'utf8')
    expect(written).not.toContain('sk-should-never-appear-12345678')
    expect(written).not.toContain(homedir())
    expect(JSON.parse(written).selfCheck.zeroSecretLeaks).toBe(true)
  })

  it('leaks 0 of 15+ synthetic credential probes across cordis.patch.yml and package.json', () => {
    const dir = home()
    const dshHome = path.join(dir, '.dsh')
    const webDir = path.join(dshHome, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })

    const probes = {
      openai: ['sk', 'proj', '0123456789abcdef0123456789'].join('-'),
      githubClassic: ['ghp', '0123456789abcdefghijklmnopqrstuvwxyz'].join('_'),
      githubFine: ['github', 'pat', '11AAAAAA0123456789', 'abcdefghijklmnop'].join('_'),
      aws: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      google: ['AIza', 'SyDummyGoogleApiKey1234567890abc'].join(''),
      slack: ['xoxb', '1234567890', '123456789012', 'abcdefghij1234'].join('-'),
      npm: ['npm', '0123456789abcdefghijklmnopqrstuvwxyz'].join('_'),
      gitlab: ['glpat', '0123456789abcdefghij'].join('-'),
      huggingface: ['hf', '0123456789abcdefghijklmnop'].join('_'),
      webhook: ['whsec', '0123456789abcdef0123456789'].join('_'),
      jwt: ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SyntheticJwtSignature12345'].join('.'),
      basicAuth: 'dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk',
      tokenAuth: 'tok_raw_header_secret_9876543210',
      pemBody: 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC',
      postgresPass: 'pgSuperSecretPass123',
      queryAccessToken: 'q_access_token_secret_111',
      queryClientSecret: 'q_client_secret_222',
      queryXApiKey: 'q_x_api_key_333',
      unknownCustom: 'totally-proprietary-unformatted-secret-9999',
    }

    writeFileSync(path.join(webDir, 'package.json'), JSON.stringify({
      dependencies: {
        [NAME]: '^0.2.17',
        'safe-tag-pkg': 'latest',
        'safe-ws-pkg': 'workspace:^',
        'cred-url-pkg': `https://alice:${probes.postgresPass}@registry.example.com/pkg.tgz?access_token=${probes.queryAccessToken}&client_secret=${probes.queryClientSecret}&x-api-key=${probes.queryXApiKey}`,
        'local-file-pkg': 'file:../private-local-plugin',
      },
    }))

    writeFileSync(path.join(webDir, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  name: deepseek-harness-intelligent-ui',
      '  config:',
      '    enableWidget: true',
      '    maxWidgetHeight: 2400',
      '    cdnAllowlist:',
      '      - https://esm.sh',
      '      - https://user:pass@evil.example.com/path?sig=abc',
      '    mapTileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png?api_key=tile_secret_123"',
      '    mapTileAttribution: "© OpenStreetMap contributors"',
      '- id: third-party-plugin',
      '  name: cordis-plugin-secrets',
      '  config:',
      '    enabled: true',
      `    openai: "${probes.openai}"`,
      `    githubClassic: "${probes.githubClassic}"`,
      `    githubFine: "${probes.githubFine}"`,
      `    aws: "${probes.aws}"`,
      `    google: "${probes.google}"`,
      `    slack: "${probes.slack}"`,
      `    npm: "${probes.npm}"`,
      `    gitlab: "${probes.gitlab}"`,
      `    huggingface: "${probes.huggingface}"`,
      `    webhook: "${probes.webhook}"`,
      `    jwt: "${probes.jwt}"`,
      `    basicHeader: "Basic ${probes.basicAuth}"`,
      `    tokenHeader: "Token ${probes.tokenAuth}"`,
      `    pem: "-----BEGIN PRIVATE KEY-----\\n${probes.pemBody}\\n-----END PRIVATE KEY-----"`,
      `    db: "postgres://admin:${probes.postgresPass}@db.internal:5432/prod"`,
      `    custom: "${probes.unknownCustom}"`,
    ].join('\n'))

    const { run } = fakeRun({ dsh: '0.2.0-rc.2', pnpm: '10.33.0' })
    const { bundle, json } = diagnose(parseArgs(['diagnose']), {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: dir,
    })

    expect(bundle.selfCheck.zeroSecretLeaks).toBe(true)
    expect(findLeaks(json, Object.values(probes), { checkHomePath: true, home: dir })).toEqual([])
    for (const [label, secret] of Object.entries(probes)) {
      expect(json, `leaked probe: ${label}`).not.toContain(secret)
    }

    // Verify allowlisted fields are preserved
    expect(bundle.profile.dependencies[NAME]).toBe('^0.2.17')
    expect(bundle.profile.dependencies['safe-tag-pkg']).toBe('latest')
    expect(bundle.profile.dependencies['safe-ws-pkg']).toBe('workspace:^')
    expect(bundle.profile.dependencies['cred-url-pkg']).toBe('[redacted-url]')
    expect(bundle.profile.dependencies['local-file-pkg']).toBe('[local-path]')

    expect(bundle.profile.cordisPatch.status).toBe('parsed')
    expect(bundle.profile.cordisPatch.entries[0]).toMatchObject({
      id: 'intelligent-ui',
      name: NAME,
      config: {
        enableWidget: true,
        maxWidgetHeight: 2400,
        cdnAllowlist: ['https://esm.sh', '[redacted]'],
        mapTileUrl: '[redacted-url]',
        mapTileAttribution: '© OpenStreetMap contributors',
      },
    })
    expect(bundle.profile.cordisPatch.entries[1]).toMatchObject({
      id: 'third-party-plugin',
      name: 'cordis-plugin-secrets',
      config: {
        enabled: '[redacted]',
        custom: '[redacted]',
      },
    })
    expect(bundle.profile.cordisPatch.entries[1].configKeys).toContain('githubClassic')
    expect(bundle.profile.cordisPatchPreview).toBeUndefined()
  })

  it('sanitizes dependency specs via allowlist', () => {
    expect(sanitizeDependencySpec('^7.7.2')).toBe('^7.7.2')
    expect(sanitizeDependencySpec('>=0.1.7-rc.1 <0.3.0-0')).toBe('>=0.1.7-rc.1 <0.3.0-0')
    expect(sanitizeDependencySpec('npm:@scope/pkg@^1.2.3')).toBe('npm:@scope/pkg@^1.2.3')
    expect(sanitizeDependencySpec('https://user:pass@example.com/a.tgz?token=abc')).toBe('[redacted-url]')
    expect(sanitizeDependencySpec('git+https://ghp_secret@github.com/org/repo.git')).toBe('[redacted-url]')
    expect(sanitizeDependencySpec('file:C:\\Users\\Alice\\dev\\plugin')).toBe('[local-path]')
    expect(sanitizeDependencySpec('link:../other')).toBe('[local-path]')
    expect(sanitizeDependencies({ a: '1.0.0', b: 'file:/tmp/x' })).toEqual({ a: '1.0.0', b: '[local-path]' })
  })

  it('fails closed to a safe metadata summary when cordis.patch.yml has unsupported or malformed YAML', () => {
    const ghProbe = ['ghp', '0123456789abcdefghijklmnopqrstuvwxyz'].join('_')
    const unsupportedSamples = [
      `- id: bad\n  config:\n    key: &anchor "${ghProbe}"\n    alias: *anchor`,
      '- id: bad\n  config:\n    key: |\n      -----BEGIN PRIVATE KEY-----\n      super-secret-block\n      -----END PRIVATE KEY-----',
      '\t- id: tabbed\n\t  token: sk-0123456789abcdef0123456789',
      'plugins:\n  secret: "sk-0123456789abcdef0123456789"',
    ]
    for (const yaml of unsupportedSamples) {
      const summary = summarizeCordisPatch(yaml, 'cordis.patch.yml')
      expect(summary.status).toBe('unparsed')
      expect(summary.file).toBe('cordis.patch.yml')
      expect(summary.bytes).toBe(Buffer.byteLength(yaml, 'utf8'))
      expect(summary.lines).toBe(yaml.split(/\r?\n/).length)
      const serialized = JSON.stringify(summary)
      expect(serialized).not.toContain('ghp_')
      expect(serialized).not.toContain('sk-0123456789')
      expect(serialized).not.toContain('super-secret-block')
    }
  })

  it('scrubs Windows home path variants case-insensitively across native, POSIX, and escaped forms', () => {
    const dir = home()
    const dshHome = path.join(dir, '.dsh')
    const webDir = path.join(dshHome, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(path.join(webDir, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  config:',
      '    mapTileAttribution: "Paths: C:\\\\Users\\\\Alice\\\\a, c:\\\\Users\\\\Alice\\\\b, C:/Users/Alice/c, C:\\\\\\\\Users\\\\\\\\Alice\\\\\\\\d"',
    ].join('\n'))

    const winHome = 'C:\\Users\\Alice'
    const { run } = fakeRun({ dsh: '0.2.0-rc.2', pnpm: '10.33.0' })
    const { bundle, json } = diagnose(parseArgs(['diagnose']), {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: winHome,
    })

    expect(bundle.selfCheck.zeroSecretLeaks).toBe(true)
    expect(findLeaks(json, [], { checkHomePath: true, home: winHome })).toEqual([])
    expect(json.toLowerCase()).not.toContain('users\\alice')
    expect(json.toLowerCase()).not.toContain('users/alice')
    expect(json.toLowerCase()).not.toContain('users\\\\alice')
    expect(bundle.profile.cordisPatch.entries[0].config.mapTileAttribution).toContain('~')
  })

  it('computes selfCheck.zeroSecretLeaks dynamically and exits non-zero without printing or writing when a leak is forced', () => {
    const dir = home()
    const dshHome = path.join(dir, '.dsh')
    const webDir = path.join(dshHome, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    const forcedLeakProbe = ['ghp', '0123456789abcdefghijklmnopqrstuvwxyz'].join('_')
    writeFileSync(path.join(webDir, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  config:',
      `    mapTileAttribution: "${forcedLeakProbe}"`,
    ].join('\n'))

    const outFile = path.join(dir, 'should-not-exist.json')
    const { run } = fakeRun()
    const io = quiet()

    // Inject a broken no-op redactor to force a leak past sanitization
    const noopRedact = v => v
    expect(() => diagnose(parseArgs(['diagnose']), {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: dir,
      _redact: noopRedact,
    })).toThrow(/credential/)

    const logged = []
    const errors = []
    const code = main(['diagnose', '--out', outFile], {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: dir,
      log: s => logged.push(s),
      error: s => errors.push(s),
      _redact: noopRedact,
    })
    expect(code).toBe(1)
    expect(logged).toEqual([])
    expect(errors.join('\n')).toMatch(/credential/)
    expect(existsSync(outFile)).toBe(false)
    expect(io.out).toEqual([])
  })

  it('redacts third-party numeric/boolean config values without leaking or failing diagnose', () => {
    const dir = home()
    const dshHome = path.join(dir, '.dsh')
    const webDir = path.join(dshHome, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(path.join(webDir, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  config:',
      '    enableWidget: true',
      '    maxWidgetHeight: 1600',
      '    unknownNum: 99999999',
      '- id: third-party',
      '  config:',
      '    password: 12345678',
      '    pin: 654321',
      '    enabled: true',
    ].join('\n'))

    const { run } = fakeRun({ dsh: '0.2.0-rc.2', pnpm: '10.33.0' })
    const { bundle, json } = diagnose(parseArgs(['diagnose']), {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: dir,
    })

    expect(bundle.selfCheck.zeroSecretLeaks).toBe(true)
    expect(json).not.toContain('12345678')
    expect(json).not.toContain('654321')
    expect(json).not.toContain('99999999')
    expect(bundle.profile.cordisPatch.entries[0].config).toEqual({
      enableWidget: true,
      maxWidgetHeight: 1600,
      unknownNum: '[redacted]',
    })
    expect(bundle.profile.cordisPatch.entries[1].config).toEqual({
      password: '[redacted]',
      pin: '[redacted]',
      enabled: '[redacted]',
    })
  })

  it('validates YAML keys via allowlist and resists __proto__ prototype pollution', () => {
    const yaml = [
      '- id: third-party',
      '  config:',
      '    "https://internal.corp:8443/hook": "secret"',
      '    "db.internal.corp.local": "secret"',
      '    "__proto__": "polluted"',
      '    "constructor": "polluted"',
      '    "tok_9fK2mP8qR4vW7xZ1bN5cT0yL3hJ6dS8a": "secret"',
      '    safeKey: "secret"',
      '- "https://other.internal/endpoint": "x"',
      '  "__proto__": "y"',
      '  validActionKey: "z"',
    ].join('\n')

    const summary = summarizeCordisPatch(yaml, 'cordis.patch.yml')
    expect(summary.status).toBe('parsed')
    expect(({}).polluted).toBeUndefined()
    expect(summary.entries[0].configKeys).toEqual([
      '[redacted]',
      '[redacted]',
      '[redacted]',
      '[redacted]',
      '[redacted]',
      'safeKey',
    ])
    expect(Object.keys(summary.entries[0].config)).toEqual(['[redacted]', 'safeKey'])
    expect(summary.entries[0].config.safeKey).toBe('[redacted]')
    expect(summary.entries[1]).toEqual({
      action: 'other',
      keys: ['[redacted]', '[redacted]', 'validActionKey'],
    })
    const serialized = JSON.stringify(summary)
    expect(serialized).not.toContain('internal.corp')
    expect(serialized).not.toContain('other.internal')
    expect(serialized).not.toContain('__proto__')
    expect(serialized).not.toContain('tok_9fK2mP8q')
  })

  it('redacts mapTileUrl path segments to prevent path-embedded API key leaks and fails closed if bypassed', () => {
    const dir = home()
    const dshHome = path.join(dir, '.dsh')
    const webDir = path.join(dshHome, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    const pathToken = 't0k3n9a8b7c6d5e4f3A2B1C0D9E8F7G6H'
    const mapTileUrl = `https://tiles.example.invalid/v1/${pathToken}/{z}/{x}/{y}.png`
    writeFileSync(path.join(webDir, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  config:',
      `    mapTileUrl: "${mapTileUrl}"`,
      '    mapTileAttribution: "© Tiles"',
    ].join('\n'))

    const { run } = fakeRun({ dsh: '0.2.0-rc.2', pnpm: '10.33.0' })
    const { bundle, json } = diagnose(parseArgs(['diagnose', '--json']), {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: dir,
    })

    expect(bundle.selfCheck.zeroSecretLeaks).toBe(true)
    expect(bundle.profile.cordisPatch.entries[0].config.mapTileUrl).toBe('https://tiles.example.invalid/[redacted-path]')
    expect(json).not.toContain(pathToken)
    expect(findLeaks(json, [pathToken], { checkHomePath: true, home: dir })).toEqual([])

    // Root-only HTTPS mapTileUrl keeps origin; non-HTTPS / userinfo / query still fall back to [redacted-url]
    const rootSummary = summarizeCordisPatch([
      '- id: intelligent-ui',
      '  config:',
      '    mapTileUrl: "https://tile.openstreetmap.org/"',
    ].join('\n'))
    expect(rootSummary.entries[0].config.mapTileUrl).toBe('https://tile.openstreetmap.org')

    const httpSummary = summarizeCordisPatch([
      '- id: intelligent-ui',
      '  config:',
      '    mapTileUrl: "http://tiles.example.invalid/{z}/{x}/{y}.png"',
    ].join('\n'))
    expect(httpSummary.entries[0].config.mapTileUrl).toBe('[redacted-url]')

    // Fail-closed check: if a path-embedded high-entropy URL token reaches diagnose output unredacted, diagnose must throw
    writeFileSync(path.join(webDir, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  config:',
      `    mapTileAttribution: "${mapTileUrl}"`,
    ].join('\n'))
    expect(() => diagnose(parseArgs(['diagnose']), {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: dir,
    })).toThrow(/high-entropy-token/)
  })

  it('scrubs colonless URI tokens, quoted special-char passwords, and prefixed keys in diagnose --out', () => {
    const dir = home()
    const dshHome = path.join(dir, '.dsh')
    const webDir = path.join(dshHome, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    const outFile = path.join(dir, 'out', 'hardened-diag.json')

    const uriToken = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'
    const specialPass = 'Inert!Pass@2026#'
    const prefixedVal = 'InertSecretValue123'
    writeFileSync(path.join(webDir, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  config:',
      `    mapTileAttribution: "https://${uriToken}@example.invalid/r password=\\"${specialPass}\\" db_password=${prefixedVal}"`,
    ].join('\n'))

    const { run } = fakeRun({ dsh: '0.2.0-rc.2', pnpm: '10.33.0' })
    const io = quiet()
    const code = main(['diagnose', '--out', outFile], {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: dir,
      ...io,
    })
    expect(code).toBe(0)
    const written = readFileSync(outFile, 'utf8')
    const parsed = JSON.parse(written)
    expect(parsed.selfCheck.zeroSecretLeaks).toBe(true)
    expect(written).not.toContain(uriToken)
    expect(written).not.toContain(specialPass)
    expect(written).not.toContain(prefixedVal)

    // Verify fail-closed when redactor is bypassed
    const blockedOut = path.join(dir, 'out', 'blocked-diag.json')
    const blockedCode = main(['diagnose', '--out', blockedOut], {
      run,
      env: { DSH_HOME: dshHome },
      nodeVersion: '22.13.0',
      home: dir,
      ...quiet(),
      _redact: v => v,
    })
    expect(blockedCode).toBe(1)
    expect(existsSync(blockedOut)).toBe(false)
  })
})
