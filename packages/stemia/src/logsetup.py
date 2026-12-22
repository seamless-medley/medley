import logging
from datetime import datetime

from rich.console import Console, Group
from rich.logging import RichHandler
from rich.text import Text


class OneLineHandler(RichHandler):
    """A RichHandler that never wraps, so a line in the log is as long as its message"""

    def render(self, *, record, traceback, message_renderable):
        line = Text.assemble(
            (datetime.fromtimestamp(record.created).strftime("[%x %X]"), "log.time"), " ",
            self.get_level_text(record), " ",
            message_renderable,
        )
        return Group(line, traceback) if traceback else line


def setup_logging():
    # The format is only the message, because the handler prints the level itself
    logging.basicConfig(
        level=logging.INFO,
        format="%(message)s",
        handlers=[OneLineHandler(console=Console(soft_wrap=True), rich_tracebacks=True, show_path=False)],
    )
