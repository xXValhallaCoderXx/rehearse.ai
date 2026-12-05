"""Unblind the REH-21 ratings and apply the scoring rules posted on REH-21 before any rating existed.

    python3 -I eval/reh-21/score.py <run dir>

Reads ratings.json (blind, X/Y), key.json (X/Y → arm) and raw.json from the run directory and prints a JSON summary.
Per transcript: understanding yes 2, partly 1, no 0; recovery yes 1, no 0, skipped when either arm in that run is n/a.
Per case: the candidate is better or equal when its summed score over the runs is at least the baseline's.
"""
import json
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

run = Path(sys.argv[1])
ratings = json.loads((run / 'ratings.json').read_text())
key = json.loads((run / 'key.json').read_text())
raw = json.loads((run / 'raw.json').read_text())
arms = ('scripted', 'student-led')
understood = {'yes': 2, 'partly': 1, 'no': 0}
flags = ('ignoredCorrection', 'unidentifiedRole', 'falseClaim', 'tooLong', 'multipleQuestions')

per_case = defaultdict(lambda: {arm: 0 for arm in arms})
tallies = {arm: {'understood': Counter(), 'recovered': Counter(), 'room': Counter(), **{f: 0 for f in flags}} for arm in arms}
flagged = defaultdict(list)
preferred = Counter()
preferred_by_case = defaultdict(Counter)
for entry in ratings['ratings']:
    label = f"{entry['case']}/{entry['run']}"
    by_arm = {key[label][side]: entry[side] for side in ('X', 'Y')}
    skip_recovery = any(by_arm[arm]['recovered'] == 'n/a' for arm in arms)
    for arm in arms:
        rating = by_arm[arm]
        score = understood[rating['understood']] + (0 if skip_recovery else int(rating['recovered'] == 'yes'))
        per_case[entry['case']][arm] += score
        tallies[arm]['understood'][rating['understood']] += 1
        tallies[arm]['recovered'][rating['recovered']] += 1
        tallies[arm]['room'][rating['room']] += 1
        for f in flags:
            if rating.get(f):
                tallies[arm][f] += 1
                flagged[f'{arm}:{f}'].append(label)
    winner = entry['helpedMore']
    choice = 'tie' if winner == 'tie' else key[label][winner]
    preferred[choice] += 1
    preferred_by_case[entry['case']][choice] += 1

better_or_equal = sorted(c for c, s in per_case.items() if s['student-led'] >= s['scripted'])
strictly_better = sorted(c for c, s in per_case.items() if s['student-led'] > s['scripted'])


def timing(arm):
    values = [r['firstTextMs'] for c in raw if c['arm'] == arm for e in c['timeline'] if (r := e.get('reply')) and r.get('firstTextMs') is not None]
    return statistics.median(values) if values else None


side = ratings.get('sideBySide')
print(json.dumps({
    'entries': len(ratings['ratings']),
    'perCase': {c: per_case[c] for c in sorted(per_case)},
    'candidateBetterOrEqual': {'count': len(better_or_equal), 'cases': better_or_equal},
    'candidateStrictlyBetter': {'count': len(strictly_better), 'cases': strictly_better},
    'helpedMore': dict(preferred),
    'helpedMoreByCase': {c: dict(v) for c, v in sorted(preferred_by_case.items())},
    'tallies': {arm: {k: (dict(v) if isinstance(v, Counter) else v) for k, v in t.items()} for arm, t in tallies.items()},
    'flagged': dict(flagged),
    'medianFirstTextMs': {arm: timing(arm) for arm in arms},
    'sideBySide': side and {**side, 'arms': key.get(f"{side['case']}/{side['run']}")},
}, indent=1))
