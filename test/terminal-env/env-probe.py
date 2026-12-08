"""Record selected environment values without writing their contents."""

import hashlib
import json
import os
import sys
from pathlib import Path


keys = (
    "PATH", "PWD", "SHELL", "LANG", "LC_ALL", "HOME", "USER", "SSH_AUTH_SOCK",
    "GIT_ASKPASS", "PYTHONSTARTUP", "VSCODE_DEBUGPY_ADAPTER_ENDPOINTS",
    "EVERTERM_TEST_ENV", "EVERTERM_TEST_REMOVED", "EVERTERM_TEST_EXPORTED",
)
values = {
    key: hashlib.sha256(os.fsencode(os.environ[key])).hexdigest()
    for key in keys if key in os.environ
}
values["shell_pid"] = os.getppid()
Path(sys.argv[1]).write_text(json.dumps(values))
