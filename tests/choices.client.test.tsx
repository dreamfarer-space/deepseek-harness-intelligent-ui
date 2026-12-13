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
import { resetUiVersions } from '../client-src/versions.ts'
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
})
