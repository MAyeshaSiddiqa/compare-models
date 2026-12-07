CONTRACT = (
    'Return only JSON with keys op ("all" or "any"), fields (the two input names), and action.'
)

CASES = [
    {"id": "release", "fields": ["reviewed", "tested"], "op": "all", "action": "release"},
    {"id": "reminder", "fields": ["overdue", "flagged"], "op": "any", "action": "notify"},
    {"id": "archive", "fields": ["closed", "exported"], "op": "all", "action": "archive"},
]


def case_prompt(c: dict) -> str:
    return (
        f"Create a workflow. Use {c['op']} of {', '.join(c['fields'])} "
        f"to trigger action {c['action']}. {CONTRACT}"
    )