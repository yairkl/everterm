import os
from pathlib import Path
import sys
import time

run = sys.argv[1]
Path(run + ".debug-start").write_text(f"{os.getpid()}\n{os.environ.get('TMUX', '')}\n")
while not Path(run + ".debug-stop").exists():
    time.sleep(0.15)
