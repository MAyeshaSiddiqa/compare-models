"""Count using the operator's pinned local tokenizer and chat template."""
import json
import sys
from transformers import AutoTokenizer

tokenizer = AutoTokenizer.from_pretrained(sys.argv[1], local_files_only=True, trust_remote_code=False)
ids = tokenizer.apply_chat_template(json.load(sys.stdin), tokenize=True, add_generation_prompt=True)
print(len(ids))
