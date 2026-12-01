// hermes-remote — sidebar page for pairing a phone with this Hermes Desktop.
// Uncompiled ESM: jsx() from react/jsx-runtime only; imports limited to
// @hermes/plugin-sdk + react. Everything goes through ctx.rest -> plugin_api.py.
import { host, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { useCallback, useEffect, useState } from 'react'

let _rest = () => { throw new Error('hermes-remote: backend belum terdaftar') }
const api = (path, opts) => _rest(path, opts)

function ActionButton({ children, onClick, disabled, tone = 'ghost' }) {
  const base = 'rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50'
  const style =
    tone === 'primary'
      ? 'bg-(--ui-accent) text-(--ui-text-on-accent, #fff) hover:opacity-90'
      : tone === 'danger'
        ? 'border border-(--ui-danger, #f87171) text-(--ui-danger, #f87171) hover:bg-(--ui-surface-raised)'
        : 'border border-(--ui-border) text-(--ui-text-primary) hover:bg-(--ui-surface-raised)'
  return jsx('button', {
    type: 'button', onClick, disabled,
    className: base + ' ' + style,
    children
  })
}

function StatusPill({ label, value, active }) {
  return jsxs('span', {
    className: 'inline-flex items-center gap-1.5 rounded-md border border-(--ui-border) px-2 py-1',
    children: [
      jsx('span', { className: 'h-1.5 w-1.5 rounded-full ' + (active ? 'bg-(--ui-accent)' : 'bg-(--ui-text-tertiary)') }),
      jsx('span', { children: label + ': ' }),
      jsx('span', { className: 'font-medium text-(--ui-text-primary)', children: value })
    ]
  })
}

function CodeField({ label, value, onCopy }) {
  return jsxs('div', {
    className: 'flex flex-col gap-1.5',
    children: [
      jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-tertiary)', children: label }),
      jsxs('div', {
        className: 'flex items-center gap-2 rounded-md border border-(--ui-border) bg-(--ui-surface-raised) px-2.5 py-1.5',
        children: [
          jsx('code', { className: 'min-w-0 flex-1 truncate font-mono text-sm text-(--ui-accent)', children: value || '—' }),
          jsx('button', {
            type: 'button', onClick: onCopy, disabled: !value, title: 'Salin',
            className: 'shrink-0 rounded border border-(--ui-border) px-1.5 py-0.5 text-[0.6875rem] text-(--ui-text-secondary) hover:text-(--ui-text-primary) disabled:opacity-40',
            children: 'Salin'
          })
        ]
      })
    ]
  })
}

