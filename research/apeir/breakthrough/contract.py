"""Versioned interchange for the learned parser and independent executor."""
from dataclasses import dataclass
import unicodedata

FIELDS = {
    'goal': ('diagnose', 'audit', 'explain', 'recover', 'count', 'occupancy', 'dwell', 'compare'),
    'side': ('all', 'in', 'out'),
    'mode': ('current', 'test', 'live'),
    'period': ('current', 'today', 'yesterday', 'previous'),
    'condition': ('none', 'pending', 'fault'),
    'allow': (False, True),
}
MAX_TASKS = 3


@dataclass(frozen=True)
class Goal:
    goal: str
    side: str = 'all'
    mode: str = 'current'
    period: str = 'current'
    condition: str = 'none'
    allow: bool = False

    def __post_init__(self):
        for field, domain in FIELDS.items():
            value = getattr(self, field)
            if type(value) is not type(domain[0]) or value not in domain:
                raise ValueError(f'Invalid {field}')
        if self.allow and self.goal != 'recover':
            raise ValueError('Only recovery can carry requested execution')


def normalize(text):
    return ''.join(unicodedata.normalize('NFKC', text).split())


def input_text(row):
    turns = row.get('history', [])[-2:]
    parts = [normalize(turn) for turn in (*turns, row['text'])]
    if len(parts[-1]) > 320 or any(len(part)>320 for part in parts[:-1]):
        raise ValueError('An utterance exceeds the research input limit')
    return '【前】'.join(parts[:-1]) + '【今】' + parts[-1] if turns else parts[-1]
