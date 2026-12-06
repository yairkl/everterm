"""Supervise a tmux control client in an editor-owned debug terminal."""

import signal
import subprocess
import sys


def main():
    client = subprocess.Popen(sys.argv[1:], start_new_session=True)

    def stop(_signum, _frame):
        client.terminate()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGHUP, stop)
    return client.wait()


if __name__ == "__main__":
    sys.exit(main())
