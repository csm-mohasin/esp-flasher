import React, { useEffect, useRef, useState } from 'react'

import { connectESP, loadFiles, saveFiles, mergedFile, multipleFiles, supported, flashSizeToBytes } from './lib/esp'

const BAUDS = [115200, 230400, 460800, 921600]
const hasFile = (f) => Boolean(f.fileName && f.obj)

const readFile = (file) =>
    new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('Cannot read file'))
        reader.onload = () => resolve(reader.result)
        reader.readAsArrayBuffer(file)
    })

const ICONS = { info: '›', ok: '✔', err: '✖', warn: '!', raw: '│', cmd: '$' }
const stamp = (d) => d.toTimeString().slice(0, 8)
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`)
const fmtTime = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`)

// Typing-animation terminal: lines are queued and typed one after another (faster when the queue grows)
const useTerminal = () => {
    const st = useRef({ lines: [], queue: [], cur: null, id: 0 })
    const [, force] = useState(0)

    const log = React.useCallback((text, type = 'info') => {
        const s = st.current
        s.queue.push({ id: s.id++, type, text: `${text}`, shown: 0, ts: new Date() })
    }, [])

    useEffect(() => {
        const t = setInterval(() => {
            const s = st.current
            let changed = false
            if (!s.cur && s.queue.length) {
                s.cur = s.queue.shift()
                s.lines.push(s.cur)
                if (s.lines.length > 300) s.lines.shift()
                changed = true
            }
            if (s.cur) {
                s.cur.shown = Math.min(s.cur.text.length, s.cur.shown + 2 + s.queue.length * 2)
                if (s.cur.shown >= s.cur.text.length) s.cur = null
                changed = true
            }
            if (changed) force((n) => n + 1)
        }, 20)
        return () => clearInterval(t)
    }, [])

    return { lines: st.current.lines, typingId: st.current.cur ? st.current.cur.id : -1, log }
}

const Footer = () => (
    <div className='credit'>
        <div>
            Developer: <b>CSM Mohasin Alam</b>
        </div>
        <div>
            <a href='mailto:admin@mohasin.bro.bd'>admin@mohasin.bro.bd</a> ·{' '}
            <a href='https://csm.mohasin.bro.bd/esp-flasher'>csm.mohasin.bro.bd/esp-flasher</a>
        </div>
    </div>
)

