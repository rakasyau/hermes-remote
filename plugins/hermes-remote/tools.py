'''Stateless handlers shared by the agent tools and the Desktop backend.

No relative imports here: selftest.py imports this module directly.
Every handler returns a JSON string and never raises.
'''
import glob
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
from urllib.parse import urlencode

BRIDGE_PORT = 8765
ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
HERE = os.path.dirname(os.path.abspath(__file__))


def _resolve_default_project():
    from_env = (os.environ.get('HERMES_REMOTE_PROJECT') or '').strip()
    if from_env:
        return os.path.abspath(os.path.expanduser(from_env))

    marker = os.path.join(HERE, '.project-path')
    if os.path.isfile(marker):
        try:
            with open(marker, encoding='utf-8') as fh:
                saved = fh.read().strip()
            if saved:
                return os.path.abspath(os.path.expanduser(saved))
        except Exception:
            pass

    repo_mobile = os.path.abspath(os.path.join(HERE, '..', '..', 'apps', 'mobile'))
    if os.path.isdir(repo_mobile):
        return repo_mobile

    return ''


PROJECT = _resolve_default_project()
RELAY_URL = ''
DEFAULT_RELAY_URL = 'https://hermes-remote-relay.rakasyauqiferdian.workers.dev'


def configure(project=None, relay_url=None):
    global PROJECT, RELAY_URL
    text = (str(project) if project is not None else '').strip()
    if text:
        PROJECT = os.path.abspath(os.path.expanduser(text))
    if relay_url is not None:
        RELAY_URL = str(relay_url).strip()


def _bridge_env():
    env = dict(os.environ)
    env['HERMES_HOME'] = _hermes_home()
    if RELAY_URL and not env.get('HERMES_RELAY_URL', '').strip():
        env['HERMES_RELAY_URL'] = RELAY_URL
    return env


def _hermes_home():
    from_env = (os.environ.get('HERMES_HOME') or '').strip()
    if from_env:
        return from_env
    if os.name == 'nt':
        win_local = os.path.join(
            os.environ.get('LOCALAPPDATA') or os.path.join(os.path.expanduser('~'), 'AppData', 'Local'),
            'hermes',
        )
        if os.path.isdir(win_local):
            return win_local
    return os.path.join(os.path.expanduser('~'), '.hermes')


def _state_path():
    return os.path.join(_hermes_home(), 'remote-bridge.json')


def _backup_state_path():
    return os.path.join(_hermes_home(), 'remote-bridge.backup.json')


def _stop_marker_path():
    return os.path.join(_hermes_home(), 'remote-bridge.stop')


def _supervisor_pid_path():
    return os.path.join(_hermes_home(), 'remote-bridge-supervisor.pid')


def _resolve_node():
    found = shutil.which('node')
    if found and os.path.isfile(found):
        return found
    home_tools = os.path.join(_hermes_home(), 'tools')
    if os.name == 'nt':
        for candidate in (
            r'C:\Program Files\nodejs\node.exe',
            os.path.join(os.environ.get('ProgramFiles(x86)', ''), 'nodejs', 'node.exe'),
        ):
            if candidate and os.path.isfile(candidate):
                return candidate
        for candidate in sorted(glob.glob(os.path.join(home_tools, 'node-*', 'node.exe')), reverse=True):
            if os.path.isfile(candidate):
                return candidate
    else:
        for candidate in sorted(glob.glob(os.path.join(home_tools, 'node-*', 'bin', 'node')), reverse=True):
            if os.path.isfile(candidate):
                return candidate
        for candidate in (
            '/opt/homebrew/bin/node',
            '/usr/local/bin/node',
            '/usr/bin/node',
            *sorted(glob.glob(os.path.expanduser('~/.nvm/versions/node/*/bin/node')), reverse=True),
        ):
            if os.path.isfile(candidate):
                return candidate
    return 'node'


def _resolve_bridge_script(project=None):
    """Return (script_path, workdir, node_flags) preferring standalone bundled bridge when no project dir exists."""
    candidate_dir = (str(project or '') or PROJECT or '').strip()
    if candidate_dir and os.path.isdir(candidate_dir):
        ts_script = os.path.join(candidate_dir, 'scripts', 'lan-bridge.mts')
        if os.path.isfile(ts_script):
            return ts_script, candidate_dir, ['--no-warnings', '--experimental-strip-types']

    bundled = os.path.join(HERE, 'bridge', 'lan-bridge.mjs')
    if os.path.isfile(bundled):
        return bundled, os.path.dirname(bundled), ['--no-warnings']

    fallback_ts = os.path.abspath(os.path.join(HERE, '..', '..', 'apps', 'mobile', 'scripts', 'lan-bridge.mts'))
    if os.path.isfile(fallback_ts):
        return fallback_ts, os.path.dirname(os.path.dirname(fallback_ts)), ['--no-warnings', '--experimental-strip-types']

    return bundled, os.path.dirname(bundled), ['--no-warnings']


