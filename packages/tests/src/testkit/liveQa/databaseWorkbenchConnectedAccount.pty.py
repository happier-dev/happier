import errno
import json
import os
import pty
import re
import sys

request = json.load(sys.stdin)
credential_prompt = request["credentialPrompt"].encode()
prompts = {label.encode(): answer.encode() for label, answer in request["prompts"].items()}
prompts[credential_prompt] = request["token"].encode()
assert prompts[credential_prompt]
assert all(b"\r" not in value and b"\n" not in value for value in prompts.values())

pid, descriptor = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])

transcript = b""
plain = b""
answered = set()
while True:
    try:
        chunk = os.read(descriptor, 8192)
    except OSError as error:
        if error.errno == errno.EIO:
            break
        raise
    if not chunk:
        break
    transcript = (transcript + chunk)[-65536:]
    plain = re.sub(rb"\x1b\[[0-?]*[ -/]*[@-~]", b"", transcript)
    current_line = plain.rsplit(b"\n", 1)[-1].lstrip(b"\r")
    for label, answer in prompts.items():
        if label not in answered and re.fullmatch(re.escape(label) + rb"(?: \[[^]]*\])?: *", current_line):
            os.write(descriptor, answer + b"\r")
            answered.add(label)

_, status = os.waitpid(pid, 0)
plain = plain.replace(prompts[credential_prompt], b"[redacted]")
exit_code = os.waitstatus_to_exitcode(status)
connected = re.search(rb"connected \(([a-zA-Z0-9_-]+)\)", plain)
code = re.search(rb"\b((?:connected_account_[a-z0-9_]+|plugin_account_[a-z0-9_]+|present_user_required))\b", plain)
print(json.dumps({"step": "public-connect", "status": exit_code, "credentialEntered": credential_prompt in answered,
    "accountId": connected[1].decode() if connected else None, "code": code[1].decode() if code else None}))
sys.exit(exit_code if exit_code >= 0 else 1)
