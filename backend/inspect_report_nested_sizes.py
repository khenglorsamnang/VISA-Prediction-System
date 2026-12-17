import asyncio
from app.database.mongodb import create_mongo_client
from app.core.config import settings

async def inspect(db, collection, field, unwind_array=False):
    source = f"${field}"

    if unwind_array:
        pipeline = [
            {"$unwind": source},
            {"$project": {
                "pairs": {
                    "$map": {
                        "input": {"$objectToArray": source},
                        "as": "f",
                        "in": {
                            "name": "$$f.k",
                            "bytes": {"$bsonSize": {"value": "$$f.v"}}
                        }
                    }
                }
            }},
        ]
    else:
        pipeline = [
            {"$match": {field: {"$type": "object"}}},
            {"$project": {
                "pairs": {
                    "$map": {
                        "input": {"$objectToArray": source},
                        "as": "f",
                        "in": {
                            "name": "$$f.k",
                            "bytes": {"$bsonSize": {"value": "$$f.v"}}
                        }
                    }
                }
            }},
        ]

    pipeline += [
        {"$unwind": "$pairs"},
        {"$group": {
            "_id": "$pairs.name",
            "totalBytes": {"$sum": "$pairs.bytes"},
            "maxBytes": {"$max": "$pairs.bytes"},
            "count": {"$sum": 1}
        }},
        {"$sort": {"totalBytes": -1}},
        {"$limit": 20}
    ]

    cursor = await db[collection].aggregate(pipeline)
    rows = await cursor.to_list(length=None)

    print(f"\n===== {collection}.{field} =====")
    for row in rows:
        print(
            f"{row['_id']:<40} "
            f"Total: {row['totalBytes']/1024:>10.2f} KB | "
            f"Max: {row['maxBytes']/1024:>10.2f} KB | "
            f"Count: {row['count']}"
        )

async def main():
    client = create_mongo_client()
    try:
        db = client.get_database(settings.mongodb_database)
        await inspect(db, "documents", "bankStatementAnalysis")
        await inspect(db, "documents", "abaStatementAnalysis")
        await inspect(db, "verifications", "results", True)
    finally:
        await client.close()

asyncio.run(main())
