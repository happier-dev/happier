"""Hold a managed unit's private frame and resident socket until Node has work."""
import os
import signal
import sys


node, submitter, path, wire_size, address, requested, tick, pending = sys.argv[1:]
frame = open(path, "r+b")
os.unlink(path)
size = frame.seek(-int(wire_size), os.SEEK_END)
wire = frame.read()
frame.truncate(size)
frame.seek(0)
os.set_inheritable(frame.fileno(), True)


def resume(connection):
    os.execv(node, [node, submitter, "--resume", str(frame.fileno()), connection, requested, tick])


def cancel(*_):
    resume("cancel")


for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
    signal.signal(sig, cancel)

try:
    import socket
    peer = socket.socket(socket.AF_UNIX)
    peer.connect(address)
    peer.sendall(wire)
    # Leave all actual decisions, including old controllers' offers, unread.
    ack = b'{"state":"pending"}\n'
    if peer.recv(len(ack), socket.MSG_PEEK | socket.MSG_WAITALL) == ack:
        peer.recv(len(ack))
        print(pending, file=sys.stderr, flush=True)
        peer.recv(1, socket.MSG_PEEK)
except (ImportError, OSError):
    resume("retry")

os.set_inheritable(peer.fileno(), True)
resume(str(peer.fileno()))
