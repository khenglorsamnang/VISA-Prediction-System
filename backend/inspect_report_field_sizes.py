import asyncio
from app.database.mongodb import create_mongo_client
from app.core.config import settings

async def inspect(db, collection_name):
    pipeline = [
        {
            "$project": {
                "fieldSizes": {
                    "$map": {
                        "input": {"$objectToArray": "$$ROOT"},
                        "as": "field",
                        "in": {
                            "name": "$$field.k",
                            "bytes": {
                                "$bsonSize": {
                                    "value": "$$field.v"
                                }
                            }
                        }
                    }
                }
            }
        },
        {"$unwind": "$fieldSizes"},
        {
            "$group": {
                "_id": "$fieldSizes.name",
                "totalBytes": {"$sum": "$fieldSizes.bytes"},
                "maxBytes": {"$max": "$fieldSizes.bytes"},
                "documents": {"$sum": 1}
            }
        },
        {"$sort": {"totalBytes": -1}},
        {"$limit": 25}
    ]

    cursor = await db[collection_name].aggregate(pipeline)
    rows = await cursor.to_list(length=None)

    print(f"\n===== {collection_name} =====")
    for row in rows:
        print(
            f"{row['_id']:<40} "
            f"Total: {row['totalBytes'] / 1024:>10.2f} KB | "
            f"Max: {row['maxBytes'] / 1024:>10.2f} KB | "
            f"Docs: {row['documents']}"
        )

async def main():
    client = create_mongo_client()
    try:
        db = client.get_database(settings.mongodb_database)
        await inspect(db, "documents")
        await inspect(db, "verifications")
    finally:
        await client.close()

asyncio.run(main())
