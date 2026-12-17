import asyncio
from app.database.mongodb import create_mongo_client
from app.core.config import settings

async def main():
    client = create_mongo_client()
    try:
        await client.admin.command("ping")
        db = client.get_database(settings.mongodb_database)

        names = [
            "visaapplications",
            "verifications",
            "documents",
            "visarequirements",
            "visatypes",
        ]

        for name in names:
            print(f"\n--- {name} ---")
            cursor = await db[name].list_indexes()
            for index in await cursor.to_list(length=None):
                print({
                    "name": index.get("name"),
                    "key": dict(index.get("key", {})),
                    "unique": index.get("unique", False),
                    "partialFilterExpression": index.get("partialFilterExpression"),
                })
    finally:
        await client.close()

asyncio.run(main())