def _autostart_installed():
    if os.name == 'nt':
        app_data = os.environ.get('APPDATA') or os.path.join(os.path.expanduser('~'), 'AppData', 'Roaming')
        return os.path.isfile(
            os.path.join(app_data, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Hermes_Remote_Bridge.vbs')
        )
    if sys.platform == 'darwin':
        return os.path.isfile(os.path.expanduser('~/Library/LaunchAgents/dev.hermes.remote.bridge.plist'))
    return os.path.isfile(os.path.expanduser('~/.config/systemd/user/hermes-remote-bridge.service'))


def _detect_local_ip():
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(('10.255.255.255', 1))
        ip = sock.getsockname()[0]
        sock.close()
        if ip and not ip.startswith('127.'):
            return ip
    except Exception:
        pass
    return ''


def _load_state():
    try:
        with open(_state_path(), encoding='utf-8') as fh:
            return json.load(fh)
    except Exception:
        return {}


def _b32(data):
    bits, buffer, out = 0, 0, ''
    for byte in data:
        buffer = (buffer << 8) | (byte & 0xFF)
        bits += 8
        while bits >= 5:
            bits -= 5
            out += ALPHABET[(buffer >> bits) & 31]
    if bits:
        out += ALPHABET[(buffer << (5 - bits)) & 31]
    return out


def _group(code, size):
    return '-'.join(code[i:i + size] for i in range(0, len(code), size))


def _secret_bytes(secret):
    '''Decode the Crockford-base32 pair secret back into 5 raw bytes.'''
    cleaned = re.sub(r'[\s-]+', '', str(secret or '')).upper().replace('O', '0')
    cleaned = cleaned.replace('I', '1').replace('L', '1')
    buffer, bits, out = 0, 0, []
    for ch in cleaned:
        idx = ALPHABET.find(ch)
        if idx < 0:
            continue
        buffer = (buffer << 5) | idx
        bits += 5
        if bits >= 8:
            bits -= 8
            out.append((buffer >> bits) & 0xFF)
    return bytes(out[:5])


def _lan_code(secret):
    raw = _secret_bytes(secret)
    return _group(_b32(raw), 4) if len(raw) == 5 else ''


def _direct_code(ip, port, secret):
    raw = _secret_bytes(secret)
    if len(raw) != 5 or not ip:
        return ''
    octets = []
    for part in str(ip).split('.'):
        try:
            value = int(part)
        except ValueError:
            return ''
        if value < 0 or value > 255:
            return ''
        octets.append(value)
    if len(octets) != 4:
        return ''
    if int(port) == BRIDGE_PORT:
        return _group(_b32(bytes(octets) + raw), 5)
    port_bytes = bytes([(int(port) >> 8) & 0xFF, int(port) & 0xFF])
    return _group(_b32(bytes(octets) + port_bytes + raw), 6)


def _http_json(path, timeout=4.0, token=None):
    url = 'http://127.0.0.1:%d%s' % (BRIDGE_PORT, path)
    headers = {'Authorization': 'Bearer ' + token} if token else {}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout) as res:
            return json.loads(res.read().decode('utf-8', 'replace'))
    except Exception:
        return None


def _settled_health():
    health = _http_json('/health')
    if not health or health.get('hermesActive') or not health.get('hermesChecking'):
        return health
    for _ in range(15):
        time.sleep(0.4)
        nxt = _http_json('/health')
        if not nxt:
            break
        health = nxt
        if health.get('hermesActive') or not health.get('hermesChecking'):
            break
    return health


def _relay_details(state, health):
    configured = '' if state.get('relayDisabled') is True else (
        state.get('relayUrl') or os.environ.get('HERMES_RELAY_URL', '').strip() or RELAY_URL
        or os.environ.get('HERMES_DEFAULT_RELAY_URL', '').strip() or DEFAULT_RELAY_URL
    )
    return {
        'relayUrl': (health.get('relayUrl') if 'relayUrl' in health else configured) or '',
        'relayConnected': bool(health.get('relayConnected')),
    }


