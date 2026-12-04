'''JSON schemas for the hermes-remote tools.'''

ALL = [
    {
        'name': 'remote_pair_status',
        'description': 'Check the Hermes Remote Bridge, local gateway, relay connection, and OS login auto-start status.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'remote_pair_info',
        'description': 'Get pairing codes, detected host URLs, and relay status. Never returns bearer tokens.',
        'parameters': {
            'type': 'object',
            'properties': {'autoStart': {'type': 'boolean', 'description': 'Start the bridge if stopped. Defaults to true.'}},
            'additionalProperties': False,
        },
    },
    {
        'name': 'remote_pair_start',
        'description': 'Start the Hermes Remote Bridge in the background if not already running, then return pairing details.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'remote_pair_stop',
        'description': 'Stop the active Hermes Remote Bridge process on this computer.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'remote_pair_autostart',
        'description': 'Enable or disable OS login auto-start for the Hermes Remote Bridge when the computer boots.',
        'parameters': {
            'type': 'object',
            'properties': {
                'enabled': {
                    'type': 'boolean',
                    'description': 'True to install and enable auto-start on login, False to disable and remove it.',
                },
            },
            'required': ['enabled'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'remote_pair_relay',
        'description': 'Inspect the outbound relay, set its URL, or turn it off.',
        'parameters': {
            'type': 'object',
            'properties': {
                'value': {'type': 'string', 'description': 'Relay URL, off, or status. Defaults to status.'},
            },
            'additionalProperties': False,
        },
    },
    {
        'name': 'remote_pair_unpair',
        'description': 'Revoke pairing: stop the bridge and delete stored host credentials so all paired phones must pair again.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
]
