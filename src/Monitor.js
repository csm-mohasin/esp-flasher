import React, { useEffect, useRef, useState } from 'react'

const MBAUDS = [9600, 57600, 74880, 115200, 230400, 460800, 921600]
const EOLS = { none: '', nl: '\n', cr: '\r', crnl: '\r\n' }
const ESC = String.fromCharCode(27)
const ANSI = new RegExp(`${ESC}\\[([0-9;]*)m`, 'g')
const CODE_CLS = { 31: 'e', 32: 'i', 33: 'w', 36: 'd', 35: 'v', 34: 'd' }
const stamp = (d) => d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0')

const classify = (raw) => {
    let cls = ''
    for (const m of raw.matchAll(ANSI)) {
        for (const c of m[1].split(';').map(Number)) if (CODE_CLS[c]) cls = CODE_CLS[c]
    }
    const text = raw.replace(ANSI, '')
    if (!cls) {
        if (/^E \(|guru meditation|panic|abort\(|assert|fatal|\berror\b|\bfail/i.test(text)) cls = 'e'
        else if (/^W \(|\bwarn/i.test(text)) cls = 'w'
        else if (/^I \(/.test(text)) cls = 'i'
        else if (/^D \(/.test(text)) cls = 'd'
        else if (/^V \(/.test(text)) cls = 'v'
        else if (/^(ets |rst:|boot:|load:|entry |configsip|clk_drv|mode:|ESP-ROM)/.test(text)) cls = 'b'
    }
    return { text, cls }
}

const Monitor = ({ active }) => {
    const [lines, setLines] = useState([])
    const [pending, setPending] = useState('')
    const [baud, setBaud] = useState(115200)
    const [on, setOn] = useState(false)
    const [msg, setMsg] = useState('')
    const [autoscroll, setAutoscroll] = useState(true)
    const [showTs, setShowTs] = useState(true)
    const [filter, setFilter] = useState('')
    const [eol, setEol] = useState('nl')
    const [input, setInput] = useState('')
    const [bytes, setBytes] = useState(0)

    const buf = useRef([])
    const part = useRef('')
    const dirty = useRef(false)
    const total = useRef(0)
    const idc = useRef(0)
    const port = useRef(null)
    const reader = useRef(null)
    const keep = useRef(false)
    const box = useRef(null)

    useEffect(() => {
        const t = setInterval(() => {
            if (!dirty.current) return
            dirty.current = false
            setLines([...buf.current])
            setPending(part.current)
            setBytes(total.current)
        }, 100)
        return () => clearInterval(t)
    }, [])

    useEffect(() => {
        if (autoscroll && active && box.current) box.current.scrollTop = box.current.scrollHeight
    })

    useEffect(
        () => () => {
            keep.current = false
            if (reader.current) reader.current.cancel().catch(() => {})
        },
        [],
    )

    const addLine = (raw) => {
        const { text, cls } = classify(raw)
        buf.current.push({ id: idc.current++, ts: new Date(), text, cls })
        if (buf.current.length > 3000) buf.current.shift()
    }

    const feed = (chunk) => {
        total.current += chunk.length
        part.current += chunk
        const parts = part.current.split(/\r\n|\n|\r/)
        part.current = parts.pop()
        parts.forEach(addLine)
        dirty.current = true
    }

    const readLoop = async (p) => {
        const decoder = new TextDecoder()
        try {
            while (p.readable && keep.current) {
                const r = p.readable.getReader()
                reader.current = r
                try {
                    for (;;) {
                        const { value, done } = await r.read()
                        if (done) break
                        if (value) feed(decoder.decode(value, { stream: true }))
                    }
                } catch (e) {
                    if (keep.current) setMsg(`read error: ${e.message || e}`)
                } finally {
                    r.releaseLock()
                }
                if (!keep.current) break
                if (!p.readable) break
            }
        } finally {
            try {
                await p.close()
            } catch (e) {
                console.debug(e)
            }
            port.current = null
            keep.current = false
            setOn(false)
            dirty.current = true
        }
    }

    const connect = async () => {
        setMsg('')
        try {
            const p = await navigator.serial.requestPort()
            await p.open({ baudRate: baud })
            port.current = p
            keep.current = true
            setOn(true)
            addLine(`--- monitor connected @ ${baud} baud ---`)
            dirty.current = true
            readLoop(p)
        } catch (e) {
            if (e?.name === 'NotFoundError') setMsg('No port selected')
            else setMsg(`${e.message || e} — port may be in use (Flasher tab / another app)`)
        }
    }

    const disconnect = async () => {
        keep.current = false
        if (reader.current) await reader.current.cancel().catch(() => {})
        addLine('--- monitor disconnected ---')
        dirty.current = true
    }

    const send = async (e) => {
        e.preventDefault()
        if (!port.current?.writable) return
        const w = port.current.writable.getWriter()
        try {
            await w.write(new TextEncoder().encode(input + EOLS[eol]))
            addLine(`» ${input}`)
            dirty.current = true
            setInput('')
        } catch (err) {
            setMsg(`write error: ${err.message || err}`)
        } finally {
            w.releaseLock()
        }
    }

    const resetBoard = async () => {
        const p = port.current
        if (!p) return
        try {
            await p.setSignals({ dataTerminalReady: false, requestToSend: true })
            await new Promise((r) => setTimeout(r, 120))
            await p.setSignals({ dataTerminalReady: false, requestToSend: false })
            addLine('--- reset pulse sent (RTS/EN) ---')
            dirty.current = true
        } catch (err) {
            setMsg(`reset failed: ${err.message || err}`)
        }
    }

    const clear = () => {
        buf.current = []
        part.current = ''
        total.current = 0
        dirty.current = true
    }

    const save = () => {
        const txt = buf.current.map((l) => `${stamp(l.ts)}  ${l.text}`).join('\n')
        const url = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }))
        const a = document.createElement('a')
        a.href = url
        a.download = `esp-monitor-${Date.now()}.log`
        a.click()
        URL.revokeObjectURL(url)
    }

    const f = filter.trim().toLowerCase()
    const shown = f ? lines.filter((l) => l.text.toLowerCase().includes(f)) : lines

    return (
        <div className='pane' style={{ display: active ? 'flex' : 'none' }}>
            <div className='row'>
                {!on ? (
                    <button onClick={connect}>[ connect ]</button>
                ) : (
                    <button className='danger' onClick={disconnect}>
                        [ disconnect ]
                    </button>
                )}
                <select value={baud} onChange={(e) => setBaud(parseInt(e.target.value))} disabled={on}>
                    {MBAUDS.map((b) => (
                        <option key={b} value={b}>
                            {b} baud
                        </option>
                    ))}
                </select>
                <button onClick={resetBoard} disabled={!on}>
                    reset
                </button>
                <button onClick={clear}>clear</button>
                <button onClick={save} disabled={!lines.length}>
                    save .log
                </button>
            </div>

            <div className='row opts'>
                <label>
                    <input type='checkbox' checked={autoscroll} onChange={(e) => setAutoscroll(e.target.checked)} /> autoscroll
                </label>
                <label>
                    <input type='checkbox' checked={showTs} onChange={(e) => setShowTs(e.target.checked)} /> timestamp
                </label>
                <input className='filter' type='text' placeholder='filter…' value={filter} onChange={(e) => setFilter(e.target.value)} />
                <span className='meta'>
                    {lines.length} lines · {bytes} B
                </span>
            </div>

            {msg && <div className='ln warn'><span className='ic'>!</span><span className='tx'>{msg}</span></div>}

            <div className='log mon' ref={box}>
                {!shown.length && !pending && <div className='ln raw'><span className='ic'>│</span><span className='tx'>{on ? 'listening…' : 'not connected. Press [ connect ] and pick the ESP port.'}</span></div>}
                {shown.map((l) => (
                    <div className={`ln m-${l.cls}`} key={l.id}>
                        {showTs && <span className='ts'>{stamp(l.ts)}</span>}
                        <span className='tx'>{l.text}</span>
                    </div>
                ))}
                {pending && !f && (
                    <div className='ln m-'>
                        {showTs && <span className='ts'>{stamp(new Date())}</span>}
                        <span className='tx'>
                            {pending}
                            <span className='caret' />
                        </span>
                    </div>
                )}
            </div>

            <form className='row send' onSubmit={send}>
                <span className='prompt-sign'>$</span>
                <input type='text' className='cmd' value={input} onChange={(e) => setInput(e.target.value)} placeholder='send to device…' disabled={!on} />
                <select value={eol} onChange={(e) => setEol(e.target.value)}>
                    <option value='none'>no EOL</option>
                    <option value='nl'>\n</option>
                    <option value='cr'>\r</option>
                    <option value='crnl'>\r\n</option>
                </select>
                <button type='submit' disabled={!on}>
                    send
                </button>
            </form>
        </div>
    )
}

export default Monitor