def _pair_details():
    state = _load_state()
    health = _settled_health() or {}
    secret = state.get('pairSecret', '')
    lan = _lan_code(secret)
    direct = ''
    endpoints = _http_json('/api/auth/endpoints', token=state['token']) if state.get('token') else None
    urls = (endpoints or {}).get('urls') or health.get('urls') or []
    for url in urls:
        match = re.match(r'^https?://([^:/]+):(\d+)', str(url))
        if match and not match.group(1).startswith('127.'):
            direct = _direct_code(match.group(1), int(match.group(2)), secret)
            if direct:
                break
    if not direct:
        detected_ip = _detect_local_ip()
        if detected_ip:
            direct = _direct_code(detected_ip, BRIDGE_PORT, secret)
    return {
        'hostId': state.get('hostId', health.get('hostId', '')),
        'lanCode': lan,
        'directCode': direct,
        'urls': urls,
        'hermesActive': bool(health.get('hermesActive', False)),
        'autostartInstalled': _autostart_installed(),
        **_relay_details(state, {**health, **(endpoints or {})}),
    }


def local_pair_link(info):
    """Build a bearer pairing link for local display only."""
    state = _load_state()
    if not state.get('token') or not state.get('hostId'):
        return ''
    urls = info.get('urls') or ['http://127.0.0.1:%d' % BRIDGE_PORT]
    params = {
        'urls': ','.join(urls), 'url': urls[0], 'token': state['token'],
        'name': socket.gethostname(), 'hostId': state['hostId'], 'auth': 'bearer',
    }
    relay_url = _relay_details(state, info)['relayUrl']
    if relay_url:
        params['relay'] = relay_url
    return 'hermesremote://pair?' + urlencode(params)


def _ok(**kwargs):
    return json.dumps({'success': True, **kwargs}, ensure_ascii=False)


def remote_pair_status(args=None, **kwargs):
    try:
        health = _settled_health()
        state = _load_state()
        script_path, _workdir, _flags = _resolve_bridge_script(kwargs.get('project'))
        return _ok(
            bridgeRunning=bool(health and health.get('service') == 'hermes-remote-bridge'),
            hermesActive=bool(health and health.get('hermesActive')),
            hostId=state.get('hostId', ''),
            port=BRIDGE_PORT,
            project=PROJECT,
            bridgeScript=script_path,
            bundledBridge=script_path.endswith('.mjs'),
            autostartInstalled=_autostart_installed(),
            **_relay_details(state, health or {}),
        )
    except Exception as exc:
        return json.dumps({'success': False, 'error': str(exc)}, ensure_ascii=False)


def remote_pair_info(args=None, **kwargs):
    try:
        health = _http_json('/health')
        auto_start = True if not isinstance(args, dict) else bool(args.get('autoStart', True))
        if not health and auto_start:
            started = json.loads(remote_pair_start({}, **kwargs))
            if started.get('success'):
                started['warning'] = '' if started.get('hermesActive') else 'Local Hermes gateway is not running on this host'
                return json.dumps(started, ensure_ascii=False)
            health = _http_json('/health')
        if not health:
            return json.dumps({
                'success': False,
                'error': 'Bridge is not running. Run `hermes remote start` or open the Hermes Remote panel in Desktop.',
            }, ensure_ascii=False)
        info = _pair_details()
        info['warning'] = '' if info['hermesActive'] else 'Local Hermes gateway is not running on this host'
        return _ok(**info)
    except Exception as exc:
        return json.dumps({'success': False, 'error': str(exc)}, ensure_ascii=False)


def remote_pair_start(args=None, **kwargs):
    try:
        status = json.loads(remote_pair_status({}, **kwargs))
        if status.get('bridgeRunning'):
            details = _pair_details()
            details.update({'started': False, 'alreadyRunning': True})
            return _ok(**details)
        script_path, workdir, flags = _resolve_bridge_script(kwargs.get('project'))
        if not os.path.isfile(script_path):
            return json.dumps({
                'success': False,
                'error': 'Bridge script not found: %s' % script_path,
            }, ensure_ascii=False)
        try:
            if os.path.isfile(_stop_marker_path()):
                os.remove(_stop_marker_path())
        except Exception:
            pass
        env = _bridge_env()
        raw_flags = (
            getattr(subprocess, 'DETACHED_PROCESS', 0)
            | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
            | getattr(subprocess, 'CREATE_NO_WINDOW', 0)
        )
        command = [_resolve_node(), *flags, script_path, '--supervised', '--port', str(BRIDGE_PORT)]
        try:
            subprocess.Popen(
                command, cwd=workdir, env=env,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=raw_flags if os.name == 'nt' else 0,
                start_new_session=os.name != 'nt',
            )
        except FileNotFoundError:
            return json.dumps({
                'success': False,
                'error': 'Node.js >= 20 was not found in PATH. Install Node.js and run `hermes remote pair` again.',
            }, ensure_ascii=False)
        for _ in range(20):
            health = _http_json('/health', timeout=1.0)
            if health and health.get('service') == 'hermes-remote-bridge':
                details = _pair_details()
                details.update({'started': True, 'alreadyRunning': False})
                return _ok(**details)
            time.sleep(0.5)
        return json.dumps({
            'success': False,
            'error': 'Bridge did not respond within 10 seconds after starting.',
        }, ensure_ascii=False)
    except Exception as exc:
        return json.dumps({'success': False, 'error': str(exc)}, ensure_ascii=False)



