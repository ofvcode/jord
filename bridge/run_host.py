"""Bridge services used by chat runs. Resolve them after server startup."""
from bridge import server

GROK_BOTS_ENABLED = True


def __getattr__(name: str):
    return getattr(server, name)
