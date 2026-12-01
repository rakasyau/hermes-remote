'''JSON schemas for the hermes-remote tools.'''

ALL = [
    {
        'name': 'remote_pair_status',
        'description': 'Cek apakah Hermes Remote Bridge aktif dan apakah gateway Hermes di host bisa dijangkau.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'remote_pair_info',
        'description': 'Ambil QR pairing, kode Wi-Fi/LAN, kode lintas jaringan, dan jalur host. Tidak pernah mengembalikan token.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'remote_pair_start',
        'description': 'Jalankan Hermes Remote Bridge di background jika belum aktif, lalu kembalikan info pairing.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'remote_pair_stop',
        'description': 'Hentikan proses Hermes Remote Bridge yang aktif di komputer ini.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'remote_pair_autostart',
        'description': 'Aktifkan atau matikan auto-start Hermes Remote Bridge saat komputer dinyalakan.',
        'parameters': {
            'type': 'object',
            'properties': {
                'enabled': {
                    'type': 'boolean',
                    'description': 'True untuk mengaktifkan auto-start saat komputer menyala, False untuk mematikan.',
                },
            },
            'required': ['enabled'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'remote_pair_unpair',
        'description': 'Putuskan pairing: hentikan bridge dan hapus kredensial agar semua HP harus pair ulang.',
        'parameters': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
]
