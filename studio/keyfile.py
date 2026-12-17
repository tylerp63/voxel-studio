"""Load a saved ElevenLabs key into this process. The value is never printed."""
from __future__ import annotations

import os
from pathlib import Path


def load_elevenlabs_key() -> bool:
    """True when a key is available. An existing environment value wins. A saved OpenBot key is used otherwise."""
    if os.environ.get("ELEVENLABS_API_KEY", "").strip():
        return True
    appdata = os.environ.get("APPDATA")
    if not appdata:
        return False
    root = Path(appdata) / "OpenBot" / "agent-api-keys" / ".vault"
    if not root.is_dir():
        return False
    for path in sorted(root.glob("*/ELEVENLABS_API_KEY")):
        try:
            value = path.read_text(encoding="utf-8-sig").strip()
        except (OSError, UnicodeDecodeError):
            continue
        if value and "\n" not in value and "\r" not in value:
            os.environ["ELEVENLABS_API_KEY"] = value
            return True
    return False
