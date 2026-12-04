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
    tools.configure(project, ctx.get_config('relay_url', default='') or '')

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
        help='Pair a phone with Hermes Desktop (QR code, pairing codes, bridge & auto-start)',
        setup_fn=_setup_argparse,
        handler_fn=_cli_handler,
    )
    ctx.register_command(
        name='remote',
        handler=_slash_handler,
        description='Hermes Remote phone pairing & bridge status',
        args_hint='status|pair|start|stop|autostart|relay|unpair',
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
    subs.add_parser('status', help='Check bridge, Hermes gateway, and auto-start status')
    subs.add_parser('pair', help='Start bridge automatically and print QR + pairing codes')
    subs.add_parser('start', help='Start the supervised bridge in the background')
    subs.add_parser('stop', help='Stop the running bridge')
    autostart_p = subs.add_parser('autostart', help='Enable or disable OS login auto-start')
    autostart_p.add_argument('state', nargs='?', choices=['on', 'off', 'status'], default='status')
    relay_p = subs.add_parser('relay', help='Set a relay URL, turn it off, or check its status')
    relay_p.add_argument('value', nargs='?', default='status', metavar='url|off|status')
    subs.add_parser('unpair', help='Revoke pairing and delete host credentials')
    subparser.set_defaults(func=_cli_handler)


def _format(result):
    data = json.loads(result)
    if not data.get('success'):
        return 'Error: ' + str(data.get('error', 'unknown'))
    lines = ['Hermes Remote']
    if 'bridgeRunning' in data:
        lines.append('Bridge    : ' + ('running' if data['bridgeRunning'] else 'stopped'))
        lines.append('Hermes    : ' + ('online' if data.get('hermesActive') else 'offline'))
        lines.append('Host      : ' + str(data.get('hostId') or '-'))
    if 'autostartInstalled' in data:
        lines.append('Auto-start: ' + ('enabled' if data['autostartInstalled'] else 'disabled'))
    if 'relayUrl' in data:
        url = data['relayUrl']
        status = 'connected' if data.get('relayConnected') else 'disconnected'
        lines.append('Relay     : ' + (f'{url} ({status})' if url else 'off'))
    if 'lanCode' in data:
        lines.append('LAN code  : ' + str(data.get('lanCode') or '-'))
        lines.append('Direct    : ' + str(data.get('directCode') or '-'))
        for url in data.get('urls') or []:
            lines.append('  endpoint: ' + str(url))
        lines.append('QR        : http://127.0.0.1:8765/pair-local')
        if data.get('warning'):
            lines.append('Note      : ' + data['warning'])
    if 'started' in data:
        lines.append('Start     : ' + ('started' if data['started'] else 'already running'))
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
            if banner:
                print(banner)
            else:
                print(_format(raw))
                link = tools.local_pair_link(parsed)
                if link:
                    print('Pairing link: ' + link)
        else:
            print(_format(raw))
    elif cmd == 'start':
        print(_format(tools.remote_pair_start({})))
    elif cmd == 'stop':
        result = json.loads(tools.remote_pair_stop({}))
        print('Bridge stopped.' if result.get('stopped') else 'Bridge is not running.')
    elif cmd == 'autostart':
        state = getattr(args, 'state', 'status')
        if state == 'status':
            print(_format(tools.remote_pair_status({})))
        else:
            enabled = state == 'on'
            result = json.loads(tools.remote_pair_autostart({'enabled': enabled}))
            if not result.get('success'):
                print('Error: ' + str(result.get('error', 'unknown')))
            else:
                print('Auto-start ' + ('enabled.' if result.get('autostartInstalled') else 'disabled.'))
    elif cmd == 'relay':
        print(_format(tools.remote_pair_relay({'value': getattr(args, 'value', 'status')})))
    elif cmd == 'unpair':
        result = json.loads(tools.remote_pair_unpair({}))
        if result.get('success'):
            print('Pairing revoked. Credentials removed: ' + ('yes' if result.get('credentialsRemoved') else 'none found'))
            print(result.get('note', ''))
        else:
            print('Error: ' + str(result.get('error', 'unknown')))
    else:
        print('hermes remote <command>\n\n'
              '  status         check bridge, Hermes gateway & auto-start status\n'
              '  pair           start bridge & display QR + pairing codes\n'
              '  start          start the supervised bridge in the background\n'
              '  stop           stop the running bridge\n'
              '  autostart on   enable auto-start when your computer boots\n'
              '  autostart off  disable auto-start\n'
              '  relay url|off|status  configure the outbound relay\n'
              '  unpair         revoke pairing and delete host credentials\n')
    return None


def _slash_handler(raw_args='', **kwargs):
    raw = (raw_args or '').strip()
    cmd = raw.lower() or 'status'
    words = raw.split(maxsplit=1)
    if words and words[0].lower() == 'relay':
        return _format(tools.remote_pair_relay({'value': words[1] if len(words) == 2 else 'status'}))
    if cmd in ('pair', 'qr', 'code'):
        return _format(tools.remote_pair_info({}))
    if cmd in ('start', 'run'):
        return _format(tools.remote_pair_start({}))
    if cmd == 'stop':
        result = json.loads(tools.remote_pair_stop({}))
        return 'Bridge stopped.' if result.get('stopped') else 'Bridge is not running.'
    if cmd in ('autostart', 'autostart status'):
        return _format(tools.remote_pair_status({}))
    if cmd == 'autostart on':
        result = json.loads(tools.remote_pair_autostart({'enabled': True}))
        return 'Auto-start enabled.' if result.get('success') else ('Error: ' + str(result.get('error', 'unknown')))
    if cmd == 'autostart off':
        result = json.loads(tools.remote_pair_autostart({'enabled': False}))
        return 'Auto-start disabled.' if result.get('success') else ('Error: ' + str(result.get('error', 'unknown')))
    if cmd in ('unpair', 'reset'):
        result = json.loads(tools.remote_pair_unpair({}))
        if not result.get('success'):
            return 'Error: ' + str(result.get('error', 'unknown'))
        return ('Pairing revoked. Credentials removed: '
                + ('yes' if result.get('credentialsRemoved') else 'none found'))
    if cmd in ('status', 'check', ''):
        return _format(tools.remote_pair_status({}))
    return 'Usage: /remote status, /remote pair, /remote autostart on|off, /remote relay url|off|status, /remote start, /remote stop, or /remote unpair'
