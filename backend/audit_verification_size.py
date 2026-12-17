import asyncio
from bson import BSON
from pymongo import AsyncMongoClient
from app.core.config import settings

APP_ID = "31d1b5ee-ecad-416f-96e9-f7d074883aee"

def mb(size):
    return round(size / 1024 / 1024, 3)

async def audit_collection(db, name):
    rows = await db[name].find(
        {"applicationId": APP_ID}
    ).to_list(length=None)

    print(f"\n===== {name.upper()} =====")
    print("Count:", len(rows))

    total = sum(len(BSON.encode(row)) for row in rows)
    print("Total BSON MB:", mb(total))

    for index, row in enumerate(rows, 1):
        row_size = len(BSON.encode(row))
        print(f"\nRow {index}: {mb(row_size)} MB")

        field_sizes = []
        for key, value in row.items():
            try:
                size = len(BSON.encode({key: value}))
                field_sizes.append((key, size))
            except Exception:
                continue

        for key, size in sorted(
            field_sizes, key=lambda item: item[1], reverse=True
        )[:12]:
            print(f"  {key}: {mb(size)} MB")

        if name == "verifications":
            print("  createdAt:", row.get("createdAt"))
            print("  updatedAt:", row.get("updatedAt"))

async def main():
    client = AsyncMongoClient(
        settings.mongodb_uri,
        serverSelectionTimeoutMS=5000,
    )

    try:
        db = client.get_database(settings.mongodb_database)
        await db.command("ping")

        print("MongoDB connection: OK")
        print("Database:", settings.mongodb_database)
        print("Application:", APP_ID)

        await audit_collection(db, "documents")
        await audit_collection(db, "verifications")

    finally:
        await client.close()

asyncio.run(main())
