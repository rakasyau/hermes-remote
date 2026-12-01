'''hermes-remote — pair a phone with Hermes Desktop in one step.'''
import json
import os
import threading
from pathlib import Path

from . import schemas, tools

TOOLSET = 'remote'


def register(ctx):
    configured = (ctx.get_config('project', default='') or '').strip()
    project = configured or tools._resolve_default_project()
    tools.configure(project)

    def _wrap(name):
        fn = tools.HANDLERS[name]

        def handler(args, **kwargs):
            merged = dict(kwargs)
            merged['project'] = project
            return fn(args or {}, **merged)

        return handler

    for schema in schemas.ALL:
        ctx.register_tool(
            name=schema['name'],
            toolset=TOOLSET,
            schema=schema,
            handler=_wrap(schema['name']),
        )

    ctx.register_cli_command(
        name='remote',
        help='Pair HP dengan Hermes Desktop (QR, kode unik, status bridge)',
        setup_fn=_setup_argparse,
        handler_fn=_cli_handler,
    )
    ctx.register_command(
        name='remote',
        handler=_slash_handler,
        description='Status/pairing HP Hermes Remote',
        args_hint='status|pair|start',
    )

    skills_dir = Path(__file__).parent / 'skills'
    if skills_dir.is_dir():
        for child in sorted(skills_dir.iterdir()):
            skill_md = child / 'SKILL.md'
            if child.is_dir() and skill_md.is_file():
                ctx.register_skill(child.name, skill_md)

    if os.path.isfile(tools._state_path()) and ctx.get_config('autostart', default=True):
        threading.Thread(
            target=lambda: tools.remote_pair_start({}, project=project),
            name='hermes-remote-autostart',
            daemon=True,
        ).start()


# ── `hermes remote …` ───────────────────────────────────────────────────────
def _setup_argparse(subparser):
    subs = subparser.add_subparsers(dest='remote_command')
    subs.add_parser('status', help='Cek status bridge, gateway & auto-start')
    subs.add_parser('pair', help='Mulai bridge otomatis & tampilkan QR + kode pairing')
    subs.add_parser('start', help='Jalankan bridge di background')
    subs.add_parser('stop', help='Hentikan bridge')
    autostart_p = subs.add_parser('autostart', help='Aktifkan/matikan auto-start saat komputer dinyalakan')
    autostart_p.add_argument('state', nargs='?', choices=['on', 'off', 'status'], default='status')
    subs.add_parser('unpair', help='Putuskan pairing & hapus kredensial')
    subparser.set_defaults(func=_cli_handler)


def _format(result):
    data = json.loads(result)
    if not data.get('success'):
        return 'Gagal: ' + str(data.get('error', 'unknown'))
    lines = ['Hermes Remote']
    if 'bridgeRunning' in data:
        lines.append('Bridge   : ' + ('aktif' if data['bridgeRunning'] else 'mati'))
        lines.append('Hermes   : ' + ('aktif' if data.get('hermesActive') else 'tidak aktif'))
        lines.append('Host     : ' + str(data.get('hostId') or '-'))
    if 'autostartInstalled' in data:
        lines.append('Auto-start: ' + ('aktif' if data['autostartInstalled'] else 'mati'))
    if 'lanCode' in data:
        lines.append('Kode LAN : ' + str(data.get('lanCode') or '-'))
        lines.append('Kode jarak jauh: ' + str(data.get('directCode') or '-'))
        for url in data.get('urls') or []:
            lines.append('  jalur: ' + str(url))
        lines.append('QR       : http://127.0.0.1:8765/pair-local')
        if data.get('warning'):
            lines.append('Catatan  : ' + data['warning'])
    if 'started' in data:
        lines.append('Start    : ' + ('dijalankan' if data['started'] else 'sudah aktif'))
    return '\n'.join(lines)


def _cli_handler(args):
    cmd = getattr(args, 'remote_command', None)
    if cmd == 'status':
        print(_format(tools.remote_pair_status({})))
    elif cmd == 'pair':
        raw = tools.remote_pair_info({})
        parsed = json.loads(raw)
        if parsed.get('success'):
            banner = tools.terminal_pair_banner()
            print(banner if banner else _format(raw))
        else:
            print(_format(raw))
    elif cmd == 'start':
        print(_format(tools.remote_pair_start({})))
    elif cmd == 'stop':
        result = json.loads(tools.remote_pair_stop({}))
        print('Bridge dihentikan.' if result.get('stopped') else 'Bridge tidak sedang aktif.')
    elif cmd == 'autostart':
        state = getattr(args, 'state', 'status')
        if state == 'status':
            print(_format(tools.remote_pair_status({})))
        else:
            enabled = state == 'on'
            result = json.loads(tools.remote_pair_autostart({'enabled': enabled}))
            if not result.get('success'):
                print('Gagal: ' + str(result.get('error', 'unknown')))
            else:
                print('Auto-start ' + ('diaktifkan.' if result.get('autostartInstalled') else 'dimatikan.'))
    elif cmd == 'unpair':
        result = json.loads(tools.remote_pair_unpair({}))
        print('Pairing diputus. Kredensial dihapus: ' + ('ya' if result.get('credentialsRemoved') else 'tidak ada'))
        print(result.get('note', ''))
    else:
        print('hermes remote <command>\n\n'
              '  status         cek bridge, gateway Hermes & auto-start\n'
              '  pair           mulai bridge & tampilkan QR + kode pairing\n'
              '  start          jalankan bridge di background\n'
              '  stop           hentikan bridge\n'
              '  autostart on   aktifkan auto-start saat komputer menyala\n'
              '  autostart off  matikan auto-start\n'
              '  unpair         putuskan pairing & hapus kredensial\n')
    return None


def _slash_handler(raw_args='', **kwargs):
    cmd = (raw_args or '').strip().lower() or 'status'
    if cmd in ('pair', 'qr', 'code'):
        return _format(tools.remote_pair_info({}))
    if cmd in ('start', 'run'):
        return _format(tools.remote_pair_start({}))
    if cmd in ('stop', 'mati'):
        result = json.loads(tools.remote_pair_stop({}))
        return 'Bridge dihentikan.' if result.get('stopped') else 'Bridge tidak sedang aktif.'
    if cmd in ('autostart', 'autostart status'):
        return _format(tools.remote_pair_status({}))
    if cmd in ('autostart on', 'autostart aktif'):
        result = json.loads(tools.remote_pair_autostart({'enabled': True}))
        return 'Auto-start diaktifkan.' if result.get('success') else ('Gagal: ' + str(result.get('error', 'unknown')))
    if cmd in ('autostart off', 'autostart mati'):
        result = json.loads(tools.remote_pair_autostart({'enabled': False}))
        return 'Auto-start dimatikan.' if result.get('success') else ('Gagal: ' + str(result.get('error', 'unknown')))
    if cmd in ('unpair', 'putus', 'reset'):
        result = json.loads(tools.remote_pair_unpair({}))
        return ('Pairing diputus. Kredensial dihapus: '
                + ('ya' if result.get('credentialsRemoved') else 'tidak ada'))
    if cmd in ('status', 'cek', ''):
        return _format(tools.remote_pair_status({}))
    return 'Gunakan /remote status, /remote pair, /remote autostart on|off, atau /remote start'
