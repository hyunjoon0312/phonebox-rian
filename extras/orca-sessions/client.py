#!/usr/bin/env python3
"""Small PhoneBox shortcut client; expensive work runs in the live adapter."""
import json
import socket
import sys
from configuration import state_dir

SOCKET_PATH = str(state_dir() / 'bridge.sock')
MAX_REPLY = 8192


def call(command, number=None):
    if command not in {"select", "refresh", "review", "open-completed"}:
        raise ValueError("Unknown command")
    if command in {"select", "review", "open-completed"} and (type(number) is not int or not 1 <= number <= 4294967295):
        raise ValueError("Invalid session number")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(15)
        connection.connect(SOCKET_PATH)
        connection.sendall(json.dumps({"command": command, "id": number}).encode() + b"\n")
        reply = bytearray()
        while b"\n" not in reply:
            block = connection.recv(2048)
            if not block:
                raise ConnectionError("Orca adapter closed the connection")
            reply.extend(block)
            if len(reply) > MAX_REPLY:
                raise ValueError("Invalid adapter reply")
        return json.loads(reply.split(b"\n", 1)[0])


if __name__ == "__main__":
    try:
        command = sys.argv[1]
        number = int(sys.argv[2]) if len(sys.argv) > 2 else None
        result = call(command, number)
        print(json.dumps(result, ensure_ascii=False))
        sys.exit(0 if result.get("ok") else 1)
    except (OSError, ValueError, IndexError):
        print("Orca adapter unavailable", file=sys.stderr)
        sys.exit(1)
