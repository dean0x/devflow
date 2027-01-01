"""Relay test pipes to an 80-column terminal without a shell."""

import errno
import fcntl
import os
import pty
import select
import struct
import subprocess
import sys
import termios
import time

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
# Only launch Node from the test PATH. Do not treat input as a command or use a shell.
child = subprocess.Popen(['node', *sys.argv[1:]], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
deadline = time.monotonic() + 30
sources = [0, master]
try:
    while master in sources and time.monotonic() < deadline:
        ready, _, _ = select.select(sources, [], [], 0.1)
        for fd in ready:
            try:
                data = os.read(fd, 8192)
            except OSError as error:
                if fd != master or error.errno != errno.EIO:
                    raise
                data = b''
            if not data:
                sources.remove(fd)
                continue
            target = master if fd == 0 else 1
            view = memoryview(data)
            for _ in range(len(data)):
                if not view:
                    break
                view = view[os.write(target, view):]
    sys.exit(child.wait(timeout=1))
finally:
    os.close(master)
    if child.poll() is None:
        child.kill()
        child.wait(timeout=1)
