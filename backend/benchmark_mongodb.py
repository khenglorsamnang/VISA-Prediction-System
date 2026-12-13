import asyncio
import time

from app.database.mongodb import create_mongo_client
from app.core.config import settings


async def main():
    client = create_mongo_client()

    try:
        for i in range(1, 6):
            start = time.perf_counter()

            await client.admin.command("ping")

            elapsed = (time.perf_counter() - start) * 1000

            print(f"Ping {i}: {elapsed:.2f} ms")

        database = client.get_database(settings.mongodb_database)

        start = time.perf_counter()

        collections = await database.list_collection_names()

        elapsed = (time.perf_counter() - start) * 1000

        print(f"List collections: {elapsed:.2f} ms")
        print(f"Collections: {len(collections)}")

    finally:
        await client.close()


if __name__ == "__main__":
    asyncio.run(main())