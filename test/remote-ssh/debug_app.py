import os
from pathlib import Path
import sys
import time

run = sys.argv[1]
Path(run + ".debug-start").write_text("\n".join((
    str(os.getpid()), os.environ.get("TMUX", ""), os.environ.get("TMUX_PANE", ""),
    os.environ.get("EVERTERM_DEBUG_ENV_PROBE", ""), "",
)))
while not Path(run + ".debug-stop").exists():
    time.sleep(0.15)
