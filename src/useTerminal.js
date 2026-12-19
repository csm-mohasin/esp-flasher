import React, { useEffect, useRef, useState } from 'react'

// Typing-animation terminal. Lines are queued and typed one by one (faster when the queue grows).
// Progress bars live inside the log: bar() returns a handle, setBar(handle, pct) updates it live.
const useTerminal = () => {
    const st = useRef({ lines: [], queue: [], cur: null, id: 0, dirty: false })
    const [, force] = useState(0)

    const push = (item) => {
        st.current.queue.push(item)
        return item
    }

    const log = React.useCallback((text, type = 'info', instant = false) => {
        const s = st.current
        return push({ id: s.id++, type, text: `${text}`, shown: 0, ts: new Date(), instant })
    }, [])

    const bar = React.useCallback((label, pct = null) => {
        const s = st.current
        return push({ id: s.id++, type: 'bar', label, pct, text: '', shown: 0, ts: new Date(), instant: true })
    }, [])

    const setBar = React.useCallback((item, pct, label) => {
        item.pct = pct
        if (label) item.label = label
        st.current.dirty = true
    }, [])

    useEffect(() => {
        const t = setInterval(() => {
            const s = st.current
            let changed = false
            while (!s.cur && s.queue.length && s.queue[0].instant) {
                const it = s.queue.shift()
                it.shown = it.text.length
                s.lines.push(it)
                changed = true
            }
            if (s.lines.length > 2000) s.lines.splice(0, s.lines.length - 2000)
            if (!s.cur && s.queue.length) {
                s.cur = s.queue.shift()
                s.lines.push(s.cur)
                if (s.lines.length > 400) s.lines.shift()
                changed = true
            }
            if (s.cur) {
                s.cur.shown = Math.min(s.cur.text.length, s.cur.shown + 3 + s.queue.length * 2)
                if (s.cur.shown >= s.cur.text.length) s.cur = null
                changed = true
            }
            if (s.dirty) {
                s.dirty = false
                changed = true
            }
            if (changed) force((n) => n + 1)
        }, 20)
        return () => clearInterval(t)
    }, [])

    return { lines: st.current.lines, typingId: st.current.cur ? st.current.cur.id : -1, log, bar, setBar }
}

export default useTerminal
