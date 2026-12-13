// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyPatch, snapshotOf } from '../src/catalog/patch.js'
import { ComposeView } from '../client-src/compose/ComposeView.tsx'
import { RenderView } from '../client-src/catalog/RenderView.tsx'
import { PatchView } from '../client-src/catalog/PatchView.tsx'
import { TurnTail } from '../client-src/TurnTail.tsx'
import { en } from '../client-src/locales.ts'
import { resetUiStateMemory } from '../client-src/state.ts'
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
})
