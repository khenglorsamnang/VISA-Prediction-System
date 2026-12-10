import logging
from typing import Any

from pymongo import ASCENDING
from pymongo.asynchronous.database import AsyncDatabase

logger = logging.getLogger(__name__)


async def ensure_application_id_index(database: AsyncDatabase) -> None:
    try:
        applications = database["visaapplications"]
        create_index = applications.create_index
    except (AttributeError, TypeError) as error:
        logger.debug(
            "Application ID index was not initialized by this database adapter (%s)",
            error.__class__.__name__,
        )
        return
    await create_index(
        [("application_id", ASCENDING)],
        unique=True,
        partialFilterExpression={"application_id": {"$type": "string"}},
        name="application_id_unique",
    )


async def read_index_snapshot(
    database: AsyncDatabase,
) -> dict[str, list[dict[str, Any]]]:
    """Read existing index definitions without creating or changing indexes."""
    snapshot: dict[str, list[dict[str, Any]]] = {}
    for collection_name in sorted(await database.list_collection_names()):
        indexes = await database[collection_name].list_indexes().to_list(length=None)
        snapshot[collection_name] = indexes
    return snapshot
