"""Process entry point: `uvicorn ledger.main:app`."""

from ledger.app import configure_logging, create_app
from ledger.config import get_settings

settings = get_settings()
configure_logging(settings.log_level)
app = create_app(settings)
