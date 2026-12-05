'''Self-test: no bridge required, only pure pairing helpers + JSON contracts.'''
import argparse
import importlib.util
import json
import os
import re
import sys
import tempfile
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import schemas  # noqa: E402
import tools  # noqa: E402

failures = []


def check(name, cond):
    print(('OK   ' if cond else 'FAIL ') + name)
    if not cond:
        failures.append(name)


secret = 'ABCDEFGH'
check('8-char LAN code', tools._lan_code(secret) == 'AB-CD-EF-GH' or len(tools._lan_code(secret).replace('-', '')) == 8)
code15 = tools._direct_code('100.64.0.42', 8765, secret)
check('15-char direct code', len(code15.replace('-', '')) == 15)
code18 = tools._direct_code('192.168.1.5', 9999, secret)
check('18-char direct code', len(code18.replace('-', '')) == 18)
for name in ('remote_pair_status', 'remote_pair_info'):
    result = json.loads(tools.HANDLERS[name]({'autoStart': False}))
    check(name + ' returns JSON', isinstance(result, dict) and 'success' in result)
for name in ('remote_pair_start', 'remote_pair_stop', 'remote_pair_autostart', 'remote_pair_relay', 'remote_pair_unpair'):
    check(name + ' handler present', callable(tools.HANDLERS[name]))

bundled_bridge = os.path.join(HERE, 'bridge', 'lan-bridge.mjs')
check('bundled bridge script exists', os.path.isfile(bundled_bridge))
script_path, workdir, flags = tools._resolve_bridge_script()
check('bridge resolver finds script', os.path.isfile(script_path) and os.path.isdir(workdir) and isinstance(flags, list))
status_raw = tools.remote_pair_status({})
status_payload = json.loads(status_raw)
check('status includes autostartInstalled bool', isinstance(status_payload.get('autostartInstalled'), bool))
check('status includes relay fields', isinstance(status_payload.get('relayUrl'), str) and isinstance(status_payload.get('relayConnected'), bool))

indonesian_re = re.compile(r'\b(aktif|mati|belum|gagal)\b', re.IGNORECASE)
schema_texts = ' '.join(
    [entry.get('description', '') for entry in schemas.ALL]
    + [
        prop.get('description', '')
        for entry in schemas.ALL
        for prop in entry.get('parameters', {}).get('properties', {}).values()
    ]
)
check('schemas are English-only', not indonesian_re.search(schema_texts))

spec = importlib.util.spec_from_file_location('hermes_remote', os.path.join(HERE, '__init__.py'))
plugin_mod = importlib.util.module_from_spec(spec)
sys.modules['hermes_remote'] = plugin_mod
spec.loader.exec_module(plugin_mod)
formatted_status = plugin_mod._format(status_raw)
check(
    'formatted status is English-only',
    'Bridge' in formatted_status
    and 'Auto-start' in formatted_status
    and not indonesian_re.search(formatted_status),
)

parser = argparse.ArgumentParser()
plugin_mod._setup_argparse(parser)
check('relay CLI parses URL', parser.parse_args(['relay', 'wss://Relay.Example.com']).value == 'wss://Relay.Example.com')
check('relay CLI defaults to status', parser.parse_args(['relay']).value == 'status')
with patch.object(plugin_mod.tools, 'remote_pair_relay', return_value=tools._ok(relayUrl='', relayConnected=False)) as relay_handler:
    slash_result = plugin_mod._slash_handler('relay wss://Relay.Example.com')
    check('slash relay forwards URL', relay_handler.call_args.args == ({'value': 'wss://Relay.Example.com'},))
    check('slash relay status is English', 'Relay' in slash_result and 'off' in slash_result and not indonesian_re.search(slash_result))

