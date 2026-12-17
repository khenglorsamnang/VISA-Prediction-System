import asyncio
from app.database.mongodb import create_mongo_client
from app.core.config import settings

async def inspect_object_fields(db, collection, path, unwind=False):
    pipeline = []

    if unwind:
        pipeline.append({"$unwind": f"${path}"})
        object_path = "$" + path.split(".")[0]
    else:
        object_path = "$" + path

    pipeline += [
        {"$match": {path: {"$type": "object"}}},
        {
            "$project": {
                "fieldSizes": {
                    "$map": {
                        "input": {"$objectToArray": object_path},
                        "as": "f",
                        "in": {
                            "name": "$$f.k",
                            "type": {"$type": "$$f.v"},
                            "bytes": {
                                "$bsonSize": {"value": "$$f.v"}
                            }
                        }
                    }
                }
            }
        },
        {"$unwind": "$fieldSizes"},
        {
            "$group": {
                "_id": {
                    "name": "$fieldSizes.name",
                    "type": "$fieldSizes.type"
                },
                "totalBytes": {"$sum": "$fieldSizes.bytes"},
                "maxBytes": {"$max": "$fieldSizes.bytes"}
            }
        },
        {"$sort": {"totalBytes": -1}},
        {"$limit": 20}
    ]

    cursor = await db[collection].aggregate(pipeline)
    rows = await cursor.to_list(length=None)

    print(f"\n===== {collection}.{path} =====")
    for row in rows:
        key = row["_id"]
        print(
            f"{key['name']:<38} "
            f"Type: {key['type']:<10} "
            f"Total: {row['totalBytes']/1024:>9.2f} KB | "
            f"Max: {row['maxBytes']/1024:>9.2f} KB"
        )

async def inspect_result_fields(db):
    pipeline = [
        {"$unwind": "$results"},
        {
            "$project": {
                "fieldSizes": {
                    "$map": {
                        "input": {"$objectToArray": "$results"},
                        "as": "f",
                        "in": {
                            "name": "$$f.k",
                            "type": {"$type": "$$f.v"},
                            "bytes": {
                                "$bsonSize": {"value": "$$f.v"}
                            }
                        }
                    }
                }
            }
        },
        {"$unwind": "$fieldSizes"},
        {
            "$group": {
                "_id": {
                    "name": "$fieldSizes.name",
                    "type": "$fieldSizes.type"
                },
                "totalBytes": {"$sum": "$fieldSizes.bytes"},
                "maxBytes": {"$max": "$fieldSizes.bytes"}
            }
        },
        {"$sort": {"totalBytes": -1}},
        {"$limit": 20}
    ]

    cursor = await db["verifications"].aggregate(pipeline)
    rows = await cursor.to_list(length=None)

    print("\n===== verifications.results.* =====")
    for row in rows:
        key = row["_id"]
        print(
            f"{key['name']:<38} "
            f"Type: {key['type']:<10} "
            f"Total: {row['totalBytes']/1024:>9.2f} KB | "
            f"Max: {row['maxBytes']/1024:>9.2f} KB"
        )

async def main():
    client = create_mongo_client()
    try:
        db = client.get_database(settings.mongodb_database)

        await inspect_result_fields(db)

        await inspect_object_fields(
            db, "documents", "bankStatementAnalysis"
        )
        await inspect_object_fields(
            db, "documents", "abaStatementAnalysis"
        )

    finally:
        await client.close()

asyncio.run(main())
