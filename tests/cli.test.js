import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { diagnose, isSupportedDsh, isSupportedNode, main, parseArgs, parseVersionOutput, planCommand, profileDir, shellLine } from '../bin/cli.mjs'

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
    expect(isSupportedDsh('0.1.5-rc.3')).toBe(false)
    expect(isSupportedDsh('0.4.0-alpha.1')).toBe(false)
    expect(isSupportedDsh('0.4.0')).toBe(false)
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
})
