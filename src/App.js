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
    const [lines, setLines] = useState(['ESP Flasher ready. Type: connect'])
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
    }, [lines])

    const log = (msg, replace = false) =>
        setLines((cur) => (replace ? [...cur.slice(0, -1), `${msg}`] : [...cur, `${msg}`]))

    const updateUploads = (list) => {
        saveFiles(list)
        setUploads(list)
    }

    const connect = async () => {
        let loader
        try {
            setConnecting(true)
            log('Connecting...')
            loader = await connectESP({
                baudRate: baud,
                terminal: { clean: () => {}, writeLine: (d) => log(d), write: () => {} },
            })
            const desc = await loader.main()
            loader.transport.setDeviceLostCallback(() => {
                setEsp(undefined)
                log('Device disconnected')
            })
            setChip(loader.chip.CHIP_NAME)
            setEsp(loader)
            setUploads(await loadFiles())
            log(`Connected: ${desc}`)
        } catch (err) {
            log(err?.name === 'NotFoundError' ? 'No port selected' : `ERROR: ${err}`)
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
        log('Disconnected')
    }

    const backup = async () => {
        setBusy(true)
        try {
            const size = flashSizeToBytes(await esp.detectFlashSize())
            if (!size) throw new Error('Could not detect flash size')
            log(`Reading ${size / 1024 / 1024}MB flash...`)
            log('0%')
            const data = await esp.readFlash(0, size, (c, read, total) =>
                log(`${Math.floor((read / total) * 100)}%`, true),
            )
            const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }))
            const a = document.createElement('a')
            a.href = url
            a.download = `${chip}-flash-${size / 1024 / 1024}MB.bin`
            a.click()
            URL.revokeObjectURL(url)
            log('Backup saved')
        } catch (e) {
            log(`ERROR: ${e}`)
        } finally {
            setBusy(false)
        }
    }

    const erase = async () => {
        if (!window.confirm('Erase the entire flash?')) return
        setBusy(true)
        try {
            log('Erasing flash, please wait...')
            await esp.eraseFlash()
            log('Erase finished')
        } catch (e) {
            log(`ERROR: ${e}`)
        } finally {
            setBusy(false)
        }
    }

    const program = async () => {
        const files = uploads.filter(hasFile)
        if (files.length === 0) return log('Add a .bin file first')
        if (!window.confirm('Flashing will override the current firmware. Continue?')) return
        setBusy(true)
        try {
            const fileArray = []
            for (const f of files) {
                fileArray.push({ data: new Uint8Array(await readFile(f.obj)), address: parseInt(f.offset, 16) })
            }
            let last = -1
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
                    log(`Flashing ${name} ${pct}%`, last === i)
                    last = i
                },
            })
            log('Done. Reset your device to run the new firmware.')
        } catch (e) {
            log(`ERROR: ${e}`)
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
                    <div>chip: {chip}</div>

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

            <div className='log' ref={logRef}>
                {lines.map((l, i) => (
                    <div key={i}>{l}</div>
                ))}
            </div>

            <Footer />
        </div>
    )
}

export default App