function Panel() {
  const [status, setStatus] = useState(null)
  const [info, setInfo] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [confirmUnpair, setConfirmUnpair] = useState(false)

  const run = useCallback(async (label, fn) => {
    setBusy(label); setError('')
    try { return await fn() }
    catch (e) { setError(String((e && e.message) || e)); return null }
    finally { setBusy('') }
  }, [])

  const refresh = useCallback(() => run('status', async () => {
    const [s, p] = await Promise.all([api('status'), api('pair').catch(() => null)])
    setStatus(s)
    setInfo(p && p.success ? p : null)
    setConfirmUnpair(false)
  }), [run])

  useEffect(() => { refresh() }, [refresh])

  const onStart = () => run('start', async () => {
    const result = await api('start', { method: 'POST', body: {}, timeoutMs: 30000 })
    if (!result.success) throw new Error(result.error || 'Gagal menjalankan bridge')
    await refresh()
  })

  const onStop = () => run('stop', async () => {
    const result = await api('stop', { method: 'POST', body: {}, timeoutMs: 15000 })
    if (!result.success) throw new Error(result.error || 'Gagal menghentikan bridge')
    await refresh()
  })

  const onToggleAutostart = () => run('autostart', async () => {
    const nextEnabled = !(status && status.autostartInstalled)
    const result = await api('autostart', { method: 'POST', body: { enabled: nextEnabled }, timeoutMs: 25000 })
    if (!result.success) throw new Error(result.error || 'Gagal mengubah auto-start')
    await refresh()
  })

  const onUnpair = () => {
    if (!confirmUnpair) { setConfirmUnpair(true); return }
    run('unpair', async () => {
      const result = await api('unpair', { method: 'POST', body: {}, timeoutMs: 15000 })
      if (!result.success) throw new Error(result.error || 'Gagal memutus pairing')
      setConfirmUnpair(false)
      await refresh()
    })
  }

  const copy = (value) => {
    if (!value) return
    try { navigator.clipboard.writeText(value) } catch (e) { /* clipboard unavailable */ }
  }

  const online = !!(status && status.success && status.bridgeRunning)
  const hermes = !!(status && status.hermesActive)
  const autostart = !!(status && status.autostartInstalled)

  return jsxs('div', {
    className: 'w-full max-w-3xl px-1 py-4 text-sm',
    children: [
      jsxs('div', {
        className: 'rounded-lg border border-(--ui-border) border-t-2 border-t-(--ui-accent) bg-(--ui-surface-raised) px-4 py-4 shadow-sm',
        children: [
          jsx('div', { className: 'text-xs font-medium text-(--ui-accent)', children: 'Hermes Remote' }),
          jsx('div', { className: 'mt-1 text-lg font-semibold text-(--ui-text-primary)', children: 'Pair HP dengan komputer ini' }),
          jsx('div', { className: 'mt-1 text-xs text-(--ui-text-tertiary)', children: 'Scan sekali — kode berlaku permanen sampai pairing diputus.' })
        ]
      }),

      jsxs('div', {
        className: 'mt-4 flex flex-wrap gap-2',
        children: [
          jsx(StatusPill, { label: 'Bridge', value: online ? 'aktif' : 'mati', active: online }),
          jsx(StatusPill, { label: 'Hermes', value: hermes ? 'aktif' : 'tidak aktif', active: hermes }),
          jsx(StatusPill, { label: 'Auto-start', value: autostart ? 'aktif' : 'mati', active: autostart }),
          status && status.hostId
            ? jsx(StatusPill, { label: 'Host', value: String(status.hostId).slice(0, 12), active: false })
            : null
        ]
      }),

      error
        ? jsx('div', { className: 'mt-3 rounded-md border border-(--ui-danger, #f87171) px-3 py-2 text-xs text-(--ui-danger, #f87171)', children: error })
        : null,

      online
        ? jsxs('div', {
            className: 'mt-4 grid grid-cols-1 gap-4 md:grid-cols-[220px_1fr]',
            children: [
              jsxs('div', {
                className: 'flex flex-col gap-2',
                children: [
                  jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-tertiary)', children: 'QR pairing' }),
                  jsxs('div', {
                    className: 'flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-(--ui-border) bg-white p-3',
                    children: info && info.qrDataUrl
                      ? jsx('img', { src: info.qrDataUrl, alt: 'QR pairing Hermes Remote', className: 'h-full w-full object-contain' })
                      : jsx('span', { className: 'text-xs text-neutral-500', children: busy === 'status' ? 'Memuat QR…' : 'QR tidak tersedia' })
                  })
                ]
              }),
              jsxs('div', {
                className: 'flex flex-col gap-3',
                children: [
                  jsx(CodeField, { label: 'Kode Wi-Fi / LAN (8 karakter)', value: info && info.lanCode, onCopy: () => copy(info && info.lanCode) }),
                  jsx(CodeField, { label: 'Kode lintas jaringan (15/18 karakter)', value: info && info.directCode, onCopy: () => copy(info && info.directCode) }),
                  info && info.urls && info.urls.length
                    ? jsxs('div', {
                        className: 'flex flex-col gap-1',
                        children: [
                          jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-tertiary)', children: 'Jalur terdeteksi' }),
                          ...info.urls.map((url) => jsx('div', { key: url, className: 'truncate font-mono text-[0.6875rem] text-(--ui-text-secondary)', title: String(url), children: String(url) }))
                        ]
                      })
                    : null,
                  info && info.warning
                    ? jsx('div', { className: 'text-xs text-(--ui-accent)', children: info.warning })
                    : null
                ]
              })
            ]
          })
        : jsx('p', { className: 'mt-4 text-xs text-(--ui-text-tertiary)', children: 'Jalankan bridge untuk menampilkan QR dan kode pairing.' }),

      jsxs('div', {
        className: 'mt-5 flex flex-wrap gap-2 border-t border-(--ui-border) pt-4',
        children: [
          online ? null : jsx(ActionButton, { tone: 'primary', disabled: busy !== '', onClick: onStart, children: busy === 'start' ? 'Menjalankan…' : 'Jalankan bridge' }),
          jsx(ActionButton, { disabled: busy !== '', onClick: refresh, children: busy === 'status' ? 'Mengecek…' : 'Cek ulang' }),
          jsx(ActionButton, { disabled: busy !== '', onClick: onToggleAutostart, children: busy === 'autostart' ? 'Menyimpan…' : (autostart ? 'Matikan auto-start' : 'Aktifkan auto-start') }),
          online ? jsx(ActionButton, { tone: 'danger', disabled: busy !== '', onClick: onStop, children: busy === 'stop' ? 'Menghentikan…' : 'Stop bridge' }) : null,
          jsx(ActionButton, { tone: 'danger', disabled: busy !== '', onClick: onUnpair, children: confirmUnpair ? (busy === 'unpair' ? 'Memutus…' : 'Yakin putuskan pairing?') : 'Putuskan pairing' })
        ]
      }),

      jsx('p', {
        className: 'mt-3 text-[0.6875rem] leading-relaxed text-(--ui-text-tertiary)',
        children: 'Stop bridge hanya menghentikan proses. Putuskan pairing menghapus kredensial host — semua HP harus scan ulang. Jika auto-start terpasang, bridge aktif lagi saat komputer dinyalakan.'
      })
    ]
  })
}

export default {
  id: 'hermes-remote',
  name: 'Hermes Remote',
  defaultEnabled: true,
  register(ctx) {
    _rest = ctx.rest
    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: '/hermes-remote' }, render: () => jsx(Panel, {}) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, order: 65, data: { path: '/hermes-remote', label: 'Hermes Remote', codicon: 'remote' } }
    ])
  }
}
