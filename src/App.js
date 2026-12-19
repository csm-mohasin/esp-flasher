import React, { useEffect, useRef, useState } from 'react'

import { connectESP, loadFiles, saveFiles, mergedFile, multipleFiles, supported, flashSizeToBytes } from './lib/esp'
import useTerminal from './useTerminal'
import Monitor from './Monitor'

const BAUDS = [115200, 230400, 460800, 921600]
const hasFile = (f) => Boolean(f.fileName && f.obj)

const readFile = (file) =>
    new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('Cannot read file'))
        reader.onload = () => resolve(reader.result)
        reader.readAsArrayBuffer(file)
    })

const ICONS = { info: '›', ok: '✔', err: '✖', warn: '!', raw: '│', cmd: '$', step: '▶', bar: '▸' }
const stamp = (d) => d.toTimeString().slice(0, 8)
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`)
const fmtTime = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`)
const clean = (e) => {
    const m = `${e}`.replace('Error: ', '')
    return /failed to open|already open|invalidstate|busy/i.test(m) ? `${m} — port may be in use (Monitor tab / another app)` : m
}

// Colorize numbers, hex addresses, step counters, MAC and chip names inside a log line
const TOKEN = /(0x[0-9A-Fa-f]+|\[\d+\/\d+\]|(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}|\d+(?:\.\d+)?\s?(?:KB\/s|KB|MB|ms|s|baud|MHz|%)|ESP[0-9A-Za-z-]*)/g
const colorize = (text) =>
    text.split(TOKEN).map((p, i) => {
        if (i % 2 === 0) return p
        let c = 'k-num'
        if (p.startsWith('0x')) c = 'k-hex'
        else if (p.startsWith('[')) c = 'k-step'
        else if (p.startsWith('ESP')) c = 'k-chip'
        else if (p.includes(':')) c = 'k-mac'
        return (
            <span className={c} key={i}>
                {p}
            </span>
        )
    })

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
    const { lines, typingId, log, bar } = useTerminal()
    const [progress, setProgress] = useState(null) // { label, pct } (pct null = indeterminate)
    const booted = useRef(false)
    const [tab, setTab] = useState('flash')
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
        log('[1/3] Checking Web Serial support... OK', 'ok')
        log('[2/3] Supported: ESP8266, ESP32, S2, S3, C2, C3, C5, C6, H2, P4', 'info')
        log('[3/3] System ready. Press [ connect ] to begin.', 'step')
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
            log(`[1/4] Opening serial transport @ ${baud} baud`, 'step')
            log('Waiting for port selection (browser popup)...', 'info')
            loader = await connectESP({
                baudRate: baud,
                terminal: { clean: () => {}, writeLine: (d) => d && log(d, 'raw'), write: () => {} },
            })
            log('Port selected & opened', 'ok')
            log('[2/4] Handshake with ROM bootloader', 'step')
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
            log(`[3/4] Connected to ${desc}`, 'step')
            try {
                const mac = await loader.chip.readMac(loader)
                log(`MAC address: ${mac}`, 'info')
            } catch (e) {
                console.debug(e)
            }
            try {
                const fs = flashSizeToBytes(await loader.detectFlashSize())
                if (fs) log(`Flash size: ${fmtSize(fs)}`, 'info')
            } catch (e) {
                console.debug(e)
            }
            log('[4/4] Flasher stub running. Add your .bin and press [ program ].', 'ok')
        } catch (err) {
            setProgress(null)
            if (err?.name === 'NotFoundError') log('No port selected', 'warn')
            else log(clean(err), 'err')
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
        log('[1/3] Closing transport', 'step')
        await esp.transport.disconnect()
        setEsp(undefined)
        log('[2/3] Port released', 'info')
        log('[3/3] Disconnected. You can open Monitor tab now.', 'warn')
    }

    const backup = async () => {
        setBusy(true)
        const t0 = Date.now()
        try {
            log('[1/4] Detecting flash size', 'step')
            const size = flashSizeToBytes(await esp.detectFlashSize())
            if (!size) throw new Error('Could not detect flash size')
            log(`Flash size: ${fmtSize(size)}  (0x0 → 0x${size.toString(16).toUpperCase()})`, 'info')
            log('[2/4] Reading flash memory', 'step')
            setProgress({ label: 'Reading flash', pct: 0 })
            const data = await esp.readFlash(0, size, (c, read, total) =>
                setProgress({ label: 'Reading flash', pct: Math.floor((read / total) * 100) }),
            )
            log('[3/4] Building download file', 'step')
            const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }))
            const a = document.createElement('a')
            a.href = url
            a.download = `${chip}-flash-${size / 1024 / 1024}MB.bin`
            a.click()
            URL.revokeObjectURL(url)
            endProgress()
            log(`[4/4] Read ${fmtSize(data.length)} in ${fmtTime(Date.now() - t0)} — backup saved to downloads`, 'ok')
        } catch (e) {
            setProgress(null)
            log(clean(e), 'err')
        } finally {
            setBusy(false)
        }
    }

    const erase = async () => {
        if (!window.confirm('Erase the entire flash?')) return
        setBusy(true)
        const t0 = Date.now()
        try {
            log('[1/3] Preparing full chip erase', 'step')
            log('This can take a while. Do not unplug the device.', 'warn')
            log('[2/3] Erasing flash memory', 'step')
            setProgress({ label: 'Erasing flash', pct: null })
            await esp.eraseFlash()
            endProgress()
            log(`[3/3] Flash erased in ${fmtTime(Date.now() - t0)}`, 'ok')
        } catch (e) {
            setProgress(null)
            log(clean(e), 'err')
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
            log(`[1/4] Reading ${files.length} file(s) from disk`, 'step')
            const fileArray = []
            let totalBytes = 0
            for (const f of files) {
                const data = new Uint8Array(await readFile(f.obj))
                totalBytes += data.length
                fileArray.push({ data, address: parseInt(f.offset, 16) })
                log(`${f.fileName}  ${fmtSize(data.length)}  →  0x${(f.offset || 0).toString().toUpperCase()}`, 'info')
            }
            log(`[2/4] Compressing image (zlib) · total ${fmtSize(totalBytes)}`, 'step')
            log('[3/4] Writing firmware to flash', 'step')
            const done = {}
            const last = {}
            const t1 = {}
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
                    const label = `${name} (${i + 1}/${files.length})`
                    if (!t1[i]) t1[i] = Date.now()
                    setProgress({ label: `Flashing ${label}`, pct })
                    if (last[i] !== pct) {
                        last[i] = pct
                        const size = fileArray[i].data.length
                        const done_b = Math.floor((size * written) / total)
                        const addr = '0x' + (fileArray[i].address + done_b).toString(16).toUpperCase().padStart(8, '0')
                        const sec = Math.max((Date.now() - t1[i]) / 1000, 0.001)
                        log(`Writing at ${addr}... (${pct}%)`, 'info', true)
                        log(`Wrote ${fmtSize(done_b)} of ${fmtSize(size)} · ${(done_b / 1024 / sec).toFixed(1)} KB/s`, 'raw', true)
                        bar(addr, pct)
                    }
                    if (pct >= 100 && !done[i]) {
                        done[i] = true
                        log(`${name} written`, 'ok')
                    }
                },
            })
            endProgress()
            const ms = Date.now() - t0
            log(`[4/4] ${fmtSize(totalBytes)} flashed in ${fmtTime(ms)} (${(totalBytes / 1024 / (ms / 1000)).toFixed(1)} KB/s)`, 'ok')
            log('Reset your device to run the new firmware.', 'info')
        } catch (e) {
            setProgress(null)
            log(clean(e), 'err')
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

            <div className='tabs'>
                <button className={tab === 'flash' ? 'tab act' : 'tab'} onClick={() => setTab('flash')}>
                    ⚡ flasher
                </button>
                <button className={tab === 'monitor' ? 'tab act' : 'tab'} onClick={() => setTab('monitor')}>
                    ▤ serial monitor
                </button>
            </div>

            <div className='pane' style={{ display: tab === 'flash' ? 'flex' : 'none' }}>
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
                    {lines.map((l) =>
                        l.type === 'bar' ? (
                            <div className='ln bar' key={l.id}>
                                <span className='ts'>{stamp(l.ts)}</span>
                                <span className='ic'>{ICONS.bar}</span>
                                <span className='tx'>
                                    <span className='bl'>{l.label}</span>
                                    <span className='lbar'>
                                        <span className={`lfill ${l.pct == null ? 'ind' : ''} ${l.pct === 100 ? 'full' : ''}`} style={l.pct == null ? undefined : { width: `${l.pct}%` }} />
                                    </span>
                                    <span className='lp'>{l.pct == null ? '···' : `${l.pct}%`}</span>
                                </span>
                            </div>
                        ) : (
                            <div className={`ln ${l.type}`} key={l.id}>
                                <span className='ts'>{stamp(l.ts)}</span>
                                <span className='ic'>{ICONS[l.type]}</span>
                                <span className='tx'>
                                    {colorize(l.text.slice(0, l.shown))}
                                    {l.id === typingId && <span className='caret' />}
                                </span>
                            </div>
                        ),
                    )}
                    {typingId === -1 && (
                        <div className='ln prompt'>
                            <span className='ts'>{stamp(new Date())}</span>
                            <span className='ic'>$</span>
                            <span className='caret' />
                        </div>
                    )}
                </div>
            </div>

            <Monitor active={tab === 'monitor'} />

            <Footer />
        </div>
    )
}

export default App