const App = () => {
    const { lines, typingId, log } = useTerminal()
    const [progress, setProgress] = useState(null) // { label, pct } (pct null = indeterminate)
    const booted = useRef(false)
    const [esp, setEsp] = useState(undefined)
    const [chip, setChip] = useState('')
    const [connecting, setConnecting] = useState(false)
    const [busy, setBusy] = useState(false)
    const [baud, setBaud] = useState(115200)
    const [uploads, setUploads] = useState([])
    const logRef = useRef(null)

    const connected = Boolean(esp)
    const layout = uploads.length === 1 && parseInt(uploads[0].offset, 16) === 0 ? 'single' : 'multiple'

    useEffect(() => {
        if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
    })

    useEffect(() => {
        if (booted.current) return
        booted.current = true
        log('ESP Flasher v1.0  ·  by CSM Mohasin Alam', 'cmd')
        log('Checking Web Serial support... OK', 'ok')
        log('Supported: ESP8266, ESP32, S2, S3, C2, C3, C5, C6, H2, P4', 'info')
        log('System ready. Press [ connect ] to begin.', 'info')
    }, [log])

    const endProgress = () => {
        setProgress((p) => (p ? { ...p, pct: 100 } : p))
        setTimeout(() => setProgress(null), 1800)
    }

    const updateUploads = (list) => {
        saveFiles(list)
        setUploads(list)
    }

    const connect = async () => {
        let loader
        try {
            setConnecting(true)
            log(`Opening serial transport @ ${baud} baud...`, 'cmd')
            log('Waiting for port selection...', 'info')
            loader = await connectESP({
                baudRate: baud,
                terminal: { clean: () => {}, writeLine: (d) => d && log(d, 'raw'), write: () => {} },
            })
            setProgress({ label: 'Handshaking & loading flasher stub', pct: null })
            const desc = await loader.main()
            loader.transport.setDeviceLostCallback(() => {
                setEsp(undefined)
                log('Device lost — connection closed', 'warn')
            })
            setChip(loader.chip.CHIP_NAME)
            setEsp(loader)
            setUploads(await loadFiles())
            endProgress()
            log(`Connected to ${desc}`, 'ok')
            log('Flasher stub running. Add your .bin and press [ program ].', 'info')
        } catch (err) {
            setProgress(null)
            if (err?.name === 'NotFoundError') log('No port selected', 'warn')
            else log(`${err}`.replace('Error: ', ''), 'err')
            if (loader) {
                try {
                    await loader.transport.disconnect()
                } catch (e) {
                    console.debug(e)
                }
            }
        } finally {
            setConnecting(false)
        }
    }

    const disconnect = async () => {
        if (!esp) return
        await esp.transport.disconnect()
        setEsp(undefined)
        log('Disconnected. Port released.', 'warn')
    }

    const backup = async () => {
        setBusy(true)
        const t0 = Date.now()
        try {
            log('Detecting flash size...', 'cmd')
            const size = flashSizeToBytes(await esp.detectFlashSize())
            if (!size) throw new Error('Could not detect flash size')
            log(`Flash size: ${fmtSize(size)}`, 'info')
            log('Reading flash memory...', 'info')
            setProgress({ label: 'Reading flash', pct: 0 })
            const data = await esp.readFlash(0, size, (c, read, total) =>
                setProgress({ label: 'Reading flash', pct: Math.floor((read / total) * 100) }),
            )
            const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }))
            const a = document.createElement('a')
            a.href = url
            a.download = `${chip}-flash-${size / 1024 / 1024}MB.bin`
            a.click()
            URL.revokeObjectURL(url)
            endProgress()
            log(`Read ${fmtSize(data.length)} in ${fmtTime(Date.now() - t0)}`, 'ok')
            log('Backup saved to your downloads.', 'ok')
        } catch (e) {
            setProgress(null)
            log(`${e}`.replace('Error: ', ''), 'err')
        } finally {
            setBusy(false)
        }
    }

    const erase = async () => {
        if (!window.confirm('Erase the entire flash?')) return
        setBusy(true)
        const t0 = Date.now()
        try {
            log('Erasing entire flash memory...', 'cmd')
            log('This can take a while. Do not unplug the device.', 'warn')
            setProgress({ label: 'Erasing flash', pct: null })
            await esp.eraseFlash()
            endProgress()
            log(`Flash erased in ${fmtTime(Date.now() - t0)}`, 'ok')
        } catch (e) {
            setProgress(null)
            log(`${e}`.replace('Error: ', ''), 'err')
        } finally {
            setBusy(false)
        }
    }

    const program = async () => {
        const files = uploads.filter(hasFile)
        if (files.length === 0) return log('Add a .bin file first', 'warn')
        if (!window.confirm('Flashing will override the current firmware. Continue?')) return
        setBusy(true)
        const t0 = Date.now()
        try {
            log(`Preparing ${files.length} file(s) for flashing...`, 'cmd')
            const fileArray = []
            for (const f of files) {
                const data = new Uint8Array(await readFile(f.obj))
                fileArray.push({ data, address: parseInt(f.offset, 16) })
                log(`${f.fileName}  ${fmtSize(data.length)}  →  0x${(f.offset || 0).toString().toUpperCase()}`, 'info')
            }
            log('Writing firmware to flash...', 'info')
            const done = {}
            await esp.writeFlash({
                fileArray,
                flashMode: 'keep',
                flashFreq: 'keep',
                flashSize: 'keep',
                eraseAll: false,
                compress: true,
                reportProgress: (i, written, total) => {
                    const pct = Math.floor((written / total) * 100)
                    const name = files[i].fileName.substring(0, 28)
                    setProgress({ label: `Flashing ${name} (${i + 1}/${files.length})`, pct })
                    if (pct >= 100 && !done[i]) {
                        done[i] = true
                        log(`${name} written`, 'ok')
                    }
                },
            })
            endProgress()
            log(`All files flashed in ${fmtTime(Date.now() - t0)}`, 'ok')
            log('Reset your device to run the new firmware.', 'info')
        } catch (e) {
            setProgress(null)
            log(`${e}`.replace('Error: ', ''), 'err')
        } finally {
            setBusy(false)
        }
    }

    const changeLayout = () => {
        const next = layout === 'single' ? 'multiple' : 'single'
        if (uploads.some(hasFile) && !window.confirm('Switching layout removes selected files. Continue?')) return
        updateUploads(next === 'single' ? mergedFile() : multipleFiles(chip))
    }

    const setOffset = (i, value) => {
        const list = [...uploads]
        list[i] = { ...list[i], offset: value.replace(/[^0-9a-fA-F]/g, '') }
        updateUploads(list)
    }

    const pickFile = (i, file) => {
        if (!file) return
        const list = [...uploads]
        list[i] = { ...list[i], fileName: file.name, obj: file }
        updateUploads(list)
    }

    const removeFile = (i) => {
        const list = [...uploads]
        if (list[i].fileName) list[i] = { ...list[i], fileName: undefined, obj: undefined }
        else list.splice(i, 1)
        updateUploads(list)
    }

    if (!supported()) {
        return (
            <div className='term'>
                <div className='titlebar'>
                    <span className='title'>esp-flasher — terminal</span>
                </div>
                <div>Web Serial not supported. Use Chrome, Edge or Opera on desktop.</div>
                <Footer />
            </div>
        )
    }

    return (
        <div className='term'>
            <div className='titlebar'>
                <span className='dot r' />
                <span className='dot y' />
                <span className='dot g' />
                <span className='title'>esp-flasher — terminal</span>
                <span className={`badge ${connected ? 'on' : ''}`}>
                    {busy || connecting ? <i className='spin' /> : <i className='pulse' />}
                    {busy ? 'WORKING' : connecting ? 'CONNECTING' : connected ? `ONLINE · ${chip}` : 'OFFLINE'}
                </span>
            </div>

            {!connected && (
                <div className='row'>
                    <button onClick={connect} disabled={connecting}>
                        [ connect ]
                    </button>
                    <select value={baud} onChange={(e) => setBaud(parseInt(e.target.value))} disabled={connecting}>
                        {BAUDS.map((b) => (
                            <option key={b} value={b}>
                                {b} baud
                            </option>
                        ))}
                    </select>
                </div>
            )}

            {connected && (
                <>
                    {uploads.map((f, i) => (
                        <div className='file' key={i}>
                            <span>0x</span>
                            <input type='text' value={f.offset} onChange={(e) => setOffset(i, e.target.value)} />
                            {f.fileName ? (
                                <span className='name'>{f.fileName}</span>
                            ) : (
                                <label className='name'>
                                    <button type='button' onClick={(e) => e.currentTarget.nextSibling.click()}>
                                        select .bin
                                    </button>
                                    <input type='file' hidden onChange={(e) => pickFile(i, e.target.files[0])} />
                                </label>
                            )}
                            <button className='danger' onClick={() => removeFile(i)} disabled={busy}>
                                x
                            </button>
                        </div>
                    ))}

                    <div className='row'>
                        <button onClick={() => updateUploads([...uploads, { offset: 0 }])} disabled={busy}>
                            + add
                        </button>
                        <button onClick={changeLayout} disabled={busy}>
                            layout: {layout}
                        </button>
                        <button className='danger' onClick={() => updateUploads(mergedFile())} disabled={busy}>
                            reset
                        </button>
                    </div>

                    <div className='row'>
                        <button onClick={program} disabled={busy}>
                            [ program ]
                        </button>
                        <button onClick={backup} disabled={busy}>
                            [ backup ]
                        </button>
                        <button className='danger' onClick={erase} disabled={busy}>
                            [ erase ]
                        </button>
                        <button onClick={disconnect} disabled={busy}>
                            [ disconnect ]
                        </button>
                    </div>
                </>
            )}

            {progress && (
                <div className='prog'>
                    <div className='prog-top'>
                        <span>{progress.label}</span>
                        <span className='pct'>{progress.pct == null ? '···' : `${progress.pct}%`}</span>
                    </div>
                    <div className='bar'>
                        <div
                            className={`fill ${progress.pct == null ? 'ind' : ''}`}
                            style={progress.pct == null ? undefined : { width: `${progress.pct}%` }}
                        />
                    </div>
                </div>
            )}

            <div className='log' ref={logRef}>
                {lines.map((l) => (
                    <div className={`ln ${l.type}`} key={l.id}>
                        <span className='ts'>{stamp(l.ts)}</span>
                        <span className='ic'>{ICONS[l.type]}</span>
                        <span className='tx'>
                            {l.text.slice(0, l.shown)}
                            {l.id === typingId && <span className='caret' />}
                        </span>
                    </div>
                ))}
                {typingId === -1 && (
                    <div className='ln prompt'>
                        <span className='ts'>{stamp(new Date())}</span>
                        <span className='ic'>$</span>
                        <span className='caret' />
                    </div>
                )}
            </div>

            <Footer />
        </div>
    )
}

export default App
