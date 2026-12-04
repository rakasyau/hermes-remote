// hermes-remote — sidebar page for pairing a phone with this Hermes Desktop.
// Uncompiled ESM: jsx() from react/jsx-runtime only; imports limited to
// @hermes/plugin-sdk + react. Everything goes through ctx.rest -> plugin_api.py.
import { host, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { useCallback, useEffect, useState } from 'react'

let _rest = () => { throw new Error('hermes-remote: backend not registered') }
const api = (path, opts) => _rest(path, opts)

function ActionButton({ children, onClick, disabled, tone = 'ghost', type = 'button' }) {
  const base = 'rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50'
  const style =
    tone === 'primary'
      ? 'bg-(--ui-accent) text-(--ui-text-on-accent, #fff) hover:opacity-90'
      : tone === 'danger'
        ? 'border border-(--ui-danger, #f87171) text-(--ui-danger, #f87171) hover:bg-(--ui-surface-raised)'
        : 'border border-(--ui-border) text-(--ui-text-primary) hover:bg-(--ui-surface-raised)'
  return jsx('button', {
    type, onClick, disabled,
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
            type: 'button', onClick: onCopy, disabled: !value, title: 'Copy',
            className: 'shrink-0 rounded border border-(--ui-border) px-1.5 py-0.5 text-[0.6875rem] text-(--ui-text-secondary) hover:text-(--ui-text-primary) disabled:opacity-40',
            children: 'Copy'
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
  const [relayUrl, setRelayUrl] = useState('')

  const run = useCallback(async (label, fn) => {
    setBusy(label); setError('')
    try { return await fn() }
    catch (e) { setError(String((e && e.message) || e)); return null }
    finally { setBusy('') }
  }, [])

  const load = useCallback(async () => {
    const [s, p] = await Promise.all([api('status'), api('pair').catch(() => null)])
    setStatus(s)
    setInfo(p && p.success ? p : null)
    setConfirmUnpair(false)
    setRelayUrl(s.relayUrl || '')
  }, [])
  const refresh = useCallback(() => run('status', load), [run, load])

  useEffect(() => { refresh() }, [refresh])

  const onStart = () => run('start', async () => {
    const result = await api('start', { method: 'POST', body: {}, timeoutMs: 30000 })
    if (!result.success) throw new Error(result.error || 'Failed to start bridge')
    await load()
  })

  const onStop = () => run('stop', async () => {
    const result = await api('stop', { method: 'POST', body: {}, timeoutMs: 15000 })
    if (!result.success) throw new Error(result.error || 'Failed to stop bridge')
    await load()
  })

  const onToggleAutostart = () => run('autostart', async () => {
    const nextEnabled = !(status && status.autostartInstalled)
    const result = await api('autostart', { method: 'POST', body: { enabled: nextEnabled }, timeoutMs: 25000 })
    if (!result.success) throw new Error(result.error || 'Failed to update auto-start')
    await load()
  })

  const onUnpair = () => {
    if (!confirmUnpair) { setConfirmUnpair(true); return }
    run('unpair', async () => {
      const result = await api('unpair', { method: 'POST', body: {}, timeoutMs: 15000 })
      if (!result.success) throw new Error(result.error || 'Failed to revoke pairing')
      setConfirmUnpair(false)
      await load()
    })
  }

  const copy = (value) => {
    if (!value) return
    try { navigator.clipboard.writeText(value) } catch (e) { /* clipboard unavailable */ }
  }

  const online = !!(status && status.success && status.bridgeRunning)
  const hermes = !!(status && status.hermesActive)
  const autostart = !!(status && status.autostartInstalled)
  const configuredRelay = status?.relayUrl || ''
  const relayConnected = !!status?.relayConnected
  const setRelay = (value) => run('relay', async () => {
    const result = await api('relay', { method: 'POST', body: { value }, timeoutMs: 35000 })
    if (!result.success) throw new Error(result.error || 'Failed to update the relay')
    await load()
  })

  return jsxs('div', {
    className: 'w-full max-w-3xl px-1 py-4 text-sm',
    children: [
      jsxs('div', {
        className: 'rounded-lg border border-(--ui-border) border-t-2 border-t-(--ui-accent) bg-(--ui-surface-raised) px-4 py-4 shadow-sm',
        children: [
          jsx('div', { className: 'text-xs font-medium text-(--ui-accent)', children: 'Hermes Remote' }),
          jsx('div', { className: 'mt-1 text-lg font-semibold text-(--ui-text-primary)', children: 'Pair your phone with this computer' }),
          jsx('div', { className: 'mt-1 text-xs text-(--ui-text-tertiary)', children: 'Scan once — credentials stay valid permanently until you unpair.' })
        ]
      }),

      jsxs('div', {
        className: 'mt-4 flex flex-wrap gap-2',
        children: [
          jsx(StatusPill, { label: 'Bridge', value: online ? 'running' : 'stopped', active: online }),
          jsx(StatusPill, { label: 'Hermes', value: hermes ? 'online' : 'offline', active: hermes }),
          jsx(StatusPill, { label: 'Auto-start', value: autostart ? 'enabled' : 'disabled', active: autostart }),
          status && status.hostId
            ? jsx(StatusPill, { label: 'Host', value: String(status.hostId).slice(0, 12), active: false })
            : null
        ]
      }),

      error
        ? jsx('div', { role: 'alert', className: 'mt-3 rounded-md border border-(--ui-danger, #f87171) px-3 py-2 text-xs text-(--ui-danger, #f87171)', children: error })
        : null,

      online
        ? jsxs('div', {
            className: 'mt-4 grid grid-cols-1 gap-4 md:grid-cols-[220px_1fr]',
            children: [
              jsxs('div', {
                className: 'flex flex-col gap-2',
                children: [
                  jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-tertiary)', children: 'Pairing QR' }),
                  jsxs('div', {
                    className: 'flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-(--ui-border) bg-white p-3',
                    children: info && info.qrDataUrl
                      ? jsx('img', { src: info.qrDataUrl, alt: 'Hermes Remote pairing QR', className: 'h-full w-full object-contain' })
                      : jsx('span', { className: 'text-xs text-neutral-500', children: busy === 'status' ? 'Loading QR…' : 'QR unavailable' })
                  })
                ]
              }),
              jsxs('div', {
                className: 'flex flex-col gap-3',
                children: [
                  jsx(CodeField, { label: 'Wi-Fi / LAN code (8 chars)', value: info && info.lanCode, onCopy: () => copy(info && info.lanCode) }),
                  jsx(CodeField, { label: 'Cross-network code (15/18 chars)', value: info && info.directCode, onCopy: () => copy(info && info.directCode) }),
                  info?.pairLink
                    ? jsx(CodeField, { label: 'Pairing link', value: info.pairLink, onCopy: () => copy(info.pairLink) })
                    : null,
                  info && info.urls && info.urls.length
                    ? jsxs('div', {
                        className: 'flex flex-col gap-1',
                        children: [
                          jsx('span', { className: 'text-[0.6875rem] text-(--ui-text-tertiary)', children: 'Detected endpoints' }),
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
        : jsx('p', { className: 'mt-4 text-xs text-(--ui-text-tertiary)', children: 'Start the bridge to display the pairing QR code and codes.' }),

      jsxs('form', {
        className: 'mt-5 border-t border-(--ui-border) pt-4',
        'aria-busy': busy === 'relay',
        onSubmit: (event) => {
          event.preventDefault()
          if (relayUrl.trim() && relayUrl.trim() !== configuredRelay && !busy) setRelay(relayUrl.trim())
        },
        children: [
          jsxs('div', {
            className: 'flex flex-wrap items-center gap-2',
            children: [
              jsx('label', { htmlFor: 'hermes-remote-relay-url', className: 'font-medium text-(--ui-text-primary)', children: 'Relay URL' }),
              jsx('span', {
                id: 'hermes-remote-relay-status',
                role: 'status',
                className: 'text-xs text-(--ui-text-secondary)',
                children: !status ? 'Checking…' : !configuredRelay ? 'Off' : relayConnected ? 'Connected' : 'Disconnected'
              })
            ]
          }),
          jsxs('div', {
            className: 'mt-2 flex flex-wrap items-center gap-2',
            children: [
              jsx('input', {
                id: 'hermes-remote-relay-url',
                type: 'url',
                value: relayUrl,
                onChange: (event) => setRelayUrl(event.target.value),
                disabled: busy !== '',
                autoCapitalize: 'none',
                spellCheck: false,
                'aria-describedby': 'hermes-remote-relay-status',
                placeholder: 'https://relay.example.com',
                className: 'min-w-0 flex-1 basis-56 rounded-md border border-(--ui-border) bg-(--ui-surface-raised) px-2.5 py-1.5 text-sm text-(--ui-text-primary) focus-visible:outline-2 focus-visible:outline-(--ui-accent) disabled:opacity-50'
              }),
              jsx(ActionButton, {
                type: 'submit',
                disabled: busy !== '' || !relayUrl.trim() || relayUrl.trim() === configuredRelay,
                children: busy === 'relay' ? 'Saving…' : 'Save relay'
              }),
              configuredRelay
                ? jsx(ActionButton, { disabled: busy !== '', onClick: () => setRelay('off'), children: 'Turn off' })
                : null
            ]
          })
        ]
      }),

      jsxs('div', {
        className: 'mt-5 flex flex-wrap gap-2 border-t border-(--ui-border) pt-4',
        children: [
          online ? null : jsx(ActionButton, { tone: 'primary', disabled: busy !== '', onClick: onStart, children: busy === 'start' ? 'Starting…' : 'Start bridge' }),
          jsx(ActionButton, { disabled: busy !== '', onClick: refresh, children: busy === 'status' ? 'Refreshing…' : 'Refresh' }),
          jsx(ActionButton, { disabled: busy !== '', onClick: onToggleAutostart, children: busy === 'autostart' ? 'Saving…' : (autostart ? 'Disable auto-start' : 'Enable auto-start') }),
          online ? jsx(ActionButton, { tone: 'danger', disabled: busy !== '', onClick: onStop, children: busy === 'stop' ? 'Stopping…' : 'Stop bridge' }) : null,
          jsx(ActionButton, { tone: 'danger', disabled: busy !== '', onClick: onUnpair, children: confirmUnpair ? (busy === 'unpair' ? 'Revoking…' : 'Confirm unpair?') : 'Unpair all phones' })
        ]
      }),

      jsx('p', {
        className: 'mt-3 text-[0.6875rem] leading-relaxed text-(--ui-text-tertiary)',
        children: 'Stop bridge stops the local process only. Unpair all phones deletes host credentials so every paired phone must scan again. When auto-start is enabled, the bridge launches automatically on login.'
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