def _listening_pids(port):
    """Return PIDs listening on a loopback/all-interface TCP port."""
    pids = []
    try:
        if os.name == 'nt':
            out = subprocess.run(['netstat', '-ano', '-p', 'tcp'], capture_output=True,
                                 text=True, timeout=6).stdout
            for line in out.splitlines():
                if (':%d' % port) in line and 'LISTENING' in line.upper():
                    tail = line.strip().split()
                    if tail and tail[-1].isdigit():
                        pids.append(int(tail[-1]))
        else:
            out = subprocess.run(['lsof', '-ti', 'tcp:%d' % port], capture_output=True,
                                 text=True, timeout=6).stdout
            pids = [int(p) for p in out.split() if p.strip().isdigit()]
    except Exception:
        pass
    return sorted(set(p for p in pids if p != os.getpid()))


def remote_pair_stop(args=None, **kwargs):
    """Stop the supervised bridge and any worker listening on the local port."""
    try:
        try:
            os.makedirs(os.path.dirname(_stop_marker_path()), exist_ok=True)
            with open(_stop_marker_path(), 'w', encoding='utf-8') as fh:
                fh.write('stop\n')
        except Exception:
            pass
        sup_pid = None
        try:
            with open(_supervisor_pid_path(), encoding='utf-8') as fh:
                sup_pid = int(fh.read().strip())
        except Exception:
            sup_pid = None
        pids = _listening_pids(BRIDGE_PORT)
        if sup_pid and sup_pid != os.getpid() and sup_pid not in pids:
            pids.append(sup_pid)
        for pid in pids:
            try:
                if os.name == 'nt':
                    subprocess.run(['taskkill', '/PID', str(pid), '/F', '/T'],
                                   capture_output=True, timeout=8)
                else:
                    os.kill(pid, 15)
            except Exception:
                pass
        return _ok(stopped=bool(pids), pids=pids)
    except Exception as exc:
        return json.dumps({'success': False, 'error': str(exc)}, ensure_ascii=False)


def remote_pair_autostart(args=None, **kwargs):
    """Enable or disable OS login auto-start for the supervised host bridge."""
    try:
        enabled = True if not isinstance(args, dict) else bool(args.get('enabled', True))
        script_path, workdir, flags = _resolve_bridge_script(kwargs.get('project'))
        if not os.path.isfile(script_path):
            return json.dumps({
                'success': False,
                'error': 'Bridge script not found: %s' % script_path,
            }, ensure_ascii=False)
        env = _bridge_env()
        flag = '--install-startup' if enabled else '--uninstall-startup'
        try:
            proc = subprocess.run(
                [_resolve_node(), *flags, script_path, flag, '--port', str(BRIDGE_PORT)],
                cwd=workdir,
                env=env,
                capture_output=True,
                text=True,
                encoding='utf-8',
                errors='replace',
                timeout=25,
            )
        except FileNotFoundError:
            return json.dumps({
                'success': False,
                'error': 'Node.js >= 20 was not found in PATH.',
            }, ensure_ascii=False)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or '').strip() or ('exit code %d' % proc.returncode)
            return json.dumps({'success': False, 'error': err}, ensure_ascii=False)
        return _ok(
            enabled=enabled,
            autostartInstalled=_autostart_installed(),
            output=(proc.stdout or '').strip(),
        )
    except Exception as exc:
        return json.dumps({'success': False, 'error': str(exc)}, ensure_ascii=False)


def _run_relay_command(flags, project=None):
    script_path, workdir, node_flags = _resolve_bridge_script(project)
    proc = subprocess.run(
        [_resolve_node(), *node_flags, script_path, '--print-pair', *flags],
        cwd=workdir,
        env=_bridge_env(),
        capture_output=True,
        text=True,
        encoding='utf-8',
        errors='replace',
        timeout=8,
    )
    if proc.returncode:
        raise RuntimeError('Bridge could not update the relay settings. Use an HTTP, HTTPS, WS, or WSS URL without credentials.')
    try:
        return json.loads(proc.stdout)
    except ValueError:
        raise RuntimeError('The installed bridge needs an update to support relay settings.') from None


