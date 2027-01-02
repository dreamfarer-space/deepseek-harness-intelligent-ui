// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyPatch, snapshotOf } from '../src/catalog/patch.js'
import { registerComponentExtension, CATALOG_API_VERSION, type CatalogExtension, type ExtensionHandle } from '../client-src/catalog/extensions.tsx'
import { ComposeView } from '../client-src/compose/ComposeView.tsx'
import { RenderView } from '../client-src/catalog/RenderView.tsx'
import { PatchView } from '../client-src/catalog/PatchView.tsx'
import { TurnTail } from '../client-src/TurnTail.tsx'
import { mount as mountPortable } from '../renderer-src/index.tsx'
import { en } from '../client-src/locales.ts'
import { resetUiStateMemory, setUiState } from '../client-src/state.ts'
import { noteUiVersion, resetUiVersions } from '../client-src/versions.ts'
import type { ToolResultNode, ToolViewProps } from '../client-src/types/dsh.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const t = ((key: keyof typeof en, vars?: Record<string, string | number>) =>
  en[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ''))) as ToolViewProps['t']
const options = [
  { id: 'sqlite', label: 'SQLite sync', description: 'Keep local data and add sync.', prompt: 'Discuss SQLite sync for a solo developer on a limited budget. No files or coding.' },
  { id: 'supabase', label: 'Supabase', description: 'Managed backend.', prompt: 'Discuss Supabase for a solo developer on a limited budget. No files or coding.' },
  { id: 'custom', label: 'Custom backend', prompt: 'Discuss a custom backend. No files or coding.' },
]
const props = { question: 'Which route?', recommended: 'sqlite', options }
const tree = (p = props) => ({ root: 'choice', components: [{ id: 'choice', type: 'Choice', props: p }] })
const block = (args: unknown, extra: Partial<ToolResultNode> = {}): ToolResultNode => ({
  kind: 'tool-result', callId: 'choices', call: { name: 'ui_render', argsRaw: JSON.stringify(args) },
  content: [], isError: false, meta: { ok: true }, ...extra,
})
let host: HTMLDivElement
let root: Root
let send: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>
let sendNew: ReturnType<typeof vi.fn<(text: string, callId: string, nodeId: string) => Promise<void>>>
beforeEach(() => {
  localStorage.clear()
  resetUiStateMemory()
  resetUiVersions()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  send = vi.fn(async () => {})
  sendNew = vi.fn(async () => {})
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const base = () => ({ callId: 'choices', toolName: 'ui_render', t, sendPrompt: send, sendNewSessionPrompt: sendNew })
const view = (p = props) => <RenderView {...base()} phase="result" block={block(tree(p))} />
const render = (element = view()) => act(() => root.render(element))
const radios = () => [...host.querySelectorAll<HTMLInputElement>('input[type=radio]')]
const submitButton = () => host.querySelector<HTMLButtonElement>('.diui-choice-submit')!
const choose = (index: number) => act(() => radios()[index]!.click())
const submit = () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
function reload() {
  act(() => root.unmount())
  resetUiStateMemory()
  root = createRoot(host)
  render()
}

describe('Choice decisions', () => {
  it('offers accessible choices without preselecting the recommendation or sending before confirmation', async () => {
    render()
    expect(host.querySelector('legend')!.textContent).toBe(props.question)
    expect(host.querySelector('.diui-choice-recommended')!.textContent).toBe('Recommended')
    expect(radios().every(radio => !radio.checked)).toBe(true)
    expect(submitButton().disabled).toBe(true)
    await act(async () => { submit() })
    expect(send).not.toHaveBeenCalled()
    choose(1)
    expect(radios().map(radio => radio.checked)).toEqual([false, true, false])
    expect(submitButton().disabled).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(sendNew).not.toHaveBeenCalled()
    const description = radios()[1]!.getAttribute('aria-describedby')!
    expect(document.getElementById(description)!.textContent).toBe(options[1]!.description)
  })

  it('sends only the selected prompt to the current conversation after confirmation, then stays locked', async () => {
    render()
    choose(1)
    await act(async () => { submit() })
    expect(send).toHaveBeenCalledExactlyOnceWith(options[1]!.prompt)
    expect(sendNew).not.toHaveBeenCalled()
    expect(submitButton().textContent).toBe(en['choice.sent'])
    expect(submitButton().disabled).toBe(true)
    await act(async () => { submit() })
    expect(send).toHaveBeenCalledTimes(1)
    reload()
    expect(radios()[1]!.checked).toBe(true)
    expect(submitButton().disabled).toBe(true)
    await act(async () => { submit() })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('deduplicates same-frame submissions and disables selection while sending', async () => {
    let release!: () => void
    send.mockImplementation(() => new Promise(resolve => { release = resolve }))
    render()
    choose(0)
    await act(async () => { submit(); submit() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(host.querySelector('fieldset')!.disabled).toBe(true)
    choose(1)
    expect(radios()[0]!.checked).toBe(true)
    await act(async () => { release() })
    expect(submitButton().disabled).toBe(true)
  })

  it.each(['current', 'new'])('accepts only the first destination when %s is clicked first', async target => {
    let release!: () => void
    const sending = target === 'new' ? sendNew : send
    sending.mockImplementation(() => new Promise(resolve => { release = resolve }))
    render()
    choose(0)
    const newButton = host.querySelector<HTMLButtonElement>('button[type=button]')!
    await act(async () => {
      if (target === 'new') { newButton.click(); submit() }
      else { submit(); newButton.click() }
    })
    expect(sending).toHaveBeenCalledTimes(1)
    expect(target === 'new' ? send : sendNew).not.toHaveBeenCalled()
    await act(async () => { release() })
    expect(submitButton().disabled).toBe(true)
  })

  it('restores an unsubmitted selection after reload without submitting', () => {
    render()
    choose(2)
    reload()
    expect(radios()[2]!.checked).toBe(true)
    expect(submitButton().disabled).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('preserves selection through ui_patch, but never chooses a replacement for a removed option', () => {
    render()
    choose(1)
    let snapshot = snapshotOf('choices', tree())
    const patch = (newOptions: typeof options) => {
      const args = { uiId: 'choices', baseVersion: snapshot.version,
        ops: [{ op: 'setProps', id: 'choice', props: { options: newOptions } }] }
      const result = applyPatch(snapshot, args)
      if (!result.ok) throw new Error(result.errors.join())
      snapshot = result.ui
      render(<PatchView {...base()} callId={`patch-${snapshot.version}`} toolName="ui_patch" phase="result"
        block={block(args, { meta: { ok: true, ui: snapshot } })} />)
    }
    patch(options.map(option => ({ ...option, description: 'Updated description' })))
    expect(radios()[1]!.checked).toBe(true)
    patch([options[1]!, options[2]!, options[0]!])
    expect(radios()[0]!.checked).toBe(true)
    patch([options[0]!, options[2]!])
    expect(radios().every(radio => !radio.checked)).toBe(true)
    expect(submitButton().disabled).toBe(true)
    expect(send).not.toHaveBeenCalled()
  })

  it('uses the existing bridge length policy and surfaces its rejection', async () => {
    render(view({ ...props, options: [{ ...options[0]!, prompt: 'x'.repeat(5000) }, options[1]!] }))
    choose(0)
    await act(async () => { submit() })
    expect(send).not.toHaveBeenCalled()
    expect(host.querySelector('[role=status]')!.textContent).toMatch(/exceeds .* characters/)
    expect(submitButton().disabled).toBe(false)
  })

  it('escapes model-provided labels and descriptions as text', () => {
    render(view({ ...props, options: [
      { ...options[0]!, id: 'spaces allowed', label: '<img src=x onerror=alert(1)>', description: '<script>alert(1)</script>' },
      options[1]!,
    ], recommended: 'spaces allowed' }))
    expect(host.querySelector('img,script')).toBeNull()
    expect(host.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(document.getElementById(radios()[0]!.getAttribute('aria-describedby')!)!.textContent).toContain('<script>')
  })
})

describe('Multi-Choice groups (Issue #109)', () => {
  const c1 = {
    id: 'c1', type: 'Choice', props: {
      question: 'Which frontend?',
      options: [
        { id: 'react', label: 'React', prompt: 'Use React with TypeScript.' },
        { id: 'vue', label: 'Vue', prompt: 'Use Vue 3 with TypeScript.' },
      ],
    },
  }
  const c2 = {
    id: 'c2', type: 'Choice', props: {
      question: 'Which database?',
      options: [
        { id: 'sqlite', label: 'SQLite', prompt: 'Use SQLite locally.' },
        { id: 'pg', label: 'PostgreSQL', prompt: 'Use PostgreSQL.' },
      ],
    },
  }
  const multiTree = (components = [
    { id: 'stack', type: 'Stack', children: ['c1', 'c2'] },
    c1,
    c2,
  ]) => ({ root: 'stack', components })

  it('answers multiple Choices in any order inside RenderView and sends every answer together', async () => {
    const el = <RenderView {...base()} callId="mc-1" phase="result" block={{ ...block(multiTree()), callId: 'mc-1' }} />
    render(el)
    // One shared submit footer instead of competing per-Choice buttons.
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
    expect(submitButton().disabled).toBe(true)

    // Pick choice2 BEFORE choice1.
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('1 / 2 answered')
    expect(submitButton().disabled).toBe(true)
    expect(send).not.toHaveBeenCalled()

    // Now pick choice1.
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('2 / 2 answered')
    expect(submitButton().disabled).toBe(false)

    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse PostgreSQL.',
    )
    expect(sendNew).not.toHaveBeenCalled()
    expect(submitButton().disabled).toBe(true)
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].every(fs => fs.disabled)).toBe(true)

    // Reload preserves both checked answers and locked state.
    act(() => root.unmount())
    resetUiStateMemory()
    root = createRoot(host)
    render(el)
    expect(host.querySelector<HTMLInputElement>('input[value=vue]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=pg]')!.checked).toBe(true)
    expect(submitButton().disabled).toBe(true)
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].every(fs => fs.disabled)).toBe(true)
  })

  it('supports mixing single-select and multi-select Choices in one group without nesting forms', async () => {
    const multiSelectChoice = {
      id: 'c2', type: 'Choice', props: {
        question: 'Which features?',
        multiple: true,
        minSelect: 2,
        options: [
          { id: 'dark', label: 'Dark mode', prompt: 'Enable dark mode.' },
          { id: 'keys', label: 'Shortcuts', prompt: 'Enable keyboard shortcuts.' },
          { id: 'export', label: 'Export', prompt: 'Enable CSV export.' },
        ],
      },
    }
    const withForm = multiTree([
      { id: 'stack', type: 'Stack', children: ['c1', 'c2', 'noteForm'] },
      c1,
      multiSelectChoice,
      { id: 'noteForm', type: 'Form', props: { title: 'Extra note', fields: [{ name: 'note', label: 'Note', type: 'text' }] } },
    ])
    render(<RenderView {...base()} callId="mc-mix" phase="result" block={{ ...block(withForm), callId: 'mc-mix' }} />)
    // Never produce invalid nested <form> elements when a Form sits alongside a ChoiceGroup.
    expect(host.querySelector('form form')).toBeNull()

    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=export]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('1 / 2 answered')
    expect(submitButton().disabled).toBe(true)

    act(() => host.querySelector<HTMLInputElement>('input[value=dark]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('2 / 2 answered')
    expect(submitButton().disabled).toBe(false)

    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which frontend?\nUse React with TypeScript.\n\n2. Which features?\nEnable dark mode.\nEnable CSV export.',
    )
  })

  it('coordinates Choice cards across separate catalog blocks in ComposeView', async () => {
    const composed = {
      title: 'Architecture decisions',
      blocks: [
        { id: 'm1', type: 'markdown', text: 'Pick your frontend:' },
        { id: 'b1', type: 'catalog', root: 'c1', components: [c1] },
        { id: 'm2', type: 'markdown', text: 'Pick your database:' },
        { id: 'b2', type: 'catalog', root: 'c2', components: [c2] },
      ],
    }
    const el = (
      <ComposeView
        {...base()}
        callId="comp-mc"
        toolName="ui_compose"
        phase="result"
        block={{
          kind: 'tool-result', callId: 'comp-mc',
          call: { name: 'ui_compose', argsRaw: JSON.stringify(composed) },
          content: [], isError: false, meta: { ok: true },
        }}
      />
    )
    render(el)
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which frontend?\nUse React with TypeScript.\n\n2. Which database?\nUse SQLite locally.',
    )
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].every(fs => fs.disabled)).toBe(true)
  })

  it('coordinates Choice cards emitted in separate ui_render calls in the same TurnTail', async () => {
    const r1: ToolResultNode = {
      kind: 'tool-result', callId: 'turn-c1', seq: 1,
      call: { name: 'ui_render', argsRaw: JSON.stringify({ title: 'Q1', root: 'c1', components: [c1] }) },
      content: [], isError: false, meta: { ok: true },
    }
    const r2: ToolResultNode = {
      kind: 'tool-result', callId: 'turn-c2', seq: 2,
      call: { name: 'ui_render', argsRaw: JSON.stringify({ title: 'Q2', root: 'c2', components: [c2] }) },
      content: [], isError: false, meta: { ok: true },
    }
    const owner = { seq: 3, turn: { start: { time: Date.now() }, end: { seq: 3 }, data: { get: () => ({ results: [r1, r2] }) } } }
    const tail = <TurnTail {...owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
    render(tail)
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    expect(submitButton().disabled).toBe(true)
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    expect(submitButton().disabled).toBe(true)
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    expect(submitButton().disabled).toBe(false)
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which frontend?\nUse React with TypeScript.\n\n2. Which database?\nUse PostgreSQL.',
    )
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].every(fs => fs.disabled)).toBe(true)
  })

  it('freezes and retries a failed new-session multi-Choice submission across ui_patch and reload', async () => {
    sendNew.mockRejectedValueOnce(new Error('offline'))
    const def = multiTree()
    render(<RenderView {...base()} callId="mc-new" phase="result" block={{ ...block(def), callId: 'mc-new' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    const newBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    await act(async () => { newBtn.click() })
    expect(sendNew).toHaveBeenCalledTimes(1)
    const firstPayload = sendNew.mock.calls[0]![0]
    const firstNodeId = sendNew.mock.calls[0]![2]
    expect(firstPayload).toBe('1. Which frontend?\nUse React with TypeScript.\n\n2. Which database?\nUse SQLite locally.')
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].every(fs => fs.disabled)).toBe(true)
    expect(submitButton().textContent).toContain(en['session.retry'])

    // Even if a ui_patch removes c2 and sets c1 to current, retry still resumes the frozen new-session task.
    const patched = applyPatch(snapshotOf('mc-new', def), {
      uiId: 'mc-new', baseVersion: 1,
      ops: [
        { op: 'removeNode', id: 'c2' },
        { op: 'setProps', id: 'c1', props: { sessionTarget: 'current' } },
      ],
    })
    if (!patched.ok) throw new Error(patched.errors.join('\n'))
    act(() => root.unmount())
    resetUiStateMemory()
    root = createRoot(host)
    render(<PatchView {...base()} callId="patch-mc" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-mc', call: null, content: [], isError: false, meta: { ok: true, ui: patched.ui } }} />)
    expect(submitButton().textContent).toContain(en['session.retry'])
    await act(async () => { submitButton().click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew.mock.calls[1]![0]).toBe(firstPayload)
    expect(sendNew.mock.calls[1]![2]).toBe(firstNodeId)
    expect(send).not.toHaveBeenCalled()
    expect(submitButton().disabled).toBe(true)
  })

  it('keeps Choices independent when explicit sessionTargets conflict or when separated into different Tabs', async () => {
    const conflict = multiTree([
      { id: 'stack', type: 'Stack', children: ['c1', 'c2'] },
      { ...c1, props: { ...c1.props, sessionTarget: 'current' } },
      { ...c2, props: { ...c2.props, sessionTarget: 'new' } },
    ])
    render(<RenderView key="mc-conflict" {...base()} callId="mc-conflict" phase="result" block={{ ...block(conflict), callId: 'mc-conflict' }} />)
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(2)

    const tabbed = {
      root: 'tabs',
      components: [
        { id: 'tabs', type: 'Tabs', props: { labels: ['Frontend', 'Database'] }, children: ['c1', 'c2'] },
        c1,
        c2,
      ],
    }
    render(<RenderView key="mc-tabs" {...base()} callId="mc-tabs" phase="result" block={{ ...block(tabbed), callId: 'mc-tabs' }} />)
    // Tab 0 has only c1, so the user is never blocked by the hidden Tab 1.
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith('Use React with TypeScript.')

    // Two Choices inside the same tab panel DO coordinate together.
    send.mockClear()
    const tabbedPair = {
      root: 'tabs',
      components: [
        { id: 'tabs', type: 'Tabs', props: { labels: ['Setup', 'Notes'] }, children: ['pair', 'note'] },
        { id: 'pair', type: 'Stack', children: ['c1', 'c2'] },
        c1,
        c2,
        { id: 'note', type: 'Text', props: { text: 'Reference' } },
      ],
    }
    render(<RenderView key="mc-tabs-pair" {...base()} callId="mc-tabs-pair" phase="result" block={{ ...block(tabbedPair), callId: 'mc-tabs-pair' }} />)
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    expect(submitButton().disabled).toBe(true)
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    expect(submitButton().disabled).toBe(false)
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse PostgreSQL.',
    )
  })

  it('does not pull an already-submitted single Choice into a group when ui_patch adds a new Choice', async () => {
    const initial = { root: 'stack', components: [{ id: 'stack', type: 'Stack', children: ['c1'] }, c1] }
    render(<RenderView {...base()} callId="mc-added" phase="result" block={{ ...block(initial), callId: 'mc-added' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith('Use React with TypeScript.')

    const patched = applyPatch(snapshotOf('mc-added', initial), {
      uiId: 'mc-added', baseVersion: 1,
      ops: [
        { op: 'insertChild', parent: 'stack', id: 'c2', nodes: [c2] },
      ],
    })
    if (!patched.ok) throw new Error(patched.errors.join('\n'))
    render(<PatchView {...base()} callId="patch-added" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-added', call: null, content: [], isError: false, meta: { ok: true, ui: patched.ui } }} />)
    // c1 stays locked; c2 renders as its own active Choice.
    const fieldsets = [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    expect(fieldsets.map(fs => fs.disabled)).toEqual([true, false])
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    const activeSubmit = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-submit')].find(b => !b.disabled)!
    await act(async () => { activeSubmit.click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('Use PostgreSQL.')
  })

  // -------------------------------------------------------------------------
  // PR #125 review regressions: batch ownership, solo-frozen isolation & Tabs
  // -------------------------------------------------------------------------

  const c3 = {
    id: 'c3', type: 'Choice', props: {
      question: 'Which deployment target?',
      options: [
        { id: 'docker', label: 'Docker', prompt: 'Deploy with Docker.' },
        { id: 'fly', label: 'Fly.io', prompt: 'Deploy on Fly.io.' },
      ],
    },
  }
  const c4 = {
    id: 'c4', type: 'Choice', props: {
      question: 'Which CI provider?',
      options: [
        { id: 'gha', label: 'GitHub Actions', prompt: 'Use GitHub Actions.' },
        { id: 'gitlab', label: 'GitLab CI', prompt: 'Use GitLab CI.' },
      ],
    },
  }
  const c5 = {
    id: 'c5', type: 'Choice', props: {
      question: 'Which logging format?',
      options: [
        { id: 'json', label: 'JSON', prompt: 'Emit JSON logs.' },
        { id: 'pretty', label: 'Pretty', prompt: 'Emit pretty logs.' },
      ],
    },
  }
  const c6 = {
    id: 'c6', type: 'Choice', props: {
      question: 'Which metrics backend?',
      options: [
        { id: 'prom', label: 'Prometheus', prompt: 'Export Prometheus metrics.' },
        { id: 'otel', label: 'OTLP', prompt: 'Export OTLP metrics.' },
      ],
    },
  }

  function remountElement(el: React.ReactElement) {
    act(() => root.unmount())
    resetUiStateMemory()
    root = createRoot(host)
    render(el)
  }

  it('keeps submitted A+B locked while allowing newly patched C to answer and submit independently (and across reload)', async () => {
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const initial = multiTree()
    render(<RenderView key="p1-ab-c" {...base()} callId="p1-ab-c" phase="result" block={{ ...block(initial), callId: 'p1-ab-c' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which frontend?\nUse React with TypeScript.\n\n2. Which database?\nUse PostgreSQL.',
    )

    // Patch inserts Choice C into the same Stack.
    const patched = applyPatch(snapshotOf('p1-ab-c', initial), {
      uiId: 'p1-ab-c', baseVersion: 1,
      ops: [{ op: 'insertChild', parent: 'stack', id: 'c3', nodes: [c3] }],
    })
    if (!patched.ok) throw new Error(patched.errors.join('\n'))
    const patchEl = <PatchView key="p1-ab-c-v2" {...base()} callId="patch-ab-c" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-ab-c', call: null, content: [], isError: false, meta: { ok: true, ui: patched.ui } }} />
    render(patchEl)

    // A and B remain locked; C is editable with its own standalone submit button.
    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, false])
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    expect(submitButton().disabled).toBe(true)

    // Reload BEFORE submitting C keeps A & B locked and C editable.
    remountElement(patchEl)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, false])
    expect(host.querySelector<HTMLInputElement>('input[value=react]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=pg]')!.checked).toBe(true)

    // Submit C -> sends ONLY C's prompt (never re-sends A or B).
    act(() => host.querySelector<HTMLInputElement>('input[value=docker]')!.click())
    expect(submitButton().disabled).toBe(false)
    now += 1500
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('Deploy with Docker.')
    expect(sendNew).not.toHaveBeenCalled()
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true])

    // Reload AFTER submitting C keeps all three locked with their selected answers.
    remountElement(patchEl)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true])
    expect(host.querySelector<HTMLInputElement>('input[value=docker]')!.checked).toBe(true)
    expect([...host.querySelectorAll<HTMLButtonElement>('.diui-choice-submit')].every(b => b.disabled)).toBe(true)
  })

  it('forms a new joint group for newly patched C+D after A+B submitted without re-sending A+B', async () => {
    let now = 20_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const initial = multiTree()
    render(<RenderView key="p1-ab-cd" {...base()} callId="p1-ab-cd" phase="result" block={{ ...block(initial), callId: 'p1-ab-cd' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse SQLite locally.',
    )

    const patched = applyPatch(snapshotOf('p1-ab-cd', initial), {
      uiId: 'p1-ab-cd', baseVersion: 1,
      ops: [
        { op: 'insertChild', parent: 'stack', id: 'c3', nodes: [c3] },
        { op: 'insertChild', parent: 'stack', id: 'c4', nodes: [c4] },
      ],
    })
    if (!patched.ok) throw new Error(patched.errors.join('\n'))
    const patchEl = <PatchView key="p1-ab-cd-v2" {...base()} callId="patch-ab-cd" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-ab-cd', call: null, content: [], isError: false, meta: { ok: true, ui: patched.ui } }} />
    render(patchEl)

    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, false, false])
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
    expect(submitButton().disabled).toBe(true)

    // Pick D first, then C.
    act(() => host.querySelector<HTMLInputElement>('input[value=gha]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('1 / 2 answered')
    expect(submitButton().disabled).toBe(true)

    act(() => host.querySelector<HTMLInputElement>('input[value=fly]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('2 / 2 answered')
    expect(submitButton().disabled).toBe(false)

    now += 1500
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(
      '1. Which deployment target?\nDeploy on Fly.io.\n\n2. Which CI provider?\nUse GitHub Actions.',
    )
    expect(sendNew).not.toHaveBeenCalled()
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true, true])

    // Reload preserves all four checked & locked with one locked summary footer.
    remountElement(patchEl)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true, true])
    expect(host.querySelector<HTMLInputElement>('input[value=vue]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=sqlite]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=fly]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=gha]')!.checked).toBe(true)
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    expect(submitButton().disabled).toBe(true)

    // A later patch adding Choice E still leaves E editable.
    const patched2 = applyPatch(patched.ui, {
      uiId: 'p1-ab-cd', baseVersion: 2,
      ops: [{ op: 'insertChild', parent: 'stack', id: 'c5', nodes: [c5] }],
    })
    if (!patched2.ok) throw new Error(patched2.errors.join('\n'))
    render(<PatchView key="p1-ab-cd-v3" {...base()} callId="patch-ab-cde" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-ab-cde', call: null, content: [], isError: false, meta: { ok: true, ui: patched2.ui } }} />)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true, true, false])
  })

  it('preserves a solo-frozen Choice retry when ui_patch adds another Choice (or a pair of Choices)', async () => {
    let now = 30_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    sendNew.mockRejectedValueOnce(new Error('offline'))
    const initial = { root: 'stack', components: [{ id: 'stack', type: 'Stack', children: ['c1'] }, c1] }
    render(<RenderView key="p1-solo" {...base()} callId="p1-solo" phase="result" block={{ ...block(initial), callId: 'p1-solo' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    const newBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    await act(async () => { newBtn.click() })
    expect(sendNew).toHaveBeenCalledTimes(1)
    expect(sendNew).toHaveBeenLastCalledWith('Use React with TypeScript.', 'p1-solo', 'c1#react')
    expect(host.querySelector<HTMLFieldSetElement>('.diui-choice fieldset')!.disabled).toBe(true)
    expect(submitButton().textContent).toContain(en['session.retry'])

    // Patch inserts Choice B -> A MUST stay frozen with its Retry launch; B is independent and editable.
    const patched = applyPatch(snapshotOf('p1-solo', initial), {
      uiId: 'p1-solo', baseVersion: 1,
      ops: [{ op: 'insertChild', parent: 'stack', id: 'c2', nodes: [c2] }],
    })
    if (!patched.ok) throw new Error(patched.errors.join('\n'))
    const patchEl = <PatchView key="p1-solo-v2" {...base()} callId="patch-solo" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-solo', call: null, content: [], isError: false, meta: { ok: true, ui: patched.ui } }} />
    render(patchEl)

    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    const submits = () => [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-submit')]
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false])
    expect(submits()).toHaveLength(2)
    expect(submits()[0]!.textContent).toContain(en['session.retry'])
    expect(submits()[0]!.textContent).toContain(en['session.targetNew'])
    expect(submits()[0]!.disabled).toBe(false)
    expect(submits()[1]!.disabled).toBe(true)

    // Reload preserves A frozen and B editable.
    remountElement(patchEl)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false])
    expect(submits()[0]!.textContent).toContain(en['session.retry'])

    // Submitting B to current session sends ONLY B (never includes frozen A).
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    now += 1500
    await act(async () => { submits()[1]!.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith('Use PostgreSQL.')
    expect(sendNew).toHaveBeenCalledTimes(1)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true])
    expect(submits()[0]!.textContent).toContain(en['session.retry'])
    expect(submits()[0]!.disabled).toBe(false)

    // Retrying A reuses the exact original payload, callId, and launch action id.
    now += 1500
    await act(async () => { submits()[0]!.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith('Use React with TypeScript.', 'p1-solo', 'c1#react')
    expect(send).toHaveBeenCalledTimes(1)
    expect(submits()[0]!.disabled).toBe(true)
    expect(submits()[0]!.textContent).toBe(en['session.started'])

    // Also verify solo-frozen A + newly added pair (B, C): A keeps Retry launch while B+C form a fresh group.
    send.mockClear()
    sendNew.mockClear()
    sendNew.mockRejectedValueOnce(new Error('offline'))
    const initial2 = { root: 'stack', components: [{ id: 'stack', type: 'Stack', children: ['c1'] }, c1] }
    render(<RenderView key="p1-solo-pair" {...base()} callId="p1-solo-pair" phase="result" block={{ ...block(initial2), callId: 'p1-solo-pair' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    const newBtn2 = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    await act(async () => { newBtn2.click() })
    expect(sendNew).toHaveBeenLastCalledWith('Use Vue 3 with TypeScript.', 'p1-solo-pair', 'c1#vue')

    const patchedPair = applyPatch(snapshotOf('p1-solo-pair', initial2), {
      uiId: 'p1-solo-pair', baseVersion: 1,
      ops: [
        { op: 'insertChild', parent: 'stack', id: 'c2', nodes: [c2] },
        { op: 'insertChild', parent: 'stack', id: 'c3', nodes: [c3] },
      ],
    })
    if (!patchedPair.ok) throw new Error(patchedPair.errors.join('\n'))
    render(<PatchView key="p1-solo-pair-v2" {...base()} callId="patch-solo-pair" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-solo-pair', call: null, content: [], isError: false, meta: { ok: true, ui: patchedPair.ui } }} />)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false, false])
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=docker]')!.click())
    const activeGroupSubmit = host.querySelector<HTMLButtonElement>('[data-batch-state=active] .diui-choice-submit')!
    now += 1500
    await act(async () => { activeGroupSubmit.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which database?\nUse SQLite locally.\n\n2. Which deployment target?\nDeploy with Docker.',
    )
    // A's Retry launch is still intact and retries with exact original identity.
    const soloRetry = host.querySelector<HTMLButtonElement>('form.diui-choice .diui-choice-submit')!
    expect(soloRetry.textContent).toContain(en['session.retry'])
    now += 1500
    await act(async () => { soloRetry.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith('Use Vue 3 with TypeScript.', 'p1-solo-pair', 'c1#vue')
  })

  it('isolates newly patched Choices from a frozen multi-Choice group and preserves retry recovery across reload and TurnTail', async () => {
    let now = 40_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    sendNew.mockRejectedValueOnce(new Error('offline'))
    const def = multiTree()
    render(<RenderView key="p1-fg" {...base()} callId="p1-fg" phase="result" block={{ ...block(def), callId: 'p1-fg' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    const newBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    await act(async () => { newBtn.click() })
    expect(sendNew).toHaveBeenCalledTimes(1)
    const frozenPayload = '1. Which frontend?\nUse React with TypeScript.\n\n2. Which database?\nUse SQLite locally.'
    const frozenActionId = sendNew.mock.calls[0]![2]
    expect(sendNew).toHaveBeenLastCalledWith(frozenPayload, 'p1-fg', frozenActionId)
    expect(host.textContent).toContain('offline')

    // Patch inserts single Choice C while A+B are frozen -> A+B stay frozen, C is standalone and editable.
    const patchedSingle = applyPatch(snapshotOf('p1-fg', def), {
      uiId: 'p1-fg', baseVersion: 1,
      ops: [{ op: 'insertChild', parent: 'stack', id: 'c3', nodes: [c3] }],
    })
    if (!patchedSingle.ok) throw new Error(patchedSingle.errors.join('\n'))
    const patchSingleEl = <PatchView key="p1-fg-single" {...base()} callId="patch-fg-single" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-fg-single', call: null, content: [], isError: false, meta: { ok: true, ui: patchedSingle.ui } }} />
    render(patchSingleEl)
    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, false])
    expect(host.querySelector('[data-batch-state=frozen] .diui-choice-submit')!.textContent).toContain(en['session.retry'])
    expect(host.querySelector<HTMLButtonElement>('form.diui-choice .diui-choice-submit')!.disabled).toBe(true)

    // Patch inserts C AND D while A+B are frozen -> A+B stay frozen, C+D form a fresh group.
    const patched = applyPatch(snapshotOf('p1-fg', def), {
      uiId: 'p1-fg', baseVersion: 1,
      ops: [
        { op: 'insertChild', parent: 'stack', id: 'c3', nodes: [c3] },
        { op: 'insertChild', parent: 'stack', id: 'c4', nodes: [c4] },
      ],
    })
    if (!patched.ok) throw new Error(patched.errors.join('\n'))
    const patchEl = <PatchView key="p1-fg-v2" {...base()} callId="patch-fg" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-fg', call: null, content: [], isError: false, meta: { ok: true, ui: patched.ui } }} />
    render(patchEl)

    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, false, false])
    expect(host.querySelector('[data-batch-state=frozen] .diui-choice-submit')!.textContent).toContain(en['session.retry'])
    expect(host.querySelector('[data-batch-state=active] .diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')

    // Submit C+D to current session -> sends ONLY C+D, leaving A+B frozen!
    act(() => host.querySelector<HTMLInputElement>('input[value=docker]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=gitlab]')!.click())
    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-batch-state=active] .diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which deployment target?\nDeploy with Docker.\n\n2. Which CI provider?\nUse GitLab CI.',
    )
    expect(sendNew).toHaveBeenCalledTimes(1)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true, true])

    // Reload BEFORE retrying A+B -> frozen retry bar for A+B is still present, C+D stay locked.
    remountElement(patchEl)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true, true])
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-batch-state=frozen] .diui-choice-submit')!
    expect(retryBtn.textContent).toContain(en['session.retry'])
    expect(retryBtn.disabled).toBe(false)

    // Retry A+B -> reuses exact original payload, uiId, and launch action id.
    now += 1500
    await act(async () => { retryBtn.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith(frozenPayload, 'p1-fg', frozenActionId)
    expect(send).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-batch-state=frozen]')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('[data-batch-state=done] .diui-choice-submit')!.disabled).toBe(true)

    // Cross-TurnTail frozen recovery survives reload AND superseding one of the turn's tool calls.
    send.mockClear()
    sendNew.mockClear()
    sendNew.mockRejectedValueOnce(new Error('offline'))
    const r1: ToolResultNode = {
      kind: 'tool-result', callId: 'tt-c1', seq: 1,
      call: { name: 'ui_render', argsRaw: JSON.stringify({ title: 'Q1', root: 'c1', components: [c1] }) },
      content: [], isError: false, meta: { ok: true },
    }
    const r2: ToolResultNode = {
      kind: 'tool-result', callId: 'tt-c2', seq: 2,
      call: { name: 'ui_render', argsRaw: JSON.stringify({ title: 'Q2', root: 'c2', components: [c2] }) },
      content: [], isError: false, meta: { ok: true },
    }
    const owner = { seq: 3, turn: { start: { time: Date.now() }, end: { seq: 3 }, data: { get: () => ({ results: [r1, r2] }) } } }
    const tail = <TurnTail key="tt-frozen" {...owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
    render(tail)
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    const ttNewBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    now += 1500
    await act(async () => { ttNewBtn.click() })
    expect(sendNew).toHaveBeenCalledTimes(1)
    const ttPayload = '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse PostgreSQL.'
    const ttActionId = sendNew.mock.calls[0]![2]
    expect(sendNew).toHaveBeenLastCalledWith(ttPayload, 'tt-c1', ttActionId)

    // Even if tt-c1 is later superseded by a ui_patch, tt-c2 still belongs to the TurnTail frozen batch under tt-c1.
    act(() => { noteUiVersion('tt-c1', 2, 'Q1') })
    remountElement(tail)
    const ttRetry = host.querySelector<HTMLButtonElement>('[data-batch-state=frozen] .diui-choice-submit')!
    expect(ttRetry.textContent).toContain(en['session.retry'])
    now += 1500
    await act(async () => { ttRetry.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith(ttPayload, 'tt-c1', ttActionId)
  })

  it('coordinates Tabs internal ChoiceGroup independently alongside an outer ChoiceGroup, nested Tabs, ComposeView, and TurnTail', async () => {
    let now = 50_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    // Stack -> [Choice A, Choice B, Tabs(Panel 1: [Choice C, Choice D, NestedTabs([Choice E, Choice F])], Panel 2: [Choice hidden])]
    const treeWithTabs = {
      root: 'root',
      components: [
        { id: 'root', type: 'Stack', children: ['c1', 'c2', 'tabs'] },
        c1,
        c2,
        { id: 'tabs', type: 'Tabs', props: { labels: ['Panel 1', 'Panel 2'] }, children: ['panel1', 'panel2'] },
        { id: 'panel1', type: 'Stack', children: ['c3', 'c4', 'innerTabs'] },
        c3,
        c4,
        { id: 'innerTabs', type: 'Tabs', props: { labels: ['Observability', 'Info'] }, children: ['obs', 'info'] },
        { id: 'obs', type: 'Stack', children: ['c5', 'c6'] },
        c5,
        c6,
        { id: 'info', type: 'Text', props: { text: 'Observability info' } },
        {
          id: 'panel2', type: 'Choice', props: {
            question: 'Hidden tab question?',
            options: [
              { id: 'h1', label: 'Hidden A', prompt: 'Hidden A.' },
              { id: 'h2', label: 'Hidden B', prompt: 'Hidden B.' },
            ],
          },
        },
      ],
    }
    const el = <RenderView key="p2-tabs" {...base()} callId="p2-tabs" phase="result" block={{ ...block(treeWithTabs), callId: 'p2-tabs' }} />
    render(el)

    // Three independent ChoiceGroups: outer (c1+c2), Panel 1 (c3+c4), Nested Tab (c5+c6).
    const allSubmits = () => [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-submit')]
    expect(allSubmits()).toHaveLength(3)
    expect(allSubmits().every(b => b.disabled)).toBe(true)

    const outerFooter = host.querySelector<HTMLFormElement>('.diui-shell-body > .diui-choice-group-footer')!
    const outerTabsPanel = host.querySelector<HTMLElement>('.diui-tabs > .diui-tabpanel')!
    const panel1Footer = outerTabsPanel.querySelector<HTMLFormElement>(':scope > .diui-choice-group-footer')!
    const nestedPanel = outerTabsPanel.querySelector<HTMLElement>('.diui-tabs > .diui-tabpanel')!
    const nestedFooter = nestedPanel.querySelector<HTMLFormElement>(':scope > .diui-choice-group-footer')!

    // 1. Answer Panel 1's C + D -> ONLY Panel 1 submit enables; outer & nested stay disabled.
    act(() => host.querySelector<HTMLInputElement>('input[value=fly]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=gha]')!.click())
    expect(panel1Footer.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(false)
    expect(outerFooter.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)
    expect(nestedFooter.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)

    await act(async () => { panel1Footer.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which deployment target?\nDeploy on Fly.io.\n\n2. Which CI provider?\nUse GitHub Actions.',
    )

    // 2. Answer Nested Tabs E + F -> sends ONLY E + F; outer A + B still editable.
    act(() => host.querySelector<HTMLInputElement>('input[value=json]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=otel]')!.click())
    expect(nestedFooter.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(false)
    expect(outerFooter.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)
    now += 1500
    await act(async () => { nestedFooter.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(
      '1. Which logging format?\nEmit JSON logs.\n\n2. Which metrics backend?\nExport OTLP metrics.',
    )

    // 3. Switch outer Tabs to Panel 2 (which has its own independent Choice) and back -> hidden tab never blocked Panel 1 or outer.
    const outerTabButtons = [...host.querySelectorAll<HTMLButtonElement>('.diui-render > .diui-stack > .diui-tabs > .diui-tablist > [role=tab]')]
    act(() => { outerTabButtons[1]!.click() })
    expect(host.textContent).toContain('Hidden tab question?')
    expect(host.querySelector<HTMLFieldSetElement>('.diui-tabpanel .diui-choice fieldset')!.disabled).toBe(false)
    // Switching back restores Panel 1 locked state.
    act(() => { outerTabButtons[0]!.click() })
    expect(host.querySelector<HTMLInputElement>('input[value=fly]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=gha]')!.checked).toBe(true)

    // 4. Answer outer A + B -> sends ONLY A + B (never includes C, D, E, or F).
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    expect(outerFooter.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(false)
    now += 1500
    await act(async () => { outerFooter.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenLastCalledWith(
      '1. Which frontend?\nUse React with TypeScript.\n\n2. Which database?\nUse PostgreSQL.',
    )

    // 5. Full reload restores all three independent groups as checked and locked.
    remountElement(el)
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].every(fs => fs.disabled)).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=react]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=pg]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=fly]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=gha]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=json]')!.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[value=otel]')!.checked).toBe(true)

    // 6. ComposeView with outer cross-block A+B AND Tabs panel C+D coordinates both independently.
    send.mockClear()
    const composedWithTabs = {
      title: 'Composed + Tabs',
      blocks: [
        { id: 'b1', type: 'catalog', root: 'c1', components: [c1] },
        { id: 'b2', type: 'catalog', root: 'c2', components: [c2] },
        {
          id: 'b3', type: 'catalog', root: 'ctabs', components: [
            { id: 'ctabs', type: 'Tabs', props: { labels: ['Deploy', 'Notes'] }, children: ['cp1', 'cp2'] },
            { id: 'cp1', type: 'Stack', children: ['c3', 'c4'] },
            c3,
            c4,
            { id: 'cp2', type: 'Text', props: { text: 'Other tab' } },
          ],
        },
      ],
    }
    render(
      <ComposeView
        key="p2-comp-tabs"
        {...base()}
        callId="p2-comp-tabs"
        toolName="ui_compose"
        phase="result"
        block={{
          kind: 'tool-result', callId: 'p2-comp-tabs',
          call: { name: 'ui_compose', argsRaw: JSON.stringify(composedWithTabs) },
          content: [], isError: false, meta: { ok: true },
        }}
      />,
    )
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(2)
    act(() => host.querySelector<HTMLInputElement>('input[value=docker]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=gitlab]')!.click())
    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('.diui-tabpanel .diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which deployment target?\nDeploy with Docker.\n\n2. Which CI provider?\nUse GitLab CI.',
    )

    // 7. TurnTail with cross-call A+B AND Tabs panel C+D inside call-1 coordinates both independently.
    send.mockClear()
    const tr1: ToolResultNode = {
      kind: 'tool-result', callId: 'p2-tt-1', seq: 1,
      call: {
        name: 'ui_render',
        argsRaw: JSON.stringify({
          title: 'Part 1',
          root: 's1',
          components: [
            { id: 's1', type: 'Stack', children: ['c1', 'ttabs'] },
            c1,
            { id: 'ttabs', type: 'Tabs', props: { labels: ['Deploy', 'Notes'] }, children: ['tp1', 'tp2'] },
            { id: 'tp1', type: 'Stack', children: ['c3', 'c4'] },
            c3,
            c4,
            { id: 'tp2', type: 'Text', props: { text: 'Notes' } },
          ],
        }),
      },
      content: [], isError: false, meta: { ok: true },
    }
    const tr2: ToolResultNode = {
      kind: 'tool-result', callId: 'p2-tt-2', seq: 2,
      call: { name: 'ui_render', argsRaw: JSON.stringify({ title: 'Part 2', root: 'c2', components: [c2] }) },
      content: [], isError: false, meta: { ok: true },
    }
    const ttOwner = { seq: 3, turn: { start: { time: Date.now() }, end: { seq: 3 }, data: { get: () => ({ results: [tr1, tr2] }) } } }
    render(<TurnTail key="p2-tt-tabs" {...ttOwner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(2)
    act(() => host.querySelector<HTMLInputElement>('input[value=fly]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=gha]')!.click())
    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('.diui-tabpanel .diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which deployment target?\nDeploy on Fly.io.\n\n2. Which CI provider?\nUse GitHub Actions.',
    )
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('.diui-tail > .diui-choice-group-footer .diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(
      '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse SQLite locally.',
    )
  })

  // -------------------------------------------------------------------------
  // PR #125 round-2 review regressions: cross-turn & cross-scope frozen batches
  // -------------------------------------------------------------------------

  function makeTurnOwner(seq: number, results: ToolResultNode[]) {
    return {
      seq,
      turn: {
        start: { time: Date.now() },
        end: { seq },
        data: { get: () => ({ results }) },
      },
    }
  }

  function renderBlock(callId: string, seq: number, title: string, def: { root: string; components: unknown[] }): ToolResultNode {
    return {
      kind: 'tool-result',
      callId,
      seq,
      call: { name: 'ui_render', argsRaw: JSON.stringify({ title, ...def }) },
      content: [],
      isError: false,
      meta: { ok: true },
    }
  }

  function patchBlock(callId: string, seq: number, args: unknown, ui: unknown): ToolResultNode {
    return {
      kind: 'tool-result',
      callId,
      seq,
      call: { name: 'ui_patch', argsRaw: JSON.stringify(args) },
      content: [],
      isError: false,
      meta: { ok: true, ui },
    }
  }

  it('keeps a TurnTail frozen member locked when a later turn patches it via PatchView (and promotes single retry if all Turn 1 cards are superseded)', async () => {
    let now = 60_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    sendNew.mockRejectedValueOnce(new Error('offline'))

    const defA = { root: 'c1', components: [c1] }
    const defB = { root: 'c2', components: [c2] }
    const rA = renderBlock('ct-tt1-a', 1, 'Q1', defA)
    const rB = renderBlock('ct-tt1-b', 2, 'Q2', defB)
    const turn1Owner = makeTurnOwner(3, [rA, rB])

    render(<TurnTail key="ct-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    const newBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    await act(async () => { newBtn.click() })

    expect(sendNew).toHaveBeenCalledTimes(1)
    const expectedPayload = '1. Which frontend?\nUse React with TypeScript.\n\n2. Which database?\nUse PostgreSQL.'
    const expectedCallId = sendNew.mock.calls[0]![1]
    const expectedActionId = sendNew.mock.calls[0]![2]
    expect(expectedCallId).toBe('ct-tt1-a')
    expect(sendNew).toHaveBeenLastCalledWith(expectedPayload, 'ct-tt1-a', expectedActionId)
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].map(fs => fs.disabled)).toEqual([true, true])

    // Turn 2 patches only A's question, keeping nodeId 'c1' and its options.
    const patchArgsA = {
      uiId: 'ct-tt1-a',
      baseVersion: 1,
      ops: [{ op: 'setProps', id: 'c1', props: { question: 'Which frontend framework (revised)?' } }],
    }
    const patchedA = applyPatch(snapshotOf('ct-tt1-a', defA), patchArgsA)
    if (!patchedA.ok) throw new Error(patchedA.errors.join('\n'))
    const pA = patchBlock('ct-tt2-patch-a', 4, patchArgsA, patchedA.ui)
    const turn2Owner = makeTurnOwner(5, [pA])

    act(() => { noteUiVersion('ct-tt1-a', 2, 'Q1') })
    render(
      <>
        <TurnTail key="ct-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
        <TurnTail key="ct-t2" {...turn2Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
      </>,
    )

    const tails = [...host.querySelectorAll<HTMLElement>('.diui-tail')]
    expect(tails).toHaveLength(2)
    expect(tails[1]!.textContent).toContain('Which frontend framework (revised)?')

    // Both B (in Turn 1) and patched A (in Turn 2) stay locked; Turn 2 cannot submit A to current session.
    const fieldsets = [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    expect(fieldsets.map(fs => fs.disabled)).toEqual([true, true])
    expect(tails[1]!.querySelectorAll('.diui-choice-submit')).toHaveLength(0)
    expect(tails[1]!.querySelector('form.diui-choice')).toBeNull()

    // Exactly ONE Retry launch button exists across both turns, enabled and targeting new session.
    const submits = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-submit')]
    expect(submits).toHaveLength(1)
    expect(submits[0]!.disabled).toBe(false)
    expect(submits[0]!.textContent).toContain(en['session.retry'])
    expect(submits[0]!.textContent).toContain(en['session.targetNew'])
    expect(send).not.toHaveBeenCalled()

    // Also verify when Turn 2 patches B too (all Turn 1 cards superseded): Turn 2 takes over with ONE retry entry.
    const patchArgsB = {
      uiId: 'ct-tt1-b',
      baseVersion: 1,
      ops: [{ op: 'setProps', id: 'c2', props: { question: 'Which database (revised)?' } }],
    }
    const patchedB = applyPatch(snapshotOf('ct-tt1-b', defB), patchArgsB)
    if (!patchedB.ok) throw new Error(patchedB.errors.join('\n'))
    const pB = patchBlock('ct-tt2-patch-b', 6, patchArgsB, patchedB.ui)
    const turn2BothOwner = makeTurnOwner(7, [pA, pB])
    act(() => { noteUiVersion('ct-tt1-b', 2, 'Q2') })
    render(
      <>
        <TurnTail key="ct-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
        <TurnTail key="ct-t2-both" {...turn2BothOwner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
      </>,
    )
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].map(fs => fs.disabled)).toEqual([true, true])
    const promotedSubmits = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-submit')]
    expect(promotedSubmits).toHaveLength(1)
    expect(promotedSubmits[0]!.disabled).toBe(false)
    expect(promotedSubmits[0]!.textContent).toContain(en['session.retry'])

    // Clicking the single retry entry reuses the exact original payload, callId, and actionId.
    now += 1500
    await act(async () => { promotedSubmits[0]!.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith(expectedPayload, expectedCallId, expectedActionId)
    expect(send).not.toHaveBeenCalled()
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].map(fs => fs.disabled)).toEqual([true, true])
    expect(host.querySelector('[data-batch-state=frozen]')).toBeNull()
  })

  it('restores TurnTail frozen member + Turn 2 PatchView lock and single retry entry after full reload', async () => {
    let now = 70_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    sendNew.mockRejectedValueOnce(new Error('offline'))

    const defA = { root: 'c1', components: [c1] }
    const defB = { root: 'c2', components: [c2] }
    const rA = renderBlock('ct-ttr-a', 1, 'Q1', defA)
    const rB = renderBlock('ct-ttr-b', 2, 'Q2', defB)
    const turn1Owner = makeTurnOwner(3, [rA, rB])

    render(<TurnTail key="ctr-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    const newBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    await act(async () => { newBtn.click() })

    expect(sendNew).toHaveBeenCalledTimes(1)
    const expectedPayload = '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse SQLite locally.'
    const expectedCallId = sendNew.mock.calls[0]![1]
    const expectedActionId = sendNew.mock.calls[0]![2]
    expect(expectedCallId).toBe('ct-ttr-a')

    const patchArgsA = {
      uiId: 'ct-ttr-a',
      baseVersion: 1,
      ops: [{ op: 'setProps', id: 'c1', props: { question: 'Which frontend (reloaded)?' } }],
    }
    const patchedA = applyPatch(snapshotOf('ct-ttr-a', defA), patchArgsA)
    if (!patchedA.ok) throw new Error(patchedA.errors.join('\n'))
    const pA = patchBlock('ct-ttr-patch-a', 4, patchArgsA, patchedA.ui)
    const turn2Owner = makeTurnOwner(5, [pA])

    const bothTurns = (
      <>
        <TurnTail key="ctr-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
        <TurnTail key="ctr-t2" {...turn2Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
      </>
    )

    // Simulate full page reload: unmount, wipe in-memory UI state and version registry, replay version note, remount both turns.
    act(() => root.unmount())
    resetUiStateMemory()
    resetUiVersions()
    noteUiVersion('ct-ttr-a', 2, 'Q1')
    root = createRoot(host)
    render(bothTurns)

    const tails = [...host.querySelectorAll<HTMLElement>('.diui-tail')]
    expect(tails).toHaveLength(2)
    expect(tails[1]!.textContent).toContain('Which frontend (reloaded)?')
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].map(fs => fs.disabled)).toEqual([true, true])
    expect(tails[1]!.querySelectorAll('.diui-choice-submit')).toHaveLength(0)

    const retryButtons = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-submit')]
    expect(retryButtons).toHaveLength(1)
    expect(retryButtons[0]!.disabled).toBe(false)
    expect(retryButtons[0]!.textContent).toContain(en['session.retry'])
    expect(send).not.toHaveBeenCalled()

    // Retrying after reload uses exact original payload, callId, and actionId.
    now += 1500
    await act(async () => { retryButtons[0]!.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith(expectedPayload, expectedCallId, expectedActionId)
    expect(send).not.toHaveBeenCalled()
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].map(fs => fs.disabled)).toEqual([true, true])
    expect(host.querySelector('[data-batch-state=frozen]')).toBeNull()
  })

  it('prevents a later TurnTail from hijacking a surface-frozen A+B batch when patched alongside a new Choice C (and handles hybrid D+C grouping)', async () => {
    let now = 80_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    sendNew.mockRejectedValueOnce(new Error('offline'))

    const defAB = multiTree()
    const r1 = renderBlock('ct-surf-1', 1, 'Setup', defAB)
    const turn1Owner = makeTurnOwner(2, [r1])

    render(<TurnTail key="cs-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    const newBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    await act(async () => { newBtn.click() })

    expect(sendNew).toHaveBeenCalledTimes(1)
    const expectedPayload = '1. Which frontend?\nUse React with TypeScript.\n\n2. Which database?\nUse SQLite locally.'
    const expectedCallId = sendNew.mock.calls[0]![1]
    const expectedActionId = sendNew.mock.calls[0]![2]
    expect(expectedCallId).toBe('ct-surf-1')
    expect(sendNew).toHaveBeenLastCalledWith(expectedPayload, 'ct-surf-1', expectedActionId)

    // Turn 2 patches A's question on ct-surf-1 AND renders an independent Choice C.
    const patchArgs = {
      uiId: 'ct-surf-1',
      baseVersion: 1,
      ops: [{ op: 'setProps', id: 'c1', props: { question: 'Which frontend (updated)?' } }],
    }
    const patched = applyPatch(snapshotOf('ct-surf-1', defAB), patchArgs)
    if (!patched.ok) throw new Error(patched.errors.join('\n'))
    const pAB = patchBlock('ct-surf-patch', 3, patchArgs, patched.ui)
    const rC = renderBlock('ct-surf-c', 4, 'Deploy', { root: 'c3', components: [c3] })
    const turn2Owner = makeTurnOwner(5, [pAB, rC])

    act(() => { noteUiVersion('ct-surf-1', 2, 'Setup') })
    render(
      <>
        <TurnTail key="cs-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
        <TurnTail key="cs-t2" {...turn2Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
      </>,
    )

    // A & B stay frozen, C is independently editable; no hijacked "2 / 3 answered" bar.
    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, false])
    expect(host.querySelector('.diui-choice-group-progress')).toBeNull()
    expect(host.textContent).toContain('Which frontend (updated)?')

    const frozenSubmits = [...host.querySelectorAll<HTMLButtonElement>('[data-batch-state=frozen] .diui-choice-submit')]
    expect(frozenSubmits).toHaveLength(1)
    expect(frozenSubmits[0]!.disabled).toBe(false)
    expect(frozenSubmits[0]!.textContent).toContain(en['session.retry'])

    const cSubmit = host.querySelector<HTMLButtonElement>('form.diui-choice .diui-choice-submit')!
    expect(cSubmit.disabled).toBe(true)

    // Answering & submitting C sends ONLY C's prompt (never A or B).
    act(() => host.querySelector<HTMLInputElement>('input[value=docker]')!.click())
    expect(cSubmit.disabled).toBe(false)
    now += 1500
    await act(async () => { cSubmit.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith('Deploy with Docker.')
    expect(sendNew).toHaveBeenCalledTimes(1)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true])

    // A+B still retain their unique Retry launch entry and retry with exact original identity.
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-batch-state=frozen] .diui-choice-submit')!
    expect(retryBtn.disabled).toBe(false)
    now += 1500
    await act(async () => { retryBtn.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith(expectedPayload, expectedCallId, expectedActionId)
    expect(send).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-batch-state=frozen]')).toBeNull()

    // Hybrid variant: Turn 2 patches frozen surface A+B to ALSO insert fresh D alongside new render C ->
    // TurnTail wraps fresh D+C while keeping A+B frozen with one Retry launch preserving originating uiId.
    send.mockClear()
    sendNew.mockClear()
    sendNew.mockRejectedValueOnce(new Error('offline'))
    const rHybrid1 = renderBlock('ct-hyb-1', 10, 'Setup', defAB)
    const hybTurn1 = makeTurnOwner(11, [rHybrid1])
    render(<TurnTail key="ch-t1" {...hybTurn1} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    const hybNewBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    now += 1500
    await act(async () => { hybNewBtn.click() })
    const hybPayload = '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse PostgreSQL.'
    const hybActionId = sendNew.mock.calls[0]![2]
    expect(sendNew).toHaveBeenLastCalledWith(hybPayload, 'ct-hyb-1', hybActionId)

    const hybPatchArgs = {
      uiId: 'ct-hyb-1',
      baseVersion: 1,
      ops: [
        { op: 'setProps', id: 'c1', props: { question: 'Which frontend (hybrid)?' } },
        { op: 'insertChild', parent: 'stack', id: 'c4', nodes: [c4] },
      ],
    }
    const hybPatched = applyPatch(snapshotOf('ct-hyb-1', defAB), hybPatchArgs)
    if (!hybPatched.ok) throw new Error(hybPatched.errors.join('\n'))
    const hybTurn2 = makeTurnOwner(14, [
      patchBlock('ct-hyb-patch', 12, hybPatchArgs, hybPatched.ui),
      renderBlock('ct-hyb-c', 13, 'Deploy', { root: 'c3', components: [c3] }),
    ])
    act(() => { noteUiVersion('ct-hyb-1', 2, 'Setup') })
    render(
      <>
        <TurnTail key="ch-t1" {...hybTurn1} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
        <TurnTail key="ch-t2" {...hybTurn2} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
      </>,
    )
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, false, false])
    expect(host.querySelector('[data-batch-state=active] .diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
    expect(host.querySelectorAll('[data-batch-state=frozen] .diui-choice-submit')).toHaveLength(1)

    act(() => host.querySelector<HTMLInputElement>('input[value=gha]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=fly]')!.click())
    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-batch-state=active] .diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Which CI provider?\nUse GitHub Actions.\n\n2. Which deployment target?\nDeploy on Fly.io.',
    )

    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-batch-state=frozen] .diui-choice-submit')!.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith(hybPayload, 'ct-hyb-1', hybActionId)
  })

  it('restores surface-frozen A+B and Turn 2 PatchView + new Choice C isolation across full reloads', async () => {
    let now = 90_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    sendNew.mockRejectedValueOnce(new Error('offline'))

    const defAB = multiTree()
    const r1 = renderBlock('ct-sr-1', 1, 'Setup', defAB)
    const turn1Owner = makeTurnOwner(2, [r1])

    render(<TurnTail key="csr-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    const newBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    await act(async () => { newBtn.click() })

    expect(sendNew).toHaveBeenCalledTimes(1)
    const expectedPayload = '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse PostgreSQL.'
    const expectedCallId = sendNew.mock.calls[0]![1]
    const expectedActionId = sendNew.mock.calls[0]![2]
    expect(expectedCallId).toBe('ct-sr-1')

    const patchArgs = {
      uiId: 'ct-sr-1',
      baseVersion: 1,
      ops: [{ op: 'setProps', id: 'c1', props: { question: 'Which frontend (reload)?' } }],
    }
    const patched = applyPatch(snapshotOf('ct-sr-1', defAB), patchArgs)
    if (!patched.ok) throw new Error(patched.errors.join('\n'))
    const pAB = patchBlock('ct-sr-patch', 3, patchArgs, patched.ui)
    const rC = renderBlock('ct-sr-c', 4, 'Deploy', { root: 'c3', components: [c3] })
    const turn2Owner = makeTurnOwner(5, [pAB, rC])

    const bothTurns = (
      <>
        <TurnTail key="csr-t1" {...turn1Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
        <TurnTail key="csr-t2" {...turn2Owner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />
      </>
    )

    const fullReload = () => {
      act(() => root.unmount())
      resetUiStateMemory()
      resetUiVersions()
      noteUiVersion('ct-sr-1', 2, 'Setup')
      root = createRoot(host)
      render(bothTurns)
    }

    // Reload BEFORE answering C.
    fullReload()
    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, false])
    expect(host.querySelector('.diui-choice-group-progress')).toBeNull()
    expect(host.querySelectorAll('[data-batch-state=frozen] .diui-choice-submit')).toHaveLength(1)
    expect(host.querySelector<HTMLButtonElement>('[data-batch-state=frozen] .diui-choice-submit')!.disabled).toBe(false)
    expect(send).not.toHaveBeenCalled()

    // Submit C -> sends ONLY C.
    act(() => host.querySelector<HTMLInputElement>('input[value=fly]')!.click())
    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('form.diui-choice .diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledExactlyOnceWith('Deploy on Fly.io.')
    expect(sendNew).toHaveBeenCalledTimes(1)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true])

    // Reload AFTER submitting C, BEFORE retrying A+B.
    fullReload()
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true, true])
    expect(host.querySelector<HTMLInputElement>('input[value=fly]')!.checked).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('form.diui-choice .diui-choice-submit')!.disabled).toBe(true)
    const retryButtons = [...host.querySelectorAll<HTMLButtonElement>('[data-batch-state=frozen] .diui-choice-submit')]
    expect(retryButtons).toHaveLength(1)
    expect(retryButtons[0]!.disabled).toBe(false)

    // Retry A+B -> exact original payload, callId, and actionId.
    now += 1500
    await act(async () => { retryButtons[0]!.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith(expectedPayload, expectedCallId, expectedActionId)
    expect(send).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-batch-state=frozen]')).toBeNull()
  })

  // -------------------------------------------------------------------------
  // PR #125 round-3 review regressions:
  // 1. Custom policy limits (8000 / 8000+3000) & oversized combined fallback
  // 2. In-flight deduplication across Tabs switches (active & frozen retry) + panel ID stability
  // 3. Extension children (omitted, dynamically disabled, answered-then-disabled)
  // 4. Cross-turn TurnTail + PatchView shared-field (ui.scope) computed interpolation
  // 5. Completed batch launch payload cleanup & completion hint copy
  // -------------------------------------------------------------------------

  it('allows ~5000-char combined TurnTail submission under custom 8000-char policies and enforces stricter limits with separate fallback', async () => {
    let now = 100_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const longA = 'A'.repeat(2500)
    const longB = 'B'.repeat(2500)
    const choiceLongA = {
      id: 'la', type: 'Choice', props: {
        question: 'First detailed choice?',
        options: [
          { id: 'a1', label: 'Long A', prompt: longA },
          { id: 'a2', label: 'Short A', prompt: 'Short A.' },
        ],
      },
    }
    const choiceLongB = {
      id: 'lb', type: 'Choice', props: {
        question: 'Second detailed choice?',
        options: [
          { id: 'b1', label: 'Long B', prompt: longB },
          { id: 'b2', label: 'Short B', prompt: 'Short B.' },
        ],
      },
    }

    // 1. Both results allow 8000 chars -> ~5000-char combined submission succeeds in one call.
    const r8a: ToolResultNode = {
      ...renderBlock('pol-8a', 1, 'Part A', { root: 'la', components: [choiceLongA] }),
      meta: { ok: true, policy: { sendPromptMaxChars: 8000 } },
    }
    const r8b: ToolResultNode = {
      ...renderBlock('pol-8b', 2, 'Part B', { root: 'lb', components: [choiceLongB] }),
      meta: { ok: true, policy: { sendPromptMaxChars: 8000 } },
    }
    render(<TurnTail key="pol-8000" {...makeTurnOwner(3, [r8a, r8b])} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=a1]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=b1]')!.click())
    expect(submitButton().disabled).toBe(false)
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBe(`1. First detailed choice?\n${longA}\n\n2. Second detailed choice?\n${longB}`)
    expect(send.mock.calls[0]![0].length).toBeGreaterThan(5000)

    // 2. Mixed 8000 + 3000 -> strictest limit (3000) blocks combined ~5000-char send with explicit feedback
    //    and offers a "Submit separately" fallback that sends both 2500-char prompts intact without truncation.
    send.mockClear()
    const rMixA: ToolResultNode = {
      ...renderBlock('pol-mix-a', 4, 'Part A', { root: 'la', components: [choiceLongA] }),
      meta: { ok: true, policy: { sendPromptMaxChars: 8000 } },
    }
    const rMixB: ToolResultNode = {
      ...renderBlock('pol-mix-b', 5, 'Part B', { root: 'lb', components: [choiceLongB] }),
      meta: { ok: true, policy: { sendPromptMaxChars: 3000 } },
    }
    render(<TurnTail key="pol-mix" {...makeTurnOwner(6, [rMixA, rMixB])} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=a1]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=b1]')!.click())
    expect(submitButton().disabled).toBe(true)
    expect(host.querySelector('[role=status]')!.textContent).toContain('3000')
    await act(async () => { host.querySelector<HTMLFormElement>('[data-batch-state=active]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(send).not.toHaveBeenCalled()

    const splitBtn = host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!
    expect(splitBtn.textContent).toBe(en['choice.submitSeparately'])
    act(() => { splitBtn.click() })
    const individualSubmits = [...host.querySelectorAll<HTMLButtonElement>('form.diui-choice .diui-choice-submit')]
    expect(individualSubmits).toHaveLength(2)
    expect(individualSubmits.every(b => !b.disabled)).toBe(true)

    now += 1500
    await act(async () => { individualSubmits[0]!.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenLastCalledWith(longA)

    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('form.diui-choice .diui-choice-submit:not(:disabled)')!.click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(longB)

    // 3. Missing policy on one member falls back to DEFAULT_POLICY (4000) rather than silently exceeding it.
    send.mockClear()
    const rDefA: ToolResultNode = {
      ...renderBlock('pol-def-a', 7, 'Part A', { root: 'la', components: [choiceLongA] }),
      meta: { ok: true, policy: { sendPromptMaxChars: 8000 } },
    }
    const rDefB: ToolResultNode = renderBlock('pol-def-b', 8, 'Part B', { root: 'lb', components: [choiceLongB] })
    render(<TurnTail key="pol-def" {...makeTurnOwner(9, [rDefA, rDefB])} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=a1]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=b1]')!.click())
    expect(submitButton().disabled).toBe(true)
    expect(host.querySelector('[role=status]')!.textContent).toContain('4000')
    expect(send).not.toHaveBeenCalled()
  })

  it('prevents duplicate submissions when switching Tabs while a grouped submit or frozen retry is in-flight, and preserves tab recovery across panel reorder', async () => {
    let now = 110_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const tabbedTree = {
      root: 'tabs',
      components: [
        { id: 'tabs', type: 'Tabs', props: { labels: ['Panel 1', 'Panel 2'] }, children: ['panel1', 'panel2'] },
        { id: 'panel1', type: 'Stack', children: ['c1', 'c2'] },
        c1,
        c2,
        { id: 'panel2', type: 'Text', props: { text: 'Second tab' } },
      ],
    }

    let resolveFirst!: () => void
    send.mockImplementationOnce(() => new Promise<void>(resolve => { resolveFirst = resolve }))
    render(<RenderView key="tab-inflight" {...base()} callId="tab-inflight" phase="result" block={{ ...block(tabbedTree), callId: 'tab-inflight' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(submitButton().disabled).toBe(true)

    // Switch to Panel 2, advance clock > 1000ms (past BridgeGuard minInterval), switch back to Panel 1.
    const tabBtns = () => [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')]
    act(() => { tabBtns()[1]!.click() })
    expect(host.textContent).toContain('Second tab')
    now += 2500
    act(() => { tabBtns()[0]!.click() })

    // Submit button and fieldsets MUST remain locked while the original promise is still pending.
    expect(submitButton().disabled).toBe(true)
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].every(fs => fs.disabled)).toBe(true)
    await act(async () => {
      submitButton().click()
      host.querySelector<HTMLFormElement>('[data-batch-state=active]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(send).toHaveBeenCalledTimes(1)

    // Resolving the pending send permanently locks the panel and uses completion hint text.
    await act(async () => { resolveFirst() })
    expect(submitButton().disabled).toBe(true)
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].every(fs => fs.disabled)).toBe(true)
    expect(host.querySelector('.diui-choice-hint')!.textContent).toBe(en['choice.groupDoneHint'].replace('{total}', '2'))

    // Failure allows clean retry after tab switch.
    send.mockClear()
    let rejectFail!: (err: Error) => void
    send.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectFail = reject }))
    render(<RenderView key="tab-fail" {...base()} callId="tab-fail" phase="result" block={{ ...block(tabbedTree), callId: 'tab-fail' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    await act(async () => { submitButton().click() })
    act(() => { tabBtns()[1]!.click() })
    await act(async () => { rejectFail(new Error('network blip')) })
    now += 1500
    act(() => { tabBtns()[0]!.click() })
    expect(submitButton().disabled).toBe(false)
    expect(host.querySelector('[role=status]')!.textContent).toContain('network blip')
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(submitButton().disabled).toBe(true)

    // Frozen batch retry in-flight across tab switch AND tab panel reorder via ui_patch (stable panel ID)
    // AND launch payload cleanup on completion.
    sendNew.mockClear()
    sendNew.mockRejectedValueOnce(new Error('offline'))
    render(<RenderView key="tab-frozen" {...base()} callId="tab-frozen" phase="result" block={{ ...block(tabbedTree), callId: 'tab-frozen' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    const newBtn = [...host.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    now += 1500
    await act(async () => { newBtn.click() })
    expect(sendNew).toHaveBeenCalledTimes(1)
    const frozenPayload = sendNew.mock.calls[0]![0]
    const frozenActionId = sendNew.mock.calls[0]![2]

    // Patch inserts a new panel BEFORE panel1 -> panel1 moves from index 0 to index 1, keeping its panel ID.
    const reordered = applyPatch(snapshotOf('tab-frozen', tabbedTree), {
      uiId: 'tab-frozen',
      baseVersion: 1,
      ops: [
        { op: 'insertChild', parent: 'tabs', id: 'panel0', index: 0, nodes: [{ id: 'panel0', type: 'Text', props: { text: 'Prepended tab' } }] },
        { op: 'setProps', id: 'tabs', props: { labels: ['Intro', 'Panel 1', 'Panel 2'] } },
      ],
    })
    if (!reordered.ok) throw new Error(reordered.errors.join('\n'))
    render(<PatchView key="tab-frozen-v2" {...base()} callId="patch-tab-frozen" toolName="ui_patch" phase="result"
      block={{ kind: 'tool-result', callId: 'patch-tab-frozen', call: null, content: [], isError: false, meta: { ok: true, ui: reordered.ui } }} />)
    // Open the moved Panel 1 (now index 1) -> frozen retry is preserved and both choices stay locked!
    act(() => { tabBtns()[1]!.click() })
    expect([...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')].map(fs => fs.disabled)).toEqual([true, true])
    expect(submitButton().textContent).toContain(en['session.retry'])

    // Start a pending retry, switch to Intro tab, wait > 1000ms, switch back -> retry button stays blocked!
    let resolveRetry!: () => void
    sendNew.mockImplementationOnce(() => new Promise<void>(resolve => { resolveRetry = resolve }))
    now += 1500
    await act(async () => { submitButton().click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith(frozenPayload, 'tab-frozen', frozenActionId)
    act(() => { tabBtns()[0]!.click() })
    now += 2500
    act(() => { tabBtns()[1]!.click() })
    expect(submitButton().disabled).toBe(true)
    await act(async () => { submitButton().click() })
    expect(sendNew).toHaveBeenCalledTimes(2)

    // Complete retry -> batch marked done AND duplicate launch payload is purged from persisted storage.
    await act(async () => { resolveRetry() })
    expect(host.querySelector('[data-batch-state=frozen]')).toBeNull()
    expect(submitButton().disabled).toBe(true)
    const persistedBag = JSON.parse(localStorage.getItem('diui:v2:durable:_:tab-frozen') ?? '{}').v as Record<string, unknown>
    const storedBatches = persistedBag['tabs:tabs:panel:panel1:$choiceGroup:batches'] as Array<Record<string, unknown>>
    expect(storedBatches).toHaveLength(1)
    expect(storedBatches[0]!.done).toBe('new')
    expect(storedBatches[0]!.launch).toBeUndefined()
    // Member :frozenBatch pointers must be deleted directly from diui:v2:durable: (not masked with null in ui).
    expect(persistedBag['c1:frozenBatch']).toBeUndefined()
    expect(persistedBag['c2:frozenBatch']).toBeUndefined()
  })

  it('does not block submission when an extension with children:true omits ctx.children', async () => {
    const extManifest: CatalogExtension = {
      apiVersion: CATALOG_API_VERSION,
      namespace: 'test.omit',
      version: '1.0.0',
      components: [{ name: 'SilentBox', description: 'Omits children', children: true, propsSchema: { type: 'object', additionalProperties: false, properties: {} } }],
    }
    let handle!: ExtensionHandle
    act(() => {
      handle = registerComponentExtension(extManifest, {
        SilentBox: ({ h }) => h('div', { className: 'silent-box' }, 'Custom without children'),
      })
    })
    try {
      // 1 visible Choice + 1 unmounted Choice inside SilentBox -> visible Choice submits standalone.
      const singleVisible = {
        root: 'stack',
        components: [
          { id: 'stack', type: 'Stack', children: ['c1', 'ext'] },
          c1,
          { id: 'ext', type: 'test.omit/SilentBox', componentVersion: '1.0.0', props: {}, children: ['c2'] },
          c2,
        ],
      }
      render(<RenderView key="ext-omit-1" {...base()} callId="ext-omit-1" phase="result" block={{ ...block(singleVisible), callId: 'ext-omit-1' }} />)
      expect(host.querySelectorAll('.diui-choice')).toHaveLength(1)
      expect(host.querySelector('.diui-choice-group-progress')).toBeNull()
      act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
      expect(submitButton().disabled).toBe(false)
      await act(async () => { submitButton().click() })
      expect(send).toHaveBeenCalledExactlyOnceWith('Use React with TypeScript.')

      // 2 visible Choices + 1 unmounted Choice inside SilentBox -> progress is 0/2 (not 0/3) and sends only the 2 visible.
      send.mockClear()
      const twoVisible = {
        root: 'stack',
        components: [
          { id: 'stack', type: 'Stack', children: ['c1', 'c2', 'ext'] },
          c1,
          c2,
          { id: 'ext', type: 'test.omit/SilentBox', componentVersion: '1.0.0', props: {}, children: ['c3'] },
          c3,
        ],
      }
      render(<RenderView key="ext-omit-2" {...base()} callId="ext-omit-2" phase="result" block={{ ...block(twoVisible), callId: 'ext-omit-2' }} />)
      expect(host.querySelectorAll('.diui-choice')).toHaveLength(2)
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
      act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
      act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('2 / 2 answered')
      await act(async () => { submitButton().click() })
      expect(send).toHaveBeenCalledExactlyOnceWith(
        '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which database?\nUse PostgreSQL.',
      )
    } finally {
      act(() => handle.dispose())
    }
  })

  it('unblocks submission when an extension rendering a child Choice is dynamically disabled (across RenderView, PatchView, ComposeView, TurnTail, and portable renderer)', async () => {
    const extManifest: CatalogExtension = {
      apiVersion: CATALOG_API_VERSION,
      namespace: 'test.wrap',
      version: '1.0.0',
      components: [{ name: 'Wrapper', description: 'Renders children', children: true, propsSchema: { type: 'object', additionalProperties: false, properties: {} } }],
    }
    let handle!: ExtensionHandle
    act(() => {
      handle = registerComponentExtension(extManifest, {
        Wrapper: ({ h, children }) => h('div', { className: 'ext-wrap' }, ...children),
      })
    })
    try {
      const def = {
        root: 'stack',
        components: [
          { id: 'stack', type: 'Stack', children: ['c1', 'ext'] },
          c1,
          { id: 'ext', type: 'test.wrap/Wrapper', componentVersion: '1.0.0', props: {}, children: ['c2'] },
          c2,
        ],
      }

      // RenderView: starts as 0 / 2 -> disabling extension immediately switches Choice A to standalone submittable.
      render(<RenderView key="ext-dis-rv" {...base()} callId="ext-dis-rv" phase="result" block={{ ...block(def), callId: 'ext-dis-rv' }} />)
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
      act(() => handle.setEnabled(false))
      expect(host.querySelectorAll('.diui-choice')).toHaveLength(1)
      expect(host.querySelector('.diui-choice-group-progress')).toBeNull()
      act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
      expect(submitButton().disabled).toBe(false)
      await act(async () => { submitButton().click() })
      expect(send).toHaveBeenCalledExactlyOnceWith('Use React with TypeScript.')

      // Re-enable and verify PatchView, ComposeView, TurnTail, and portable composition also react cleanly.
      send.mockClear()
      act(() => handle.setEnabled(true))
      const snap = snapshotOf('ext-dis-pv', def)
      render(<PatchView key="ext-dis-pv" {...base()} callId="ext-dis-pv-call" toolName="ui_patch" phase="result"
        block={{ kind: 'tool-result', callId: 'ext-dis-pv-call', call: null, content: [], isError: false, meta: { ok: true, ui: { ...snap, version: 2 } } }} />)
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
      act(() => handle.setEnabled(false))
      expect(host.querySelector('.diui-choice-group-progress')).toBeNull()
      act(() => handle.setEnabled(true))
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')

      // ComposeView: disabling extension unmounts block 2's child Choice and unblocks block 1's Choice.
      const composedExt = {
        title: 'Composed Ext',
        blocks: [
          { id: 'b1', type: 'catalog', root: 'c1', components: [c1] },
          { id: 'b2', type: 'catalog', root: 'ext', components: [{ id: 'ext', type: 'test.wrap/Wrapper', componentVersion: '1.0.0', props: {}, children: ['c2'] }, c2] },
        ],
      }
      render(
        <ComposeView key="ext-dis-comp" {...base()} callId="ext-dis-comp" toolName="ui_compose" phase="result"
          block={{ kind: 'tool-result', callId: 'ext-dis-comp', call: { name: 'ui_compose', argsRaw: JSON.stringify(composedExt) }, content: [], isError: false, meta: { ok: true } }} />,
      )
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
      act(() => handle.setEnabled(false))
      expect(host.querySelectorAll('.diui-choice')).toHaveLength(1)
      expect(host.querySelector('.diui-choice-group-progress')).toBeNull()
      act(() => handle.setEnabled(true))
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')

      // TurnTail: disabling extension in result 2 immediately releases result 1's Choice to standalone.
      const extTurn1 = renderBlock('ext-tt-1', 1, 'R1', { root: 'c1', components: [c1] })
      const extTurn2 = renderBlock('ext-tt-2', 2, 'R2', { root: 'ext', components: [{ id: 'ext', type: 'test.wrap/Wrapper', componentVersion: '1.0.0', props: {}, children: ['c2'] }, c2] })
      render(<TurnTail key="ext-dis-tt" {...makeTurnOwner(3, [extTurn1, extTurn2])} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
      act(() => handle.setEnabled(false))
      expect(host.querySelectorAll('.diui-choice')).toHaveLength(1)
      expect(host.querySelector('.diui-choice-group-progress')).toBeNull()
      act(() => handle.setEnabled(true))
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')

      // Portable composition artifact: disabling extension unmounts child Choice and unblocks visible Choice.
      vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
      const portableHost = document.createElement('div')
      document.body.append(portableHost)
      const portableSend = vi.fn(async () => {})
      const mounted = mountPortable(portableHost, { sendPrompt: portableSend })
      try {
        act(() => mounted.render({
          kind: 'composition',
          uiId: 'portable-ext',
          version: 1,
          definition: {
            blocks: [
              { id: 'b1', type: 'catalog', root: 'c1', components: [c1] },
              { id: 'b2', type: 'catalog', root: 'ext', components: [{ id: 'ext', type: 'test.wrap/Wrapper', componentVersion: '1.0.0', props: {}, children: ['c2'] }, c2] },
            ],
          },
        }))
        expect(portableHost.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
        act(() => handle.setEnabled(false))
        expect(portableHost.querySelectorAll('.diui-choice')).toHaveLength(1)
        expect(portableHost.querySelector('.diui-choice-group-progress')).toBeNull()
      } finally {
        act(() => mounted.dispose())
        portableHost.remove()
      }
    } finally {
      act(() => handle.dispose())
    }
  })

  it('excludes an already-answered Choice inside an extension from submission once the extension is disabled', async () => {
    const extManifest: CatalogExtension = {
      apiVersion: CATALOG_API_VERSION,
      namespace: 'test.ans',
      version: '1.0.0',
      components: [{ name: 'Box', description: 'Renders children', children: true, propsSchema: { type: 'object', additionalProperties: false, properties: {} } }],
    }
    let handle!: ExtensionHandle
    act(() => {
      handle = registerComponentExtension(extManifest, {
        Box: ({ h, children }) => h('div', { className: 'ext-box' }, ...children),
      })
    })
    try {
      const def = {
        root: 'stack',
        components: [
          { id: 'stack', type: 'Stack', children: ['c1', 'ext'] },
          c1,
          { id: 'ext', type: 'test.ans/Box', componentVersion: '1.0.0', props: {}, children: ['c2'] },
          c2,
        ],
      }
      render(<RenderView key="ext-ans-1" {...base()} callId="ext-ans-1" phase="result" block={{ ...block(def), callId: 'ext-ans-1' }} />)
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')

      // Answer Choice B inside extension first.
      act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('1 / 2 answered')

      // Disable extension -> Choice B disappears and MUST NOT be included when Choice A submits.
      act(() => handle.setEnabled(false))
      expect(host.querySelectorAll('.diui-choice')).toHaveLength(1)
      expect(host.querySelector('.diui-choice-group-progress')).toBeNull()

      act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
      await act(async () => { submitButton().click() })
      expect(send).toHaveBeenCalledExactlyOnceWith('Use React with TypeScript.')
      expect(send.mock.calls[0]![0]).not.toContain('PostgreSQL')

      // Same guarantee when another visible Choice C remains alongside A (A+C submit only A+C, never hidden B).
      send.mockClear()
      act(() => handle.setEnabled(true))
      const def3 = {
        root: 'stack',
        components: [
          { id: 'stack', type: 'Stack', children: ['c1', 'ext', 'c3'] },
          c1,
          { id: 'ext', type: 'test.ans/Box', componentVersion: '1.0.0', props: {}, children: ['c2'] },
          c2,
          c3,
        ],
      }
      render(<RenderView key="ext-ans-2" {...base()} callId="ext-ans-2" phase="result" block={{ ...block(def3), callId: 'ext-ans-2' }} />)
      act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('1 / 3 answered')
      act(() => handle.setEnabled(false))
      expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')
      act(() => host.querySelector<HTMLInputElement>('input[value=vue]')!.click())
      act(() => host.querySelector<HTMLInputElement>('input[value=docker]')!.click())
      await act(async () => { submitButton().click() })
      expect(send).toHaveBeenCalledExactlyOnceWith(
        '1. Which frontend?\nUse Vue 3 with TypeScript.\n\n2. Which deployment target?\nDeploy with Docker.',
      )
      expect(send.mock.calls[0]![0]).not.toContain('SQLite')
    } finally {
      act(() => handle.dispose())
    }
  })

  it('uses the exact PatchView live shared-field scope when TurnTail submits a patched composition Choice alongside another Choice', async () => {
    let now = 120_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    // Seed shared composition field `budget = 42` under root callId `comp-scope`.
    setUiState('comp-scope', 'budget', 42, { sessionId: 's1' })

    const patchedChoiceUi = {
      uiId: 'comp-scope#b2',
      version: 2,
      title: 'Budget decision',
      root: 'c-budget',
      scope: ['budget'],
      components: [
        {
          id: 'c-budget',
          type: 'Choice',
          props: {
            question: 'Confirm {{budget}}?',
            options: [
              { id: 'confirm', label: 'Yes', prompt: 'Use budget {{budget}}' },
              { id: 'cancel', label: 'No', prompt: 'Reject budget {{budget}}' },
            ],
          },
        },
      ],
    }

    const pBlock = patchBlock('patch-scope-1', 1, { uiId: 'comp-scope#b2', baseVersion: 1, ops: [] }, patchedChoiceUi)
    const rBlock = renderBlock('render-scope-2', 2, 'Deploy', { root: 'c3', components: [c3] })
    const turnOwner = makeTurnOwner(3, [pBlock, rBlock])

    render(<TurnTail key="scope-tt" {...turnOwner} t={t} sessionId="s1" sendPrompt={send} sendNewSessionPrompt={sendNew} />)

    // Verify rendered question shows interpolated 42.
    expect(host.textContent).toContain('Confirm 42?')
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('0 / 2 answered')

    // Dynamically edit shared field `budget` from 42 -> 99 before submitting.
    act(() => { setUiState('comp-scope', 'budget', 99, { sessionId: 's1' }) })
    expect(host.textContent).toContain('Confirm 99?')

    act(() => host.querySelector<HTMLInputElement>('input[value=confirm]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=docker]')!.click())
    await act(async () => { submitButton().click() })

    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Confirm 99?\nUse budget 99\n\n2. Which deployment target?\nDeploy with Docker.',
    )
    expect(send.mock.calls[0]![0]).not.toContain('{{budget}}')
  })

  // -------------------------------------------------------------------------
  // PR #125 round-4 review regressions: split-choices shared member in-flight
  // -------------------------------------------------------------------------

  const longChoiceA = {
    id: 'sa', type: 'Choice', props: {
      question: 'Detailed plan A?',
      options: [
        { id: 'sa-long', label: 'Full plan A', prompt: 'A'.repeat(2500) },
        { id: 'sa-short', label: 'Short plan A', prompt: 'Short A.' },
      ],
    },
  }
  const longChoiceB = {
    id: 'sb', type: 'Choice', props: {
      question: 'Detailed plan B?',
      options: [
        { id: 'sb-long', label: 'Full plan B', prompt: 'B'.repeat(2500) },
        { id: 'sb-short', label: 'Short plan B', prompt: 'Short B.' },
      ],
    },
  }
  const splitTabsTree = (panelChildren = ['sa', 'sb'], extraNodes: unknown[] = []) => ({
    root: 'tabs',
    components: [
      { id: 'tabs', type: 'Tabs', props: { labels: ['Panel 1', 'Panel 2'] }, children: ['panel1', 'panel2'] },
      { id: 'panel1', type: 'Stack', children: panelChildren },
      longChoiceA,
      longChoiceB,
      ...extraNodes,
      { id: 'panel2', type: 'Text', props: { text: 'Second tab' } },
    ],
  })

  it('keeps an in-flight split Choice locked across Tabs switches and prevents duplicate submission for current and new session targets', async () => {
    let now = 130_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let resolveA!: () => void
    send.mockImplementationOnce(() => new Promise<void>(resolve => { resolveA = resolve }))
    render(<RenderView key="split-tab-cur" {...base()} callId="split-tab-cur" phase="result" block={{ ...block(splitTabsTree()), callId: 'split-tab-cur' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=sa-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-long]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())

    const forms = () => [...host.querySelectorAll<HTMLFormElement>('form.diui-choice')]
    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    const tabBtns = () => [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')]

    // Submit A (stays pending); A locks while B remains editable and independently submittable.
    await act(async () => { forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBe('A'.repeat(2500))
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false])
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)
    expect(forms()[1]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(false)

    // Switch to Tab 2, wait > 1000ms (past BridgeGuard minInterval), switch back to Tab 1.
    act(() => { tabBtns()[1]!.click() })
    expect(host.textContent).toContain('Second tab')
    now += 2500
    act(() => { tabBtns()[0]!.click() })

    // A MUST still be locked and blocked from duplicate submission; B remains usable.
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false])
    const submitA = forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!
    expect(submitA.disabled).toBe(true)
    expect(submitA.getAttribute('aria-busy')).toBe('true')
    await act(async () => {
      submitA.click()
      forms()[0]!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(send).toHaveBeenCalledTimes(1)

    // Resolve A while away on Tab 2 -> returning to Tab 1 shows A permanently locked and B still usable.
    act(() => { tabBtns()[1]!.click() })
    await act(async () => { resolveA() })
    act(() => { tabBtns()[0]!.click() })
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false])
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.textContent).toBe(en['choice.sent'])
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)

    // Same guarantee for standalone split submission targeting a NEW session across Tabs switch.
    sendNew.mockClear()
    let resolveNewA!: () => void
    sendNew.mockImplementationOnce(() => new Promise<void>(resolve => { resolveNewA = resolve }))
    render(<RenderView key="split-tab-new" {...base()} callId="split-tab-new" phase="result" block={{ ...block(splitTabsTree()), callId: 'split-tab-new' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=sa-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-long]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())
    const newBtnA = [...forms()[0]!.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    now += 1500
    await act(async () => { newBtnA.click() })
    expect(sendNew).toHaveBeenCalledTimes(1)
    expect(sendNew).toHaveBeenLastCalledWith('A'.repeat(2500), 'split-tab-new', 'sa#sa-long')

    act(() => { tabBtns()[1]!.click() })
    now += 2500
    act(() => { tabBtns()[0]!.click() })
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false])
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)
    await act(async () => {
      forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click()
      forms()[0]!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(sendNew).toHaveBeenCalledTimes(1)

    await act(async () => { resolveNewA() })
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.textContent).toBe(en['session.started'])
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)
  })

  it('prevents an in-flight split Choice A from being re-combined into a current-session group submission while keeping other Choices usable', async () => {
    let now = 140_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let resolveA!: () => void
    send.mockImplementationOnce(() => new Promise<void>(resolve => { resolveA = resolve }))
    render(<RenderView key="split-recombine-cur" {...base()} callId="split-recombine-cur" phase="result" block={{ ...block(splitTabsTree()), callId: 'split-recombine-cur' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=sa-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-long]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())

    const forms = () => [...host.querySelectorAll<HTMLFormElement>('form.diui-choice')]
    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]

    // Submit A (remains pending).
    await act(async () => { forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBe('A'.repeat(2500))

    // Shorten B while A is still in-flight: A cannot be re-combined with B, while B stays editable & submittable alone.
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-short]')!.click())
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false])
    expect(host.querySelector('[data-action="combine-choices"]')).toBeNull()
    expect(host.querySelector('[data-batch-state=active]')).toBeNull()

    // Submitting B sends ONLY B (never re-sends A).
    now += 1500
    await act(async () => { forms()[1]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('Short B.')
    expect(send.mock.calls[1]![0]).not.toContain('AAA')
    await act(async () => { resolveA() })

    // With 3 choices [A, B, C]: while A is in-flight, B and C can coordinate and submit ONLY B+C (excluding A).
    send.mockClear()
    let resolveA3!: () => void
    send.mockImplementationOnce(() => new Promise<void>(resolve => { resolveA3 = resolve }))
    render(<RenderView key="split-recombine-3" {...base()} callId="split-recombine-3" phase="result"
      block={{ ...block(splitTabsTree(['sa', 'sb', 'c3'], [c3])), callId: 'split-recombine-3' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=sa-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=docker]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())

    await act(async () => { host.querySelector<HTMLFormElement>('form.diui-choice')!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBe('A'.repeat(2500))

    // Shorten B -> B and C form a 2-item group without A!
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-short]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('2 / 2 answered')
    now += 1500
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-batch-state=active] .diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(
      '1. Detailed plan B?\nShort B.\n\n2. Which deployment target?\nDeploy with Docker.',
    )
    expect(send.mock.calls[1]![0]).not.toContain('AAA')
    await act(async () => { resolveA3() })
  })

  it('prevents an in-flight split Choice A from being sent to a new session while its current-session request is pending', async () => {
    let now = 150_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let resolveA!: () => void
    send.mockImplementationOnce(() => new Promise<void>(resolve => { resolveA = resolve }))
    render(<RenderView key="split-cross-target" {...base()} callId="split-cross-target" phase="result" block={{ ...block(splitTabsTree()), callId: 'split-cross-target' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=sa-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-long]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())

    const forms = () => [...host.querySelectorAll<HTMLFormElement>('form.diui-choice')]
    await act(async () => { forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(1)

    // Shorten B -> cannot re-combine A into a group to click Start new session, and A's own Start new session button is disabled.
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-short]')!.click())
    expect(host.querySelector('[data-action="combine-choices"]')).toBeNull()
    expect(host.querySelector('[data-batch-state=active]')).toBeNull()
    const newBtnA = [...forms()[0]!.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    expect(newBtnA.disabled).toBe(true)
    now += 1500
    await act(async () => { newBtnA.click() })
    expect(sendNew).not.toHaveBeenCalled()

    // B can still independently start a new session with ONLY B's prompt.
    const newBtnB = [...forms()[1]!.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    expect(newBtnB.disabled).toBe(false)
    await act(async () => { newBtnB.click() })
    expect(sendNew).toHaveBeenCalledExactlyOnceWith('Short B.', 'split-cross-target', 'sb#sb-short')

    await act(async () => { resolveA() })
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.textContent).toBe(en['choice.sent'])
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)
  })

  it('releases the shared member in-flight lock on failure and allows clean retry (current & new session, including across Tabs switch)', async () => {
    let now = 160_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let rejectA!: (err: Error) => void
    send.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectA = reject }))
    render(<RenderView key="split-retry-cur" {...base()} callId="split-retry-cur" phase="result" block={{ ...block(splitTabsTree()), callId: 'split-retry-cur' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=sa-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-long]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())

    const forms = () => [...host.querySelectorAll<HTMLFormElement>('form.diui-choice')]
    const tabBtns = () => [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')]

    await act(async () => { forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(1)

    // Switch away while failing -> lock releases and failure note persists when returning.
    act(() => { tabBtns()[1]!.click() })
    await act(async () => { rejectA(new Error('offline')) })
    now += 1500
    act(() => { tabBtns()[0]!.click() })
    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())

    expect(forms()[0]!.querySelector<HTMLFieldSetElement>('fieldset')!.disabled).toBe(false)
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(false)
    expect(forms()[0]!.querySelector('[role=status]')!.textContent).toContain('offline')

    await act(async () => { forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('A'.repeat(2500))
    expect(forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)

    // New-session failure on split A releases in-flight lock while keeping frozen Retry launch intact.
    sendNew.mockClear()
    let rejectNewA!: (err: Error) => void
    sendNew.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectNewA = reject }))
    render(<RenderView key="split-retry-new" {...base()} callId="split-retry-new" phase="result" block={{ ...block(splitTabsTree()), callId: 'split-retry-new' }} />)
    act(() => host.querySelector<HTMLInputElement>('input[value=sa-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-long]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())
    const newBtnA = [...forms()[0]!.querySelectorAll<HTMLButtonElement>('.diui-choice-actions button')].find(b => b.textContent === en['choice.newSession'])!
    now += 1500
    await act(async () => { newBtnA.click() })
    expect(sendNew).toHaveBeenCalledTimes(1)
    await act(async () => { rejectNewA(new Error('offline')) })

    expect(forms()[0]!.querySelector<HTMLFieldSetElement>('fieldset')!.disabled).toBe(true)
    const retryA = forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!
    expect(retryA.disabled).toBe(false)
    expect(retryA.textContent).toContain(en['session.retry'])
    expect(forms()[0]!.querySelector('[role=status]')!.textContent).toContain('offline')

    now += 1500
    await act(async () => { retryA.click() })
    expect(sendNew).toHaveBeenCalledTimes(2)
    expect(sendNew).toHaveBeenLastCalledWith('A'.repeat(2500), 'split-retry-new', 'sa#sa-long')
    expect(retryA.disabled).toBe(true)
  })

  it('submits two oversized answers separately with complete intact payloads under the default 4000-char limit', async () => {
    let now = 170_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const def = { root: 'stack', components: [{ id: 'stack', type: 'Stack', children: ['sa', 'sb'] }, longChoiceA, longChoiceB] }
    render(<RenderView key="split-both-intact" {...base()} callId="split-both-intact" phase="result" block={{ ...block(def), callId: 'split-both-intact' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=sa-long]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sb-long]')!.click())
    expect(submitButton().disabled).toBe(true)
    expect(host.querySelector('[role=status]')!.textContent).toContain('4000')
    expect(send).not.toHaveBeenCalled()

    act(() => host.querySelector<HTMLButtonElement>('[data-action="split-choices"]')!.click())
    const forms = () => [...host.querySelectorAll<HTMLFormElement>('form.diui-choice')]
    const fieldsets = () => [...host.querySelectorAll<HTMLFieldSetElement>('.diui-choice fieldset')]
    expect(forms()).toHaveLength(2)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([false, false])

    await act(async () => { forms()[0]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toBe('A'.repeat(2500))
    expect(send.mock.calls[0]![0]).toHaveLength(2500)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, false])

    now += 1500
    await act(async () => { forms()[1]!.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click() })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]![0]).toBe('B'.repeat(2500))
    expect(send.mock.calls[1]![0]).toHaveLength(2500)
    expect(fieldsets().map(fs => fs.disabled)).toEqual([true, true])
    expect(sendNew).not.toHaveBeenCalled()
  })

  it('does not count or submit a single-select Choice whose interpolated prompt resolves to an empty string until valid content is entered', async () => {
    const def = {
      root: 'stack',
      components: [
        { id: 'stack', type: 'Stack', children: ['form', 'c-dyn', 'c2'] },
        { id: 'form', type: 'Form', props: { fields: [{ name: 'note', label: 'Note', type: 'text', bindKey: 'note', default: '' }] } },
        {
          id: 'c-dyn', type: 'Choice', props: {
            question: 'Custom answer?',
            options: [
              { id: 'custom', label: 'Use note', prompt: '{{note}}' },
              { id: 'fixed', label: 'Fixed', prompt: 'Use fixed answer.' },
            ],
          },
        },
        c2,
      ],
    }
    render(<RenderView key="empty-prompt" {...base()} callId="empty-prompt" phase="result" block={{ ...block(def), callId: 'empty-prompt' }} />)

    act(() => host.querySelector<HTMLInputElement>('input[value=custom]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('1 / 2 answered')
    expect(submitButton().disabled).toBe(true)
    await act(async () => { submitButton().click() })
    expect(send).not.toHaveBeenCalled()

    // Filling in non-empty content immediately makes the selection valid and submittable.
    act(() => { setUiState('empty-prompt', 'note', 'Use custom Redis cache.') })
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('2 / 2 answered')
    expect(submitButton().disabled).toBe(false)
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Custom answer?\nUse custom Redis cache.\n\n2. Which database?\nUse PostgreSQL.',
    )
  })

  it('does not count or submit single-select or multi-select Choices whose interpolated prompt resolves to whitespace only until valid content is entered', async () => {
    const def = {
      root: 'stack',
      components: [
        { id: 'stack', type: 'Stack', children: ['form', 'c-multi', 'c1'] },
        { id: 'form', type: 'Form', props: { fields: [{ name: 'extra', label: 'Extra', type: 'text', bindKey: 'extra', default: '   \t\n ' }] } },
        {
          id: 'c-multi', type: 'Choice', props: {
            question: 'Pick options',
            multiple: true,
            minSelect: 1,
            options: [
              { id: 'blank', label: 'Dynamic note', prompt: '{{extra}}' },
              { id: 'ok', label: 'Static option', prompt: 'Keep static option.' },
            ],
          },
        },
        c1,
      ],
    }
    render(<RenderView key="ws-prompt" {...base()} callId="ws-prompt" phase="result" block={{ ...block(def), callId: 'ws-prompt' }} />)

    // Selecting both static and whitespace-only dynamic option -> invalid because one selected prompt trims to empty.
    act(() => host.querySelector<HTMLInputElement>('input[value=ok]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=blank]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=react]')!.click())
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('1 / 2 answered')
    expect(submitButton().disabled).toBe(true)
    await act(async () => { submitButton().click() })
    expect(send).not.toHaveBeenCalled()

    // Providing non-whitespace content restores 2 / 2 and allows grouped submission.
    act(() => { setUiState('ws-prompt', 'extra', 'Add structured logging.') })
    expect(host.querySelector('.diui-choice-group-progress')!.textContent).toBe('2 / 2 answered')
    expect(submitButton().disabled).toBe(false)
    await act(async () => { submitButton().click() })
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '1. Pick options\nAdd structured logging.\nKeep static option.\n\n2. Which frontend?\nUse React with TypeScript.',
    )
  })
})
