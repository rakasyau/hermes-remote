'''Backend routes for the hermes-remote Desktop panel.

Mounted at /api/plugins/hermes-remote/. Thin wrappers around the very same
handlers used by the agent tools, so the sidebar panel cannot drift from
`hermes remote pair`. Handlers stay synchronous (threadpool) so the gateway's
event loop is never blocked by a slow bridge.
'''
import base64
import importlib.util as _ilu
import json
import os
import sys

from fastapi import APIRouter, Body
from fastapi.responses import Response

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

_spec = _ilu.spec_from_file_location('hermes_remote_tools', os.path.join(ROOT, 'tools.py'))
tools = _ilu.module_from_spec(_spec)
sys.modules['hermes_remote_tools'] = tools
_spec.loader.exec_module(tools)

tools.configure(os.environ.get('HERMES_REMOTE_PROJECT'))

router = APIRouter()


@router.get('/status')
def status():
    return json.loads(tools.remote_pair_status({}))


@router.get('/pair')
def pair():
    data = json.loads(tools.remote_pair_info({'autoStart': False}))
    if data.get('success'):
        svg = tools.qr_svg()
        if svg:
            data['qrDataUrl'] = 'data:image/svg+xml;base64,' + base64.b64encode(svg.encode('utf-8')).decode('ascii')
        else:
            data['pairLink'] = tools.local_pair_link(data)
    return data


@router.post('/start')
def start():
    return json.loads(tools.remote_pair_start({}))


@router.post('/stop')
def stop():
    return json.loads(tools.remote_pair_stop({}))


@router.post('/autostart')
def autostart(payload: dict = Body(default={})):
    enabled = bool(payload.get('enabled', True)) if isinstance(payload, dict) else True
    return json.loads(tools.remote_pair_autostart({'enabled': enabled}))


@router.post('/unpair')
def unpair():
    return json.loads(tools.remote_pair_unpair({}))


@router.post('/relay')
def relay(payload: dict = Body(default={})):
    return json.loads(tools.remote_pair_relay(payload))


@router.get('/qr.svg')
def qr_svg():
    svg = tools.qr_svg()
    if not svg:
        return Response(status_code=503, content='Bridge is not running')
    return Response(content=svg, media_type='image/svg+xml')