def _wait_for_bridge_stop():
    for _ in range(12):
        try:
            with socket.create_connection(('127.0.0.1', BRIDGE_PORT), timeout=0.4):
                pass
        except OSError:
            return True
        time.sleep(0.25)
    return False


def remote_pair_relay(args=None, **kwargs):
    """Inspect, enable, or disable the outbound relay."""
    try:
        value = (args or {}).get('value', 'status')
        if not isinstance(value, str) or not value.strip():
            return json.dumps({'success': False, 'error': 'Provide a relay URL, off, or status.'})
        value = value.strip()
        health = _http_json('/health', timeout=1.0) or {}
        if value.lower() == 'status':
            return _ok(**_relay_details(_load_state(), health))
        project = kwargs.get('project')
        flags = ['--clear-relay-url'] if value.lower() == 'off' else ['--relay-url', value]
        configured = _run_relay_command(['--configure-relay', *flags], project)
        if health.get('service') == 'hermes-remote-bridge' and (
            (health.get('relayUrl') or '') != (configured.get('relayUrl') or '')
        ):
            remote_pair_stop({})
            if not _wait_for_bridge_stop():
                return json.dumps({'success': False, 'error': 'Relay settings were saved, but the bridge could not be restarted.'})
            started = json.loads(remote_pair_start({}, **kwargs))
            if not started.get('success'):
                return json.dumps(started, ensure_ascii=False)
            return _ok(relayUrl=started.get('relayUrl', ''), relayConnected=bool(started.get('relayConnected')))
        return _ok(relayUrl=configured.get('relayUrl') or '', relayConnected=bool(health.get('relayConnected')))
    except Exception as exc:
        return json.dumps({'success': False, 'error': str(exc)}, ensure_ascii=False)


def remote_pair_unpair(args=None, **kwargs):
    """Stop the bridge and delete its credentials so paired phones lose access."""
    try:
        stopped = json.loads(remote_pair_stop({}))
        if not _wait_for_bridge_stop():
            return json.dumps({'success': False, 'error': 'Could not stop the bridge to revoke pairing.'})
        state = _load_state()
        relay_revoked = False
        if state.get('relayUrl') and state.get('relayHostSecret'):
            try:
                relay_revoked = bool(_run_relay_command(['--revoke-relay-host'], kwargs.get('project')).get('revoked'))
            except (OSError, RuntimeError, subprocess.SubprocessError):
                pass
        removed = False
        for candidate in (_state_path(), _backup_state_path()):
            if os.path.isfile(candidate):
                os.remove(candidate)
                removed = True
        return _ok(
            stopped=bool(stopped.get('stopped')),
            credentialsRemoved=removed,
            relayRevoked=relay_revoked,
            note='Paired phones will need to pair again. Run `hermes remote autostart off` if you also want to disable login auto-start.',
        )
    except Exception as exc:
        return json.dumps({'success': False, 'error': str(exc)}, ensure_ascii=False)


HANDLERS = {
    'remote_pair_status': remote_pair_status,
    'remote_pair_info': remote_pair_info,
    'remote_pair_start': remote_pair_start,
    'remote_pair_stop': remote_pair_stop,
    'remote_pair_autostart': remote_pair_autostart,
    'remote_pair_relay': remote_pair_relay,
    'remote_pair_unpair': remote_pair_unpair,
}


def terminal_pair_banner():
    '''Return ASCII QR and pairing banner from the bridge CLI if available.'''
    try:
        script_path, workdir, flags = _resolve_bridge_script()
        if not os.path.isfile(script_path):
            return ''
        env = _bridge_env()
        proc = subprocess.run(
            [_resolve_node(), *flags, script_path, '--print-pair', '--port', str(BRIDGE_PORT)],
            cwd=workdir,
            env=env,
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=10,
        )
        return (proc.stdout or '').strip() if proc.returncode == 0 else ''
    except Exception:
        return ''


def qr_svg():
    '''Fetch the bridge's loopback-only QR page and return just its SVG.'''
    try:
        with urllib.request.urlopen('http://127.0.0.1:%d/pair-local' % BRIDGE_PORT, timeout=3) as res:
            html = res.read().decode('utf-8', 'replace')
        match = re.search(r'<svg[\s\S]*?</svg>', html)
        return match.group(0) if match else ''
    except Exception:
        return ''
