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


async def ensure_verification_report_indexes(database: AsyncDatabase) -> None:
    """Create only the query indexes missing from the current database."""
    if not callable(getattr(database, "list_collection_names", None)):
        logger.debug(
            "Report query indexes were not initialized by this database adapter"
        )
        return
    specifications = (
        (
            "verifications",
            [("applicationId", ASCENDING), ("createdAt", -1)],
            "verification_application_created_at",
        ),
        (
            "verifications",
            [("applicationId", ASCENDING), ("updatedAt", -1)],
            "verification_application_updated_at",
        ),
        (
            "documents",
            [("applicationId", ASCENDING)],
            "document_application_id",
        ),
        (
            "visarequirements",
            [("visaTypeId", ASCENDING), ("status", ASCENDING)],
            "requirement_visa_type_status",
        ),
    )

    for collection_name, keys, index_name in specifications:
        collection = database[collection_name]
        try:
            create_index = collection.create_index
        except (AttributeError, TypeError) as error:
            logger.debug(
                "Report query indexes were not initialized by this database adapter (%s)",
                error.__class__.__name__,
            )
            continue
        try:
            cursor = await collection.list_indexes()
            existing = await cursor.to_list(length=None)
        except (AttributeError, TypeError):
            existing = []
        if any(
            list(index.get("key", {}).items()) == keys
            for index in existing
        ):
            continue
        await create_index(keys, name=index_name)


async def ensure_settings_activity_indexes(database: AsyncDatabase) -> None:
    """Create missing indexes for ordered, per-user activity history queries."""
    if not callable(getattr(database, "list_collection_names", None)):
        logger.debug(
            "Settings activity indexes were not initialized by this database adapter"
        )
        return
    collection = database["settings_activity"]
    try:
        create_index = collection.create_index
    except (AttributeError, TypeError) as error:
        logger.debug(
            "Settings activity indexes were not initialized by this database adapter (%s)",
            error.__class__.__name__,
        )
        return
    specifications = (
        ([("createdAt", -1)], "settings_activity_created_at"),
        (
            [("userEmail", ASCENDING), ("createdAt", -1)],
            "settings_activity_email_created_at",
        ),
    )
    try:
        cursor = await collection.list_indexes()
        existing = await cursor.to_list(length=None)
    except (AttributeError, TypeError):
        existing = []
    for keys, index_name in specifications:
        if any(list(index.get("key", {}).items()) == keys for index in existing):
            continue
        await create_index(keys, name=index_name)


async def read_index_snapshot(database: AsyncDatabase) -> dict[str, list[dict[str, Any]]]:
    """Read existing index definitions without creating or changing indexes."""
    snapshot = {}

    for collection_name in sorted(await database.list_collection_names()):
        cursor = database[collection_name].list_indexes()
        indexes = await cursor.to_list(length=None)
        snapshot[collection_name] = indexes

    return snapshot
