'''Self-test: no bridge required, only pure pairing helpers + JSON contracts.'''
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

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
    result = json.loads(tools.HANDLERS[name]({}))
    check(name + ' returns JSON', isinstance(result, dict) and 'success' in result)
for name in ('remote_pair_start', 'remote_pair_stop', 'remote_pair_autostart', 'remote_pair_unpair'):
    check(name + ' handler present', callable(tools.HANDLERS[name]))

bundled_bridge = os.path.join(HERE, 'bridge', 'lan-bridge.mjs')
check('bundled bridge script exists', os.path.isfile(bundled_bridge))
script_path, workdir, flags = tools._resolve_bridge_script()
check('bridge resolver finds script', os.path.isfile(script_path) and os.path.isdir(workdir) and isinstance(flags, list))
status_payload = json.loads(tools.remote_pair_status({}))
check('status includes autostartInstalled bool', isinstance(status_payload.get('autostartInstalled'), bool))

print('SELFTEST_OK' if not failures else 'SELFTEST_FAIL ' + ', '.join(failures))
sys.exit(1 if failures else 0)