with tempfile.TemporaryDirectory(prefix='hermes-relay-selftest-') as home, \
     patch.dict(os.environ, {'HERMES_HOME': home}), \
     patch.object(tools, 'DEFAULT_RELAY_URL', 'https://built-in.example.com'), \
     patch.object(tools, '_http_json', return_value=None) as http_json:
    os.environ.pop('HERMES_RELAY_URL', None)
    os.environ.pop('HERMES_DEFAULT_RELAY_URL', None)
    state = {'hostId': 'selftest-host', 'token': 'selftest-bridge-token', 'pairSecret': 'ABCDEFGH'}
    with open(os.path.join(home, 'remote-bridge.json'), 'w', encoding='utf-8') as fh:
        json.dump(state, fh)

    stopped = json.loads(tools.remote_pair_status({}))
    check('stopped bridge status uses built-in relay', stopped.get('bridgeRunning') is False and stopped.get('relayUrl') == tools.DEFAULT_RELAY_URL)
    check('local pair link uses built-in relay', parse_qs(urlsplit(tools.local_pair_link({})).query).get('relay') == [tools.DEFAULT_RELAY_URL])

    default_relay = 'https://default.example.com'
    os.environ['HERMES_DEFAULT_RELAY_URL'] = ' ' + default_relay + ' '
    check('environment default relay overrides built-in', json.loads(tools.remote_pair_status({})).get('relayUrl') == default_relay)
    with patch.object(tools, 'RELAY_URL', 'https://plugin.example.com'):
        check('plugin relay overrides environment default', json.loads(tools.remote_pair_status({})).get('relayUrl') == tools.RELAY_URL)
        os.environ['HERMES_RELAY_URL'] = 'https://environment.example.com'
        check('explicit environment relay overrides plugin', json.loads(tools.remote_pair_status({})).get('relayUrl') == os.environ['HERMES_RELAY_URL'])

    configured = json.loads(tools.remote_pair_relay({'value': 'WSS://Relay.Example.com/'}))
    check('relay URL normalizes and saves', configured.get('success') and configured.get('relayUrl') == 'wss://relay.example.com')
    status = json.loads(tools.remote_pair_relay({}))
    check('relay status reads saved URL', status.get('relayUrl') == 'wss://relay.example.com' and status.get('relayConnected') is False)
    check('relay status hides host secret', 'relayHostSecret' not in status)
    pair_url = tools.local_pair_link({})
    query = parse_qs(urlsplit(pair_url).query)
    check('local pair fallback includes relay URL', query.get('relay') == ['wss://relay.example.com'])
    check('local pair fallback hides host secret', 'relayHostSecret' not in query)

    def bridge_response(route, **kwargs):
        if route == '/health':
            return {'service': 'hermes-remote-bridge', 'relayUrl': 'wss://relay.example.com', 'relayConnected': True}
        if route == '/api/auth/endpoints':
            return {'urls': ['http://192.168.1.5:8765'], 'relayUrl': 'wss://synced.example.com'}
        return None

    http_json.side_effect = bridge_response
    running = json.loads(tools.remote_pair_status({}))
    check('running bridge reports the same configured relay', running.get('bridgeRunning') is True
          and running.get('relayUrl') == status.get('relayUrl'))
    paired = json.loads(tools.remote_pair_info({'autoStart': False}))
    check('pair info syncs relay over authenticated endpoints', paired.get('relayUrl') == 'wss://synced.example.com'
          and http_json.call_args.args == ('/api/auth/endpoints',) and http_json.call_args.kwargs == {'token': state['token']})
    check('local pair link uses synced relay', parse_qs(urlsplit(tools.local_pair_link(paired)).query).get('relay') == ['wss://synced.example.com'])
    http_json.side_effect = None

    rejected = json.loads(tools.remote_pair_relay({'value': 'ftp://relay.example.com'}))
    check('relay rejects unsupported URL', rejected.get('success') is False)
    disabled = json.loads(tools.remote_pair_relay({'value': 'off'}))
    check('relay off clears saved URL and suppresses environment URL', disabled.get('success') and json.loads(tools.remote_pair_relay({})).get('relayUrl') == '')
    check('stopped bridge and local pair link respect relay off', json.loads(tools.remote_pair_status({})).get('relayUrl') == ''
          and 'relay' not in parse_qs(urlsplit(tools.local_pair_link({})).query))

print('SELFTEST_OK' if not failures else 'SELFTEST_FAIL ' + ', '.join(failures))
sys.exit(1 if failures else 0)
