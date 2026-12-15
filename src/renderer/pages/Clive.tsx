// CLIVE (Desktop & Customization): a chat with Desktop Studio's assistant. CLIVE itself is its own service: it plans, asks
// before it acts, and does the work as you. Here you write to it, read what it says, and answer its questions with a click.
// Its models, keys and which apps it may use are set in Desktop Studio.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CliveRequest, CliveState } from '../../shared/ipc-types'
import { Btn, Card, cx, inputCls } from '../ui'
import { Services } from './Widgets'
import { LocalInsights } from './LocalInsights'

interface Chat {
  id: string
  title: string
}
const BUSY = ['planning', 'running', 'awaiting_approval', 'awaiting_confirmation']

export function ClivePage() {
  const [state, setState] = useState<CliveState | null>(null)
  const [problem, setProblem] = useState('')
  const [chats, setChats] = useState<Chat[]>([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const end = useRef<HTMLDivElement>(null)

  const ask = useCallback(async (request: CliveRequest) => {
    const r = await window.simpleManager.cliveCall(request).catch((e: Error) => ({ ok: false as const, message: e.message }))
    if (!r.ok) setProblem(r.message)
    return r
  }, [])
  const polling = useRef(false)
  const refresh = useCallback(async () => {
    if (polling.current) return // CLIVE is slow to answer: one question at a time
    polling.current = true
    const r = await window.simpleManager.cliveCall({ op: 'state' }).catch((e: Error) => ({ ok: false as const, message: e.message }))
    if (r.ok) {
      setState(r.value as CliveState)
      setProblem('')
    } else {
      setState(null)
      setProblem(r.message)
    }
    polling.current = false
  }, [])
  const history = useCallback(async () => {
    const r = await window.simpleManager.cliveCall({ op: 'history' }).catch(() => null)
    if (r?.ok && Array.isArray(r.value)) setChats((r.value as Chat[]).slice(0, 30))
  }, [])

  useEffect(() => {
    void refresh()
    void history()
    const t = setInterval(() => void refresh(), 1000)
    return () => clearInterval(t)
  }, [refresh, history])
  const status = state?.status
  useEffect(() => {
    void history()
  }, [status, state?.conversation, history])
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [state?.messages.length, state?.partial])

  const busy = !!status && BUSY.includes(status)
  async function send() {
    const message = text.trim()
    if (!message) return
    setSending(true)
    const r = await ask({ op: 'submit', message, conversation: state?.conversation ?? '' })
    if (r.ok) setText('')
    await refresh()
    setSending(false)
  }
  const act = async (request: CliveRequest) => (await ask(request), await refresh())

  return (
    <>
      <LocalInsights />
      <h2 className="mb-2 text-sm font-medium">Desktop Studio chat</h2>
      {problem && <p role="alert" className="mb-3 rounded-lg border border-border bg-panel px-3 py-2 text-[13px] text-danger">{problem}</p>}
      {state && (
        <div className="grid grid-cols-[13rem_1fr] gap-3">
          <Card title="Conversations">
            <Btn size="sm" disabled={busy} className="mb-2 w-full" onClick={() => void act({ op: 'view', conversation: '' })}>
              New chat
            </Btn>
            <ul className="space-y-1" aria-label="Conversations">
              {chats.map((c) => (
                <li key={c.id} className="flex items-center gap-1">
                  <button type="button" className={cx('min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-[13px] hover:bg-hover', c.id === state.conversation && 'bg-accent-soft font-medium')} disabled={busy} onClick={() => void act({ op: 'view', conversation: c.id })}>
                    {c.title || 'Untitled'}
                  </button>
                  <Btn size="sm" disabled={busy} aria-label={`Delete ${c.title || 'Untitled'}`} onClick={() => void act({ op: 'delete', conversation: c.id })}>
                    ×
                  </Btn>
                </li>
              ))}
              {!chats.length && <li className="text-[12px] text-text-2">No conversations yet.</li>}
            </ul>
          </Card>
          <Card title="CLIVE">
            <div className="max-h-[50vh] min-h-40 space-y-3 overflow-y-auto pr-1" role="log" aria-label="Conversation" aria-live="polite">
              {!state.messages.length && !state.partial && <p className="text-[13px] text-text-2">Ask CLIVE for something. It tells you its plan and asks before it opens or changes anything.</p>}
              {state.messages.map((m, i) => (
                <div key={i} className={cx('whitespace-pre-wrap rounded-lg px-3 py-2 text-[13px] leading-relaxed', m.role === 'user' ? 'ml-8 bg-accent-soft' : 'mr-8 border border-border bg-panel')}>
                  <p className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-text-2">{m.role === 'user' ? 'You' : 'CLIVE'}</p>
                  {m.content}
                </div>
              ))}
              {state.partial && <div className="mr-8 whitespace-pre-wrap rounded-lg border border-border bg-panel px-3 py-2 text-[13px]">{state.partial}</div>}
              <div ref={end} />
            </div>
            {busy && state.activity && <p className="mt-2 text-[12px] text-text-2" role="status">{state.activity}</p>}
            {state.notice && <p className="mt-2 text-[12px] text-text-2">{state.notice}</p>}
            {status === 'awaiting_approval' && state.id && typeof state.version === 'number' && (
              <div className="mt-3 rounded-xl border border-accent bg-panel p-3" role="group" aria-label="CLIVE’s plan">
                <p className="text-[13px] font-medium">CLIVE wants to do this. Approve it?</p>
                <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-text-2">{state.preview}</p>
                <div className="mt-2 flex gap-2">
                  <Btn variant="primary" onClick={() => void act({ op: 'approve', id: state.id!, version: state.version! })}>
                    Approve
                  </Btn>
                  <Btn onClick={() => void act({ op: 'cancel' })}>Stop</Btn>
                </div>
              </div>
            )}
            {status === 'awaiting_confirmation' && state.id && state.confirmation && (
              <div className="mt-3 rounded-xl border border-accent bg-panel p-3" role="group" aria-label="CLIVE asks first">
                <p className="text-[13px] font-medium">CLIVE is about to:</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-[13px] text-text-2">
                  {state.confirmation.calls.map((c) => (
                    <li key={c.id}>
                      {c.label || c.tool}
                      {c.target ? `: ${c.target}` : ''}
                    </li>
                  ))}
                </ul>
                <div className="mt-2 flex gap-2">
                  {state.confirmation.calls[0] && (
                    <>
                      <Btn variant="primary" onClick={() => void act({ op: 'confirm', id: state.id!, approved: true })}>
                        Allow
                      </Btn>
                      <Btn onClick={() => void act({ op: 'confirm', id: state.id!, approved: false })}>Don’t allow</Btn>
                    </>
                  )}
                </div>
              </div>
            )}
            <form className="mt-3 flex items-end gap-2" onSubmit={(e) => (e.preventDefault(), void send())}>
              <textarea
                className={cx(inputCls, 'h-16 py-1.5')}
                aria-label="Message to CLIVE"
                placeholder="Ask CLIVE…"
                maxLength={8000}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    if (!busy && !sending) void send()
                  }
                }}
              />
              {busy ? (
                <Btn onClick={() => void act({ op: 'cancel' })}>Stop</Btn>
              ) : (
                <Btn type="submit" variant="primary" disabled={sending || !text.trim()}>
                  Send
                </Btn>
              )}
            </form>
          </Card>
        </div>
      )}
      <Services only={['desktop-studio-clive', 'desktop-studio-ollama']} />
      <p className="mt-3 text-[12px] leading-relaxed text-text-2">CLIVE works as you, with the apps you let it use. Its model, its keys and which apps it may use are set in Desktop Studio.</p>
    </>
  )
}
